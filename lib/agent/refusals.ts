/**
 * The API refuses a request for billing with HTTP 429, the same status as a
 * real rate limit, so a billing refusal is told by its error code or, where
 * the code is lost (dashboard builds keep only the message), by its words.
 */

/** What the chat and the dashboard tools say when the API key's account is refused for billing. */
export const BILLING_REFUSED =
  "OpenDashboards' API key is out of credits or over a usage limit. Trying again won't help until its account is topped up or the limit resets.";

/** The API's billing denial codes. */
const BILLING_CODES = new Set([
  "insufficient_balance",
  "limit_exceeded",
  "promotion_blocked",
  "org_blocked",
  "err_quota_exceeded",
  "err_billing_threshold_exceeded",
  "err_free_model_limit",
]);

/** The API's billing refusal texts. Not "billing" alone: "Billing is temporarily unavailable." is an outage. */
const BILLING_TEXT =
  /insufficient balance|billing limit|billing (?:is )?(?:blocked|suspended)|promotion limit|plan quota|usage limit exceeded/i;

/**
 * Whether the API refused a request because of its key's account (no credits,
 * a spend or usage cap), not a rate limit. `status` is the HTTP status, when
 * there is one.
 */
export function isBillingRefusal(status: number | undefined, message: string, codes: unknown[] = []): boolean {
  if (status === 402) return true;
  if (codes.some((code) => typeof code === "string" && BILLING_CODES.has(code.toLowerCase()))) return true;
  return (status === undefined || status === 429) && BILLING_TEXT.test(message);
}
