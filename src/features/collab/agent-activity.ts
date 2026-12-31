import { isFiniteNumber, isRecord } from "./wire-guards"

// A live highlight of an authorized MCP operation. A server-only
// message with no seat, cursor button, participant or editable scene data.
export const MAX_AGENT_STOPS = 6
export const MAX_AGENT_PATH_POINTS = 12
export type AgentPoint = { x: number; y: number }
/** Geometry only. Boxes rotate about their centers. Paths are already in
 * scene coordinates, including the connector's rotation. */
export type AgentMark =
  | {
      mode: "create" | "update"
      shape: "box" | "ellipse" | "diamond" | "text"
      x: number
      y: number
      width: number
      height: number
      angle: number
    }
  | { mode: "create" | "update"; shape: "line"; path: AgentPoint[] }
export type AgentStop = AgentPoint & { mark?: AgentMark }
const AGENT_ACTIONS = [
  "read",
  "focus",
  "check",
  "preview",
  "export",
  "add",
  "edit",
  "remove",
  "rollback",
] as const
const isAgentAction = (
  value: unknown,
): value is (typeof AGENT_ACTIONS)[number] =>
  AGENT_ACTIONS.some((action) => action === value)
export type AgentActivity = {
  agent: string
  kind: (typeof AGENT_ACTIONS)[number]
  points: AgentStop[]
}

// Allow room around the MCP placement limits for rotated endpoints, while
// keeping pathological imported coordinates out of the cursor overlay.
export const isAgentCoordinate = (value: unknown): value is number =>
  isFiniteNumber(value) && Math.abs(value) <= 1_000_000
export const isAgentAngle = (value: unknown): value is number =>
  isFiniteNumber(value) && Math.abs(value) <= 2 * Math.PI
const isAgentDimension = (value: unknown): value is number =>
  isFiniteNumber(value) && value > 0 && value <= 100_000

/** Apply the same small allowlist on the sender and receiver. A bad mark
 * drops only the outline. The cursor can still visit the stop. */
export function parseAgentMark(value: unknown): AgentMark | undefined {
  if (!isRecord(value)) return
  const { mode, shape } = value
  if (mode !== "create" && mode !== "update") return
  if (shape === "line") {
    if (
      !Array.isArray(value.path) ||
      value.path.length < 2 ||
      value.path.length > MAX_AGENT_PATH_POINTS ||
      Object.keys(value).length !== 3
    )
      return
    const path: AgentPoint[] = []
    for (const point of value.path) {
      if (
        !isRecord(point) ||
        !isAgentCoordinate(point.x) ||
        !isAgentCoordinate(point.y) ||
        Object.keys(point).length !== 2
      )
        return
      path.push({ x: point.x, y: point.y })
    }
    if (path.every((p) => p.x === path[0].x && p.y === path[0].y)) return
    return { mode, shape, path }
  }
  const { x, y, width, height, angle } = value
  if (
    (shape !== "box" &&
      shape !== "ellipse" &&
      shape !== "diamond" &&
      shape !== "text") ||
    !isAgentCoordinate(x) ||
    !isAgentCoordinate(y) ||
    !isAgentDimension(width) ||
    !isAgentDimension(height) ||
    !isAgentAngle(angle) ||
    Object.keys(value).length !== 7
  )
    return
  return { mode, shape, x, y, width, height, angle }
}

/** A malformed stop invalidates the route. A missing or unrecognized mark
 * is optional, so old clients and cursor-only events still work. */
export function parseAgentActivity(
  payload: Record<string, unknown>,
): AgentActivity | null {
  const { agent, kind, points } = payload
  if (
    typeof agent !== "string" ||
    !/^[a-f0-9]{12}$/.test(agent) ||
    !isAgentAction(kind) ||
    !Array.isArray(points) ||
    !points.length ||
    points.length > MAX_AGENT_STOPS
  )
    return null
  const stops: AgentStop[] = []
  for (const point of points) {
    if (
      !isRecord(point) ||
      !isAgentCoordinate(point.x) ||
      !isAgentCoordinate(point.y)
    )
      return null
    const stop: AgentStop = { x: point.x, y: point.y }
    const mark =
      (kind === "add" || kind === "edit") && parseAgentMark(point.mark)
    if (mark) stop.mark = mark
    stops.push(stop)
  }
  return { agent, kind, points: stops }
}
