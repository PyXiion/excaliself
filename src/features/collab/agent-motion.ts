import type { AgentActivity, AgentPoint } from "./agent-activity"

// Coordinates stay in scene space until each frame so the pointer follows
// the viewport without moving the viewer's camera.
export type AgentCamera = {
  scrollX: number
  scrollY: number
  zoom: { value: number }
}
export const sceneToScreen = (point: AgentPoint, view: AgentCamera) => ({
  x: (point.x + view.scrollX) * view.zoom.value,
  y: (point.y + view.scrollY) * view.zoom.value,
})

export const screenToScene = (point: AgentPoint, view: AgentCamera) => ({
  x: point.x / view.zoom.value - view.scrollX,
  y: point.y / view.zoom.value - view.scrollY,
})

const IN = 230
const REST = 290
const MOVE = 510
const STEP = REST + MOVE
// A single target outlasts the server's 2.5s slow-render heartbeat.
const TAIL = 3200
const OUT = 310
const smooth = (t: number) => t * t * (3 - 2 * t)
const clamp = (t: number) => Math.min(1, Math.max(0, t))

export function motionAt(
  points: AgentPoint[],
  view: AgentCamera,
  elapsed: number,
  reduced: boolean,
  previous?: AgentPoint,
) {
  if (reduced)
    return elapsed >= TAIL
      ? null
      : {
          ...sceneToScreen(points[points.length - 1], view),
          opacity: 1,
          ring: 0,
          angle: 0,
        }
  // A new target can arrive in the middle of any stroke. Retarget from the
  // last drawn scene point, even if the viewer panned or zoomed meanwhile.
  const entry = previous ? 370 : IN
  if (previous && elapsed < entry) {
    const from = sceneToScreen(previous, view)
    const to = sceneToScreen(points[0], view)
    const t = smooth(clamp(elapsed / entry))
    const dx = to.x - from.x,
      dy = to.y - from.y
    const lift =
      Math.sin(t * Math.PI) * Math.min(24, Math.hypot(dx, dy) * 0.075)
    return {
      x: from.x + dx * t,
      y: from.y + dy * t - lift,
      angle: Math.sign(dx) * lift * 0.46,
      opacity: 1,
      ring: 0,
    }
  }
  const end = entry + (points.length - 1) * STEP + TAIL
  if (elapsed >= end) return null
  const time = Math.max(0, elapsed - entry)
  const index = Math.min(points.length - 1, Math.floor(time / STEP))
  const local = time - index * STEP
  const from = sceneToScreen(points[index], view)
  const to = sceneToScreen(points[index + 1] ?? points[index], view)
  const enter = 1 - (1 - clamp(elapsed / IN)) ** 3
  const t = smooth(clamp((local - REST) / MOVE))
  const dx = to.x - from.x,
    dy = to.y - from.y
  // Slightly bowed strokes, stopping exactly at each changed object.
  const lift = Math.sin(t * Math.PI) * Math.min(28, Math.hypot(dx, dy) * 0.085)
  return {
    x: from.x + dx * t - 25 * (1 - enter),
    y: from.y + dy * t + 14 * (1 - enter) - lift,
    opacity: Math.min(
      clamp(elapsed / 100),
      smooth(clamp((end - elapsed) / OUT)),
    ),
    ring: elapsed < entry ? 0 : clamp(local / 440),
    angle: Math.sign(dx) * lift * 0.46,
  }
}

/** Keep an off-screen operation discoverable without moving the camera.
 * Intersect the ray from the viewport center with the inset screen edges. */
export function visibleTip(
  state: AgentPoint & { angle: number },
  view: { width: number; height: number },
) {
  const { x, y, angle } = state
  if (x >= 0 && y >= 0 && x <= view.width && y <= view.height)
    return { x, y, angle, edge: false }
  const cx = view.width / 2,
    cy = view.height / 2
  const dx = x - cx,
    dy = y - cy
  const scale = Math.min(
    1,
    Math.max(1, cx - 22) / Math.max(1, Math.abs(dx)),
    Math.max(1, cy - 62) / Math.max(1, Math.abs(dy)),
  )
  return {
    x: cx + dx * scale,
    y: cy + dy * scale,
    angle: (Math.atan2(dy, dx) * 180) / Math.PI + 135,
    edge: true,
  }
}

const palette = [
  "#5941d6",
  "#00776d",
  "#b53166",
  "#2161be",
  "#b14a0d",
  "#6540a4",
]
export type ActiveCursor = AgentActivity & { color: string; sequence: number }

/** Each agent keeps its mounted pointer across consecutive operations.
 * Concurrent agents use different colors even if their first choices match. */
export function showActivity(
  active: ActiveCursor[],
  activity: AgentActivity,
  sequence: number,
) {
  const others = active
    .filter((c) => c.agent !== activity.agent)
    .slice(1 - palette.length)
  const held = active.find((c) => c.agent === activity.agent)
  let slot = Number.parseInt(activity.agent.slice(0, 4), 16) % palette.length
  while (others.some((c) => c.color === palette[slot]))
    slot = (slot + 1) % palette.length
  const color = held?.color ?? palette[slot]
  // Two agents reading the same board need distinct starting targets. Rotate
  // the sampled points, so both paths still visit only real objects.
  const readers = others.filter((c) => c.kind === "read").length
  const count = activity.points.length
  const offset =
    activity.kind === "read"
      ? (Math.floor(readers / 2) + (readers % 2) * Math.ceil(count / 2)) % count
      : 0
  const points = offset
    ? [...activity.points.slice(offset), ...activity.points.slice(0, offset)]
    : activity.points
  return [...others, { ...activity, sequence, color, points }]
}

export type Badge = { left: number; top: number; width: number }

/** Prefer the bottom-right of the tip. Stack simultaneous labels when
 * agents visit the same object. Older cursors have priority to avoid jitter. */
export function placeBadge(
  x: number,
  y: number,
  width: number,
  view: { width: number; height: number },
  occupied: Map<number, Badge>,
  sequence: number,
): Badge {
  const maxX = Math.max(2, view.width - width - 2)
  const maxY = Math.max(2, view.height - 26 - 2)
  const left = x + 13 <= maxX ? x + 13 : Math.max(2, x - width - 5)
  const preferred = Math.min(
    maxY,
    y + 13 <= maxY ? y + 13 : Math.max(2, y - 31),
  )
  const fits = (top: number) => {
    if (top < 2 || top > maxY) return false
    for (const [id, other] of occupied) {
      if (
        id < sequence &&
        Math.abs(top - other.top) < 30 &&
        left < other.left + other.width + 4 &&
        left + width + 4 > other.left
      )
        return false
    }
    return true
  }
  if (!fits(preferred)) {
    for (let i = 1; i < palette.length; i++) {
      for (const top of [preferred + i * 30, preferred - i * 30]) {
        if (fits(top)) return { left, top, width }
      }
    }
  }
  return { left, top: preferred, width }
}
