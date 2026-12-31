import { expect, test } from "vitest"
import { MAX_DRAWING_IMAGE_BYTES } from "@/features/collab/room-files"
import {
  belowContent,
  contentBounds,
  galleryInput,
  planPictures,
} from "./gallery"

test("automatic placement accounts for rotated shapes, reversed arrows and deletions", () => {
  const el = {
    id: "block",
    version: 1,
    versionNonce: 7,
    x: 50,
    y: 40,
    width: 100,
    height: 20,
  }
  const all = [
    { ...el, angle: Math.PI / 2 },
    {
      ...el,
      id: "line",
      type: "arrow",
      points: [
        [0, 0],
        [-180, -60],
        [-140, 40],
      ],
    },
    { ...el, id: "trash", y: 400, isDeleted: true },
  ]
  expect(contentBounds(all)).toEqual({ left: -130, top: -20, bottom: 100 })
  expect(belowContent(all)).toEqual({ x: -130, y: 164 })
  expect(belowContent([])).toEqual({ x: 0, y: 0 })
})

const portrait =
  "data:image/svg+xml," +
  encodeURIComponent(
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 60 120"><circle cx="30" cy="30" r="18"/></svg>',
  )
const empty = { fileIds: new Set<string>(), bytes: 0 }
const images = Array.from({ length: 26 }, (_, i) => ({
  dataUrl: portrait,
  caption:
    i === 0
      ? "A very long caption for the first portrait, on multiple lines"
      : `Face ${i + 1}`,
}))

test("lays out 26 grouped portraits with editable captions below existing elements", () => {
  const plan = planPictures([], { images, columns: 6 }, empty, [
    {
      id: "existing",
      x: -120,
      y: -80,
      width: 200,
      height: 90,
      version: 2,
      versionNonce: 3,
    },
  ])
  expect(plan.files).toHaveLength(1)
  expect(plan.elements).toHaveLength(78)
  const cards = plan.elements.filter((el) => el.type === "rectangle")
  const photos = plan.elements.filter((el) => el.type === "image")
  const labels = plan.elements.filter((el) => el.type === "text")
  expect(cards[0]).toMatchObject({ x: -120, y: 74 })
  expect(Number(cards[6].y)).toBeGreaterThan(
    Number(cards[0].y) + Number(cards[0].height),
  )
  expect(new Set(cards.map((card) => card.y)).size).toBe(5)
  expect(new Set(cards.map((card) => card.x)).size).toBe(6)
  expect(new Set(cards.map((card) => String(card.groupIds))).size).toBe(26)
  for (const [i, photo] of photos.entries()) {
    expect(photo).toMatchObject({
      width: 90,
      height: 180,
      status: "pending",
      groupIds: cards[i].groupIds,
    })
    expect(labels[i]).toMatchObject({
      originalText: images[i].caption,
      groupIds: cards[i].groupIds,
    })
    expect(Number(labels[i].y) + Number(labels[i].height)).toBeLessThan(
      Number(cards[i].y) + Number(cards[i].height),
    )
  }
})

test("explicit placements share storage with gallery images and respect a custom origin", () => {
  const placement = { dataUrl: portrait, x: 0, y: 0 }
  const gallery = { images: [{ dataUrl: portrait }], x: 400, y: 200 }
  const plan = planPictures([placement], gallery, empty, [])
  expect(plan.files).toHaveLength(1)
  expect(plan.elements).toHaveLength(3)
  expect(plan.elements[1]).toMatchObject({ x: 400, y: 200 })
  expect(() =>
    planPictures([], gallery, { ...empty, bytes: MAX_DRAWING_IMAGE_BYTES }, []),
  ).toThrow(/over/)
})

test("bounds gallery size and refuses unsupported or unreadable images", () => {
  expect(galleryInput.safeParse({ images, columns: 0 }).success).toBe(false)
  expect(
    galleryInput.safeParse({ images: Array(129).fill(images[0]) }).success,
  ).toBe(false)
  expect(() =>
    planPictures(
      [],
      { images: [{ dataUrl: "https://example.org/photo.png" }] },
      empty,
      [],
    ),
  ).toThrow(/data URL/)
  expect(() =>
    planPictures(
      [],
      { images: [{ dataUrl: "data:image/png;base64,eA==" }] },
      empty,
      [],
    ),
  ).toThrow(/size/)
})
