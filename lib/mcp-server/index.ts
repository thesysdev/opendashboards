import "server-only";

import { requireMcpAuth } from "@better-auth/mcp";
import { createMcpHandler, McpServer, type ServerContext, type StandardSchemaWithJSON } from "@modelcontextprotocol/server";
import { memorySkillFiles, SkillCatalog } from "@modelcontextprotocol/server/ext/skills";

import { type AgentAuth, mcpServerUrl } from "@/lib/agent-auth";
import { CORS, withCors } from "@/lib/agent-auth/approve";
import { createAgentConnections } from "@/lib/agent-auth/connections";
import { config } from "@/config";
import type { Actor } from "@/lib/capabilities/actor";
import { getDb } from "@/lib/db";
import { addLogContext, logError, withLogContext } from "@/lib/log";
import { listSkills } from "@/lib/skills";
import { sharedInstructions } from "@/lib/skills/instructions";
import { allows, type Level, type Tool } from "@/lib/tools/define";
import { ToolError } from "@/lib/tools/error";
import { agentTools } from "@/lib/tools/registry";

/*
 * The MCP server: the Build chat's tools and skills, for an agent of the
 * person's own. It adds nothing of its own: what a call may do is decided by
 * its capability, for the person the agent signed in as, and never more than
 * they let this agent do.
 */

/** Under the minute most clients give a call. A build that takes longer answers with its id. */
const WAIT_MS = 45_000;

const WHAT_IT_NEEDS: Record<Level, string> = { read: "look at", build: "build and change", manage: "manage" };

/** The tool's own JSON Schema, as written. Its arguments are checked where every surface's are, with one kind of error. */
const schemaOf = (tool: Tool): StandardSchemaWithJSON<unknown> => ({
  "~standard": { version: 1, vendor: "opendashboards", validate: (value) => ({ value }), jsonSchema: { input: () => tool.parameters, output: () => tool.parameters } },
});

async function call(tool: Tool, args: unknown, actor: Actor, level: Level, signal: AbortSignal) {
  addLogContext({ tool: tool.name });
  try {
    if (!allows(level, tool.level)) {
      throw new ToolError("not_allowed", `The user didn't let this agent ${WHAT_IT_NEEDS[tool.level]} things in OpenDashboards. They can change that by connecting it again and choosing more.`);
    }
    return { content: [{ type: "text" as const, text: JSON.stringify(await tool.run(args, { actor, signal, waitMs: WAIT_MS })) }] };
  } catch (error) {
    if (signal.aborted) throw error;
    if (!(error instanceof ToolError)) logError(`mcp.${tool.name}`, error);
    const told = error instanceof ToolError ? { code: error.code, message: error.message, ...error.help } : { code: "internal", message: "The tool failed unexpectedly." };
    return { content: [{ type: "text" as const, text: JSON.stringify({ error: told }) }], isError: true };
  }
}

let catalog: Promise<SkillCatalog> | undefined;

/** The skills as MCP's skills extension serves them: the same files the `read_skill` tool reads. */
const skillCatalog = () => (catalog ??= SkillCatalog.load(memorySkillFiles(Object.fromEntries(listSkills().map(({ name, file }) => [`${name}/SKILL.md`, file]))), { strict: true }));

/** A server for one request, acting for one person. */
export async function createServer(actor: Actor, level: Level): Promise<McpServer> {
  const server = new McpServer(
    { name: "opendashboards", title: "OpenDashboards", version: "1.0.0", websiteUrl: config().appOrigin },
    { instructions: sharedInstructions(), extensions: [await skillCatalog()] },
  );
  for (const tool of agentTools()) {
    server.registerTool(
      tool.name,
      { title: tool.title, description: tool.description, inputSchema: schemaOf(tool), annotations: { title: tool.title, ...tool.annotations } },
      (args: unknown, context: ServerContext) => call(tool, args, actor, level, context.mcpReq.signal),
    );
  }
  return server;
}

type Caller = { actor: Actor; level: Level };

const handler = createMcpHandler(({ authInfo }) => {
  const { actor, level } = authInfo?.extra as Caller;
  return createServer(actor, level);
}, { onerror: (error) => logError("mcp", error) });

/** Serves one MCP request: its token is checked first, then that the person still lets this agent in. */
export async function serveMcp(auth: AgentAuth, request: Request): Promise<Response> {
  if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: CORS });
  const resource = mcpServerUrl();
  const guarded = requireMcpAuth(
    auth,
    async (verified, claims) => {
      const { sub: userId, azp: clientId, iat } = claims as { sub?: string; azp?: string; iat?: number };
      const allowed = userId && clientId && iat ? await createAgentConnections({ db: getDb() }).authorize({ userId, clientId, issuedAt: iat }) : null;
      if (!allowed) return signInAgain(resource);
      const caller: Caller = { actor: { userId: userId!, email: allowed.email, within: allowed.orgId ?? undefined }, level: allowed.level };
      return withLogContext({ user: userId!, agent: clientId! }, () =>
        handler.fetch(verified, { authInfo: { token: "", clientId: clientId!, scopes: [], extra: caller } }),
      );
    },
    { resource },
  );
  return withCors(await guarded(request));
}

/** Tells an agent that was disconnected to start signing in again. */
function signInAgain(resource: string): Response {
  const { origin, pathname } = new URL(resource);
  return Response.json(
    { jsonrpc: "2.0", error: { code: -32000, message: "This agent was disconnected. Sign in again." }, id: null },
    { status: 401, headers: { "WWW-Authenticate": `Bearer error="invalid_token", resource_metadata="${origin}/.well-known/oauth-protected-resource${pathname}"` } },
  );
}
