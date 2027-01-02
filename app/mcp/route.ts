import { getAgentAuth } from "@/lib/agent-auth";
import { serveMcp } from "@/lib/mcp-server";

/** A build goes on after its call has answered. */
export const maxDuration = 300;

/** The MCP server agents connect to. Public: each request carries the agent's own token, checked in lib/mcp-server. */
async function serve(request: Request) {
  const auth = getAgentAuth();
  return auth ? serveMcp(auth, request) : new Response("Not found", { status: 404 });
}

export { serve as GET, serve as POST, serve as DELETE, serve as OPTIONS };
