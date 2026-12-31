import type { ExcalidrawImperativeAPI } from "@excalidraw/excalidraw/types"
import { useEffect, useRef } from "react"
import { type Mark, surfaceScale } from "./agent-marks"
import { drawAgentMark } from "./draw-agent-mark"

/** One transparent surface, only while a member is seeing actual writes.
 * Every mark uses the current camera. Tool menus and gestures are untouched. */
export function AgentMarks({
  api,
  marks,
  finish,
}: {
  api: Pick<ExcalidrawImperativeAPI, "getAppState">
  marks: Mark[]
  finish: (sequence: number) => void
}) {
  const surface = useRef<HTMLCanvasElement>(null)
  useEffect(() => {
    const last = marks.at(-1)
    const canvas = surface.current
    if (!canvas || !last) return
    const ctx = canvas.getContext("2d")
    if (!ctx) {
      finish(last.sequence)
      return
    }
    const quiet = window.matchMedia("(prefers-reduced-motion: reduce)")
    let frame = 0
    const paint = (now: number) => {
      if (document.hidden) {
        finish(last.sequence)
        return
      }
      const view = api.getAppState()
      const ratio = surfaceScale(
        view.width,
        view.height,
        window.devicePixelRatio || 1,
      )
      const w = Math.ceil(view.width * ratio)
      const h = Math.ceil(view.height * ratio)
      if (canvas.width !== w) canvas.width = w
      if (canvas.height !== h) canvas.height = h
      ctx.setTransform(ratio, 0, 0, ratio, 0, 0)
      ctx.clearRect(0, 0, view.width + 1, view.height + 1)
      let pending = false
      for (const entry of marks) {
        if (drawAgentMark(ctx, view, entry, now, quiet.matches)) pending = true
      }
      if (pending) frame = requestAnimationFrame(paint)
      else finish(last.sequence)
    }
    frame = requestAnimationFrame(paint)
    return () => cancelAnimationFrame(frame)
  }, [api, marks, finish])
  return (
    <canvas
      ref={surface}
      aria-hidden="true"
      data-agent-marks={marks.length}
      className="pointer-events-none absolute inset-0 size-full select-none"
    />
  )
}
