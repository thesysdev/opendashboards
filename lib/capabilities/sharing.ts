import "server-only";

import { track } from "@/lib/analytics";
import { type AppDetail, type AppGuest, type AppTeammate, getAppService } from "@/lib/apps";
import { type AppResult, fail, notFound } from "@/lib/apps/errors";
import { shareDashboardsWithApp } from "@/lib/dashboards";
import type { AppMemberAccess, AppTeamAccess } from "@/lib/db/schema";
import { type Decision, decide, refusal } from "@/lib/orgs/policy";

import { type Actor, reachesApp } from "./actor";
import { getApp } from "./apps";

/** Who can open an app: the whole workspace, teammates by name, and guests by email. For whoever can change it. */
export async function getSharing(
  actor: Actor,
  appId: string,
): Promise<AppResult<{ teamAccess: AppTeamAccess; teammates: AppTeammate[]; guests: AppGuest[] }>> {
  const app = await getApp(actor, appId);
  if (!app) return notFound();
  const viewing = decide("appSharing", "view", app.facts);
  if (!viewing.allowed) return refusal(viewing);
  const [teammates, guests] = await Promise.all([getAppService().teammates(actor.userId, appId), getAppService().guests(actor.userId, appId)]);
  return { ok: true, data: { teamAccess: app.teamAccess, teammates, guests } };
}

/**
 * Before an app opens to anyone new, its dashboards are shared with the app's
 * groups in OpenUI Cloud (again if they already were, which changes nothing),
 * so everyone let in can load them. If Cloud can't, nothing changes.
 */
async function open(actor: Actor, appId: string, ask: (app: AppDetail) => Decision, change: () => Promise<AppResult>): Promise<AppResult & { app?: AppDetail }> {
  const app = await getApp(actor, appId);
  if (!app) return notFound();
  const decision = ask(app);
  if (!decision.allowed) return refusal(decision);
  if (!(await shareDashboardsWithApp(appId, app.dashboards.map((dashboard) => dashboard.artifactId)))) {
    return fail({ code: "internal", message: "OpenUI Cloud couldn't share the app's dashboards. Nothing changed. Try again." });
  }
  const result = await change();
  return result.ok ? { ...result, app } : result;
}

/** Sets who else in the workspace can open an app: nobody, everyone to view, or everyone to edit. */
export async function setAppAccess(actor: Actor, input: { id: string; teamAccess: AppTeamAccess }): Promise<AppResult> {
  const { id, teamAccess } = input;
  const app = await getApp(actor, id);
  if (!app) return notFound();
  const change = () => getAppService().setTeamAccess(actor.userId, input);
  const result = teamAccess === "private" ? await change() : await open(actor, id, (found) => decide("appSharing", "update", found.facts), change);
  if (result.ok) track(actor.userId, "app_sharing_changed", { app_id: id, team_access: teamAccess }, app.orgId);
  return result.ok ? { ok: true, data: undefined } : result;
}

/** Shares an app with one teammate by name, to view or to edit, or changes what they have. */
export async function shareAppWithMember(actor: Actor, input: { id: string; memberId: string; access: AppMemberAccess }): Promise<AppResult> {
  const result = await open(actor, input.id, (app) => decide("appSharing", "create", app.facts), () => getAppService().shareWithMember(actor.userId, input));
  if (!result.ok) return result;
  // That it was shared with a teammate, never with whom.
  track(actor.userId, "app_shared_with_member", { app_id: input.id, access: input.access }, result.app?.orgId);
  return { ok: true, data: undefined };
}

/** Takes back what an app gave one teammate by name. */
export async function unshareAppWithMember(actor: Actor, input: { id: string; memberId: string }): Promise<AppResult> {
  return (await reachesApp(actor, input.id)) ? getAppService().unshareWithMember(actor.userId, input) : notFound();
}

/** Lets someone outside the workspace view an app, by email. */
export async function addAppGuest(actor: Actor, input: { id: string; email: string }): Promise<AppResult> {
  const result = await open(actor, input.id, (app) => decide("guest", "create", app.facts), () => getAppService().addGuest(actor.userId, input));
  if (!result.ok) return result;
  // That a guest was added, never who.
  track(actor.userId, "app_guest_added", { app_id: input.id }, result.app?.orgId);
  return { ok: true, data: undefined };
}

/** Takes a guest's access to an app away. For whoever can change the app, and the workspace's admins. */
export async function removeAppGuest(actor: Actor, input: { id: string; email: string }): Promise<AppResult> {
  return (await reachesApp(actor, input.id)) ? getAppService().removeGuest(actor.userId, input) : notFound();
}
