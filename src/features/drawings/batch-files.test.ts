import { expect, test, vi } from "vitest"
import {
  batchFiles,
  checkBodySize,
  MAX_BATCH_BYTES,
  MAX_GALLERY_IMAGE_BYTES,
} from "./batch-files"

const file = (name: string, size = 1) => ({
  name,
  size,
  text: vi.fn(async () => "{}"),
  base64: vi.fn(async () => "YQ=="),
})
const options = { galleryName: "Pictures", columns: 3 }

test("mixing input files keeps scene and portrait order and uses their names for captions", async () => {
  const files = [
    file("02.Bay.JpG"),
    file("Data.EXCALIDRAW"),
    file("01.svg"),
    file("Flow.excalidraw"),
  ]
  const drawings = await batchFiles(files, options)
  expect(drawings).toEqual([
    { name: "Data", scene: "{}" },
    { name: "Flow", scene: "{}" },
    {
      name: "Pictures",
      gallery: {
        columns: 3,
        images: [
          { caption: "02.Bay", dataUrl: "data:image/jpeg;base64,YQ==" },
          { caption: "01", dataUrl: "data:image/svg+xml;base64,YQ==" },
        ],
      },
    },
  ])
  expect(files[0].text).not.toHaveBeenCalled()
  expect(files[1].base64).not.toHaveBeenCalled()
  expect(
    await batchFiles(files.slice(0, 3), { ...options, attach: true }),
  ).toEqual([{ ...drawings[0], gallery: drawings[2].gallery }])
  await expect(
    batchFiles(files, { ...options, attach: true }),
  ).rejects.toMatchObject({ code: "attach" })
})

test("rejects empty files and over-budget batches before encoding", async () => {
  const large = file("pic.png", MAX_GALLERY_IMAGE_BYTES + 1)
  await expect(batchFiles([large], options)).rejects.toMatchObject({
    code: "size",
  })
  expect(large.base64).not.toHaveBeenCalled()
  await expect(
    batchFiles([file("empty.svg", 0)], options),
  ).rejects.toMatchObject({ code: "file" })
  await expect(batchFiles([file("data.json")], options)).rejects.toMatchObject({
    code: "file",
  })
  const scenes = Array.from({ length: 50 }, () => file("scene.excalidraw"))
  await expect(
    batchFiles([...scenes, file("x.png")], options),
  ).rejects.toMatchObject({ code: "count" })
  expect(scenes[0].text).not.toHaveBeenCalled()
  await expect(
    batchFiles(
      Array.from({ length: 128 }, () => file("x.png")),
      options,
    ),
  ).resolves.toHaveLength(1)
  await expect(
    batchFiles(
      Array.from({ length: 129 }, () => file("x.png")),
      options,
    ),
  ).rejects.toMatchObject({ code: "count" })
  expect(() => checkBodySize("å".repeat(MAX_BATCH_BYTES / 2 + 1))).toThrow(
    /32 MiB/,
  )
})
