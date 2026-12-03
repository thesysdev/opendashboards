import { z } from "zod";

/**
 * The Composio toolkits sources sign in through, by Composio's slug. Client-safe.
 * For Google Ads and Meta Ads it's also their connection type; Google
 * Analytics and Search Console sign in through `google_analytics` and
 * `google_search_console` as `ga4v2` and `searchconsolev2`, and Google
 * Business Profile through `google_business_profile` as `googlebusiness`.
 */
export const COMPOSIO_TOOLKITS = ["googleads", "metaads", "google_analytics", "google_search_console", "google_business_profile"] as const;
export type ComposioToolkit = (typeof COMPOSIO_TOOLKITS)[number];

/**
 * The settings of a source that signs in through Composio. Client-safe. For
 * Google Ads and Meta Ads there's nothing to choose: which ad accounts a query
 * reads is an argument of the query, and the sign-in decides which ones it
 * may. Google Analytics and Search Console add the one property each
 * connection reads, typed in when it's added. The `oauth` marker, filled in
 * when absent, is what makes it a sign-in connection: its credential is per
 * person, in connection_sign_ins.
 */
export const composioSignInConfigSchema = z
  .object({ oauth: z.object({ provider: z.literal("composio") }).strict().default({ provider: "composio" }) })
  .strict();

export type ComposioSignInConfig = z.infer<typeof composioSignInConfigSchema>;
