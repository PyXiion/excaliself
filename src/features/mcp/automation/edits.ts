import { randomInt, randomUUID } from "node:crypto"
import { generateNKeysBetween } from "@excalidraw/fractional-indexing"
import { and, eq, inArray, isNull } from "drizzle-orm"
import { z } from "zod"
import type { Db } from "@/db"
import {
  drawingChanges,
  drawingFiles,
  drawings,
  PRIVATE_SPACE,
} from "@/db/schema"
import {
  type ServiceClient,
  serviceGrantActive,
} from "@/features/access-tokens/tokens"
import type { SceneElement } from "@/features/collab/protocol"
import { storedImages } from "@/features/collab/room-file-store"
import {
  MAX_DRAWING_IMAGE_BYTES,
  type RoomFile,
} from "@/features/collab/room-files"
import { rooms } from "@/features/collab/room-registry"
import {
  commitRoomChange,
  exceedsRoomLimits,
} from "@/features/collab/room-session"
import {
  parseStoredObject,
  toRoomElements,
} from "@/features/collab/scene-store"
import { withEdit } from "@/features/drawing-edits/apply"
import { dataUrlToBytes } from "@/features/drawings/file-bytes"
import { referencedFileIds } from "@/features/drawings/scene-write"
import { sceneText } from "@/features/drawings/search"
import type { Tx } from "@/features/folders/tree-lock"
import { notifySpaces } from "@/features/list-updates/notify"
import { LISTS_CHANGED } from "@/features/list-updates/protocol"
import { editableBy } from "@/features/spaces/access"
import { loadImageFiles } from "../export/scene-data"
import { elementChange, planEdit } from "../scene/edit"
import { planPictures } from "../scene/gallery"
import { MAX_ELEMENTS, SceneInputError } from "../scene/skeleton"
import { cursorId, editInput } from "../tool-definitions"
import { ToolRefused } from "../tool-error"
import { activityFor, editKind } from "./activity"
import { placeAppend } from "./append"
import {
  describeScene,
  identifier,
  key,
  recordChange,
  requestFor,
  reserve,
  revisionSchema,
  sceneRevision,
} from "./receipts"
import { selectionRevisionSchema, selectionSnapshot } from "./selection"

// An edit service can make ordinary diagram changes and place images. It
// cannot submit raw scenes, add HTML, change button targets or use the library.
export const serviceEditInput = z.strictObject({
  id: identifier,
  cursorId,
  brief: editInput.shape.brief,
  add: editInput.shape.add,
  images: editInput.shape.images,
  gallery: editInput.shape.gallery,
  change: z
    .array(elementChange.omit({ html: true, links: true }).strict())
    .max(MAX_ELEMENTS)
    .default([]),
  remove: editInput.shape.remove,
})

const writeFields = {
  baseRevision: revisionSchema.describe(
    "Current revision from read_drawing, inspect_drawing or an optional preview.",
  ),
  summary: identifier
    .trim()
    .min(1)
    .describe("Brief reason for the change. Appears in drawing_history."),
  idempotencyKey: key,
}
export const commitInput = serviceEditInput.extend({
  ...writeFields,
  baseRevision: z
    .union([revisionSchema, selectionRevisionSchema])
    .describe(
      "Whole drawing revision, or selectionRevision for a change-only edit targeting exactly the selected ids. Both are available without a preview.",
    ),
})
export const appendInput = serviceEditInput
  .omit({ change: true, remove: true })
  .extend({
    summary: writeFields.summary,
    idempotencyKey: key,
  })
export const rollbackInput = z.strictObject({
  id: identifier,
  cursorId,
  changeId: identifier.describe(
    "The most recent service edit, from drawing_history.",
  ),
  ...writeFields,
})

type Request =
  | z.infer<typeof commitInput>
  | z.infer<typeof rollbackInput>
  | (z.infer<typeof appendInput> & { appendOnly: true })
type Inverse = {
  originals: SceneElement[]
  additions: string[]
  files: RoomFile[]
}

