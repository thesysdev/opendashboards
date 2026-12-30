import "server-only";

import { type Actor, done, NO_APP, NO_CONNECTION, NO_WORKSPACE, type Outcome, refuse, workspaceOf } from "@/lib/capabilities/actor";
import { deleteApp, getApp } from "@/lib/capabilities/apps";
import { deleteConnection, getConnection } from "@/lib/capabilities/connections";
import { changeMemberRole, inviteMember, removeMember } from "@/lib/capabilities/members";
import { addAppGuest } from "@/lib/capabilities/sharing";
import { deleteWorkspace, getWorkspace, leaveWorkspace } from "@/lib/capabilities/workspaces";
import type { OrgRole } from "@/lib/db/schema";
import { decide, refusal } from "@/lib/orgs/policy";

/** What the page shows before the person says yes. */
export type Confirmation = {
  orgId: string;
  title: string;
  detail: string;
  /** The button. */
  confirm: string;
  destructive: boolean;
  /** To type before the button works, for what would hurt most to click by mistake. */
  retype?: string;
};

type Confirmable<I> = {
  /** Whether it can be asked for at all, and what to show. Checked when an agent asks and again when the page opens. */
  describe(actor: Actor, input: I): Promise<Outcome<Confirmation>>;
  /** Does it, once the person has said yes. Its capability checks everything again. */
  run(actor: Actor, input: I): Promise<Outcome<unknown>>;
};
const confirmable = <I>(entry: Confirmable<I>) => entry;

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const article = (role: OrgRole) => (role === "viewer" ? "a viewer" : `an ${role}`);

/**
 * What an agent can only ask for: it can't be undone, or it lets someone in.
 * The person sees what will happen in our words, not the agent's, and only
 * their click does it.
 */
