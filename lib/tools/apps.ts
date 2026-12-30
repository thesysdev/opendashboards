import "server-only";

import { z } from "zod";

import { appPath, dashboardPath } from "@/lib/apps/paths";
import { NO_APP, refuse } from "@/lib/capabilities/actor";
import * as apps from "@/lib/capabilities/apps";

import { confirmWithUser } from "./confirm";
import { appUrl, defineTool, ids, unwrap } from "./define";

export const appTools = [
  defineTool({
    name: "list_apps",
    title: "List apps",
    description: "The apps in a workspace the user can open. An app is a set of dashboards that are shared together.",
    input: z.object({ workspace: ids.workspace }),
    level: "read",
    run: async ({ workspace }, { actor }) => ({
      apps: (await apps.listApps(actor, workspace)).map((app) => ({
        app: app.id,
        name: app.name,
        dashboards: app.dashboardCount,
        connections: app.connections.map((connection) => connection.name),
        ...(app.sharedBy ? { shared_by: app.sharedBy } : {}),
        url: appUrl(appPath(workspace, app.id)),
      })),
    }),
  }),
  defineTool({
    name: "get_app",
    title: "Get an app",
    description: "An app with its dashboards, the connections it uses, and what the user may do with it.",
    input: z.object({ app: ids.app }),
    level: "read",
    run: async ({ app: id }, { actor }) => {
      const found = await apps.getApp(actor, id);
      const app = unwrap(found ? { ok: true, data: found } : refuse("not_found", NO_APP));
      return {
        app: id,
        workspace: app.orgId,
        name: app.name,
        your_access: app.canChange ? app.access : "view",
        dashboards: app.dashboards.map((dashboard) => ({ dashboard: dashboard.id, title: dashboard.title, url: appUrl(dashboardPath(app.orgId, id, dashboard.id)) })),
        connections: app.connections.map(({ id: connection, name, type }) => ({ connection, name, type })),
        url: appUrl(appPath(app.orgId, id)),
      };
    },
  }),
  defineTool({
    name: "create_app",
    title: "Create an app",
    description: "Creates an empty app on one or more connections. Then add dashboards to it with create_dashboard. For another dashboard on the same subject, use an app that exists.",
    input: z.object({
      workspace: ids.workspace,
      name: z.string().optional().describe("Its name, up to 80 characters. Named after its data when left out."),
      connections: z.array(ids.connection).min(1).max(20).describe("The connections it builds on."),
    }),
    level: "build",
    run: async ({ workspace, name, connections }, { actor }) => {
      const { id } = unwrap(await apps.createApp(actor, workspace, { ...(name ? { name } : {}), connectionIds: connections }), { orgId: workspace });
      return { app: id, url: appUrl(appPath(workspace, id)) };
    },
  }),
  defineTool({
    name: "rename_app",
    title: "Rename an app",
    description: "Renames an app.",
    input: z.object({ app: ids.app, name: z.string().describe("The new name, up to 80 characters.") }),
    level: "build",
    run: async ({ app, name }, { actor }) => {
      unwrap(await apps.renameApp(actor, { id: app, name }));
      return { app, name };
    },
  }),
  defineTool({
    name: "add_app_connection",
    title: "Add a connection to an app",
    description: "Lists a connection among an app's data sources. A dashboard built on a connection adds it by itself.",
    input: z.object({ app: ids.app, connection: ids.connection }),
    level: "build",
    run: async ({ app, connection }, { actor }) => {
      unwrap(await apps.addAppConnection(actor, { appId: app, connectionId: connection }));
      return { app, connection };
    },
  }),
  defineTool({
    name: "delete_app",
    title: "Ask to delete an app",
    description: "Asks the user to confirm deleting an app with every dashboard in it. Returns a link for them; nothing is deleted until they confirm there.",
    input: z.object({ app: ids.app }),
    level: "manage",
    run: ({ app }, call) => confirmWithUser(call, "delete_app", { id: app }),
  }),
];
