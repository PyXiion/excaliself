import { createHmac, randomBytes } from "node:crypto"
import {
  type AgentActivity,
  type AgentPoint,
  MAX_AGENT_STOPS,
} from "@/features/collab/protocol"
import type { RoomActivity } from "@/features/collab/room-session"
import { isSharedSpace } from "@/features/spaces/space-ids"
import type { Client } from "./receipts"

const salt = randomBytes(32)

export function editKind(input: {
  change: unknown[]
  remove: unknown[]
  add: unknown[]
  images: unknown[]
  gallery?: unknown
  embeds?: unknown[]
  libraryItems?: unknown[]
}) {
  if (input.change.length) return "edit"
  if (!input.remove.length) return "add"
  if (
    input.add.length ||
    input.images.length ||
    input.gallery ||
    input.embeds?.length ||
    input.libraryItems?.length
  )
    return "edit"
  return "remove"
}

/** Visit real changed locations, once per card. A connector ends at its
 * final point. A removed element leaves its last location in its tombstone. */
export function activityFor(
  client: Pick<Client, "credentialId">,
  drawingId: string,
  space: string,
  kind: AgentActivity["kind"],
  changes: Record<string, unknown>[],
): RoomActivity | undefined {
  if (!client.credentialId || !isSharedSpace(space)) return
  const groups = new Set<string>()
  const containers = new Set(changes.map((el) => el.id))
  const targets: AgentPoint[] = []
  for (const el of changes) {
    if (kind === "read" && el.isDeleted) continue
    if (el.type === "text" && el.containerId && containers.has(el.containerId))
      continue
    const group = Array.isArray(el.groupIds) ? el.groupIds[0] : null
    if (typeof group === "string" && groups.has(group)) continue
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
    if (!Number.isFinite(point.x) || !Number.isFinite(point.y)) continue
    if (typeof group === "string") groups.add(group)
    targets.push(point)
  }
  if (!targets.length) return
  const points =
    targets.length <= MAX_AGENT_STOPS
      ? targets
      : Array.from(
          { length: MAX_AGENT_STOPS },
          (_, i) =>
            targets[
              Math.round((i * (targets.length - 1)) / (MAX_AGENT_STOPS - 1))
            ],
        )
  // Stable within this drawing, independent of the bearer secret. No user,
  // credential ID, prompt or file bytes are part of the transmitted cue.
  const agent = createHmac("sha256", salt)
    .update(JSON.stringify([drawingId, client.credentialId]))
    .digest("hex")
    .slice(0, 12)
  return { space, cue: { agent, kind, points } }
}
