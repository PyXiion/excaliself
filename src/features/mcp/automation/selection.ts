import { createHash } from "node:crypto"
import { z } from "zod"
import type { SceneElement } from "@/features/collab/protocol"
import { MAX_ELEMENTS, ref } from "../scene/skeleton"

export const selectionRevisionSchema = z
  .string()
  .regex(/^selection:[0-9a-f]{64}$/)
const uniqueIds = (limit: number) =>
  z
    .array(ref)
    .min(1)
    .max(limit)
    .refine((ids) => new Set(ids).size === ids.length, "Select each id once.")

export const selectionIds = uniqueIds(MAX_ELEMENTS)
// Undo also guards generated labels, arrows and gallery decorations.
const MAX_SNAPSHOT_IDS = 1024
const snapshotIds = uniqueIds(MAX_SNAPSHOT_IDS)

function endpoint(binding: unknown) {
  return binding &&
    typeof binding === "object" &&
    "elementId" in binding &&
    typeof binding.elementId === "string"
    ? binding.elementId
    : undefined
}

function* boundIds(el: SceneElement): Generator<string> {
  if (Array.isArray(el.boundElements)) {
    for (const item of el.boundElements)
      if (typeof item?.id === "string") yield item.id
  }
  // Older Excalidraw scenes may still be using the untyped list.
  if (Array.isArray(el.boundElementIds)) {
    for (const id of el.boundElementIds) if (typeof id === "string") yield id
  }
}

function groupsOf(el: SceneElement): string[] {
  return Array.isArray(el.groupIds)
    ? el.groupIds.filter((id): id is string => typeof id === "string")
    : []
}

/**
 * Optimistic precondition for a change to exactly these ids. Permission
 * checks are independent of this snapshot.
 * Recheck inside the Room gate and reject any planned change to an
 * existing element outside covered. New labels have no previous value.
 */
export function selectionSnapshot(
  drawingId: string,
  elements: readonly SceneElement[],
  ids: readonly string[],
): { revision: string; covered: ReadonlySet<string> } | null {
  if (
    !drawingId ||
    !Array.isArray(ids) ||
    ids.length > MAX_SNAPSHOT_IDS ||
    !snapshotIds.safeParse(ids).success
  )
    return null

  const byId = new Map<string, SceneElement>()
  for (const el of elements) {
    if (byId.has(el.id)) return null
    byId.set(el.id, el)
  }
  const targets = new Set(ids)
  const covered = new Set(ids)
  const groups = new Set<string>()
  const directlyBound = new Set(ids)
  const include = (id: unknown) => {
    if (typeof id !== "string") return
    const el = byId.get(id)
    if (el && !el.isDeleted) covered.add(id)
  }

  for (const id of targets) {
    const el = byId.get(id)
    if (!el || el.isDeleted) return null
    for (const group of groupsOf(el)) groups.add(group)
    for (const bound of boundIds(el)) {
      directlyBound.add(bound)
      include(bound)
    }
  }

  // planEdit follows an arrow's own bindings even when the shape has no
  // reverse entry. Inspect both ends, but never walk on from an endpoint
  // to another arrow. Moving a node does not reroute the entire graph.
  for (const el of elements) {
    if (el.isDeleted) continue
    if (
      (typeof el.frameId === "string" && targets.has(el.frameId)) ||
      (groups.size && groupsOf(el).some((group) => groups.has(group)))
    )
      covered.add(el.id)
    if (el.type !== "arrow" && el.type !== "line") continue
    const from = endpoint(el.startBinding)
    const to = endpoint(el.endBinding)
    if (
      directlyBound.has(el.id) ||
      (from && targets.has(from)) ||
      (to && targets.has(to))
    ) {
      covered.add(el.id)
      include(from)
      include(to)
      for (const bound of boundIds(el)) include(bound)
    }
  }

  // Labels can precede their containers in layer order. Resolve them after
  // discovering all rerouted arrows.
  for (const el of elements) {
    if (el.isDeleted) continue
    if (typeof el.containerId === "string" && covered.has(el.containerId))
      covered.add(el.id)
    // Undoing an append must notice new references to the appended items.
    for (const bound of boundIds(el)) {
      if (targets.has(bound)) covered.add(el.id)
    }
    // Excalidraw's defaultGetElementLinkFromSelection writes ?element=
    // for both shapes and groups. The Room has no browser host, so match
    // the id conservatively. Inline HTML buttons only lead to other HTML
    // screens (followButton), which service appends cannot create.
    if (typeof el.link === "string" && el.link.includes("?")) {
      const target = URL.parse(
        el.link,
        "https://board.invalid",
      )?.searchParams.get("element")
      if (target && (targets.has(target) || groups.has(target)))
        covered.add(el.id)
    }
  }
  // Set iteration also visits newly added parents, once even on a cycle.
  // Sharing a frame alone does not make all its children conflict.
  for (const id of covered) {
    const el = byId.get(id)
    include(el?.containerId)
    include(el?.frameId)
  }

  // Target identity is significant even when dependencies are identical.
  // Preserve relative layer order and full values, including versions.
  const ordered = elements.filter((el) => covered.has(el.id))
  const digest = createHash("sha256")
    .update(JSON.stringify([drawingId, [...targets].sort(), ordered]))
    .digest("hex")
  return { revision: `selection:${digest}`, covered }
}
