import "server-only";

import { z } from "zod";

import * as sharing from "@/lib/capabilities/sharing";

import { confirmWithUser } from "./confirm";
import { defineTool, ids, unwrap } from "./define";

const member = z.string().min(1).max(200).describe("The teammate's id, from get_app_sharing.");

export const sharingTools = [
  defineTool({
    name: "get_app_sharing",
    title: "See who an app is shared with",
    description: "Who can open an app: everyone in its workspace or not, teammates by name (with their ids), and guests from outside by email.",
    input: z.object({ app: ids.app }),
    level: "read",
    run: async ({ app }, { actor }) => {
      const { teamAccess, teammates, guests } = unwrap(await sharing.getSharing(actor, app));
      return {
        app,
        workspace_access: teamAccess,
        teammates: teammates.map(({ userId, email, role, access }) => ({ member: userId, email, role, access })),
        guests: guests.map(({ email }) => email),
      };
    },
  }),
  defineTool({
    name: "set_app_access",
    title: "Set who in the workspace can open an app",
    description: "Sets what everyone in the app's workspace gets: private (only its owner and people it's shared with by name), view, or edit.",
    input: z.object({ app: ids.app, access: z.enum(["private", "view", "edit"]) }),
    level: "manage",
    run: async ({ app, access }, { actor }) => {
      unwrap(await sharing.setAppAccess(actor, { id: app, teamAccess: access }));
      return { app, workspace_access: access };
    },
  }),
  defineTool({
    name: "share_app_with_member",
    title: "Share an app with a teammate",
    description: "Shares an app with one member of its workspace, or changes what they have.",
    input: z.object({ app: ids.app, member, access: z.enum(["view", "edit"]) }),
    level: "manage",
    run: async ({ app, member, access }, { actor }) => {
      unwrap(await sharing.shareAppWithMember(actor, { id: app, memberId: member, access }));
      return { app, member, access };
    },
  }),
  defineTool({
    name: "unshare_app_with_member",
    title: "Stop sharing an app with a teammate",
    description: "Takes back what one member was given by name. They may still open the app if the whole workspace can.",
    input: z.object({ app: ids.app, member }),
    level: "manage",
    destructive: true,
    run: async ({ app, member }, { actor }) => {
      unwrap(await sharing.unshareAppWithMember(actor, { id: app, memberId: member }));
      return { app, unshared: member };
    },
  }),
  defineTool({
    name: "invite_app_guest",
    title: "Ask to invite a guest to an app",
    description: "Asks the user to confirm letting someone outside the workspace view one app. Returns a link for them; the guest isn't let in until they confirm there.",
    input: z.object({ app: ids.app, email: z.email() }),
    level: "manage",
    run: ({ app, email }, call) => confirmWithUser(call, "invite_app_guest", { id: app, email }),
  }),
  defineTool({
    name: "remove_app_guest",
    title: "Remove a guest from an app",
    description: "Takes away a guest's access to an app.",
    input: z.object({ app: ids.app, email: z.email() }),
    level: "manage",
    destructive: true,
    run: async ({ app, email }, { actor }) => {
      unwrap(await sharing.removeAppGuest(actor, { id: app, email }));
      return { app, removed: email };
    },
  }),
];
