import type { ChatCompletionMessageParam } from "openai/resources/chat/completions";

import { getGateway, maxRounds, model, systemPrompt } from "@/lib/agent";
import { chatTools, type TurnContext } from "@/lib/agent/tools";

export type TurnInput = { userId: string; orgId: string; appId: string; connection: { id: string; name: string; type: string }; prompt: string; history?: ChatCompletionMessageParam[] };

/** One turn of the Build agent, as the chat route runs it, without the browser or a saved thread. */
export async function runTurn({ userId, orgId, appId, connection, prompt, history = [] }: TurnInput) {
  const signal = AbortSignal.timeout(600_000);
  const turn: TurnContext = { actor: { userId, email: "eval@example.com", within: orgId }, signal, dashboards: [] };
  const messages: ChatCompletionMessageParam[] = [
    { role: "system", content: systemPrompt({ id: appId, orgId, name: "Shop", connections: [connection] }) },
    ...history,
    { role: "user", content: prompt },
  ];
  const before = messages.length - 1;
  const runner = getGateway().chat.completions.runTools({ model: model(), messages, tools: chatTools(), toolContext: turn, stream: true }, { signal, maxChatCompletions: maxRounds() });
  await runner.done();
  const added = runner.messages.slice(before) as ChatCompletionMessageParam[];
  return { added, history: [...history, ...added], dashboards: [...new Set(turn.dashboards)] };
}
