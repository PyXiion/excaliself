import type { McpServer } from "@modelcontextprotocol/server"
import { and, eq, sql } from "drizzle-orm"
import { z } from "zod"
import type { Db } from "@/db"
import { drawingFiles, drawings } from "@/db/schema"
import { rooms } from "@/features/collab/room-registry"
import { roomElements } from "@/features/collab/room-session"
import { parseStoredScene } from "@/features/collab/scene-store"
import { referencedFileIds } from "@/features/drawings/scene-write"
import { visibleLiveTo } from "@/features/spaces/access"
import { summarizeScene } from "../summary"
import { cursorId } from "../tool-definitions"
import { ToolRefused } from "../tool-error"
import { batchInput, importBatch } from "./import-batch"
import { showAgent } from "./live"
import {
  type Client,
  describeScene,
  history,
  identifier,
  safeError,
} from "./receipts"
import { selectionIds, selectionSnapshot } from "./selection"
import { verifyChange } from "./undo"

export async function resultOf(run: () => Promise<unknown>) {
  try {
    return {
      content: [{ type: "text" as const, text: JSON.stringify(await run()) }],
    }
  } catch (error) {
    return {
      isError: true,
      content: [{ type: "text" as const, text: safeError(error) }],
    }
  }
}

export async function readCurrent(db: Db, client: Client, id: string) {
  const visible = and(eq(drawings.id, id), visibleLiveTo(drawings, client))
  const [row] = await db
    .select({ space: drawings.space })
    .from(drawings)
    .where(visible)
  if (!row) throw new ToolRefused("Drawing not found.")
  const live = await roomElements(rooms, id)
  // A Room with no seats may have committed and been reaped during the wait.
  // Recheck the Space and fetch the stored fallback after that wait.
  const [drawing] = await db
    .select({ data: drawings.data })
    .from(drawings)
    .where(and(visible, eq(drawings.space, row.space)))
  if (!drawing) throw new ToolRefused("Drawing not found.")
  const scene = parseStoredScene(drawing.data)
  if (!live && !scene.readable) throw new ToolRefused("Drawing is unreadable.")
  return {
    visible,
    space: row.space,
    live: live !== null,
    elements: live ?? scene.elements,
    envelope: scene.envelope,
  }
}

export async function inspectDrawing(
  db: Db,
  client: Client,
  id: string,
  worker?: string,
  elementIds?: string[],
  changeId?: string,
) {
  const { visible, space, live, elements } = await readCurrent(db, client, id)
  const scope = elementIds && selectionSnapshot(id, elements, elementIds)
  if (elementIds && !scope)
    throw new ToolRefused(
      "Selection not found. Reread the drawing and check the element ids.",
    )
  const stats = describeScene(elements)
  const changeStatus =
    changeId &&
    (await verifyChange(
      db,
      client,
      { id, space, elements, revision: stats.revision },
      changeId,
    ))
  const targets = elementIds && new Set(elementIds)
  const files = referencedFileIds(elements)
  const available = await db
    .select({
      id: drawingFiles.fileId,
      bytes: sql`octet_length(${drawingFiles.bytes})`.mapWith(Number),
    })
    .from(drawings)
    .leftJoin(drawingFiles, eq(drawings.id, drawingFiles.drawingId))
    .where(and(visible, eq(drawings.space, space)))
  if (!available.length) throw new ToolRefused("Drawing not found.")
  showAgent(
    client,
    id,
    space,
    "check",
    targets ? elements.filter((el) => targets.has(el.id)) : elements,
    worker,
  )
  let imageBytes = 0
  for (const file of available)
    if (file.id && files.delete(file.id)) imageBytes += file.bytes
  return {
    id,
    space,
    live,
    ...stats,
    ...(changeStatus && { changeId, changeStatus }),
    ...(scope && {
      selection: summarizeScene(
        elements.filter((el) => scope.covered.has(el.id)),
      ),
      ...(client.serviceRole === "edit" && {
        selectionRevision: scope.revision,
      }),
    }),
    imageBytes,
    missingImages:
      files.size +
      elements.filter((e) => !e.isDeleted && e.type === "image" && !e.fileId)
        .length,
    missingFileIds: [...files].slice(0, 20),
  }
}

export function registerBatchTools(
  server: McpServer,
  db: Db,
  client: Client,
  origin: string,
) {
  server.registerTool(
    "import_batch",
    {
      title: "Import a batch of drawings",
      description:
        "Create up to 50 new drawings in one Space, atomically. Give each a name and a .excalidraw scene, an auto-layout brief, a gallery of pictures or a combination. Use the exact Space ID. Missing images fail the entire batch. Try dryRun first, then reuse the same key and payload with dryRun false. Keep MCP calls under 4 MB. Use the batch CLI for up to 32 MB. Inspect each saved drawing with inspect_drawing. Export for an optional visual check.",
      inputSchema: batchInput,
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: true,
      },
    },
    (input) =>
      resultOf(async () => {
        const result = await importBatch(db, client, input)
        if (!result.saved) return result
        return {
          ...result,
          drawings: result.drawings.map((r) => ({
            ...r,
            url: `${origin}/draw/${r.id}`,
          })),
        }
      }),
  )
  server.registerTool(
    "inspect_drawing",
    {
      title: "Check drawing revision and images",
      description:
        "Get the current element revision, counts of live elements and distinct referenced images, stored image bytes and missing images. Includes live Room edits. Pass elementIds to read only those objects and their dependencies. Edit services can use the returned selectionRevision for a change to exactly those ids, even if other objects change. Pass a receipt's changeId to verify a write even after unrelated work.",
      inputSchema: z.strictObject({
        id: identifier,
        cursorId,
        changeId: identifier
          .optional()
          .describe(
            "Check a write in the current Space. changeStatus is current for the exact revision, unchanged or changed for a retained scope, and unverified when that scope is unavailable.",
          ),
        elementIds: selectionIds
          .optional()
          .describe(
            "Up to 500 distinct existing element ids from read_drawing. Omit for the whole scene.",
          ),
      }),
      annotations: { readOnlyHint: true },
    },
    ({ id, cursorId, elementIds, changeId }) =>
      resultOf(() =>
        inspectDrawing(db, client, id, cursorId, elementIds, changeId),
      ),
  )
  server.registerTool(
    "drawing_history",
    {
      title: "Read the automation log",
      description:
        "Recent batch imports, service edits and rollbacks for this drawing in its current Space, newest first. Human canvas edits are not logged here.",
      inputSchema: z.strictObject({
        id: identifier,
        limit: z.number().int().min(1).max(100).default(20),
      }),
      annotations: { readOnlyHint: true },
    },
    ({ id, limit }) => resultOf(() => history(db, client, id, limit)),
  )
}
