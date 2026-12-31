import { createHash, randomBytes } from "node:crypto"
import { eq, sql } from "drizzle-orm"
import { beforeAll, expect, test, vi } from "vitest"
import type { Db } from "@/db"
import { createPreviewDb } from "@/db/preview"
import {
  automationRequests,
  drawingChanges,
  drawingFiles,
  drawings,
  spaces,
  users,
} from "@/db/schema"
import {
  issueServiceToken,
  memberForToken,
  revokeAccessToken,
} from "@/features/access-tokens/tokens"
import {
  type AgentActivity,
  parseServerMessage,
} from "@/features/collab/protocol"
import { rooms } from "@/features/collab/room-registry"
import * as session from "@/features/collab/room-session"
import {
  commitRoomChange,
  joinRoom,
  leaveRoom,
  type RoomPeer,
} from "@/features/collab/room-session"
import { parseStoredScene } from "@/features/collab/scene-store"
import {
  createGrant,
  enableGrantAutomation,
  exchangeCode,
  listGrants,
  memberForOAuthToken,
  refreshTokens,
  registerClient,
  revokeGrant,
} from "@/features/oauth/grants"
import { mcpHandler } from "@/routes/api/mcp"
import { commitInput, writeServiceEdit } from "./edits"
import { whileRendering } from "./live"
import { asService } from "./receipts"

vi.mock("@/db", () => ({
  get db() {
    return db
  },
}))
vi.mock("@/env", () => ({
  env: { MCP_SERVICE_TOKENS: true, MAX_IMAGE_MB: 4, TRUSTED_ORIGINS: [] },
}))
let db: Db
let first: string, second: string

const gallery = {
  images: [
    {
      caption: "Robot",
      dataUrl:
        "data:image/svg+xml," +
        encodeURIComponent(
          '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 72 84"><circle cx="36" cy="30" r="25" fill="#93c5fd"/></svg>',
        ),
    },
  ],
}
async function agent(
  name: string,
  space = "studio",
  role: "edit" | "import" = "edit",
) {
  return issueServiceToken(db, "admin", { name, space, role, days: 1 }, true)
}

beforeAll(async () => {
  db = await createPreviewDb()
  await db.insert(users).values({
    id: "admin",
    role: "admin",
    name: "Owner",
    email: "owner@example.invalid",
  })
  await db.insert(spaces).values([
    { id: "studio", name: "Studio" },
    { id: "other", name: "Other" },
  ])
  first = (await agent("First")).token
  second = (await agent("Second")).token
}, 30000)

async function invoke(name: string, args: object, token = first) {
  const response = await mcpHandler(
    new Request("http://localhost/api/mcp", {
      method: "POST",
      headers: {
        authorization: `Bearer ${token}`,
        accept: "application/json, text/event-stream",
        "content-type": "application/json",
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: { name, arguments: args },
      }),
    }),
  )
  expect(response.status).toBe(200)
  const text = await response.text()
  const { result, error } = JSON.parse(text.match(/^data: (.*)$/m)?.[1] ?? text)
  if (error || result.isError)
    throw new Error(error?.message ?? result.content[0].text)
  if (name === "read_drawing") return result.content[0].text
  return JSON.parse(result.content[0].text)
}

async function create(key: string, images = false) {
  const batch = await invoke("import_batch", {
    space: "studio",
    idempotencyKey: key,
    drawings: [
      {
        name: "Flow",
        scene: {
          elements: [
            {
              type: "rectangle",
              id: "start",
              x: 10,
              y: 20,
              width: 120,
              height: 60,
            },
          ],
          appState: { viewBackgroundColor: "#fefefe" },
        },
        ...(images ? { gallery } : {}),
      },
    ],
  })
  return batch.drawings[0]
}
async function stored(id: string) {
  const [row] = await db.select().from(drawings).where(eq(drawings.id, id))
  return { ...parseStoredScene(row.data), search: row.searchText }
}

