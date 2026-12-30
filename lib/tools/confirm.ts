import "server-only";

import { type ConfirmationInput, type ConfirmationName, confirmationFor } from "@/lib/handoffs/confirmations";

import { type Call, needsUser, type NeedsUser, unwrap } from "./define";

/**
 * Asks the person to confirm something an agent can't do on its own. Refused
 * right here if they couldn't do it either, so nobody is sent to a dead end.
 */
export async function confirmWithUser<N extends ConfirmationName>(call: Call, action: N, input: ConfirmationInput<N>): Promise<NeedsUser> {
  const { orgId, title, detail } = unwrap(await confirmationFor(action)!.describe(call.actor, { ...input }));
  return needsUser(call, orgId, { kind: "confirm", action, input: { ...input } }, `${title} ${detail}`);
}
