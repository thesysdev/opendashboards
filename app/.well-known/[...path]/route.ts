import { getAgentAuth } from "@/lib/agent-auth";
import { CORS, serveAgentAuth } from "@/lib/agent-auth/approve";

/** Where an agent learns how to sign in (RFC 9728, RFC 8414). Public, like the rest of its own requests. */
async function serve(request: Request) {
  const auth = getAgentAuth();
  return auth ? serveAgentAuth(auth, request) : new Response("Not found", { status: 404 });
}

export { serve as GET };
export const OPTIONS = () => new Response(null, { status: 204, headers: CORS });