test("an opted-in OAuth connection can commit and undo, with a stable journal across token rotation", async () => {
  const redirectUri = "https://agent.example.invalid/callback"
  const { id: clientId } = await registerClient(db, {
    name: "Editor",
    redirectUris: [redirectUri],
  })
  async function connect() {
    const codeVerifier = randomBytes(32).toString("base64url")
    const code = await createGrant(db, {
      userId: "admin",
      clientId,
      redirectUri,
      spaceIds: null,
      codeChallenge: createHash("sha256")
        .update(codeVerifier)
        .digest("base64url"),
    })
    const tokens = await exchangeCode(db, {
      code,
      codeVerifier,
      clientId,
      redirectUri,
    })
    if (!tokens) throw new Error("Missing token pair")
    return tokens
  }
  const original = await connect()
  const [{ id: grantId }] = await listGrants(db, "admin")
  const ordinary = await connect()
  const { id, revision } = await create("oauth-base")
  const edit = { id, cursorId: "planner", change: [{ id: "start", x: 71 }] }
  const args = {
    ...edit,
    baseRevision: revision,
    idempotencyKey: "oauth-edit",
    summary: "Align the start",
  }
  await enableGrantAutomation(
    db,
    "admin",
    { id: grantId, space: "studio", days: 7 },
    true,
  )
  await expect(
    invoke("commit_drawing_edit", args, ordinary.accessToken),
  ).rejects.toThrow()
  expect(
    await invoke("inspect_drawing", { id }, ordinary.accessToken),
  ).toMatchObject({ revision })
  expect(await memberForOAuthToken(db, original.accessToken, true)).toBeNull()
  const rotate = async (refreshToken: string) => {
    const tokens = await refreshTokens(db, { refreshToken, clientId }, true)
    if (!tokens) throw new Error("Missing service tokens")
    return tokens
  }
  const { accessToken, refreshToken } = await rotate(original.refreshToken)
  const denied = await mcpHandler(
    new Request("http://localhost/api/mcp", {
      method: "POST",
      headers: {
        authorization: `Bearer ${accessToken}`,
        origin: "https://untrusted.invalid",
      },
    }),
  )
  expect(denied.status).toBe(403)
  expect((await invoke("list_spaces", {}, accessToken)).spaces).toEqual([
    expect.objectContaining({ id: "studio" }),
  ])
  const batch = {
    space: "studio",
    idempotencyKey: "oauth-create",
    drawings: [{ name: "Portrait", gallery }],
  }
  await expect(
    invoke("import_batch", { ...batch, space: "other" }, accessToken),
  ).rejects.toThrow()
  expect(await invoke("import_batch", batch, accessToken)).toMatchObject({
    saved: true,
  })
  expect(await invoke("preview_drawing_edit", edit, accessToken)).toMatchObject(
    { saved: false, baseRevision: revision },
  )
  const receipt = await invoke("commit_drawing_edit", args, accessToken)
  expect(receipt.replayed).toBe(false)
  expect((await stored(id)).elements[0].x).toBe(71)
  const old = await memberForOAuthToken(db, accessToken, true)
  const queued = old && asService(old)
  if (!queued) throw new Error("Missing active service")
  const next = await rotate(refreshToken)
  const pending = commitInput.parse({
    ...args,
    baseRevision: receipt.revision,
    idempotencyKey: "queued",
  })
  await expect(writeServiceEdit(db, queued, pending)).rejects.toThrow(
    "access ended",
  )
  expect(
    await invoke(
      "commit_drawing_edit",
      { ...args, cursorId: "recovery" },
      next.accessToken,
    ),
  ).toEqual({
    ...receipt,
    replayed: true,
  })
  const history = await invoke("drawing_history", { id }, next.accessToken)
  expect(JSON.stringify(history)).toContain(receipt.changeId)
  expect(JSON.stringify(history)).not.toContain(queued.oauthAccessHash)
  const rollback = {
    id,
    changeId: receipt.changeId,
    baseRevision: receipt.revision,
    idempotencyKey: "oauth-undo",
    summary: "Restore initial position",
  }
  await invoke("rollback_drawing_edit", rollback, next.accessToken)
  expect((await stored(id)).elements[0].x).toBe(10)
  const active = await memberForOAuthToken(db, next.accessToken, true)
  const service = active && asService(active)
  if (!service) throw new Error("Missing renewed service")
  await revokeGrant(db, "admin", grantId)
  await expect(writeServiceEdit(db, service, pending)).rejects.toThrow(
    "access ended",
  )
  expect(await memberForOAuthToken(db, next.accessToken, true)).toBeNull()
  expect(
    await memberForOAuthToken(db, ordinary.accessToken, true),
  ).toMatchObject({ spaceIds: null })
})

test("service reads carry a revision for a direct commit without a PNG", async () => {
  const { id, revision } = await create("direct-base")
  const read = await invoke("read_drawing", { id })
  expect(read).toContain(`revision: ${revision}`)
  const args = {
    id,
    change: [{ id: "start", x: 121 }],
    summary: "Align card",
    idempotencyKey: "direct-move",
  }
  await expect(invoke("commit_drawing_edit", args)).rejects.toThrow()
  const receipt = await invoke("commit_drawing_edit", {
    ...args,
    baseRevision: revision,
  })
  const inspected = await invoke("inspect_drawing", { id })
  expect(inspected.revision).toBe(receipt.revision)
  expect(inspected.revision).not.toBe(revision)
  expect((await stored(id)).elements[0].x).toBe(121)
  await expect(
    invoke("commit_drawing_edit", {
      ...args,
      baseRevision: revision,
      idempotencyKey: "direct-stale",
    }),
  ).rejects.toThrow("REVISION_CONFLICT")
})

async function twoCards(key: string) {
  const result = await invoke("import_batch", {
    space: "studio",
    idempotencyKey: key,
    drawings: [
      {
        name: "Parallel layout",
        scene: {
          elements: ["left", "right"].map((id, col) => ({
            type: "rectangle",
            id,
            x: 10 + col * 440,
            y: 20,
            width: 176,
            height: 84,
          })),
        },
      },
    ],
  })
  return result.drawings[0]
}

async function selectionEdit(
  id: string,
  target: string,
  x: number,
  token = first,
) {
  const { selectionRevision, selection } = await invoke(
    "inspect_drawing",
    {
      id,
      elementIds: [target],
    },
    token,
  )
  expect(selection).toContain(`[id ${target}]`)
  expect(selectionRevision).toMatch(/^selection:[a-f0-9]{64}$/)
  return {
    id,
    change: [{ id: target, x }],
    idempotencyKey: `move-${id}-${target}-${x}`,
    summary: "Move one card",
    baseRevision: selectionRevision,
  }
}

test("independent agents commit from the same snapshot, with replay and a linear audit log", async () => {
  const { id, revision } = await twoCards("independent")
  const left = await selectionEdit(id, "left", 76)
  const right = await selectionEdit(id, "right", 800, second)
  const focus = await invoke("read_drawing", { id, focusIds: ["left"] })
  expect(focus).toContain(`selectionRevision: ${left.baseRevision}`)
  const [a, b] = await Promise.all([
    invoke("commit_drawing_edit", left),
    invoke("commit_drawing_edit", right, second),
  ])
  expect(a.revision).not.toBe(b.revision)
  const after = await stored(id)
  expect(after.elements.map((el) => el.x)).toEqual([76, 800])
  const last = await invoke("inspect_drawing", { id })
  const firstRevision = a.revision === last.revision ? b.revision : a.revision
  const { changes } = await invoke("drawing_history", { id })
  expect(changes).toHaveLength(3)
  expect(changes).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        beforeRevision: revision,
        revision: firstRevision,
      }),
      expect.objectContaining({
        beforeRevision: firstRevision,
        revision: last.revision,
      }),
    ]),
  )
  expect(await invoke("commit_drawing_edit", left)).toEqual({
    ...a,
    replayed: true,
  })
  await expect(
    invoke(
      "commit_drawing_edit",
      {
        ...right,
        baseRevision: revision,
        idempotencyKey: "still-whole",
      },
      second,
    ),
  ).rejects.toThrow("REVISION_CONFLICT")
})

