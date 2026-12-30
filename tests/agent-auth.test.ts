import { createHash, randomBytes } from "node:crypto";

import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { getTableColumns, sql } from "drizzle-orm";
import { getAuthTables } from "better-auth/db";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";

import { createDatabase } from "@/lib/db";
import { agentAuthOauthClient, agentAuthTables, agentAuthUser, agentConnections, apps, orgMembers, orgs, users } from "@/lib/db/schema";

import { TEST_DATABASE_URL } from "./global-setup";
import { seedTeam, seedWorkspaces } from "./orgs";

const { db, pool } = createDatabase(TEST_DATABASE_URL);
vi.mock("@/lib/db", async (original) => ({ ...(await original<typeof import("@/lib/db")>()), getDb: () => db }));
vi.mock("@/lib/analytics", () => ({ track: vi.fn(), identifyWorkspace: vi.fn() }));
vi.mock("@/lib/plans", () => ({ getPlans: () => null, getGate: () => async () => null }));

const { getAgentAuth, mcpServerUrl } = await import("@/lib/agent-auth");
const { answerApproval, readApproval, serveAgentAuth, startApproval } = await import("@/lib/agent-auth/approve");
const { createAgentConnections } = await import("@/lib/agent-auth/connections");
const { isPublicPath } = await import("@/lib/auth/public-paths");
const { serveMcp } = await import("@/lib/mcp-server");
const { agentTools } = await import("@/lib/tools/registry");
const { listSkills } = await import("@/lib/skills");

const auth = getAgentAuth()!;
const ORIGIN = new URL(mcpServerUrl()).origin;
const CALLBACK = "http://localhost:7777/callback";
let orgId: string;

const post = (path: string, body: Record<string, string>) =>
  serveAgentAuth(auth, new Request(`${ORIGIN}${path}`, { method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded", Origin: "https://elsewhere.example" }, body: new URLSearchParams(body) }));

async function register(extra: Record<string, unknown> = {}): Promise<string> {
  const response = await serveAgentAuth(
    auth,
    new Request(`${ORIGIN}/agent-auth/oauth2/register`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ client_name: "Test agent", redirect_uris: [CALLBACK], token_endpoint_auth_method: "none", grant_types: ["authorization_code", "refresh_token"], response_types: ["code"], ...extra }),
    }),
  );
  const body = await response.json();
  expect(response.status, JSON.stringify(body)).toBeLessThan(300);
  return body.client_id;
}

const verifier = randomBytes(32).toString("base64url");

/** Sends the person's browser to the approval page, and returns that page's address. */
async function ask(userId: string, clientId: string, extra: Record<string, string> = {}): Promise<URL> {
  const query = new URLSearchParams({
    response_type: "code",
    client_id: clientId,
    redirect_uri: CALLBACK,
    code_challenge: createHash("sha256").update(verifier).digest("base64url"),
    code_challenge_method: "S256",
    state: "xyz",
    scope: "opendashboards offline_access",
    resource: mcpServerUrl(),
    ...extra,
  });
  const response = await startApproval(auth, db, userId, new Request(`${ORIGIN}/agent-auth/oauth2/authorize?${query}`));
  expect(response.status).toBe(302);
  expect(response.headers.get("set-cookie")).toBeNull();
  return new URL(response.headers.get("location")!, ORIGIN);
}

type Answer = { level: "read" | "build" | "manage"; orgId: string | null };

async function connect(userId: string, clientId: string, answer: Answer) {
  const page = await ask(userId, clientId);
  const back = new URL((await answerApproval(auth, db, userId, page.search, answer))!.url);
  const response = await post("/agent-auth/oauth2/token", { grant_type: "authorization_code", client_id: clientId, code: back.searchParams.get("code")!, redirect_uri: CALLBACK, code_verifier: verifier, resource: mcpServerUrl() });
  const tokens = await response.json();
  expect(response.status, JSON.stringify(tokens)).toBe(200);
  return tokens as { access_token: string; refresh_token: string };
}

