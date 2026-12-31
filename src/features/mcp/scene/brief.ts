import { z } from "zod"
import type { SceneElement } from "@/features/collab/protocol"
import { type BuiltElement, baseElement, emitFreeText, newId } from "./elements"
import { belowContent, GALLERY_GAP, galleryWidth } from "./gallery"
import { coordinate, SceneInputError } from "./skeleton"
import { FONT_FAMILY, measureText, wrapText } from "./text"

const paragraph = (limit: number) =>
  z
    .string()
    .trim()
    .min(1)
    .max(limit)
    .refine((s) => !s.includes("\0"))
export const briefInput = z
  .strictObject({
    title: paragraph(96),
    subtitle: paragraph(220).optional(),
    theme: z.enum(["ocean", "paper"]).default("ocean"),
    columns: z.literal([1, 2, 3]).default(2),
    sections: z
      .array(
        z.strictObject({
          title: paragraph(72),
          highlight: paragraph(100)
            .optional()
            .describe(
              "A short takeaway or key number supported by the source.",
            ),
          layout: z.enum(["notes", "steps"]).default("notes"),
          items: z.array(paragraph(280)).min(1).max(6),
        }),
      )
      .min(1)
      .max(12),
    x: coordinate.optional(),
    y: coordinate.optional(),
  })
  .describe(
    "Auto-layout an editable project brief. Send a title and 1–12 sections with titles and items. Use steps for a sequence. Each section is a movable group. Omit x and y to append below existing content.",
  )
export type Brief = z.infer<typeof briefInput>

const themes = {
  ocean: {
    ink: "#182D49",
    body: "#354B64",
    subtitle: "#D6E4F3",
    surface: "#FFFFFF",
    border: "#D5DFEB",
    mark: "#79E5CA",
    accents: [
      ["#006F61", "#E1F6EF"],
      ["#3156A8", "#E8EEFF"],
      ["#974318", "#FCEBDB"],
      ["#764592", "#F4EAFB"],
    ],
  },
  paper: {
    ink: "#3C302B",
    body: "#55463B",
    subtitle: "#F9E9D2",
    surface: "#FFFCF6",
    border: "#E4D8C5",
    mark: "#FFBD84",
    accents: [
      ["#99411F", "#FCE7D5"],
      ["#416444", "#E4F0DE"],
      ["#285C7E", "#E2EFF4"],
      ["#89415A", "#F9E3EC"],
    ],
  },
} as const

// One column aligns with three gallery cards, including their gutters.
const GAP = GALLERY_GAP
const PANEL = galleryWidth(3)
const PAD = 32

/** A header or a section stays together when moved on the canvas. Its
 * editable text uses the same glyph metrics as the normal MCP renderer. */
function block(left: number, top: number, width: number) {
  const groupIds = [newId()]
  const elements: BuiltElement[] = []
  const shape = (
    x: number,
    y: number,
    w: number,
    h: number,
    fill: string,
    ellipse = false,
    stroke = fill,
  ) => {
    const el = baseElement(
      newId(),
      ellipse ? "ellipse" : "rectangle",
      { x: left + x, y: top + y, width: w, height: h },
      {
        roughness: 0,
        strokeWidth: 1,
        strokeColor: stroke,
        backgroundColor: fill,
      },
      { roundness: ellipse ? null : { type: 3 }, boundElements: [] },
    )
    elements.push({ ...el, groupIds })
  }
  const text = (
    source: string,
    x: number,
    y: number,
    w: number,
    fontSize: number,
    strokeColor: string,
    center = false,
  ) => {
    const font = { fontFamily: FONT_FAMILY.normal, fontSize }
    const original = source.replace(/\s+/g, " ")
    const wrapped = wrapText(original, font, w - 4)
    const { height } = measureText(wrapped, font)
    const element = emitFreeText({
      id: newId(),
      position: [left + x, top + y],
      skeleton: { type: "text", text: wrapped, strokeColor },
      layout: {
        ...font,
        original,
        text: wrapped,
        width: w,
        height,
        autoResize: false,
        roughness: 0,
        textAlign: center ? "center" : "left",
      },
    })
    elements.push({ ...element, groupIds })
    return Math.ceil(height)
  }
  const finish = (h: number, fill: string, stroke = fill) => {
    const background = baseElement(
      newId(),
      "rectangle",
      { x: left, y: top, width, height: h },
      {
        roughness: 0,
        strokeWidth: 1,
        strokeColor: stroke,
        backgroundColor: fill,
      },
      { roundness: { type: 3 }, boundElements: [] },
    )
    return [{ ...background, groupIds }, ...elements]
  }
  return { shape, text, finish }
}

