import { eq, sql } from "drizzle-orm"
import { beforeAll, expect, test, vi } from "vitest"
import type { Db } from "@/db"
import { createPreviewDb } from "@/db/preview"
import {
  automationRequests,
  drawingChanges,
  drawingFiles,
  drawings,
  folders,
  spaceMembers,
  spaces,
  users,
} from "@/db/schema"
import {
  createAccessToken,
  revokeAccessToken,
} from "@/features/access-tokens/tokens"
import { readCappedBody } from "@/lib/capped-body"
import { uploadBatch } from "@/routes/api/import-batch"
import { batchInput, importBatch, MAX_BATCH_BYTES } from "./import-batch"
import { history } from "./receipts"
import { inspectDrawing } from "./tools"

vi.mock("@/db", () => ({
  get db() {
    return db
  },
}))
vi.mock("@/env", () => ({ env: { TRUSTED_ORIGINS: [] } }))
vi.mock("@/lib/request-session", () => ({
  getRequestSession: async () => ({ user: { id: "editor" } }),
}))
let db: Db
const client = {
  id: "editor",
  spaceIds: ["design"],
  client: "test",
  credentialId: "first",
}
const portrait =
  "data:image/svg+xml," +
  encodeURIComponent(
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 140"><circle cx="50" cy="50" r="34"/></svg>',
  )
const scene = {
  type: "excalidraw",
  elements: [
    { id: "box", type: "rectangle", x: 0, y: 0, width: 70, height: 100 },
  ],
}
const items = [
  { name: "Diagram", scene: JSON.stringify(scene) },
  {
    name: "Contacts",
    gallery: {
      images: Array.from({ length: 26 }, (_, i) => ({
        caption: `Contact ${i}`,
        dataUrl: portrait,
      })),
    },
  },
]
const batch = batchInput.parse({
  space: "design",
  folderId: "folder",
  idempotencyKey: "batch-1",
  drawings: items,
})
beforeAll(async () => {
  db = await createPreviewDb()
  await db
    .insert(users)
    .values({ id: client.id, email: "editor@example.invalid", name: "Editor" })
  await db.insert(spaces).values([
    { id: "design", name: "Design" },
    { id: "other", name: "Other" },
  ])
  await db
    .insert(spaceMembers)
    .values(
      ["design", "other"].map((spaceId) => ({ spaceId, userId: client.id })),
    )
  await db.insert(folders).values(
    ["design", "other"].map((space, i) => ({
      id: i ? "elsewhere" : "folder",
      name: "Work",
      space,
      createdBy: client.id,
    })),
  )
}, 30000)

const counts = async () =>
  Promise.all([
    db.$count(drawings),
    db.$count(drawingFiles),
    db.$count(automationRequests),
    db.$count(drawingChanges),
  ])

test("dry run and a missing image write nothing, then a concurrent retry imports each scene once", async () => {
  const before = await counts()
  const dry = await importBatch(db, client, { ...batch, dryRun: true })
  expect(dry.saved).toBe(false)
  expect(dry.drawings[1]).toMatchObject({ images: 1, elements: 78 })
  const missing = {
    name: "Broken",
    scene: { elements: [{ type: "image", x: 0, y: 0, fileId: "missing" }] },
  }
  await expect(
    importBatch(db, client, { ...batch, drawings: [...items, missing] }),
  ).rejects.toThrow(/drawings\[2\].*image/)
  expect(await counts()).toEqual(before)
  const results = await Promise.all([
    importBatch(db, client, batch),
    importBatch(db, client, batch),
  ])
  expect(results.filter((r) => r.replayed)).toHaveLength(1)
  expect(results[0].drawings).toEqual(results[1].drawings)
  expect(await counts()).toEqual(before.map((n, i) => n + [2, 1, 1, 2][i]))
  const result = results[0]
  if (!result.saved) throw new Error("not saved")
  const { id, revision, changeId } = result.drawings[1]
  expect(await inspectDrawing(db, client, id)).toMatchObject({
    revision,
    elements: 78,
    images: 1,
    missingImages: 0,
    imageBytes: expect.any(Number),
  })
  expect((await history(db, client, id, 5)).changes[0]).toMatchObject({
    changeId,
    kind: "import",
    client: "test",
    revision,
  })
  const [row] = await db.select().from(drawings).where(eq(drawings.id, id))
  expect(row.searchText).toContain("Contact 25")
  expect(row.data).not.toContain("data:image")
  expect(JSON.parse(row.data).elements[1].status).toBe("saved")
  await expect(
    importBatch(db, client, { ...batch, drawings: [items[0]] }),
  ).rejects.toThrow("KEY_REUSED")
  await db
    .update(drawings)
    .set({ space: "other", folderId: null })
    .where(eq(drawings.id, id))
  await expect(importBatch(db, client, batch)).rejects.toThrow(
    "REPLAY_UNAVAILABLE",
  )
  await expect(history(db, client, id, 5)).rejects.toThrow("not found")
  expect(
    (await history(db, { ...client, spaceIds: null }, id, 5)).changes,
  ).toEqual([])
  await db.delete(drawings).where(eq(drawings.id, id))
  await expect(importBatch(db, client, batch)).rejects.toThrow(
    "REPLAY_UNAVAILABLE",
  )
})

