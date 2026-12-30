import "server-only";

import { OpenUIApiError } from "@openuidev/server";
import { waitUntil } from "@vercel/functions";
import { and, eq } from "drizzle-orm";

import { track } from "@/lib/analytics";
import { createBuildService, type BuildState } from "@/lib/builds/service";
import {
  artifactOf,
  deleteDashboard as deleteFromCloudAndApp,
  getDashboards,
  getDashboardService,
  readDashboard,
  shareDashboardsWithApp,
} from "@/lib/dashboards";
import { cloudIdentity } from "@/lib/dashboards/cloud";
import type { DashboardRef } from "@/lib/dashboards/service";
import { type DashboardView, viewProgram } from "@/lib/dashboards/view";
import { getDb } from "@/lib/db";
import { dashboardViews } from "@/lib/db/schema";
import { logError } from "@/lib/log";
import { appFacts } from "@/lib/orgs/access";
import { decide, refusal } from "@/lib/orgs/policy";

import { type Actor, buildingPaused, done, NO_APP, NO_DASHBOARD, type Outcome, reachesApp, refuse } from "./actor";

const CLOUD_FAILED = "OpenUI Cloud couldn't be reached. Try again.";

/** A dashboard by its own id or its OpenUI Cloud id, with what the actor may do in its app. */
export async function getDashboard(actor: Actor, ref: string): Promise<DashboardRef | null> {
  const found = await getDashboardService().find(actor.userId, ref);
  return found && (!actor.within || found.grant.orgId === actor.within) ? found : null;
}

/** An app's dashboards, in sidebar order. */
export async function listDashboards(actor: Actor, appId: string) {
  return (await reachesApp(actor, appId)) ? getDashboardService().list(actor.userId, appId) : [];
}

/** How a dashboard is made: its program in OpenUI Lang. For whoever can change it, as with Sources on the page. */
export async function getDashboardDefinition(actor: Actor, ref: string): Promise<Outcome<DashboardRef & { program: string }>> {
  const dashboard = await getDashboard(actor, ref);
  if (!dashboard) return refuse("not_found", NO_DASHBOARD);
  const reading = decide("app", "build", dashboard.grant.facts);
  if (!reading.allowed) return refusal(reading);
  const result = await readDashboard(actor.userId, dashboard.appId, dashboard.artifactId);
  if (result.ok) return done({ ...dashboard, program: result.program });
  return result.reason === "not_found" ? refuse("not_found", NO_DASHBOARD) : refuse("cloud_failed", CLOUD_FAILED);
}

/** What the page last reported for this person, if it was open just now. Older than this, they've likely moved on. */
const ON_SCREEN_MS = 30 * 60_000;

/** One look at a dashboard may run all its queries: the budget for the lot. */
const VIEW_TIMEOUT_MS = 90_000;

export type Viewed = DashboardView & {
  dashboard: DashboardRef;
  /** Whose filter values these are: given by the caller, on the person's own page now, or the dashboard's defaults. */
  filtersFrom: "given" | "their page" | "defaults";
  /** What went wrong drawing it in the person's browser. */
  pageErrors: string[];
};

/**
 * What the actor sees when they open a dashboard: every component with its
 * data filled in, the filters, and what failed or is empty. Runs the
 * dashboard's own queries as them, the way its page does.
 */
export async function viewDashboard(actor: Actor, ref: string, { filters, signal }: { filters?: Record<string, unknown>; signal?: AbortSignal } = {}): Promise<Outcome<Viewed>> {
  const dashboard = await getDashboard(actor, ref);
  if (!dashboard) return refuse("not_found", NO_DASHBOARD);
  const { grant, artifactId, appId } = dashboard;
  const [page] = await getDb()
    .select()
    .from(dashboardViews)
    .where(and(eq(dashboardViews.userId, actor.userId), eq(dashboardViews.dashboardId, dashboard.id)));
  const onScreen = page && Date.now() - page.seenAt.getTime() < ON_SCREEN_MS ? page : null;

  const read = await readDashboard(actor.userId, appId, artifactId);
  if (!read.ok) return read.reason === "not_found" ? refuse("not_found", NO_DASHBOARD) : refuse("cloud_failed", CLOUD_FAILED);

  const context = { ...cloudIdentity(actor.userId, grant), appId, orgId: grant.orgId };
  const view = await viewProgram({
    program: read.program,
    state: filters ?? onScreen?.filters,
    timeoutMs: VIEW_TIMEOUT_MS,
    run: (name, args) => getDashboards().interpreter.execute({ name, arguments: args, id: artifactId }, context, { signal, timeoutMs: VIEW_TIMEOUT_MS }),
  });
  return done({
    ...view,
    dashboard,
    filtersFrom: filters ? "given" : onScreen && Object.keys(onScreen.filters).length ? "their page" : "defaults",
    pageErrors: onScreen?.errors ?? [],
  });
}

