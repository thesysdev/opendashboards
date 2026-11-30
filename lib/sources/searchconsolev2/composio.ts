import "server-only";

import { isRecord, type ComposioDeps } from "../composio/client";
import { runAs } from "../composio/shared";
import { analyticsRequest, toAnalyticsResult, type SearchAnalyticsQuery, type SearchAnalyticsResponse } from "../searchconsole/client";
import type { OpenConnection, QueryResult } from "../types";

/**
 * Search Console signed in with Google, through Composio's Google Search
 * Console toolkit. The same queries as the legacy source's key: the request is
 * built and the response read by ../searchconsole/client.ts; only who sends
 * it, and that the property is the query's, differ. Read-only: only these
 * tools are ever called (each tagged readOnlyHint by Composio), and Composio's
 * auth config should grant only webmasters.readonly, so Google itself refuses
 * any change.
 */

export const SEARCH_CONSOLE_TOOLKIT = "google_search_console";

const TOOLS = {
  sites: "GOOGLE_SEARCH_CONSOLE_LIST_SITES",
  query: "GOOGLE_SEARCH_CONSOLE_SEARCH_ANALYTICS_QUERY",
} as const;

/** The Search Console properties this sign-in can see, with its permission on each. */
export async function listSignedInSites(connection: OpenConnection<unknown>, signal: AbortSignal, deps?: ComposioDeps): Promise<QueryResult> {
  const data = await runAs(SEARCH_CONSOLE_TOOLKIT, connection, TOOLS.sites, {}, signal, deps);
  const entries = isRecord(data) && Array.isArray(data.siteEntry) ? data.siteEntry.filter(isRecord) : [];
  const rows = entries.map((entry) => ({ siteUrl: entry.siteUrl ?? null, permission: entry.permissionLevel ?? null }));
  return { columns: ["siteUrl", "permission"], rows, truncated: false };
}

/** Runs one Search Analytics query on a property as the connection's sign-in and returns at most `maxRows` rows. */
export async function querySignedIn(
  connection: OpenConnection<unknown>,
  siteUrl: string,
  query: SearchAnalyticsQuery,
  maxRows: number,
  signal: AbortSignal,
  deps?: ComposioDeps,
): Promise<QueryResult> {
  const request = analyticsRequest(query, maxRows);
  const data = await runAs(
    SEARCH_CONSOLE_TOOLKIT,
    connection,
    TOOLS.query,
    {
      site_url: siteUrl,
      start_date: request.startDate,
      end_date: request.endDate,
      // Always sent: the tool groups by query when none are.
      dimensions: request.dimensions,
      search_type: request.type,
      aggregation_type: request.aggregationType,
      data_state: request.dataState,
      dimension_filter_groups: request.dimensionFilterGroups,
      row_limit: request.rowLimit,
    },
    signal,
    deps,
  );
  // Composio sends back Google's own response; anything else reads as no rows.
  return toAnalyticsResult((isRecord(data) ? data : {}) as SearchAnalyticsResponse, request.dimensions, maxRows);
}
