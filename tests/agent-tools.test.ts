import { eq, sql } from "drizzle-orm";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";

import { createDatabase } from "@/lib/db";
import { apps, dashboards, dataConnections, handoffs, orgMembers, orgs } from "@/lib/db/schema";

import { TEST_DATABASE_URL } from "./global-setup";
import { seedTeam, seedWorkspaces } from "./orgs";

const { db, pool } = createDatabase(TEST_DATABASE_URL);

/** Stands in for OpenUI Cloud's streamed build: the messages it yields, in order. */
let messages: string[] = [];
/** Holds the build up after its first message, until it's called. */
let release: (() => void) | null = null;
let held: Promise<void> | null = null;
/** What Cloud is asked to run for a dashboard's queries. */
const execute = vi.fn(async (_call: { name: string; arguments: unknown }) => [{ n: 1 }]);
/** The workspace is over its plan. */
let paused = false;
const program = 'root = Dashboard([Section("All", [Kpis([Kpi("Orders", n[0].n, "number")])])])\nn = Query("postgres_query", {connection: "c", sql: "select 1 n"}, [{n: 0}])';

vi.mock("@/lib/db", async (original) => ({ ...(await original<typeof import("@/lib/db")>()), getDb: () => db }));
vi.mock("@/lib/analytics", () => ({ track: vi.fn(), identifyWorkspace: vi.fn() }));
vi.mock("@/lib/plans", () => ({ getPlans: () => null, getGate: () => async () => (paused ? { code: "plan_limit", message: "Over the plan." } : null) }));
vi.mock("@/lib/dashboards", async (original) => ({
  ...(await original<typeof import("@/lib/dashboards")>()),
  getDashboards: () => ({
    create: () =>
      (async function* () {
        for (const [index, message] of messages.entries()) {
          if (index > 0) await held;
          yield message;
        }
      })(),
    interpreter: { execute },
  }),
  shareDashboardsWithApp: async () => true,
  deleteAppDashboardsInCloud: async () => true,
  deleteDashboardsInCloud: async () => true,
  readDashboard: async () => ({ ok: true, title: "Orders", description: null, program }),
}));

const { chatTools } = await import("@/lib/agent/tools");
const { agentTools } = await import("@/lib/tools/registry");
const { finishConnectionHandoff, stepOf } = await import("@/lib/handoffs/run");
const { getHandoffService } = await import("@/lib/handoffs");
const { reportDashboardView } = await import("@/lib/capabilities/dashboards");

const line = (id: string) => `\n]]>openui:content?artifact_id=${id}&type=dashboard&name=Orders&version=1\n`;
const STARTED = `Started the dashboard "Orders".${line("art_1")}`;
const CREATED = `Created the dashboard "Orders".${line("art_1")}`;

let orgId: string;
let appId: string;
const connectionId = crypto.randomUUID();
const actorOf = (userId: string) => ({ userId, email: `${userId}@example.com` });

/** Calls a tool as an agent of this user's would, for its result or its error's code. */
async function call(userId: string, name: string, args: unknown = {}, { waitMs = null }: { waitMs?: number | null } = {}): Promise<Record<string, unknown>> {
  const tool = agentTools().find((candidate) => candidate.name === name)!;
  try {
    return (await tool.run(args, { actor: actorOf(userId), signal: new AbortController().signal, waitMs })) as Record<string, unknown>;
  } catch (error) {
    return { refused: (error as { code?: string }).code ?? String(error) };
  }
}