/** An MCP client of the 2025 protocol, as most agents still are, calling our server with a token. */
async function client(token: string) {
  const mcp = new Client({ name: "test", version: "1" });
  await mcp.connect(new StreamableHTTPClientTransport(new URL(mcpServerUrl()), { requestInit: { headers: { Authorization: `Bearer ${token}` } }, fetch: async (url, init) => serveMcp(auth, new Request(url, init as RequestInit)) }));
  return mcp;
}

const ping = (token: string | null) =>
  serveMcp(auth, new Request(mcpServerUrl(), { method: "POST", headers: { "Content-Type": "application/json", Accept: "application/json, text/event-stream", ...(token ? { Authorization: `Bearer ${token}` } : {}) }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }) }));

const resultOf = (result: unknown) => JSON.parse((result as { content: { text: string }[] }).content[0].text);

beforeEach(async () => {
  await db.execute(sql`TRUNCATE ${apps}, ${agentConnections}, ${agentAuthOauthClient}, ${agentAuthUser}, ${agentAuthTables.rateLimit}, ${orgMembers}, ${orgs}, ${users} CASCADE`);
  await seedWorkspaces(db, ["ed", "ann"]);
  await db.insert(users).values(["ed", "ann"].map((id) => ({ id, email: `${id}@example.com` }))).onConflictDoNothing();
  orgId = await seedTeam(db, "acme", { ed: "editor", ann: "admin" });
});

afterAll(async () => {
  await pool.end();
});

it("has the tables Better Auth expects", () => {
  const expected = getAuthTables(auth.options as Parameters<typeof getAuthTables>[0]);
  for (const [model, { fields }] of Object.entries(expected)) {
    const table = agentAuthTables[model as keyof typeof agentAuthTables];
    expect(table, model).toBeDefined();
    expect(Object.keys(getTableColumns(table)), model).toEqual(expect.arrayContaining(Object.keys(fields)));
  }
});

describe("finding out how to sign in", () => {
  it("starts from a 401 and leads to every address an agent needs, all public but approving", async () => {
    const refused = await ping(null);
    expect(refused.status).toBe(401);
    const resourceUrl = refused.headers.get("www-authenticate")!.match(/resource_metadata="([^"]+)"/)![1];
    expect(isPublicPath(new URL(resourceUrl).pathname)).toBe(true);
    const resource = await (await serveAgentAuth(auth, new Request(resourceUrl))).json();
    expect(resource).toMatchObject({ resource: mcpServerUrl(), authorization_servers: [`${ORIGIN}/agent-auth`], scopes_supported: ["opendashboards"] });

    const path = "/.well-known/oauth-authorization-server/agent-auth";
    expect(isPublicPath(path)).toBe(true);
    const server = await (await serveAgentAuth(auth, new Request(`${ORIGIN}${path}`))).json();
    expect(server).toMatchObject({ issuer: `${ORIGIN}/agent-auth`, code_challenge_methods_supported: ["S256"], client_id_metadata_document_supported: true });
    for (const endpoint of ["token_endpoint", "registration_endpoint", "revocation_endpoint", "jwks_uri"]) expect(isPublicPath(new URL(server[endpoint]).pathname), endpoint).toBe(true);
    expect(isPublicPath(new URL(server.authorization_endpoint).pathname)).toBe(false);
    expect(isPublicPath("/oauth/approve")).toBe(false);
  });

  it("serves nothing else of Better Auth's", async () => {
    for (const path of ["/agent-auth/sign-up/email", "/agent-auth/get-session", "/agent-auth/oauth2/consent", "/agent-auth/oauth2/authorize", "/agent-auth/token"]) {
      expect(isPublicPath(path), path).toBe(false);
      expect((await post(path, {})).status, path).toBe(404);
    }
  });
});

