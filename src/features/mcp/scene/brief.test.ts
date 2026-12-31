import { expect, test } from "vitest"
import { briefInput, planBrief } from "./brief"
import { galleryWidth } from "./gallery"
import { measureText } from "./text"

const section = {
  title: "Navigation and signage",
  highlight: "Four stations",
  items: ["Read the labels from the entrance.", "Review the route."],
}
const base = { title: "Open workshop", sections: [section] }

test("every page stays below rotated content, aligns with the gallery and keeps editable text inside its group", () => {
  const long = "Это длинная строка без ручной расстановки. ".repeat(5)
  const scripts = [
    long,
    "展示の準備".repeat(21),
    "ABCDEFGHIJKLMNOPQRSTUVWXYZ".repeat(9),
  ]
  for (const columns of [1, 2, 3]) {
    const brief = briefInput.parse({
      ...base,
      columns,
      sections: Array.from({ length: 5 }, (_, i) => ({
        ...section,
        layout: i % 2 ? "steps" : "notes",
        items: [scripts[i % 3], ...section.items],
      })),
    })
    const page = planBrief(brief, [
      {
        id: "one",
        version: 1,
        versionNonce: 1,
        x: 0,
        y: 10,
        width: 400,
        height: 20,
        angle: Math.PI / 2,
      },
      { id: "gone", version: 3, versionNonce: 2, y: 30000, isDeleted: true },
    ])
    const header = page[0]
    expect(header.width).toBe(galleryWidth(columns * 3))
    expect(header.y).toBeCloseTo(284)
    expect(new Set(page.map((el) => el.id)).size).toBe(page.length)
    const groups = new Map<string, typeof page>()
    for (const el of page) {
      const key = JSON.stringify(el.groupIds)
      groups.set(key, [...(groups.get(key) ?? []), el])
    }
    expect(groups.size).toBe(6)
    for (const [panel, ...parts] of groups.values()) {
      for (const el of parts) {
        expect(el.x).toBeGreaterThanOrEqual(panel.x)
        expect(el.y).toBeGreaterThanOrEqual(panel.y)
        expect(el.x + el.width).toBeLessThanOrEqual(panel.x + panel.width)
        expect(el.y + el.height).toBeLessThanOrEqual(panel.y + panel.height)
        if (el.type !== "text") continue
        const metrics = measureText(String(el.text), {
          fontSize: Number(el.fontSize),
          fontFamily: Number(el.fontFamily),
        })
        expect(metrics.width).toBeLessThanOrEqual(el.width)
        expect(metrics.height).toBeCloseTo(el.height)
        expect(el.autoResize).toBe(false)
      }
    }
    const cards = [...groups.values()].slice(1).map(([panel]) => panel)
    for (let i = 0; i < cards.length; i++) {
      const rowStart = Math.floor(i / columns) * columns
      expect(cards[i].height).toEqual(cards[rowStart].height)
      if (rowStart > 0)
        expect(cards[i].y).toBeGreaterThan(
          cards[rowStart - 1].y + cards[rowStart - 1].height,
        )
    }
  }
})

test("brief limits reject oversized input, unknown fields and off-canvas positions", () => {
  for (const bad of [
    { title: " " },
    { title: "x\0y" },
    { columns: 4 },
    { theme: "unknown" },
    { sections: [] },
    { sections: Array(13).fill(section) },
    { sections: [{ ...section, items: Array(7).fill("a") }] },
    { sections: [{ ...section, items: ["x".repeat(281)] }] },
    { sections: [{ ...section, html: "content" }] },
  ])
    expect(briefInput.safeParse({ ...base, ...bad }).success).toBe(false)
  expect(() => planBrief(briefInput.parse({ ...base, y: 100000 }))).toThrow(
    "closer",
  )
  expect(planBrief(undefined)).toEqual([])
})
