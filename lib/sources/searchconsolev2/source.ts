import "server-only";

import { z } from "zod";

import { config as appConfig } from "@/config";

import { ComposioError, isConfigured, type ComposioDeps } from "../composio/client";
import { checkAccount, composioCredential, composioToError, readComposioCredential, releaseAccount } from "../composio/shared";
import { composioSignIn } from "../composio/sign-in";
import { normalizeSiteUrl } from "../searchconsole/catalog";
import type { SearchAnalyticsQuery } from "../searchconsole/client";
import { queryParameters, queryTool } from "../searchconsole/source";
import type { ConnectionSource, SourceTool } from "../types";

import { searchConsolev2Catalog, type SearchConsolev2Config } from "./catalog";
import { listSignedInSites, querySignedIn, SEARCH_CONSOLE_TOOLKIT } from "./composio";

/** Tests only: where Composio calls go. */
export const searchConsolev2Deps: { composio?: ComposioDeps } = {};

/** Which property a query reads: one the sign-in can see, from searchconsolev2_sites. Normalized when run: tool schemas become JSON Schema. */
const siteUrl = z
  .string()
  .max(300)
  .refine((value) => normalizeSiteUrl(value) !== null, "Use a siteUrl from searchconsolev2_sites: sc-domain:example.com, or https://www.example.com/.")
  .describe("The Search Console property, from searchconsolev2_sites.");

const sitesTool: SourceTool<SearchConsolev2Config, Record<string, never>> = {
  name: "searchconsolev2_sites",
  description: "The Search Console properties this sign-in can see: siteUrl (for searchconsolev2_query) and its permission (siteOwner, siteFullUser, siteRestrictedUser; siteUnverifiedUser can't be queried).",
  parameters: z.object({}),
  output: { columns: ["siteUrl", "permission"], rows: [{ siteUrl: "sc-domain:acme.com", permission: "siteOwner" }], truncated: false },
  callers: ["agent"],
  execute: (connection, _args, { signal }) => listSignedInSites(connection, signal, searchConsolev2Deps.composio),
};

// The legacy source's query tool, run as the sign-in on the property the query names.
const query: SourceTool<SearchConsolev2Config, SearchAnalyticsQuery & { siteUrl: string }> = {
  ...queryTool,
  name: "searchconsolev2_query",
  description: queryTool.description.replace(
    "for the connection's Search Console property",
    "for one Search Console property (siteUrl, from searchconsolev2_sites)",
  ),
  parameters: queryParameters.extend({ siteUrl }),
  execute: (connection, { siteUrl: site, ...args }, { caller, signal }) =>
    querySignedIn(connection, normalizeSiteUrl(site) ?? site, args, appConfig().searchConsole.maxRows[caller], signal, searchConsolev2Deps.composio),
};

export const searchConsolev2Source: ConnectionSource<SearchConsolev2Config> = {
  ...searchConsolev2Catalog,
  credential: composioCredential(searchConsolev2Catalog.label, "composio-searchconsole"),
  async test(config, credential, signal) {
    // The account must be this sign-in's and active, and Google must answer as it: listing its sites proves both.
    await checkAccount(SEARCH_CONSOLE_TOOLKIT, readComposioCredential(credential), searchConsolev2Deps.composio, signal);
    await listSignedInSites({ id: "", name: "", config, credential }, signal ?? new AbortController().signal, searchConsolev2Deps.composio);
    return [];
  },
  available: () => isConfigured(SEARCH_CONSOLE_TOOLKIT, searchConsolev2Deps.composio),
  release: (credential) => releaseAccount(credential, searchConsolev2Deps.composio),
  signIn: composioSignIn(SEARCH_CONSOLE_TOOLKIT, () => searchConsolev2Deps.composio),
  toError: (error) => {
    // A property the sign-in can't read fails that query, not the connection: Google's refusal, told apart by its own words.
    if (
      error instanceof ComposioError &&
      error.toolkit === SEARCH_CONSOLE_TOOLKIT &&
      error.code === "bad_request" &&
      /PERMISSION_DENIED|sufficient permission/i.test(error.detail ?? "")
    ) {
      return {
        status: "unavailable",
        error: { code: "access_denied", message: "This Google account can't read that Search Console property. Use a siteUrl from searchconsolev2_sites." },
      };
    }
    return composioToError({ toolkit: SEARCH_CONSOLE_TOOLKIT, label: searchConsolev2Catalog.label }, error);
  },
  tools: [sitesTool, query],
};
