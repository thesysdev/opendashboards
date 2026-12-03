import "server-only";

import { isRecord, type ComposioDeps } from "../composio/client";
import { runAs } from "../composio/shared";
import type { OpenConnection, QueryResult } from "../types";

import { analyticsRequest, toAnalyticsResult, type SearchAnalyticsQuery, type SearchAnalyticsResponse } from "../searchconsole/client";

import type { SearchConsolev2Config } from "./catalog";

/**
 * Search Console signed in with Google, through Composio's Google Search
 * Console toolkit. The same queries as the legacy source's key: the request is
 * built and the response read by ../searchconsole/client.ts; only who sends it
 * differs.
 * Read-only: only this tool is ever called (tagged readOnlyHint by Composio),
 * and Composio's auth config should grant only webmasters.readonly, so Google
 * itself refuses any change.
 */

export const SEARCH_CONSOLE_TOOLKIT = "google_search_console";

const QUERY_TOOL = "GOOGLE_SEARCH_CONSOLE_SEARCH_ANALYTICS_QUERY";

/** Runs one Search Analytics query as the connection's sign-in and returns at most `maxRows` rows. */
export async function querySignedIn(
  connection: OpenConnection<SearchConsolev2Config>,
  query: SearchAnalyticsQuery,
  maxRows: number,
  signal: AbortSignal,
  deps?: ComposioDeps,
): Promise<QueryResult> {
  const request = analyticsRequest(query, maxRows);
  const data = await runAs(
    SEARCH_CONSOLE_TOOLKIT,
    connection,
    QUERY_TOOL,
    {
      site_url: connection.config.siteUrl,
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
