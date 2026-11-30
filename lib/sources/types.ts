import type { z } from "zod";

import type { ConnectionStatus } from "@/lib/db/schema";

/**
 * The contract every data source implements (PostHog, Postgres, …). A source
 * lives in lib/sources/<type>/ and owns everything type-specific: its
 * settings, its credential, how it's tested, how its errors read, and the
 * tools the agent and dashboards use. Generic code (the connection service,
 * the agent, dashboards) only ever goes through this interface.
 *
 * Split in two so browser code can describe connections without pulling in
 * drivers: the catalog is client-safe; the source adds the server parts.
 */

/** How a connection reads in lists and pickers. */
export type SourceDescription = {
  /** "PostHog · US Cloud", "Postgres". */
  source: string;
  /** For tight spaces: "PostHog US", "Postgres". */
  shortSource: string;
  /** "Project 12345", "analyst@db.example.com:5432/app". */
  detail: string;
  /** The two letters on the source tile. */
  tile: string;
};

/** Client-safe: what a source is and how its settings look. */
export interface SourceCatalog<
  Config extends Record<string, unknown> = Record<string, unknown>,
  Type extends string = string,
> {
  type: Type;
  /** "PostHog". */
  label: string;
  /** One line for the "Available sources" list. */
  blurb: string;
  tile: string;
  /** The settings that aren't secret, stored in data_connections.config. */
  configSchema: z.ZodType<Config>;
  describe(config: Config): SourceDescription;
}

/** Something a successful check found that doesn't stop the connection working. */
export type ConnectionWarning = "can_write";

/** A user-facing error for a form or a toast. `field` is a form field name. */
export type SourceError = { code: string; message: string; field?: string };

/** A saved connection, opened: settings plus the decrypted credential. Server only. */
export type OpenConnection<Config> = {
  id: string;
  name: string;
  config: Config;
  credential: string;
  /**
   * Replaces the stored credential (fresh OAuth tokens, say), one change at a
   * time per connection: `change` gets the credential as stored right now and
   * returns what to store. Absent for demo datasets, which have nothing to change.
   */
  updateCredential?: (change: (current: string) => Promise<{ credential: string; status?: "ok" | "invalid" }>) => Promise<string>;
};

/** Rows from a query, in the shape both the agent and dashboards read. */
export type QueryResult = {
  columns: string[];
  rows: Record<string, unknown>[];
  /** More rows matched than were returned. */
  truncated: boolean;
};

/** Who is calling a tool: the chat agent while exploring, or a dashboard on view. */
export type ToolCaller = "agent" | "dashboard";

/**
 * A tool a source offers. Its arguments never include who the user is or a
 * credential: the shared runner (lib/tools) resolves the `connection` id for
 * the signed-in user and hands `execute` an open connection.
 */
export interface SourceTool<Config, Args = Record<string, unknown>> {
  /** Globally unique, prefixed with the source type: "postgres_query". */
  name: string;
  description: string;
  /** The tool's own arguments, without `connection` (the runner adds it). */
  parameters: z.ZodType<Args>;
  /** An example result, so dashboard generation can bind components to its fields. */
  output: unknown;
  /** Which callers may use it. */
  callers: readonly ToolCaller[];
  execute(
    connection: OpenConnection<Config>,
    args: Args,
    options: { signal: AbortSignal; caller: ToolCaller },
  ): Promise<unknown>;
}

/**
 * Getting a connection's credential by signing in on another service's page
 * instead of pasting a key. The connection service runs the rest: who may
 * start one, keeping it (sealed) until the browser comes back, and saving
 * the credential as a new connection or a sign-in to one that exists.
 */
export interface SourceSignIn<Config> {
  /**
   * Starts one: the page to send the browser to, which comes back to
   * `callbackUrl`. `pending` is what finishing needs, kept sealed until then.
   */
  start(input: { config: Config; callbackUrl: string }): Promise<{ url: string; pending: string }>;
  /**
   * Finishes one when the browser comes back, with the callback's query
   * parameters: the credential to save, which the source's `test` then
   * checks. Throws SignInRefused (lib/sources/sign-in) when it didn't complete.
   */
  finish(input: { config: Config; pending: string; params: URLSearchParams }): Promise<string>;
  /**
   * Lets go of what a sign-in that never became a credential holds
   * elsewhere (e.g. an account made for it). Optional, best effort, like `release`.
   */
  discard?(pending: string): Promise<void>;
  /**
   * What a connection added this way carries in its settings to say it signs
   * in (an `oauth` marker), merged over the settings it's added with. Needed
   * by a source that also connects with a key: without it, its settings read
   * as a key connection.
   */
  marker?: Record<string, unknown>;
  /**
   * What the UI shows for a signed-in credential. Optional: without it, the
   * source's `credential.hint`. Needed when that one reads a key.
   */
  hint?(credential: string): string;
  /**
   * Whether this deployment is set up to sign in to the source. Optional:
   * without it, it is. When it isn't, a source that also connects with a key
   * offers only the key, and sign-ins to it are refused.
   */
  available?(): boolean;
}

/** Server: the catalog plus credential handling, checks, errors and tools. */
export interface ConnectionSource<Config extends Record<string, unknown> = Record<string, unknown>>
  extends SourceCatalog<Config> {
  credential: {
    /** The form field that holds it: "apiKey", "password". */
    field: string;
    schema: z.ZodType<string>;
    /** Binds the sealed secret to its use (KMS encryption context). */
    purpose: string;
    /** What the UI shows instead of it, e.g. "phx_…a1b2". */
    hint(credential: string): string;
  };
  /** Checks the connection works with this credential. Throws on failure. */
  test(config: Config, credential: string, signal?: AbortSignal): Promise<ConnectionWarning[]>;
  /**
   * Checks a saved connection still works ("Test again"). Optional: without
   * it, `test` runs with the stored credential. A source whose credential
   * renews itself (an OAuth sign-in) renews it here, as a query would.
   */
  retest?(connection: OpenConnection<Config>): Promise<ConnectionWarning[]>;
  /**
   * Lets go of what a credential holds elsewhere once its sign-in is deleted
   * here: signed out, replaced by a new sign-in, its connection removed, its
   * member gone from the workspace, or the workspace deleted. Optional: only a
   * source whose sign-ins live with another service (e.g. Composio) needs it.
   * Called only after the delete has committed, so best effort: a failure
   * (that service down, say) is logged, never shown, and leaves what it held
   * there. Deleting the rows themselves isn't best effort: that fails loudly.
   */
  release?(credential: string): Promise<void>;
  /** For a source connected by signing in rather than with a key. */
  signIn?: SourceSignIn<Config>;
  /**
   * Whether this deployment is set up to connect the source, e.g. Composio's
   * key and the source's auth config are set. Optional: without it, the source
   * is always available. One that isn't available isn't offered, and new
   * connections to it are refused.
   */
  available?(): boolean;
  /** Turns this source's failures into a user-facing error and the status to record. */
  toError(error: unknown): { error: SourceError; status: Exclude<ConnectionStatus, "ok"> } | null;
  // Each tool has its own argument type; the runner validates them with the tool's schema.
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  tools: readonly SourceTool<Config, any>[];
}
