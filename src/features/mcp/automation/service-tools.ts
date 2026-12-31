import type { McpServer } from "@modelcontextprotocol/server"
import type { Db } from "@/db"
import type { ServiceClient } from "@/features/access-tokens/tokens"
import { loadImageFiles, sceneBackgroundColor } from "../export/scene-data"
import { reviewResult } from "../review/result"
import { reviewScene } from "../review/review"
import { toolDefinitions } from "../tool-definitions"
import { previewTargets } from "./activity"
import {
  appendInput,
  changeTargets,
  commitInput,
  planServiceEdit,
  rollbackInput,
  serviceEditInput,
  writeServiceEdit,
} from "./edits"
import { showAgent, whileRendering } from "./live"
import { describeScene, safeError } from "./receipts"
import { selectionSnapshot } from "./selection"
import { readCurrent, resultOf } from "./tools"

const write = {
  readOnlyHint: false,
  destructiveHint: true,
  idempotentHint: true,
  openWorldHint: false,
}

export function registerServiceTools(
  server: McpServer,
  db: Db,
  client: ServiceClient,
  origin: string,
) {
  const url = (id: string) => `${origin}/draw/${id}`
  server.registerTool(
    "preview_drawing_edit",
    {
      title: "Preview an automated change",
      description:
        "Optional visual check of native diagram edits, a structured brief, image placements or a gallery. Nothing is saved. Check the PNG and issues, then use the returned baseRevision and the same change in commit_drawing_edit. Service edits do not support library placements or HTML.",
      inputSchema: serviceEditInput.extend({
        view: toolDefinitions.preview_drawing_edit.inputSchema.shape.view,
      }),
      annotations: { readOnlyHint: true },
    },
    async ({ view, ...input }) => {
      try {
        const {
          elements: current,
          envelope,
          space,
        } = await readCurrent(db, client, input.id)
        const plan = await planServiceEdit(db, current, input)
        const cue = showAgent(
          client,
          input.id,
          space,
          "preview",
          previewTargets(current, plan.changes),
          input.cursorId,
        )
        const review = await whileRendering(input.id, cue, () =>
          reviewScene({
            elements: plan.after,
            loadFiles: async (images) => {
              const files = await loadImageFiles(db, input.id, images)
              for (const file of plan.files)
                files.set(file.fileId, {
                  id: file.fileId,
                  mimeType: file.mimeType,
                  dataURL: file.dataUrl,
                  created: Date.now(),
                })
              return files
            },
            backgroundColor: sceneBackgroundColor(envelope),
            focus: new Set(plan.changes.map((el) => el.id)),
            before: new Map(current.map((el) => [el.id, el])),
            refOf: (id) => id,
            view,
          }),
        )
        const targets = changeTargets(input)
        const scope = targets && selectionSnapshot(input.id, current, targets)
        return reviewResult(review, {
          saved: false,
          ...(scope && { selectionRevision: scope.revision }),
          baseRevision: describeScene(current).revision,
          changes: plan.descriptions,
          url: url(input.id),
        })
      } catch (error) {
        return {
          isError: true,
          content: [{ type: "text" as const, text: safeError(error) }],
        }
      }
    },
  )
  server.registerTool(
    "commit_drawing_edit",
    {
      title: "Commit an automated change",
      description:
        "Service edit scope only. Writes immediately without a member proposal. Pass baseRevision from read_drawing or inspect_drawing, a summary and a new idempotencyKey. For change alone, use selectionRevision for those exact ids to avoid conflicts on unrelated edits. Use the whole revision for mixed changes, additions and removals. Preview is optional. On REVISION_CONFLICT, reread and replan. On a timeout retry the identical input and key. Verify the result with inspect_drawing.",
      inputSchema: commitInput,
      annotations: write,
    },
    (input) =>
      resultOf(async () => ({
        ...(await writeServiceEdit(db, client, input)),
        url: url(input.id),
      })),
  )
  server.registerTool(
    "append_drawing",
    {
      title: "Append an independent block",
      description:
        "Edit service only. Add a self-contained diagram, brief, images or gallery below the latest content. Coordinates are local to this new block. Connect only shapes in this request. No existing element can change. No baseRevision or preview is required. Returns createdIds. On a timeout retry the identical input and key.",
      inputSchema: appendInput,
      annotations: { ...write, destructiveHint: false },
    },
    (input) =>
      resultOf(async () => ({
        ...(await writeServiceEdit(db, client, { ...input, appendOnly: true })),
        url: url(input.id),
      })),
  )
  server.registerTool(
    "rollback_drawing_edit",
    {
      title: "Reverse a service edit",
      description:
        "Use the original edit's changeId and full revision as baseRevision, with a new key. The latest unchanged service edit can be reversed. For recent small appends and selection changes, the same connection can also undo after unrelated edits if all affected objects and dependencies still match. Never substitute a later revision. Cannot reverse an import or undo a member's edit.",
      inputSchema: rollbackInput,
      annotations: write,
    },
    (input) =>
      resultOf(async () => ({
        ...(await writeServiceEdit(db, client, input)),
        url: url(input.id),
      })),
  )
}
