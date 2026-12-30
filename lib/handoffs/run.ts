import "server-only";

import { NOT_WAITING as ENDED } from "@/components/handoffs/messages";
import { type Actor, done, type Outcome, refuse } from "@/lib/capabilities/actor";
import { getConnection, mayConnect, mayRenew } from "@/lib/capabilities/connections";
import { ANY_MCP_SERVER, CATALOG_CATEGORIES, type CatalogEntry } from "@/lib/sources/directory";
import type { ConnectionType } from "@/lib/sources/catalog";

import { type Confirmation, confirmationFor } from "./confirmations";
import { getHandoffService } from ".";
import type { Handoff } from "./types";

/** What a handoff's page offers, checked again as the person opening it. */
export type HandoffStep =
  | { kind: "connect_source"; entry: CatalogEntry }
  | { kind: "sign_in"; connection: { id: string; name: string; source: string } }
  | { kind: "replace_credential"; connection: { id: string; name: string; type: ConnectionType } }
  | ({ kind: "confirm" } & Confirmation);

/** The step a waiting handoff asks for, or why it can't be done any more. */
export async function stepOf(actor: Actor, handoff: Handoff & { orgId: string }): Promise<Outcome<HandoffStep>> {
  const { request } = handoff;
  switch (request.kind) {
    case "connect_source": {
      const entry = [...CATALOG_CATEGORIES.flatMap((category) => category.entries), ANY_MCP_SERVER].find((each) => each.key === request.source);
      if (!entry) return refuse("not_found", "This source isn't available any more.");
      const allowed = await mayConnect(actor, handoff.orgId);
      return allowed.ok ? done({ kind: "connect_source", entry }) : allowed;
    }
    case "sign_in": {
      const connection = await mayRenew(actor, request.connectionId, "signIn");
      return connection.ok ? done({ kind: "sign_in", connection: { id: connection.data.id, name: connection.data.name, source: connection.data.source } }) : connection;
    }
    case "replace_credential": {
      const connection = await mayRenew(actor, request.connectionId, "credential");
      return connection.ok ? done({ kind: "replace_credential", connection: { id: connection.data.id, name: connection.data.name, type: connection.data.type } }) : connection;
    }
    case "confirm": {
      const entry = confirmationFor(request.action);
      if (!entry) return refuse("not_found", "This can't be confirmed any more.");
      const shown = await entry.describe(actor, request.input);
      return shown.ok ? done({ kind: "confirm", ...shown.data }) : shown;
    }
  }
}

/**
 * Does what a handoff asked the person to confirm. It's ended first, so two
 * clicks do it once, and put back if it fails, so they can try again.
 */
export async function confirmHandoff(actor: Actor, id: string, typed?: string): Promise<Outcome<{ action: string }>> {
  const handoffs = getHandoffService();
  const handoff = await handoffs.get(actor.userId, id);
  if (handoff?.request.kind !== "confirm" || handoff.status !== "waiting") return refuse("not_found", ENDED);
  const { action, input } = handoff.request;
  const entry = confirmationFor(action);
  if (!entry) return refuse("not_found", ENDED);
  const shown = await entry.describe(actor, input);
  if (!shown.ok) return shown;
  if (shown.data.retype !== undefined && typed !== shown.data.retype) return refuse("validation", `Type ${shown.data.retype} to confirm.`);

  if (!(await handoffs.end(actor.userId, id, "done"))) return refuse("not_found", ENDED);
  try {
    const result = await entry.run(actor, shown.data.retype === undefined ? input : { ...input, name: typed });
    if (!result.ok) await handoffs.reopen(actor.userId, id);
    return result.ok ? done({ action }) : result;
  } catch (error) {
    await handoffs.reopen(actor.userId, id);
    throw error;
  }
}

/** Ends a handoff for a connection added, or given a new key, from its page. The connection was saved by its own form. */
export async function finishConnectionHandoff(actor: Actor, id: string, connectionId: string): Promise<Outcome> {
  const handoffs = getHandoffService();
  const handoff = await handoffs.get(actor.userId, id);
  const connection = await getConnection(actor, connectionId);
  const { request } = handoff ?? {};
  const fits = request?.kind === "connect_source" || (request?.kind === "replace_credential" && request.connectionId === connectionId);
  if (!handoff || !fits || !connection || connection.orgId !== handoff.orgId) return refuse("not_found", ENDED);
  return (await handoffs.end(actor.userId, id, "done", { connection: connectionId })) ? done(undefined) : refuse("not_found", ENDED);
}
