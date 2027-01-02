import { type ConnectionType, catalogFor } from "@/lib/sources/catalog";
import type { CatalogEntry } from "@/lib/sources/directory";
import { MCP_SERVICES } from "@/lib/sources/mcp/services";

import { connectionNameSchema } from "./schemas";

/** How an MCP server is connected to: signing in, with a key, or neither for a public one. */
export type ConnectWith = "oauth" | "key" | "none";

/** What an agent already knows about a source it asks someone to connect: its form opens filled in with it. Never a secret. */
export type Prefill = { name?: string; settings?: Record<string, string>; auth?: ConnectWith };

/** Each source's settings an agent may fill in, by their names in its form. Its password or key is never one. */
const SETTINGS: Record<ConnectionType, readonly string[]> = {
  postgres: ["host", "port", "database", "user", "sslMode"],
  mysql: ["host", "port", "database", "user", "sslMode"],
  clickhouse: ["host", "port", "database", "user", "sslMode"],
  bigquery: ["projectId", "location"],
  posthog: ["hostKind", "projectId"],
  ga4: ["propertyId"],
  ga4v2: ["propertyId"],
  searchconsole: ["siteUrl"],
  searchconsolev2: ["siteUrl"],
  googleads: [],
  metaads: [],
  googlebusiness: [],
  mcp: ["url", "headerName"],
};

/** A known MCP server's address is fixed: there's nothing to fill in but its name. */
export const settingsOf = (entry: CatalogEntry): readonly string[] => (entry.open.kind === "mcp" ? [] : SETTINGS[entry.open.source.type]);

/** How an MCP server may be connected to. Other sources have one way only. */
export function waysToConnect(entry: CatalogEntry): readonly ConnectWith[] {
  if (entry.open.kind === "mcp") return MCP_SERVICES[entry.open.service].auth;
  return entry.open.source.type === "mcp" ? ["oauth", "key", "none"] : [];
}

/** A key in an address, as `?api_key=…`: it would be stored and shown as if it weren't one. */
const SECRET_PARAM = /key|token|secret|passw|auth|sig/i;

/** What's wrong with it, checked by the form's own rules, or null. What's left out is the person's to fill in. */
export function prefillProblem(entry: CatalogEntry, { name, settings = {}, auth }: Prefill): string | null {
  const known = settingsOf(entry);
  const unknown = Object.keys(settings).find((key) => !known.includes(key));
  if (unknown) return `${entry.label} has no setting "${unknown}" to fill in${known.length ? `. It has: ${known.join(", ")}` : ""}. Passwords and keys are only ever typed by the user.`;
  const ways = waysToConnect(entry);
  if (auth && !ways.includes(auth)) return `${entry.label} can't be connected to that way.`;
  if (name !== undefined) {
    const checked = connectionNameSchema.safeParse(name);
    if (!checked.success) return `name: ${checked.error.issues[0].message}`;
  }
  if (settings.url && URL.canParse(settings.url) && [...new URL(settings.url).searchParams.keys()].some((key) => SECRET_PARAM.test(key))) {
    return "url: leave the key out of the address. The user types it on the page.";
  }
  if (entry.open.kind === "mcp" || known.length === 0) return null;
  const checked = catalogFor(entry.open.source.type).configSchema.safeParse(settings);
  // Settings that weren't given are missing, not wrong.
  const wrong = checked.error?.issues.find((issue) => String(issue.path[0]) in settings);
  return wrong ? `${String(wrong.path[0])}: ${wrong.message}` : null;
}
