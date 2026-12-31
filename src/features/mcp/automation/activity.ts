import { createHmac, randomBytes } from "node:crypto"
import {
  type AgentActivity,
  type AgentMark,
  type AgentPoint,
  type AgentStop,
  isAgentAngle,
  isAgentCoordinate,
  MAX_AGENT_PATH_POINTS,
  MAX_AGENT_STOPS,
  parseAgentMark,
} from "@/features/collab/agent-activity"
import type { RoomActivity } from "@/features/collab/room-session"
import { isSharedSpace } from "@/features/spaces/space-ids"
import { ToolRefused } from "../tool-error"
import type { Client } from "./receipts"

const salt = randomBytes(32)

export function editKind(input: {
  change: unknown[]
  remove: unknown[]
  add: unknown[]
  images: unknown[]
  brief?: unknown
  gallery?: unknown
  embeds?: unknown[]
  libraryItems?: unknown[]
}) {
  if (input.change.length) return "edit"
  if (!input.remove.length) return "add"
  if (
    input.add.length ||
    input.images.length ||
    input.brief ||
    input.gallery ||
    input.embeds?.length ||
    input.libraryItems?.length
  )
    return "edit"
  return "remove"
}

/** A reader can point at visible elements by id but cannot supply arbitrary
 * coordinates, text or a participant identity to the Room. */
export function focusTargets(
  elements: Record<string, unknown>[],
  ids: string[],
) {
  const visible = new Map(
    elements.filter((el) => !el.isDeleted).map((el) => [el.id, el]),
  )
  return [...new Set(ids)].map((id) => {
    const element = visible.get(id)
    if (!element) throw new ToolRefused("Focus element not found.")
    return element
  })
}

/** Resolve only positions the viewers can already see. Never broadcast the
 * coordinates, text or proposed additions of an unapproved preview. */
export function previewTargets(
  current: Record<string, unknown>[],
  changes: Record<string, unknown>[],
) {
  const affected = new Set(changes.map((el) => el.id))
  const targets = current.filter((el) => !el.isDeleted && affected.has(el.id))
  return targets.length ? targets : current
}

/** Excalidraw stores the first point as the origin. A connector going
 * left or up can have its center on the negative side of that origin. */
function connectorPath(el: Record<string, unknown>): AgentPoint[] | undefined {
  const { points, x, y, angle = 0 } = el
  if (
    !Array.isArray(points) ||
    points.length < 2 ||
    points.length > MAX_AGENT_PATH_POINTS ||
    !isAgentCoordinate(x) ||
    !isAgentCoordinate(y) ||
    !isAgentAngle(angle)
  )
    return
  const path: AgentPoint[] = []
  for (const pair of points) {
    if (
      !Array.isArray(pair) ||
      pair.length !== 2 ||
      !isAgentCoordinate(pair[0]) ||
      !isAgentCoordinate(pair[1])
    )
      return
    path.push({ x: x + pair[0], y: y + pair[1] })
  }
  if (!angle) return path
  const xs = path.map((point) => point.x)
  const ys = path.map((point) => point.y)
  const cx = (Math.min(...xs) + Math.max(...xs)) / 2
  const cy = (Math.min(...ys) + Math.max(...ys)) / 2
  const sin = Math.sin(angle)
  const cos = Math.cos(angle)
  return path.map(({ x, y }) => ({
    x: cx + (x - cx) * cos - (y - cy) * sin,
    y: cy + (x - cx) * sin + (y - cy) * cos,
  }))
}

