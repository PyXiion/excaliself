import { eq } from "drizzle-orm"
import { beforeAll, expect, test, vi } from "vitest"
import type { Db } from "@/db"
import { createPreviewDb } from "@/db/preview"
import { accessTokens, spaceMembers, spaces, users } from "@/db/schema"
import { batchInput, importBatch } from "@/features/mcp/automation/import-batch"
import { mcpHandler } from "@/routes/api/mcp"
import {
  createAccessToken,
  issueServiceToken,
  listAccessTokens,
  memberForToken,
  revokeAccessToken,
} from "./tokens"

vi.mock("@/db", () => ({
  get db() {
    return db
  },
}))
const env = vi.hoisted(() => ({
  MCP_SERVICE_TOKENS: false,
  TRUSTED_ORIGINS: [],
}))
vi.mock("@/env", () => ({ env }))

let db: Db
const config = {
  name: "Importer",
  role: "import",
  space: "studio",
  days: 1,
} as const

beforeAll(async () => {
  db = await createPreviewDb()
  await db.insert(users).values([
    {
      id: "admin",
      role: "admin",
      name: "Owner",
      email: "admin@example.invalid",
    },
    { id: "member", name: "Member", email: "member@example.invalid" },
  ])
  await db.insert(spaces).values([
    { id: "studio", name: "Studio" },
    { id: "elsewhere", name: "Elsewhere" },
  ])
  // Keep editor rights after demotion to isolate the service grant check.
  await db.insert(spaceMembers).values({ spaceId: "studio", userId: "admin" })
}, 30000)

