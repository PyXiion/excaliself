import type { SceneElement } from "@/features/collab/protocol"
import { belowContent, contentBounds } from "../scene/gallery"
import { coordinate, SceneInputError } from "../scene/skeleton"

/** The block was planned in isolation, so even an arrow cannot reference
 * or mutate an existing object. Keep relative positions including all labels
 * and connector paths. Both geometry and layer order use the queued scene. */
export function placeAppend(current: SceneElement[], block: SceneElement[]) {
  const bounds = contentBounds(block)
  if (!bounds) throw new SceneInputError("Nothing to append.")
  const anchor = belowContent(current)
  const dx = anchor.x - bounds.left,
    dy = anchor.y - bounds.top
  const seen = new Set(current.map((el) => el.id))
  return block.map((el) => {
    const x = Number(el.x) + dx
    const y = Number(el.y) + dy
    if (el.isDeleted || seen.has(el.id))
      throw new SceneInputError("An append can only create new objects.")
    if (!coordinate.safeParse(x).success || !coordinate.safeParse(y).success)
      throw new SceneInputError(
        "The block would be outside the drawing limits. Choose another drawing or use a positioned edit.",
      )
    seen.add(el.id)
    return { ...el, x, y }
  })
}