function atTop(current: SceneElement[], delta: SceneElement[]) {
  const ids = new Set(current.map((el) => el.id))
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
  input: z.infer<typeof serviceEditInput>,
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
  const changes = atTop(current, [
    ...pictures.elements.map((el) =>
      el.type === "image" ? { ...el, status: "saved" } : el,
    ),
    ...plan.elements,
  ])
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

async function planAppend(
  tx: Tx,
  current: SceneElement[],
  input: z.infer<typeof appendInput>,
) {
  const block = await planServiceEdit(tx, [], {
    ...input,
    change: [],
    remove: [],
  })
  const changes = atTop(current, placeAppend(current, block.changes))
  const after = withEdit(current, changes)
  if (exceedsRoomLimits(current, after))
    throw new SceneInputError("This append exceeds the drawing limit.")
  return { changes, after, files: block.files }
}

async function inverse(
  tx: Tx,
  id: string,
  current: SceneElement[],
  changes: SceneElement[],
): Promise<Inverse> {
  const byId = new Map(current.map((el) => [el.id, el]))
  const originals: SceneElement[] = []
  const additions: string[] = []
  for (const change of changes) {
    const old = byId.get(change.id)
    if (old) originals.push(old)
    else additions.push(change.id)
  }
  // A later Room sweep may drop a removed image. Keep its bytes with just
  // the latest inverse so rollback remains possible after that sweep.
  const removed = originals.filter((el) => el.type === "image")
  const saved = await loadImageFiles(tx, id, removed)
  if (saved.size !== referencedFileIds(removed).size)
    throw new ToolRefused(
      "An image is still missing. Retry after its upload finishes.",
    )
  return {
    originals,
    additions,
    files: [...saved.values()].map((file) => ({
      fileId: file.id,
      mimeType: file.mimeType,
      dataUrl: file.dataURL,
    })),
  }
}

async function reverse(
  tx: Tx,
  space: string,
  current: SceneElement[],
  input: z.infer<typeof rollbackInput>,
) {
  const [change] = await tx
    .select({ undo: drawingChanges.undo })
    .from(drawingChanges)
    .where(
      and(
        eq(drawingChanges.id, input.changeId),
        eq(drawingChanges.drawingId, input.id),
        eq(drawingChanges.space, space),
        eq(drawingChanges.kind, "edit"),
        eq(drawingChanges.revision, input.baseRevision),
      ),
    )
  if (!change?.undo)
    throw new ToolRefused(
      "ROLLBACK_UNAVAILABLE: only the latest unchanged service edit can be reversed.",
    )
  const undo: Inverse = JSON.parse(change.undo)
  const byId = new Map(current.map((el) => [el.id, el]))
  const fresh = (id: string, previous?: SceneElement) => {
    const el = byId.get(id)
    if (!el) throw new ToolRefused("ROLLBACK_UNAVAILABLE: scene has changed.")
    return {
      ...(previous ?? { ...el, isDeleted: true }),
      version: el.version + 1,
      versionNonce: randomInt(1, 2 ** 31),
      updated: Date.now(),
    }
  }
  const changes = [
    ...undo.originals.map((el) => fresh(el.id, el)),
    ...undo.additions.map((id) => fresh(id)),
  ]
  const after = withEdit(current, changes)
  if (exceedsRoomLimits(current, after))
    throw new ToolRefused("Rollback exceeds the drawing limit.")
  return { changes, after, files: undo.files }
}

/** The drawing row is already locked, as in saveRoomFile. Never overwrite
 * existing bytes: imported files can have arbitrary valid file IDs. */
async function storeFiles(
  tx: Tx,
  drawingId: string,
  files: RoomFile[],
  restoring: boolean,
) {
  if (!files.length) return
  const { MAX_IMAGE_BYTES } = await import("@/features/collab/image-cap")
  const held = await storedImages(tx, drawingId)
  const existing = await tx
    .select()
    .from(drawingFiles)
    .where(
      and(
        eq(drawingFiles.drawingId, drawingId),
        inArray(
          drawingFiles.fileId,
          files.map((f) => f.fileId),
        ),
      ),
    )
  const rows = []
  for (const { fileId, mimeType, dataUrl } of files) {
    const bytes = dataUrlToBytes(dataUrl)
    const before = existing.find((f) => f.fileId === fileId)
    if (before) {
      if (before.mimeType !== mimeType || !before.bytes.equals(bytes))
        throw new ToolRefused("A stored image has conflicting bytes.")
      continue
    }
    held.bytes += bytes.length
    if (
      held.bytes > MAX_DRAWING_IMAGE_BYTES ||
      (!restoring && bytes.length > MAX_IMAGE_BYTES)
    )
      throw new ToolRefused("Image storage limit exceeded.")
    rows.push({
      id: randomUUID(),
      drawingId,
      fileId,
      mimeType,
      bytes,
      createdAt: new Date(),
    })
  }
  if (rows.length) await tx.insert(drawingFiles).values(rows)
}

const conflict = () =>
  new ToolRefused(
    "REVISION_CONFLICT: reread the affected content and replan. Do not substitute a newer revision without checking the changes.",
  )

function checkedSelection(
  current: SceneElement[],
  input: z.infer<typeof commitInput>,
) {
  if (!input.baseRevision.startsWith("selection:")) return null
  if (
    !input.change.length ||
    input.remove.length ||
    input.add.length ||
    input.images.length ||
    input.brief ||
    input.gallery
  )
    throw new ToolRefused(
      "A selectionRevision requires change only. For mixed operations use the whole drawing revision.",
    )
  const scope = selectionSnapshot(
    input.id,
    current,
    input.change.map((item) => item.id),
  )
  if (scope?.revision !== input.baseRevision) throw conflict()
  return scope.covered
}

/** Check both sides of the Room gate. A revocation, move, trash, stale
 * revision or failed insert rolls back the receipt, scene, files and log. */
export async function writeServiceEdit(
  db: Db,
  client: ServiceClient,
  input: Request,
) {
  const { id, summary } = input
  const space = client.spaceIds[0]
  if (client.serviceRole !== "edit" || space === PRIVATE_SPACE)
    throw new ToolRefused("Service editing unavailable.")
  const visible = and(
    eq(drawings.id, id),
    eq(drawings.space, space),
    isNull(drawings.deletedAt),
    editableBy(drawings, client),
  )
  const [found] = await db
    .select({ id: drawings.id })
    .from(drawings)
    .where(visible)
  if (!found) throw new ToolRefused("Drawing not found.")
  const rollback = "changeId" in input
  const append = "appendOnly" in input
  const kind = rollback ? "rollback" : "edit"
  // A retry can be picked up by another worker on this same connection.
  // Cursor routing never changes the operation identity or undo payload.
  const { cursorId: worker, ...operation } = input
  const request = requestFor(client, kind, operation)
  const result = await commitRoomChange(rooms, id, async (current) =>
    db.transaction(async (tx) => {
      const [drawing] = await tx
        .select({ data: drawings.data })
        .from(drawings)
        .where(visible)
        .for("update")
      if (!drawing || !(await serviceGrantActive(tx, client)))
        throw new ToolRefused("Drawing not found or service access ended.")
      const previous = await reserve(tx, client, request)
      if (previous) return { result: { ...previous[0], replayed: true } }
      const stored = parseStoredObject(drawing.data)
      if (!stored) throw new ToolRefused("Drawing is unreadable.")
      const { elements: raw, ...envelope } = stored
      const persisted = toRoomElements(raw)
      if (
        raw !== undefined &&
        (!Array.isArray(raw) || raw.length !== persisted.length)
      )
        throw new ToolRefused("Drawing is unreadable.")
      // A client can narrow the precondition, never the Room/storage invariant.
      const beforeRevision = sceneRevision(current)
      if (sceneRevision(persisted) !== beforeRevision) throw conflict()
      const covered =
        rollback || append ? null : checkedSelection(current, input)
      if (!append && !covered && beforeRevision !== input.baseRevision)
        throw conflict()
      const { changes, after, files } = rollback
        ? await reverse(tx, space, current, input)
        : append
          ? await planAppend(tx, current, input)
          : await planServiceEdit(tx, current, input)
      // Even a future planner must not update an existing unguarded object.
      const existingIds = new Set(current.map((el) => el.id))
      if (
        covered &&
        changes.some((el) => existingIds.has(el.id) && !covered.has(el.id))
      )
        throw conflict()
      // Labels are changed through the parent. Return only addressable ids.
      const createdIds = rollback
        ? []
        : changes
            .filter((el) => !existingIds.has(el.id) && !el.containerId)
            .map((el) => el.id)
      const undo = rollback
        ? null
        : JSON.stringify(await inverse(tx, id, current, changes))
      await storeFiles(tx, id, files, rollback)
      const updated = await tx
        .update(drawings)
        .set({
          data: JSON.stringify({ ...envelope, elements: after }),
          searchText: sceneText(after),
          updatedAt: new Date(),
        })
        .where(visible)
        .returning({ id: drawings.id })
      if (!updated.length) throw new ToolRefused("Drawing not found.")
      const receipt = await recordChange(tx, client, {
        requestId: request.id,
        drawingId: id,
        position: 0,
        space,
        summary,
        kind,
        beforeRevision,
        createdIds: createdIds.length ? createdIds : null,
        ...describeScene(after),
        undo,
        rollbackOf: rollback ? input.changeId : null,
      })
      return {
        result: { ...receipt, replayed: false },
        changes,
        envelope,
        activity: activityFor(
          client,
          id,
          space,
          rollback ? "rollback" : append ? "add" : editKind(input),
          changes,
          worker,
        ),
      }
    }),
  )
  if (!result.replayed) notifySpaces(client.id, [space], LISTS_CHANGED)
  return result
}