test("a shared target or dependency conflicts atomically, even without preview", async () => {
  const { id } = await twoCards("shared-scope")
  const winner = await selectionEdit(id, "left", 88)
  const loser = await selectionEdit(id, "left", 111, second)
  const group = await invoke("inspect_drawing", {
    id,
    elementIds: ["right", "left"],
  })
  const scope = await invoke("inspect_drawing", { id, elementIds: ["left"] })
  expect(scope.selection).not.toContain("[id right]")
  const both = {
    id,
    change: [
      { id: "left", x: 123 },
      { id: "right", x: 990 },
    ],
    summary: "Group",
    baseRevision: group.selectionRevision,
    idempotencyKey: "both-stale",
  }
  const results = await Promise.allSettled([
    invoke("commit_drawing_edit", winner),
    invoke("commit_drawing_edit", loser, second),
  ])
  expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1)
  expect(results).toContainEqual(
    expect.objectContaining({
      status: "rejected",
      reason: expect.objectContaining({
        message: expect.stringContaining("REVISION_CONFLICT"),
      }),
    }),
  )
  await expect(invoke("commit_drawing_edit", both)).rejects.toThrow(
    "REVISION_CONFLICT",
  )
  expect((await stored(id)).elements[1].x).toBe(450)
  const right = await selectionEdit(id, "right", 870)
  const { revision } = await invoke("inspect_drawing", { id })
  await invoke("commit_drawing_edit", {
    id,
    baseRevision: revision,
    summary: "Bind cards",
    idempotencyKey: "bind-cards",
    add: [{ type: "arrow", from: "left", to: "right" }],
  })
  await expect(invoke("commit_drawing_edit", right)).rejects.toThrow(
    "REVISION_CONFLICT",
  )
  expect((await stored(id)).elements[1].x).toBe(450)
})

test("selection tokens cannot be reused for other ids, drawings, removal, mixed edits, or rollback", async () => {
  const { id, revision } = await twoCards("narrow")
  const other = await twoCards("other-drawing")
  const scope = await selectionEdit(id, "left", 107)
  for (const patch of [
    { id: other.id },
    { change: [{ id: "right", x: 250 }] },
    { remove: ["right"] },
    { add: [{ type: "rectangle" }] },
    { gallery },
    { brief: { title: "Notes", sections: [{ title: "A", items: ["B"] }] } },
  ])
    await expect(
      invoke("commit_drawing_edit", { ...scope, ...patch }),
    ).rejects.toThrow()
  for (const elementIds of [[], ["missing"], ["left", "left"]])
    await expect(
      invoke("inspect_drawing", { id, elementIds }),
    ).rejects.toThrow()
  expect((await invoke("inspect_drawing", { id })).revision).toBe(revision)
  const ok = await invoke("commit_drawing_edit", scope)
  await expect(
    invoke("rollback_drawing_edit", {
      id,
      baseRevision: scope.baseRevision,
      changeId: ok.changeId,
      summary: "Undo",
      idempotencyKey: "no-select-undo",
    }),
  ).rejects.toThrow()
  expect((await stored(id)).elements[0].x).toBe(107)
})

test("a full Room queue signals a safe retry without reserving a key", async () => {
  const { id, revision } = await create("queue-base")
  const input = {
    id,
    baseRevision: revision,
    idempotencyKey: "queue-key",
    summary: "Retry queued edit",
    change: [{ id: "start", x: 33 }],
  }
  let release!: () => void
  const hold = new Promise<void>((resolve) => {
    release = resolve
  })
  const writers = Array.from({ length: 8 }, () =>
    commitRoomChange(rooms, id, async () => {
      await hold
      return { result: null }
    }),
  )
  try {
    await expect(invoke("commit_drawing_edit", input)).rejects.toThrow(
      "DRAWING_BUSY",
    )
  } finally {
    release()
    await Promise.all(writers)
  }
  expect(await invoke("commit_drawing_edit", input)).toMatchObject({
    replayed: false,
  })
})

function block(id: string, label: string) {
  return {
    id,
    summary: label,
    idempotencyKey: `add-${label}`,
    add: [
      {
        type: "rectangle",
        id: "a",
        label,
        x: -230,
        y: 10,
        width: 178,
        height: 82,
      },
      {
        type: "rectangle",
        id: "b",
        label: "Next",
        x: 50,
        y: 10,
        width: 178,
        height: 82,
      },
      { type: "arrow", from: "a", to: "b" },
    ],
  }
}

test("parallel appends reuse local refs in distinct blocks and replay their native ids", async () => {
  const { id } = await twoCards("append-test")
  const original = await stored(id)
  const one = block(id, "Review"),
    two = block(id, "Prototype")
  const [a, b] = await Promise.all([
    invoke("append_drawing", one, first),
    invoke("append_drawing", two, second),
  ])
  expect(a.createdIds).toHaveLength(3)
  expect(new Set([...a.createdIds, ...b.createdIds]).size).toBe(6)
  const { elements } = await stored(id)
  expect(elements.slice(0, 2)).toEqual(original.elements)
  const edges = []
  for (const receipt of [a, b]) {
    const objects = elements.filter((el) => receipt.createdIds.includes(el.id))
    expect(objects.map((el) => el.type)).toEqual([
      "rectangle",
      "rectangle",
      "arrow",
    ])
    const [left, right, arrow] = objects
    expect(arrow.startBinding).toMatchObject({ elementId: left.id })
    expect(arrow.endBinding).toMatchObject({ elementId: right.id })
    expect(Number(right.x) - Number(left.x)).toBe(280)
    expect(Number(left.y)).toBeGreaterThan(104)
    edges.push([Number(left.y), Number(left.y) + Number(left.height)])
    const sel = await invoke("inspect_drawing", {
      id,
      elementIds: receipt.createdIds,
    })
    expect(sel.selection).toContain(receipt === a ? "Review" : "Prototype")
  }
  edges.sort((a, b) => a[0] - b[0])
  expect(edges[1][0]).toBeGreaterThan(edges[0][1])
  expect(await invoke("append_drawing", one, first)).toEqual({
    ...a,
    replayed: true,
  })
  expect((await stored(id)).elements).toEqual(elements)
  await expect(
    invoke("append_drawing", { ...one, summary: "Another" }),
  ).rejects.toThrow("KEY_REUSED")
})

