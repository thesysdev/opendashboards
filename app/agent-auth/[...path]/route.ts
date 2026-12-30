import { getAgentAuth } from "@/lib/agent-auth";
import { CORS, serveAgentAuth } from "@/lib/agent-auth/approve";

/** What an agent calls itself while signing in: registering, getting and ending tokens. Public: it has no session of ours. */
async function serve(request: Request) {
  const auth = getAgentAuth();
  return auth ? serveAgentAuth(auth, request) : new Response("Not found", { status: 404 });
}

export { serve as GET, serve as POST };
export const OPTIONS = () => new Response(null, { status: 204, headers: CORS });
