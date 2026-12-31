import { expect, test } from "vitest"
import type { SceneElement } from "@/features/collab/protocol"
import { planEdit } from "../scene/edit"
import { MAX_ELEMENTS } from "../scene/skeleton"
import {
  selectionIds,
  selectionRevisionSchema,
  selectionSnapshot,
} from "./selection"

function box(id: string, fields: Partial<SceneElement> = {}): SceneElement {
  return {
    id,
    type: "rectangle",
    version: 1,
    versionNonce: 1,
    x: 0,
    y: 0,
    width: 120,
    height: 60,
    ...fields,
  }
}
const snapshot = (elements: SceneElement[], ...ids: string[]) =>
  selectionSnapshot("board", elements, ids)
const digest = (elements: SceneElement[], ...ids: string[]) =>
  snapshot(elements, ...ids)?.revision

test("invalid, ambiguous and deleted targets cannot issue a snapshot", () => {
  const shape = box("a")
  const long = "x".repeat(101)
  const scene = [shape, box("deleted", { isDeleted: true }), box(long)]
  for (const ids of [[], [""], ["a", "a"], [long]]) {
    expect(selectionIds.safeParse(ids).success).toBe(false)
    expect(snapshot(scene, ...ids)).toBeNull()
  }
  expect(snapshot(scene, "a", "missing")).toBeNull()
  expect(snapshot(scene, "a", "deleted")).toBeNull()
  expect(snapshot([shape, shape], "a")).toBeNull()
  const revision = digest(scene, "a")
  expect(selectionRevisionSchema.safeParse(revision).success).toBe(true)
  for (const bad of [
    "a".repeat(64),
    `selection:${"A".repeat(64)}`,
    `selection:${"a".repeat(63)}`,
    `${revision}0`,
  ])
    expect(selectionRevisionSchema.safeParse(bad).success).toBe(false)
})

test("undo can protect generated elements beyond the public change limit", () => {
  const scene = Array.from({ length: 1025 }, (_, i) => box(String(i)))
  const ids = scene.map((el) => el.id)
  expect(selectionIds.safeParse(ids.slice(0, MAX_ELEMENTS)).success).toBe(true)
  expect(selectionIds.safeParse(ids.slice(0, MAX_ELEMENTS + 1)).success).toBe(
    false,
  )
  expect(snapshot(scene, ...ids.slice(0, 1024))?.covered.size).toBe(1024)
  expect(snapshot(scene, ...ids)).toBeNull()
})

test("binds the drawing, exact target set, relative layer order and full contents", () => {
  const a = box("a", { groupIds: ["card"] })
  const b = box("b", { groupIds: ["card"] })
  const outside = box("other")
  const scene = [a, outside, b]
  const ids = Object.freeze(["b", "a"])
  const token = selectionSnapshot("board", scene, ids)?.revision
  expect(token).toBeDefined()
  expect(digest(scene, "a", "b")).toBe(token)
  expect(digest([{ ...outside, x: 42 }, a, b, box("new")], "b", "a")).toBe(
    token,
  )
  expect(digest([b, outside, a], "a", "b")).not.toBe(token)
  expect(digest([a, { ...b, width: 14 }], "a", "b")).not.toBe(token)
  expect(selectionSnapshot("other", scene, ids)?.revision).not.toBe(token)
  // The two shapes share the same covered group.
  expect(digest(scene, "a")).not.toBe(token)
  expect(digest(scene, "a")).not.toBe(digest(scene, "b"))
})

// Labels before arrows, no reverse entries on either endpoint.
const drawing = [
  box("label", { type: "text", text: "Start", containerId: "a" }),
  box("arrow-label", { type: "text", text: "Next", containerId: "ab" }),
  box("a"),
  box("b", { x: 300 }),
  box("c", { x: 600 }),
  box("ab", {
    type: "arrow",
    startBinding: { elementId: "a" },
    endBinding: { elementId: "b" },
    points: [
      [0, 0],
      [180, 0],
    ],
  }),
  box("bc", {
    type: "arrow",
    startBinding: { elementId: "b" },
    endBinding: { elementId: "c" },
    points: [
      [0, 0],
      [180, 0],
    ],
  }),
]
test("covers the actual planner's implicit writes, endpoint reads and one hop only", () => {
  const before = snapshot(drawing, "a")
  const plan = planEdit(drawing, {
    change: [{ id: "a", x: 50 }],
    add: [],
    remove: [],
  })
  expect(new Set(plan.elements.map((el) => el.id))).toEqual(
    new Set(["a", "label", "ab", "arrow-label"]),
  )
  expect(before?.covered).toEqual(new Set([...Object.keys(plan.base), "b"]))
  for (const el of drawing) {
    const next = drawing.map((e) => (e === el ? { ...e, versionNonce: 30 } : e))
    expect(digest(next, "a") === before?.revision).toBe(
      ["bc", "c"].includes(el.id),
    )
  }
  expect(snapshot(drawing, "ab")?.covered).toEqual(
    new Set(["ab", "arrow-label", "a", "label", "b"]),
  )
})

