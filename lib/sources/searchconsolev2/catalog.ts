import type { z } from "zod";

import { composioSignInConfigSchema } from "../composio/catalog";
import { searchConsoleCatalog, searchConsoleConfigSchema } from "../searchconsole/catalog";
import type { SourceCatalog } from "../types";

/**
 * Search Console, signed in with Google through Composio: what people add
 * now. `searchconsole` is the legacy source, connected with a service account
 * key, kept for the connections saved with one, under the catalog's Legacy
 * connectors. Client-safe. The property it reads is set when it's added; the
 * sign-in must be able to read it.
 */
export const searchConsolev2ConfigSchema = composioSignInConfigSchema.extend({ siteUrl: searchConsoleConfigSchema.shape.siteUrl });

export type SearchConsolev2Config = z.infer<typeof searchConsolev2ConfigSchema>;

export const searchConsolev2Catalog: SourceCatalog<SearchConsolev2Config, "searchconsolev2"> = {
  type: "searchconsolev2",
  label: searchConsoleCatalog.label,
  blurb: searchConsoleCatalog.blurb,
  tile: searchConsoleCatalog.tile,
  configSchema: searchConsolev2ConfigSchema,
  describe: (config) => ({
    source: "Search Console",
    shortSource: "Search Console",
    detail: `${config.siteUrl.replace(/^sc-domain:/, "Domain · ")} · Signed in with Google`,
    tile: "SC",
  }),
};