/** Build an ordinary scene so the same review, approval, revision and undo
 * code applies. A row grows to fit its tallest section. */
export function planBrief(
  brief: Brief | undefined,
  scene: readonly SceneElement[] = [],
): BuiltElement[] {
  if (!brief) return []
  const theme = themes[brief.theme]
  const anchor = belowContent(scene)
  const x = brief.x ?? anchor.x
  let y = brief.y ?? anchor.y
  const columns = Math.min(brief.sections.length, brief.columns)
  const width = columns * PANEL + (columns - 1) * GAP
  const header = block(x, y, width)
  const contentWidth = width - 2 * PAD - 100
  let top = 28
  top += header.text(
    brief.title,
    PAD,
    top,
    contentWidth,
    columns === 1 ? 38 : 46,
    "#FFFFFF",
  )
  if (brief.subtitle)
    top +=
      10 +
      header.text(
        brief.subtitle,
        PAD,
        top + 10,
        contentWidth,
        21,
        theme.subtitle,
      )
  const h = Math.max(132, top + 30)
  for (let i = 0; i < 4; i++)
    header.shape(
      width - PAD - 66 + (i % 2) * 36,
      h / 2 - 33 + Math.floor(i / 2) * 36,
      29,
      29,
      i === 1 ? theme.mark : i === 2 ? "#FFFFFF" : theme.subtitle,
      i === 1 || i === 2,
    )
  const elements = header.finish(h, theme.ink)
  y += h + GAP
  for (let offset = 0; offset < brief.sections.length; offset += columns) {
    const row = brief.sections.slice(offset, offset + columns)
    const w = (width - GAP * (row.length - 1)) / row.length
    const panels = row.map((section, col) => {
      const index = offset + col
      const [accent, tint] = theme.accents[index % theme.accents.length]
      const { shape, text, finish } = block(x + col * (w + GAP), y, w)
      shape(PAD, 28, 52, 40, tint)
      text(String(index + 1).padStart(2, "0"), PAD, 34, 52, 22, accent, true)
      let cursor =
        30 +
        Math.max(
          40,
          text(section.title, PAD + 70, 30, w - PAD * 2 - 70, 28, theme.ink),
        ) +
        20
      if (section.highlight) {
        cursor +=
          text(section.highlight, PAD, cursor, w - PAD * 2, 25, accent) + 18
      }
      const steps = section.layout === "steps"
      for (const [i, item] of section.items.entries()) {
        if (steps) {
          shape(PAD, cursor, 28, 28, accent, true)
          text(String(i + 1), PAD, cursor + 3, 28, 17, "#FFFFFF", true)
        } else shape(PAD + 2, cursor + 8, 9, 9, accent, true)
        const indent = steps ? 42 : 26
        cursor +=
          Math.max(
            28,
            text(
              item,
              PAD + indent,
              cursor,
              w - PAD * 2 - indent,
              20,
              theme.body,
            ),
          ) + 16
      }
      return { finish, height: cursor - 16 + PAD }
    })
    const height = Math.max(...panels.map((p) => p.height))
    for (const panel of panels)
      elements.push(...panel.finish(height, theme.surface, theme.border))
    y += height + GAP
  }
  if (
    elements.some(
      (el) =>
        !Number.isFinite(el.x) ||
        !Number.isFinite(el.y) ||
        Math.abs(el.x) > 100_000 ||
        Math.abs(el.y) > 100_000,
    )
  )
    throw new SceneInputError("Choose a brief position closer to the drawing.")
  return elements
}
