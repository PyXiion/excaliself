import { execFile } from "node:child_process"
import { randomUUID } from "node:crypto"
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises"
import { createServer } from "node:http"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { promisify } from "node:util"
import { expect, test } from "vitest"

const run = promisify(execFile)
function boards(url: string, token: string, ...args: string[]) {
  return run(process.execPath, ["scripts/boards.mjs", ...args], {
    env: { ...process.env, EXCALISELF_URL: url, EXCALISELF_TOKEN: token },
  })
}

test("CLI refuses a plaintext remote URL and a misplaced dry-run flag", async () => {
  await expect(
    boards("http://example.invalid", randomUUID(), "spaces"),
  ).rejects.toMatchObject({ stderr: expect.stringContaining("loopback") })
  await expect(
    boards("https://example.invalid", randomUUID(), "commit", "--dry-run"),
  ).rejects.toMatchObject({ stderr: expect.stringContaining("Unexpected") })
})

test("CLI creates fixtures, sends a checked batch, verifies live metadata, and refuses to overwrite an export", async ({
  onTestFinished,
}) => {
  const token = randomUUID()
  const dir = await mkdtemp(join(tmpdir(), "boards-"))
  onTestFinished(() => rm(dir, { recursive: true, force: true }))
  const samples = join(dir, "samples")
  await run(process.execPath, ["scripts/sample-batch.mjs", samples])
  const files = [
    join(samples, "Data flow.excalidraw"),
    join(samples, "01 Acorn.svg"),
  ]
  const sent: string[] = []
  const receipt = {
    id: "demo",
    changeId: "change",
    space: "team",
    revision: "new",
    elements: 15,
    images: 1,
  }
  let missing = 0
  let changeStatus: string | undefined
  const calls: { name: string; arguments: Record<string, unknown> }[] = []
  const server = createServer(async (request, response) => {
    if (request.headers.authorization !== `Bearer ${token}`) {
      response.writeHead(401).end()
      return
    }
    const parts = []
    for await (const chunk of request) parts.push(chunk)
    const text = Buffer.concat(parts).toString()
    const body = JSON.parse(text)
    const json = (result: unknown) =>
      response
        .writeHead(200, { "Content-Type": "application/json" })
        .end(JSON.stringify(result))
    if (request.url === "/api/import-batch") {
      sent.push(text)
      return void json({
        saved: !body.dryRun,
        replayed: false,
        drawings: [receipt],
      })
    }
    if (body.method === "initialize")
      return void json({
        id: body.id,
        jsonrpc: "2.0",
        result: { protocolVersion: "2025-11-25" },
      })
    if (body.method === "notifications/initialized")
      return void response.writeHead(202).end()
    calls.push(body.params)
    const checked = body.params.name === "inspect_drawing" && changeStatus
    const content = [
      {
        type: "text",
        text: JSON.stringify({
          ...receipt,
          missingImages: missing,
          ...(checked && {
            changeStatus,
            revision: "later",
            elements: 40,
            images: 5,
          }),
        }),
      },
    ]
    const resource = {
      type: "resource",
      resource: { blob: Buffer.from("{}").toString("base64") },
    }
    const result = {
      content:
        body.params.name === "export_scene" ? [...content, resource] : content,
    }
    response.writeHead(200, { "Content-Type": "text/event-stream" })
    response.end(
      `event: message\r\ndata: ${JSON.stringify({ id: body.id, jsonrpc: "2.0", result })}\r\n\r\n`,
    )
  })
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve))
  onTestFinished(() => {
    server.close()
  })
  const address = server.address()
  if (!address || typeof address === "string") throw new Error("Missing port")
  const call = (...args: string[]) =>
    boards(`http://127.0.0.1:${address.port}`, token, ...args)
  const batch = [
    "import",
    "--space",
    "team",
    "--key",
    "first",
    "--attach",
    ...files,
  ]
  expect(JSON.parse((await call(...batch, "--dry-run")).stdout).saved).toBe(
    false,
  )
  const saved = await call(...batch)
  expect(JSON.parse(saved.stdout).drawings[0].verified).toBe(true)
  expect(saved.stdout).not.toContain(token)
  expect(JSON.parse(sent[1])).toEqual({ ...JSON.parse(sent[0]), dryRun: false })
  expect(JSON.parse(sent[0]).drawings[0].gallery.images[0].caption).toBe(
    "01 Acorn",
  )
  missing = 1
  await expect(call(...batch)).rejects.toMatchObject({
    code: 2,
    stdout: expect.stringContaining('"verified": false'),
  })
  missing = 0
  const edit = join(dir, "edit.json")
  await writeFile(
    edit,
    JSON.stringify({ add: [{ type: "rectangle", label: "Review" }] }),
  )
  const append = [
    "append",
    "--id",
    "demo",
    "--input",
    edit,
    "--summary",
    "Add block",
    "--key",
    "new-block",
  ]
  changeStatus = "unchanged"
  const result = JSON.parse((await call(...append)).stdout)
  expect(calls.slice(-2)).toEqual([
    {
      name: "append_drawing",
      arguments: {
        id: "demo",
        summary: "Add block",
        idempotencyKey: "new-block",
        add: [{ type: "rectangle", label: "Review" }],
      },
    },
    { name: "inspect_drawing", arguments: { id: "demo", changeId: "change" } },
  ])
  expect(result).toMatchObject({
    saved: true,
    verified: true,
    revision: "new",
    currentRevision: "later",
    changeStatus: "unchanged",
  })
  changeStatus = "changed"
  await expect(call(...append)).rejects.toMatchObject({
    code: 2,
    stdout: expect.stringContaining('"saved": true'),
  })
  await call(
    "inspect",
    "--id",
    "demo",
    "--element",
    "left",
    "--element",
    "right",
    "--change",
    "change",
  )
  expect(calls.at(-1)?.arguments).toEqual({
    id: "demo",
    elementIds: ["left", "right"],
    changeId: "change",
  })
  await call(
    "inspect",
    "--id",
    "demo",
    "--element",
    "-leading-id",
    "--element",
    "--leading-id",
  )
  expect(calls.at(-1)?.arguments).toEqual({
    id: "demo",
    elementIds: ["-leading-id", "--leading-id"],
  })
  await expect(
    call("inspect", "--id", "demo", "--element", "--change", "change"),
  ).rejects.toMatchObject({ code: 1 })
  changeStatus = "unchanged"
  missing = 1
  await expect(call(...append)).rejects.toMatchObject({
    code: 2,
    stdout: expect.stringContaining('"verified": false'),
  })
  const path = join(dir, "out.excalidraw")
  await call("export", "--id", "demo", "--out", path)
  expect(await readFile(path, "utf8")).toBe("{}")
  await writeFile(path, "keep")
  await expect(
    call("export", "--id", "demo", "--out", path),
  ).rejects.toMatchObject({ code: 1 })
  expect(await readFile(path, "utf8")).toBe("keep")
}, 15000)
