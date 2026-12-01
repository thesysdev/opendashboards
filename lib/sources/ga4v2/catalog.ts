import type { z } from "zod";

import { composioSignInConfigSchema } from "../composio/catalog";
import { ga4Catalog, ga4ConfigSchema } from "../ga4/catalog";
import type { SourceCatalog } from "../types";

/**
 * Google Analytics, signed in with Google through Composio: what people add
 * now. `ga4` is the legacy source, connected with a service account key, kept
 * for the connections saved with one, under the catalog's Legacy connectors.
 * Client-safe. The property it reads is set when it's added; the sign-in
 * must be able to read it.
 */
export const ga4v2ConfigSchema = composioSignInConfigSchema.extend({ propertyId: ga4ConfigSchema.shape.propertyId });

export type Ga4v2Config = z.infer<typeof ga4v2ConfigSchema>;

export const ga4v2Catalog: SourceCatalog<Ga4v2Config, "ga4v2"> = {
  type: "ga4v2",
  label: ga4Catalog.label,
  blurb: ga4Catalog.blurb,
  tile: ga4Catalog.tile,
  configSchema: ga4v2ConfigSchema,
  describe: (config) => ({ source: "Google Analytics", shortSource: "GA4", detail: `Property ${config.propertyId} · Signed in with Google`, tile: "GA" }),
};
