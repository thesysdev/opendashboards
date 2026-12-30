import "server-only";

import { z } from "zod";

import { dashboardPath } from "@/lib/apps/paths";
import type { BuildState } from "@/lib/builds/service";
import { NO_APP, refuse } from "@/lib/capabilities/actor";
import { getApp } from "@/lib/capabilities/apps";
import * as dashboards from "@/lib/capabilities/dashboards";
import spec from "@/lib/dashboards/generated/dashboard.spec.json";
import { dashboardDescriptionSchema, dashboardTitleSchema } from "@/lib/dashboards/schemas";

import { appUrl, type Call, defineTool, ids, unwrap } from "./define";
import { ToolError } from "./error";

/** Enough for any dashboard so far (10–15K characters), without flooding the context. */
const MAX_PROGRAM_CHARS = 60_000;

const libraryComponents = (spec as unknown as { components: Record<string, { signature: string; description: string }> }).components;

/** The dashboard library's own description of each component a program uses. */
function componentsUsed(program: string): Record<string, string> {
  const used: Record<string, string> = {};
  for (const [, name] of program.matchAll(/\b([A-Z][A-Za-z0-9]*)\(/g)) {
    const component = libraryComponents[name];
    if (component && !used[name]) used[name] = component.description;
  }
  return used;
}

/** What a build came to, or that it's still going. A create or edit that failed is an error. */
async function outcomeOf(build: BuildState, { actor }: Call) {
  const dashboard = build.artifactId ? await dashboards.getDashboard(actor, build.artifactId) : null;
  return {
    status: build.status,
    build: build.id,
    ...(dashboard ? { dashboard: dashboard.id, title: dashboard.title, url: appUrl(dashboardPath(dashboard.grant.orgId, dashboard.appId, dashboard.id)) } : {}),
    ...(build.status === "failed" ? { error: build.error } : {}),
    ...(build.status === "building" ? { next: "Still building. Call get_build with this build's id to wait for it." } : {}),
  };
}

const STILL_WAITING = Symbol("still waiting");

/** `promise`, unless it takes longer than this surface can wait. */
async function within<T>(waitMs: number | null, promise: Promise<T>): Promise<T | typeof STILL_WAITING> {
  if (waitMs === null) return promise;
  let timer: NodeJS.Timeout | undefined;
  const waited = new Promise<typeof STILL_WAITING>((resolve) => {
    timer = setTimeout(() => resolve(STILL_WAITING), waitMs);
  });
  return Promise.race([promise, waited]).finally(() => clearTimeout(timer));
}

async function build(request: dashboards.BuildRequest, call: Call) {
  const started = unwrap(
    await dashboards.startBuild(call.actor, request, { ...call.build, ...(call.waitMs === null ? { signal: call.signal } : {}) }),
    request.kind === "create" ? { orgId: (await getApp(call.actor, request.appId))?.orgId } : {},
  );
  const finished = await within(call.waitMs, started.finished);
  const state = finished === STILL_WAITING ? await dashboards.getBuild(call.actor, started.build) : finished;
  if (!state) throw new ToolError("not_found", NO_APP);
  if (state.status === "failed") throw new ToolError("build_failed", state.error ?? "The build failed.");
  return outcomeOf(state, call);
}

export const dashboardTools = [
  defineTool({
    name: "list_dashboards",
    title: "List dashboards",
    description: "The dashboards in an app: id, title and address.",
    input: z.object({ app: ids.app }),
    level: "read",
    run: async ({ app: id }, { actor }) => {
      const found = await getApp(actor, id);
      const app = unwrap(found ? { ok: true, data: found } : refuse("not_found", NO_APP));
      return {
        dashboards: app.dashboards.map(({ id: dashboard, title }) => ({ dashboard, title, url: appUrl(dashboardPath(app.orgId, id, dashboard)) })),
      };
    },
  }),
  defineTool({
    name: "get_dashboard_definition",
    title: "Read how a dashboard is made",
    description:
      "How a dashboard is made: its program in OpenUI Lang, with every section, component and title and the exact query behind each one, plus what each component draws. It has no data in it. " +
      "Read it to explain where a number comes from or to plan an edit. To see what the user sees, use view_dashboard.",
    input: z.object({ dashboard: ids.dashboard }),
    level: "read",
    run: async ({ dashboard: ref }, { actor }) => {
      const { id, appId, title, description, program } = unwrap(await dashboards.getDashboardDefinition(actor, ref));
      const truncated = program.length > MAX_PROGRAM_CHARS;
      return {
        dashboard: id,
        app: appId,
        title,
        description,
        program: truncated ? program.slice(0, MAX_PROGRAM_CHARS) : program,
        ...(truncated ? { truncated: true } : {}),
        // What each component it uses draws, e.g. that GeoMap is a map with a ranked list.
        components: componentsUsed(program),
      };
    },
  }),
  defineTool({
    name: "view_dashboard",
    title: "See a dashboard as the user sees it",
    description:
      "What the user sees on a dashboard right now: every chart, number and table with its live data filled in, the filter values, and which parts are empty or failed and why. " +
      "Use it whenever they say something looks wrong, missing or odd, to answer questions from a dashboard, and to check one after building or editing it. " +
      "It uses the filters picked on the page they have open, if any; pass `filters` to see other values. For the layout and queries behind it, use get_dashboard_definition.",
    input: z.object({
      dashboard: ids.dashboard,
      filters: z.record(z.string(), z.unknown()).optional().describe('Filter values by name, as this tool returns them, e.g. {"$region": "EMEA"}. The rest keep their defaults.'),
    }),
    level: "read",
    openWorld: true,
    run: async ({ dashboard: ref, filters }, { actor, signal }) => {
      const { dashboard, filtersFrom, pageErrors, ...view } = unwrap(await dashboards.viewDashboard(actor, ref, { filters, signal }));
      return {
        dashboard: dashboard.id,
        title: dashboard.title,
        description: dashboard.description,
        url: appUrl(dashboardPath(dashboard.grant.orgId, dashboard.appId, dashboard.id)),
        filters_from: filtersFrom,
        ...view,
        ...(pageErrors.length ? { errors_on_their_page: pageErrors } : {}),
      };
    },
  }),
  defineTool({
    name: "create_dashboard",
    title: "Create a dashboard",
    description:
      "Creates a live dashboard in an app, with its title and description. " +
      "The dashboard builder calls the connection's tools itself to explore the data, writes and checks the queries, and chooses the layout and filters: describe what to show, don't write it. " +
      "Takes a minute or two. Returns once the dashboard is saved, or says it's still building (then call get_build) or why it couldn't be built.",
    input: z.object({
      app: ids.app,
      title: dashboardTitleSchema.describe("The dashboard's title, shown above it and in the sidebar."),
      description: dashboardDescriptionSchema.min(1).describe("One sentence under the title: what the dashboard shows, over what period or data."),
      prompt: z
        .string()
        .trim()
        .min(1)
        .max(20_000)
        .describe(
          "What the user wants to see and who it's for, and the connection id and data to use. Leave the queries, date ranges and filters to the dashboard builder. " +
            "The builder sees only this prompt and the connection's data, not other dashboards: to change an existing dashboard, use edit_dashboard instead; to reuse parts of one, describe them here. " +
            "Leave out its title and description: OpenDashboards draws those above it.",
        ),
    }),
    level: "build",
    openWorld: true,
    run: ({ app, title, description, prompt }, call) => build({ kind: "create", appId: app, title, description, prompt }, call),
  }),
  defineTool({
    name: "edit_dashboard",
    title: "Edit a dashboard",
    description:
      "Changes what a dashboard shows, in place. Its title and description stay as they are: rename_dashboard changes those. " +
      "The dashboard builder calls the connection's tools itself and writes the queries. " +
      "Returns once the change is saved, or says it's still building (then call get_build) or why it couldn't be made.",
    input: z.object({ dashboard: ids.dashboard, prompt: z.string().trim().min(1).max(20_000).describe("What to change.") }),
    level: "build",
    openWorld: true,
    run: ({ dashboard, prompt }, call) => build({ kind: "edit", dashboard, prompt }, call),
  }),
  defineTool({
    name: "get_build",
    title: "Wait for a dashboard build",
    description: 'How a create_dashboard or edit_dashboard that answered "building" is going. Waits a while for it to finish; call it again if it\'s still building.',
    input: z.object({ build: z.uuid().describe("The build's id, from create_dashboard or edit_dashboard.") }),
    level: "read",
    run: async ({ build: id }, call) => {
      const until = Date.now() + (call.waitMs ?? 0);
      for (;;) {
        const state = await dashboards.getBuild(call.actor, id);
        if (!state) throw new ToolError("not_found", "There's no such build.");
        if (state.status !== "building" || Date.now() >= until || call.signal.aborted) return outcomeOf(state, call);
        await new Promise((resolve) => setTimeout(resolve, 2_000));
      }
    },
  }),
  defineTool({
    name: "rename_dashboard",
    title: "Rename a dashboard",
    description: "Changes a dashboard's title, the sentence under it, or both.",
    input: z.object({
      dashboard: ids.dashboard,
      title: dashboardTitleSchema.optional(),
      description: dashboardDescriptionSchema.optional().describe("An empty one clears it."),
    }),
    level: "build",
    run: async ({ dashboard, title, description }, { actor }) => {
      if (title === undefined && description === undefined) throw new ToolError("bad_args", "Give a new title, a new description, or both.");
      unwrap(await dashboards.updateDashboard(actor, dashboard, { ...(title !== undefined ? { title } : {}), ...(description !== undefined ? { description: description || null } : {}) }));
      return { dashboard, ...(title !== undefined ? { title } : {}), ...(description !== undefined ? { description } : {}) };
    },
  }),
  defineTool({
    name: "delete_dashboard",
    title: "Delete a dashboard",
    description: "Deletes a dashboard, permanently, for everyone. Use it only when the user asks to delete that dashboard.",
    input: z.object({ dashboard: ids.dashboard }),
    level: "manage",
    destructive: true,
    run: async ({ dashboard }, { actor }) => {
      unwrap(await dashboards.deleteDashboard(actor, dashboard));
      return { deleted: dashboard };
    },
  }),
];
