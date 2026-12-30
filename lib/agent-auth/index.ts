import "server-only";

import { cimd } from "@better-auth/cimd";
import { fetchClientMetadataResource } from "@better-auth/cimd/node";
import { mcp } from "@better-auth/mcp";
import { betterAuth } from "better-auth";
import { drizzleAdapter } from "better-auth/adapters/drizzle";
import { jwt } from "better-auth/plugins";

import { config, secrets } from "@/config";
import { getDb, type Database } from "@/lib/db";
import { agentAuthTables } from "@/lib/db/agent-auth-schema";
import { logError } from "@/lib/log";

/*
 * How agents sign in: OpenDashboards as an OAuth server for its own MCP
 * server, with Better Auth. It never signs people in: whoever our own auth
 * provider says is there approves an agent (./approve), whatever that provider
 * is. What an approved agent may do is ours too (./connections).
 */

export const AGENT_AUTH_PATH = "/agent-auth";
export const MCP_PATH = "/mcp";
export const APPROVE_PATH = "/oauth/approve";

/** The one thing an agent can ask for. How much it may do is the person's choice, not the agent's. */
export const SCOPE = "opendashboards";
const SCOPES = [SCOPE, "offline_access"];

export type AgentAuthSettings = { db: Database; origin: string; secret: string };

export function createAgentAuth({ db, origin, secret }: AgentAuthSettings) {
  return betterAuth({
    appName: "OpenDashboards",
    baseURL: origin,
    basePath: AGENT_AUTH_PATH,
    secret,
    database: drizzleAdapter(db, { provider: "pg", schema: agentAuthTables, transaction: true }),
    // Session tokens share the access tokens' key: only the OAuth endpoint hands any out.
    disabledPaths: ["/token"],
    // Made in ./approve for one step, never sent to a browser. Renewing one mid-step would start the request over.
    session: { expiresIn: 60 * 60, disableSessionRefresh: true },
    telemetry: { enabled: false },
    // Anyone may register a client, so it's limited wherever the request lands.
    rateLimit: { storage: "database" },
    onAPIError: { errorURL: `${origin}${APPROVE_PATH}` },
    logger: { level: "error", log: (_level, message, ...details) => logError("agent_auth", details.find((detail) => detail instanceof Error) ?? new Error(message)) },
    plugins: [
      jwt({ disableSettingJwtHeader: true }),
      mcp({
        resource: `${origin}${MCP_PATH}`,
        loginPage: APPROVE_PATH,
        consentPage: APPROVE_PATH,
        scopes: SCOPES,
        // For clients that don't publish who they are at a URL (CIMD) yet, and for local development, where we couldn't fetch it.
        allowDynamicClientRegistration: true,
        allowUnauthenticatedClientRegistration: true,
        clientRegistrationDefaultApplicationType: "infer",
        clientRegistrationDefaultScopes: SCOPES,
        // A hosted agent's servers get tokens for all of its people.
        rateLimit: { token: { window: 60, max: 300 } },
      }),
      cimd({ fetchClientMetadataResource, metadataProfile: "mcp-2026-07-28", metadataStaleIfError: "6h" }),
    ],
  });
}

export type AgentAuth = ReturnType<typeof createAgentAuth>;

let agentAuth: AgentAuth | undefined;

/** Null where it isn't set up (AGENT_AUTH_SECRET): agents can't connect then. */
export function getAgentAuth(): AgentAuth | null {
  const secret = secrets.agentAuthSecret();
  if (!secret) return null;
  agentAuth ??= createAgentAuth({ db: getDb(), origin: config().appOrigin, secret });
  return agentAuth;
}

/** The address people give their agent. */
export const mcpServerUrl = () => `${config().appOrigin}${MCP_PATH}`;
