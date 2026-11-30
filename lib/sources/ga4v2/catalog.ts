import { composioSignInConfigSchema, type ComposioSignInConfig } from "../composio/catalog";
import { ga4Catalog } from "../ga4/catalog";
import type { SourceCatalog } from "../types";

/**
 * Google Analytics, signed in with Google through Composio: what people add
 * now. `ga4` is the legacy source, connected with a service account key and
 * kept for the connections saved with one. Client-safe. Like Google Ads,
 * there's nothing to choose: which property a query reads is an argument of
 * the query, and the sign-in decides which ones it may.
 */
export const ga4v2ConfigSchema = composioSignInConfigSchema;
export type Ga4v2Config = ComposioSignInConfig;

export const ga4v2Catalog: SourceCatalog<Ga4v2Config, "ga4v2"> = {
  type: "ga4v2",
  label: ga4Catalog.label,
  blurb: ga4Catalog.blurb,
  tile: ga4Catalog.tile,
  configSchema: ga4v2ConfigSchema,
  describe: () => ({ source: "Google Analytics", shortSource: "GA4", detail: "Signed in with Google", tile: "GA" }),
};
