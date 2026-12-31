import { randomInt } from "node:crypto"
import { and, eq } from "drizzle-orm"
import { drawingChanges } from "@/db/schema"
import type { ServiceClient } from "@/features/access-tokens/tokens"
import type { SceneElement } from "@/features/collab/protocol"
import type { RoomFile } from "@/features/collab/room-files"
import { exceedsRoomLimits } from "@/features/collab/room-session"
import { withEdit } from "@/features/drawing-edits/apply"
import { referencedFileIds } from "@/features/drawings/scene-write"
import type { Tx } from "@/features/folders/tree-lock"
import { loadImageFiles } from "../export/scene-data"
import { ToolRefused } from "../tool-error"
import { conflict } from "./receipts"
import { selectionSnapshot } from "./selection"

type Inverse = {
  originals: SceneElement[]
  additions: string[]
  files: RoomFile[]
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

/** Only small, file-free inverses can be kept across later operations.
 * Derive targets from the actual delta including labels and reflowed arrows.
 * The same derivation runs after subsequent edits, inside the Room gate. */
function guard(id: string, elements: readonly SceneElement[], undo: Inverse) {
  const ids = [...undo.originals.map((el) => el.id), ...undo.additions]
  return selectionSnapshot(id, elements, ids)?.revision ?? null
}

export async function makeUndo(
  tx: Tx,
  id: string,
  current: SceneElement[],
  changes: SceneElement[],
  after: SceneElement[],
  independent: boolean,
) {
  const delta = await inverse(tx, id, current, changes)
  const undo = JSON.stringify(delta)
  const undoRevision =
    independent && !delta.files.length && Buffer.byteLength(undo) <= 64 * 1024
      ? guard(id, after, delta)
      : null
  return { undo, undoRevision }
}

export async function reverse(
  tx: Tx,
  client: ServiceClient,
  current: SceneElement[],
  input: { id: string; changeId: string; baseRevision: string },
  beforeRevision: string,
) {
  const [change] = await tx
    .select({
      undo: drawingChanges.undo,
      undoRevision: drawingChanges.undoRevision,
      credentialId: drawingChanges.credentialId,
      userId: drawingChanges.userId,
    })
    .from(drawingChanges)
    .where(
      and(
        eq(drawingChanges.id, input.changeId),
        eq(drawingChanges.drawingId, input.id),
        eq(drawingChanges.space, client.spaceIds[0]),
        eq(drawingChanges.kind, "edit"),
        eq(drawingChanges.revision, input.baseRevision),
      ),
    )
  const advanced = beforeRevision !== input.baseRevision
  if (advanced && !change?.undoRevision) throw conflict()
  if (
    !change?.undo ||
    (advanced &&
      (client.credentialId !== change.credentialId ||
        client.id !== change.userId))
  )
    throw new ToolRefused(
      "ROLLBACK_UNAVAILABLE: this connection cannot reverse that operation.",
    )
  const undo: Inverse = JSON.parse(change.undo)
  if (advanced && guard(input.id, current, undo) !== change.undoRevision)
    throw conflict()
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
