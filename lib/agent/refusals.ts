/**
 * The API refuses a request for billing with HTTP 429, the same status as a
 * real rate limit, so a billing refusal is told by its error code or, where
 * the code is lost (builds and streams keep only the message), by its words.
 * Those words tell the key's owner to fix it in the Thesys console, which
 * OpenDashboards' users can't, so they're reworded.
 */

/** What the chat, the dashboard tools and data loads say when the API refuses OpenDashboards' account. */
export const BILLING_REFUSED =
  "OpenDashboards' OpenUI account is out of credits or over a usage limit, so it can't do this right now. Try again later, or email support@thesys.dev.";

/** The API's billing denial codes, new billing's and old billing's. */
const BILLING_CODES = new Set([
  "insufficient_balance",
  "limit_exceeded",
  "promotion_blocked",
  "org_blocked",
  "org_inactive",
  "enrollment_incomplete",
  "err_quota_exceeded",
  "err_billing_threshold_exceeded",
  "err_free_model_limit",
]);

/**
 * Every billing refusal sends the key's owner to the console's billing or
 * limits page, except old billing's suspension. "Billing is temporarily
 * unavailable." is an outage, not a refusal.
 */
const BILLING_TEXT = /console\.thesys\.dev\/(?:billing|limits)\b|billing is suspended/i;

/**
 * Whether the API refused a request because of its key's account (no credits,
 * a spend or usage cap), not a rate limit. `status` is the HTTP status, when
 * there is one.
 */
export function isBillingRefusal(status: number | undefined, message: string, codes: unknown[] = []): boolean {
  if (status === 402) return true;
  if (codes.some((code) => typeof code === "string" && BILLING_CODES.has(code.toLowerCase()))) return true;
  return BILLING_TEXT.test(message);
}
