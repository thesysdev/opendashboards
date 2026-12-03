import { and, eq, sql } from "drizzle-orm";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";

import { connectionKind } from "@/lib/connections/kind";
import { createConnectionService } from "@/lib/connections/service";
import { finishSignIn, startNewSignIn } from "@/lib/connections/sign-in";
import { createDatabase } from "@/lib/db";
import { apps, connectionSignIns, dataConnections, pendingSignIns } from "@/lib/db/schema";
import { plaintextSecretBox } from "@/lib/secrets/plaintext";
import { availableSources } from "@/lib/sources/available";
import { SOURCE_OPTIONS } from "@/lib/sources/catalog";
import { CATALOG_CATEGORIES, isLegacyConnector, POPULAR, searchCatalog } from "@/lib/sources/directory";
import { ComposioError, type ComposioDeps } from "@/lib/sources/composio/client";
import type { Ga4v2Config } from "@/lib/sources/ga4v2/catalog";
import { ga4v2Deps, ga4v2Source } from "@/lib/sources/ga4v2/source";
import type { GoogleBusinessConfig } from "@/lib/sources/googlebusiness/catalog";
import { googleBusinessDeps, googleBusinessSource, toKeywordRows } from "@/lib/sources/googlebusiness/source";
import type { SearchConsolev2Config } from "@/lib/sources/searchconsolev2/catalog";
import { searchConsolev2Deps, searchConsolev2Source } from "@/lib/sources/searchconsolev2/source";
import type { ConnectionSource, OpenConnection, QueryResult } from "@/lib/sources/types";

import { TEST_DATABASE_URL } from "./global-setup";
import { seedWorkspaces, workspaceOf } from "./orgs";

/**
 * Google Analytics and Search Console signed in with Google through Composio
 * (ga4v2, searchconsolev2), beside the legacy sources that take a service
 * account key (ga4, searchconsole).
 */

type Call = { path: string; method: string; body: { arguments?: Record<string, unknown>; version?: string; [key: string]: unknown } | undefined };

/** A fake Composio: records requests, answers from `respond`. */
function fakeComposio(respond: (path: string, init: RequestInit) => { status?: number; body: unknown }) {
  const calls: Call[] = [];
  const deps: ComposioDeps = {
    apiKey: "test-key",
    authConfigId: "ac_test",
    pollMs: 1,
    fetch: (async (input: string | URL | Request, init?: RequestInit) => {
      const url = new URL(String(input));
      calls.push({ path: url.pathname, method: init?.method ?? "GET", body: init?.body ? JSON.parse(String(init.body)) : undefined });
      const { status = 200, body } = respond(url.pathname, init ?? {});
      return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
    }) as typeof fetch,
  };
  return { deps, calls };
}

const credential = JSON.stringify({ composioUserId: "od-user", connectedAccountId: "ca_123" });
const signal = new AbortController().signal;
const signedInGa4: OpenConnection<Ga4v2Config> = { id: "c1", name: "GA", config: { propertyId: "424242", oauth: { provider: "composio" } }, credential };
const signedInSc: OpenConnection<SearchConsolev2Config> = { id: "c2", name: "SC", config: { siteUrl: "sc-domain:example.com", oauth: { provider: "composio" } }, credential };
const tool = <Config extends Record<string, unknown>>(source: ConnectionSource<Config>, name: string) => source.tools.find((candidate) => candidate.name === name)!;
const ok = (data: unknown) => ({ body: { successful: true, error: null, data } });

