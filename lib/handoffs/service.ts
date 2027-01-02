import { and, eq } from "drizzle-orm";

import type { Database } from "@/lib/db";
import { handoffs } from "@/lib/db/schema";
import { isUuid } from "@/lib/orgs/access";

import type { Handoff, HandoffRequest } from "./types";

/** How long its link can be opened for. */
const LIVES_MS = 5 * 60_000;

/**
 * What agents asked people to do themselves. Each is for one person, in one
 * workspace, and ends once. This only keeps them: doing what one asks goes
 * through the same capabilities as everything else, checked again then.
 */
export function createHandoffService({ db }: { db: Database }) {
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

    /**
     * Ends one that's waiting. False if it already ended or isn't theirs. One
     * opened in time still counts when it's finished late: entering a
     * connection's details can take longer than its link lasts.
     */
    async end(userId: string, id: string, status: "done" | "cancelled", result: Record<string, unknown> | null = null): Promise<boolean> {
      if (!isUuid(id)) return false;
      const ended = await db.update(handoffs).set({ status, result, finishedAt: new Date() }).where(and(eq(handoffs.id, id), eq(handoffs.userId, userId), eq(handoffs.status, "waiting"))).returning({ id: handoffs.id });
      return ended.length > 0;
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
