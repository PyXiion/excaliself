"use server"

import { createServerFn } from "@tanstack/react-start"
import { z } from "zod"
import { db } from "@/db"
import { env } from "@/env"
import {
  clientSpacesSchema,
  requireOwnSpaces,
} from "@/features/spaces/client-spaces"
import { adminMiddleware } from "@/middleware/admin"
import { authMiddleware } from "@/middleware/auth"
import {
  createAccessToken,
  issueServiceToken,
  listAccessTokens,
  revokeAccessToken,
} from "./tokens"

// Every function acts on the caller's own tokens only.

export const getAccessTokens = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(({ context }) => listAccessTokens(db, context.session.user.id))

export const createToken = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator(
    z.object({
      replaceId: z.string().min(1).optional(),
      name: z.string().trim().min(1).max(100),
      spaceIds: clientSpacesSchema,
    }),
  )
  .handler(async ({ data, context }) => {
    const userId = context.session.user.id
    await requireOwnSpaces(db, userId, data.spaceIds)
    return createAccessToken(db, userId, data)
  })

// Keep the admin boundary separate even though the form is shared.
export const createServiceToken = createServerFn({ method: "POST" })
  .middleware([adminMiddleware])
  .validator(
    z.strictObject({
      replaceId: z.string().min(1).optional(),
      name: z.string().trim().min(1).max(100),
      space: z.string().min(1).max(200),
      role: z.enum(["import", "edit"]),
      days: z.literal([1, 7, 30]),
    }),
  )
  .handler(({ data, context }) =>
    issueServiceToken(
      db,
      context.session.user.id,
      data,
      env.MCP_SERVICE_TOKENS,
    ),
  )

export const revokeToken = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator(z.object({ id: z.string() }))
  .handler(({ data, context }) =>
    revokeAccessToken(db, context.session.user.id, data.id),
  )
