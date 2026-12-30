"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { z } from "zod";

import { getAppService } from "@/lib/apps";
import { type AppResult, fail } from "@/lib/apps/errors";
import { appPath, workspacePath } from "@/lib/apps/paths";
import { type Actor, NO_DASHBOARD, type Outcome } from "@/lib/capabilities/actor";
import * as apps from "@/lib/capabilities/apps";
import * as dashboards from "@/lib/capabilities/dashboards";
import * as sharing from "@/lib/capabilities/sharing";
import { getConnectionService } from "@/lib/connections";
import { dashboardDescriptionSchema, dashboardTitleSchema } from "@/lib/dashboards/schemas";
import { getAppGrant, inWorkspace, memberOf, requireKnownUser } from "@/lib/orgs";

/*
 * Public POST endpoints like every Server Action. Each signs the caller in,
 * hands the form to its capability (lib/capabilities), which checks what they
 * may do, and refreshes the pages. Agents call the same capabilities.
 *
 * Successful changes revalidate the shared layout, not just the page: the
 * sidebar's "Recent" list shows app names too.
 */

const revalidateShell = () => revalidatePath("/", "layout");

/** A form as its capability takes it. Nothing in it is trusted: the ids are looked up as the caller, the rest is checked by the service's schema. */
const formOf = <T>(input: unknown) => (input && typeof input === "object" ? input : {}) as T;

/** One change, as the signed-in user. */
async function change<I, T>(input: unknown, call: (actor: Actor, form: I) => Promise<AppResult<T>>): Promise<AppResult<T>> {
  const user = await requireKnownUser();
  const result = await call({ userId: user.id, email: user.email }, formOf<I>(input));
  if (result.ok) revalidateShell();
  return result;
}

/** Creates the app and opens it. Returns only on failure. */
export async function createAppAction(input: unknown): Promise<AppResult<never>> {
  // In the workspace of the page it was sent from.
  const { orgId, fields } = inWorkspace(input);
  const member = await memberOf(orgId);
  if (!member) return fail({ code: "not_found", message: "You aren't a member of this workspace any more. Reload the page." });
  const result = await apps.createApp({ userId: member.userId, email: member.user.email }, member.orgId, fields);
  if (!result.ok) return result;
  revalidateShell();
  redirect(appPath(member.orgId, result.data.id));
}

export async function renameAppAction(input: unknown): Promise<AppResult> {
  return change(input, apps.renameApp);
}

const teamAccessInput = z.object({ id: z.uuid(), teamAccess: z.enum(["private", "view", "edit"]) }).strict();
const guestInput = z.object({ id: z.uuid(), email: z.string().max(300) }).strict();
const memberInput = z.object({ id: z.uuid(), memberId: z.string().min(1).max(200), access: z.enum(["view", "edit"]) }).strict();

const NO_APP = fail({ code: "not_found", message: "This app doesn't exist or was deleted." });

/** Sets who else in the workspace can open an app. */
export async function setAppTeamAccessAction(input: unknown): Promise<AppResult> {
  const parsed = teamAccessInput.safeParse(input);
  return parsed.success ? change(parsed.data, sharing.setAppAccess) : NO_APP;
}

/** Lets someone outside the workspace view an app, by email. */
export async function addAppGuestAction(input: unknown): Promise<AppResult> {
  const parsed = guestInput.safeParse(input);
  return parsed.success ? change(parsed.data, sharing.addAppGuest) : NO_APP;
}

/** Takes a guest's access to an app away. For whoever can change the app, and the workspace's admins. */
export async function removeAppGuestAction(input: unknown): Promise<AppResult> {
  return change(input, sharing.removeAppGuest);
}

/** Shares an app with one teammate by name, to view or to edit, or changes what they have. */
export async function shareAppWithMemberAction(input: unknown): Promise<AppResult> {
  const parsed = memberInput.safeParse(input);
  return parsed.success ? change(parsed.data, sharing.shareAppWithMember) : NO_APP;
}

/** Takes back what an app gave one teammate by name. For whoever can change the app. */
export async function unshareAppWithMemberAction(input: unknown): Promise<AppResult> {
  return change(input, sharing.unshareAppWithMember);
}

/** Adds a connection the user can query to an app. */
export async function addAppConnectionAction(input: unknown): Promise<AppResult> {
  return change(input, apps.addAppConnection);
}

/** Deletes the app and goes back to the list. Returns only on failure. */
export async function deleteAppAction(input: unknown): Promise<AppResult<never>> {
  const appId = formOf<{ id?: unknown }>(input).id;
  // Back to the app's own workspace afterwards.
  const orgId = typeof appId === "string" ? (await getAppGrant(appId))?.orgId : undefined;
  const result = await change(input, apps.deleteApp);
  if (!result.ok) return result;
  redirect(orgId ? workspacePath(orgId) : "/apps");
}

/**
 * The prompt the app was created with, taken once so it's sent exactly once:
 * the Build chat sends it as its first message, naming the data sources the
 * user picked.
 */
export async function takePendingPromptAction(appId: string): Promise<string | null> {
  const user = await requireKnownUser();
  const pending = await getAppService().takePendingPrompt(user.id, appId);
  if (!pending) return null;
  const grant = await getAppGrant(appId);
  if (!grant) return pending.prompt;
  const connections = (await getConnectionService().list({ userId: user.id, orgId: grant.orgId })).filter((connection) =>
    pending.connectionIds.includes(connection.id),
  );
  if (!connections.length) return pending.prompt;
  const names = connections.map((connection) => `${connection.name} (${connection.id})`).join(", ");
  return `${pending.prompt}\n\nUse these data sources: ${names}`;
}

const updateDashboardSchema = z
  .object({ appId: z.uuid(), dashboardId: z.uuid(), title: dashboardTitleSchema.optional(), description: dashboardDescriptionSchema.optional() })
  .strict();

/** A dashboard change's result, in the shape the forms read. */
function forForm(result: Outcome): AppResult {
  if (result.ok) return result;
  return fail({ code: result.error.code === "not_found" ? "not_found" : "internal", message: result.error.message });
}

/** Renames one of an app's dashboards, or changes its description. */
export async function updateDashboardAction(input: unknown): Promise<AppResult> {
  const parsed = updateDashboardSchema.safeParse(input);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    const field = issue?.path[0];
    return field === "title" || field === "description"
      ? fail({ code: "validation", message: issue!.message, field })
      : fail({ code: "not_found", message: NO_DASHBOARD });
  }
  const { dashboardId, title, description } = parsed.data;
  const changes = {
    ...(title !== undefined ? { title } : {}),
    ...(description !== undefined ? { description: description || null } : {}),
  };
  return change(null, async (actor) => forForm(await dashboards.updateDashboard(actor, dashboardId, changes)));
}

const deleteDashboardSchema = z.object({ appId: z.uuid(), dashboardId: z.uuid() }).strict();

/** Deletes one dashboard of an app, in OpenUI Cloud and in the sidebar. */
export async function deleteDashboardAction(input: unknown): Promise<AppResult> {
  const parsed = deleteDashboardSchema.safeParse(input);
  if (!parsed.success) return fail({ code: "not_found", message: NO_DASHBOARD });
  return change(null, async (actor) => forForm(await dashboards.deleteDashboard(actor, parsed.data.dashboardId)));
}
