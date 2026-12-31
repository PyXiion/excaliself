import type { AgentActivity, AgentMark } from "./agent-activity"
import { type ActiveCursor, showActivity } from "./agent-motion"

export type Mark = {
  mark: AgentMark
  color: string
  sequence: number
  start: number
  delay: number
}
export type ActivityLayer = { cursors: ActiveCursor[]; marks: Mark[] }

const MAX_MARKS = 24
const STAGGER = 92
// With reduced motion, the entire batch appears and clears as a single cue.
export const markAge = (entry: Mark, now: number, reduced: boolean) =>
  now - entry.start - (reduced ? 0 : entry.delay)
const lifespan = (mode: AgentMark["mode"]) => (mode === "create" ? 1440 : 1170)

/** A check often arrives a few milliseconds after a commit. It can move the
 * cursor immediately without replacing the highlight on the saved object. */
export function activate(
  layer: ActivityLayer,
  activity: AgentActivity,
  sequence: number,
  now: number,
): ActivityLayer {
  const cursors = showActivity(layer.cursors, activity, sequence)
  const cursor = cursors[cursors.length - 1]
  const added: Mark[] = []
  for (const { mark } of cursor.points) {
    if (mark)
      added.push({
        mark,
        color: cursor.color,
        sequence,
        start: now,
        delay: added.length * STAGGER,
      })
  }
  const marks = added.length
    ? [
        ...layer.marks.filter(
          (m) => markAge(m, now, false) < lifespan(m.mark.mode),
        ),
        ...added,
      ].slice(-MAX_MARKS)
    : layer.marks
  return { cursors, marks }
}

export const dropCursor = (
  layer: ActivityLayer,
  sequence: number,
): ActivityLayer => ({
  ...layer,
  cursors: layer.cursors.filter((c) => c.sequence !== sequence),
})

export const finishMarks = (
  layer: ActivityLayer,
  sequence: number,
): ActivityLayer =>
  layer.marks.at(-1)?.sequence === sequence ? { ...layer, marks: [] } : layer

export function surfaceScale(width: number, height: number, ratio: number) {
  if (width <= 0 || height <= 0) return 1
  return Math.min(2, ratio, Math.sqrt(8_000_000 / (width * height)))
}

const clamp = (n: number) => Math.max(0, Math.min(1, n))
const bell = (t: number) => Math.sin(Math.PI * clamp(t))

export function markAt(mode: AgentMark["mode"], age: number, reduced: boolean) {
  if (age < 0) return null
  if (reduced)
    return age < 740
      ? { progress: 1, opacity: 0.72, shine: 0, spark: 0, sweep: 1 }
      : null
  const t = age / lifespan(mode)
  if (t >= 1) return null
  const create = mode === "create"
  const sweep = clamp((t - 0.06) / 0.62)
  return {
    progress: 1 - (1 - clamp(t / (create ? 0.52 : 0.38))) ** 2,
    opacity: clamp(t / 0.067) * clamp((1 - t) / 0.37),
    shine: bell(sweep),
    spark: create ? bell((t - 0.27) / 0.48) ** 2 : 0,
    sweep,
  }
}
