# Single-Space service edits through the Room

[ADR 0003](0003-ai-edits-are-proposals-the-member-applies.md) remains the
rule for personal tokens and ordinary OAuth connections. A separate
administrator decision can opt one service into immediate edits. No service sits in a browser
seat, consumes a Proposal or supplies an Apply acknowledgement.

## Boundaries

- Service tokens use a distinct prefix, hashed storage, an issuer who must
  still be an admin, one exact shared Space, a role and an expiry. Issuing
  and authenticating them requires `MCP_SERVICE_TOKENS=true` outside preview
  mode. Normal clients cannot request a role by sending a tool argument.
- An administrator may also convert one of their own exchanged OAuth grants
  through a separate, session-authenticated Settings POST. This requires the
  same server flag. The administrator picks one editable shared Space within
  the previous grant. The transaction locks the issuer and grant, fixes a
  deadline of 1, 7 or 30 days, narrows the Space list and retires the old
  access token. The next refresh rotates to service-only prefixes. A regular
  OAuth sign-in never inherits automation from another grant, even for the
  same application. Neither OAuth parameters nor MCP arguments can enable it.
- Automated OAuth access and rotation check the server flag, current admin
  role, grant shape and fixed deadline. An expired or disabled grant fails
  closed. It cannot revert to ordinary member privileges. A queued write
  checks the current access-token digest and both deadlines under a database
  lock. Disconnect removes the grant. To return to normal, connect again.
- The MCP server registers Space-filtered reads, batch creation, inspection
  and history before the service branch. Only edit services also receive
  preview, commit and rollback. Registration stops before member tools.
  All Space predicates use the scoped actor, including for the admin issuer.
- Creation uses the normal folder placement lock and scene import pipeline.
  Existing drawings can only receive validated deltas. Services cannot touch
  Private drawings. Shared drawings always use a Room ([ADR 0002](0002-team-drawings-always-a-room.md)).
  Run one application process.

## Write protocol

1. Check edit access. Queue a service operation on the existing Room's scene
   promise, creating a temporary Room if needed. Flush earlier peer work
   through its ordinary writer. Refuse a commit if that flush failed.
2. In one transaction lock the drawing, repeat scope and current grant checks,
   then reserve an idempotency key. A successful identical request replays
   its receipts after access checks. A failed transaction releases the key.
   A purged drawing cannot be recreated by replaying the old key.
3. Require the caller's revision to equal both the stored and live hashes of
   the complete ordered element array, including versions and tombstones.
   A viewport or title change alone does not invalidate a plan. Run the same
   diagram and image planners used for Proposals. Keep existing layer order
   and assign appended indices with Excalidraw's fractional indexing package.
4. Persist changed elements, files, search text, receipt and log in one
   transaction. Only after commit install the delta in memory and send it
   to connected seats. Later scene frames and joins wait for that outcome.
   Notification delivery is best effort. Reconnect or inspect for the
   authoritative result. A process restart can replay a receipt from Postgres.
5. Keep one inverse per drawing, including the previous values of touched
   elements and any removed image bytes needed after a sweep. Rollback checks
   the current Space, change ID and exact resulting revision. It creates fresh
   higher versions and tombstones for additions. It cannot overwrite a later
   peer edit. A new service edit or rollback clears the previous inverse.

## Operational limits

The log covers automation. Revisions detect browser edits already accepted
by the Room. Edits still on an offline device are
handled later by ordinary peer reconciliation. Receipts identify a credential.
An OAuth refresh preserves the grant ID and its idempotency keys. Switching to
another grant or issuing a replacement static token requires a history check.
The optional worker cursor ID never affects authorization, receipts or logs.
Moving a drawing hides earlier Space log entries while it is elsewhere.
Permanent deletion cascades the detailed log, retaining only the hashed request marker
and count. A database backup remains necessary. A member uses Trash to undo
the creation of a drawing. Service access grants no trash or purge tools.
