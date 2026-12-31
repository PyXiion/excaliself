import type { AgentActivity } from "@/features/collab/agent-activity"
import { rooms } from "@/features/collab/room-registry"
import {
  publishAgentActivity,
  type RoomActivity,
} from "@/features/collab/room-session"
import { activityFor } from "./activity"
import type { Client } from "./receipts"

/** Called only after the ordinary read/preview access check. Writes stay
 * on the Room's durable commit path. Never open a Room for a cursor. */
export function showAgent(
  client: Client,
  id: string,
  space: string,
  kind: Extract<
    AgentActivity["kind"],
    "read" | "focus" | "check" | "preview" | "export"
  >,
  targets: Record<string, unknown>[],
  cursorId?: string,
) {
  if (!rooms.rooms.has(id)) return
  const activity = activityFor(client, id, space, kind, targets, cursorId)
  publishAgentActivity(rooms, id, activity)
  return activity
}

/** Keep the current work visible during a slow render. Stop on success,
 * error, or Room replacement. No simulated activity between MCP calls. */
export async function whileRendering<T>(
  id: string,
  activity: RoomActivity | undefined,
  run: () => Promise<T>,
) {
  const room = rooms.rooms.get(id)
  if (!activity || !room) return run()
  const timer = setInterval(() => {
    if (rooms.rooms.get(id) !== room) clearInterval(timer)
    else publishAgentActivity(rooms, id, activity)
  }, 2500)
  timer.unref()
  try {
    return await run()
  } finally {
    clearInterval(timer)
  }
}