/** Notes what a person's open page shows that only their browser knows, for `viewDashboard`. */
export async function reportDashboardView(actor: Actor, input: { dashboardId: string; filters: Record<string, unknown>; errors: string[] }): Promise<void> {
  const dashboard = await getDashboard(actor, input.dashboardId);
  if (!dashboard) return;
  const seen = { filters: input.filters, errors: input.errors, seenAt: new Date() };
  await getDb()
    .insert(dashboardViews)
    .values({ userId: actor.userId, dashboardId: dashboard.id, ...seen })
    .onConflictDoUpdate({ target: [dashboardViews.userId, dashboardViews.dashboardId], set: seen });
}

/** Renames a dashboard or changes its description. An empty description clears it. */
export async function updateDashboard(actor: Actor, ref: string, changes: { title?: string; description?: string | null }): Promise<Outcome> {
  const dashboard = await getDashboard(actor, ref);
  if (!dashboard) return refuse("not_found", NO_DASHBOARD);
  const renaming = decide("dashboard", "rename", dashboard.grant.facts);
  if (!renaming.allowed) return refusal(renaming);
  const paused = await buildingPaused(actor, dashboard.grant.orgId);
  if (paused) return paused;
  return (await getDashboardService().update(actor.userId, dashboard.appId, dashboard.id, changes)) ? done(undefined) : refuse("not_found", NO_DASHBOARD);
}

/** Deletes a dashboard, in OpenUI Cloud and then our record of it. */
export async function deleteDashboard(actor: Actor, ref: string): Promise<Outcome> {
  const dashboard = await getDashboard(actor, ref);
  if (!dashboard) return refuse("not_found", NO_DASHBOARD);
  const result = await deleteFromCloudAndApp(actor.userId, dashboard.appId, dashboard.artifactId);
  if (result.ok) return done(undefined);
  return result.reason === "not_found" ? refuse("not_found", NO_DASHBOARD) : refuse("cloud_failed", "OpenUI Cloud couldn't delete the dashboard. Try again.");
}

// ── Building ────────────────────────────────────────────────────────────────

export type BuildRequest = { kind: "create"; appId: string; title: string; description: string; prompt: string } | { kind: "edit"; dashboard: string; prompt: string };

export type BuildHooks = {
  /** Stops the build, as Stop in the Build chat does. Without it, it runs until it's done. */
  signal?: AbortSignal;
  /** OpenUI Cloud's first response, once the dashboard has an id, and its last, once it's saved or failed: for the page's renderer. */
  onStarted?: (response: string) => void;
  onFinished?: (response: string | null) => void;
};

/** Under a function's own limit (300 s), so the outcome is always recorded. */
const BUILD_TIMEOUT_MS = 280_000;

const builds = () => createBuildService({ db: getDb() });

/**
 * Creates or changes a dashboard: OpenUI Cloud's builder explores the data,
 * writes the queries and lays it out. Returns once it has started; `finished`
 * resolves when it's saved or failed, and `getBuild` tells the same to anyone
 * who asks later. It keeps running if whoever asked goes away.
 */
