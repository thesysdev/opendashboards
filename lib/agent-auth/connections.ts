import "server-only";

import { and, desc, eq } from "drizzle-orm";

import type { Database } from "@/lib/db";
import { agentAuthOauthAccessToken, agentAuthOauthClient, agentAuthOauthConsent, agentAuthOauthRefreshToken, users } from "@/lib/db/schema";

/** An agent someone let in, to work as them: Better Auth's record of their approval. */
export type AgentConnection = { clientId: string; clientName: string };

/** A client's name as one short line: no control or direction-changing characters that could rewrite the page around it. */
export const nameOf = (name: string | null) => name?.replace(/[\p{C}\s]+/gu, " ").trim().slice(0, 60) || "An unnamed agent";

export function createAgentConnections({ db }: { db: Database }) {
  return {
    async list(userId: string): Promise<AgentConnection[]> {
      const rows = await db
        .select({ clientId: agentAuthOauthClient.clientId, name: agentAuthOauthClient.name })
        .from(agentAuthOauthConsent)
        .innerJoin(agentAuthOauthClient, eq(agentAuthOauthClient.clientId, agentAuthOauthConsent.clientId))
        .where(eq(agentAuthOauthConsent.userId, userId))
        .orderBy(desc(agentAuthOauthConsent.createdAt));
      return rows.map(({ clientId, name }) => ({ clientId, clientName: nameOf(name) }));
    },

    /** Ends an agent's access: its next call is refused, and it can't renew its sign-in. */
    async disconnect(userId: string, clientId: string): Promise<void> {
      await db.transaction(async (tx) => {
        for (const table of [agentAuthOauthAccessToken, agentAuthOauthRefreshToken, agentAuthOauthConsent]) {
          await tx.delete(table).where(and(eq(table.userId, userId), eq(table.clientId, clientId)));
        }
      });
    },

    /**
     * Who a verified token is for. Null once disconnected, and for a token
     * from before the agent was let in again.
     */
    async authorize({ userId, clientId, issuedAt }: { userId: string; clientId: string; issuedAt: number }): Promise<{ email: string } | null> {
      const [found] = await db
        .select({ email: users.email, since: agentAuthOauthConsent.createdAt })
        .from(agentAuthOauthConsent)
        .innerJoin(users, eq(users.id, agentAuthOauthConsent.userId))
        .where(and(eq(agentAuthOauthConsent.userId, userId), eq(agentAuthOauthConsent.clientId, clientId)));
      return found && issuedAt >= Math.floor(found.since.getTime() / 1000) ? { email: found.email } : null;
    },
  };
}
