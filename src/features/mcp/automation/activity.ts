import { createHmac, randomBytes } from "node:crypto"
import {
  type AgentActivity,
  type AgentPoint,
  type AgentStop,
  MAX_AGENT_STOPS,
} from "@/features/collab/agent-activity"
import type { RoomActivity } from "@/features/collab/room-session"
import { isSharedSpace } from "@/features/spaces/space-ids"
import { ToolRefused } from "../tool-error"
import { markFor, pointFor } from "./activity-geometry"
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

/** One stop per card, unless a focus request specifies the exact order.
 * A removed element leaves its last location in its tombstone. */
function sampleTargets(
  kind: AgentActivity["kind"],
  changes: Record<string, unknown>[],
) {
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
    const point = pointFor(el)
    if (!point) continue
    if (typeof group === "string") groups.add(group)
    targets.push({ point, el })
  }
  if (targets.length <= MAX_AGENT_STOPS) return targets
  return Array.from(
    { length: MAX_AGENT_STOPS },
    (_, i) =>
      targets[Math.round((i * (targets.length - 1)) / (MAX_AGENT_STOPS - 1))],
  )
}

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
  const sampled = sampleTargets(kind, changes)
  if (!sampled.length) return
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
