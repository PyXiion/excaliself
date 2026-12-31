import { expect, test } from "vitest"
import type { AgentActivity, AgentMark } from "./agent-activity"
import {
  type ActivityLayer,
  activate,
  dropCursor,
  finishMarks,
  markAge,
  markAt,
  surfaceScale,
} from "./agent-marks"

const blank: ActivityLayer = { cursors: [], marks: [] }
const sample: AgentMark = {
  mode: "create",
  shape: "box",
  x: 10,
  y: 30,
  width: 170,
  height: 100,
  angle: 0,
}
const visit: AgentActivity = {
  agent: "bc3075c1d4ef",
  kind: "add",
  points: [{ x: 60, y: 85, mark: sample }],
}
const check: AgentActivity = {
  agent: visit.agent,
  kind: "check",
  points: [{ x: 60, y: 85 }],
}

test("active verification retargets the pointer without cutting a committed animation short", () => {
  const write = activate(blank, visit, 1, 50)
  const verify = activate(write, check, 2, 80)
  expect(verify.cursors.map((c) => c.kind)).toEqual(["check"])
  expect(verify.marks).toBe(write.marks)
  expect(verify.marks).toHaveLength(1)
  expect(verify.marks[0]).toMatchObject({
    mark: sample,
    color: verify.cursors[0].color,
    start: 50,
  })
  expect(activate(blank, check, 1, 20).marks).toEqual([])
  expect(dropCursor(verify, 1).cursors).toEqual(verify.cursors)
  expect(finishMarks(verify, 1).marks).toHaveLength(0)
  expect(finishMarks(verify, 1).cursors).toEqual(verify.cursors)
})

test("new batches are staggered, keep their agent colors and cannot be cleared by older callbacks", () => {
  const first = activate(
    blank,
    { ...visit, points: [...visit.points, ...visit.points] },
    1,
    100,
  )
  expect(markAge(first.marks[1], 125, false)).toBeLessThan(0)
  expect(markAge(first.marks[0], 125, false)).toBe(25)
  const next = activate(first, { ...visit, agent: "bc3075000000" }, 2, 140)
  expect(next.marks[2].color).not.toBe(next.marks[0].color)
  expect(finishMarks(next, 1)).toEqual(next)
  expect(finishMarks(next, 2).marks).toEqual([])
  let state = next
  for (let i = 3; i < 120; i++) state = activate(state, visit, i, 300 + i)
  expect(state.marks.length).toBeLessThanOrEqual(24)
  expect(state.marks.at(-1)?.sequence).toBe(119)
  expect(activate(state, visit, 120, 8000).marks).toHaveLength(1)
})

test("a reduced-motion batch clears in one step without a trailing cascade", () => {
  const { marks } = activate(
    blank,
    { ...visit, points: Array(6).fill(visit.points[0]) },
    1,
    100,
  )
  for (const mark of marks) {
    expect(markAge(mark, 101, true)).toBe(1)
    expect(markAt(mark.mark.mode, markAge(mark, 841, true), true)).toBeNull()
  }
})

test("a short reveal yields to the actual canvas and reduced motion stays still", () => {
  for (const mode of ["create", "update"] as const) {
    expect(markAt(mode, -1, false)).toBeNull()
    expect(markAt(mode, 40, false)?.progress).toBeLessThan(
      markAt(mode, 320, false)?.progress ?? 0,
    )
    expect(markAt(mode, 840, false)?.progress).toBe(1)
    expect(markAt(mode, 1550, false)).toBeNull()
    expect(markAt(mode, 40, true)).toEqual(markAt(mode, 500, true))
    expect(markAt(mode, 40, true)).toMatchObject({
      progress: 1,
      shine: 0,
      spark: 0,
    })
    expect(markAt(mode, 920, true)).toBeNull()
  }
})

test("the transient display has a pixel budget even on a HiDPI monitor", () => {
  expect(surfaceScale(800, 500, 2)).toBe(2)
  expect(surfaceScale(800, 500, 5)).toBe(2)
  expect(surfaceScale(0, 0, 2)).toBe(1)
  const ratio = surfaceScale(5120, 3200, 3)
  expect(5120 * 3200 * ratio * ratio).toBeLessThanOrEqual(8_000_001)
})
