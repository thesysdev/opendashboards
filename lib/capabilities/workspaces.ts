import "server-only";

import { config } from "@/config";
import { identifyWorkspace, track } from "@/lib/analytics";
import { deleteDashboardsInCloud } from "@/lib/dashboards";
import { logError } from "@/lib/log";
import { getOrgService, type OrgDetail, type OrgSummary } from "@/lib/orgs";
import { fail, notFound, type OrgResult } from "@/lib/orgs/errors";
import { getPlans } from "@/lib/plans";

import { type Actor, reachesWorkspace } from "./actor";

export async function listWorkspaces(actor: Actor): Promise<OrgSummary[]> {
  return (await getOrgService().list(actor.userId)).filter((org) => reachesWorkspace(actor, org.id));
}

/** A workspace with its members and pending invites, for any of its members. */
export async function getWorkspace(actor: Actor, orgId: string): Promise<OrgDetail | null> {
  return reachesWorkspace(actor, orgId) ? getOrgService().get(actor.userId, orgId) : null;
}

/**
 * Creates a workspace. Each person gets one Free workspace: someone who
 * already created one is told a new one starts on a paid plan (`plan_limit`),
 * which they buy on its own page. Without `input` it's named after them.
 */
export async function createWorkspace(actor: Actor, input?: unknown, { first = false }: { first?: boolean } = {}): Promise<OrgResult<{ id: string }>> {
  if (actor.within) return fail({ code: "forbidden", message: "This agent was let into one workspace only, so it can't create another." });
  const plans = first ? null : getPlans();
  if (plans && !(await plans.mayCreateFree(actor.userId))) {
    // No workspace yet, so no group: the person's own event.
    track(actor.userId, "plan_limit_hit", { plan_id: config().plans?.free ?? null, limit: "new_workspace", operation: "createWorkspace", surface: "settings" }, null);
    return fail({ code: "plan_limit", message: "You already have a Free workspace, so a new one starts on a paid plan." });
  }
  const user = { id: actor.userId, email: actor.email };
  const result = await (first ? getOrgService().create(user) : getOrgService().create(user, input));
  if (!result.ok) return result;
  identifyWorkspace(result.data.id);
  track(actor.userId, "workspace_created", { org_id: result.data.id, first }, result.data.id);
  return result;
}

export async function renameWorkspace(actor: Actor, input: { orgId: string; name: string }): Promise<OrgResult> {
  return reachesWorkspace(actor, input.orgId) ? getOrgService().rename(actor.userId, input) : notFound();
}

/**
 * Ends someone's membership, removed by an admin or leaving on their own, the
 * same way: their dashboards are deleted in OpenUI Cloud first, so none are
 * left behind, then their apps, sign-ins and the rest (OrgService `depart`).
 * If Cloud can't delete them, nothing changes.
 */
export async function departWithCloud(
  actor: Actor,
  departure: { orgId: string; userId: string },
  end: () => Promise<OrgResult>,
): Promise<OrgResult<{ dashboards: number }>> {
  if (!reachesWorkspace(actor, departure.orgId)) return notFound();
  const plan = await getOrgService().dashboardsToDeleteOnDeparture(actor.userId, departure);
  if (!plan.ok) return plan;
  if (!(await deleteDashboardsInCloud(plan.data.artifactIds))) {
    return fail({ code: "internal", message: "OpenUI Cloud couldn't delete some of the dashboards. Nothing changed. Try again." });
  }
  const result = await end();
  return result.ok ? { ok: true, data: { dashboards: plan.data.artifactIds.length } } : result;
}

/** Leaves a workspace, with every app they own in it. */
export async function leaveWorkspace(actor: Actor, { orgId }: { orgId: string }): Promise<OrgResult> {
  const result = await departWithCloud(actor, { orgId, userId: actor.userId }, () => getOrgService().leave(actor.userId, { orgId }));
  if (!result.ok) return result;
  track(actor.userId, "workspace_left", { dashboards_deleted: result.data.dashboards }, orgId);
  return { ok: true, data: undefined };
}

/**
 * Deletes a workspace and everything in it, for every member. Admins only,
 * with its name retyped. Its plan is cancelled and its dashboards deleted in
 * OpenUI Cloud first, so nothing is left billing or behind; then the rest.
 */
export async function deleteWorkspace(actor: Actor, input: { orgId: string; name: string }): Promise<OrgResult> {
  const { orgId } = input;
  if (!reachesWorkspace(actor, orgId)) return notFound();
  const orgs = getOrgService();
  const plan = await orgs.dashboardsToDelete(actor.userId, input);
  if (!plan.ok) return plan;
  // A paid plan ends now: there'll be nothing left to bill.
  const billing = getPlans()?.billing;
  if (billing) {
    try {
      await billing.cancelNow(orgId);
    } catch (error) {
      logError("billing.cancelOnDelete", error);
      return fail({ code: "internal", message: "Stripe couldn't cancel the workspace's plan. Nothing was deleted. Try again." });
    }
  }
  if (!(await deleteDashboardsInCloud(plan.data.artifactIds))) {
    return fail({ code: "internal", message: "OpenUI Cloud couldn't delete some of the workspace's dashboards. Nothing else was deleted. Try again." });
  }
  const result = await orgs.remove(actor.userId, input);
  if (result.ok) track(actor.userId, "workspace_deleted", { dashboards: plan.data.artifactIds.length }, orgId);
  return result;
}
