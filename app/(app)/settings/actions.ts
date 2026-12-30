"use server";

import { revalidatePath } from "next/cache";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";

import { config } from "@/config";
import { DEV_USER_COOKIE, DEV_USER_NAMES } from "@/lib/auth/providers/dev";
import type { Actor } from "@/lib/capabilities/actor";
import * as members from "@/lib/capabilities/members";
import * as workspaces from "@/lib/capabilities/workspaces";
import { getDb } from "@/lib/db";
import { workspacePath } from "@/lib/apps/paths";
import { LAST_ORG_COOKIE, requireKnownUser } from "@/lib/orgs";
import { roleIn } from "@/lib/orgs/access";
import { fail, type OrgResult } from "@/lib/orgs/errors";
import { logError } from "@/lib/log";
import { getPlans } from "@/lib/plans";
import { z } from "zod";

/*
 * Public POST endpoints like every Server Action: each authenticates itself,
 * hands the form to its capability (lib/capabilities), which checks the caller's
 * own role before any change, then refreshes the pages. Agents call the same ones.
 */

const revalidateShell = () => revalidatePath("/", "layout");

const YEAR_SECONDS = 60 * 60 * 24 * 365;

/** Notes a workspace as the one /apps opens next time. */
async function rememberOrg(orgId: string) {
  (await cookies()).set(LAST_ORG_COOKIE, orgId, {
    httpOnly: true,
    sameSite: "lax",
    path: "/",
    maxAge: YEAR_SECONDS,
    secure: config().env !== "local",
  });
}

/**
 * Notes the workspace on screen as the one /apps opens next time. Only a
 * preference: a page takes its workspace from its address, and /apps checks
 * membership again.
 */
export async function rememberWorkspaceAction(orgId: unknown): Promise<void> {
  const user = await requireKnownUser();
  if (typeof orgId === "string" && (await roleIn(getDb(), user.id, orgId))) await rememberOrg(orgId);
}

const actorOf = (user: { id: string; email: string }): Actor => ({ userId: user.id, email: user.email });

/** A form as its capability takes it. Nothing in it is trusted: the service checks every field, as the caller. */
const formOf = <T>(input: unknown) => (input && typeof input === "object" ? input : {}) as T;

/** One change to a workspace, as the signed-in user. */
async function change<I, T>(input: unknown, call: (actor: Actor, form: I) => Promise<OrgResult<T>>): Promise<OrgResult<T>> {
  const result = await call(actorOf(await requireKnownUser()), formOf<I>(input));
  if (result.ok) revalidateShell();
  return result;
}

/**
 * Creates a workspace. The caller opens it at its address. Someone who
 * already created a Free one is told (`plan_limit`) a new one starts on a paid
 * plan, and pays with `checkoutWorkspaceAction`.
 */
export async function createOrgAction(input: unknown): Promise<OrgResult<{ id: string }>> {
  const result = await workspaces.createWorkspace(actorOf(await requireKnownUser()), input);
  if (!result.ok) return result;
  await rememberOrg(result.data.id);
  revalidateShell();
  return result;
}

/**
 * For someone in no workspace: creates one named after them, in one click,
 * and takes them into the app. Returns only on failure.
 */
export async function createFirstWorkspaceAction(): Promise<OrgResult<never>> {
  const result = await workspaces.createWorkspace(actorOf(await requireKnownUser()), undefined, { first: true });
  if (!result.ok) return result;
  await rememberOrg(result.data.id);
  revalidateShell();
  redirect(workspacePath(result.data.id));
}

const paidWorkspaceSchema = z.object({
  name: z.string().trim().min(1, "Enter a name.").max(60, "Keep the name under 60 characters."),
  planId: z.string().min(1).max(40),
  interval: z.enum(["month", "year"]),
});

/** The plans a new workspace can be bought on, cheapest first. None when billing is off. */
export async function paidPlansAction(): Promise<{ id: string; name: string }[]> {
  await requireKnownUser();
  const settings = config().plans;
  if (!settings) return [];
  return Object.entries(settings.catalog).flatMap(([id, plan]) => (plan.stripe ? [{ id, name: plan.name }] : []));
}

/** Stripe Checkout for a new workspace on a paid plan. It's created once the checkout is paid. */
export async function checkoutWorkspaceAction(input: unknown): Promise<OrgResult<{ url: string }>> {
  const user = await requireKnownUser();
  const plans = getPlans();
  const parsed = paidWorkspaceSchema.safeParse(input);
  if (!plans) return fail({ code: "not_found", message: "Billing isn't available." });
  if (!parsed.success) return fail({ code: "validation", field: "name", message: parsed.error.issues[0]?.message ?? "Check the form." });
  try {
    const started = await plans.checkoutNewWorkspace({ userId: user.id, ...parsed.data, cancelPath: "/apps" });
    return started.ok ? { ok: true, data: { url: started.url } } : fail({ code: "validation", message: started.message });
  } catch (error) {
    logError("billing.newWorkspace", error);
    return fail({ code: "internal", message: "Stripe couldn't start this. Try again, or email support@thesys.dev." });
  }
}

export async function renameOrgAction(input: unknown): Promise<OrgResult> {
  return change(input, workspaces.renameWorkspace);
}

export async function inviteMemberAction(input: unknown): Promise<OrgResult<{ status: "added" | "invited" }>> {
  return change(input, members.inviteMember);
}

export async function revokeInviteAction(input: unknown): Promise<OrgResult> {
  return change(input, members.revokeInvite);
}

export async function changeMemberRoleAction(input: unknown): Promise<OrgResult> {
  return change(input, members.changeMemberRole);
}

/** Removes someone from a workspace, with every app they own in it. */
export async function removeMemberAction(input: unknown): Promise<OrgResult> {
  return change(input, members.removeMember);
}

/**
 * Leaves a workspace, with every app you own in it. Whichever of your others
 * opens next; with none left, you're asked to create one.
 */
export async function leaveOrgAction(input: unknown): Promise<OrgResult> {
  const result = await change(input, workspaces.leaveWorkspace);
  if (result.ok) (await cookies()).delete(LAST_ORG_COOKIE);
  return result;
}

/** Deletes a workspace and everything in it, for every member. Admins only, with its name retyped. Returns only on failure. */
export async function deleteOrgAction(input: unknown): Promise<OrgResult<never>> {
  const result = await change(input, workspaces.deleteWorkspace);
  if (!result.ok) return result;
  (await cookies()).delete(LAST_ORG_COOKIE);
  // Another of their workspaces opens; with none left, they're asked to create one.
  redirect("/apps");
}

/**
 * Local development only: acts as a stand-in person (or, with null, the
 * configured dev user again), to try workspaces with more than one member.
 * Anywhere else it does nothing: only the dev sign-in reads this cookie.
 */
export async function switchDevUserAction(name: unknown): Promise<void> {
  if (config().env !== "local") return;
  const store = await cookies();
  if (typeof name === "string" && (DEV_USER_NAMES as readonly string[]).includes(name)) {
    store.set(DEV_USER_COOKIE, name, { httpOnly: true, sameSite: "lax", path: "/" });
  } else {
    store.delete(DEV_USER_COOKIE);
  }
  // A different person has a different org open.
  store.delete(LAST_ORG_COOKIE);
  revalidateShell();
}
