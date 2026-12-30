import "server-only";

import { z } from "zod";

import { workspacePath } from "@/lib/apps/paths";
import { NO_WORKSPACE, refuse } from "@/lib/capabilities/actor";
import * as workspaces from "@/lib/capabilities/workspaces";

import { confirmWithUser } from "./confirm";
import { appUrl, defineTool, ids, unwrap } from "./define";

export const workspaceTools = [
  defineTool({
    name: "list_workspaces",
    title: "List workspaces",
    description: "The workspaces the user is in, with their role in each. Apps, connections and members belong to a workspace, so start here if you don't know its id.",
    input: z.object({}),
    level: "read",
    run: async (_args, { actor }) => ({
      workspaces: (await workspaces.listWorkspaces(actor)).map(({ id, name, role }) => ({ workspace: id, name, role, url: appUrl(workspacePath(id)) })),
    }),
  }),
  defineTool({
    name: "get_workspace",
    title: "Get a workspace",
    description: "A workspace's members, their roles and pending invites.",
    input: z.object({ workspace: ids.workspace }),
    level: "read",
    run: async ({ workspace: id }, { actor }) => {
      const found = await workspaces.getWorkspace(actor, id);
      const workspace = unwrap(found ? { ok: true, data: found } : refuse("not_found", NO_WORKSPACE));
      return {
        workspace: id,
        name: workspace.name,
        your_role: workspace.role,
        members: workspace.members.map(({ userId, email, role, you, appCount }) => ({ member: userId, email, role, ...(you ? { you } : {}), apps_owned: appCount })),
        pending_invites: workspace.invites.map(({ email, role }) => ({ email, role })),
      };
    },
  }),
  defineTool({
    name: "create_workspace",
    title: "Create a workspace",
    description: "Creates a workspace, with the user as its admin. Only when they ask for one: apps go in the workspace they already have.",
    input: z.object({ name: z.string().describe("Its name, up to 60 characters.") }),
    level: "manage",
    run: async ({ name }, { actor }) => {
      const result = await workspaces.createWorkspace(actor, { name });
      // The one limit that isn't a workspace's own: a second workspace is bought from the workspace menu.
      const { id } = unwrap(result);
      return { workspace: id, name, url: appUrl(workspacePath(id)) };
    },
  }),
  defineTool({
    name: "rename_workspace",
    title: "Rename a workspace",
    description: "Renames a workspace. Admins only.",
    input: z.object({ workspace: ids.workspace, name: z.string().describe("The new name, up to 60 characters.") }),
    level: "manage",
    run: async ({ workspace, name }, { actor }) => {
      unwrap(await workspaces.renameWorkspace(actor, { orgId: workspace, name }));
      return { workspace, name };
    },
  }),
  defineTool({
    name: "leave_workspace",
    title: "Ask to leave a workspace",
    description: "Asks the user to confirm leaving a workspace, which deletes the apps they own in it. Returns a link for them; nothing happens until they confirm there.",
    input: z.object({ workspace: ids.workspace }),
    level: "manage",
    run: ({ workspace }, call) => confirmWithUser(call, "leave_workspace", { orgId: workspace }),
  }),
  defineTool({
    name: "delete_workspace",
    title: "Ask to delete a workspace",
    description: "Asks the user to confirm deleting a workspace and everything in it, for every member. Returns a link for them; nothing happens until they type its name there.",
    input: z.object({ workspace: ids.workspace }),
    level: "manage",
    run: ({ workspace }, call) => confirmWithUser(call, "delete_workspace", { orgId: workspace }),
  }),
];
