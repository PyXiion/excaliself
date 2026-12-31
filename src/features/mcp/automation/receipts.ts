import { createHash, randomUUID } from "node:crypto"
import {
  and,
  desc,
  eq,
  isNotNull,
  isNull,
  ne,
  notInArray,
  sql,
} from "drizzle-orm"
import { z } from "zod"
import type { Db } from "@/db"
import { automationRequests, drawingChanges, drawings } from "@/db/schema"
import type {
  ServiceClient,
  ServiceRole,
} from "@/features/access-tokens/tokens"
import type { SceneElement } from "@/features/collab/protocol"
import { RoomBusyError } from "@/features/collab/room-session"
import { referencedFileIds } from "@/features/drawings/scene-write"
import type { Tx } from "@/features/folders/tree-lock"
import { editableBy, visibleLiveTo } from "@/features/spaces/access"
import { SceneInputError } from "../scene/skeleton"
import { ToolRefused } from "../tool-error"

export const conflict = () =>
  new ToolRefused(
    "REVISION_CONFLICT: reread the affected content and replan. Do not substitute a newer revision without checking the changes.",
  )

export type Client = {
  id: string
  spaceIds: string[] | null
  client: string
  credentialId?: string
  oauthAccessHash?: string
  serviceRole?: ServiceRole | null
}

/** Keep the credential's scope on every query, including an admin issuer. */
export function asService(client: Client): ServiceClient | null {
  if (!client.serviceRole) return null
  if (
    !client.credentialId ||
    client.spaceIds?.length !== 1 ||
    !client.spaceIds[0] ||
    client.spaceIds[0] === "private"
  )
    throw new ToolRefused("Invalid service scope.")
  return {
    id: client.id,
    client: client.client,
    credentialId: client.credentialId,
    oauthAccessHash: client.oauthAccessHash,
    serviceRole: client.serviceRole,
    spaceIds: [client.spaceIds[0]],
  }
}

export const key = z
  .string()
  .regex(/^[A-Za-z0-9_-][A-Za-z0-9._:-]{0,127}$/)
  .describe(
    "One unique key per operation. Retry with the identical request and key, including after a timeout.",
  )
export const revisionSchema = z.string().regex(/^[0-9a-f]{64}$/)
export const identifier = z
  .string()
  .min(1)
  .max(200)
  .refine((s) => !s.includes("\0"))

const hash = (value: unknown) =>
  createHash("sha256").update(JSON.stringify(value)).digest("hex")

export function sceneRevision(elements: readonly SceneElement[]) {
  return hash(elements)
}

/** Includes order, tombstones and versions. Independent of metadata-only
 * updates, a Room's save time and browser viewport. */
export function describeScene(elements: readonly SceneElement[]) {
  return {
    revision: sceneRevision(elements),
    elements: elements.filter((e) => !e.isDeleted).length,
    images: referencedFileIds(elements).size,
  }
}

type Stats = ReturnType<typeof describeScene>
type Change = typeof drawingChanges.$inferInsert
type Receipt = Stats & {
  id: string
  changeId: string
  space: string
  createdIds?: string[]
}

export function requestFor(
  client: Client,
  kind: Change["kind"],
  input: { idempotencyKey: string },
  count = 1,
) {
  return {
    id: hash([
      client.id,
      client.credentialId ?? client.client,
      input.idempotencyKey,
    ]),
    digest: hash([kind, input]),
    count,
  }
}

/** The unique index serializes duplicate requests, including uncommitted ones.
 * A rollback releases the key. A completed request returns only receipts
 * still accessible in the original space, in the original input order. */
