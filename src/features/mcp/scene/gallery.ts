import { z } from "zod"
import type { SceneElement } from "@/features/collab/protocol"
import { cleanText } from "./build"
import { baseElement, emitFreeText, newId } from "./elements"
import { type ImagePlacement, planImages, type StoredImages } from "./images"
import { coordinate, MAX_ELEMENTS, SceneInputError } from "./skeleton"
import { FONT_FAMILY, measureText, wrapText } from "./text"

export const galleryInput = z
  .strictObject({
    images: z
      .array(
        z.strictObject({
          dataUrl: z
            .string()
            .min(1)
            .describe(
              "PNG, JPEG, GIF, WebP or SVG data URL with intrinsic dimensions.",
            ),
          caption: z.string().trim().max(120).optional(),
        }),
      )
      .min(1)
      .max(128),
    columns: z.number().int().min(1).max(12).optional(),
    x: coordinate.optional(),
    y: coordinate.optional(),
  })
  .describe(
    "A grid of up to 128 pictures with editable captions. Omit x and y to place it below existing content.",
  )

export type Gallery = z.infer<typeof galleryInput>

const SIDE = 180
const PAD = 12
export const GALLERY_GAP = 20
const GAP = GALLERY_GAP
const CARD = SIDE + PAD * 2
export const galleryWidth = (columns: number) => columns * (CARD + GAP) - GAP
const FONT = { fontFamily: FONT_FAMILY.normal, fontSize: 16 }

/** Account for connectors drawn right-to-left or bottom-to-top, whose
 * local points can be negative despite their positive width and height. */
export function contentBounds(scene: readonly SceneElement[]) {
  let left = Infinity
  let top = Infinity
  let bottom = -Infinity
  for (const el of scene) {
    if (el.isDeleted) continue
    let x = Number(el.x ?? 0)
    let y = Number(el.y ?? 0)
    let width = Number(el.width ?? 0)
    let height = Number(el.height ?? 0)
    if (Array.isArray(el.points) && el.points.length) {
      let x1 = 0,
        y1 = 0,
        x2 = 0,
        y2 = 0
      for (const point of el.points) {
        if (
          !Array.isArray(point) ||
          typeof point[0] !== "number" ||
          typeof point[1] !== "number"
        )
          continue
        x1 = Math.min(x1, point[0])
        y1 = Math.min(y1, point[1])
        x2 = Math.max(x2, point[0])
        y2 = Math.max(y2, point[1])
      }
      x += x1
      y += y1
      width = x2 - x1
      height = y2 - y1
    }
    const angle = Number(el.angle ?? 0)
    const sin = Math.abs(Math.sin(angle))
    const cos = Math.abs(Math.cos(angle))
    const w = Math.abs(width)
    const h = Math.abs(height)
    left = Math.min(left, x + (width - w * cos - h * sin) / 2)
    top = Math.min(top, y + (height - h * cos - w * sin) / 2)
    bottom = Math.max(bottom, y + (height + h * cos + w * sin) / 2)
  }
  return bottom === -Infinity ? null : { left, top, bottom }
}

export function belowContent(scene: readonly SceneElement[]) {
  const bounds = contentBounds(scene)
  return bounds ? { x: bounds.left, y: bounds.bottom + 64 } : { x: 0, y: 0 }
}

/** One pass through the existing image planner for placements and grid.
 * Repeated pictures share both the file and its cost against the cap. */
export function planPictures(
  placements: readonly ImagePlacement[],
  gallery: Gallery | undefined,
  stored: StoredImages,
  current: readonly SceneElement[],
  layout: readonly SceneElement[] = current,
) {
  if (!gallery) return planImages(placements, stored, current)
  const { images } = gallery
  if (placements.length + images.length > MAX_ELEMENTS)
    throw new SceneInputError(
      `Use at most ${MAX_ELEMENTS} pictures in one call.`,
    )
  const plan = planImages(
    [...placements, ...images.map(({ dataUrl }) => ({ dataUrl, x: 0, y: 0 }))],
    stored,
    current,
  )
  const photos = plan.elements.splice(placements.length)
  plan.changes.length = placements.length
  const anchor = belowContent([...layout, ...plan.elements])
  const x = gallery.x ?? anchor.x
  let y = gallery.y ?? anchor.y
  const columns =
    gallery.columns ?? Math.min(8, Math.ceil(Math.sqrt(images.length)))
  for (let start = 0; start < photos.length; start += columns) {
    const row = photos.slice(start, start + columns).map((photo, col) => {
      const original = cleanText(images[start + col].caption ?? "").trim()
      const text = wrapText(original, FONT, SIDE)
      const label = {
        ...FONT,
        ...measureText(text, FONT),
        original,
        text,
        autoResize: false,
        textAlign: "center" as const,
      }
      return { photo, label }
    })
    const lineHeight = Math.max(
      ...row.map(({ label }) => (label.text ? label.height : 0)),
    )
    const cardHeight = CARD + (lineHeight > 0 ? PAD + lineHeight : 0)
    for (const [col, { photo, label }] of row.entries()) {
      const left = x + col * (CARD + GAP)
      const groupIds = [newId()]
      const dx = Number(photo.width)
      const dy = Number(photo.height)
      const scale = SIDE / Math.max(dx, dy)
      const width = dx * scale
      const height = dy * scale
      if (
        !(
          width >= 1 &&
          height >= 1 &&
          Number.isFinite(left) &&
          Number.isFinite(y)
        ) ||
        Math.abs(left) > 100_000 ||
        Math.abs(y) > 100_000
      )
        throw new SceneInputError(
          "Invalid gallery dimensions or position. Check image aspect ratios and give an x and y near the drawing.",
        )
      const card = baseElement(
        newId(),
        "rectangle",
        { x: left, y, width: CARD, height: cardHeight },
        {
          roughness: 0,
          backgroundColor: "#ffffff",
          strokeColor: "#d8dfe8",
          strokeWidth: 1,
        },
        { roundness: { type: 3 }, boundElements: [] },
      )
      plan.elements.push(
        { ...card, groupIds },
        {
          ...photo,
          groupIds,
          width,
          height,
          x: left + (CARD - width) / 2,
          y: y + (CARD - height) / 2,
        },
      )
      if (label.text) {
        plan.elements.push({
          ...emitFreeText({
            id: newId(),
            skeleton: {
              type: "text",
              text: label.text,
              strokeColor: "#263750",
            },
            layout: { ...label, width: SIDE },
            position: [left + PAD, y + CARD],
          }),
          groupIds,
        })
      }
    }
    y += cardHeight + GAP
  }
  plan.changes.push(
    `Add a gallery of ${photos.length} images in ${columns} columns`,
  )
  return plan
}