test("a rejected second insert rolls back the first, its files and the key", async () => {
  const input = {
    ...batch,
    idempotencyKey: "retry-db",
    drawings: [items[1], { ...items[0], name: "Denied" }],
  }
  const before = await counts()
  await db.execute(
    sql`alter table drawings add constraint deny_insert check (name <> 'Denied')`,
  )
  try {
    await expect(importBatch(db, client, input)).rejects.toThrow()
    expect(await counts()).toEqual(before)
  } finally {
    await db.execute(sql`alter table drawings drop constraint deny_insert`)
  }
  expect((await importBatch(db, client, input)).replayed).toBe(false)
})

test("the explicit space must match the folder even if both are editable", async () => {
  const unrestricted = { ...client, spaceIds: null }
  const other = { ...batch, folderId: "elsewhere", idempotencyKey: "other" }
  await expect(importBatch(db, unrestricted, other)).rejects.toThrow(
    "Destination",
  )
  expect(
    (await importBatch(db, unrestricted, { ...other, space: "other" })).saved,
  ).toBe(true)
  await db
    .update(spaceMembers)
    .set({ permission: "view" })
    .where(eq(spaceMembers.spaceId, "other"))
  await expect(
    importBatch(db, unrestricted, { ...other, space: "other" }),
  ).rejects.toThrow("Destination")
})

test("importing a scene with an embedded file and a gallery sets both saved", async () => {
  const embedded = {
    elements: [
      { type: "image", x: 0, y: 0, fileId: "image", status: "pending" },
    ],
    files: { image: { dataURL: portrait } },
  }
  const result = await importBatch(db, client, {
    ...batch,
    idempotencyKey: "embedded",
    drawings: [{ ...items[1], scene: embedded }],
  })
  expect(result.drawings[0]).toMatchObject({ elements: 79, images: 2 })
})

test("the capped upload route requires a valid bearer or the same-origin Settings form", async () => {
  const credential = await createAccessToken(db, client.id, {
    name: "upload",
    spaceIds: ["design"],
  })
  const post = (
    headers: Record<string, string>,
    body: unknown = { ...batch, idempotencyKey: "route" },
  ) =>
    uploadBatch(
      new Request("http://localhost/api/import-batch", {
        method: "POST",
        headers: { "Content-Type": "application/json", ...headers },
        body: JSON.stringify(body),
      }),
    )
  const bearer = { authorization: `Bearer ${credential.token}` }
  const browser = { "x-excaliself-import": "settings" }
  expect((await post({})).status).toBe(401)
  expect(
    (await post({ ...browser, authorization: "Bearer unknown" })).status,
  ).toBe(401)
  expect(
    (await post({ ...browser, origin: "https://different.invalid" })).status,
  ).toBe(403)
  expect(
    (await post({ ...bearer, "content-length": String(MAX_BATCH_BYTES + 1) }))
      .status,
  ).toBe(413)
  expect((await post({ ...bearer, "Content-Type": "text/plain" })).status).toBe(
    415,
  )
  expect((await post(bearer, { ...batch, drawings: [] })).status).toBe(400)
  expect((await post(bearer)).status).toBe(200)
  expect(await (await post(bearer)).json()).toMatchObject({
    saved: true,
    replayed: true,
  })
  expect(
    (
      await post(bearer, {
        ...batch,
        idempotencyKey: "route",
        drawings: [items[0]],
      })
    ).status,
  ).toBe(409)
  expect((await post(browser)).status).toBe(200)
  await revokeAccessToken(db, client.id, credential.id)
  expect((await post(bearer)).status).toBe(401)
  const request = () =>
    new Request("http://localhost", {
      method: "POST",
      body: "abc",
    })
  expect(await readCappedBody(request(), 2)).toBe("too-large")
  expect(await readCappedBody(request(), 3)).toEqual(Buffer.from("abc"))
})
