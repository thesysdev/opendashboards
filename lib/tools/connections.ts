import "server-only";

import { z } from "zod";

import * as connections from "@/lib/capabilities/connections";
import { type ConnectWith, type Prefill, prefillProblem, settingsOf, waysToConnect } from "@/lib/connections/prefill";
import { ANY_MCP_SERVER, CATALOG_CATEGORIES, type CatalogEntry } from "@/lib/sources/directory";

import { defineTool, ids, needsUser, unwrap } from "./define";
import { ToolError } from "./error";

/** The sources this deployment offers, by catalog key. */
function catalog(): Map<string, CatalogEntry & { category: string }> {
  const offered = new Set(connections.listSources().map((source) => source.key));
  const entries = [...CATALOG_CATEGORIES.flatMap(({ label, entries }) => entries.map((entry) => ({ ...entry, category: label }))), { ...ANY_MCP_SERVER, category: "Anything else" }];
  return new Map(entries.filter((entry) => offered.has(entry.open.kind === "mcp" ? "mcp" : entry.key)).map((entry) => [entry.key, entry]));
}

/** `auth` as agents say it, and as the form does. */
const AUTH = { sign_in: "oauth", key: "key", none: "none" } as const satisfies Record<string, ConnectWith>;
const authNames = (entry: CatalogEntry) => (Object.keys(AUTH) as (keyof typeof AUTH)[]).filter((name) => waysToConnect(entry).includes(AUTH[name]));

