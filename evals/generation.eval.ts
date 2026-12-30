import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";

import pg from "pg";
import type { ChatCompletionMessageParam } from "openai/resources/chat/completions";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

/*
 * How good are the dashboards the Build agent makes? Runs the real agent loop and real OpenUI
 * Cloud builds (THESYS_API_KEY: this costs credits) over a small seeded shop, then opens every
 * dashboard as a viewer would and has a model score it. Compare two versions with the same LABEL
 * scheme: `EVAL_LABEL=before pnpm eval`, change something, `EVAL_LABEL=after pnpm eval`.
 */

vi.mock("@/lib/sources/postgres/client", () => import("./local-postgres"));
vi.mock("@/lib/analytics", () => ({ track: () => {}, identifyWorkspace: () => {}, identifyWorkspacePlan: () => {} }));

const { runTurn } = await import("./run-turn");
const { getGateway, model } = await import("@/lib/agent");
const { getDashboards, getDashboardService, getOpenUI, deleteDashboardsInCloud } = await import("@/lib/dashboards");
const { appGroups } = await import("@/lib/dashboards/cloud");
const { viewProgram } = await import("@/lib/dashboards/view");
const { getDb } = await import("@/lib/db");
const { apps, dataConnections, orgMembers, orgs, users } = await import("@/lib/db/schema");

const userId = "eval-user";
const connection = { id: crypto.randomUUID(), name: "Shop database", type: "postgres" };
let orgId: string;
const made: string[] = [];
const report: Record<string, unknown>[] = [];

/** Facts the judge checks against, from the seed. */
const FACTS =
  "The data is a shop: products, customers (region), orders (status paid, refunded or cancelled; cancelled orders were never charged), order_items. " +
  "Money is stored in integer cents, so amounts must be divided by 100 (a typical month has roughly 650 orders). Data covers about the last 13 months.";

beforeAll(async () => {
  execFileSync("node", ["scripts/db-reset.mjs"], { env: { ...process.env, DB_RESET_QUIET: "1" }, stdio: "inherit" });
  const data = new pg.Client({ connectionString: process.env.EVAL_DATABASE_URL });
  await data.connect();
  await data.query(readFileSync("evals/seed.sql", "utf8"));
  await data.end();

  const db = getDb();
  await db.insert(users).values({ id: userId, email: "eval@example.com" });
  [{ id: orgId }] = await db.insert(orgs).values({ name: "Eval", createdBy: userId }).returning({ id: orgs.id });
  await db.insert(orgMembers).values({ orgId, userId, role: "admin", addedBy: userId });
  await db.insert(dataConnections).values({
    ...connection,
    type: "postgres",
    userId,
    orgId,
    config: { type: "postgres", host: "db.example.com", port: 5432, database: "shop", user: "reader", sslMode: "verify-full" },
    secret: { v: 1, provider: "none" },
    credentialHint: "",
    status: "ok",
    lastCheckedAt: new Date(),
  });
});

afterAll(async () => {
  if (made.length) await deleteDashboardsInCloud(made);
  mkdirSync("evals/results", { recursive: true });
  const file = `evals/results/${process.env.EVAL_LABEL ?? "latest"}.json`;
  writeFileSync(file, JSON.stringify(report, null, 2));
  console.log(`Wrote ${file}`);
});

async function newApp(name: string) {
  const [{ id }] = await getDb().insert(apps).values({ userId, orgId, name }).returning({ id: apps.id });
  return id;
}

/** The dashboard as a viewer sees it. */
async function open(appId: string, artifactId: string) {
  const { content } = await getOpenUI().artifacts.get(artifactId);
  const context = { userId, appId, orgId, groupIds: [appGroups(appId).edit] };
  const view = await viewProgram({ program: content, run: (name, args) => getDashboards().interpreter.execute({ name, arguments: args, id: artifactId }, context, { timeoutMs: 60_000 }) });
  return { program: content, view };
}

const verdictShape = `{"answers": 1-5, "correct": 1-5, "design": 1-5, "problems": ["short"]}`;

