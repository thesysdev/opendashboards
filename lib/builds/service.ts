import { eq } from "drizzle-orm";

import type { Database } from "@/lib/db";
import { builds } from "@/lib/db/schema";
import { isUuid } from "@/lib/orgs/access";

/** A dashboard being built, or how that ended. */
export type BuildState = {
  id: string;
  userId: string;
  appId: string;
  kind: "create" | "edit";
  artifactId: string | null;
  status: "building" | "ready" | "failed";
  error: string | null;
};

/** Longer than a build can run: one still "building" then lost the server it ran on. */
const LOST_AFTER_MS = 6 * 60_000;

/** OpenDashboards' record of builds, so whoever started one can ask how it went from another request. */
export function createBuildService({ db }: { db: Database }) {
  const service = {
    async start(build: Pick<BuildState, "userId" | "appId" | "kind" | "artifactId">): Promise<string> {
      const [{ id }] = await db.insert(builds).values(build).returning({ id: builds.id });
      return id;
    },

    async started(id: string, artifactId: string): Promise<void> {
      await db.update(builds).set({ artifactId }).where(eq(builds.id, id));
    },

    async finish(id: string, outcome: { status: "ready" } | { status: "failed"; error: string }): Promise<BuildState> {
      await db
        .update(builds)
        .set({ error: null, ...outcome, finishedAt: new Date() })
        .where(eq(builds.id, id));
      return (await service.get(id)) ?? { id, userId: "", appId: "", kind: "create", artifactId: null, status: "failed", error: "This app no longer exists." };
    },

    async get(id: string): Promise<BuildState | null> {
      if (!isUuid(id)) return null;
      const [row] = await db.select().from(builds).where(eq(builds.id, id)).limit(1);
      if (!row) return null;
      const { userId, appId, kind, artifactId, status, error } = row;
      if (status === "building" && Date.now() - row.createdAt.getTime() > LOST_AFTER_MS) {
        return { id, userId, appId, kind, artifactId, status: "failed", error: "The build was interrupted. Start it again." };
      }
      return { id, userId, appId, kind, artifactId, status, error };
    },
  };
  return service;
}