beforeEach(async () => {
  paused = false;
  held = null;
  messages = [STARTED, CREATED];
  execute.mockClear();
  await db.execute(sql`TRUNCATE ${apps}, ${dataConnections}, ${handoffs}, ${orgMembers}, ${orgs} CASCADE`);
  await seedWorkspaces(db, ["ann", "ed", "vi", "out"]);
  orgId = await seedTeam(db, "acme", { ann: "admin", ed: "editor", vi: "viewer" });
  [{ id: appId }] = await db.insert(apps).values({ userId: "ed", orgId, name: "Sales", teamAccess: "edit" }).returning({ id: apps.id });
  await db.insert(dataConnections).values({
    id: connectionId,
    name: "Shop",
    type: "postgres",
    userId: "ann",
    orgId,
    config: { type: "postgres", host: "db.example.com", port: 5432, database: "shop", user: "reader", sslMode: "verify-full" },
    secret: { v: 1, provider: "none" },
    credentialHint: "",
    status: "ok",
    lastCheckedAt: new Date(),
  });
});

afterAll(async () => {
  await pool.end();
});

describe("the tool list", () => {
  it("is the same one in the Build chat, which also reads skills with a tool", () => {
    expect(chatTools().map((tool) => tool.function.name)).toEqual(["read_skill", ...agentTools().map((tool) => tool.name)]);
  });

  it("names each tool once, with a title and a description", () => {
    const names = agentTools().map((tool) => tool.name);
    expect(new Set(names).size).toBe(names.length);
    for (const tool of agentTools()) {
      expect(tool.name).toMatch(/^[a-z][a-z0-9_]{1,63}$/);
      expect(tool.title.length, tool.name).toBeGreaterThan(3);
      expect(tool.description.length, tool.name).toBeGreaterThan(10);
      expect(tool.parameters).toMatchObject({ type: "object" });
    }
  });
});

describe("who may do what", () => {
  it("lets an editor explore data, but not a viewer or someone outside", async () => {
    const query = { connection: connectionId };
    expect(await call("vi", "postgres_tables", query)).toEqual({ refused: "forbidden" });
    expect(await call("out", "postgres_tables", query)).toEqual({ refused: "not_found" });
    // Past the check: it fails on the stand-in database instead.
    expect((await call("ed", "postgres_tables", query)).refused).toBe("host_not_found");
  });

  it("lets nobody build who can only view, and nobody while the workspace is over its plan", async () => {
    const build = { app: appId, title: "Orders", description: "By day.", prompt: "Orders by day" };
    expect(await call("vi", "create_dashboard", build)).toEqual({ refused: "forbidden" });
    expect(await call("out", "create_dashboard", build)).toEqual({ refused: "not_found" });
    paused = true;
    expect(await call("ed", "create_dashboard", build)).toEqual({ refused: "plan_limit" });
    expect(await call("ed", "postgres_tables", { connection: connectionId })).toEqual({ refused: "plan_limit" });
    expect(await db.select().from(dashboards)).toEqual([]);
  });

  it("deletes an app at once, for whoever may", async () => {
    expect(await call("ann", "delete_app", { app: appId })).toEqual({ refused: "forbidden" });
    expect(await call("ed", "delete_app", { app: appId })).toEqual({ deleted: appId });
    expect(await db.select().from(apps)).toEqual([]);
  });

  it("changes members at once, for admins only", async () => {
    const invite = { workspace: orgId, email: "new@example.com", role: "viewer" };
    expect(await call("ed", "invite_member", invite)).toEqual({ refused: "forbidden" });
    expect(await call("ann", "invite_member", invite)).toMatchObject({ email: "new@example.com", status: "invited" });
    expect(await call("ann", "change_member_role", { workspace: orgId, member: "vi", role: "editor" })).toEqual({ member: "vi", role: "editor" });
    expect(await call("ann", "remove_member", { workspace: orgId, member: "ed" })).toEqual({ removed: "ed" });
    expect(await call("ed", "get_workspace", { workspace: orgId })).toEqual({ refused: "not_found" });
  });

  it("deletes a workspace only by its exact name", async () => {
    expect((await call("ann", "delete_workspace", { workspace: orgId, name: "other" })).refused).toBeTruthy();
    expect(await call("ann", "delete_workspace", { workspace: orgId, name: "acme" })).toEqual({ deleted: orgId });
    expect(await db.select().from(orgs).where(eq(orgs.id, orgId))).toEqual([]);
  });
});