export async function startBuild(actor: Actor, request: BuildRequest, hooks: BuildHooks = {}): Promise<Outcome<{ build: string; finished: Promise<BuildState> }>> {
  const editing = request.kind === "edit" ? await getDashboard(actor, request.dashboard) : null;
  if (request.kind === "edit" && !editing) return refuse("not_found", NO_DASHBOARD);
  const appId = request.kind === "create" ? request.appId : editing!.appId;
  const app = (await reachesApp(actor, appId)) ? await appFacts(getDb(), actor.userId, appId) : null;
  if (!app) return refuse("not_found", NO_APP);
  const building = decide("app", "build", app.facts);
  if (!building.allowed) return refusal(building);
  const paused = await buildingPaused(actor, app.orgId);
  if (paused) return paused;

  const service = builds();
  const build = await service.start({ userId: actor.userId, appId, kind: request.kind, artifactId: editing?.artifactId ?? null });
  const signal = AbortSignal.any([AbortSignal.timeout(BUILD_TIMEOUT_MS), ...(hooks.signal ? [hooks.signal] : [])]);
  // Whoever builds here can change the app, so Cloud is told they hold its edit group.
  const context = { userId: actor.userId, appId, orgId: app.orgId, groupIds: cloudIdentity(actor.userId, { ...app, role: app.facts.role, access: app.facts.access!, guest: false, canChange: true }).groupIds };
  const messages =
    request.kind === "create"
      ? getDashboards().create({ title: request.title, prompt: request.prompt }, context, { stream: true, signal })
      : getDashboards().edit({ id: editing!.artifactId, prompt: request.prompt }, context, { stream: true, signal });

  const run = async (): Promise<BuildState> => {
    let last: string | null = null;
    let artifactId: string | null = null;
    try {
      for await (const message of messages) {
        if (!artifactId) {
          artifactId = artifactOf(message)?.id ?? null;
          if (artifactId) {
            await recordStarted(actor, app, request, artifactId);
            await service.started(build, artifactId);
            hooks.onStarted?.(message);
          }
        }
        last = message;
      }
      if (last === null) throw new Error("OpenUI Cloud's stream had no message");
      hooks.onFinished?.(last);
      const said = sentenceOf(last);
      // Failed before it had an id, or after: Cloud's own sentence says why.
      return await service.finish(build, artifactId && !saysFailed(said, request) ? { status: "ready" } : { status: "failed", error: said });
    } catch (error) {
      hooks.onFinished?.(last);
      const stopped = hooks.signal?.aborted;
      if (!stopped) logError("dashboards.build", error);
      const reason = stopped ? "The build was stopped." : signal.aborted ? "The build took too long and was stopped. Try a smaller dashboard, or build it in steps." : refusesUs(error) ? "OpenDashboards isn't set up to build dashboards right now: OpenUI Cloud refused its key. Trying again won't help until whoever runs OpenDashboards fixes it." : "OpenUI Cloud couldn't build the dashboard. Try again.";
      return service.finish(build, { status: "failed", error: error instanceof BuildError ? error.message : reason });
    }
  };
  const finished = run();
  // Kept alive after the response: an agent may only wait so long for one call.
  waitUntil(finished.catch((error) => logError("dashboards.build", error)));
  return done({ build, finished });
}

class BuildError extends Error {}

/** Cloud won't take our own key: nothing the person or their agent can do about it. */
const refusesUs = (error: unknown) => error instanceof OpenUIApiError && (error.status === 401 || error.status === 403);

/**
 * Records a new dashboard against the app with its title and description, and
 * shares it with the app's view and edit groups straight away, so whoever the
 * app lets in can open it the moment it exists. An edit records nothing: the
 * dashboard keeps its title.
 */
async function recordStarted(actor: Actor, app: { appId: string; orgId: string }, request: BuildRequest, artifactId: string) {
  if (request.kind === "create") {
    const { title, description } = request;
    const recorded = await getDashboardService().record(actor.userId, app.appId, { artifactId, title, description });
    if (!recorded) throw new BuildError(NO_APP);
    // Whether or not the app is shared yet: the groups only reach people our database lets in.
    // A failure doesn't fail the dashboard; changing anyone's access in Share shares it again.
    if (!(await shareDashboardsWithApp(app.appId, [artifactId]))) {
      logError("dashboards.shareCreated", new Error("A new dashboard wasn't shared with its app's groups"));
    }
  }
  track(actor.userId, request.kind === "create" ? "dashboard_created" : "dashboard_updated", { app_id: app.appId, dashboard_id: artifactId }, app.orgId);
}

/** Cloud's response without the line its renderer reads. */
const sentenceOf = (response: string) => response.split("]]>openui")[0].trim();

/** Cloud reports a build that started and then failed only in words. The dashboard's own title may contain any of them. */
const saysFailed = (said: string, request: BuildRequest) =>
  /\b(couldn['’]t|could not|failed|wasn['’]t|was not|not saved)\b/i.test(request.kind === "create" ? said.replaceAll(request.title, "") : said.replace(/"[^"]*"/g, ""));

/** How a build is going, for anyone who can open its app. */
export async function getBuild(actor: Actor, id: string): Promise<BuildState | null> {
  const build = await builds().get(id);
  return build && build.userId === actor.userId && (await reachesApp(actor, build.appId)) ? build : null;
}