describe("the legacy sources", () => {
  it("are the last catalog category, apart from the sources that sign in, and can still be added", () => {
    const last = CATALOG_CATEGORIES[CATALOG_CATEGORIES.length - 1];
    expect(last).toMatchObject({ key: "legacy", label: "Legacy connectors" });
    expect(last.entries.map((entry) => entry.key)).toEqual(["ga4", "searchconsole"]);
    // Same names as v2: their blurb says how they connect, so search tells them apart.
    expect(searchCatalog("google analytics").map((entry) => [entry.key, entry.blurb])).toEqual([
      ["ga4v2", "GA4 traffic, engagement and conversions"],
      ["ga4", "With a Google Cloud service account key"],
    ]);
    // Not in the other categories or Popular, and onboarding leaves them out.
    const elsewhere = [...CATALOG_CATEGORIES.slice(0, -1).flatMap((category) => category.entries), ...POPULAR].map((entry) => entry.key);
    expect(elsewhere).toEqual(expect.arrayContaining(["ga4v2", "searchconsolev2"]));
    expect(elsewhere).not.toContain("ga4");
    expect(elsewhere).not.toContain("searchconsole");
    expect(SOURCE_OPTIONS.filter((option) => isLegacyConnector(option.key)).map((option) => option.type)).toEqual(["ga4", "searchconsole"]);
    // Still available, so a key connection can be added there, and the ones saved keep working.
    expect(availableSources()).toEqual(expect.arrayContaining(["ga4", "searchconsole"]));
  });

  it("keep their own tool names, which saved dashboards call: v2's are its own", () => {
    expect(ga4v2Source.tools.map((t) => t.name)).toEqual(["ga4v2_report", "ga4v2_fields"]);
    expect(searchConsolev2Source.tools.map((t) => t.name)).toEqual(["searchconsolev2_query"]);
    // The report points the agent at v2's own fields tool.
    expect(tool(ga4v2Source, "ga4v2_report").description).toContain("ga4v2_fields");
    expect(tool(ga4v2Source, "ga4v2_report").description).not.toMatch(/\bga4_fields\b/);
  });

  it("v2 leaves other sources' Composio errors alone", () => {
    expect(ga4v2Source.toError(new ComposioError("reauth_required", "gone", "googleads"))).toBeNull();
    expect(searchConsolev2Source.toError(new ComposioError("reauth_required", "gone", "google_analytics"))).toBeNull();
  });
});

describe("Google Analytics, signed in", () => {
  it("runs the report through Composio's read-only report tool, at its pinned version, and reads Google's response", async () => {
    const { deps, calls } = fakeComposio(() =>
      ok({
        dimensionHeaders: [{ name: "date" }],
        metricHeaders: [{ name: "sessions", type: "TYPE_INTEGER" }],
        rows: [{ dimensionValues: [{ value: "20261101" }], metricValues: [{ value: "1832" }] }],
        rowCount: 1,
        composio_execution_message: "Removed unsupported dimension: fooBar",
      }),
    );
    ga4v2Deps.composio = deps;
    const result = await tool(ga4v2Source, "ga4v2_report").execute(
      signedInGa4,
      { startDate: "7daysAgo", endDate: "yesterday", dimensions: ["date"], metrics: ["sessions"] },
      { signal, caller: "agent" },
    );
    expect(result).toEqual({
      columns: ["date", "sessions"],
      rows: [{ date: "2026-11-01", sessions: 1832 }],
      truncated: false,
      notes: ["Removed unsupported dimension: fooBar"],
    });
    expect(calls).toHaveLength(1);
    expect(calls[0].path).toMatch(/\/tools\/execute\/GOOGLE_ANALYTICS_RUN_REPORT$/);
    expect(calls[0].body).toMatchObject({
      connected_account_id: "ca_123",
      user_id: "od-user",
      version: "20261125_00",
      arguments: {
        property: "properties/424242",
        dateRanges: [{ startDate: "7daysAgo", endDate: "yesterday" }],
        dimensions: [{ name: "date" }],
        metrics: [{ name: "sessions" }],
        limit: 201,
      },
    });
  });

  it("lists the property's fields through Composio's metadata tool", async () => {
    const { deps, calls } = fakeComposio(() =>
      ok({ dimensions: [{ apiName: "country", uiName: "Country", category: "Geography" }], metrics: [{ apiName: "sessions", uiName: "Sessions", category: "Session" }] }),
    );
    ga4v2Deps.composio = deps;
    const result = await tool(ga4v2Source, "ga4v2_fields").execute(signedInGa4, { kind: "metric" }, { signal, caller: "agent" });
    expect(result).toMatchObject({ rows: [{ kind: "metric", apiName: "sessions" }], truncated: false });
    expect(calls[0].path).toMatch(/GOOGLE_ANALYTICS_GET_METADATA$/);
    expect(calls[0].body?.arguments).toEqual({ name: "properties/424242/metadata" });
  });

  it("checks the account is this sign-in's, then that it can read the property typed in", async () => {
    let report: { body: unknown } = ok({ rows: [] });
    const { deps, calls } = fakeComposio((path) =>
      path.includes("/connected_accounts/") ? { body: { id: "ca_123", status: "ACTIVE", user_id: "od-user", toolkit: { slug: "google_analytics" } } } : report,
    );
    ga4v2Deps.composio = deps;
    const config = { propertyId: "424242", oauth: { provider: "composio" as const } };
    await expect(ga4v2Source.test(config, credential, signal)).resolves.toEqual([]);
    expect(calls.map((call) => call.path.split("/").pop())).toEqual(["ca_123", "GOOGLE_ANALYTICS_RUN_REPORT"]);

    // Google says no: the account can't see this property.
    report = { body: { successful: false, error: "403 PERMISSION_DENIED: User does not have sufficient permissions for this property.", data: {} } };
    const error = await ga4v2Source.test(config, credential, signal).catch((e: unknown) => e);
    expect(ga4v2Source.toError(error)).toMatchObject({ status: "invalid", error: { code: "access_denied", field: "propertyId" } });
  });

  it("refuses an account that's another toolkit's", async () => {
    const { deps } = fakeComposio(() => ({ body: { id: "ca_123", status: "ACTIVE", user_id: "od-user", toolkit: { slug: "googleads" } } }));
    ga4v2Deps.composio = deps;
    const error = await ga4v2Source.test({ propertyId: "424242", oauth: { provider: "composio" } }, credential, signal).catch((e: unknown) => e);
    expect(ga4v2Source.toError(error)).toMatchObject({ status: "invalid", error: { code: "reauth_required" } });
  });
});

