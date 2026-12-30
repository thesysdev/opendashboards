import type { Metadata } from "next";
import { Suspense } from "react";

import { ApproveAgent } from "@/components/agents/approve-agent";
import { Brand } from "@/components/shell/brand";
import { getAgentAuth } from "@/lib/agent-auth";
import { readApproval } from "@/lib/agent-auth/approve";
import { createAgentConnections } from "@/lib/agent-auth/connections";
import { getDb } from "@/lib/db";
import { getOrgService, requireKnownUser } from "@/lib/orgs";

export const metadata: Metadata = { title: "Connect an agent" };

type Search = Promise<Record<string, string | string[] | undefined>>;

/** Where someone lets an agent work in OpenDashboards as them, or doesn't. */
export default function ApprovePage({ searchParams }: { searchParams: Search }) {
  return (
    <main className="flex min-h-dvh flex-col items-center justify-center bg-neutral-50 px-6 py-10">
      <div className="w-full max-w-md rounded-xl border bg-background p-8">
        <div className="mb-6 flex justify-center">
          <Brand />
        </div>
        <Suspense fallback={<p className="text-center text-sm text-muted-foreground">Loading…</p>}>
          <Approval searchParams={searchParams} />
        </Suspense>
      </div>
    </main>
  );
}

/** Reads the user and the request in the address, so it streams in behind the boundary. */
async function Approval({ searchParams }: { searchParams: Search }) {
  const user = await requireKnownUser();
  const search = new URLSearchParams(Object.entries(await searchParams).flatMap(([key, value]) => [value ?? []].flat().map((each) => [key, each]))).toString();
  const auth = getAgentAuth();
  const approval = auth && (await readApproval(auth, getDb(), search));
  if (!approval) {
    return (
      <div className="text-center">
        <h1 className="text-xl font-bold tracking-tight">This request can&apos;t be used</h1>
        <p className="mt-2 text-sm text-muted-foreground">It may be too old, or something in it isn&apos;t right. Go back to your agent and connect again.</p>
      </div>
    );
  }
  const [workspaces, before] = await Promise.all([
    getOrgService().list(user.id),
    createAgentConnections({ db: getDb() }).find(user.id, approval.request.clientId),
  ]);
  return (
    <ApproveAgent
      request={approval.request}
      query={approval.query}
      email={user.email}
      workspaces={workspaces.map(({ id, name }) => ({ id, name }))}
      before={before && { level: before.level, orgId: before.orgId }}
    />
  );
}
