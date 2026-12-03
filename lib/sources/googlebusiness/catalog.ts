import { composioSignInConfigSchema, type ComposioSignInConfig } from "../composio/catalog";
import type { SourceCatalog } from "../types";

/**
 * Google Business Profile, read through Composio's toolkit: people sign in
 * with Google on Composio's approved app. Client-safe. Like Google Ads,
 * there's nothing to choose: which location a query reads is an argument of
 * the query, and the sign-in decides which ones it may.
 */
export const googleBusinessConfigSchema = composioSignInConfigSchema;
export type GoogleBusinessConfig = ComposioSignInConfig;

export const googleBusinessCatalog: SourceCatalog<GoogleBusinessConfig, "googlebusiness"> = {
  type: "googlebusiness",
  label: "Google Business Profile",
  blurb: "Searches, calls, directions and reviews",
  tile: "GB",
  configSchema: googleBusinessConfigSchema,
  describe: () => ({ source: "Google Business Profile", shortSource: "Business Profile", detail: "Signed in with Google", tile: "GB" }),
};