describe("what only the person can do", () => {
  const waiting = async (result: Record<string, unknown>) => (result.needs_user as { handoff: string }).handoff;

  it("sends them to connect a source, unless they couldn't", async () => {
    const id = await waiting(await call("ed", "connect_source", { workspace: orgId, source: "postgres" }));
    expect(await call("ed", "get_handoff", { handoff: id })).toEqual({ handoff: id, status: "waiting" });
    expect(await call("ann", "get_handoff", { handoff: id })).toEqual({ refused: "not_found" });
    expect(await call("vi", "connect_source", { workspace: orgId, source: "postgres" })).toEqual({ refused: "forbidden" });
    expect(await db.select().from(handoffs)).toHaveLength(1);
  });

  it("opens the form filled in with what the agent knew, or tells the agent what's wrong with it", async () => {
    const coinGecko = { workspace: orgId, source: "mcp", name: "CoinGecko", settings: { url: "https://mcp.example.com/mcp" }, auth: "none" };
    const id = await waiting(await call("ed", "connect_source", coinGecko));
    const step = await stepOf(actorOf("ed"), (await getHandoffService().get("ed", id))!);
    expect(step).toMatchObject({ ok: true, data: { prefill: { name: "CoinGecko", settings: { url: "https://mcp.example.com/mcp" }, auth: "none" } } });

    for (const settings of [{ url: "not an address" }, { url: "https://mcp.example.com/mcp", apiKey: "secret" }]) {
      expect(await call("ed", "connect_source", { ...coinGecko, settings })).toEqual({ refused: "bad_args" });
    }
    expect(await db.select().from(handoffs)).toHaveLength(1);
  });

  it("expires, but counts when it was opened in time and finished late", async () => {
    const id = await waiting(await call("ed", "connect_source", { workspace: orgId, source: "postgres" }));
    await db.update(handoffs).set({ expiresAt: new Date(Date.now() - 1000) });
    expect(await call("ed", "get_handoff", { handoff: id })).toMatchObject({ status: "expired" });
    expect((await finishConnectionHandoff(actorOf("ed"), id, connectionId)).ok).toBe(true);
    expect(await call("ed", "get_handoff", { handoff: id })).toMatchObject({ status: "done", result: { connection: connectionId } });
  });
});

describe("dashboards", () => {
  const build = () => ({ app: appId, title: "Orders", description: "By day.", prompt: "Orders by day" });

  it("records what it builds, and says where it is", async () => {
    const result = await call("ed", "create_dashboard", build());
    const [row] = await db.select().from(dashboards);
    expect(row).toMatchObject({ appId, artifactId: "art_1", title: "Orders", description: "By day.", userId: "ed" });
    expect(result).toMatchObject({ status: "ready", dashboard: row.id, title: "Orders" });
    expect(result.url).toContain(`/w/${orgId}/apps/${appId}/${row.id}`);
  });

  it("says why a build failed, before or after it had an id", async () => {
    messages = ["Couldn't start: the prompt is empty."];
    expect(await call("ed", "create_dashboard", build())).toEqual({ refused: "build_failed" });
    expect(await db.select().from(dashboards)).toEqual([]);
    messages = [STARTED, `Couldn't save the dashboard "Orders".${line("art_1")}`];
    expect(await call("ed", "create_dashboard", build())).toEqual({ refused: "build_failed" });
  });

  it("doesn't read a failure into a title", async () => {
    const named = (said: string) => `${said} the dashboard "Failed payments".${line("art_1")}`;
    messages = [named("Started"), named("Created")];
    expect(await call("ed", "create_dashboard", { ...build(), title: "Failed payments" })).toMatchObject({ status: "ready" });
  });

  it("answers building when it can't wait, and get_build tells the rest", async () => {
    held = new Promise((resolve) => (release = resolve));
    const started = await call("ed", "create_dashboard", build(), { waitMs: 50 });
    expect(started).toMatchObject({ status: "building" });
    expect(await call("ann", "get_build", { build: started.build })).toEqual({ refused: "not_found" });
    expect(await call("ed", "get_build", { build: started.build }, { waitMs: 0 })).toMatchObject({ status: "building" });
    release!();
    await vi.waitFor(async () => expect(await call("ed", "get_build", { build: started.build })).toMatchObject({ status: "ready", title: "Orders" }));
  });

  it("shows a dashboard with its data and the filters picked on the person's own page", async () => {
    const { dashboard } = (await call("ed", "create_dashboard", build())) as { dashboard: string };
    expect(await call("vi", "view_dashboard", { dashboard })).toMatchObject({ filters_from: "defaults", queries: [{ status: "ok", rows: 1 }], problems: [] });
    expect(execute).toHaveBeenCalledOnce();
    await reportDashboardView(actorOf("vi"), { dashboardId: dashboard, filters: { $region: "EMEA" }, errors: ["Bars: it broke"] });
    expect(await call("vi", "view_dashboard", { dashboard })).toMatchObject({ filters_from: "their page", errors_on_their_page: ["Bars: it broke"] });
    // Someone else's page is their own business.
    expect(await call("ed", "view_dashboard", { dashboard })).toMatchObject({ filters_from: "defaults" });
    expect(await call("out", "view_dashboard", { dashboard })).toEqual({ refused: "not_found" });
    // How it's made has the queries in it: not for someone who can only view.
    expect(await call("vi", "get_dashboard_definition", { dashboard })).toEqual({ refused: "forbidden" });
  });
});

