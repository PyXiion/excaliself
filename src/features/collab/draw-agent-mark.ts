import type { AgentMark } from "./agent-activity"
import { type Mark, markAt } from "./agent-marks"

type View = {
  width: number
  height: number
  scrollX: number
  scrollY: number
  zoom: { value: number }
}
type Phase = NonNullable<ReturnType<typeof markAt>>
type Context = CanvasRenderingContext2D

// Use screen units for line weight, padding and sparkles. Zoom and pan only
// affect the underlying geometry, never the user's viewport or selection.
function trace(
  ctx: Context,
  path: Path2D,
  length: number,
  phase: Phase,
  color: string,
) {
  const distance = phase.progress * length
  ctx.lineJoin = "round"
  ctx.lineCap = "round"
  if (phase.progress < 1) ctx.setLineDash([distance, length + 1])
  const stroke = (ink: string, weight: number, alpha: number) => {
    ctx.strokeStyle = ink
    ctx.lineWidth = weight
    ctx.globalAlpha = alpha * phase.opacity
    ctx.stroke(path)
  }
  stroke(color, 10, 0.14)
  stroke("#fff", 4.25, 0.83)
  stroke(color, 2.35, 1)
  if (phase.progress < 1 && distance > 4) {
    const glint = Math.min(11, distance)
    ctx.setLineDash([glint, length + 1])
    ctx.lineDashOffset = glint - distance
    stroke("#fff", 1.6, 0.94)
  }
  ctx.setLineDash([])
  ctx.lineDashOffset = 0
}

function sparkle(ctx: Context, x: number, y: number, r: number, color: string) {
  ctx.beginPath()
  ctx.moveTo(x, y - r)
  ctx.quadraticCurveTo(x + r * 0.12, y - r * 0.12, x + r, y)
  ctx.quadraticCurveTo(x + r * 0.12, y + r * 0.12, x, y + r)
  ctx.quadraticCurveTo(x - r * 0.12, y + r * 0.12, x - r, y)
  ctx.quadraticCurveTo(x - r * 0.12, y - r * 0.12, x, y - r)
  ctx.strokeStyle = "#fff"
  ctx.lineWidth = 2.2
  ctx.stroke()
  ctx.fillStyle = color
  ctx.fill()
}

function surface(
  ctx: Context,
  path: Path2D,
  w: number,
  h: number,
  phase: Phase,
  color: string,
) {
  ctx.fillStyle = color
  ctx.globalAlpha = phase.opacity * 0.068
  ctx.fill(path)
  if (!phase.shine) return
  const band = Math.min(w * 0.48, 120)
  const x = -w / 2 - band + phase.sweep * (w + 2 * band)
  const tilt = Math.min(band * 0.24, h * 0.25)
  const sheen = ctx.createLinearGradient(x - band, -tilt, x + band, tilt)
  sheen.addColorStop(0, `${color}00`)
  sheen.addColorStop(0.38, `${color}30`)
  sheen.addColorStop(0.55, "#ffffff92")
  sheen.addColorStop(1, `${color}00`)
  ctx.fillStyle = sheen
  ctx.globalAlpha = phase.shine * 0.7
  ctx.fill(path)
}

type ObjectMark = Exclude<AgentMark, { shape: "line" }>

function objectMark(
  ctx: Context,
  mark: ObjectMark,
  view: View,
  phase: Phase,
  color: string,
) {
  const z = view.zoom.value
  const x = (mark.x + mark.width / 2 + view.scrollX) * z
  const y = (mark.y + mark.height / 2 + view.scrollY) * z
  const size = Math.hypot(mark.width, mark.height) * z
  const radius = size / 2 + 28
  if (
    size < 5 ||
    size > Math.max(view.width, view.height) * 4 ||
    x + radius < 0 ||
    x - radius > view.width ||
    y + radius < 0 ||
    y - radius > view.height
  )
    return
  ctx.translate(x, y)
  ctx.rotate(mark.angle)
  const w = mark.width * z
  const h = mark.height * z
  const a = w / 2 + 4,
    b = h / 2 + 4
  const outline = new Path2D()
  let length: number
  switch (mark.shape) {
    case "text": {
      const wash = new Path2D()
      wash.roundRect(-a, -b, 2 * a, 2 * b, 5)
      surface(ctx, wash, w, h, phase, color)
      outline.moveTo(-w / 2, b)
      outline.quadraticCurveTo(0, b - 4, w / 2, b)
      length = w + 1
      break
    }
    case "diamond":
      outline.moveTo(0, -b)
      outline.lineTo(a, 0)
      outline.lineTo(0, b)
      outline.lineTo(-a, 0)
      outline.closePath()
      length = 4 * Math.hypot(a, b)
      break
    case "ellipse":
      outline.ellipse(0, 0, a, b, 0, -Math.PI / 2, 1.5 * Math.PI)
      length = Math.PI * (3 * (a + b) - Math.sqrt((3 * a + b) * (a + 3 * b)))
      break
    case "box": {
      const r = Math.min(18, Math.min(a, b) * 0.29)
      outline.roundRect(-a, -b, 2 * a, 2 * b, r)
      length = 4 * (a + b - 2 * r) + 2 * Math.PI * r
      break
    }
  }
  if (mark.shape !== "text") surface(ctx, outline, w, h, phase, color)
  trace(ctx, outline, length, phase, color)
  if (phase.spark > 0.015 && w > 22) {
    const sx =
      mark.shape === "ellipse" ? a * 0.72 : mark.shape === "diamond" ? 0 : a
    const sy = mark.shape === "ellipse" ? -b * 0.72 : -b
    ctx.globalAlpha = phase.spark
    sparkle(ctx, sx - 3, sy - 3, phase.spark * 9, color)
    sparkle(ctx, sx + 9, sy - 10, phase.spark * 4.2, color)
  }
}

function connector(
  ctx: Context,
  mark: Extract<AgentMark, { shape: "line" }>,
  view: View,
  phase: Phase,
  color: string,
) {
  const path = new Path2D()
  let length = 0,
    lastX = 0,
    lastY = 0
  for (const [i, point] of mark.path.entries()) {
    const x = (point.x + view.scrollX) * view.zoom.value
    const y = (point.y + view.scrollY) * view.zoom.value
    if (i === 0) path.moveTo(x, y)
    else {
      path.lineTo(x, y)
      length += Math.hypot(x - lastX, y - lastY)
    }
    lastX = x
    lastY = y
  }
  if (length < 4 || length > Math.max(view.width, view.height) * 8) return
  trace(ctx, path, length, phase, color)
  if (phase.spark > 0.015) {
    ctx.globalAlpha = phase.spark
    sparkle(ctx, lastX, lastY, phase.spark * 6, color)
  }
}

/** A transient annotation over the native drawing. No image or drawing
 * contents are copied into this layer. Return false when the mark is done. */
export function drawAgentMark(
  ctx: Context,
  view: View,
  entry: Mark,
  now: number,
  reduced: boolean,
) {
  const age = now - entry.start
  if (age < 0 && !reduced) return true
  const { mark, color } = entry
  const phase = markAt(mark.mode, Math.max(0, age), reduced)
  if (!phase) return false
  ctx.save()
  if (mark.shape === "line") connector(ctx, mark, view, phase, color)
  else objectMark(ctx, mark, view, phase, color)
  ctx.restore()
  return true
}
