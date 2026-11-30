import { and, eq, sql } from "drizzle-orm";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";

import { connectionKind } from "@/lib/connections/kind";
import { createConnectionService } from "@/lib/connections/service";
import { finishSignIn, startNewSignIn } from "@/lib/connections/sign-in";
import { createDatabase } from "@/lib/db";
import { apps, connectionSignIns, dataConnections, pendingSignIns } from "@/lib/db/schema";
import { plaintextSecretBox } from "@/lib/secrets/plaintext";
import { availableSources } from "@/lib/sources/available";
import { ComposioError, type ComposioDeps } from "@/lib/sources/composio/client";
import { ga4ConfigSchema, type Ga4Config } from "@/lib/sources/ga4/catalog";
import { ga4Deps, ga4Source } from "@/lib/sources/ga4/source";
import { GoogleApiError } from "@/lib/sources/google/api";
import { searchConsoleConfigSchema, type SearchConsoleConfig } from "@/lib/sources/searchconsole/catalog";
import { searchConsoleDeps, searchConsoleSource } from "@/lib/sources/searchconsole/source";
import type { ConnectionSource, OpenConnection } from "@/lib/sources/types";

import { TEST_DATABASE_URL } from "./global-setup";
import { seedWorkspaces, workspaceOf } from "./orgs";

