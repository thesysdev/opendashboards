import "server-only";

import { z } from "zod";

import { getAppService } from "@/lib/apps";
import { fromCheckError } from "@/lib/connections/errors";
import { getConnectionService } from "@/lib/connections";
import { logError, withLogContext } from "@/lib/log";
import { ALL_SOURCES } from "@/lib/sources";
import type { ConnectionType } from "@/lib/sources/catalog";
import type { ConnectionSource, SourceTool, ToolCaller } from "@/lib/sources/types";

import { parseArgs, ToolError } from "./error";

/**
 * Turns every source's tools into tools the agent and dashboards can call.
 *
 * Sources write tools as "given an open connection, do X". This runner does
 * the rest, the same way for every source and every caller:
 *   1. validates the arguments against the tool's schema;
 *   2. takes the user, org and app from the server-side context, never from arguments;
 *   3. opens the `connection` id only if this user can query it, it's in that
 *      org, and it's of the tool's type;
 *   4. runs the tool, and on success records that the app uses the connection,
 *      if an app is calling (`app_connections`: connections are inferred from use).
 */

/** Who a call is for. Comes from the session (or the agent's sign-in) and the route, never from the model. */
export type ToolContext = {
  userId: string;
  /** The app whose dashboard is calling. Unset when an agent explores: that uses no app. */
  appId?: string;
  /** The org a call reaches: only its connections. */
  orgId: string;
  /** The app group the user's access earns them, for OpenUI Cloud (lib/dashboards/cloud). */
  groupIds?: string[];
  /** Called when a call finds a sign-in expired or revoked (its connection is now marked so). */
  onSignInLost?: () => void;
};

/** A source's tool ready to run, described for the model. */
export type DataTool = {
  name: string;
  description: string;
  /** JSON Schema of the arguments, `connection` included where the tool takes one. */
  parameters: Record<string, unknown>;
  /** An example result, for dashboard generation. */
  output?: unknown;
  callers: readonly ToolCaller[];
  run(args: unknown, context: ToolContext, options: { signal: AbortSignal; caller: ToolCaller }): Promise<unknown>;
};

const connectionArg = z
  .string()
  .describe("The connection's id, from list_connections.");

function fromSource(source: ConnectionSource, tool: SourceTool<Record<string, unknown>>): DataTool {
  const own = tool.parameters as unknown as z.ZodObject;
  const schema = z.object({ connection: connectionArg, ...own.shape });
  return {
    name: tool.name,
    description: tool.description,
    parameters: z.toJSONSchema(schema),
    output: tool.output,
    callers: tool.callers,
    async run(args, context, { signal, caller }) {
      const { connection: connectionId, ...toolArgs } = parseArgs(schema, args);

      const connection = await getConnectionService().open(context.userId, connectionId, source.type as ConnectionType, {
        orgId: context.orgId,
        appId: context.appId,
      });
      if (!connection) {
        // Not signed in, nobody signed in, or a guest on a sign-in they don't have: said so they can act on it.
        const closed = await getConnectionService().whyClosed(context.userId, connectionId, { appId: context.appId });
        if (closed) throw new ToolError(closed.code, closed.message);
        throw new ToolError("connection_not_found", `No ${source.label} connection with id ${connectionId}.`);
      }

      // Tool calls in one turn run concurrently, so each gets its own copy of the context.
      const result = await withLogContext({ connection: connection.id }, async () => {
        try {
          return await tool.execute(connection, toolArgs, { signal, caller });
        } catch (error) {
          const known = fromCheckError(error);
          if (known) {
            // The caller gets a short message; keep the cause (network error, PostHog's
            // detail) in the server log, where it can be diagnosed.
            if (known.status === "unavailable") logError(`tools.${tool.name}`, error);
            if (known.error.code === "reauth_required") {
              // Someone else's sign-in, shared with the workspace: they or an admin sign in again.
              const owner = await getConnectionService().signInOwner(context.userId, connection.id);
              if (owner) {
                throw new ToolError(
                  "reauth_required",
                  owner.email
                    ? `${owner.email}'s sign-in to ${owner.name} expired. Ask them, or an admin, to sign in again.`
                    : `The sign-in to ${owner.name} expired. Ask whoever shared this app with you.`,
                );
              }
            }
            throw new ToolError(known.error.code, known.error.message);
          }
          logError(`tools.${tool.name}`, error);
          throw new ToolError("internal", "The tool failed unexpectedly.");
        }
      });

      // Inferred from use. A failure to record shouldn't fail the query, except a refusal the agent
      // must act on: a connection that requires sign-in on an app with guests.
      if (!context.appId) return result;
      const recorded = await getAppService().recordConnectionUse(context.userId, context.appId, connection.id);
      if (!recorded.ok && recorded.error.code === "guests_cant_sign_in") throw new ToolError(recorded.error.code, recorded.error.message);
      if (!recorded.ok && recorded.error.code !== "not_found") logError("tools.recordConnectionUse", recorded.error);
      return result;
    },
  };
}

let tools: DataTool[] | undefined;

/** Every source's tools. */
function allTools(): DataTool[] {
  tools ??= ALL_SOURCES.flatMap((source) => source.tools.map((tool) => fromSource(source, tool as SourceTool<Record<string, unknown>>)));
  return tools;
}

/** The sources' tools a caller may use. */
export function dataToolsFor(caller: ToolCaller): DataTool[] {
  return allTools().filter((tool) => tool.callers.includes(caller));
}
