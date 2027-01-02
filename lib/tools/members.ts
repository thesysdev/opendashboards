import "server-only";

import { z } from "zod";

import * as members from "@/lib/capabilities/members";

import { defineTool, ids, unwrap } from "./define";

const role = z.enum(["admin", "editor", "viewer"]).describe("viewer opens what's shared with them; editor also builds and connects data; admin also manages members and billing.");
const member = z.string().min(1).max(200).describe("The member's id, from get_workspace.");

export const memberTools = [
  defineTool({
    name: "invite_member",
    title: "Add a member",
    description: "Adds someone to a workspace by email: at once if they have an account, otherwise when they first sign in. To let someone outside view just one app, use invite_app_guest.",
    input: z.object({ workspace: ids.workspace, email: z.email(), role }),
    run: async ({ workspace, email, role }, { actor }) => {
      const { status } = unwrap(await members.inviteMember(actor, { orgId: workspace, email, role }), { orgId: workspace });
      return { email, role, status };
    },
  }),
  defineTool({
    name: "revoke_invite",
    title: "Revoke an invite",
    description: "Takes back a pending invite to a workspace, before that person has joined.",
    input: z.object({ workspace: ids.workspace, email: z.email() }),
    destructive: true,
    run: async ({ workspace, email }, { actor }) => {
      unwrap(await members.revokeInvite(actor, { orgId: workspace, email }));
      return { revoked: email };
    },
  }),
  defineTool({
    name: "change_member_role",
    title: "Change a member's role",
    description: "Gives a member of a workspace another role.",
    input: z.object({ workspace: ids.workspace, member, role }),
    run: async ({ workspace, member, role }, { actor }) => {
      unwrap(await members.changeMemberRole(actor, { orgId: workspace, userId: member, role }), { orgId: workspace });
      return { member, role };
    },
  }),
  defineTool({
    name: "remove_member",
    title: "Remove a member",
    description: "Removes a member from a workspace, and deletes the apps they own in it, permanently. Use it only when the user asks to remove that person.",
    input: z.object({ workspace: ids.workspace, member }),
    destructive: true,
    run: async ({ workspace, member }, { actor }) => {
      unwrap(await members.removeMember(actor, { orgId: workspace, userId: member }));
      return { removed: member };
    },
  }),
];