describe("Search Console, signed in", () => {
  it("runs the query through Composio's read-only tool, always naming the dimensions, and reads Google's rows", async () => {
    const { deps, calls } = fakeComposio(() => ok({ rows: [{ clicks: 10, impressions: 200, ctr: 0.05, position: 3.2 }] }));
    searchConsolev2Deps.composio = deps;
    const result = await tool(searchConsolev2Source, "searchconsolev2_query").execute(
      signedInSc,
      { startDate: "2026-11-01", endDate: "2026-11-07", filters: [{ dimension: "country", operator: "equals", expression: "ind" }] },
      { signal, caller: "dashboard" },
    );
    expect(result).toEqual({ columns: ["clicks", "impressions", "ctr", "position"], rows: [{ clicks: 10, impressions: 200, ctr: 0.05, position: 3.2 }], truncated: false });
    expect(calls[0].path).toMatch(/GOOGLE_SEARCH_CONSOLE_SEARCH_ANALYTICS_QUERY$/);
    expect(calls[0].body).toMatchObject({
      version: "20261116_00",
      arguments: {
        site_url: "sc-domain:example.com",
        start_date: "2026-11-01",
        end_date: "2026-11-07",
        // None means one total row: the tool would group by query if they were left out.
        dimensions: [],
        search_type: "web",
        aggregation_type: "auto",
        data_state: "final",
        dimension_filter_groups: [{ groupType: "and", filters: [{ dimension: "country", operator: "equals", expression: "ind" }] }],
      },
    });
  });

  it("names the property when Google won't let the account read it", () => {
    const error = new ComposioError("bad_request", "User does not have sufficient permission for site 'sc-domain:example.com'.", "google_search_console");
    expect(searchConsolev2Source.toError(error)).toMatchObject({ status: "invalid", error: { code: "access_denied", field: "siteUrl" } });
  });
});

