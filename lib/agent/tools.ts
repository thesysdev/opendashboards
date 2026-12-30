import "server-only";

import type { RunnableToolFunctionWithContext } from "openai/lib/RunnableFunction";
import type { ChatCompletionMessageParam } from "openai/resources/chat/completions";

import type { Actor } from "@/lib/capabilities/actor";
import { artifactOf } from "@/lib/dashboards";
import { logError } from "@/lib/log";
import type { Tool } from "@/lib/tools/define";
import { ToolError } from "@/lib/tools/error";
import { agentTools } from "@/lib/tools/registry";
import { skillTools } from "@/lib/tools/skills";

import type { DashboardFinished, DashboardStarted } from "./events";

/** One turn of the Build chat: who it's for, and what it did, for the route to act on afterwards. */
export type TurnContext = {
  actor: Actor;
  /** Aborted when the user presses Stop or leaves. */
  signal: AbortSignal;
  /** Every dashboard this turn created or changed. */
  dashboards: string[];
  /** Tells the chat a create or edit is building, and later how it ended, with Cloud's responses for the renderer. */
  onDashboardStarted?: (started: DashboardStarted) => void;
  onDashboardFinished?: (finished: DashboardFinished) => void;
};

type RunnableTool = RunnableToolFunctionWithContext<TurnContext>;

/**
 * Every agent tool, as the Build chat's loop runs them, and `read_skill`: over
 * MCP the skills are resources instead (lib/mcp-server). A failure goes back to
 * the model as `{ error }`, so it can read it and try again, rather than
 * ending the turn.
 */
export const chatTools = (): RunnableTool[] => [...skillTools, ...agentTools()].map(asRunnable);

function asRunnable(tool: Tool): RunnableTool {
  return {
    type: "function",
    function: {
      name: tool.name,
      description: tool.description,
      parameters: tool.parameters,
      // The arguments as written travel along, so a tool can find its own call in the loop.
      parse: (input: string) => ({ input, args: JSON.parse(input || "{}") as unknown }),
      async function(parsed: { input: string; args: unknown }, runner: unknown, turn: TurnContext) {
        try {
          return await tool.run(parsed.args, {
            actor: turn.actor,
            signal: turn.signal,
            // The turn waits for a build, however long it takes, and Stop stops it.
            waitMs: null,
            build: following(turn, { name: tool.name, input: parsed.input, runner }),
          });
        } catch (error) {
          if (turn.signal.aborted) throw error;
          if (error instanceof ToolError) return { error: { code: error.code, message: error.message, ...error.help } };
          logError(`agent.${tool.name}`, error);
          return { error: { code: "internal", message: "The tool failed unexpectedly." } };
        }
      },
    },
  };
}

/** One call of a tool: its name, the arguments as the model wrote them, and the loop running it. */
type LoopCall = { name: string; input: string; runner: unknown };

/** Tool calls of this turn's dashboards that already told the chat they started, per turn. */
const claimedCalls = new WeakMap<TurnContext, Set<string>>();

/**
 * Passes OpenUI Cloud's responses for one build on to the chat, under its
 * tool call's id: the first as soon as the dashboard has an id, so it opens
 * and shows its build steps, and the last once it's saved or failed.
 */
function following(turn: TurnContext, call: LoopCall) {
  let toolCallId: string | null = null;
  return {
    onStarted(response: string) {
      const artifact = artifactOf(response);
      if (!artifact) return;
      turn.dashboards.push(artifact.id);
      let claimed = claimedCalls.get(turn);
      if (!claimed) claimedCalls.set(turn, (claimed = new Set()));
      toolCallId = toolCallIdOf(call, claimed);
      if (toolCallId) turn.onDashboardStarted?.({ toolCallId, tool: call.name as DashboardStarted["tool"], response });
    },
    onFinished(response: string | null) {
      if (toolCallId && response !== null) turn.onDashboardFinished?.({ toolCallId, response });
    },
  };
}

/**
 * The id of the tool call running now: in the model's latest message, the
 * call to this tool with these exact arguments. Two identical calls in one
 * round take one id each.
 */
function toolCallIdOf(call: LoopCall, claimed: Set<string>): string | null {
  const messages = (call.runner as { messages?: ChatCompletionMessageParam[] }).messages ?? [];
  const latest = messages.findLast((message) => message.role === "assistant");
  if (latest?.role !== "assistant") return null;
  const match = latest.tool_calls?.find(
    (toolCall) =>
      toolCall.type === "function" &&
      toolCall.function.name === call.name &&
      toolCall.function.arguments === call.input &&
      !claimed.has(toolCall.id),
  );
  if (!match) return null;
  claimed.add(match.id);
  return match.id;
}
