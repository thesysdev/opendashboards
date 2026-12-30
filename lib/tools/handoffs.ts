import "server-only";

import { z } from "zod";

import { getHandoffService } from "@/lib/handoffs";

import { defineTool } from "./define";
import { ToolError } from "./error";

export const handoffTools = [
  defineTool({
    name: "get_handoff",
    title: "Check what the user was asked to do",
    description:
      "How something you sent the user to do is going, by the `handoff` id a tool returned under `needs_user`: waiting, done (with the result, e.g. the new connection's id), cancelled or expired. " +
      "Check it when they say they're done, not in a loop.",
    input: z.object({ handoff: z.uuid().describe("The handoff's id.") }),
    level: "read",
    run: async ({ handoff: id }, { actor }) => {
      const handoff = await getHandoffService().get(actor.userId, id);
      if (!handoff || (actor.within && handoff.orgId !== actor.within)) throw new ToolError("not_found", "There's no such request.");
      return { handoff: id, status: handoff.status, ...(handoff.result ? { result: handoff.result } : {}) };
    },
  }),
];
