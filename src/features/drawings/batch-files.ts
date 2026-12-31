// Browser and Node CLI share the same input order, MIME mapping and size
// checks. No server or browser imports here, so the CLI needs no app install.
export const MAX_BATCH_BYTES = 32 * 1024 * 1024
export const MAX_GALLERY_IMAGE_BYTES = 2 * 1024 * 1024
const imageTypes = new Map([
  ["png", "image/png"],
  ["jpg", "image/jpeg"],
  ["jpeg", "image/jpeg"],
  ["gif", "image/gif"],
  ["webp", "image/webp"],
  ["svg", "image/svg+xml"],
])
export const acceptedBatchFiles = [
  ".excalidraw",
  ...[...imageTypes.keys()].map((ext) => `.${ext}`),
].join(",")
export type LocalFile = {
  name: string
  size: number
  text: () => Promise<string>
  base64: () => Promise<string>
}
export type BatchItem = {
  name: string
  scene?: string
  gallery?: { columns?: number; images: { dataUrl: string; caption: string }[] }
}

export class BatchFileError extends Error {
  code: "size" | "file" | "count" | "attach"
  constructor(code: BatchFileError["code"], message: string) {
    super(message)
    this.code = code
  }
}

const extension = (name: string) => name.split(".").at(-1)?.toLowerCase() ?? ""
export const isGalleryImage = (name: string) => imageTypes.has(extension(name))

export function checkBodySize(body: string) {
  if (new TextEncoder().encode(body).byteLength > MAX_BATCH_BYTES)
    throw new BatchFileError(
      "size",
      "Split the request into batches of at most 32 MiB of JSON.",
    )
}

export async function batchFiles(
  files: LocalFile[],
  options: { galleryName: string; columns?: number; attach?: boolean },
): Promise<BatchItem[]> {
  const imageCount = files.filter((file) => isGalleryImage(file.name)).length
  const scenes = files.length - imageCount
  if (
    !files.length ||
    imageCount > 128 ||
    scenes + Number(imageCount > 0 && !options.attach) > 50
  )
    throw new BatchFileError(
      "count",
      "Use up to 50 drawings per batch and 128 pictures per gallery.",
    )
  if (options.attach && (scenes !== 1 || !imageCount))
    throw new BatchFileError(
      "attach",
      "Attach requires one scene and at least one picture.",
    )
  if (
    files.reduce((bytes, file) => bytes + file.size, 0) > MAX_BATCH_BYTES ||
    files.some(
      (file) =>
        isGalleryImage(file.name) && file.size > MAX_GALLERY_IMAGE_BYTES,
    )
  )
    throw new BatchFileError(
      "size",
      "Allow 2 MiB per gallery picture and 32 MiB for the whole JSON request.",
    )
  const drawings: BatchItem[] = []
  const images: NonNullable<BatchItem["gallery"]>["images"] = []
  for (const file of files) {
    const ext = extension(file.name)
    const name = file.name.slice(0, -ext.length - 1).trim() || file.name
    const mime = imageTypes.get(ext)
    if (!file.size || (!mime && ext !== "excalidraw"))
      throw new BatchFileError(
        "file",
        "Choose non-empty .excalidraw, PNG, JPEG, GIF, WebP or SVG files.",
      )
    if (mime) {
      images.push({
        dataUrl: `data:${mime};base64,${await file.base64()}`,
        caption: name.slice(0, 120),
      })
    } else drawings.push({ name: name.slice(0, 200), scene: await file.text() })
  }
  if (images.length) {
    const gallery = { columns: options.columns, images }
    if (options.attach) drawings[0].gallery = gallery
    else drawings.push({ name: options.galleryName.trim(), gallery })
  }
  return drawings
}