describe("signing in to Google Analytics", () => {
  const { db, pool } = createDatabase(TEST_DATABASE_URL);
  const service = createConnectionService({
    db,
    secrets: () => plaintextSecretBox,
    sources: (type) => (type === "searchconsolev2" ? searchConsolev2Source : ga4v2Source) as unknown as ConnectionSource,
    // As the app has it: a source is offered where this deployment is set up for it.
    availableSources,
  });
  const deps = { service };
  const alice = workspaceOf("alice");
  const composio = fakeComposio((path, init) => {
    if (path.endsWith("/connected_accounts/link")) {
      return { status: 201, body: { redirect_url: "https://connect.composio.dev/link/abc", connected_account_id: "ca_new" } };
    }
    if (path.includes("/connected_accounts/")) {
      const userId = composio.calls.find((call) => call.path.endsWith("/connected_accounts/link"))?.body?.user_id;
      return init.method === "DELETE" ? { body: {} } : { body: { id: "ca_new", status: "ACTIVE", user_id: userId, toolkit: { slug: "google_analytics" } } };
    }
    return ok({ rows: [] });
  });

  beforeEach(async () => {
    composio.calls.length = 0;
    ga4v2Deps.composio = composio.deps;
    await db.execute(sql`TRUNCATE ${apps}, ${dataConnections}, ${pendingSignIns} CASCADE`);
    await seedWorkspaces(db, ["alice"]);
  });

  afterAll(() => pool.end());

  it("saves a sign-in connection to the property typed in", async () => {
    const started = await startNewSignIn(alice, { type: "ga4v2", name: "Website", propertyId: "424242", sharing: "org" }, deps);
    expect(started).toEqual({ ok: true, data: { authorizationUrl: "https://connect.composio.dev/link/abc" } });
    const link = composio.calls.find((call) => call.path.endsWith("/connected_accounts/link"))!.body as { callback_url: string };

    const finished = await finishSignIn("alice", new URL(link.callback_url).pathname.split("/").pop()!, new URLSearchParams(), deps);
    if (!finished.ok) throw new Error(finished.error.code);
    const [row] = await db.select().from(dataConnections).where(eq(dataConnections.id, finished.data.id));
    expect(row).toMatchObject({ type: "ga4v2", sharing: "org", config: { type: "ga4v2", propertyId: "424242", oauth: { provider: "composio" } } });
    expect(connectionKind(row)).toBe("signInShared");
    expect(row.credentialHint).toMatch(/^Composio ca_ne…/);
    const [signIn] = await db.select().from(connectionSignIns).where(and(eq(connectionSignIns.connectionId, row.id), eq(connectionSignIns.userId, "alice")));
    expect(signIn).toBeDefined();
    // Saving it ran the property check: a report on 424242.
    expect(composio.calls.some((call) => call.body?.arguments?.property === "properties/424242")).toBe(true);
  });

  it("can't be added with a key", async () => {
    const created = await service.create(alice, { type: "ga4v2", name: "Website", propertyId: "424242", signIn: "{}" });
    expect(created).toMatchObject({ ok: false, error: { code: "validation" } });
    expect(await db.select().from(dataConnections)).toEqual([]);
  });

  it("isn't offered, and can't be added, where Composio isn't set up for it", async () => {
    ga4v2Deps.composio = { ...composio.deps, authConfigId: "" };
    vi.stubEnv("COMPOSIO_GA4_AUTH_CONFIG_ID", "");
    try {
      expect(service.sourceOptions().map((option) => option.type)).not.toContain("ga4v2");
      // Refused before any Composio account is made.
      expect(await startNewSignIn(alice, { type: "ga4v2", name: "Website", propertyId: "424242" }, deps)).toMatchObject({ ok: false, error: { code: "not_configured" } });
      expect(composio.calls.filter((call) => call.path.endsWith("/connected_accounts/link"))).toEqual([]);
    } finally {
      vi.unstubAllEnvs();
    }
    ga4v2Deps.composio = composio.deps;
    expect(service.sourceOptions().map((option) => option.type)).toContain("ga4v2");
  });
});