export const CONFIRMATIONS = {
  delete_app: confirmable<{ id: string }>({
    async describe(actor, { id }) {
      const app = await getApp(actor, id);
      if (!app) return refuse("not_found", NO_APP);
      const deleting = decide("app", "delete", app.facts);
      if (!deleting.allowed) return refusal(deleting);
      return done({
        orgId: app.orgId,
        title: `Delete ${app.name}?`,
        detail: `${app.dashboards.length ? `The app and its ${plural(app.dashboards.length, "dashboard")} are` : "The app is"} deleted for everyone who can open it. This can't be undone.`,
        confirm: "Delete app",
        destructive: true,
      });
    },
    run: deleteApp,
  }),

  delete_connection: confirmable<{ id: string }>({
    async describe(actor, { id }) {
      const connection = await getConnection(actor, id);
      if (!connection) return refuse("not_found", NO_CONNECTION);
      const deleting = decide("connection", "delete", connection.facts);
      if (!deleting.allowed) return refusal(deleting);
      if (connection.apps.length) {
        return refuse("in_use", `${connection.name} is used by ${connection.apps.map((app) => app.name).join(", ")}. Delete ${connection.apps.length === 1 ? "that app" : "those apps"} first.`);
      }
      return done({
        orgId: connection.orgId,
        title: `Delete ${connection.name}?`,
        detail: `The ${connection.source} connection is removed from this workspace, with its saved credential. To use it again, someone has to add it again.`,
        confirm: "Delete connection",
        destructive: true,
      });
    },
    run: deleteConnection,
  }),

  invite_member: confirmable<{ orgId: string; email: string; role: OrgRole }>({
    async describe(actor, { orgId, email, role }) {
      const workspace = await workspaceOf(actor, orgId);
      if (!workspace.ok) return workspace;
      const inviting = decide("invite", "create", workspace.data.facts);
      if (!inviting.allowed) return refusal(inviting);
      return done({
        orgId,
        title: `Add ${email} to this workspace?`,
        detail: `They join as ${article(role)}. ${WHAT_ROLES_DO[role]}`,
        confirm: "Add member",
        destructive: false,
      });
    },
    run: inviteMember,
  }),

  change_member_role: confirmable<{ orgId: string; userId: string; role: OrgRole }>({
    async describe(actor, { orgId, userId, role }) {
      const found = await memberFor(actor, orgId, userId, "update");
      if (!found.ok) return found;
      return done({
        orgId,
        title: `Make ${found.data.email} ${article(role)}?`,
        detail: `They're ${article(found.data.role)} now. ${WHAT_ROLES_DO[role]}`,
        confirm: "Change role",
        destructive: false,
      });
    },
    run: changeMemberRole,
  }),

  remove_member: confirmable<{ orgId: string; userId: string }>({
    async describe(actor, { orgId, userId }) {
      const found = await memberFor(actor, orgId, userId, "delete");
      if (!found.ok) return found;
      const { email, appCount } = found.data;
      return done({
        orgId,
        title: `Remove ${email}?`,
        detail: `${appCount ? `${plural(appCount, "app")} they own here ${appCount === 1 ? "is" : "are"} deleted with every dashboard in ${appCount === 1 ? "it" : "them"}. ` : ""}They lose access to this workspace. This can't be undone.`,
        confirm: "Remove member",
        destructive: true,
      });
    },
    run: removeMember,
  }),

  invite_app_guest: confirmable<{ id: string; email: string }>({
    async describe(actor, { id, email }) {
      const app = await getApp(actor, id);
      if (!app) return refuse("not_found", NO_APP);
      const adding = decide("guest", "create", app.facts);
      if (!adding.allowed) return refusal(adding);
      return done({
        orgId: app.orgId,
        title: `Let ${email} view ${app.name}?`,
        detail: "They're outside this workspace. They'll see every dashboard in this app, with its live data, and nothing else.",
        confirm: "Invite guest",
        destructive: false,
      });
    },
    run: addAppGuest,
  }),

  leave_workspace: confirmable<{ orgId: string }>({
    async describe(actor, { orgId }) {
      const workspace = await getWorkspace(actor, orgId);
      if (!workspace) return refuse("not_found", NO_WORKSPACE);
      const apps = workspace.members.find((member) => member.you)?.appCount ?? 0;
      return done({
        orgId,
        title: `Leave ${workspace.name}?`,
        detail: `${apps ? `${plural(apps, "app")} you own here ${apps === 1 ? "is" : "are"} deleted with every dashboard in ${apps === 1 ? "it" : "them"}. ` : ""}You lose access until an admin invites you again. This can't be undone.`,
        confirm: "Leave workspace",
        destructive: true,
      });
    },
    run: leaveWorkspace,
  }),

  delete_workspace: confirmable<{ orgId: string }>({
    async describe(actor, { orgId }) {
      const workspace = await getWorkspace(actor, orgId);
      if (!workspace) return refuse("not_found", NO_WORKSPACE);
      const deleting = decide("workspace", "delete", { kind: "workspace", role: workspace.role });
      if (!deleting.allowed) return refusal(deleting);
      return done({
        orgId,
        title: `Delete ${workspace.name}?`,
        detail: `Every app, dashboard and connection in it is deleted for all ${plural(workspace.members.length, "member")}, and any paid plan ends now. This can't be undone.`,
        confirm: "Delete workspace",
        destructive: true,
        retype: workspace.name,
      });
    },
    // The name the page made them type is checked against the workspace once more here.
    run: (actor, input) => deleteWorkspace(actor, input as { orgId: string; name: string }),
  }),
};

export type ConfirmationName = keyof typeof CONFIRMATIONS;
export type ConfirmationInput<N extends ConfirmationName> = Parameters<(typeof CONFIRMATIONS)[N]["describe"]>[1];

/** An entry by the name a handoff stored. Null for one that no longer exists. */
export function confirmationFor(name: string): Confirmable<Record<string, unknown>> | null {
  return Object.hasOwn(CONFIRMATIONS, name) ? (CONFIRMATIONS[name as ConfirmationName] as unknown as Confirmable<Record<string, unknown>>) : null;
}

const WHAT_ROLES_DO: Record<OrgRole, string> = {
  admin: "Admins manage members, billing and every connection, and can delete the workspace.",
  editor: "Editors build apps and add connections.",
  viewer: "Viewers open what's shared with them and can't build.",
};

async function memberFor(actor: Actor, orgId: string, userId: string, action: "update" | "delete"): Promise<Outcome<{ email: string; role: OrgRole; appCount: number }>> {
  const workspace = await getWorkspace(actor, orgId);
  if (!workspace) return refuse("not_found", NO_WORKSPACE);
  const deciding = decide("member", action, { kind: "workspace", role: workspace.role });
  if (!deciding.allowed) return refusal(deciding);
  const member = workspace.members.find((candidate) => candidate.userId === userId);
  if (!member) return refuse("not_found", "They aren't a member of this workspace.");
  return done({ email: member.email ?? "this member", role: member.role, appCount: member.appCount });
}
