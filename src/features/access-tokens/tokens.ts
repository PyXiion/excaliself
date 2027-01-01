// Personal access tokens. A token acts as the member who made it, under the
// same Space rule as their browser session. Kept out of server.ts so the MCP
// route can use it without the server-function wrappers.

import { createHash, randomBytes, randomUUID } from "node:crypto"
import { and, desc, eq, gt } from "drizzle-orm"
import type { Db } from "@/db"
import { accessTokens, oauthGrants, PRIVATE_SPACE, users } from "@/db/schema"
import type { Tx } from "@/features/folders/tree-lock"
import { requireSpaceEditor } from "@/features/spaces/access"
import { noteUse } from "./last-used"

// Marks the string as an Excaliself token, for people and secret scanners.
const PREFIX = "exs_"
// Deliberately not a personal-token prefix. Even an older server cannot
// mistake a service credential for an unrestricted personal client.
const SERVICE_PREFIX = "exsa_"
export type ServiceRole = NonNullable<
  typeof accessTokens.$inferSelect.serviceRole
>
export type ServiceClient = {
  id: string
  client: string
  credentialId: string
  /** Server-only digest for rechecking a rotating access token at commit. */
  oauthAccessHash?: string
  spaceIds: [string]
  serviceRole: ServiceRole
}

export const hashToken = (token: string) =>
  createHash("sha256").update(token).digest("hex")

/** Returns the token itself: the only time it exists outside the client. */
export async function createAccessToken(
  db: Db,
  userId: string,
  {
    name,
    spaceIds,
    replaceId,
  }: { name: string; spaceIds: string[] | null; replaceId?: string },
) {
  if (!replaceId) return issue(db, userId, name, spaceIds, null, null)
  // A stale dialog must not issue a second replacement. Roll back the
  // revocation if insertion fails, and never give a live secret new rights.
  return db.transaction(async (tx) => {
    await revokeAccessToken(tx, userId, replaceId)
    return issue(tx, userId, name, spaceIds, null, null)
  })
}

async function issue(
  db: Pick<Db, "insert">,
  userId: string,
  name: string,
  spaceIds: string[] | null,
  serviceRole: ServiceRole | null,
  expiresAt: Date | null,
) {
  const prefix = serviceRole ? SERVICE_PREFIX : PREFIX
  const token = `${prefix}${randomBytes(32).toString("base64url")}`
  const id = randomUUID()
  await db.insert(accessTokens).values({
    id,
    userId,
    name,
    tokenHash: hashToken(token),
    start: token.slice(0, prefix.length + 4),
    serviceRole,
    expiresAt,
    spaceIds,
    createdAt: new Date(),
  })
  return { id, token, expiresAt }
}

export function listAccessTokens(db: Db, userId: string) {
  return db
    .select({
      id: accessTokens.id,
      name: accessTokens.name,
      start: accessTokens.start,
      serviceRole: accessTokens.serviceRole,
      expiresAt: accessTokens.expiresAt,
      spaceIds: accessTokens.spaceIds,
      lastUsedAt: accessTokens.lastUsedAt,
      createdAt: accessTokens.createdAt,
    })
    .from(accessTokens)
    .where(eq(accessTokens.userId, userId))
    .orderBy(desc(accessTokens.createdAt))
}

/** Revokes one of `userId`'s own tokens; anyone else's id is "not found". */
export async function revokeAccessToken(
  db: Pick<Db, "delete">,
  userId: string,
  id: string,
) {
  const revoked = await db
    .delete(accessTokens)
    .where(and(eq(accessTokens.id, id), eq(accessTokens.userId, userId)))
    .returning({ id: accessTokens.id })
  if (revoked.length === 0) throw new Error("Token not found")
}

