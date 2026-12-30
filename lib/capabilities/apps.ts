import "server-only";

import { DISCOVERY_PROMPT } from "@/components/onboarding/discovery-prompt";
import { config } from "@/config";
import { track } from "@/lib/analytics";
import { type AppDetail, type AppSummary, getAppService } from "@/lib/apps";
import { type AppResult, fail, notFound } from "@/lib/apps/errors";
import { getConnectionService } from "@/lib/connections";
import { deleteAppDashboardsInCloud } from "@/lib/dashboards";

import { type Actor, NO_WORKSPACE, reachesApp, reachesWorkspace } from "./actor";

/** The apps in a workspace the actor can open, most recently updated first. */
export async function listApps(actor: Actor, orgId: string): Promise<AppSummary[]> {
  return reachesWorkspace(actor, orgId) ? getAppService().list({ userId: actor.userId, orgId }) : [];
}

/** An app with its dashboards and connections, or null when nothing lets the actor in. */
export async function getApp(actor: Actor, appId: string): Promise<AppDetail | null> {
  return (await reachesApp(actor, appId)) ? getAppService().get(actor.userId, appId) : null;
}

/**
 * Creates an app. With a `prompt` (the home page), its Build chat sends that
 * first; without one (an agent, which builds in it itself), it starts empty.
 */
export async function createApp(actor: Actor, orgId: string, fields: unknown): Promise<AppResult<{ id: string }>> {
  if (!reachesWorkspace(actor, orgId)) return fail({ code: "not_found", message: NO_WORKSPACE });
  const scope = { userId: actor.userId, orgId };
  const result = await getAppService().create(scope, fields);
  if (!result.ok) return result;
  const { prompt, connectionIds } = fields as { prompt?: string; connectionIds: string[] };
  const connections = (await getConnectionService().list(scope)).filter((connection) => connectionIds.includes(connection.id));
  track(actor.userId, "app_created", {
    app_id: result.data.id,
    connection_count: connections.length,
    source_types: [...new Set(connections.map((connection) => connection.type))],
    uses_demo_data: connections.some((connection) => connection.demo),
    prompt_kind: promptKind(prompt?.trim()),
  }, orgId);
  return result;
}

function promptKind(prompt: string | undefined): "agent" | "discovery" | "suggested" | "custom" {
  if (prompt === undefined) return "agent";
  if (prompt === DISCOVERY_PROMPT) return "discovery";
  return config().demoData.datasets.some((dataset) => dataset.prompts.includes(prompt)) ? "suggested" : "custom";
}

export async function renameApp(actor: Actor, input: { id: string; name: string }): Promise<AppResult> {
  return (await reachesApp(actor, input.id)) ? getAppService().rename(actor.userId, input) : notFound();
}

/** Adds a connection the actor can query to an app. */
export async function addAppConnection(actor: Actor, input: { appId: string; connectionId: string }): Promise<AppResult> {
  return (await reachesApp(actor, input.appId)) ? getAppService().addConnection(actor.userId, input) : notFound();
}

/** Deletes an app with its dashboards: in OpenUI Cloud first, so none are left behind. */
export async function deleteApp(actor: Actor, input: { id: string }): Promise<AppResult> {
  if (!(await reachesApp(actor, input.id))) return notFound();
  if (!(await deleteAppDashboardsInCloud(actor.userId, input.id))) {
    return fail({ code: "internal", message: "OpenUI Cloud couldn't delete the app's dashboards. Try again." });
  }
  return getAppService().remove(actor.userId, input);
}