describe("approving", () => {
  it("asks every time, and shows who's asking and where they go back to", async () => {
    const clientId = await register();
    await connect("ed", clientId, { level: "read", orgId: null });
    const page = await ask("ed", clientId, { prompt: "none" });
    expect(page.pathname).toBe("/oauth/approve");
    expect(await readApproval(auth, db, page.search)).toMatchObject({ request: { clientName: "Test agent", publisher: null, returnsTo: "localhost:7777", onThisDevice: true } });
  });

  it("refuses a request that was changed on the way", async () => {
    const page = await ask("ed", await register());
    page.searchParams.set("redirect_uri", "https://evil.example/");
    expect(await readApproval(auth, db, page.search)).toBeNull();
    expect(await answerApproval(auth, db, "ed", page.search, { level: "manage", orgId: null })).toBeNull();
    expect(await db.select().from(agentConnections)).toEqual([]);
  });

  it("doesn't send anyone to an address the agent didn't register", async () => {
    const page = await ask("ed", await register(), { redirect_uri: "https://evil.example/" });
    expect(page.origin).toBe(ORIGIN);
    expect(await readApproval(auth, db, page.search)).toBeNull();
  });

  it("sends a no back to the agent, and lets nothing in", async () => {
    const page = await ask("ed", await register());
    const { url } = (await answerApproval(auth, db, "ed", page.search, null))!;
    expect(url).toContain(`${CALLBACK}?`);
    expect(new URL(url).searchParams.get("error")).toBe("access_denied");
    expect(await db.select().from(agentConnections)).toEqual([]);
  });

  it("shows a hostile name as one plain line", async () => {
    const page = await ask("ed", await register({ client_name: "Claude\n\u202E\u0007 (verified)" }));
    expect((await readApproval(auth, db, page.search))?.request.clientName).toBe("Claude (verified)");
  });
});