export const connectionTools = [
  defineTool({
    name: "list_connections",
    title: "List data connections",
    description:
      "The data connections in a workspace: id, name, type and what each points at. Pass a connection's id to that source's own tools to look at its data. " +
      "A demo dataset is sample data OpenDashboards provides; its `about` says what's in it and where to look first.",
    input: z.object({ workspace: ids.workspace }),
    readOnly: true,
    run: async ({ workspace }, { actor }) => ({
      connections: (await connections.listConnections(actor, workspace)).map(({ id, name, type, source, detail, status, demo, kind, signInStatus, apps }) => ({
        connection: id,
        name,
        type,
        source,
        detail,
        status,
        ...(demo ? { demo: true, about: demo.description } : {}),
        // Each person signs in to it themselves: a guest can never see its data.
        ...(kind === "signInEach" ? { requires_sign_in: true, signed_in: signInStatus === "signedIn" } : {}),
        ...(apps.length ? { used_by: apps.map((app) => app.name) } : {}),
      })),
    }),
  }),
  defineTool({
    name: "list_sources",
    title: "List sources to connect",
    description: "The kinds of data source that can be connected here (databases, analytics, ads, any MCP server), with the key connect_source takes, and the `settings` (and for an MCP server, `auth`) it can fill in for the user. For what's already connected, use list_connections.",
    input: z.object({}),
    readOnly: true,
    run: async () => ({
      sources: [...catalog().values()].map((entry) => ({
        source: entry.key,
        name: entry.label,
        about: entry.blurb,
        category: entry.category,
        ...(settingsOf(entry).length ? { settings: settingsOf(entry) } : {}),
        ...(authNames(entry).length ? { auth: authNames(entry) } : {}),
      })),
    }),
  }),
  defineTool({
    name: "connect_source",
    title: "Ask to connect a source",
    description:
      "Sends the user to a page where they connect a new data source: they enter its key or sign in there. Returns a link for them, then get_handoff gives the new connection's id. " +
      "Fill in everything you know, so all that's left for them is the secret, or one click. Never ask for a password, key or connection string yourself.",
    input: z.object({
      workspace: ids.workspace,
      source: z.string().max(60).describe('The source\'s key, from list_sources, e.g. "postgres".'),
      name: z.string().optional().describe('What to call the connection, e.g. "Production database".'),
      settings: z
        .record(z.string(), z.union([z.string(), z.number()]))
        .optional()
        .describe('The source\'s settings, named as list_sources gives them, e.g. {"host": "db.example.com", "database": "shop"}. Never a password or key.'),
      auth: z
        .enum(["sign_in", "key", "none"])
        .optional()
        .describe('For an MCP server, how it\'s connected to: signing in on its own page, an API key, or "none" for a public server.'),
    }),
    run: async ({ workspace, source, name, settings, auth }, call) => {
      const entry = catalog().get(source);
      if (!entry) throw new ToolError("unknown_source", `There's no source "${source}". list_sources has the ones that can be connected.`);
      unwrap(await connections.mayConnect(call.actor, workspace), { orgId: workspace });
      const prefill: Prefill = {
        ...(name !== undefined && { name }),
        ...(settings && Object.keys(settings).length > 0 && { settings: Object.fromEntries(Object.entries(settings).map(([key, value]) => [key, String(value).trim()])) }),
        ...(auth && { auth: AUTH[auth] }),
      };
      const problem = prefillProblem(entry, prefill);
      if (problem) throw new ToolError("bad_args", problem);
      return needsUser(call, workspace, { kind: "connect_source", source, prefill }, `Connect ${name?.trim() || entry.label}: finish it on this page.`);
    },
  }),
  defineTool({
    name: "sign_in_to_connection",
    title: "Ask to sign in to a connection",
    description: "Sends the user to sign in to an existing connection, when it needs their own sign-in or the last one expired. Returns a link for them.",
    input: z.object({ connection: ids.connection }),
    run: async ({ connection: id }, call) => {
      const connection = unwrap(await connections.mayRenew(call.actor, id, "signIn"));
      return needsUser(call, connection.orgId, { kind: "sign_in", connectionId: id }, `Sign in to ${connection.name}.`);
    },
  }),
  defineTool({
    name: "replace_connection_credential",
    title: "Ask for a new key",
    description: "Sends the user to enter a new key or password for an existing connection, when the saved one stopped working. Returns a link for them. Never ask for the key yourself.",
    input: z.object({ connection: ids.connection }),
    run: async ({ connection: id }, call) => {
      const connection = unwrap(await connections.mayRenew(call.actor, id, "credential"));
      return needsUser(call, connection.orgId, { kind: "replace_credential", connectionId: id }, `Enter a new key or password for ${connection.name}.`);
    },
  }),
  defineTool({
    name: "test_connection",
    title: "Test a connection",
    description: "Checks that a connection still works, and records its status.",
    input: z.object({ connection: ids.connection }),
    openWorld: true,
    run: async ({ connection }, { actor }) => ({ connection, ...unwrap(await connections.testConnection(actor, { id: connection })) }),
  }),
  defineTool({
    name: "rename_connection",
    title: "Rename a connection",
    description: "Renames a connection.",
    input: z.object({ connection: ids.connection, name: z.string().describe("The new name.") }),
    run: async ({ connection, name }, { actor }) => {
      unwrap(await connections.renameConnection(actor, { id: connection, name }));
      return { connection, name };
    },
  }),
  defineTool({
    name: "sign_out_of_connection",
    title: "Sign out of a connection",
    description: "Deletes the user's own sign-in to a connection. If the workspace shares that sign-in, everyone's dashboards on it stop loading, so only when they ask.",
    input: z.object({ connection: ids.connection }),
    destructive: true,
    run: async ({ connection }, { actor }) => {
      unwrap(await connections.signOutOfConnection(actor, { id: connection }));
      return { signed_out: connection };
    },
  }),
  defineTool({
    name: "delete_connection",
    title: "Delete a connection",
    description: "Deletes a connection no app uses, with its saved credential. Use it only when the user asks to delete that connection.",
    input: z.object({ connection: ids.connection }),
    destructive: true,
    run: async ({ connection }, { actor }) => {
      unwrap(await connections.deleteConnection(actor, { id: connection }));
      return { deleted: connection };
    },
  }),
  defineTool({
    name: "list_sample_data",
    title: "List sample datasets",
    description: "Sample datasets OpenDashboards provides, for trying it without connecting anything.",
    input: z.object({ workspace: ids.workspace }),
    readOnly: true,
    run: async ({ workspace }, { actor }) => ({
      datasets: (await connections.listSampleData(actor, workspace)).map(({ key, name, summary, connectionId }) => ({ dataset: key, name, about: summary, ...(connectionId ? { connection: connectionId } : {}) })),
    }),
  }),
  defineTool({
    name: "add_sample_data",
    title: "Add a sample dataset",
    description: "Adds a sample dataset to a workspace as a connection.",
    input: z.object({ workspace: ids.workspace, dataset: z.string().max(100).describe("The dataset's key, from list_sample_data.") }),
    run: async ({ workspace, dataset }, { actor }) => {
      const { id } = unwrap(await connections.addSampleData(actor, workspace, { dataset }), { orgId: workspace });
      return { connection: id };
    },
  }),
  defineTool({
    name: "remove_sample_data",
    title: "Remove a sample dataset",
    description: "Removes a sample dataset from a workspace, unless an app uses it. It can be added again.",
    input: z.object({ workspace: ids.workspace, dataset: z.string().max(100).describe("The dataset's key, from list_sample_data.") }),
    destructive: true,
    run: async ({ workspace, dataset }, { actor }) => {
      unwrap(await connections.removeSampleData(actor, workspace, { dataset }));
      return { removed: dataset };
    },
  }),
];