describe("a build, followed by the Build chat", () => {
  /** Runs create_dashboard as the tool loop does, with the model's latest message holding the given calls. */
  function runCreate(toolCallIds = ["call_1"]) {
    const input = JSON.stringify({ app: appId, title: "Orders", description: "By day.", prompt: "Orders by day" });
    const tool = chatTools().find((candidate) => candidate.function.name === "create_dashboard")!;
    const sent: [string, string, string][] = [];
    const turn = {
      actor: actorOf("ed"),
      signal: new AbortController().signal,
      dashboards: [] as string[],
      onDashboardStarted: ({ toolCallId, response }: { toolCallId: string; response: string }) => sent.push(["started", toolCallId, response]),
      onDashboardFinished: ({ toolCallId, response }: { toolCallId: string; response: string }) => sent.push(["finished", toolCallId, response]),
    };
    const runner = {
      messages: [
        { role: "user", content: "Build it" },
        { role: "assistant", content: null, tool_calls: toolCallIds.map((id) => ({ id, type: "function", function: { name: "create_dashboard", arguments: input } })) },
      ],
    };
    const fn = tool.function as unknown as { parse: (raw: string) => unknown; function: (parsed: unknown, runner: unknown, turn: unknown) => Promise<unknown> };
    return { run: () => fn.function(fn.parse(input), runner, turn), sent, turn };
  }

  it("hands Cloud's responses to the page and a plain result to the model", async () => {
    const { run, sent, turn } = runCreate();
    await expect(run()).resolves.toMatchObject({ status: "ready" });
    expect(sent).toEqual([
      ["started", "call_1", STARTED],
      ["finished", "call_1", CREATED],
    ]);
    expect(turn.dashboards).toEqual(["art_1"]);
  });

  it("reports Cloud's own reason when the build never got an id", async () => {
    messages = ["Couldn't start: the prompt is empty."];
    const { run, sent } = runCreate();
    await expect(run()).resolves.toEqual({ error: { code: "build_failed", message: "Couldn't start: the prompt is empty." } });
    expect(sent).toEqual([]);
  });

  it("gives two identical calls in one round one id each", async () => {
    const { run, sent } = runCreate(["call_1", "call_2"]);
    await run();
    await run();
    expect(sent.filter(([event]) => event === "started").map(([, id]) => id)).toEqual(["call_1", "call_2"]);
  });
});
