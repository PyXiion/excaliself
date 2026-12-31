import {
  type AgentMark,
  type AgentPoint,
  type AgentStop,
  isAgentAngle,
  isAgentCoordinate,
  MAX_AGENT_PATH_POINTS,
  parseAgentMark,
} from "@/features/collab/agent-activity"

/** Excalidraw stores the first point as the origin. A connector going
 * left or up can have its center on the negative side of that origin. */
function connectorPath(el: Record<string, unknown>): AgentPoint[] | undefined {
  const { points, x, y, angle = 0 } = el
  if (
    !Array.isArray(points) ||
    points.length < 2 ||
    points.length > MAX_AGENT_PATH_POINTS ||
    !isAgentCoordinate(x) ||
    !isAgentCoordinate(y) ||
    !isAgentAngle(angle)
  )
    return
  const path: AgentPoint[] = []
  for (const pair of points) {
    if (
      !Array.isArray(pair) ||
      pair.length !== 2 ||
      !isAgentCoordinate(pair[0]) ||
      !isAgentCoordinate(pair[1])
    )
      return
    path.push({ x: x + pair[0], y: y + pair[1] })
  }
  if (!angle) return path
  const xs = path.map((point) => point.x)
  const ys = path.map((point) => point.y)
  const cx = (Math.min(...xs) + Math.max(...xs)) / 2
  const cy = (Math.min(...ys) + Math.max(...ys)) / 2
  const sin = Math.sin(angle)
  const cos = Math.cos(angle)
  return path.map(({ x, y }) => ({
    x: cx + (x - cx) * cos - (y - cy) * sin,
    y: cy + (x - cx) * sin + (y - cy) * cos,
  }))
}

function markFor(
  el: Record<string, unknown>,
  mode: AgentMark["mode"],
): AgentMark | undefined {
  const { type, x, y, width, height, angle = 0, opacity = 100 } = el
  if (
    el.isDeleted ||
    typeof opacity !== "number" ||
    !(opacity > 0 && opacity <= 100)
  )
    return
  if (type === "text" && typeof el.text === "string" && !el.text.trim()) return
  switch (type) {
    case "line":
    case "arrow":
      return parseAgentMark({ mode, shape: "line", path: connectorPath(el) })
    case "rectangle":
    case "image":
    case "stickynote":
    case "frame":
    case "magicframe":
    case "embeddable":
    case "iframe":
      return parseAgentMark({ mode, shape: "box", x, y, width, height, angle })
    case "text":
    case "ellipse":
    case "diamond":
      return parseAgentMark({ mode, shape: type, x, y, width, height, angle })
  }
}

/** Resolve only the sampled targets. Use the same rotated connector tip
 * on reads as on writes without sending its path on a read. */
export function stopFor(
  el: Record<string, unknown>,
  point: AgentPoint,
  mode?: AgentMark["mode"],
): AgentStop {
  const mark = mode && markFor(el, mode)
  if (mark?.shape === "line")
    return { ...mark.path[mark.path.length - 1], mark }
  if (mark) return { ...point, mark }
  if (el.angle && (el.type === "line" || el.type === "arrow")) {
    const tip = connectorPath(el)?.at(-1)
    if (tip && isAgentCoordinate(tip.x) && isAgentCoordinate(tip.y)) return tip
  }
  return point
}

/** Cheap candidate position. A large scene can have thousands of candidates
 * but only a handful of selected stops need their full geometry. */
export function pointFor(el: Record<string, unknown>): AgentPoint | undefined {
  const { x, y } = el
  if (typeof x !== "number" || typeof y !== "number") return
  const width = typeof el.width === "number" ? el.width : 0
  const height = typeof el.height === "number" ? el.height : 0
  const end = Array.isArray(el.points) ? el.points.at(-1) : null
  const [dx, dy] =
    Array.isArray(end) &&
    typeof end[0] === "number" &&
    typeof end[1] === "number"
      ? end
      : // A badge trails down and right. Aim near the lower edge to leave
        // labels and faces legible while the pointer rests.
        [width * 0.84, height * 0.96]
  const angle = typeof el.angle === "number" ? el.angle : 0
  const cos = Math.cos(angle),
    sin = Math.sin(angle)
  const px = dx - width / 2,
    py = dy - height / 2
  const point = {
    x: x + width / 2 + px * cos - py * sin,
    y: y + height / 2 + px * sin + py * cos,
  }
  if (!isAgentCoordinate(point.x) || !isAgentCoordinate(point.y)) return
  return point
}
