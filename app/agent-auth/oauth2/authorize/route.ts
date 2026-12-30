import { getAgentAuth } from "@/lib/agent-auth";
import { startApproval } from "@/lib/agent-auth/approve";
import { getDb } from "@/lib/db";
import { HttpError, route } from "@/lib/http";

/** Where an agent sends the person's browser. Needs them signed in, like any page. */
export const GET = route(async (request, user) => {
  const auth = getAgentAuth();
  if (!auth) throw new HttpError(404, "Not found");
  return startApproval(auth, getDb(), user.id, request);
});