test("detects added, dropped and retargeted bindings without relying on version increments", () => {
  const token = digest(drawing, "a")
  const update = (fields: Partial<SceneElement>) =>
    drawing.map((el) => (el.id === "ab" ? { ...el, ...fields } : el))
  for (const changed of [
    update({ startBinding: null }),
    update({ endBinding: { elementId: "c" } }),
    update({ isDeleted: true }),
    [...drawing, box("new-label", { containerId: "a", type: "text" })],
    [
      ...drawing,
      box("new-edge", { endBinding: { elementId: "a" }, type: "arrow" }),
    ],
    [
      ...drawing,
      box("reversed", { boundElements: [{ type: "arrow", id: "a" }] }),
    ],
  ])
    expect(digest(changed, "a")).not.toBe(token)
  expect(
    digest(
      [...drawing, box("deleted", { isDeleted: true, containerId: "a" })],
      "a",
    ),
  ).toBe(token)
  for (const bindings of [
    { boundElements: [{ id: "ab", type: "arrow" }] },
    { boundElementIds: ["ab"] },
  ]) {
    const scene = update({ startBinding: null }).map((el) =>
      el.id === "a" ? { ...el, ...bindings } : el,
    )
    expect(snapshot(scene, "a")?.covered.has("b")).toBe(true)
    expect(snapshot(scene, "a")?.covered.has("arrow-label")).toBe(true)
  }
})

test("includes group peers and parent frames without locking independent cards in the same frame", () => {
  const scene = [
    box("a", { frameId: "frame", groupIds: ["inner", "card"] }),
    box("peer", { groupIds: ["card"] }),
    box("other", { frameId: "frame" }),
    box("frame", { type: "frame", frameId: "parent" }),
    box("parent", { type: "frame", frameId: "frame" }),
  ]
  expect(snapshot(scene, "a")?.covered).toEqual(
    new Set(["a", "frame", "parent", "peer"]),
  )
  const token = digest(scene, "a")
  expect(digest([...scene, box("new", { groupIds: ["inner"] })], "a")).not.toBe(
    token,
  )
  expect(digest([...scene, box("new", { frameId: "frame" })], "a")).toBe(token)
  expect(
    digest([...scene, box("new", { frameId: "frame" })], "frame"),
  ).not.toBe(digest(scene, "frame"))
})

test("guards incoming native links to appended elements and groups", () => {
  const target = box("card-a", { groupIds: ["gallery"] })
  const link = box("reference", {
    link: "https://board.invalid/draw/board?tab=1&element=card%2Da",
  })
  const before = digest([target], target.id)
  const linked = digest([target, link], target.id)
  expect(linked).not.toBe(before)
  expect(digest([target, { ...link, x: 42 }], target.id)).not.toBe(linked)
  expect(
    digest([target, { ...link, link: "?element=gallery" }], target.id),
  ).not.toBe(before)
  expect(digest([target, { ...link, isDeleted: true }], target.id)).toBe(before)
  for (const unrelated of [
    "?element=elsewhere",
    "?name=card-a",
    "https://[?element=card-a",
    "#HTML",
  ]) {
    expect(digest([target, { ...link, link: unrelated }], target.id)).toBe(
      before,
    )
  }
})

test("a Room-sized chain requires a bounded number of scene passes", () => {
  let reads = 0
  const scene = Array.from({ length: 50_000 }, (_, i) => ({
    ...box(String(i)),
    get id() {
      reads++
      return String(i)
    },
    frameId: i ? String(i - 1) : null,
  }))
  const targets = scene.slice(-MAX_ELEMENTS).map((el) => el.id)
  expect(snapshot(scene, ...targets)?.covered.size).toBe(scene.length)
  // Count visits instead of asserting a flaky wall-time budget on shared runners.
  expect(reads).toBeLessThan(12 * scene.length)
})
