import "server-only";

import { track } from "@/lib/analytics";
import { type ConnectionSummary, type DemoDatasetSummary, getConnectionService } from "@/lib/connections";
import { notFound, type Result } from "@/lib/connections/errors";
import type { ConnectionWarning } from "@/lib/connections/service";
import { startNewSignIn, startSignInTo } from "@/lib/connections/sign-in";
import { getDb } from "@/lib/db";
import type { ConnectionStatus } from "@/lib/db/schema";
import { withLogContext } from "@/lib/log";
import { decide, refusal } from "@/lib/orgs/policy";
import { getGate } from "@/lib/plans";
import type { SourceOption } from "@/lib/sources/catalog";

import { type Actor, buildingPaused, done, type Outcome, reachesWorkspace, refuse, workspaceOf } from "./actor";

const as = <T>(actor: Actor, call: () => Promise<T>) => withLogContext({ user: actor.userId }, call);

export async function listConnections(actor: Actor, orgId: string): Promise<ConnectionSummary[]> {
  return reachesWorkspace(actor, orgId) ? getConnectionService().list({ userId: actor.userId, orgId }) : [];
}

/** The sources this deployment can connect. */
export const listSources = (): SourceOption[] => getConnectionService().sourceOptions();

export async function listSampleData(actor: Actor, orgId: string): Promise<DemoDatasetSummary[]> {
  return reachesWorkspace(actor, orgId) ? getConnectionService().listDemoDatasets({ userId: actor.userId, orgId }) : [];
}

/** The workspace an existing connection is in, if the actor can see it and reach that workspace. */
async function reached(actor: Actor, connectionId: string) {
  const found = await getConnectionService().describe(actor.userId, connectionId);
  return found && reachesWorkspace(actor, found.orgId) ? found : null;
}

/** A connection by id, as the workspace's list shows it, or null. */
export async function getConnection(actor: Actor, connectionId: string): Promise<(ConnectionSummary & { orgId: string }) | null> {
  const found = await reached(actor, connectionId);
  if (!found) return null;
  const connection = (await listConnections(actor, found.orgId)).find((candidate) => candidate.id === connectionId);
  return connection ? { ...connection, orgId: found.orgId } : null;
}

/**
 * Whether the actor may query a connection directly, as an agent does before
 * it builds. Editors and admins only: a viewer sees what dashboards show. Not
 * while the workspace is over its plan.
 */
export async function mayExplore(actor: Actor, connectionId: string): Promise<Outcome<{ orgId: string }>> {
  const found = await reached(actor, connectionId);
  if (!found) return notFound();
  const exploring = decide("connection", "explore", found.facts);
  if (!exploring.allowed) return refusal(exploring);
  return (await buildingPaused(actor, found.orgId)) ?? done({ orgId: found.orgId });
}

/** Whether the actor may add a connection to a workspace, now: before sending a person to do it. */
export async function mayConnect(actor: Actor, orgId: string): Promise<Outcome> {
  const workspace = await workspaceOf(actor, orgId);
  if (!workspace.ok) return workspace;
  const adding = decide("connection", "create", workspace.data.facts);
  if (!adding.allowed) return refusal(adding);
  const refused = await getGate()(getDb(), orgId, "createConnection", actor.userId);
  return refused ? refuse("plan_limit", refused.message) : done(undefined);
}

/** Whether the actor may sign in to a connection, or give it a new key: again, before sending a person to do it. */
export async function mayRenew(actor: Actor, connectionId: string, how: "signIn" | "credential"): Promise<Outcome<ConnectionSummary & { orgId: string }>> {
  const connection = await getConnection(actor, connectionId);
  if (!connection) return notFound();
  const renewing = decide("connection", how === "signIn" ? "signIn" : "update", connection.facts);
  if (!renewing.allowed) return refusal(renewing);
  if (how === "credential" && connection.kind !== "key") return refuse("validation", `${connection.name} is signed in to, so it has no key to replace. Sign in to it again instead.`);
  if (how === "credential" && connection.demo) return refuse("validation", `${connection.name} is sample data, so it has no key to replace.`);
  return done(connection);
}

