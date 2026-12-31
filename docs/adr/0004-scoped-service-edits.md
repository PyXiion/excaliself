# Single-Space service edits through the Room

[ADR 0003](0003-ai-edits-are-proposals-the-member-applies.md) remains the
rule for personal tokens and OAuth connections. A separate administrator
grant can opt into immediate service edits. No service sits in a browser
seat, consumes a Proposal or supplies an Apply acknowledgement.

## Boundaries

- Service tokens use a distinct prefix, hashed storage, an issuer who must
  still be an admin, one exact shared Space, a role and an expiry. Issuing
  and authenticating them requires `MCP_SERVICE_TOKENS=true` outside preview
  mode. Normal clients cannot request a role by sending a tool argument.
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

The log covers automation, not the complete browser history. Revisions detect
changes already accepted by the Room. Edits still on an offline device are
handled later by ordinary peer reconciliation. Receipts identify a credential,
so a retry after rotating a token needs a manual history check. Moving a
drawing hides earlier Space log entries while it is elsewhere. Permanent
deletion cascades the detailed log, retaining only the hashed request marker
and count. A database backup remains necessary. A member uses Trash to undo
the creation of a drawing. Service access grants no trash or purge tools.
