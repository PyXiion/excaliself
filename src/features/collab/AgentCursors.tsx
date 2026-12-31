import type { ExcalidrawImperativeAPI } from "@excalidraw/excalidraw/types"
import { Bot, Undo2 } from "lucide-react"
import {
  type Ref,
  useCallback,
  useEffect,
  useImperativeHandle,
  useRef,
  useState,
} from "react"
import { m } from "@/paraglide/messages"
import {
  type ActiveCursor,
  type Badge,
  motionAt,
  placeBadge,
  showActivity,
} from "./agent-motion"
import type { AgentActivity } from "./protocol"

const action = {
  read: () => m.agent_cursor_read(),
  add: () => m.agent_cursor_add(),
  edit: () => m.agent_cursor_edit(),
  remove: () => m.agent_cursor_remove(),
  rollback: () => m.agent_cursor_rollback(),
}

type Canvas = Pick<ExcalidrawImperativeAPI, "getAppState">
export type AgentCursorHandle = { show: (activity: AgentActivity) => void }

/** Lives above the member canvas and below its menus. Never a participant,
 * selection or scene element. Nothing to export, sync, undo or hit-test. */
export function AgentCursors({
  api,
  ref,
}: {
  api: Canvas
  ref: Ref<AgentCursorHandle>
}) {
  const [active, setActive] = useState<ActiveCursor[]>([])
  const sequence = useRef(0)
  const occupied = useRef(new Map<number, Badge>())
  useEffect(() => {
    const hide = () => {
      if (document.hidden) setActive([])
    }
    document.addEventListener("visibilitychange", hide)
    return () => document.removeEventListener("visibilitychange", hide)
  }, [])
  useImperativeHandle(
    ref,
    () => ({
      show(activity) {
        const next = ++sequence.current
        setActive((previous) => showActivity(previous, activity, next))
      },
    }),
    [],
  )
  const finish = useCallback(
    (id: number) =>
      setActive((previous) => previous.filter((c) => c.sequence !== id)),
    [],
  )
  if (!active.length) return null
  return (
    <div
      aria-hidden="true"
      className="pointer-events-none absolute inset-0 z-[3] select-none overflow-hidden"
    >
      {active.map((cursor) => (
        <AgentCursor
          key={cursor.sequence}
          cursor={cursor}
          occupied={occupied.current}
          api={api}
          finish={finish}
        />
      ))}
    </div>
  )
}

function AgentCursor({
  api,
  cursor,
  occupied,
  finish,
}: {
  api: Canvas
  cursor: ActiveCursor
  occupied: Map<number, Badge>
  finish: (id: number) => void
}) {
  const root = useRef<HTMLDivElement>(null)
  const label = useRef<HTMLDivElement>(null)
  const arrow = useRef<SVGSVGElement>(null)
  const ripple = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const node = root.current,
      tag = label.current,
      tip = arrow.current,
      ring = ripple.current
    if (!node || !tag || !tip || !ring) return
    const width = tag.offsetWidth
    const quiet = window.matchMedia("(prefers-reduced-motion: reduce)")
    const start = performance.now()
    let frame = 0
    const draw = (now: number) => {
      const view = api.getAppState()
      const state = motionAt(cursor.points, view, now - start, quiet.matches)
      if (!state || document.hidden) {
        finish(cursor.sequence)
        return
      }
      const { opacity, ring: progress, angle } = state
      const x = Math.round(state.x)
      const y = Math.round(state.y)
      node.style.opacity = String(
        x < 0 || x > view.width || y < 0 || y > view.height ? 0 : opacity,
      )
      node.style.transform = `translate3d(${x}px,${y}px,0)`
      tip.style.transform = `rotate(${angle}deg)`
      const badge = placeBadge(x, y, width, view, occupied, cursor.sequence)
      if (x >= 0 && y >= 0 && x <= view.width && y <= view.height)
        occupied.set(cursor.sequence, badge)
      else occupied.delete(cursor.sequence)
      tag.style.transform = `translate(${badge.left - x}px,${badge.top - y}px)`
      ring.style.opacity = String(progress > 0 ? (1 - progress) ** 2 : 0)
      ring.style.transform = `scale(${0.25 + progress})`
      frame = requestAnimationFrame(draw)
    }
    frame = requestAnimationFrame(draw)
    return () => {
      cancelAnimationFrame(frame)
      occupied.delete(cursor.sequence)
    }
  }, [api, cursor, finish, occupied])
  const Icon = cursor.kind === "rollback" ? Undo2 : Bot
  return (
    <div
      ref={root}
      data-agent-cursor={cursor.kind}
      className="absolute top-0 left-0 opacity-0 will-change-transform"
      style={{ color: cursor.color }}
    >
      <div
        ref={ripple}
        className="absolute -left-4 -top-4 size-8 rounded-full border border-current bg-current/10 opacity-0"
      />
      <svg
        ref={arrow}
        viewBox="0 0 18 18"
        width="18"
        height="18"
        aria-hidden="true"
        className="absolute -left-0.5 -top-0.5 origin-top-left drop-shadow-[0_1px_1px_#241f181c]"
      >
        <path
          d="M1.4 1.9Q1.15 1.1 2 1.4L16.2 6.3Q17 6.6 16.1 7L10.1 9.5Q9.7 9.6 9.5 10.1L7.1 16Q6.7 16.9 6.4 16.1Z"
          fill="#211e19"
          stroke="white"
          strokeWidth="1.3"
          strokeLinejoin="round"
        />
      </svg>
      <div
        ref={label}
        className="absolute flex h-[26px] w-max max-w-[15rem] items-center gap-1 rounded-full border-[1.25px] border-[#24211d] bg-white pr-2.5 pl-[5px] text-[14px] leading-none font-medium whitespace-nowrap motion-safe:transition-transform motion-safe:duration-150 shadow-[0_1px_2px_#1d29451a]"
      >
        <Icon className="size-[17px] shrink-0" strokeWidth={2.1} />
        <bdi className="truncate text-[#221f19]">{action[cursor.kind]()}</bdi>
      </div>
    </div>
  )
}
