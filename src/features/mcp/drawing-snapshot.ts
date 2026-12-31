import { and, eq } from "drizzle-orm"
import type { SelectedFields } from "drizzle-orm/pg-core"
import type { Db } from "@/db"
import { drawings } from "@/db/schema"
import { rooms } from "@/features/collab/room-registry"
import { roomElements } from "@/features/collab/room-session"
import { visibleLiveTo } from "@/features/spaces/access"
import type { Client } from "./automation/receipts"

export const visibleDrawing = (client: Client, id: string) =>
  and(eq(drawings.id, id), visibleLiveTo(drawings, client))

/** Wait only for a visible drawing. A temporary Room can commit and disappear
 * during the wait, so fetch the stored fallback afterwards. Pin that read and
 * any file lookup to the original Space even when both Spaces are visible. */
export async function drawingSnapshot<T extends SelectedFields>(
  db: Db,
  client: Client,
  id: string,
  fields: T,
) {
  const visible = visibleDrawing(client, id)
  const [before] = await db
    .select({ space: drawings.space })
    .from(drawings)
    .where(visible)
  if (!before) return { status: "missing" } as const

  const live = await roomElements(rooms, id)
  const inSpace = and(visible, eq(drawings.space, before.space))
  const [drawing] = await db.select(fields).from(drawings).where(inSpace)
  if (!drawing) return { status: "unavailable" } as const

  return { status: "ok", drawing, live, space: before.space, inSpace } as const
}