test("append is additive, isolated from existing bindings and restricted to service editors", async () => {
  const { id, revision } = await create("append-only")
  const args = { id, summary: "Isolated", idempotencyKey: "only-new", gallery }
  for (const extra of [
    { change: [{ id: "start", x: 300 }] },
    { remove: ["start"] },
    { baseRevision: revision },
    {
      add: [
        { type: "rectangle", id: "new" },
        { type: "arrow", from: "start", to: "new" },
      ],
    },
    { embeds: [] },
  ])
    await expect(
      invoke("append_drawing", { ...args, ...extra }),
    ).rejects.toThrow()
  for (const client of [
    await agent("Reader", "studio", "import"),
    await agent("Wrong space", "other"),
  ])
    await expect(invoke("append_drawing", args, client.token)).rejects.toThrow()
  expect((await invoke("inspect_drawing", { id })).revision).toBe(revision)
  const result = await invoke("append_drawing", {
    ...args,
    brief: {
      title: "Photo studio",
      sections: [{ title: "Guests", items: ["First robot"] }],
    },
  })
  expect(result.images).toBe(1)
  const after = await stored(id)
  expect(after.elements[0].x).toBe(10)
  expect(after.search).toContain("Photo studio")
  expect((await invoke("inspect_drawing", { id })).missingImages).toBe(0)
})

function undoRequest(receipt: {
  id: string
  revision: string
  changeId: string
}) {
  return {
    id: receipt.id,
    baseRevision: receipt.revision,
    changeId: receipt.changeId,
    idempotencyKey: `undo-${receipt.changeId}`,
    summary: "Undo one independent operation",
  }
}

test("each connection can reverse its own earlier operation after an unrelated edit, with atomic replay", async () => {
  const { id } = await twoCards("selective-undo")
  const [left, right] = await Promise.all([
    selectionEdit(id, "left", 35),
    selectionEdit(id, "right", 779, second),
  ])
  const a = await invoke("commit_drawing_edit", left)
  const b = await invoke("commit_drawing_edit", right, second)
  await expect(
    invoke("rollback_drawing_edit", undoRequest(a), second),
  ).rejects.toThrow("ROLLBACK_UNAVAILABLE")
  const undone = await invoke("rollback_drawing_edit", undoRequest(a))
  const { elements } = await stored(id)
  expect(elements[0]).toMatchObject({ id: "left", x: 10, version: 3 })
  expect(elements[1]).toMatchObject({ id: "right", x: 779, version: 2 })
  const again = await invoke("rollback_drawing_edit", undoRequest(a))
  expect(again).toEqual({ ...undone, replayed: true })
  const { changes } = await invoke("drawing_history", { id })
  expect(changes).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ changeId: a.changeId, hasInverse: false }),
      expect.objectContaining({ changeId: b.changeId, hasInverse: true }),
      expect.objectContaining({
        changeId: undone.changeId,
        beforeRevision: b.revision,
        rollbackOf: a.changeId,
      }),
    ]),
  )
  await invoke("rollback_drawing_edit", undoRequest(b), second)
  expect((await stored(id)).elements.map((el) => el.x)).toEqual([10, 450])
  await expect(
    invoke("rollback_drawing_edit", {
      ...undoRequest(a),
      idempotencyKey: "consumed-undo",
    }),
  ).rejects.toThrow()
})

test("undo of an earlier append only removes its block and respects a later binding", async () => {
  const { id } = await create("append-undo")
  const one = block(id, "Start")
  const two = block(id, "Finish")
  const a = await invoke("append_drawing", one)
  const b = await invoke("append_drawing", two, second)
  const prior = (await stored(id)).elements.filter((el) =>
    b.createdIds.includes(el.id),
  )
  const reversal = await invoke("rollback_drawing_edit", undoRequest(a))
  const after = await stored(id)
  expect(after.elements.filter((el) => !el.isDeleted)).toHaveLength(6)
  expect(after.elements.filter((el) => b.createdIds.includes(el.id))).toEqual(
    prior,
  )
  expect(after.search).not.toContain("Start")
  expect(after.search).toContain("Finish")
  expect(await invoke("append_drawing", one)).toEqual({ ...a, replayed: true })
  await invoke("commit_drawing_edit", {
    id,
    baseRevision: reversal.revision,
    add: [{ type: "arrow", from: "start", to: b.createdIds[0] }],
    summary: "Link to the second block",
    idempotencyKey: "link-finish",
  })
  await expect(
    invoke("rollback_drawing_edit", undoRequest(b), second),
  ).rejects.toThrow("REVISION_CONFLICT")
  expect(
    (await stored(id)).elements.filter((el) => !el.isDeleted),
  ).toHaveLength(7)
})

