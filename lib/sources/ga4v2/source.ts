import "server-only";

import { config as appConfig } from "@/config";

import { ComposioError, isConfigured, type ComposioDeps } from "../composio/client";
import { checkAccount, composioCredential, composioToError, readComposioCredential, releaseAccount } from "../composio/shared";
import { composioSignIn } from "../composio/sign-in";
import { TEST_REPORT, type FieldOptions, type Ga4Report } from "../ga4/client";
import { fieldsTool, reportTool } from "../ga4/source";
import type { ConnectionSource, SourceTool } from "../types";

import { ga4v2Catalog, type Ga4v2Config } from "./catalog";
import { GA4_TOOLKIT, listSignedInFields, runSignedInReport } from "./composio";

/** Tests only: where Composio calls go. */
export const ga4v2Deps: { composio?: ComposioDeps } = {};

// The legacy source's tools, with the same arguments and results, run as the sign-in under v2's own names.
const report: SourceTool<Ga4v2Config, Ga4Report> = {
  ...reportTool,
  name: "ga4v2_report",
  description: reportTool.description.replaceAll("ga4_fields", "ga4v2_fields"),
  execute: (connection, args, { caller, signal }) =>
    runSignedInReport(connection, args, appConfig().googleAnalytics.maxRows[caller], signal, ga4v2Deps.composio),
};

const fields: SourceTool<Ga4v2Config, FieldOptions> = {
  ...fieldsTool,
  name: "ga4v2_fields",
  execute: (connection, options, { signal }) => listSignedInFields(connection, options, signal, ga4v2Deps.composio),
};

export const ga4v2Source: ConnectionSource<Ga4v2Config> = {
  ...ga4v2Catalog,
  credential: composioCredential(ga4v2Catalog.label, "composio-ga4"),
  async test(config, credential, signal) {
    // The account must be this sign-in's and active, and able to read the property typed in: a report proves both.
    await checkAccount(GA4_TOOLKIT, readComposioCredential(credential), ga4v2Deps.composio, signal);
    await runSignedInReport({ id: "", name: "", config, credential }, TEST_REPORT, 1, signal ?? new AbortController().signal, ga4v2Deps.composio);
    return [];
  },
  available: () => isConfigured(GA4_TOOLKIT, ga4v2Deps.composio),
  release: (credential) => releaseAccount(credential, ga4v2Deps.composio),
  signIn: composioSignIn(GA4_TOOLKIT, () => ga4v2Deps.composio),
  toError: (error) => {
    // Google's refusal to read the property comes back as a failed tool run: told apart by Google's own words.
    if (error instanceof ComposioError && error.toolkit === GA4_TOOLKIT && error.code === "bad_request" && /PERMISSION_DENIED|sufficient permissions/i.test(error.detail ?? "")) {
      return {
        status: "invalid",
        error: {
          code: "access_denied",
          field: "propertyId",
          message: "Your Google account can't read this property. Check the property ID, or ask its admin to add you in Admin → Property access management (Viewer is enough).",
        },
      };
    }
    return composioToError({ toolkit: GA4_TOOLKIT, label: ga4v2Catalog.label }, error);
  },
  tools: [report, fields],
};
