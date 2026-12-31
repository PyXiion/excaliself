import { z } from "zod"
import { elementChange } from "../scene/edit"
import { MAX_ELEMENTS } from "../scene/skeleton"
import { cursorId, editInput } from "../tool-definitions"
import { identifier, key, revisionSchema } from "./receipts"
import { selectionRevisionSchema } from "./selection"

// An edit service can make ordinary diagram changes and place images. It
// cannot submit raw scenes, add HTML, change button targets or use the library.
export const serviceEditInput = z.strictObject({
  id: identifier,
  cursorId,
  brief: editInput.shape.brief,
  add: editInput.shape.add,
  images: editInput.shape.images,
  gallery: editInput.shape.gallery,
  change: z
    .array(elementChange.omit({ html: true, links: true }).strict())
    .max(MAX_ELEMENTS)
    .default([]),
  remove: editInput.shape.remove,
})

const writeFields = {
  summary: identifier
    .trim()
    .min(1)
    .describe("Brief reason for the change. Appears in drawing_history."),
  idempotencyKey: key,
}
export const commitInput = serviceEditInput.extend({
  ...writeFields,
  baseRevision: z
    .union([revisionSchema, selectionRevisionSchema])
    .describe(
      "Whole drawing revision, or selectionRevision for a change-only edit targeting exactly the selected ids. Both are available without a preview.",
    ),
})
export const appendInput = serviceEditInput
  .omit({ change: true, remove: true })
  .extend(writeFields)
export const rollbackInput = z.strictObject({
  id: identifier,
  cursorId,
  changeId: identifier.describe(
    "The exact changeId of a service edit from its receipt or drawing_history.",
  ),
  ...writeFields,
  baseRevision: revisionSchema.describe(
    "Full revision returned by the edit being undone. Do not replace this with a later revision.",
  ),
})

export type ServiceEdit = z.infer<typeof serviceEditInput>
export type Commit = z.infer<typeof commitInput>
export type Append = z.infer<typeof appendInput> & { appendOnly: true }
export type ServiceWrite = Commit | Append | z.infer<typeof rollbackInput>
