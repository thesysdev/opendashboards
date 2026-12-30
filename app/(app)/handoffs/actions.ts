"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";

import { NOT_WAITING } from "@/components/handoffs/messages";
import { type Outcome, refuse } from "@/lib/capabilities/actor";
import { getHandoffService } from "@/lib/handoffs";
import { confirmHandoff, finishConnectionHandoff } from "@/lib/handoffs/run";
import { requireKnownUser } from "@/lib/orgs";

/*
 * Public POST endpoints like every Server Action: each signs the caller in,
 * and a handoff only ever opens for the person it was made for.
 */

/** Leaving or deleting a workspace ends the page it's confirmed on: refreshing it would only show "You can't open this". */
const ENDS_WORKSPACE = ["leave_workspace", "delete_workspace"];

export async function confirmHandoffAction(input: unknown): Promise<Outcome> {
  const user = await requireKnownUser();
  const parsed = z.object({ id: z.uuid(), typed: z.string().max(200).optional() }).strict().safeParse(input);
  if (!parsed.success) return refuse("not_found", NOT_WAITING);
  const result = await confirmHandoff({ userId: user.id, email: user.email }, parsed.data.id, parsed.data.typed);
  if (!result.ok) return result;
  if (!ENDS_WORKSPACE.includes(result.data.action)) revalidatePath("/", "layout");
  return { ok: true, data: undefined };
}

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
