import { expect, test, vi } from "vitest"
import type { SceneElement, ServerMessage } from "./protocol"
import {
  closeAllRooms,
  commitRoomChange,
  createRoomRegistry,
  joinRoom,
  RoomBusyError,
  type RoomPeer,
  receiveFromPeer,
  roomElements,
  type SceneSaver,
} from "./room-session"

const drawing = "studio"

async function open(elements: SceneElement[] = []) {
  const save = vi.fn<SceneSaver>(async () => undefined)
  const rooms = createRoomRegistry(
    async () => ({
      readable: true,
      access: { space: "team", createdBy: null },
      saveState: { envelope: {}, fileIds: null, sweptAt: 0 },
      elements,
    }),
    save,
  )
  const sent: ServerMessage[] = []
  const published: ServerMessage[] = []
  const peer: RoomPeer = {
    id: "editor",
    bufferedAmount: 0,
    send: (frame) => sent.push(JSON.parse(frame)),
    publish: (_, frame) => published.push(JSON.parse(frame)),
    close: vi.fn(),
    subscribe: vi.fn(),
  }
  await joinRoom(rooms, drawing, peer, {
    userId: "editor",
    sessionId: "live-tab",
    displayName: "Editor",
    image: null,
    canEdit: true,
    spaces: new Map([["team", "edit"]]),
  })
  sent.length = published.length = 0
  return { rooms, peer, sent, published, save }
}

test("a peer delta between queued commits survives a conflict and corrects a stale resend", async () => {
  const a = { id: "a", version: 1, versionNonce: 1, index: "a0" }
  const b = { ...a, id: "b", index: "a1" }
  const c = { ...a, id: "c", index: "a2" }
  const first = { ...a, version: 2 }
  const manual = { ...b, version: 2 }
  const last = { ...c, version: 2 }
  const { rooms, peer, sent, published, save } = await open([a, b, c])

  // Enqueue the entire sequence before the first transaction can resolve.
  const left = commitRoomChange(rooms, drawing, async () => ({
    result: "left",
    changes: [first],
  }))
  const stroke = receiveFromPeer(
    rooms,
    drawing,
    peer,
    JSON.stringify({
      type: "SCENE_UPDATE",
      payload: { elements: [a, manual], seq: 17 },
    }),
  )
  const failed = commitRoomChange(rooms, drawing, async (current) => {
    expect(save.mock.calls.map(([, scene]) => scene)).toEqual([
      [first, manual, c],
    ])
    expect(current).toEqual([first, manual, c])
    throw new Error("Stale selection")
  })
  const read = roomElements(rooms, drawing)
  const right = commitRoomChange(rooms, drawing, async (current) => {
    expect(current).toEqual([first, manual, c])
    return { result: "right", changes: [last] }
  })

  await Promise.all([
    expect(left).resolves.toBe("left"),
    expect(stroke).resolves.toBe("ok"),
    expect(failed).rejects.toThrow("Stale selection"),
    expect(read).resolves.toEqual([first, manual, c]),
    expect(right).resolves.toBe("right"),
  ])
  expect(await roomElements(rooms, drawing)).toEqual([first, manual, last])
  const update = (element: SceneElement) => ({
    type: "SCENE_UPDATE",
    payload: { elements: [element] },
  })
  expect(published).toEqual([update(manual)])
  expect(sent).toEqual([
    update(first),
    update(first), // Correction of a, sent to its stale tab only.
    { type: "SCENE_ACK", payload: { seq: 17 } },
    update(last),
  ])
  await closeAllRooms(rooms)
  expect(save).toHaveBeenCalledOnce()
  expect(rooms.rooms.size).toBe(0)
})

test("a full service queue leaves presence and other drawings responsive, then recovers", async () => {
  const { rooms, peer, sent } = await open()
  let release!: () => void
  const hold = new Promise<void>((resolve) => {
    release = resolve
  })
  const pending = Array.from({ length: 8 }, (_, result) =>
    commitRoomChange(rooms, drawing, async () => {
      await hold
      return { result }
    }),
  )
  const overflow = vi.fn(async () => ({ result: "retry" }))
  try {
    const refused = commitRoomChange(rooms, drawing, overflow)
    await expect(refused).rejects.toBeInstanceOf(RoomBusyError)
    await expect(refused).rejects.toThrow("Drawing busy")
    expect(overflow).not.toHaveBeenCalled()
    await receiveFromPeer(rooms, drawing, peer, '{"type":"PING","payload":{}}')
    expect(sent).toEqual([{ type: "PONG", payload: {} }])
    await expect(
      commitRoomChange(rooms, "another", async () => ({ result: "other" })),
    ).resolves.toBe("other")
  } finally {
    release()
    await Promise.all(pending)
  }
  await expect(commitRoomChange(rooms, drawing, overflow)).resolves.toBe(
    "retry",
  )
  expect(overflow).toHaveBeenCalledOnce()
  await closeAllRooms(rooms)
  expect(rooms.rooms.size).toBe(0)
})