describe("an agent that was let in", () => {
  it("gets the same tools and skills as the Build chat", async () => {
    const { access_token } = await connect("ed", await register(), { level: "manage", orgId: null });
    const mcp = await client(access_token);
    expect(mcp.getInstructions()).toContain("read_skill");
    const { tools } = await mcp.listTools();
    expect(tools.map((tool) => tool.name).sort()).toEqual(agentTools().map((tool) => tool.name).sort());
    for (const tool of tools) {
      expect(tool.title, tool.name).toBeTruthy();
      expect(typeof tool.annotations?.readOnlyHint, tool.name).toBe("boolean");
      expect(tool.inputSchema.type).toBe("object");
    }
    // The skills, as files too.
    expect(mcp.getServerCapabilities()?.extensions).toHaveProperty("io.modelcontextprotocol/skills");
    const [skill] = listSkills();
    const read = await mcp.readResource({ uri: `skill://${skill.name}/SKILL.md` });
    expect((read.contents[0] as { text: string }).text).toBe(skill.file);
    expect(resultOf(await mcp.callTool({ name: "read_skill", arguments: { skill: skill.name } }))).toMatchObject({ skill: skill.name });
  });

  it("speaks the 2026-07-28 protocol, skills included", async () => {
    const { access_token } = await connect("ed", await register(), { level: "read", orgId: null });
    const send = async (method: string, params: Record<string, unknown> = {}) => {
      const name = (params.name ?? params.uri) as string | undefined;
      const response = await serveMcp(
        auth,
        new Request(mcpServerUrl(), {
          method: "POST",
          headers: { "Content-Type": "application/json", Accept: "application/json, text/event-stream", Authorization: `Bearer ${access_token}`, "Mcp-Protocol-Version": "2026-07-28", "Mcp-Method": method, ...(name ? { "Mcp-Name": name } : {}) },
          body: JSON.stringify({
            jsonrpc: "2.0",
            id: 1,
            method,
            params: { ...params, _meta: { "io.modelcontextprotocol/protocolVersion": "2026-07-28", "io.modelcontextprotocol/clientInfo": { name: "test", version: "1" }, "io.modelcontextprotocol/clientCapabilities": { extensions: { "io.modelcontextprotocol/skills": {} } } } },
          }),
        }),
      );
      const body = await response.json();
      expect(body.error, `${method}: ${JSON.stringify(body)}`).toBeUndefined();
      return body.result;
    };
    expect(await send("server/discover")).toMatchObject({ supportedVersions: expect.arrayContaining(["2026-07-28"]), instructions: expect.stringContaining("read_skill") });
    expect((await send("tools/list")).tools).toHaveLength(agentTools().length);
    const { skills } = await send("skills/list");
    expect(JSON.stringify(skills)).toContain("skill://build-dashboards/SKILL.md");
    expect(skills).toHaveLength(listSkills().length);
    expect(resultOf(await send("tools/call", { name: "list_workspaces", arguments: {} })).workspaces).toHaveLength(2);
  });

  it("works as the person, with its errors readable", async () => {
    const mcp = await client((await connect("ed", await register(), { level: "build", orgId: null })).access_token);
    expect(resultOf(await mcp.callTool({ name: "list_workspaces", arguments: {} })).workspaces).toHaveLength(2);
    const bad = await mcp.callTool({ name: "get_app", arguments: { app: "nope" } });
    expect(bad.isError).toBe(true);
    expect(resultOf(bad).error.code).toBe("bad_args");
  });

  it("does no more than it was let, and only where", async () => {
    const mcp = await client((await connect("ed", await register(), { level: "read", orgId })).access_token);
    expect(resultOf(await mcp.callTool({ name: "list_workspaces", arguments: {} })).workspaces).toHaveLength(1);
    const refused = await mcp.callTool({ name: "create_app", arguments: { workspace: orgId, name: "X", connections: [] } });
    expect(resultOf(refused).error.code).toBe("not_allowed");
    expect(await db.select().from(apps)).toEqual([]);
  });

  it("follows a changed answer at once", async () => {
    const clientId = await register();
    const { access_token } = await connect("ed", clientId, { level: "read", orgId: null });
    await createAgentConnections({ db }).allow("ed", { clientId, clientName: "Test agent", level: "build", orgId });
    const [app] = await db.insert(apps).values({ userId: "ed", orgId, name: "Old" }).returning({ id: apps.id });
    const renamed = await (await client(access_token)).callTool({ name: "rename_app", arguments: { app: app.id, name: "New" } });
    expect(renamed.isError, JSON.stringify(renamed.content)).toBeFalsy();
  });

  it("renews its sign-in", async () => {
    const clientId = await register();
    const { refresh_token } = await connect("ed", clientId, { level: "read", orgId: null });
    const response = await post("/agent-auth/oauth2/token", { grant_type: "refresh_token", client_id: clientId, refresh_token });
    expect(response.status).toBe(200);
    expect((await ping((await response.json()).access_token)).status).toBe(200);
  });

  it("is out the moment it's disconnected, and stays out", async () => {
    const clientId = await register();
    const { access_token, refresh_token } = await connect("ed", clientId, { level: "read", orgId: null });
    expect((await ping(access_token)).status).toBe(200);
    expect(await createAgentConnections({ db }).disconnect("ann", clientId)).toBe(false);
    expect((await ping(access_token)).status).toBe(200);

    expect(await createAgentConnections({ db }).disconnect("ed", clientId)).toBe(true);
    const refused = await ping(access_token);
    expect(refused.status).toBe(401);
    expect(refused.headers.get("www-authenticate")).toContain("resource_metadata=");
    expect((await post("/agent-auth/oauth2/token", { grant_type: "refresh_token", client_id: clientId, refresh_token })).status).toBeGreaterThanOrEqual(400);

    // Let in again later: a token from before doesn't come back to life.
    await new Promise((resolve) => setTimeout(resolve, 1100));
    const again = await connect("ed", clientId, { level: "read", orgId: null });
    expect((await ping(access_token)).status).toBe(401);
    expect((await ping(again.access_token)).status).toBe(200);
  });

  it("refuses a token that isn't ours", async () => {
    expect((await ping("nonsense")).status).toBe(401);
    const { access_token } = await connect("ed", await register(), { level: "read", orgId: null });
    expect((await ping(`${access_token.slice(0, -6)}AAAAAA`)).status).toBe(401);
  });
});
