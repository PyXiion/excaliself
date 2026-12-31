import { randomUUID } from "node:crypto"
import { and, eq, inArray, isNull } from "drizzle-orm"
import type { Db } from "@/db"
import { drawingFiles, drawings, PRIVATE_SPACE } from "@/db/schema"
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
import { commitRoomChange } from "@/features/collab/room-session"
import {
  parseStoredObject,
  toRoomElements,
} from "@/features/collab/scene-store"
import { dataUrlToBytes } from "@/features/drawings/file-bytes"
import { sceneText } from "@/features/drawings/search"
import type { Tx } from "@/features/folders/tree-lock"
import { notifySpaces } from "@/features/list-updates/notify"
import { LISTS_CHANGED } from "@/features/list-updates/protocol"
import { editableBy } from "@/features/spaces/access"
import { ToolRefused } from "../tool-error"
import { activityFor } from "./activity"
import type { ServiceWrite } from "./edit-input"
import { planCommit } from "./edit-plan"
import {
  conflict,
  describeScene,
  recordChange,
  requestFor,
  reserve,
  sceneRevision,
} from "./receipts"
import { makeUndo, reverse } from "./undo"

export {
  appendInput,
  commitInput,
  rollbackInput,
  serviceEditInput,
} from "./edit-input"
export { changeTargets, planServiceEdit } from "./edit-plan"

function checkedScene(data: string, current: SceneElement[]) {
  const stored = parseStoredObject(data)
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
  return { envelope, beforeRevision }
}

/** Prepare the delta and its journal entry together. A rollback consumes
 * an existing inverse without recording a new one. */
async function prepareWrite(
  tx: Tx,
  client: ServiceClient,
  input: ServiceWrite,
  current: SceneElement[],
  beforeRevision: string,
) {
  const existingIds = new Set(current.map((el) => el.id))
  if ("changeId" in input) {
    const plan = await reverse(tx, client, current, input, beforeRevision)
    return {
      ...plan,
      existingIds,
      activityKind: "rollback" as const,
      journal: {
        rollbackOf: input.changeId,
        createdIds: null,
        undo: null,
        undoRevision: null,
      },
    }
  }

  const plan = await planCommit(tx, current, input, beforeRevision, existingIds)
  // Labels are changed through the parent. Return only addressable ids.
  const createdIds = plan.changes
    .filter((el) => !existingIds.has(el.id) && !el.containerId)
    .map((el) => el.id)
  const inverse = await makeUndo(
    tx,
    input.id,
    current,
    plan.changes,
    plan.after,
    plan.independentUndo,
  )
  return {
    ...plan,
    existingIds,
    journal: {
      rollbackOf: null,
      createdIds: createdIds.length ? createdIds : null,
      ...inverse,
    },
  }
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

/** Check both sides of the Room gate. A revocation, move, trash, stale
 * revision or failed insert rolls back the receipt, scene, files and log. */
export async function writeServiceEdit(
  db: Db,
  client: ServiceClient,
  input: ServiceWrite,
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
  const kind = "changeId" in input ? "rollback" : "edit"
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

      const { envelope, beforeRevision } = checkedScene(drawing.data, current)
      const { changes, after, files, existingIds, activityKind, journal } =
        await prepareWrite(tx, client, input, current, beforeRevision)

      await storeFiles(tx, id, files, kind === "rollback")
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
        ...describeScene(after),
        ...journal,
      })
      return {
        result: { ...receipt, replayed: false },
        changes,
        envelope,
        activity: activityFor(
          client,
          id,
          space,
          activityKind,
          changes,
          worker,
          existingIds,
        ),
      }
    }),
  )
  if (!result.replayed) notifySpaces(client.id, [space], LISTS_CHANGED)
  return result
}