/**
 * Google Analytics and Search Console, signed in with Google through Composio
 * as well as connected with a service account's key.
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
const signedInGa4: OpenConnection<Ga4Config> = { id: "c1", name: "GA", config: { propertyId: "424242", oauth: { provider: "composio" } }, credential };
const signedInSc: OpenConnection<SearchConsoleConfig> = { id: "c2", name: "SC", config: { siteUrl: "sc-domain:example.com", oauth: { provider: "composio" } }, credential };
const tool = <Config extends Record<string, unknown>>(source: ConnectionSource<Config>, name: string) => source.tools.find((candidate) => candidate.name === name)!;
const ok = (data: unknown) => ({ body: { successful: true, error: null, data } });

describe("connections saved with a key", () => {
  it("stay key connections: nothing marks them as a sign-in", () => {
    const ga4 = ga4ConfigSchema.parse({ propertyId: "properties/424242" });
    const sc = searchConsoleConfigSchema.parse({ siteUrl: "example.com" });
    expect(ga4).toEqual({ propertyId: "424242" });
    expect(sc).toEqual({ siteUrl: "sc-domain:example.com" });
    for (const config of [{ type: "ga4", ...ga4 }, { type: "searchconsole", ...sc }]) {
      expect(connectionKind({ config, sharing: "org", demoDataset: null })).toBe("key");
    }
  });

  it("still read their errors as Google's, and leave other sources' Composio errors alone", () => {
    expect(ga4Source.toError(new GoogleApiError("access_denied", "nope", undefined, "reader@p.iam.gserviceaccount.com"))).toMatchObject({
      status: "invalid",
      error: { code: "access_denied", field: "propertyId" },
    });
    expect(ga4Source.toError(new ComposioError("reauth_required", "gone", "googleads"))).toBeNull();
    expect(searchConsoleSource.toError(new ComposioError("reauth_required", "gone", "google_analytics"))).toBeNull();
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
    ga4Deps.composio = deps;
    const result = await tool(ga4Source, "ga4_report").execute(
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
    ga4Deps.composio = deps;
    const result = await tool(ga4Source, "ga4_fields").execute(signedInGa4, { kind: "metric" }, { signal, caller: "agent" });
    expect(result).toMatchObject({ rows: [{ kind: "metric", apiName: "sessions" }], truncated: false });
    expect(calls[0].path).toMatch(/GOOGLE_ANALYTICS_GET_METADATA$/);
    expect(calls[0].body?.arguments).toEqual({ name: "properties/424242/metadata" });
  });

  it("checks the account is this sign-in's, then that it can read the property typed in", async () => {
    let report: { body: unknown } = ok({ rows: [] });
    const { deps, calls } = fakeComposio((path) =>
      path.includes("/connected_accounts/") ? { body: { id: "ca_123", status: "ACTIVE", user_id: "od-user", toolkit: { slug: "google_analytics" } } } : report,
    );
    ga4Deps.composio = deps;
    const config = { propertyId: "424242", oauth: { provider: "composio" as const } };
    await expect(ga4Source.test(config, credential, signal)).resolves.toEqual([]);
    expect(calls.map((call) => call.path.split("/").pop())).toEqual(["ca_123", "GOOGLE_ANALYTICS_RUN_REPORT"]);

    // Google says no: the account can't see this property.
    report = { body: { successful: false, error: "403 PERMISSION_DENIED: User does not have sufficient permissions for this property.", data: {} } };
    const error = await ga4Source.test(config, credential, signal).catch((e: unknown) => e);
    expect(ga4Source.toError(error)).toMatchObject({ status: "invalid", error: { code: "access_denied", field: "propertyId" } });
  });

  it("refuses an account that's another toolkit's", async () => {
    const { deps } = fakeComposio(() => ({ body: { id: "ca_123", status: "ACTIVE", user_id: "od-user", toolkit: { slug: "googleads" } } }));
    ga4Deps.composio = deps;
    const error = await ga4Source.test({ propertyId: "424242", oauth: { provider: "composio" } }, credential, signal).catch((e: unknown) => e);
    expect(ga4Source.toError(error)).toMatchObject({ status: "invalid", error: { code: "reauth_required" } });
  });
});

describe("Search Console, signed in", () => {
  it("runs the query through Composio's read-only tool, always naming the dimensions, and reads Google's rows", async () => {
    const { deps, calls } = fakeComposio(() => ok({ rows: [{ clicks: 10, impressions: 200, ctr: 0.05, position: 3.2 }] }));
    searchConsoleDeps.composio = deps;
    const result = await tool(searchConsoleSource, "searchconsole_query").execute(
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
    expect(searchConsoleSource.toError(error)).toMatchObject({ status: "invalid", error: { code: "access_denied", field: "siteUrl" } });
  });
});

describe("signing in to Google Analytics", () => {
  const { db, pool } = createDatabase(TEST_DATABASE_URL);
  const service = createConnectionService({
    db,
    secrets: () => plaintextSecretBox,
    sources: (type) => (type === "searchconsole" ? searchConsoleSource : ga4Source) as unknown as ConnectionSource,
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
    ga4Deps.composio = composio.deps;
    await db.execute(sql`TRUNCATE ${apps}, ${dataConnections}, ${pendingSignIns} CASCADE`);
    await seedWorkspaces(db, ["alice"]);
  });

  afterAll(() => pool.end());

  it("saves a sign-in connection to the property typed in, marked as a sign-in whatever the form sent", async () => {
    const started = await startNewSignIn(alice, { type: "ga4", name: "Website", propertyId: "424242", sharing: "org" }, deps);
    expect(started).toEqual({ ok: true, data: { authorizationUrl: "https://connect.composio.dev/link/abc" } });
    const link = composio.calls.find((call) => call.path.endsWith("/connected_accounts/link"))!.body as { callback_url: string };

    const finished = await finishSignIn("alice", new URL(link.callback_url).pathname.split("/").pop()!, new URLSearchParams(), deps);
    if (!finished.ok) throw new Error(finished.error.code);
    const [row] = await db.select().from(dataConnections).where(eq(dataConnections.id, finished.data.id));
    expect(row).toMatchObject({ type: "ga4", sharing: "org", config: { type: "ga4", propertyId: "424242", oauth: { provider: "composio" } } });
    expect(connectionKind(row)).toBe("signInShared");
    // Described as the Composio account it runs as, not as a service account key.
    expect(row.credentialHint).toMatch(/^Composio ca_ne…/);
    const [signIn] = await db.select().from(connectionSignIns).where(and(eq(connectionSignIns.connectionId, row.id), eq(connectionSignIns.userId, "alice")));
    expect(signIn).toBeDefined();
    // Saving it ran the property check: a report on 424242.
    expect(composio.calls.some((call) => call.body?.arguments?.property === "properties/424242")).toBe(true);
  });

  it("can't be added with a key that pretends to be a sign-in", async () => {
    const created = await service.create(alice, { type: "ga4", name: "Website", propertyId: "424242", oauth: { provider: "composio" }, serviceAccountKey: "{}" });
    expect(created).toMatchObject({ ok: false, error: { code: "validation" } });
    expect(await db.select().from(dataConnections)).toEqual([]);
  });

  it("isn't offered, and can't be added, where Composio isn't set up for it", async () => {
    ga4Deps.composio = { ...composio.deps, authConfigId: "" };
    vi.stubEnv("COMPOSIO_GA4_AUTH_CONFIG_ID", "");
    try {
      expect(service.sourceOptions().map((option) => option.type)).not.toContain("ga4");
      // Refused before any Composio account is made.
      expect(await startNewSignIn(alice, { type: "ga4", name: "Website", propertyId: "424242" }, deps)).toMatchObject({ ok: false, error: { code: "not_configured" } });
      expect(await service.create(alice, { type: "ga4", name: "Website", propertyId: "424242", serviceAccountKey: "{}" })).toMatchObject({ ok: false, error: { code: "not_available" } });
      expect(composio.calls.filter((call) => call.path.endsWith("/connected_accounts/link"))).toEqual([]);
    } finally {
      vi.unstubAllEnvs();
    }
    ga4Deps.composio = composio.deps;
    expect(service.sourceOptions().map((option) => option.type)).toContain("ga4");
  });
});