/** The member a token acts as, `client` being the token's name. Null when unknown or revoked. */
export async function memberForToken(
  db: Db,
  token: string,
  servicesEnabled = false,
) {
  const service = token.startsWith(SERVICE_PREFIX)
  if (service ? !servicesEnabled : !token.startsWith(PREFIX)) return null
  const [row] = await db
    .select({
      tokenId: accessTokens.id,
      role: users.role,
      serviceRole: accessTokens.serviceRole,
      expiresAt: accessTokens.expiresAt,
      lastUsedAt: accessTokens.lastUsedAt,
      member: {
        id: users.id,
        name: users.name,
        email: users.email,
        client: accessTokens.name,
        spaceIds: accessTokens.spaceIds,
      },
    })
    .from(accessTokens)
    .innerJoin(users, eq(users.id, accessTokens.userId))
    .where(eq(accessTokens.tokenHash, hashToken(token)))
  if (!row) return null
  if (service) {
    if (
      row.role !== "admin" ||
      (row.serviceRole !== "edit" && row.serviceRole !== "import") ||
      !row.expiresAt ||
      row.expiresAt.getTime() <= Date.now() ||
      row.member.spaceIds?.length !== 1 ||
      !row.member.spaceIds[0] ||
      row.member.spaceIds[0] === PRIVATE_SPACE
    )
      return null
  } else if (row.serviceRole !== null || row.expiresAt !== null) return null
  noteUse(row.tokenId, row.lastUsedAt, (lastUsedAt) =>
    db
      .update(accessTokens)
      .set({ lastUsedAt })
      .where(eq(accessTokens.id, row.tokenId)),
  )
  return {
    ...row.member,
    credentialId: row.tokenId,
    serviceRole: row.serviceRole,
  }
}

/** Only an admin can explicitly opt one credential into direct changes.
 * Recheck against the actual database even after the route's admin check. */
export async function issueServiceToken(
  db: Db,
  userId: string,
  input: {
    name: string
    space: string
    role: ServiceRole
    days: 1 | 7 | 30
    replaceId?: string
  },
  enabled: boolean,
) {
  if (!enabled || input.space === PRIVATE_SPACE)
    throw new Error("Service access unavailable")
  return db.transaction(async (tx) => {
    const [admin] = await tx
      .select({ id: users.id })
      .from(users)
      .where(and(eq(users.id, userId), eq(users.role, "admin")))
      .for("share")
    if (!admin) throw new Error("Service access unavailable")
    await requireSpaceEditor(tx, userId, input.space)
    if (input.replaceId) await revokeAccessToken(tx, userId, input.replaceId)
    return issue(
      tx,
      userId,
      input.name,
      [input.space],
      input.role,
      new Date(Date.now() + input.days * 86_400_000),
    )
  })
}

/** Check again after any wait on a Room or folder lock. A concurrent
 * revocation or demotion serializes with this transaction. */
export async function serviceGrantActive(tx: Tx, client: ServiceClient) {
  if (client.oauthAccessHash !== undefined) {
    if (client.serviceRole !== "edit" || client.spaceIds[0] === PRIVATE_SPACE)
      return false
    const [grant] = await tx
      .select({ spaceIds: oauthGrants.spaceIds })
      .from(oauthGrants)
      .innerJoin(users, eq(users.id, oauthGrants.userId))
      .where(
        and(
          eq(users.id, client.id),
          eq(users.role, "admin"),
          eq(oauthGrants.id, client.credentialId),
          eq(oauthGrants.accessTokenHash, client.oauthAccessHash),
          gt(oauthGrants.accessTokenExpiresAt, new Date()),
          gt(oauthGrants.serviceExpiresAt, new Date()),
        ),
      )
      .for("share")
    return (
      grant?.spaceIds?.length === 1 && grant.spaceIds[0] === client.spaceIds[0]
    )
  }
  const [grant] = await tx
    .select({ spaceIds: accessTokens.spaceIds })
    .from(accessTokens)
    .innerJoin(users, eq(users.id, accessTokens.userId))
    .where(
      and(
        eq(users.id, client.id),
        eq(users.role, "admin"),
        eq(accessTokens.id, client.credentialId),
        eq(accessTokens.serviceRole, client.serviceRole),
        gt(accessTokens.expiresAt, new Date()),
      ),
    )
    .for("share")
  return (
    grant?.spaceIds?.length === 1 && grant.spaceIds[0] === client.spaceIds[0]
  )
}
