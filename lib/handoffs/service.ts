import { and, eq, gt } from "drizzle-orm";

import type { Database } from "@/lib/db";
import { handoffs } from "@/lib/db/schema";
import { isUuid } from "@/lib/orgs/access";

import type { Handoff, HandoffRequest } from "./types";

/** Long enough to come back to after a meeting, short enough that a forgotten "Delete" button goes away. */
const LIVES_MS = 24 * 60 * 60_000;

/**
 * What agents asked people to do themselves. Each is for one person, in one
 * workspace, and ends once. This only keeps them: doing what one asks goes
 * through the same capabilities as everything else, checked again then.
 */
export function createHandoffService({ db }: { db: Database }) {
  const open = (userId: string, id: string) =>
    and(eq(handoffs.id, id), eq(handoffs.userId, userId), eq(handoffs.status, "waiting"), gt(handoffs.expiresAt, new Date()));

  const service = {
    async create(userId: string, orgId: string, request: HandoffRequest): Promise<Handoff> {
      const [row] = await db
        .insert(handoffs)
        .values({ userId, orgId, request, expiresAt: new Date(Date.now() + LIVES_MS) })
        .returning();
      return asHandoff(row);
    },

    /** One of the caller's own. */
    async get(userId: string, id: string): Promise<Handoff | null> {
      if (!isUuid(id)) return null;
      const [row] = await db.select().from(handoffs).where(and(eq(handoffs.id, id), eq(handoffs.userId, userId))).limit(1);
      return row ? asHandoff(row) : null;
    },

    /** Ends one that's waiting. False if it already ended, expired or isn't theirs: of two clicks, one wins. */
    async end(userId: string, id: string, status: "done" | "cancelled", result: Record<string, unknown> | null = null): Promise<boolean> {
      if (!isUuid(id)) return false;
      const ended = await db.update(handoffs).set({ status, result, finishedAt: new Date() }).where(open(userId, id)).returning({ id: handoffs.id });
      return ended.length > 0;
    },

    /** Puts one back after what it confirmed failed, so the person can try again. */
    async reopen(userId: string, id: string): Promise<void> {
      await db.update(handoffs).set({ status: "waiting", result: null, finishedAt: null }).where(and(eq(handoffs.id, id), eq(handoffs.userId, userId)));
    },
  };
  return service;
}

function asHandoff(row: typeof handoffs.$inferSelect): Handoff {
  const expired = row.status === "waiting" && row.expiresAt.getTime() <= Date.now();
  return {
    id: row.id,
    orgId: row.orgId,
    request: row.request as HandoffRequest,
    status: expired ? "expired" : row.status,
    result: row.result as Record<string, unknown> | null,
    expiresAt: row.expiresAt,
  };
}