test("a stale guarded inverse cannot replace a later edit of the same object", async () => {
  const { id } = await create("undo-overlap")
  const a = await invoke(
    "commit_drawing_edit",
    await selectionEdit(id, "start", 20),
  )
  const b = await invoke(
    "commit_drawing_edit",
    await selectionEdit(id, "start", 30, second),
    second,
  )
  await expect(invoke("rollback_drawing_edit", undoRequest(a))).rejects.toThrow(
    "REVISION_CONFLICT",
  )
  expect((await stored(id)).elements[0].x).toBe(30)
  await invoke("rollback_drawing_edit", undoRequest(b), second)
  // Even if coordinates look the same, the version has advanced.
  await expect(invoke("rollback_drawing_edit", undoRequest(a))).rejects.toThrow(
    "REVISION_CONFLICT",
  )
  expect((await stored(id)).elements[0].x).toBe(20)
})

test("bounded independent undo never prunes history or idempotent receipts", async () => {
  const { id } = await create("undo-bound")
  const firstAppend = block(id, "Limit0")
  const firstReceipt = await invoke("append_drawing", firstAppend)
  for (let i = 1; i < 18; i++)
    await invoke("append_drawing", block(id, `Limit${i}`))
  const rows = await db
    .select()
    .from(drawingChanges)
    .where(eq(drawingChanges.drawingId, id))
  expect(rows).toHaveLength(19)
  expect(rows.filter((row) => row.undoRevision && row.undo)).toHaveLength(16)
  expect(rows.find((row) => row.id === firstReceipt.changeId)).toMatchObject({
    undo: null,
    undoRevision: null,
  })
  expect(await invoke("append_drawing", firstAppend)).toEqual({
    ...firstReceipt,
    replayed: true,
  })
  await expect(
    invoke("rollback_drawing_edit", undoRequest(firstReceipt)),
  ).rejects.toThrow()
}, 15000)

test("optional visual previews expose the scoped precondition only for change-only edits", async () => {
  const { id, revision } = await create("preview-scope")
  const edit = await selectionEdit(id, "start", 421)
  const preview = await invoke("preview_drawing_edit", {
    id,
    change: edit.change,
  })
  expect(preview).toMatchObject({
    saved: false,
    baseRevision: revision,
    selectionRevision: edit.baseRevision,
  })
  const mixed = await invoke("preview_drawing_edit", {
    id,
    change: edit.change,
    gallery,
  })
  expect(mixed).not.toHaveProperty("selectionRevision")
  expect((await invoke("inspect_drawing", { id })).revision).toBe(revision)
})

test("large inverse uses strict undo and expires on the next independent edit", async () => {
  const result = await invoke("import_batch", {
    space: "studio",
    idempotencyKey: "large-inverse",
    drawings: [
      {
        name: "Large original",
        scene: {
          elements: [
            {
              type: "rectangle",
              id: "large",
              x: 1,
              y: 2,
              width: 90,
              height: 42,
              customData: { note: "a".repeat(66000) },
            },
          ],
        },
      },
    ],
  })
  const { id } = result.drawings[0]
  const receipt = await invoke(
    "commit_drawing_edit",
    await selectionEdit(id, "large", 60),
  )
  const [row] = await db
    .select()
    .from(drawingChanges)
    .where(eq(drawingChanges.id, receipt.changeId))
  expect(row.undo?.length).toBeGreaterThan(65536)
  expect(row.undoRevision).toBeNull()
  await invoke("append_drawing", block(id, "Later"))
  const [after] = await db
    .select()
    .from(drawingChanges)
    .where(eq(drawingChanges.id, receipt.changeId))
  expect(after.undo).toBeNull()
  await expect(
    invoke("rollback_drawing_edit", undoRequest(receipt)),
  ).rejects.toThrow("REVISION_CONFLICT")
})

test("verification follows the retained operation through disjoint writes, conflicts and expiry", async () => {
  const { id, changeId: initial } = await twoCards("verify-scoped")
  const left = await invoke(
    "commit_drawing_edit",
    await selectionEdit(id, "left", 87),
  )
  const check = { id, changeId: left.changeId }
  expect(await invoke("inspect_drawing", check)).toMatchObject({
    changeId: left.changeId,
    changeStatus: "current",
  })
  await invoke("append_drawing", block(id, "Unrelated"), second)
  const after = await invoke("inspect_drawing", check)
  expect(after.changeStatus).toBe("unchanged")
  expect(after.revision).not.toBe(left.revision)
  expect(JSON.stringify(after)).not.toMatch(
    /undo|credentialId|originals|data:image/,
  )
  expect(
    (await invoke("inspect_drawing", { id, changeId: initial })).changeStatus,
  ).toBe("unverified")
  await invoke(
    "commit_drawing_edit",
    await selectionEdit(id, "left", 103, second),
    second,
  )
  expect((await invoke("inspect_drawing", check)).changeStatus).toBe("changed")
  const other = await create("verify-other")
  await expect(
    invoke("inspect_drawing", { id: other.id, changeId: left.changeId }),
  ).rejects.toThrow("Change not found")
  await expect(
    invoke("inspect_drawing", check, (await agent("Outside", "other")).token),
  ).rejects.toThrow("Drawing not found")
})

test("read and export see a commit completed during the wait for a temporary Room", async () => {
  const { id } = await create("after-room-wait")
  const original = session.roomElements
  const wait = vi.spyOn(session, "roomElements")
  try {
    for (const [tool, label] of [
      ["read_drawing", "First"],
      ["export_scene", "Second"],
    ]) {
      let receipt: { revision: string; elements: number } | undefined
      wait.mockImplementationOnce(async (...args) => {
        receipt = await invoke("append_drawing", block(id, label))
        expect(rooms.rooms.has(id)).toBe(false)
        return original(...args)
      })
      const result = await invoke(tool, { id })
      expect(receipt).toBeDefined()
      if (tool === "read_drawing") {
        expect(result).toContain(label)
        expect(result).toContain(`revision: ${receipt?.revision}`)
      } else {
        expect(result.elements).toBe(receipt?.elements)
      }
    }
  } finally {
    wait.mockRestore()
  }
})

