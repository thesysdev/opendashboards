"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";

import { getAgentAuth } from "@/lib/agent-auth";
import { answerApproval } from "@/lib/agent-auth/approve";
import { createAgentConnections } from "@/lib/agent-auth/connections";
import { track } from "@/lib/analytics";
import { done, NO_WORKSPACE, type Outcome, refuse } from "@/lib/capabilities/actor";
import { getDb } from "@/lib/db";
import { getOrgService, requireKnownUser } from "@/lib/orgs";
import { LEVELS } from "@/lib/tools/define";

/*
 * Letting agents in and out. Only for people, in the app: no agent can do
 * either, so one can't give itself, or another, more than it was given.
 */

const TOO_OLD = "This request can't be used any more. Go back to your agent and connect again.";

const answerSchema = z
  .object({ query: z.string().max(10_000), answer: z.object({ level: z.enum(LEVELS), orgId: z.uuid().nullable() }).strict().nullable() })
  .strict();

/** Allows or denies the agent asking, and returns where to send the browser. */
export async function answerAgentAction(input: unknown): Promise<Outcome<{ url: string }>> {
  const user = await requireKnownUser();
  const parsed = answerSchema.safeParse(input);
  const auth = getAgentAuth();
  if (!parsed.success || !auth) return refuse("validation", TOO_OLD);
  const { query, answer } = parsed.data;
  if (answer?.orgId && !(await getOrgService().list(user.id)).some((org) => org.id === answer.orgId)) return refuse("not_found", NO_WORKSPACE);
  const answered = await answerApproval(auth, getDb(), user.id, query, answer);
  if (!answered) return refuse("validation", TOO_OLD);
  if (answer) track(user.id, "agent_connected", { level: answer.level, one_workspace: answer.orgId !== null }, answer.orgId);
  return done({ url: answered.url });
}

export async function disconnectAgentAction(input: unknown): Promise<Outcome> {
  const user = await requireKnownUser();
  const parsed = z.object({ clientId: z.string().min(1).max(2_000) }).strict().safeParse(input);
  if (!parsed.success) return refuse("not_found", "This agent isn't connected.");
  await createAgentConnections({ db: getDb() }).disconnect(user.id, parsed.data.clientId);
  revalidatePath("/", "layout");
  return done(undefined);
}
