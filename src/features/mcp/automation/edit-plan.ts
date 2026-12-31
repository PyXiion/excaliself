import { generateNKeysBetween } from "@excalidraw/fractional-indexing"
import type { Db } from "@/db"
import type { SceneElement } from "@/features/collab/protocol"
import { storedImages } from "@/features/collab/room-file-store"
import { exceedsRoomLimits } from "@/features/collab/room-session"
import { withEdit } from "@/features/drawing-edits/apply"
import type { Tx } from "@/features/folders/tree-lock"
import { planEdit } from "../scene/edit"
import { planPictures } from "../scene/gallery"
import { SceneInputError } from "../scene/skeleton"
import { ToolRefused } from "../tool-error"
import { editKind } from "./activity"
import { placeAppend } from "./append"
import type { Append, Commit, ServiceEdit } from "./edit-input"
import { conflict } from "./receipts"
import { selectionSnapshot } from "./selection"

function atTop(
  current: SceneElement[],
  delta: SceneElement[],
  ids: ReadonlySet<string>,
) {
  const count = delta.filter((el) => !ids.has(el.id)).length
  if (!count) return delta
  // The same fractional indices as a live canvas. Never renumber unrelated
  // elements: an unchanged version would give peers different layer orders.
  const last = current.at(-1)?.index
  if (current.length && typeof last !== "string")
    throw new ToolRefused(
      "Open and save this older drawing in the editor first.",
    )
  let keys: string[]
  try {
    keys = generateNKeysBetween(
      typeof last === "string" ? last : null,
      null,
      count,
    )
  } catch {
    throw new ToolRefused(
      "This drawing's layer order needs repair in the editor.",
    )
  }
  let i = 0
  return delta.map((el) => (ids.has(el.id) ? el : { ...el, index: keys[i++] }))
}

/** The preview and the transaction both run the existing edit and image planners. */
export async function planServiceEdit(
  db: Db,
  current: SceneElement[],
  input: ServiceEdit,
  existingIds: ReadonlySet<string> = new Set(current.map((el) => el.id)),
) {
  const { id, add, change, remove, images, gallery } = input
  const plan = planEdit(current, { add, change, remove, brief: input.brief })
  const pictures =
    images.length || gallery
      ? planPictures(
          images,
          gallery,
          await storedImages(db, id),
          current,
          withEdit(current, plan.elements),
        )
      : { elements: [], files: [], changes: [] }
  const changes = atTop(
    current,
    [
      ...pictures.elements.map((el) =>
        el.type === "image" ? { ...el, status: "saved" } : el,
      ),
      ...plan.elements,
    ],
    existingIds,
  )
  if (!changes.length)
    throw new SceneInputError(
      "Provide add, change, remove, images, a brief or a gallery.",
    )
  const after = withEdit(current, changes)
  if (exceedsRoomLimits(current, after))
    throw new SceneInputError("This edit exceeds the drawing limit.")
  return {
    changes,
    after,
    files: pictures.files,
    descriptions: [...pictures.changes, ...plan.changes],
  }
}

export function changeTargets(input: ServiceEdit) {
  if (
    !input.change.length ||
    input.remove.length ||
    input.add.length ||
    input.images.length ||
    input.brief ||
    input.gallery
  )
    return null
  return input.change.map((item) => item.id)
}

function checkRevision(
  current: SceneElement[],
  input: Commit,
  beforeRevision: string,
) {
  if (!input.baseRevision.startsWith("selection:")) {
    if (beforeRevision !== input.baseRevision) throw conflict()
    return null
  }
  const ids = changeTargets(input)
  if (!ids)
    throw new ToolRefused(
      "A selectionRevision requires change only. For mixed operations use the whole drawing revision.",
    )
  const scope = selectionSnapshot(input.id, current, ids)
  if (scope?.revision !== input.baseRevision) throw conflict()
  return scope.covered
}

/** Plan against the current Room snapshot after the storage check.
 * Only isolated appends and selection edits qualify for independent undo. */
export async function planCommit(
  tx: Tx,
  current: SceneElement[],
  input: Commit | Append,
  beforeRevision: string,
  existingIds: ReadonlySet<string>,
) {
  if ("appendOnly" in input) {
    // Resolve local ids against an empty scene, then position the entire
    // block against the latest content. No reference can bind outside it.
    const block = await planServiceEdit(tx, [], {
      ...input,
      change: [],
      remove: [],
    })
    const changes = atTop(
      current,
      placeAppend(current, block.changes),
      existingIds,
    )
    const after = withEdit(current, changes)
    if (exceedsRoomLimits(current, after))
      throw new SceneInputError("This append exceeds the drawing limit.")
    return {
      changes,
      after,
      files: block.files,
      independentUndo: true,
      activityKind: "add",
    } as const
  }

  const covered = checkRevision(current, input, beforeRevision)
  const plan = await planServiceEdit(tx, current, input, existingIds)
  // Even a future planner must not update an existing unguarded object.
  if (
    covered &&
    plan.changes.some((el) => existingIds.has(el.id) && !covered.has(el.id))
  )
    throw conflict()
  return {
    ...plan,
    independentUndo: covered !== null,
    activityKind: editKind(input),
  } as const
}