async function observeMember(id: string) {
  const seen: AgentActivity[] = []
  const markedFrames: string[] = []
  const peer: RoomPeer = {
    id: "observer",
    bufferedAmount: 0,
    publish: vi.fn(),
    subscribe: vi.fn(),
    close: vi.fn(),
    send(frame) {
      // The browser also strips unexpected marks. Check the wire separately.
      if (frame.includes('"mark"')) markedFrames.push(frame)
      const event = parseServerMessage(frame)
      if (event?.type === "AGENT_ACTIVITY") seen.push(event.payload)
    },
  }
  await joinRoom(rooms, id, peer, {
    userId: "admin",
    sessionId: "test",
    displayName: "Observer",
    image: null,
    canEdit: true,
    spaces: new Map([["studio", "edit"]]),
  })
  return { peer, seen, markedFrames }
}

test("a live member receives scoped MCP cursors through the real Room encoder and browser decoder", async () => {
  const { id, revision } = await create("presence")
  const { peer, seen, markedFrames } = await observeMember(id)
  try {
    const focus = { id, cursorId: "worker-a", focusIds: ["start"] }
    await invoke("read_drawing", focus)
    await invoke("read_drawing", { ...focus, cursorId: "worker-b" })
    expect(seen.map((e) => e.kind)).toEqual(["focus", "focus"])
    expect(seen[0].agent).not.toBe(seen[1].agent)
    expect(seen[0].points).toEqual(seen[1].points)
    const other = await agent("other-space", "other")
    await expect(invoke("read_drawing", focus, other.token)).rejects.toThrow()
    for (const invalid of [
      { focusIds: ["missing"] },
      { focusIds: Array(7).fill("start") },
      { cursorId: " " },
      { cursorId: "x".repeat(33) },
      { embedId: "start" },
    ])
      await expect(
        invoke("read_drawing", { ...focus, ...invalid }),
      ).rejects.toThrow()
    expect(seen).toHaveLength(2)
    const target = { id, cursorId: "worker-a" }
    const plan = { ...target, change: [{ id: "start", x: 700 }] }
    await invoke("preview_drawing_edit", plan)
    await invoke("inspect_drawing", target)
    await invoke("read_drawing", target)
    expect(seen[2].points).toEqual(seen[0].points)
    expect(markedFrames).toHaveLength(0)
    for (const { points } of seen)
      for (const point of points) expect(point.mark).toBeUndefined()
    expect((await stored(id)).elements[0].x).toBe(10)
    const input = {
      ...plan,
      baseRevision: revision,
      idempotencyKey: "presence-write",
      summary: "Move",
    }
    const receipt = await invoke("commit_drawing_edit", input)
    const replay = await invoke("commit_drawing_edit", {
      ...input,
      cursorId: "other-worker",
    })
    expect(replay).toEqual({ ...receipt, replayed: true })
    await expect(
      invoke("commit_drawing_edit", {
        ...input,
        idempotencyKey: "presence-stale",
        change: [{ id: "start", x: 910 }],
      }),
    ).rejects.toThrow("REVISION_CONFLICT")
    expect(markedFrames).toHaveLength(1)
    expect(seen.map((e) => e.kind)).toEqual([
      "focus",
      "focus",
      "preview",
      "check",
      "read",
      "edit",
    ])
    const moved = seen[5].points[0]
    expect(moved.x).toBeGreaterThan(700)
    expect(moved.mark).toEqual({
      mode: "update",
      shape: "box",
      x: 700,
      y: 20,
      width: 120,
      height: 60,
      angle: 0,
    })
    expect(seen.slice(2).every((e) => e.agent === seen[0].agent)).toBe(true)
    expect(JSON.stringify(seen)).not.toContain("worker-")
    vi.useFakeTimers()
    try {
      const cue = { space: "studio", cue: seen[2] }
      let finish: () => void = () => undefined
      const render = whileRendering(
        id,
        cue,
        () =>
          new Promise<string>((resolve) => {
            finish = () => resolve("ready")
          }),
      )
      await vi.advanceTimersByTimeAsync(2600)
      expect(seen).toHaveLength(7)
      expect(seen[6]).toEqual(cue.cue)
      finish()
      expect(await render).toBe("ready")
      await expect(
        whileRendering(id, cue, async () => {
          throw new Error("failed render")
        }),
      ).rejects.toThrow("failed render")
      await vi.advanceTimersByTimeAsync(5100)
      expect(seen).toHaveLength(7)
    } finally {
      vi.useRealTimers()
    }
  } finally {
    await leaveRoom(rooms, id, peer)
  }
})

