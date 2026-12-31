import { expect, test } from "vitest"
import {
  type ActiveCursor,
  type Badge,
  motionAt,
  placeBadge,
  sceneToScreen,
  screenToScene,
  showActivity,
  visibleTip,
} from "./agent-motion"

const points = [
  { x: -3, y: 8 },
  { x: 100, y: 200 },
]
const view = { scrollX: 5, scrollY: -8, zoom: { value: 2 } }

test("a retarget keeps the same scene point across fractional camera changes", () => {
  const point = { x: -240.25, y: 107.375 }
  const first = { scrollX: 15.5, scrollY: -56.62, zoom: { value: 0.35 } }
  const next = { scrollX: 61.5, scrollY: -80.01, zoom: { value: 2.125 } }
  const previous = screenToScene(sceneToScreen(point, first), first)
  const tip = motionAt(points, next, 0, false, previous)
  const mark = sceneToScreen(point, next)
  expect(tip?.x).toBeCloseTo(mark.x, 7)
  expect(tip?.y).toBeCloseTo(mark.y, 7)
})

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
  expect(motionAt(points, view, 4170, false)?.opacity).toBeLessThan(1)
  expect(motionAt(points, view, 4350, false)).toBeNull()
})

test("a new live action glides from the last scene point and stays opaque across a pan", () => {
  const previous = { x: 1, y: 10 }
  expect(motionAt(points, view, 0, false, previous)).toMatchObject({
    x: 12,
    y: 4,
    opacity: 1,
  })
  expect(motionAt(points, view, 185, false, previous)?.x).toBeCloseTo(8)
  expect(motionAt(points, view, 370, false, previous)).toMatchObject({
    x: 4,
    y: 0,
    opacity: 1,
  })
  expect(
    motionAt(points, { ...view, scrollX: 105 }, 370, false, previous),
  ).toMatchObject({ x: 204, y: 0, opacity: 1 })
  expect(motionAt(points, view, 100, true, previous)).toMatchObject({
    x: 210,
    y: 384,
    opacity: 1,
  })
})

test("visible targets keep their coordinates and offscreen arrows point outwards", () => {
  const viewport = { width: 600, height: 400 }
  expect(visibleTip({ x: 5, y: 30, angle: 3 }, viewport)).toEqual({
    x: 5,
    y: 30,
    angle: 3,
    edge: false,
  })
  expect(visibleTip({ x: 930, y: 200, angle: 8 }, viewport)).toEqual({
    x: 578,
    y: 200,
    angle: 135,
    edge: true,
  })
  expect(visibleTip({ x: 300, y: -30, angle: 8 }, viewport)).toEqual({
    x: 300,
    y: 62,
    angle: 45,
    edge: true,
  })
})

test("reduced motion shows a single stationary badge with no effects", () => {
  const still = { x: 210, y: 384, opacity: 1, ring: 0, angle: 0 }
  expect(motionAt(points, view, 0, true)).toEqual(still)
  expect(motionAt(points, view, 1600, true)).toEqual(still)
  expect(motionAt(points, view, 3200, true)).toBeNull()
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
  active = showActivity(active, { ...read(1), points: [points[1]] }, 3)
  expect(active[1]).toMatchObject({
    kind: "read",
    color,
    sequence: 3,
    points: [points[1]],
  })
  active = showActivity(active, { ...read(1), kind: "add" }, 4)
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