function markFor(
  el: Record<string, unknown>,
  mode: AgentMark["mode"],
): AgentMark | undefined {
  const { type, x, y, width, height, angle = 0, opacity = 100 } = el
  if (
    el.isDeleted ||
    typeof opacity !== "number" ||
    !(opacity > 0 && opacity <= 100)
  )
    return
  if (type === "text" && typeof el.text === "string" && !el.text.trim()) return
  switch (type) {
    case "line":
    case "arrow":
      return parseAgentMark({ mode, shape: "line", path: connectorPath(el) })
    case "rectangle":
    case "image":
    case "stickynote":
    case "frame":
    case "magicframe":
    case "embeddable":
    case "iframe":
      return parseAgentMark({ mode, shape: "box", x, y, width, height, angle })
    case "text":
    case "ellipse":
    case "diamond":
      return parseAgentMark({ mode, shape: type, x, y, width, height, angle })
  }
}

/** Visit real changed locations, once per card. A connector ends at its
 * final point. A removed element leaves its last location in its tombstone. */
export function activityFor(
  client: Pick<Client, "credentialId">,
  drawingId: string,
  space: string,
  kind: AgentActivity["kind"],
  changes: Record<string, unknown>[],
  cursorId?: string,
  existingIds?: ReadonlySet<string>,
): RoomActivity | undefined {
  if (!client.credentialId || !isSharedSpace(space)) return
  const groups = new Set<string>()
  const containers = new Set(changes.map((el) => el.id))
  const targets: { point: AgentPoint; el: Record<string, unknown> }[] = []
  for (const el of changes) {
    if (
      el.isDeleted &&
      kind !== "remove" &&
      kind !== "edit" &&
      kind !== "rollback"
    )
      continue
    if (
      kind !== "focus" &&
      el.type === "text" &&
      el.containerId &&
      containers.has(el.containerId)
    )
      continue
    const group = Array.isArray(el.groupIds) ? el.groupIds[0] : null
    if (kind !== "focus" && typeof group === "string" && groups.has(group))
      continue
    const { x, y } = el
    if (typeof x !== "number" || typeof y !== "number") continue
    const width = typeof el.width === "number" ? el.width : 0
    const height = typeof el.height === "number" ? el.height : 0
    const end = Array.isArray(el.points) ? el.points.at(-1) : null
    const [dx, dy] =
      Array.isArray(end) &&
      typeof end[0] === "number" &&
      typeof end[1] === "number"
        ? end
        : // A badge trails down and right. Aim near the lower edge to leave
          // labels and faces legible while the pointer rests.
          [width * 0.84, height * 0.96]
    const angle = typeof el.angle === "number" ? el.angle : 0
    const cos = Math.cos(angle),
      sin = Math.sin(angle)
    const px = dx - width / 2,
      py = dy - height / 2
    const point = {
      x: x + width / 2 + px * cos - py * sin,
      y: y + height / 2 + px * sin + py * cos,
    }
    if (!isAgentCoordinate(point.x) || !isAgentCoordinate(point.y)) continue
    if (typeof group === "string") groups.add(group)
    targets.push({ point, el })
  }
  if (!targets.length) return
  const sampled =
    targets.length <= MAX_AGENT_STOPS
      ? targets
      : Array.from(
          { length: MAX_AGENT_STOPS },
          (_, i) =>
            targets[
              Math.round((i * (targets.length - 1)) / (MAX_AGENT_STOPS - 1))
            ],
        )
  // Construct geometry only for the chosen stops. A single edit can
  // change existing objects and add new ones in the same delta.
  const points = sampled.map(({ point, el }): AgentStop => {
    if (kind !== "add" && kind !== "edit") return point
    const updated = existingIds
      ? typeof el.id === "string" && existingIds.has(el.id)
      : kind === "edit"
    const mark = markFor(el, updated ? "update" : "create")
    if (!mark) return point
    if (mark.shape === "line")
      return { ...mark.path[mark.path.length - 1], mark }
    return { ...point, mark }
  })
  // Stable within this drawing, independent of the bearer secret. No user,
  // credential ID, prompt or file bytes are part of the transmitted cue.
  const agent = createHmac("sha256", salt)
    .update(JSON.stringify([drawingId, client.credentialId, cursorId]))
    .digest("hex")
    .slice(0, 12)
  return { space, cue: { agent, kind, points } }
}