test("append and mixed edits send committed geometry to members while guests receive only the scene", async () => {
  const { id } = await create("presence-blocks")
  const { peer, seen } = await observeMember(id)
  const frames: string[] = []
  const guest: RoomPeer = {
    ...peer,
    id: "guest",
    send: (frame) => frames.push(frame),
  }
  await joinRoom(rooms, id, guest, {
    userId: null,
    sessionId: null,
    displayName: null,
    image: null,
    canEdit: false,
    spaces: new Map(),
  })
  try {
    const input = block(id, "Entrance")
    const added = await invoke("append_drawing", input)
    expect(await invoke("append_drawing", input)).toEqual({
      ...added,
      replayed: true,
    })
    expect(seen.map((cue) => cue.kind)).toEqual(["add"])
    // The two labels travel with their containers. The arrow has its own path.
    const stops = seen[0].points
    expect(stops).toHaveLength(3)
    const marks = stops.map((point) => point.mark)
    const { elements } = await stored(id)
    const boxes = elements.filter(
      (el) => el.type === "rectangle" && el.id !== "start",
    )
    expect(boxes).toHaveLength(2)
    for (const el of boxes) {
      expect(marks).toContainEqual({
        mode: "create",
        shape: "box",
        x: el.x,
        y: el.y,
        width: el.width,
        height: el.height,
        angle: 0,
      })
    }
    const line = stops.find((point) => point.mark?.shape === "line")
    if (line?.mark?.shape !== "line") throw new Error("Missing arrow mark")
    expect(line.mark.mode).toBe("create")
    expect(line.mark.path.length).toBeGreaterThanOrEqual(2)
    expect(line.mark.path.at(-1)).toEqual({ x: line.x, y: line.y })

    await invoke("commit_drawing_edit", {
      id,
      baseRevision: added.revision,
      idempotencyKey: "presence-mixed",
      summary: "Move the start and add a destination",
      change: [{ id: "start", x: 510 }],
      add: [{ type: "ellipse", x: 920, y: 40, width: 150, height: 80 }],
    })
    expect(seen.map((cue) => cue.kind)).toEqual(["add", "edit"])
    expect(seen[1].points).toHaveLength(2)
    expect(seen[1].points.map((point) => point.mark)).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ mode: "update", shape: "box", x: 510 }),
        expect.objectContaining({ mode: "create", shape: "ellipse", x: 920 }),
      ]),
    )
    const updates = frames.filter(
      (frame) => parseServerMessage(frame)?.type === "SCENE_UPDATE",
    )
    expect(updates).toHaveLength(2)
    expect(frames.join("")).not.toContain("AGENT_ACTIVITY")
    expect(frames.join("")).not.toContain('"mark"')
  } finally {
    await leaveRoom(rooms, id, guest)
    await leaveRoom(rooms, id, peer)
  }
})

test("a service can batch-create, append, verify and roll back a whole brief with native groups", async () => {
  const brief = {
    title: "Workshop",
    theme: "paper",
    sections: [
      { title: "Setup", layout: "steps", items: ["Power up", "Connect"] },
      { title: "Station", items: ["Check caption"] },
    ],
  }
  const batch = {
    space: "studio",
    idempotencyKey: "brief-create",
    drawings: [{ name: "Workshop", brief, gallery }],
  }
  const dry = await invoke("import_batch", { ...batch, dryRun: true })
  const initial = (await invoke("import_batch", batch)).drawings[0]
  expect(initial.elements).toBe(dry.drawings[0].elements)
  expect(initial.images).toBe(1)
  const { id, revision } = initial
  const before = await stored(id)
  expect(before.search).toContain("Check caption")
  expect(
    new Set(before.elements.map((el) => JSON.stringify(el.groupIds))).size,
  ).toBe(4)
  const preview = await invoke("preview_drawing_edit", { id, brief })
  expect(preview).toMatchObject({
    saved: false,
    baseRevision: revision,
    issues: [],
  })
  const input = {
    id,
    brief,
    baseRevision: revision,
    idempotencyKey: "brief-append",
    summary: "Another page",
  }
  const receipt = await invoke("commit_drawing_edit", input)
  expect(receipt.elements).toBeGreaterThan(initial.elements)
  expect(await invoke("commit_drawing_edit", input)).toEqual({
    ...receipt,
    replayed: true,
  })
  const undo = await invoke("rollback_drawing_edit", {
    id,
    changeId: receipt.changeId,
    baseRevision: receipt.revision,
    idempotencyKey: "brief-undo",
    summary: "Remove extra page",
  })
  expect(undo).toMatchObject({ elements: initial.elements, images: 1 })
  expect((await stored(id)).elements.filter((e) => !e.isDeleted)).toEqual(
    before.elements,
  )
})

test("MCP preview, two competing agents, retry and revision-guarded inverse", async () => {
  const { id, revision } = await create("parallel")
  const edit = { id, change: [{ id: "start", x: 150 }], gallery }
  const preview = await invoke("preview_drawing_edit", edit)
  expect(preview).toMatchObject({ saved: false, baseRevision: revision })
  expect((await stored(id)).elements).toHaveLength(1)
  const input = {
    ...edit,
    baseRevision: revision,
    idempotencyKey: "commit-1",
    summary: "Add a portrait",
  }
  const outcomes = await Promise.allSettled(
    [first, second].map((token) => invoke("commit_drawing_edit", input, token)),
  )
  const winner = outcomes.findIndex((r) => r.status === "fulfilled")
  if (winner < 0)
    throw new Error(
      JSON.stringify(
        outcomes.map((r) =>
          r.status === "rejected" ? String(r.reason) : "ok",
        ),
      ),
    )
  const result = outcomes[winner]
  if (result.status !== "fulfilled") throw new Error("No winner")
  expect(outcomes[1 - winner]).toMatchObject({
    status: "rejected",
    reason: expect.objectContaining({
      message: expect.stringContaining("REVISION_CONFLICT"),
    }),
  })
  const receipt = result.value
  expect(receipt).toMatchObject({ id, elements: 4, images: 1, replayed: false })
  const active = [first, second][winner]
  const replay = await invoke("commit_drawing_edit", input, active)
  expect(replay).toEqual({ ...receipt, replayed: true })
  await expect(
    invoke("commit_drawing_edit", { ...input, summary: "Different" }, active),
  ).rejects.toThrow("KEY_REUSED")
  expect(await invoke("inspect_drawing", { id })).toMatchObject({
    revision: receipt.revision,
    missingImages: 0,
    elements: 4,
    images: 1,
  })
  const after = await stored(id)
  expect(after.elements[0]).toMatchObject({ x: 150, version: 2 })
  expect(after.elements[2]).toMatchObject({ type: "image", status: "saved" })
  expect(after.elements.map((e) => e.index)).toEqual([
    "c000",
    "c001",
    "c002",
    "c003",
  ])
  expect(after.search).toContain("Robot")
  expect(after.envelope.appState).toMatchObject({
    viewBackgroundColor: "#fefefe",
  })
  const rollback = {
    id,
    baseRevision: receipt.revision,
    changeId: receipt.changeId,
    idempotencyKey: "undo-1",
    summary: "Restore original",
  }
  await expect(
    invoke("rollback_drawing_edit", { ...rollback, baseRevision: revision }),
  ).rejects.toThrow("REVISION_CONFLICT")
  const undone = await invoke("rollback_drawing_edit", rollback)
  expect(undone).toMatchObject({ elements: 1, images: 0, replayed: false })
  expect(undone.revision).not.toBe(revision)
  expect(await invoke("rollback_drawing_edit", rollback)).toEqual({
    ...undone,
    replayed: true,
  })
  const restored = await stored(id)
  expect(restored.elements[0]).toMatchObject({ x: 10, version: 3 })
  expect(restored.elements.slice(1).every((e) => e.isDeleted)).toBe(true)
  expect(restored.search).not.toContain("Robot")
  const history = await invoke("drawing_history", { id })
  expect(history.changes.map((r: { kind: string }) => r.kind)).toEqual([
    "rollback",
    "edit",
    "import",
  ])
  expect(history.changes[0].rollbackOf).toBe(receipt.changeId)
  expect(
    history.changes.every((r: { hasInverse: boolean }) => !r.hasInverse),
  ).toBe(true)
  expect(JSON.stringify(history)).not.toContain("data:image")
  expect(rooms.rooms.size).toBe(0)
})

