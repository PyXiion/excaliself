import { randomInt } from "node:crypto"
import { and, eq, sql } from "drizzle-orm"
import type { Db } from "@/db"
import { drawingChanges, drawings } from "@/db/schema"
import type { ServiceClient } from "@/features/access-tokens/tokens"
import type { SceneElement } from "@/features/collab/protocol"
import type { RoomFile } from "@/features/collab/room-files"
import { exceedsRoomLimits } from "@/features/collab/room-session"
import { withEdit } from "@/features/drawing-edits/apply"
import { referencedFileIds } from "@/features/drawings/scene-write"
import type { Tx } from "@/features/folders/tree-lock"
import { visibleLiveTo } from "@/features/spaces/access"
import { loadImageFiles } from "../export/scene-data"
import { ToolRefused } from "../tool-error"
import { type Client, conflict } from "./receipts"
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

/** The same visibility rule as drawing_history. Only load the small,
 * guarded inverse. Never send its payload or a credential id to a reader. */
export async function verifyChange(
  db: Db,
  client: Client,
  snapshot: {
    id: string
    space: string
    elements: readonly SceneElement[]
    revision: string
  },
  changeId: string,
) {
  const { id, space, elements, revision } = snapshot
  const [entry] = await db
    .select({
      revision: drawingChanges.revision,
      undoRevision: drawingChanges.undoRevision,
      undo: sql<
        string | null
      >`case when ${drawingChanges.undoRevision} is not null then ${drawingChanges.undo} end`,
    })
    .from(drawingChanges)
    .innerJoin(drawings, eq(drawings.id, drawingChanges.drawingId))
    .where(
      and(
        eq(drawingChanges.id, changeId),
        eq(drawingChanges.drawingId, id),
        eq(drawingChanges.space, space),
        eq(drawings.space, space),
        visibleLiveTo(drawings, client),
      ),
    )
  if (!entry) throw new ToolRefused("Change not found.")
  if (entry.revision === revision) return "current"
  if (!entry.undoRevision || !entry.undo) return "unverified"
  return guard(id, elements, JSON.parse(entry.undo)) === entry.undoRevision
    ? "unchanged"
    : "changed"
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