describe("Google Business Profile", () => {
  const business: OpenConnection<GoogleBusinessConfig> = { id: "c3", name: "GBP", config: { oauth: { provider: "composio" } }, credential };
  const READ_ONLY = new Set([
    "GOOGLE_BUSINESS_PROFILE_GET_ACCOUNTS",
    "GOOGLE_BUSINESS_PROFILE_LIST_LOCATIONS",
    "GOOGLE_BUSINESS_PROFILE_GET_DAILY_METRICS",
    "GOOGLE_BUSINESS_PROFILE_GET_REVIEWS",
    "GOOGLE_BUSINESS_PROFILE_LIST_SEARCH_KEYWORD_IMPRESSIONS",
  ]);

  it("reads daily metrics as one row per day, a day Google left out of a metric being 0", async () => {
    const point = (day: number, value?: string) => ({ date: { year: 2026, month: 11, day }, ...(value !== undefined && { value }) });
    const { deps, calls } = fakeComposio(() =>
      ok({
        metric_time_series: [
          { daily_metric: "CALL_CLICKS", dated_values: [point(2, "4"), point(1)] },
          { daily_metric: "WEBSITE_CLICKS", dated_values: [point(1, "7"), point(2, "9")] },
        ],
      }),
    );
    googleBusinessDeps.composio = deps;
    const result = await tool(googleBusinessSource, "googlebusiness_metrics").execute(
      business,
      tool(googleBusinessSource, "googlebusiness_metrics").parameters.parse({ location: "1234", metrics: ["CALL_CLICKS", "WEBSITE_CLICKS"], startDate: "2026-11-01", endDate: "2026-11-02" }),
      { signal, caller: "dashboard" },
    );
    expect(result).toEqual({
      columns: ["date", "CALL_CLICKS", "WEBSITE_CLICKS"],
      rows: [
        { date: "2026-11-01", CALL_CLICKS: 0, WEBSITE_CLICKS: 7 },
        { date: "2026-11-02", CALL_CLICKS: 4, WEBSITE_CLICKS: 9 },
      ],
      truncated: false,
    });
    expect(calls[0].body).toMatchObject({
      version: "00000000_00",
      arguments: { location_name: "locations/1234", daily_metrics: ["CALL_CLICKS", "WEBSITE_CLICKS"], start_date: "2026-11-01", end_date: "2026-11-02" },
    });
  });

  it("reads reviews page by page up to the limit, with the location's rating and count", async () => {
    const review = (stars: string, replied: boolean) => ({
      create_time: "2026-11-02T10:00:00Z",
      star_rating: stars,
      comment: "Nice",
      reviewer: { display_name: "Asha" },
      ...(replied && { review_reply: { comment: "Thanks!", update_time: "2026-11-03T08:00:00Z" } }),
    });
    const pages = [
      { reviews: [review("FIVE", true), review("TWO", false)], has_more: true, next_cursor: "p2", average_rating: 4.4, total_review_count: 120 },
      { reviews: [review("FOUR", false)], has_more: true, next_cursor: "p3", average_rating: 4.4, total_review_count: 120 },
    ];
    const { deps, calls } = fakeComposio(() => ok(pages[Math.min(calls.length - 1, 1)]));
    googleBusinessDeps.composio = deps;
    const reviews = tool(googleBusinessSource, "googlebusiness_reviews");
    const result = await reviews.execute(business, reviews.parameters.parse({ location: "accounts/9/locations/1234", limit: 3 }), { signal, caller: "agent" });
    expect(result).toMatchObject({
      rows: [
        { starRating: 5, replied: true, replyTime: "2026-11-03T08:00:00Z", reviewer: "Asha" },
        { starRating: 2, replied: false, replyTime: null },
        { starRating: 4, replied: false },
      ],
      truncated: true,
      averageRating: 4.4,
      totalReviewCount: 120,
    });
    expect(calls.map((call) => call.body?.arguments)).toEqual([
      { location_name: "accounts/9/locations/1234", page_size: 3 },
      { location_name: "accounts/9/locations/1234", page_size: 1, cursor: "p2" },
    ]);
  });

  /** A fake Business Profile: two accounts, the second with a page of locations after the first, and one location in both. */
  const businessAccounts = () =>
    fakeComposio((path, init) => {
      const args = JSON.parse(String(init.body ?? "{}")).arguments ?? {};
      if (path.endsWith("/GOOGLE_BUSINESS_PROFILE_GET_ACCOUNTS")) return ok({ accounts: [{ name: "accounts/1" }, { name: "accounts/2" }], has_more: false });
      if (path.endsWith("/GOOGLE_BUSINESS_PROFILE_LIST_LOCATIONS")) {
        if (args.account_name === "accounts/1") return ok({ locations: [{ name: "locations/10", title: "Acme", storefront_address: { locality: "Pune" } }], has_more: false });
        return args.cursor
          ? ok({ locations: [{ name: "locations/30", title: "Acme Three" }], has_more: false })
          : ok({ locations: [{ name: "locations/10", title: "Acme" }, { name: "locations/20", title: "Acme Two" }], has_more: true, next_cursor: "c2" });
      }
      return ok({ reviews: [], average_rating: 4, total_review_count: 0 });
    });

  it("lists locations account by account, named with their account, each once", async () => {
    const { deps, calls } = businessAccounts();
    googleBusinessDeps.composio = deps;
    const locations = tool(googleBusinessSource, "googlebusiness_locations");
    const result = (await locations.execute(business, locations.parameters.parse({}), { signal, caller: "agent" })) as QueryResult;
    expect(result.rows).toEqual([
      { location: "accounts/1/locations/10", title: "Acme", storeCode: null, city: "Pune", website: null },
      { location: "accounts/2/locations/20", title: "Acme Two", storeCode: null, city: null, website: null },
      { location: "accounts/2/locations/30", title: "Acme Three", storeCode: null, city: null, website: null },
    ]);
    expect(result.truncated).toBe(false);
    expect(calls.map((call) => call.body?.arguments?.account_name ?? null)).toEqual([null, "accounts/1", "accounts/2", "accounts/2"]);
  });

  it("reads reviews as accounts/…/locations/…, finding the account when the location came without one", async () => {
    const { deps, calls } = businessAccounts();
    googleBusinessDeps.composio = deps;
    const reviews = tool(googleBusinessSource, "googlebusiness_reviews");
    await reviews.execute(business, reviews.parameters.parse({ location: "locations/30" }), { signal, caller: "agent" });
    expect(calls.at(-1)?.body?.arguments).toMatchObject({ location_name: "accounts/2/locations/30" });
    // One the sign-in doesn't manage is refused here, not sent to Google.
    await expect(reviews.execute(business, reviews.parameters.parse({ location: "99" }), { signal, caller: "agent" })).rejects.toThrow(/doesn't manage locations\/99/);
  });

  it("reads metrics and keywords for a location named with its account as locations/…, the name those APIs take", async () => {
    const { deps, calls } = fakeComposio(() => ok({}));
    googleBusinessDeps.composio = deps;
    const metrics = tool(googleBusinessSource, "googlebusiness_metrics");
    const keywords = tool(googleBusinessSource, "googlebusiness_keywords");
    await metrics.execute(business, metrics.parameters.parse({ location: "accounts/2/locations/30", metrics: ["CALL_CLICKS"], startDate: "2026-11-01", endDate: "2026-11-02" }), { signal, caller: "agent" });
    await keywords.execute(business, keywords.parameters.parse({ location: "accounts/2/locations/30", startMonth: "2026-09", endMonth: "2026-10" }), { signal, caller: "agent" });
    expect(calls.map((call) => call.body?.arguments?.location_name)).toEqual(["locations/30", "locations/30"]);
  });

  it("reads every page of search keywords and sorts them all before keeping the caller's rows", async () => {
    // The agent's limit is 200: 250 keywords over 3 pages, the most impressions on the last.
    const page = (from: number, count: number) =>
      Array.from({ length: count }, (_, i) => ({ search_keyword: `k${from + i}`, insights_value: { value: String(from + i) } }));
    const pages = [page(0, 100), page(100, 100), page(200, 50)];
    const { deps, calls } = fakeComposio(() => {
      const index = calls.length - 1;
      return ok({ search_keyword_counts: pages[index], has_more: index < 2, ...(index < 2 && { next_cursor: `c${index + 1}` }) });
    });
    googleBusinessDeps.composio = deps;
    const keywords = tool(googleBusinessSource, "googlebusiness_keywords");
    const result = (await keywords.execute(business, keywords.parameters.parse({ location: "30", startMonth: "2026-09", endMonth: "2026-10" }), {
      signal,
      caller: "agent",
    })) as QueryResult;
    expect(calls.map((call) => call.body?.arguments?.cursor ?? null)).toEqual([null, "c1", "c2"]);
    expect(result.rows).toHaveLength(200);
    expect(result.rows[0]).toEqual({ keyword: "k249", impressions: 249, below: null });
    expect(result.truncated).toBe(true);
  });

  it("warns in our logs when a sign-in has more accounts than are read", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      const { deps } = fakeComposio((path, init) => {
        const cursor = JSON.parse(String(init.body ?? "{}")).arguments?.cursor ?? "c0";
        if (path.endsWith("/GOOGLE_BUSINESS_PROFILE_GET_ACCOUNTS")) {
          const n = Number(cursor.slice(1));
          return ok({ accounts: Array.from({ length: 20 }, (_, i) => ({ name: `accounts/${n * 20 + i}` })), has_more: true, next_cursor: `c${n + 1}` });
        }
        return ok({ locations: [], has_more: false });
      });
      googleBusinessDeps.composio = deps;
      const locations = tool(googleBusinessSource, "googlebusiness_locations");
      await locations.execute(business, locations.parameters.parse({}), { signal, caller: "agent" });
      expect(warn).toHaveBeenCalledWith(expect.stringContaining("googlebusiness.accounts_capped"));
      expect(warn).toHaveBeenCalledWith(expect.stringContaining("accounts=200 limit=200"));
    } finally {
      warn.mockRestore();
    }
  });

  it("reads search keywords most impressions first, those under Google's threshold last", () => {
    expect(
      toKeywordRows({
        search_keyword_counts: [
          { search_keyword: "acme croissant", insights_value: { threshold: "15" } },
          { search_keyword: "bakery near me", insights_value: { value: "1840" } },
          { search_keyword: "acme bakery", insights_value: { value: "320" } },
        ],
      }),
    ).toEqual([
      { keyword: "bakery near me", impressions: 1840, below: null },
      { keyword: "acme bakery", impressions: 320, below: null },
      { keyword: "acme croissant", impressions: null, below: 15 },
    ]);
  });

  it("only ever calls Composio's read-only tools: the sign-in could also reply to reviews or edit the listing", async () => {
    const { deps, calls } = fakeComposio((path) =>
      path.includes("/connected_accounts/")
        ? { body: { id: "ca_123", status: "ACTIVE", user_id: "od-user", toolkit: { slug: "google_business_profile" } } }
        : path.endsWith("/GOOGLE_BUSINESS_PROFILE_GET_ACCOUNTS")
          ? ok({ accounts: [{ name: "accounts/9" }] })
          : path.endsWith("/GOOGLE_BUSINESS_PROFILE_LIST_LOCATIONS")
            ? ok({ locations: [{ name: "locations/1" }] })
            : ok({}),
    );
    googleBusinessDeps.composio = deps;
    const args: Record<string, unknown> = {
      googlebusiness_locations: {},
      googlebusiness_metrics: { location: "1", metrics: ["CALL_CLICKS"], startDate: "2026-11-01", endDate: "2026-11-02" },
      googlebusiness_reviews: { location: "1" },
      googlebusiness_keywords: { location: "1", startMonth: "2026-09", endMonth: "2026-10" },
    };
    for (const each of googleBusinessSource.tools) await each.execute(business, each.parameters.parse(args[each.name]), { signal, caller: "agent" });
    await googleBusinessSource.test({ oauth: { provider: "composio" } }, credential, signal);
    const slugs = calls.filter((call) => call.path.includes("/tools/execute/")).map((call) => call.path.split("/").pop()!);
    expect(new Set(slugs)).toEqual(READ_ONLY);
  });
});