test("removed portrait survives file cleanup and an old inverse cannot replace later work", async () => {
  const { id, revision } = await create("portrait", true)
  const image = (await stored(id)).elements.find((e) => e.type === "image")
  const removed = await invoke("commit_drawing_edit", {
    id,
    baseRevision: revision,
    idempotencyKey: "remove",
    summary: "Remove",
    remove: [image?.id],
  })
  await db.delete(drawingFiles).where(eq(drawingFiles.drawingId, id))
  const undo = await invoke("rollback_drawing_edit", {
    id,
    baseRevision: removed.revision,
    idempotencyKey: "undo-remove",
    summary: "Restore",
    changeId: removed.changeId,
  })
  expect(await invoke("inspect_drawing", { id })).toMatchObject({
    images: 1,
    missingImages: 0,
    revision: undo.revision,
  })
  const firstEdit = await invoke("commit_drawing_edit", {
    id,
    baseRevision: undo.revision,
    summary: "Move",
    idempotencyKey: "move",
    change: [{ id: "start", x: 70 }],
  })
  const next = await invoke(
    "commit_drawing_edit",
    {
      id,
      baseRevision: firstEdit.revision,
      summary: "Move again",
      idempotencyKey: "move-again",
      change: [{ id: "start", x: 90 }],
    },
    second,
  )
  await expect(
    invoke("rollback_drawing_edit", {
      id,
      baseRevision: next.revision,
      changeId: firstEdit.changeId,
      idempotencyKey: "old",
      summary: "Older",
    }),
  ).rejects.toThrow("ROLLBACK_UNAVAILABLE")
  expect((await stored(id)).elements[0].x).toBe(90)
  const rows = await db
    .select()
    .from(drawingChanges)
    .where(eq(drawingChanges.drawingId, id))
  expect(rows.filter((row) => row.undo).map((row) => row.id)).toEqual([
    next.changeId,
  ])
})

test("import-only, out-of-space, revoked, trashed and malformed requests cannot commit", async () => {
  const { id, revision } = await create("scope")
  const args = {
    id,
    summary: "Move",
    baseRevision: revision,
    idempotencyKey: "scope-test",
    change: [{ id: "start", x: 99 }],
  }
  const importer = await agent("Importer", "studio", "import")
  const other = await agent("Other", "other")
  await expect(
    invoke("commit_drawing_edit", args, importer.token),
  ).rejects.toThrow()
  await expect(
    invoke("commit_drawing_edit", args, other.token),
  ).rejects.toThrow("Drawing not found")
  await expect(invoke("drawing_history", { id }, other.token)).rejects.toThrow(
    "Drawing not found",
  )
  await expect(
    invoke("commit_drawing_edit", { ...args, embeds: [] }),
  ).rejects.toThrow()
  await expect(
    invoke("commit_drawing_edit", {
      ...args,
      change: [{ id: "start", html: "<p>no</p>" }],
    }),
  ).rejects.toThrow()
  const issued = await agent("Temporary")
  const member = await memberForToken(db, issued.token, true)
  const service = member && asService(member)
  if (!service) throw new Error("missing grant")
  await revokeAccessToken(db, "admin", issued.id)
  await expect(
    writeServiceEdit(db, service, commitInput.parse(args)),
  ).rejects.toThrow("access ended")
  expect((await stored(id)).elements[0].x).toBe(10)
  await db
    .update(drawings)
    .set({ deletedAt: new Date() })
    .where(eq(drawings.id, id))
  await expect(invoke("commit_drawing_edit", args)).rejects.toThrow(
    "Drawing not found",
  )
  expect(rooms.rooms.size).toBe(0)
})

test("audit failure rolls back scene, images and receipt and allows a retry", async () => {
  const { id, revision } = await create("atomic")
  const args = {
    id,
    summary: "Broken audit",
    baseRevision: revision,
    idempotencyKey: "atomic-edit",
    gallery,
  }
  const count = await db.$count(automationRequests)
  await db.execute(
    sql`alter table drawing_changes add constraint test_log check (summary <> 'Broken audit')`,
  )
  try {
    await expect(invoke("commit_drawing_edit", args)).rejects.toThrow(
      /^Operation failed/,
    )
    expect(await db.$count(automationRequests)).toBe(count)
    expect(await invoke("inspect_drawing", { id })).toMatchObject({
      revision,
      elements: 1,
      images: 0,
    })
    expect(await db.$count(drawingFiles, eq(drawingFiles.drawingId, id))).toBe(
      0,
    )
  } finally {
    await db.execute(sql`alter table drawing_changes drop constraint test_log`)
  }
  expect(await invoke("commit_drawing_edit", args)).toMatchObject({
    replayed: false,
    images: 1,
  })
})