/** Adds a connection with a key or password, tested before it's saved. Only ever from our own form: a credential never goes through an agent. */
export async function createConnection(actor: Actor, orgId: string, fields: unknown): Promise<Result<{ id: string; warnings: ConnectionWarning[] }>> {
  if (!reachesWorkspace(actor, orgId)) return notFound();
  const result = await as(actor, () => getConnectionService().create({ userId: actor.userId, orgId }, fields));
  const type = (fields as { type?: unknown } | null)?.type;
  trackConnection(actor, orgId, typeof type === "string" ? type : "unknown", false, result);
  return result;
}

/** Starts signing in to a new connection. The browser goes to the page it returns. */
export const startConnectionSignIn = (actor: Actor, orgId: string, fields: unknown) =>
  reachesWorkspace(actor, orgId) ? as(actor, () => startNewSignIn({ userId: actor.userId, orgId }, fields)) : Promise.resolve(notFound());

/** Starts signing in to a connection that exists: as themselves, or for a shared one, as the one everyone runs as. */
export const startSignIn = (actor: Actor, orgId: string, fields: unknown) =>
  reachesWorkspace(actor, orgId) ? as(actor, () => startSignInTo({ userId: actor.userId, orgId }, fields)) : Promise.resolve(notFound());

export async function testConnection(actor: Actor, input: { id: string }): Promise<Result<{ status: ConnectionStatus }>> {
  if (!(await reached(actor, input.id))) return notFound();
  return as(actor, () => getConnectionService().retest(actor.userId, input));
}

/** A new API key or password for a saved connection. Like adding one, only ever from our own form. */
export async function replaceCredential(actor: Actor, input: { id: string; credential: string }): Promise<Result<{ warnings: ConnectionWarning[] }>> {
  if (!(await reached(actor, input.id))) return notFound();
  return as(actor, () => getConnectionService().replaceCredential(actor.userId, input));
}

export async function renameConnection(actor: Actor, input: { id: string; name: string }): Promise<Result> {
  if (!(await reached(actor, input.id))) return notFound();
  return as(actor, () => getConnectionService().rename(actor.userId, input));
}

export async function deleteConnection(actor: Actor, input: { id: string }): Promise<Result> {
  if (!(await reached(actor, input.id))) return notFound();
  return as(actor, () => getConnectionService().remove(actor.userId, input));
}

/** Deletes the actor's own sign-in to a connection. Anyone signed in may, a viewer included. */
export async function signOutOfConnection(actor: Actor, input: { id: string }): Promise<Result> {
  if (!(await reached(actor, input.id))) return notFound();
  const result = await as(actor, () => getConnectionService().signOut(actor.userId, input));
  if (result.ok) track(actor.userId, "connection_signed_out", {});
  return result;
}

/** Adds a sample dataset to a workspace: a connection of its own that points at it. */
export async function addSampleData(actor: Actor, orgId: string, fields: unknown): Promise<Result<{ id: string }>> {
  if (!reachesWorkspace(actor, orgId)) return notFound();
  const result = await as(actor, () => getConnectionService().installDemo({ userId: actor.userId, orgId }, fields));
  trackConnection(actor, orgId, "postgres", true, result);
  return result;
}

/** Removes a sample dataset, unless an app uses it. */
export async function removeSampleData(actor: Actor, orgId: string, fields: unknown): Promise<Result> {
  if (!reachesWorkspace(actor, orgId)) return notFound();
  return as(actor, () => getConnectionService().uninstallDemo({ userId: actor.userId, orgId }, fields));
}

function trackConnection(actor: Actor, orgId: string, sourceType: string, isDemo: boolean, result: Result<unknown>) {
  if (result.ok) track(actor.userId, "connection_created", { source_type: sourceType, is_demo: isDemo }, orgId);
  // `field` is a form field's name ("host", "password"), never what was typed in it.
  else track(actor.userId, "connection_failed", { source_type: sourceType, is_demo: isDemo, error_code: result.error.code, field: result.error.field ?? null }, orgId);
}
