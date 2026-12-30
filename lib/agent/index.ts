import "server-only";

import OpenAI from "openai";

import { config, secrets } from "@/config";
import { sharedInstructions } from "@/lib/skills/instructions";

/**
 * The Build agent: a plain tool loop over OpenUI Gateway. It has the tools and
 * skills every agent gets (lib/tools/registry, lib/skills); this is only what
 * the chat adds: its model, and what it knows about the app it's in. The chat
 * itself is Markdown.
 */

/** Model rounds per turn, tool calls included. */
export const maxRounds = () => config().openui.maxAgentRounds;

/** The model that runs the Build agent. */
export const model = () => config().openui.model;

let gateway: OpenAI | undefined;

/** OpenUI Gateway, as configured: its URL and the THESYS_API_KEY secret. */
export function getGateway(): OpenAI {
  gateway ??= new OpenAI({ baseURL: config().openui.gatewayUrl, apiKey: secrets.thesysApiKey() });
  return gateway;
}

/** The app a Build chat is in, and what's on screen beside it. */
export type ChatApp = {
  id: string;
  orgId: string;
  name: string;
  /** The data sources the user put in it. */
  connections: { id: string; name: string; type: string }[];
  /** The dashboard on screen, if it's one of this app's. */
  viewing?: { id: string; title: string };
};

/** What the agent is told before the conversation. */
export function systemPrompt(app: ChatApp): string {
  const sources = app.connections.map((connection) => `${connection.name} (${connection.type}, id ${connection.id})`).join("; ");
  return `You are OpenDashboards' dashboard builder, in the Build chat beside the app the user has open.

${sharedInstructions("with read_skill")}

In this chat:
- The user has the app "${app.name}" open: app id ${app.id}, in workspace ${app.orgId}. Build here unless they ask for another app.
${sources ? `- This app's data sources: ${sources}. Use these unless the user asks for another of their connections.\n` : ""}${
    app.viewing ? `- The user is looking at the dashboard "${app.viewing.title}" (id ${app.viewing.id}). "This dashboard" means that one.\n` : ""
  }- They watch a dashboard as it's built, and it opens by itself: no need to give them its link.
- A \`needs_user\` link shows as a button under your reply: say what it's for, without repeating the address.
- They can also share from the Share button at the top of the app.
- Reply in short Markdown. Say what you built and what it shows. Don't paste query results or code unless asked.`;
}
