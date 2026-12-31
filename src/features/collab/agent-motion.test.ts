import { expect, test } from "vitest"
import {
  type ActiveCursor,
  type Badge,
  motionAt,
  placeBadge,
  showActivity,
} from "./agent-motion"

const points = [
  { x: -3, y: 8 },
  { x: 100, y: 200 },
]
const view = { scrollX: 5, scrollY: -8, zoom: { value: 2 } }

test("motion pauses at real scene coordinates, follows the current camera and fades", () => {
  expect(motionAt(points, view, 0, false)?.opacity).toBe(0)
  expect(motionAt(points, view, 230, false)).toMatchObject({
    x: 4,
    y: 0,
    opacity: 1,
  })
  expect(motionAt(points, view, 775, false)?.x).toBeCloseTo(107)
  expect(motionAt(points, view, 1030, false)).toMatchObject({ x: 210, y: 384 })
  expect(
    motionAt(points, { ...view, scrollX: 0, zoom: { value: 1 } }, 1030, false),
  ).toMatchObject({ x: 100, y: 192 })
  expect(motionAt(points, view, 2320, false)?.opacity).toBeLessThan(1)
  expect(motionAt(points, view, 2500, false)).toBeNull()
})

test("reduced motion shows a single stationary badge with no effects", () => {
  const still = { x: 210, y: 384, opacity: 1, ring: 0, angle: 0 }
  expect(motionAt(points, view, 0, true)).toEqual(still)
  expect(motionAt(points, view, 1600, true)).toEqual(still)
  expect(motionAt(points, view, 1800, true)).toBeNull()
})

test("readers start apart, actions replace a cursor and six simultaneous agents keep distinct accents", () => {
  let active: ActiveCursor[] = []
  const read = (n: number) => ({
    agent: String(n).padStart(12, "0"),
    kind: "read" as const,
    points,
  })
  active = showActivity(active, read(1), 1)
  active = showActivity(active, read(2), 2)
  expect(active[0].points[0]).not.toEqual(active[1].points[0])
  const color = active[0].color
  active = showActivity(active, { ...read(1), kind: "add" }, 3)
  expect(active).toHaveLength(2)
  expect(active[1]).toMatchObject({ kind: "add", points, color })
  for (let i = 4; i <= 12; i++) active = showActivity(active, read(i), i)
  expect(active.map((c) => c.sequence)).toEqual([7, 8, 9, 10, 11, 12])
  expect(new Set(active.map((c) => c.color)).size).toBe(6)
})

test("badges stack without overlap at the edge of a small screen", () => {
  const screen = { width: 355, height: 640 }
  const occupied = new Map<number, Badge>()
  for (let i = 1; i <= 6; i++) {
    const badge = placeBadge(352, 631, 180, screen, occupied, i)
    expect(badge.left).toBeGreaterThanOrEqual(0)
    expect(badge.left + badge.width).toBeLessThanOrEqual(screen.width)
    expect(badge.top + 26).toBeLessThanOrEqual(screen.height)
    for (const other of occupied.values())
      expect(Math.abs(badge.top - other.top)).toBeGreaterThanOrEqual(30)
    occupied.set(i, badge)
  }
  expect(placeBadge(50, 50, 120, screen, occupied, 0)).toMatchObject({
    left: 63,
    top: 63,
  })
})
