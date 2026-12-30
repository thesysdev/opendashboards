import "server-only";

import { z } from "zod";

import * as members from "@/lib/capabilities/members";

import { confirmWithUser } from "./confirm";
import { defineTool, ids, unwrap } from "./define";

const role = z.enum(["admin", "editor", "viewer"]).describe("viewer opens what's shared with them; editor also builds and connects data; admin also manages members and billing.");
const member = z.string().min(1).max(200).describe("The member's id, from get_workspace.");

export const memberTools = [
  defineTool({
    name: "invite_member",
    title: "Ask to add a member",
    description: "Asks the user to confirm adding someone to a workspace by email. Returns a link for them; nobody is added until they confirm there. To let someone outside view just one app, use invite_app_guest.",
    input: z.object({ workspace: ids.workspace, email: z.email(), role }),
    level: "manage",
    run: ({ workspace, email, role }, call) => confirmWithUser(call, "invite_member", { orgId: workspace, email, role }),
  }),
  defineTool({
    name: "revoke_invite",
    title: "Revoke an invite",
    description: "Takes back a pending invite to a workspace, before that person has joined.",
    input: z.object({ workspace: ids.workspace, email: z.email() }),
    level: "manage",
    destructive: true,
    run: async ({ workspace, email }, { actor }) => {
      unwrap(await members.revokeInvite(actor, { orgId: workspace, email }));
      return { revoked: email };
    },
  }),
  defineTool({
    name: "change_member_role",
    title: "Ask to change a member's role",
    description: "Asks the user to confirm giving a member another role. Returns a link for them; nothing changes until they confirm there.",
    input: z.object({ workspace: ids.workspace, member, role }),
    level: "manage",
    run: ({ workspace, member, role }, call) => confirmWithUser(call, "change_member_role", { orgId: workspace, userId: member, role }),
  }),
  defineTool({
    name: "remove_member",
    title: "Ask to remove a member",
    description: "Asks the user to confirm removing a member, which deletes the apps that member owns in the workspace. Returns a link for them; nothing changes until they confirm there.",
    input: z.object({ workspace: ids.workspace, member }),
    level: "manage",
    run: ({ workspace, member }, call) => confirmWithUser(call, "remove_member", { orgId: workspace, userId: member }),
  }),
];
