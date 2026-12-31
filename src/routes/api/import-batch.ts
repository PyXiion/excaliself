// A bounded upload path for local files too large for an MCP message.
// OAuth grants are issued for /api/mcp only. Uploads use a personal or
// service token, or the same-origin Settings form.
import { createFileRoute } from "@tanstack/react-router"
import { db } from "@/db"
import { env } from "@/env"
import { memberForToken } from "@/features/access-tokens/tokens"
import {
  batchInput,
  importBatch,
  MAX_BATCH_BYTES,
} from "@/features/mcp/automation/import-batch"
import { type Client, safeError } from "@/features/mcp/automation/receipts"
import { describeIssues } from "@/features/mcp/scene/element-input"
import { SceneInputError } from "@/features/mcp/scene/skeleton"
import { ToolRefused } from "@/features/mcp/tool-error"
import { readCappedBody } from "@/lib/capped-body"
import { createRateLimiter } from "@/lib/rate-limit"
import { getRequestSession } from "@/lib/request-session"
import { fromOwnOrigin } from "@/lib/same-origin"

const uploads = createRateLimiter({ limit: 20, windowMs: 60_000 })

const reply = (status: number, value: unknown) =>
  Response.json(value, { status, headers: { "Cache-Control": "no-store" } })

async function uploadClient(request: Request): Promise<Client | null> {
  const header = request.headers.get("authorization")
  if (header !== null) {
    const bearer = header.match(/^Bearer\s+(\S+)$/i)?.[1]
    return bearer ? memberForToken(db, bearer, env.MCP_SERVICE_TOKENS) : null
  }
  if (request.headers.get("x-excaliself-import") !== "settings") return null
  const session = await getRequestSession()
  if (!session) return null
  return {
    id: session.user.id,
    spaceIds: null,
    client: "Settings",
    credentialId: "browser",
  }
}

export async function uploadBatch(request: Request) {
  if (!fromOwnOrigin(request)) return reply(403, { error: "Forbidden" })
  const large = () =>
    reply(413, { error: "Split the batch into requests of at most 32 MiB." })
  if (Number(request.headers.get("content-length")) > MAX_BATCH_BYTES)
    return large()
  if (
    request.headers.get("content-type")?.split(";")[0].trim().toLowerCase() !==
    "application/json"
  )
    return reply(415, { error: "Expected application/json." })
  try {
    const client = await uploadClient(request)
    if (!client) return reply(401, { error: "Unauthorized" })
    if (!uploads.allow(client.id, Date.now()))
      return reply(429, { error: "Try again in one minute." })
    const bytes = await readCappedBody(request, MAX_BATCH_BYTES)
    if (bytes === "too-large") return large()
    let body: unknown
    try {
      body = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes))
    } catch {
      return reply(400, { error: "Expected UTF-8 JSON." })
    }
    const parsed = batchInput.safeParse(body)
    if (!parsed.success)
      return reply(400, {
        error: describeIssues(parsed.error.issues).slice(0, 1500),
      })
    return reply(200, await importBatch(db, client, parsed.data))
  } catch (error) {
    const status =
      error instanceof SceneInputError
        ? 400
        : error instanceof ToolRefused
          ? /^(KEY_REUSED|REPLAY_UNAVAILABLE):/.test(error.message)
            ? 409
            : 403
          : 500
    return reply(status, { error: safeError(error) })
  }
}

export const Route = createFileRoute("/api/import-batch")({
  server: { handlers: { POST: ({ request }) => uploadBatch(request) } },
})
