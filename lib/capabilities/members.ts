import "server-only";

import { track } from "@/lib/analytics";
import type { OrgRole } from "@/lib/db/schema";
import { getOrgService } from "@/lib/orgs";
import { notFound, type OrgResult } from "@/lib/orgs/errors";

import { type Actor, reachesWorkspace } from "./actor";
import { departWithCloud } from "./workspaces";

/** Adds someone by email: at once if they have an account, otherwise when they first sign in. */
export async function inviteMember(actor: Actor, input: { orgId: string; email: string; role: OrgRole }): Promise<OrgResult<{ status: "added" | "invited" }>> {
  if (!reachesWorkspace(actor, input.orgId)) return notFound();
  const result = await getOrgService().invite(actor.userId, input);
  // The role and whether they already had an account: never the email.
  if (result.ok) track(actor.userId, "workspace_member_invited", { status: result.data.status, role: input.role }, input.orgId);
  return result;
}

export async function revokeInvite(actor: Actor, input: { orgId: string; email: string }): Promise<OrgResult> {
  return reachesWorkspace(actor, input.orgId) ? getOrgService().revokeInvite(actor.userId, input) : notFound();
}

export async function changeMemberRole(actor: Actor, input: { orgId: string; userId: string; role: OrgRole }): Promise<OrgResult> {
  return reachesWorkspace(actor, input.orgId) ? getOrgService().changeRole(actor.userId, input) : notFound();
}

/** Removes someone from a workspace, with every app they own in it. */
export async function removeMember(actor: Actor, input: { orgId: string; userId: string }): Promise<OrgResult> {
  const result = await departWithCloud(actor, input, () => getOrgService().removeMember(actor.userId, input));
  if (!result.ok) return result;
  track(actor.userId, "workspace_member_removed", { dashboards_deleted: result.data.dashboards }, input.orgId);
  return { ok: true, data: undefined };
}