function call(
  token: string,
  method = "tools/list",
  params = {},
  origin?: string,
) {
  return mcpHandler(
    new Request("http://localhost/api/mcp", {
      method: "POST",
      headers: {
        authorization: `Bearer ${token}`,
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
        ...(origin ? { origin } : {}),
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
    }),
  )
}

async function result(response: Response) {
  expect(response.status).toBe(200)
  const body = await response.text()
  return JSON.parse(body.match(/^data: (.*)$/m)?.[1] ?? body).result
}

test("issuing requires opt-in, current admin and a single real shared space", async () => {
  await expect(issueServiceToken(db, "admin", config, false)).rejects.toThrow()
  await expect(issueServiceToken(db, "member", config, true)).rejects.toThrow()
  for (const space of ["private", "missing"])
    await expect(
      issueServiceToken(db, "admin", { ...config, space }, true),
    ).rejects.toThrow()
  const { id, token } = await issueServiceToken(db, "admin", config, true)
  expect(await memberForToken(db, token)).toBeNull()
  const rows = await listAccessTokens(db, "admin")
  expect(JSON.stringify(rows)).not.toContain(token)
  expect(rows[0]).toMatchObject({
    id,
    serviceRole: "import",
    spaceIds: ["studio"],
  })
  expect(rows[0].expiresAt?.getTime()).toBeGreaterThan(Date.now())
  for (const spaceIds of [null, [], ["private"], ["studio", "elsewhere"]])
    await expect(
      db.update(accessTokens).set({ spaceIds }).where(eq(accessTokens.id, id)),
    ).rejects.toThrow()
  expect(await memberForToken(db, token, true)).toMatchObject({
    credentialId: id,
    spaceIds: ["studio"],
  })
})

test("MCP exposes only scoped reads and batch creation to an importer, preserves personal proposals", async () => {
  const { token } = await issueServiceToken(db, "admin", config, true)
  expect((await call(token)).status).toBe(401)
  env.MCP_SERVICE_TOKENS = true
  expect(
    (await call(token, "tools/list", {}, "https://other.invalid")).status,
  ).toBe(403)
  const list = await result(
    await call(token, "tools/list", {}, "http://localhost"),
  )
  expect(list.tools.map((tool: { name: string }) => tool.name).sort()).toEqual([
    "drawing_history",
    "export_drawing",
    "export_scene",
    "import_batch",
    "inspect_drawing",
    "list_drawings",
    "list_folders",
    "list_spaces",
    "read_drawing",
    "search_drawings",
  ])
  const visible = await result(
    await call(token, "tools/call", { name: "list_spaces", arguments: {} }),
  )
  expect(visible.content[0].text).toContain("studio")
  expect(visible.content[0].text).not.toMatch(/private|elsewhere|team/)
  const personal = await createAccessToken(db, "admin", {
    name: "Personal",
    spaceIds: null,
  })
  const names = (await result(await call(personal.token))).tools.map(
    (tool: { name: string }) => tool.name,
  )
  expect(names).toContain("edit_drawing")
  expect(names).not.toContain("commit_drawing_edit")
  expect(names).not.toContain("rollback_drawing_edit")
})

test("rechecks grant after authentication, including time, admin role and revocation", async () => {
  const { token, id } = await issueServiceToken(db, "admin", config, true)
  const client = await memberForToken(db, token, true)
  if (!client) throw new Error("missing service")
  const check = (space: string) =>
    importBatch(
      db,
      client,
      batchInput.parse({
        space,
        dryRun: true,
        idempotencyKey: "demo",
        drawings: [{ name: "Demo", scene: { elements: [] } }],
      }),
    )
  await expect(check("studio")).resolves.toMatchObject({ saved: false })
  for (const space of ["private", "elsewhere"])
    await expect(check(space)).rejects.toThrow()
  await db.update(users).set({ role: "user" }).where(eq(users.id, "admin"))
  expect(await memberForToken(db, token, true)).toBeNull()
  await expect(check("studio")).rejects.toThrow("Service access ended")
  await db.update(users).set({ role: "admin" }).where(eq(users.id, "admin"))
  await db
    .update(accessTokens)
    .set({ expiresAt: new Date(1) })
    .where(eq(accessTokens.id, id))
  expect(await memberForToken(db, token, true)).toBeNull()
  await expect(check("studio")).rejects.toThrow("Service access ended")
  await db
    .update(accessTokens)
    .set({ expiresAt: new Date(Date.now() + 60000) })
    .where(eq(accessTokens.id, id))
  await expect(check("studio")).resolves.toMatchObject({ saved: false })
  await expect(revokeAccessToken(db, "member", id)).rejects.toThrow()
  await revokeAccessToken(db, "admin", id)
  expect(await memberForToken(db, token, true)).toBeNull()
  await expect(check("studio")).rejects.toThrow("Service access ended")
})

test("changing permissions replaces only the caller's token, once, after validation", async () => {
  const old = await createAccessToken(db, "admin", {
    name: "Agent",
    spaceIds: null,
  })
  const input = { ...config, role: "edit", replaceId: old.id } as const
  await expect(issueServiceToken(db, "admin", input, false)).rejects.toThrow()
  await expect(
    issueServiceToken(db, "admin", { ...input, space: "private" }, true),
  ).rejects.toThrow()
  const personal = { name: "Agent", spaceIds: ["studio"], replaceId: old.id }
  await expect(createAccessToken(db, "member", personal)).rejects.toThrow(
    "Token not found",
  )
  expect(await memberForToken(db, old.token, true)).toMatchObject({
    serviceRole: null,
  })
  const next = await issueServiceToken(db, "admin", input, true)
  expect(await memberForToken(db, old.token, true)).toBeNull()
  expect(await memberForToken(db, next.token, true)).toMatchObject({
    serviceRole: "edit",
    spaceIds: ["studio"],
  })
  await expect(issueServiceToken(db, "admin", input, true)).rejects.toThrow(
    "Token not found",
  )
  const restored = await createAccessToken(db, "admin", {
    ...personal,
    replaceId: next.id,
  })
  expect(await memberForToken(db, next.token, true)).toBeNull()
  expect(await memberForToken(db, restored.token)).toMatchObject({
    serviceRole: null,
    spaceIds: ["studio"],
  })
})
