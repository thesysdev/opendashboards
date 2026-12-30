import "server-only";

import { and, desc, eq, isNull, lt, or } from "drizzle-orm";

import type { Database } from "@/lib/db";
import { agentAuthOauthAccessToken, agentAuthOauthConsent, agentAuthOauthRefreshToken, agentConnections, users } from "@/lib/db/schema";
import type { Level } from "@/lib/tools/define";

/** An agent someone let in, and what it may do as them. */
export type AgentConnection = { clientId: string; clientName: string; level: Level; orgId: string | null; createdAt: Date; lastUsedAt: Date | null };

/** How stale "last used" may get before a call writes it again. */
const LAST_USED_MS = 5 * 60 * 1000;

export function createAgentConnections({ db }: { db: Database }) {
  const theirs = (userId: string, clientId: string) => and(eq(agentConnections.userId, userId), eq(agentConnections.clientId, clientId));
  return {
    async list(userId: string): Promise<AgentConnection[]> {
      return db.select().from(agentConnections).where(eq(agentConnections.userId, userId)).orderBy(desc(agentConnections.createdAt));
    },

    async find(userId: string, clientId: string): Promise<AgentConnection | null> {
      const [found] = await db.select().from(agentConnections).where(theirs(userId, clientId));
      return found ?? null;
    },

    /** Lets an agent in, or changes what one may do. */
    async allow(userId: string, agent: { clientId: string; clientName: string; level: Level; orgId: string | null }): Promise<void> {
      const { clientName, level, orgId } = agent;
      await db
        .insert(agentConnections)
        .values({ userId, ...agent })
        .onConflictDoUpdate({ target: [agentConnections.userId, agentConnections.clientId], set: { clientName, level, orgId } });
    },

    /** Ends an agent's access: its next call is refused, and it can't renew its sign-in. */
    async disconnect(userId: string, clientId: string): Promise<boolean> {
      return db.transaction(async (tx) => {
        const gone = await tx.delete(agentConnections).where(theirs(userId, clientId)).returning({ clientId: agentConnections.clientId });
        for (const table of [agentAuthOauthAccessToken, agentAuthOauthRefreshToken, agentAuthOauthConsent]) {
          await tx.delete(table).where(and(eq(table.userId, userId), eq(table.clientId, clientId)));
        }
        return gone.length > 0;
      });
    },

    /**
     * Who a verified token is for and what it may do now. Null once
     * disconnected, and for a token from before the agent was let in again.
     */
    async authorize({ userId, clientId, issuedAt }: { userId: string; clientId: string; issuedAt: number }): Promise<{ email: string; level: Level; orgId: string | null } | null> {
      const [found] = await db
        .select({ email: users.email, level: agentConnections.level, orgId: agentConnections.orgId, createdAt: agentConnections.createdAt })
        .from(agentConnections)
        .innerJoin(users, eq(users.id, agentConnections.userId))
        .where(theirs(userId, clientId));
      if (!found || issuedAt < Math.floor(found.createdAt.getTime() / 1000)) return null;
      await db
        .update(agentConnections)
        .set({ lastUsedAt: new Date() })
        .where(and(theirs(userId, clientId), or(isNull(agentConnections.lastUsedAt), lt(agentConnections.lastUsedAt, new Date(Date.now() - LAST_USED_MS)))));
      return { email: found.email, level: found.level, orgId: found.orgId };
    },
  };
}