async function judge(prompt: string, title: string, opened: Awaited<ReturnType<typeof open>>) {
  const response = await getGateway().chat.completions.create({
    model: model(),
    messages: [
      {
        role: "system",
        content:
          "You review live dashboards. Score 1 (unusable) to 5 (excellent): answers = shows what was asked, for the asked period and breakdowns; correct = the queries compute the right numbers from this data; design = clear hierarchy, fitting charts, useful filters. " +
          `Be strict and specific. ${FACTS} Reply with JSON only: ${verdictShape}`,
      },
      { role: "user", content: `Request: ${prompt}\nTitle: ${title}\n\nProgram:\n${opened.program}\n\nWhat it shows now:\n${JSON.stringify(opened.view).slice(0, 40_000)}` },
    ],
  });
  const text = response.choices[0]?.message.content ?? "";
  return JSON.parse(text.slice(text.indexOf("{"), text.lastIndexOf("}") + 1)) as { answers: number; correct: number; design: number; problems: string[] };
}

function summarize(added: ChatCompletionMessageParam[]) {
  const calls = added.flatMap((message) => (message.role === "assistant" ? (message.tool_calls ?? []) : [])).map((call) => (call.type === "function" ? call.function : { name: "?", arguments: "" }));
  const failures = added.filter((message) => message.role === "tool" && String(message.content).startsWith('{"error"')).map((message) => String(message.content).slice(0, 300));
  const last = added.at(-1);
  return {
    tools: calls.map((call) => call.name),
    buildPrompts: calls.filter((call) => /^(create|edit)_dashboard$/.test(call.name)).map((call) => call.arguments),
    failures,
    reply: last?.role === "assistant" ? String(last.content ?? "") : "",
  };
}

async function turn(name: string, appId: string, prompt: string, history?: ChatCompletionMessageParam[]) {
  const startedAt = Date.now();
  const result = await runTurn({ userId, orgId, appId, connection, prompt, history });
  made.push(...result.dashboards);
  const seconds = Math.round((Date.now() - startedAt) / 1000);
  const entry: Record<string, unknown> = { name, prompt, seconds, dashboards: result.dashboards.length, ...summarize(result.added) };
  report.push(entry);
  const artifactId = result.dashboards.at(-1);
  if (artifactId) {
    const opened = await open(appId, artifactId);
    const title = (await getDashboardService().list(userId, appId)).find((row) => row.artifactId === artifactId)?.title ?? "";
    const { components, queries, problems } = opened.view;
    Object.assign(entry, {
      title,
      components: components.length,
      broken: components.filter((component) => component.status !== "ok").map(({ id, type, status }) => `${type} ${id}: ${status}`),
      failedQueries: queries.filter((query) => query.status !== "ok").map(({ name: query, status, error }) => `${query}: ${status} ${error ?? ""}`),
      problems,
      scores: await judge(prompt, title, opened),
      program: opened.program,
    });
  }
  return { ...result, entry };
}

describe.concurrent("the Build agent", () => {
  it("builds an executive overview, then changes it", async () => {
    const appId = await newApp("Overview");
    const first = await turn("overview", appId, "An executive overview: revenue, orders, average order value and margin by month");
    expect(first.dashboards).toHaveLength(1);
    const second = await turn("overview-edit", appId, "Add a table of our top 10 customers by revenue to this dashboard", first.history);
    expect(second.dashboards).toEqual(first.dashboards);
  });

  it("breaks sales down by region and category", async () => {
    const result = await turn("region-category", await newApp("Regions"), "Sales by region and product category over the last 90 days");
    expect(result.dashboards).toHaveLength(1);
  });

  it("builds from a vague request", async () => {
    const result = await turn("vague", await newApp("Vague"), "How are refunds and cancellations hurting us?");
    expect(result.dashboards.length).toBeGreaterThan(0);
  });

  it("says so when the data can't answer", async () => {
    const result = await turn("unanswerable", await newApp("Security"), "Show failed login attempts by country");
    expect(result.dashboards).toHaveLength(0);
  });
});
