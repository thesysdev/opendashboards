import "server-only";

import { config as appConfig } from "@/config";

import { ComposioError, isConfigured, type ComposioDeps } from "../composio/client";
import { checkAccount, composioCredential, composioToError, readComposioCredential, releaseAccount } from "../composio/shared";
import { composioSignIn } from "../composio/sign-in";
import { testQuery, type SearchAnalyticsQuery } from "../searchconsole/client";
import { queryTool } from "../searchconsole/source";
import type { ConnectionSource, SourceTool } from "../types";

import { searchConsolev2Catalog, type SearchConsolev2Config } from "./catalog";
import { querySignedIn, SEARCH_CONSOLE_TOOLKIT } from "./composio";

/** Tests only: where Composio calls go. */
export const searchConsolev2Deps: { composio?: ComposioDeps } = {};

// The legacy source's tool, with the same arguments and results, run as the sign-in under v2's own name.
const query: SourceTool<SearchConsolev2Config, SearchAnalyticsQuery> = {
  ...queryTool,
  name: "searchconsolev2_query",
  execute: (connection, args, { caller, signal }) =>
    querySignedIn(connection, args, appConfig().searchConsole.maxRows[caller], signal, searchConsolev2Deps.composio),
};

export const searchConsolev2Source: ConnectionSource<SearchConsolev2Config> = {
  ...searchConsolev2Catalog,
  credential: composioCredential(searchConsolev2Catalog.label, "composio-searchconsole"),
  async test(config, credential, signal) {
    // The account must be this sign-in's and active, and able to read the property typed in: a query proves both.
    await checkAccount(SEARCH_CONSOLE_TOOLKIT, readComposioCredential(credential), searchConsolev2Deps.composio, signal);
    await querySignedIn({ id: "", name: "", config, credential }, testQuery(), 1, signal ?? new AbortController().signal, searchConsolev2Deps.composio);
    return [];
  },
  available: () => isConfigured(SEARCH_CONSOLE_TOOLKIT, searchConsolev2Deps.composio),
  release: (credential) => releaseAccount(credential, searchConsolev2Deps.composio),
  signIn: composioSignIn(SEARCH_CONSOLE_TOOLKIT, () => searchConsolev2Deps.composio),
  toError: (error) => {
    // Google's refusal to read the property comes back as a failed tool run: told apart by Google's own words.
    if (
      error instanceof ComposioError &&
      error.toolkit === SEARCH_CONSOLE_TOOLKIT &&
      error.code === "bad_request" &&
      /PERMISSION_DENIED|sufficient permission/i.test(error.detail ?? "")
    ) {
      return {
        status: "invalid",
        error: {
          code: "access_denied",
          field: "siteUrl",
          message: "Your Google account can't read this property. Check it's written exactly as Search Console shows it, or ask its owner to add you under Settings → Users and permissions.",
        },
      };
    }
    return composioToError({ toolkit: SEARCH_CONSOLE_TOOLKIT, label: searchConsolev2Catalog.label }, error);
  },
  tools: [query],
};
