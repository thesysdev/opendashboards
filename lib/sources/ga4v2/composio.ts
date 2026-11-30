import "server-only";

import { isRecord, type ComposioDeps } from "../composio/client";
import { runAs } from "../composio/shared";
import type { OpenConnection, QueryResult } from "../types";

import { reportBody, toFieldsResult, toReportResult, type FieldOptions, type Ga4Report, type MetadataResponse, type ReportResponse } from "../ga4/client";

import type { Ga4v2Config } from "./catalog";

/**
 * Google Analytics 4 signed in with Google, through Composio's Google
 * Analytics toolkit. The same reports as the legacy source's key: the request
 * is built and the response read by ../ga4/client.ts; only who sends it
 * differs. Read-only: only these two tools are ever called (each tagged
 * readOnlyHint by Composio), and Composio's auth config should grant only
 * analytics.readonly, so Google itself refuses any change.
 */

export const GA4_TOOLKIT = "google_analytics";

const TOOLS = {
  report: "GOOGLE_ANALYTICS_RUN_REPORT",
  metadata: "GOOGLE_ANALYTICS_GET_METADATA",
} as const;

/** Composio sends back Google's own response; anything else reads as empty. */
const asResponse = <T>(data: unknown): T => (isRecord(data) ? data : {}) as T;

/** Runs one report as the connection's sign-in and returns at most `maxRows` rows. */
export async function runSignedInReport(
  connection: OpenConnection<Ga4v2Config>,
  report: Ga4Report,
  maxRows: number,
  signal: AbortSignal,
  deps?: ComposioDeps,
): Promise<QueryResult & { notes: string[] }> {
  const data = await runAs(
    GA4_TOOLKIT,
    connection,
    TOOLS.report,
    { property: `properties/${connection.config.propertyId}`, ...reportBody(report, maxRows) },
    signal,
    deps,
  );
  const result = toReportResult(asResponse<ReportResponse>(data), maxRows);
  // Composio says so when it changed the request (dropped a dimension GA4 wouldn't take, say): the agent should know.
  const changed = isRecord(data) ? data.composio_execution_message : undefined;
  if (typeof changed === "string" && changed.trim()) result.notes.push(changed.trim().slice(0, 500));
  return result;
}

/** The property's dimensions and metrics, as the connection's sign-in. */
export async function listSignedInFields(
  connection: OpenConnection<Ga4v2Config>,
  options: FieldOptions,
  signal: AbortSignal,
  deps?: ComposioDeps,
): Promise<QueryResult> {
  const data = await runAs(GA4_TOOLKIT, connection, TOOLS.metadata, { name: `properties/${connection.config.propertyId}/metadata` }, signal, deps);
  return toFieldsResult(asResponse<MetadataResponse>(data), options);
}
