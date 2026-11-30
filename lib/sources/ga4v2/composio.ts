import "server-only";

import { isRecord, type ComposioDeps } from "../composio/client";
import { runAs } from "../composio/shared";
import { reportBody, toFieldsResult, toReportResult, type FieldOptions, type Ga4Report, type MetadataResponse, type ReportResponse } from "../ga4/client";
import type { OpenConnection, QueryResult } from "../types";

/**
 * Google Analytics 4 signed in with Google, through Composio's Google
 * Analytics toolkit. The same reports as the legacy source's key: the request
 * is built and the response read by ../ga4/client.ts; only who sends it, and
 * that the property is the query's, differ. Read-only: only these tools are
 * ever called (each tagged readOnlyHint by Composio), and Composio's auth
 * config should grant only analytics.readonly, so Google itself refuses any
 * change.
 */

export const GA4_TOOLKIT = "google_analytics";

const TOOLS = {
  properties: "GOOGLE_ANALYTICS_LIST_ACCOUNT_SUMMARIES",
  report: "GOOGLE_ANALYTICS_RUN_REPORT",
  metadata: "GOOGLE_ANALYTICS_GET_METADATA",
} as const;

/** Composio sends back Google's own response; anything else reads as empty. */
const asResponse = <T>(data: unknown): T => (isRecord(data) ? data : {}) as T;
const records = (value: unknown): Record<string, unknown>[] => (Array.isArray(value) ? value.filter(isRecord) : []);
const text = (value: unknown): string | null => (typeof value === "string" && value ? value : null);

/** The property id Google takes in a resource name: "properties/123" or "123" → "123". */
export const propertyIdOf = (value: string) => value.trim().replace(/^properties\//, "");

/** Account summaries come up to 200 to a page; a few pages cover anyone. */
const PROPERTY_PAGES = 5;

/** The GA4 properties this sign-in can read, with their accounts. */
export async function listSignedInProperties(connection: OpenConnection<unknown>, signal: AbortSignal, deps?: ComposioDeps): Promise<QueryResult> {
  const rows: Record<string, unknown>[] = [];
  let pageToken: string | null = null;
  for (let page = 0; page < PROPERTY_PAGES; page++) {
    const data = await runAs(GA4_TOOLKIT, connection, TOOLS.properties, { pageSize: 200, ...(pageToken && { pageToken }) }, signal, deps);
    for (const account of records(isRecord(data) ? data.accountSummaries : undefined)) {
      for (const property of records(account.propertySummaries)) {
        const id = text(property.property);
        if (!id) continue;
        rows.push({ propertyId: propertyIdOf(id), name: text(property.displayName), account: text(account.displayName), type: text(property.propertyType) });
      }
    }
    pageToken = isRecord(data) ? text(data.nextPageToken) : null;
    if (!pageToken) break;
  }
  return { columns: ["propertyId", "name", "account", "type"], rows, truncated: pageToken !== null };
}

/** Runs one report on a property as the connection's sign-in and returns at most `maxRows` rows. */
export async function runSignedInReport(
  connection: OpenConnection<unknown>,
  propertyId: string,
  report: Ga4Report,
  maxRows: number,
  signal: AbortSignal,
  deps?: ComposioDeps,
): Promise<QueryResult & { notes: string[] }> {
  const data = await runAs(GA4_TOOLKIT, connection, TOOLS.report, { property: `properties/${propertyIdOf(propertyId)}`, ...reportBody(report, maxRows) }, signal, deps);
  const result = toReportResult(asResponse<ReportResponse>(data), maxRows);
  // Composio says so when it changed the request (dropped a dimension GA4 wouldn't take, say): the agent should know.
  const changed = isRecord(data) ? data.composio_execution_message : undefined;
  if (typeof changed === "string" && changed.trim()) result.notes.push(changed.trim().slice(0, 500));
  return result;
}

/** A property's dimensions and metrics, as the connection's sign-in. */
export async function listSignedInFields(
  connection: OpenConnection<unknown>,
  propertyId: string,
  options: FieldOptions,
  signal: AbortSignal,
  deps?: ComposioDeps,
): Promise<QueryResult> {
  const data = await runAs(GA4_TOOLKIT, connection, TOOLS.metadata, { name: `properties/${propertyIdOf(propertyId)}/metadata` }, signal, deps);
  return toFieldsResult(asResponse<MetadataResponse>(data), options);
}
