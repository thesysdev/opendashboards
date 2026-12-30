import "server-only";

import { getDb } from "@/lib/db";
import { appFacts, isUuid, workspaceFacts } from "@/lib/orgs/access";
import { decide, refusal } from "@/lib/orgs/policy";
import { getGate } from "@/lib/plans";

/*
 * Capabilities: everything a person can do in OpenDashboards, once each.
 *
 * The pages' Server Actions, the Build chat and agents connected over MCP all
 * call these, so a rule holds however something is done. Each checks what the
 * actor may do (lib/orgs/policy, on facts from our database), keeps OpenUI
 * Cloud and our records in step, and records the product event. None of them
 * knows who's calling: no cookies, redirects, page refreshes or tool shapes.
 * Billing isn't one: only a person changes a plan, on its own page.
 */

/** Who something is done for. From the session or the agent's sign-in, never from arguments. */
export type Actor = {
  userId: string;
  email: string;
  /** Only this workspace, for an agent that was let into just one. Unset: every workspace they're in. */
  within?: string | null;
};

/** What a capability gives back. The services' own results all fit it. */
export type Failure = {
  code: string;
  /** Written for the person, or for the agent to pass on. */
  message: string;
  field?: string;
  /** For a connection in use: the apps using it. */
  apps?: { id: string; name: string }[];
};
export type Outcome<T = undefined> = { ok: true; data: T } | { ok: false; error: Failure };

export const done = <T>(data: T): { ok: true; data: T } => ({ ok: true, data });
export const refuse = <C extends string>(code: C, message: string) => ({ ok: false as const, error: { code, message } });

export const NO_APP = "This app doesn't exist or was deleted.";
export const NO_WORKSPACE = "This workspace doesn't exist, or you aren't a member.";
export const NO_CONNECTION = "This connection doesn't exist or was deleted.";
export const NO_DASHBOARD = "This dashboard doesn't exist or was deleted.";

/** Whether the actor may reach into a workspace at all. Membership is each service's own check. */
export const reachesWorkspace = (actor: Actor, orgId: unknown): orgId is string => isUuid(orgId) && (!actor.within || actor.within === orgId);

/** Whether the actor may reach an app: any the person can open, or only those in the one workspace the agent was let into. */
export async function reachesApp(actor: Actor, appId: unknown): Promise<boolean> {
  if (!isUuid(appId)) return false;
  if (!actor.within) return true;
  return (await appFacts(getDb(), actor.userId, appId))?.orgId === actor.within;
}

/** The actor in a workspace, as the policy's facts, or a refusal when they can't see it. */
export async function workspaceOf(actor: Actor, orgId: string) {
  if (!reachesWorkspace(actor, orgId)) return refuse("not_found", NO_WORKSPACE);
  const facts = await workspaceFacts(getDb(), actor.userId, orgId);
  const viewing = decide("workspace", "view", facts);
  return viewing.allowed ? done({ orgId, facts }) : refusal(viewing);
}

/** Refused while the workspace is over its plan's limits: building and exploring are paused until it fits again. */
export async function buildingPaused(actor: Actor, orgId: string): Promise<ReturnType<typeof refuse<"plan_limit">> | null> {
  const refused = await getGate()(getDb(), orgId, "chat", actor.userId);
  return refused ? refuse("plan_limit", refused.message) : null;
}
