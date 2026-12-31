import { expect, test } from "vitest"
import { activityFor, editKind, focusTargets, previewTargets } from "./activity"

const client = { credentialId: "credential", client: "Keep this on the server" }
const card = {
  id: "shape",
  x: 1,
  y: 2,
  width: 100,
  height: 100,
  groupIds: ["one"],
  text: "private text",
}

test("the socket cue has a drawing-specific pseudonym and no credential or board text", () => {
  const one = activityFor(client, "a", "team", "read", [card])
  expect(one).toEqual({
    space: "team",
    cue: {
      agent: expect.stringMatching(/^[0-9a-f]{12}$/),
      kind: "read",
      points: [{ x: 85, y: 98 }],
    },
  })
  expect(activityFor(client, "a", "team", "add", [card])?.cue.agent).toEqual(
    one?.cue.agent,
  )
  expect(
    activityFor(client, "b", "team", "read", [card])?.cue.agent,
  ).not.toEqual(one?.cue.agent)
  expect(
    activityFor({ credentialId: "other" }, "a", "team", "read", [card])?.cue
      .agent,
  ).not.toEqual(one?.cue.agent)
  expect(activityFor({}, "a", "team", "read", [card])).toBeUndefined()
  expect(activityFor(client, "a", "private", "read", [card])).toBeUndefined()
})

test("activity skips tombstones on reads, invalid geometry and bound labels and visits a card once", () => {
  const removed = { x: 0, y: 5, isDeleted: true }
  expect(activityFor(client, "a", "team", "read", [removed])).toBeUndefined()
  expect(
    activityFor(client, "a", "team", "remove", [removed])?.cue.points,
  ).toEqual([{ x: 0, y: 5 }])
  const cue = activityFor(client, "a", "team", "read", [
    { ...card, x: Infinity },
    { type: "text", x: 2, y: 3, containerId: "shape" },
    card,
    { ...card, x: 20 },
    {
      x: 2,
      y: 4,
      points: [
        [0, 0],
        [-4, 10],
      ],
    },
  ])
  expect(cue?.cue.points).toEqual([
    { x: 85, y: 98 },
    { x: -2, y: 14 },
  ])
  const many = Array.from({ length: 32 }, (_, x) => ({ x, y: 0 }))
  const sampled = activityFor(client, "a", "team", "read", many)
  expect(sampled?.cue.points).toHaveLength(6)
  expect(sampled?.cue.points.at(0)).toEqual(many[0])
  expect(sampled?.cue.points.at(-1)).toEqual(many.at(-1))
})

test("worker cursors stay distinct, pseudonymous, per connection and consistent through successive operations", () => {
  const read = activityFor(
    client,
    "a",
    "team",
    "read",
    [card],
    "worker-one",
  )?.cue
  expect(read?.agent).toMatch(/^[0-9a-f]{12}$/)
  expect(JSON.stringify(read)).not.toContain("worker-one")
  for (const kind of [
    "focus",
    "preview",
    "edit",
    "check",
    "export",
    "rollback",
  ] as const)
    expect(
      activityFor(client, "a", "team", kind, [card], "worker-one")?.cue.agent,
    ).toBe(read?.agent)
  expect(
    activityFor(client, "a", "team", "read", [card], "worker-two")?.cue.agent,
  ).not.toBe(read?.agent)
  expect(
    activityFor(
      { credentialId: "other" },
      "a",
      "team",
      "read",
      [card],
      "worker-one",
    )?.cue.agent,
  ).not.toBe(read?.agent)
})

test("focus resolves the requested live ids in order and preview reveals only original locations", () => {
  const second = { ...card, id: "two", x: 30, groupIds: [] }
  const deleted = { ...card, id: "gone", isDeleted: true }
  const all = [card, second, deleted]
  const grouped = [card, { ...second, groupIds: card.groupIds }]
  expect(
    activityFor(
      client,
      "a",
      "team",
      "focus",
      focusTargets(grouped, ["two", "shape"]),
    )?.cue.points,
  ).toEqual([
    { x: 114, y: 98 },
    { x: 85, y: 98 },
  ])
  expect(focusTargets(all, ["two", "shape", "two"])).toEqual([second, card])
  for (const id of ["gone", "unknown"])
    expect(() => focusTargets(all, ["two", id])).toThrow(
      "Focus element not found",
    )
  const draft = { ...second, x: 10_000, text: "pending" }
  expect(previewTargets(all, [draft])).toEqual([second])
  const cue = activityFor(
    client,
    "a",
    "team",
    "preview",
    previewTargets(all, [{ ...draft, id: "addition" }]),
  )
  expect(cue?.cue.points).toHaveLength(2)
  expect(JSON.stringify(cue)).not.toMatch(/10000|pending|gone/)
})

test("only pure additions or removals use a specific label", () => {
  const empty = { change: [], add: [], remove: [], images: [] }
  expect(editKind({ ...empty, gallery: {} })).toBe("add")
  expect(editKind({ ...empty, remove: ["old"] })).toBe("remove")
  expect(editKind({ ...empty, remove: ["old"], add: [{}] })).toBe("edit")
  expect(editKind({ ...empty, change: [{}] })).toBe("edit")
})
