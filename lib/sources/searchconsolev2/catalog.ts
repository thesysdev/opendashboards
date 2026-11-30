import { composioSignInConfigSchema, type ComposioSignInConfig } from "../composio/catalog";
import { searchConsoleCatalog } from "../searchconsole/catalog";
import type { SourceCatalog } from "../types";

/**
 * Search Console, signed in with Google through Composio: what people add
 * now. `searchconsole` is the legacy source, connected with a service account
 * key and kept for the connections saved with one. Client-safe. Like Google
 * Ads, there's nothing to choose: which property a query reads is an argument
 * of the query, and the sign-in decides which ones it may.
 */
export const searchConsolev2ConfigSchema = composioSignInConfigSchema;
export type SearchConsolev2Config = ComposioSignInConfig;

export const searchConsolev2Catalog: SourceCatalog<SearchConsolev2Config, "searchconsolev2"> = {
  type: "searchconsolev2",
  label: searchConsoleCatalog.label,
  blurb: searchConsoleCatalog.blurb,
  tile: searchConsoleCatalog.tile,
  configSchema: searchConsolev2ConfigSchema,
  describe: () => ({ source: "Search Console", shortSource: "Search Console", detail: "Signed in with Google", tile: "SC" }),
};
