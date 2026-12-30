"use server";

import { z } from "zod";

import { NOT_WAITING } from "@/components/handoffs/messages";
import { type Outcome, refuse } from "@/lib/capabilities/actor";
import { getHandoffService } from "@/lib/handoffs";
import { finishConnectionHandoff } from "@/lib/handoffs/run";
import { requireKnownUser } from "@/lib/orgs";

/*
 * Public POST endpoints like every Server Action: each signs the caller in,
 * and a handoff only ever opens for the person it was made for.
 */

export async function finishConnectionHandoffAction(input: unknown): Promise<Outcome> {
  const user = await requireKnownUser();
  const parsed = z.object({ id: z.uuid(), connectionId: z.uuid() }).strict().safeParse(input);
  if (!parsed.success) return refuse("not_found", NOT_WAITING);
  return finishConnectionHandoff({ userId: user.id, email: user.email }, parsed.data.id, parsed.data.connectionId);
}

export async function cancelHandoffAction(input: unknown): Promise<Outcome> {
  const user = await requireKnownUser();
  const parsed = z.object({ id: z.uuid() }).strict().safeParse(input);
  if (!parsed.success || !(await getHandoffService().end(user.id, parsed.data.id, "cancelled"))) return refuse("not_found", NOT_WAITING);
  return { ok: true, data: undefined };
}
