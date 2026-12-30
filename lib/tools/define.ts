import "server-only";

import { z } from "zod";

import { config } from "@/config";
import { workspacePath } from "@/lib/apps/paths";
import type { Actor, Outcome } from "@/lib/capabilities/actor";
import { getHandoffService, handoffUrl } from "@/lib/handoffs";
import type { HandoffRequest } from "@/lib/handoffs/types";

import { parseArgs, ToolError } from "./error";

/*
 * Tools: what an agent is offered. The Build chat and agents connected over
 * MCP get exactly the same ones (lib/tools/registry). A tool describes a
 * capability to a model, turns its arguments into a call and its outcome into
 * something short to read. It decides nothing: who may do what, limits and
 * what happens are the capability's.
 */

/** What an agent must have been allowed to do, from least to most. Each includes the ones before it. */
export const LEVELS = ["read", "build", "manage"] as const;
export type Level = (typeof LEVELS)[number];
export const allows = (granted: Level, needed: Level) => LEVELS.indexOf(granted) >= LEVELS.indexOf(needed);

export type BuildEvents = {
  /** OpenUI Cloud's responses for the page's renderer. An agent never needs them. */
  onStarted?: (response: string) => void;
  onFinished?: (response: string | null) => void;
};

/** One call: who for, and how long the surface it came from can wait. */
export type Call = {
  actor: Actor;
  /** Aborted when nobody is waiting for the answer any more. */
  signal: AbortSignal;
  /** How long a build may hold the call. Past it, the tool answers "building". Null: until it's done, and it stops with the call. */
  waitMs: number | null;
  build?: BuildEvents;
};

export type Tool = {
  name: string;
  /** For people: what a client shows when it asks them to allow a call. */
  title: string;
  description: string;
  /** JSON Schema of the arguments. */
  parameters: Record<string, unknown>;
  level: Level;
  annotations: { readOnlyHint: boolean; destructiveHint: boolean; idempotentHint: boolean; openWorldHint: boolean };
  run(args: unknown, call: Call): Promise<unknown>;
};

export function defineTool<S extends z.ZodObject>(spec: {
  name: string;
  title: string;
  description: string;
  input: S;
  /** "read" is also what makes a tool read-only. */
  level: Level;
  /** Deletes or takes something away, itself. One that only asks the person to isn't. */
  destructive?: boolean;
  /** Reaches a service outside OpenDashboards. */
  openWorld?: boolean;
  run: (args: z.infer<S>, call: Call) => Promise<unknown>;
}): Tool {
  return {
    name: spec.name,
    title: spec.title,
    description: spec.description,
    parameters: z.toJSONSchema(spec.input, { io: "input" }),
    level: spec.level,
    annotations: {
      readOnlyHint: spec.level === "read",
      destructiveHint: spec.destructive ?? false,
      idempotentHint: spec.level === "read",
      openWorldHint: spec.openWorld ?? false,
    },
    run: async (args, call) => spec.run(parseArgs(spec.input, args) as z.infer<S>, call),
  };
}

export const appUrl = (path: string) => new URL(path, config().appOrigin).href;

/** What a capability gave back, or its refusal as an error the agent reads. `orgId` says whose billing page a plan limit points to. */
export function unwrap<T>(outcome: Outcome<T>, { orgId }: { orgId?: string } = {}): T {
  if (outcome.ok) return outcome.data;
  const { code, message, apps } = outcome.error;
  const help =
    code === "plan_limit"
      ? { skill: "billing", ...(orgId ? { open_url: appUrl(`${workspacePath(orgId, "settings")}#billing`) } : {}) }
      : ["sign_in_required", "reauth_required", "nobody_signed_in"].includes(code)
        ? { skill: "connect-sources" }
        : {};
  throw new ToolError(code, apps?.length ? `${message} Used by: ${apps.map((app) => app.name).join(", ")}.` : message, help);
}

/** Something only the person can do: a link to a page of ours made for it. Any tool may answer with this instead of a result. */
export type NeedsUser = { needs_user: { handoff: string; url: string; reason: string; expires_at: string } };

export async function needsUser(call: Call, orgId: string, request: HandoffRequest, reason: string): Promise<NeedsUser> {
  const handoff = await getHandoffService().create(call.actor.userId, orgId, request);
  return { needs_user: { handoff: handoff.id, url: handoffUrl({ ...handoff, orgId }), reason, expires_at: handoff.expiresAt.toISOString() } };
}

/** Ids as every tool names them. */
export const ids = {
  workspace: z.uuid().describe("The workspace's id, from list_workspaces."),
  app: z.uuid().describe("The app's id, from list_apps."),
  connection: z.uuid().describe("The connection's id, from list_connections."),
  dashboard: z.string().min(1).max(200).describe("The dashboard's id, from list_dashboards or create_dashboard."),
};
