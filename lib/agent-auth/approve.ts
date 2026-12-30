import "server-only";

import { verifyOAuthQueryParams } from "@better-auth/oauth-provider";
import { makeSignature } from "better-auth/crypto";
import { and, eq, lt } from "drizzle-orm";

import type { Database } from "@/lib/db";
import { agentAuthOauthClient, agentAuthSession, agentAuthUser } from "@/lib/db/schema";
import type { Level } from "@/lib/tools/define";

import { AGENT_AUTH_PATH, type AgentAuth } from ".";
import { createAgentConnections } from "./connections";

/*
 * Between our own sign-in and Better Auth's. The person is whoever our auth
 * provider says; Better Auth is told so with a session made here for one step
 * and never sent to the browser.
 */

/** Better Auth's own request headers for this person: a short session, in the cookie it reads. */
async function sessionHeaders(auth: AgentAuth, db: Database, userId: string): Promise<Headers> {
  const context = await auth.$context;
  const now = new Date();
  // Only the id is theirs: their email stays in our own table.
  await db.insert(agentAuthUser).values({ id: userId, name: "", email: `${userId}@users.invalid`.toLowerCase(), createdAt: now, updatedAt: now }).onConflictDoNothing();
  await db.delete(agentAuthSession).where(and(eq(agentAuthSession.userId, userId), lt(agentAuthSession.expiresAt, now)));
  const session = await context.internalAdapter.createSession(userId);
  const signed = encodeURIComponent(`${session.token}.${await makeSignature(session.token, context.secret)}`);
  return new Headers({ cookie: `${context.authCookies.sessionToken.name}=${signed}`, origin: new URL(context.baseURL).origin });
}

/**
 * An agent asking to be let in, for the person signed in here: Better Auth
 * checks the request and sends them to the approval page. Always the page,
 * even for an agent let in before: a program on their computer could claim to
 * be one that was.
 */
export async function startApproval(auth: AgentAuth, db: Database, userId: string, request: Request): Promise<Response> {
  const { baseURL } = await auth.$context;
  const url = new URL(`${baseURL}/oauth2/authorize`);
  url.search = new URL(request.url).search;
  url.searchParams.set("prompt", "consent");
  url.searchParams.delete("max_age");
  const response = await auth.handler(new Request(url, { headers: await sessionHeaders(auth, db, userId) }));
  const headers = new Headers(response.headers);
  headers.delete("set-cookie");
  return new Response(response.body, { status: response.status, headers });
}

export type ApprovalRequest = {
  clientId: string;
  /** What it calls itself: anyone can call themselves anything. */
  clientName: string;
  /** Whose address its identity is published at, when it is. */
  publisher: string | null;
  /** Where the person is sent afterwards. */
  returnsTo: string;
  /** This computer: a program running on it, not a website. */
  onThisDevice: boolean;
};

/** The signed request in the approval page's address, or null if it was changed, is too old or names no agent. */
export async function readApproval(auth: AgentAuth, db: Database, search: string): Promise<{ request: ApprovalRequest; query: string } | null> {
  const params = new URLSearchParams(search);
  const signed = new Set(["sig", "ba_param", ...params.getAll("ba_param")]);
  const query = new URLSearchParams([...params].filter(([key]) => signed.has(key)));
  if (!(await verifyOAuthQueryParams(query.toString(), (await auth.$context).secret))) return null;
  const clientId = query.get("client_id");
  const redirect = URL.parse(query.get("redirect_uri") ?? "");
  if (!clientId || !redirect) return null;
  const [client] = await db.select({ name: agentAuthOauthClient.name, disabled: agentAuthOauthClient.disabled }).from(agentAuthOauthClient).where(eq(agentAuthOauthClient.clientId, clientId));
  if (!client || client.disabled) return null;
  const web = redirect.protocol === "https:" || redirect.protocol === "http:";
  return {
    query: query.toString(),
    request: {
      clientId,
      clientName: nameOf(client.name),
      publisher: clientId.startsWith("https://") ? new URL(clientId).host : null,
      returnsTo: web ? redirect.host : redirect.href,
      onThisDevice: ["localhost", "127.0.0.1", "[::1]"].includes(redirect.hostname),
    },
  };
}

/** Its name as one short line: no control or direction-changing characters that could rewrite the page around it. */
const nameOf = (name: string | null) => name?.replace(/[\p{C}\s]+/gu, " ").trim().slice(0, 60) || "An unnamed agent";

/** The person's answer. Returns where to send them: back to the agent, with its code or a no. */
export async function answerApproval(
  auth: AgentAuth,
  db: Database,
  userId: string,
  search: string,
  answer: { level: Level; orgId: string | null } | null,
): Promise<{ url: string; clientName: string } | null> {
  const approval = await readApproval(auth, db, search);
  if (!approval) return null;
  const { clientId, clientName } = approval.request;
  const { url } = await auth.api.oauth2Consent({ body: { accept: answer !== null, oauth_query: approval.query }, headers: await sessionHeaders(auth, db, userId) });
  // Its code is only on its way once this returns, so no call can come before this is written.
  if (answer) await createAgentConnections({ db }).allow(userId, { clientId, clientName, ...answer });
  return { url, clientName };
}

/** What Better Auth serves without a person, by path under AGENT_AUTH_PATH. Everything else it can do stays closed. */
const OPEN: Record<string, string> = {
  "/jwks": "GET",
  "/oauth2/token": "POST",
  "/oauth2/register": "POST",
  "/oauth2/revoke": "POST",
  "/.well-known/oauth-authorization-server": "GET",
};

/** Agents on the web call from their own pages. Nothing here reads a cookie, so any page may. */
export const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, DELETE, OPTIONS",
  "Access-Control-Allow-Headers": "Authorization, Content-Type, Accept, DPoP, Last-Event-ID, Mcp-Session-Id, Mcp-Protocol-Version, Mcp-Method, Mcp-Name",
  "Access-Control-Expose-Headers": "WWW-Authenticate, Mcp-Session-Id, Mcp-Protocol-Version",
};

export function withCors(response: Response): Response {
  const headers = new Headers(response.headers);
  for (const [name, value] of Object.entries(CORS)) headers.set(name, value);
  return new Response(response.body, { status: response.status, headers });
}

/** Serves an agent's own requests: discovery, registering, tokens. */
export async function serveAgentAuth(auth: AgentAuth, request: Request): Promise<Response> {
  const url = new URL(request.url);
  const wellKnown = url.pathname.startsWith("/.well-known/");
  if (!wellKnown && OPEN[url.pathname.slice(AGENT_AUTH_PATH.length)] !== request.method) return new Response("Not found", { status: 404 });
  const headers = new Headers(request.headers);
  headers.delete("cookie");
  headers.delete("origin");
  headers.delete("referer");
  const { baseURL } = await auth.$context;
  return withCors(
    await auth.handler(
      new Request(new URL(url.pathname + url.search, baseURL), { method: request.method, headers, ...(request.method === "POST" ? { body: await request.text() } : {}) }),
    ),
  );
}
