import { z } from "zod"
import type { Db } from "@/db"
import { serviceGrantActive } from "@/features/access-tokens/tokens"
import {
  MAX_ROOM_ELEMENTS,
  MAX_ROOM_SCENE_BYTES,
} from "@/features/collab/room-session"
import { toRoomElements } from "@/features/collab/scene-store"
import {
  insertPreparedDrawing,
  prepareScene,
} from "@/features/drawings/scene-import"
import { lockPlacement } from "@/features/folders/ownership"
import { notifySpaces } from "@/features/list-updates/notify"
import { LISTS_CHANGED } from "@/features/list-updates/protocol"
import { briefInput, planBrief } from "../scene/brief"
import { withIndices } from "../scene/elements"
import { galleryInput, planPictures } from "../scene/gallery"
import { parseImportedScene } from "../scene/import"
import { SceneInputError } from "../scene/skeleton"
import { ToolRefused } from "../tool-error"
import {
  asService,
  type Client,
  describeScene,
  identifier,
  key,
  recordChange,
  requestFor,
  reserve,
} from "./receipts"

export { MAX_BATCH_BYTES } from "@/features/drawings/batch-files"

const MAX_FILES = 1024

const itemInput = z.strictObject({
  name: identifier.trim().min(1),
  scene: z
    .union([
      z.string().min(1),
      z.looseObject({}).meta({ additionalProperties: true }),
    ])
    .optional()
    .describe(
      "The .excalidraw file including its files, preferably as JSON text.",
    ),
  brief: briefInput.optional(),
  gallery: galleryInput.optional(),
})

export const batchInput = z.strictObject({
  space: identifier.describe(
    "Exact destination Space ID from list_spaces, even with a folder.",
  ),
  folderId: identifier.optional(),
  idempotencyKey: key,
  dryRun: z
    .boolean()
    .default(false)
    .describe(
      "Validate destination, drawings and images without reserving a key or saving.",
    ),
  drawings: z.array(itemInput).min(1).max(50),
})

type Batch = z.infer<typeof batchInput>

function prepareItem(item: z.infer<typeof itemInput>) {
  if (!item.gallery && !item.brief && item.scene === undefined)
    throw new SceneInputError("Provide a scene, a brief or a gallery.")
  const { content, missingImages } = parseImportedScene(
    item.scene ?? { elements: [] },
  )
  if (
    missingImages ||
    content.elements.some((el) => el.type === "image" && !el.fileId)
  )
    throw new SceneInputError(
      "A live image has no file. Embed every image before importing.",
    )
  const originals = toRoomElements(content.elements)
  originals.push(...planBrief(item.brief, originals))
  const existing = prepareScene(content)
  if (existing.skippedImages)
    throw new SceneInputError("An embedded image cannot be stored.")
  const { elements: cards, files } = planPictures(
    [],
    item.gallery,
    {
      fileIds: new Set(existing.files.map((f) => f.fileId)),
      bytes: existing.files.reduce((sum, f) => sum + f.bytes.length, 0),
    },
    originals,
  )
  for (const file of files) {
    const previous = existing.files.find((f) => f.fileId === file.fileId)
    if (previous) {
      if (
        previous.mimeType !== file.mimeType ||
        previous.bytes.toString("base64") !== file.dataUrl.split(",")[1]
      )
        throw new SceneInputError(
          "A gallery image conflicts with an embedded file ID.",
        )
      continue
    }
    content.files[file.fileId] = { dataURL: file.dataUrl }
  }
  // The files land with the scene, so peers can fetch them immediately.
  const elements = withIndices(
    [...originals, ...cards].map((el) =>
      el.type === "image" ? { ...el, status: "saved" } : el,
    ),
  )
  if (
    elements.length > MAX_ROOM_ELEMENTS ||
    Buffer.byteLength(JSON.stringify(elements)) > MAX_ROOM_SCENE_BYTES
  )
    throw new SceneInputError(
      "The scene plus its gallery exceeds the Room limit.",
    )
  const prepared = prepareScene({ ...content, elements })
  const stats = describeScene(elements)
  if (prepared.skippedImages || prepared.files.length !== stats.images)
    throw new SceneInputError("Not all referenced files could be stored.")
  return { name: item.name, prepared, stats }
}

function prepareBatch(input: Batch) {
  let elements = 0
  let files = 0
  return input.drawings.map((item, i) => {
    try {
      const result = prepareItem(item)
      elements += result.stats.elements
      files += result.stats.images
      if (files > MAX_FILES || elements > MAX_ROOM_ELEMENTS)
        throw new SceneInputError(
          `Split this batch. It exceeds ${MAX_FILES} files or ${MAX_ROOM_ELEMENTS} elements in total.`,
        )
      return result
    } catch (error) {
      if (error instanceof SceneInputError)
        throw new SceneInputError(`drawings[${i}]: ${error.message}`)
      throw error
    }
  })
}

/** One destination, one transaction. No partial galleries or placeholders. */
export async function importBatch(db: Db, client: Client, input: Batch) {
  const { space, folderId = null, dryRun } = input
  const items = prepareBatch(input)
  const request = requestFor(client, "import", input, items.length)
  const result = await db.transaction(async (tx) => {
    const target = await lockPlacement(tx, client, folderId, space).catch(
      () => null,
    )
    if (target !== space)
      throw new ToolRefused(
        "Destination unavailable. Check the Space ID, folder and edit permission.",
      )
    const service = asService(client)
    if (service && !(await serviceGrantActive(tx, service)))
      throw new ToolRefused("Service access ended.")
    if (dryRun)
      return {
        saved: false,
        replayed: false,
        drawings: items.map(({ name, stats: { elements, images } }) => ({
          name,
          space,
          elements,
          images,
        })),
      } as const
    const previous = await reserve(tx, client, request)
    if (previous)
      return { saved: true, replayed: true, drawings: previous } as const
    const rows = []
    for (const [position, { name, prepared, stats }] of items.entries()) {
      const now = new Date()
      const drawingId = await insertPreparedDrawing(tx, prepared, {
        name,
        space,
        folderId,
        createdBy: client.id,
        createdAt: now,
        updatedAt: now,
      })
      rows.push(
        await recordChange(tx, client, {
          requestId: request.id,
          drawingId,
          position,
          space,
          kind: "import",
          summary: "Batch import",
          ...stats,
        }),
      )
    }
    return { saved: true, replayed: false, drawings: rows } as const
  })
  if (result.saved && !result.replayed)
    notifySpaces(client.id, [space], LISTS_CHANGED)
  return result
}
