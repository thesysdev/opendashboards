import "server-only";

import { config } from "@/config";
import { handoffPath } from "@/lib/apps/paths";
import { getDb } from "@/lib/db";

import { createHandoffService } from "./service";
import type { Handoff } from "./types";

let service: ReturnType<typeof createHandoffService> | undefined;

export function getHandoffService() {
  service ??= createHandoffService({ db: getDb() });
  return service;
}

/** Where the person finishes one, as a link they can open from anywhere. */
export const handoffUrl = (handoff: Handoff & { orgId: string }) => new URL(handoffPath(handoff.orgId, handoff.id), config().appOrigin).href;

const HANDOFF_PATH = /^\/w\/[0-9a-f-]{36}\/handoff\/([0-9a-f-]{36})$/;

/** Ends the handoff a sign-in was started from, now that it came back signed in. Does nothing for any other page. */
export async function finishSignInHandoff(userId: string, returnedTo: string | null, connectionId: string): Promise<void> {
  const id = returnedTo?.match(HANDOFF_PATH)?.[1];
  if (id) await getHandoffService().end(userId, id, "done", { connection: connectionId });
}
