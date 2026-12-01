import { redirect } from "next/navigation";
import { Suspense } from "react";

import { isPickKey } from "@/components/onboarding/picks";
import { workspacePath } from "@/lib/apps/paths";
import { lastMember, NO_WORKSPACE_PATH } from "@/lib/orgs";

type SearchParams = Promise<{ [key: string]: string | string[] | undefined }>;

/**
 * The way in, from the landing page and after signing in: the workspace the
 * user was last in, or the one they've been in longest. A landing page's
 * `?use=seo` comes along, for onboarding to start from that pick.
 */
export default function OpenWorkspacePage({ searchParams }: { searchParams: SearchParams }) {
  return (
    <Suspense fallback={null}>
      <OpenWorkspace searchParams={searchParams} />
    </Suspense>
  );
}

async function OpenWorkspace({ searchParams }: { searchParams: SearchParams }): Promise<never> {
  const member = await lastMember();
  if (!member) redirect(NO_WORKSPACE_PATH);
  const { use } = await searchParams;
  // Only a pick onboarding knows: nothing else from the URL is passed on.
  const pick = typeof use === "string" && isPickKey(use) ? use : null;
  redirect(pick ? `${workspacePath(member.orgId)}?use=${pick}` : workspacePath(member.orgId));
}