export async function reserve(
  tx: Tx,
  client: Client,
  request: ReturnType<typeof requestFor>,
): Promise<Receipt[] | null> {
  const created = await tx
    .insert(automationRequests)
    .values(request)
    .onConflictDoNothing()
    .returning({ id: automationRequests.id })
  if (created.length) return null
  const [existing] = await tx
    .select()
    .from(automationRequests)
    .where(eq(automationRequests.id, request.id))
  if (!existing || existing.digest !== request.digest)
    throw new ToolRefused(
      "KEY_REUSED: choose a new idempotencyKey for a different request.",
    )
  const rows = await tx
    .select({
      id: drawingChanges.drawingId,
      changeId: drawingChanges.id,
      createdIds: drawingChanges.createdIds,
      space: drawingChanges.space,
      revision: drawingChanges.revision,
      elements: drawingChanges.elements,
      images: drawingChanges.images,
    })
    .from(drawingChanges)
    .innerJoin(drawings, eq(drawings.id, drawingChanges.drawingId))
    .where(
      and(
        eq(drawingChanges.requestId, request.id),
        eq(drawingChanges.space, drawings.space),
        isNull(drawings.deletedAt),
        editableBy(drawings, client),
      ),
    )
    .orderBy(drawingChanges.position)
  if (rows.length !== existing.count)
    throw new ToolRefused(
      "REPLAY_UNAVAILABLE: the original drawings are no longer available. Nothing was recreated.",
    )
  return rows.map(({ createdIds, ...row }) =>
    createdIds ? { ...row, createdIds } : row,
  )
}

export async function recordChange(
  tx: Tx,
  client: Client,
  change: Omit<
    Change,
    "id" | "userId" | "client" | "credentialId" | "createdAt"
  >,
): Promise<Receipt> {
  const id = randomUUID()
  if (change.kind !== "import") {
    // Keep up to 16 small guarded inverses in this Space. A large inverse
    // (including restored image bytes) only survives until the next write.
    // A successful rollback consumes its own inverse even when it was older.
    const keep = await tx
      .select({ id: drawingChanges.id })
      .from(drawingChanges)
      .where(
        and(
          eq(drawingChanges.drawingId, change.drawingId),
          eq(drawingChanges.space, change.space),
          isNotNull(drawingChanges.undoRevision),
          isNotNull(drawingChanges.undo),
          change.rollbackOf
            ? ne(drawingChanges.id, change.rollbackOf)
            : undefined,
        ),
      )
      .orderBy(desc(drawingChanges.createdAt), desc(drawingChanges.id))
      .limit(change.undoRevision ? 15 : 16)
    await tx
      .update(drawingChanges)
      .set({ undo: null, undoRevision: null })
      .where(
        and(
          eq(drawingChanges.drawingId, change.drawingId),
          isNotNull(drawingChanges.undo),
          keep.length
            ? notInArray(
                drawingChanges.id,
                keep.map((row) => row.id),
              )
            : undefined,
        ),
      )
  }
  await tx.insert(drawingChanges).values({
    ...change,
    id,
    userId: client.id,
    credentialId: client.credentialId,
    client: client.client,
  })
  const { drawingId, space, revision, elements, images, createdIds } = change
  return {
    id: drawingId,
    space,
    changeId: id,
    revision,
    elements,
    images,
    ...(createdIds && { createdIds }),
  }
}

export async function history(
  db: Db,
  client: Client,
  id: string,
  limit: number,
) {
  const [visible] = await db
    .select({ id: drawings.id })
    .from(drawings)
    .where(and(eq(drawings.id, id), visibleLiveTo(drawings, client)))
  if (!visible) throw new ToolRefused("Drawing not found.")
  const log = await db
    .select({
      changeId: drawingChanges.id,
      kind: drawingChanges.kind,
      client: drawingChanges.client,
      summary: drawingChanges.summary,
      at: drawingChanges.createdAt,
      beforeRevision: drawingChanges.beforeRevision,
      revision: drawingChanges.revision,
      rollbackOf: drawingChanges.rollbackOf,
      hasInverse: sql<boolean>`${drawingChanges.undo} is not null`,
      elements: drawingChanges.elements,
      images: drawingChanges.images,
    })
    .from(drawingChanges)
    .innerJoin(drawings, eq(drawings.id, drawingChanges.drawingId))
    .where(
      and(
        eq(drawings.id, id),
        eq(drawingChanges.space, drawings.space),
        visibleLiveTo(drawings, client),
      ),
    )
    .orderBy(desc(drawingChanges.createdAt), desc(drawingChanges.id))
    .limit(limit)
  return { id, changes: log }
}

/** The SDK forwards thrown messages. Never echo a database error or its
 * parameters, which may include a whole drawing or a service token hash. */
export function safeError(error: unknown): string {
  if (error instanceof RoomBusyError)
    return "DRAWING_BUSY: wait briefly and retry the identical request with the same idempotencyKey."
  if (error instanceof ToolRefused || error instanceof SceneInputError)
    return error.message.slice(0, 1500)
  return "Operation failed. Check the drawing and retry with the same idempotencyKey."
}
