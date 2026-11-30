import { z } from "zod";

/**
 * The Composio toolkits sources sign in through, by Composio's slug. For
 * Google Ads and Meta Ads the slug is also the connection type; Google
 * Analytics and Search Console are `ga4` and `searchconsole`. Client-safe.
 */
export const COMPOSIO_TOOLKITS = ["googleads", "metaads", "google_analytics", "google_search_console"] as const;
export type ComposioToolkit = (typeof COMPOSIO_TOOLKITS)[number];

/**
 * What marks a connection as signed in through Composio: its credential is
 * per person, in connection_sign_ins. Client-safe.
 */
export const composioSignInMarkerSchema = z.object({ provider: z.literal("composio") }).strict();
export const COMPOSIO_SIGN_IN_MARKER = { oauth: { provider: "composio" as const } };

/**
 * The settings of a source that only signs in through Composio (Google Ads,
 * Meta Ads). Client-safe. There's nothing to choose: which ad accounts a query
 * reads is an argument of the query, and the sign-in decides which ones it
 * may. The `oauth` marker, filled in when absent, is what makes it a sign-in
 * connection.
 */
export const composioSignInConfigSchema = z.object({ oauth: composioSignInMarkerSchema.default({ provider: "composio" }) }).strict();

export type ComposioSignInConfig = z.infer<typeof composioSignInConfigSchema>;
