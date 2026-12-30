"use server";

import { refresh } from "next/cache";

import type { Actor } from "@/lib/capabilities/actor";
import * as connections from "@/lib/capabilities/connections";
import { personalSignIns } from "@/lib/connections/sign-in";
import { withLogContext } from "@/lib/log";
import { fail, type Result } from "@/lib/connections/errors";
import { inWorkspace, type Member, memberOf, requireKnownUser } from "@/lib/orgs";

/*
 * Each action is a public POST endpoint: it authenticates itself, and the
 * service validates the input and checks what the signed-in user may do in
 * the org they have open (or, for an existing connection, in its own org).
 * Inputs are typed `unknown` on purpose: nothing from the client is trusted.
 */

const actorOf = (member: Member): Actor => ({ userId: member.userId, email: member.user.email });

/** For a change to a connection that exists: it's in its own workspace, whichever page it's changed from. */
async function run<T>(
  input: unknown,
  // Nothing in the form is trusted: the id is looked up as the caller, the rest checked by the service's schema.
  call: (actor: Actor, form: never) => Promise<Result<T>>,
  { refreshOnFailure = false } = {},
): Promise<Result<T>> {
  const user = await requireKnownUser();
  const result = await call({ userId: user.id, email: user.email }, (input && typeof input === "object" ? input : {}) as never);
  if (result.ok || refreshOnFailure) refresh();
  return result;
}

/** As a member of the workspace of the page it was sent from: something new goes there, never in another tab's. */
async function asMember<T>(input: unknown, call: (member: Member, fields: unknown) => Promise<Result<T>>): Promise<Result<T>> {
  const { orgId, fields } = inWorkspace(input);
  const member = await memberOf(orgId);
  if (!member) return fail({ code: "not_found", message: "You aren't a member of this workspace any more. Reload the page." });
  return withLogContext({ user: member.userId }, () => call(member, fields));
}

/** For something new, saved now. */
async function runIn<T>(input: unknown, call: (member: Member, fields: unknown) => Promise<Result<T>>): Promise<Result<T>> {
  const result = await asMember(input, call);
  if (result.ok) refresh();
  return result;
}

/**
 * Adds a connection by signing in instead of with a key (Google Ads, an MCP
 * server). Returns the sign-in page to send the browser to; the connection is
 * saved when the browser comes back to that sign-in's callback.
 */
export async function addConnectionWithSignInAction(input: unknown) {
  // Nothing to refresh: nothing is saved until the sign-in comes back.
  return asMember(input, (member, fields) => connections.startConnectionSignIn(actorOf(member), member.orgId, fields));
}

/**
 * Signs in to a connection that exists, in its own workspace: as the caller,
 * or for a shared one, as the one everyone runs as. Returns the sign-in page
 * to send the browser to.
 */
export async function signInToConnectionAction(input: unknown) {
  // Nothing to refresh: nothing is saved until the sign-in comes back.
  return asMember(input, (member, fields) => connections.startSignIn(actorOf(member), member.orgId, fields));
}

/** The workspace's personal connections of a source that signs in, for the add dialog to offer signing in to one of them. */
export async function personalSignInsAction(input: unknown) {
  return asMember(input, personalSignIns);
}

export async function createConnectionAction(input: unknown) {
  return runIn(input, (member, fields) => connections.createConnection(actorOf(member), member.orgId, fields));
}

/** Refreshes on failure too: the check records the new status either way. */
export async function retestConnectionAction(input: unknown) {
  return run(input, connections.testConnection, { refreshOnFailure: true });
}

/** A new API key (PostHog) or password (Postgres) for a saved connection. */
export async function replaceCredentialAction(input: unknown) {
  return run(input, connections.replaceCredential);
}

export async function renameConnectionAction(input: unknown) {
  return run(input, connections.renameConnection);
}

export async function deleteConnectionAction(input: unknown) {
  return run(input, connections.deleteConnection);
}

/** Deletes the caller's own sign-in to a connection. Anyone signed in may, a viewer included. */
export async function signOutOfConnectionAction(input: unknown) {
  return run(input, connections.signOutOfConnection);
}

/** Installs a demo dataset: a connection of the org's that points at it. */
export async function installDemoAction(input: unknown) {
  return runIn(input, (member, fields) => connections.addSampleData(actorOf(member), member.orgId, fields));
}

/** Uninstalls a demo dataset, unless an app uses it. */
export async function uninstallDemoAction(input: unknown) {
  return runIn(input, (member, fields) => connections.removeSampleData(actorOf(member), member.orgId, fields));
}
