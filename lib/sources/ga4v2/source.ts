import "server-only";

import { z } from "zod";

import { config as appConfig } from "@/config";

import { ComposioError, isConfigured, type ComposioDeps } from "../composio/client";
import { checkAccount, composioCredential, composioToError, readComposioCredential, releaseAccount } from "../composio/shared";
import { composioSignIn } from "../composio/sign-in";
import type { FieldOptions, Ga4Report } from "../ga4/client";
import { fieldsParameters, fieldsTool, reportParameters, reportTool } from "../ga4/source";
import type { ConnectionSource, SourceTool } from "../types";

import { ga4v2Catalog, type Ga4v2Config } from "./catalog";
import { GA4_TOOLKIT, listSignedInFields, listSignedInProperties, runSignedInReport } from "./composio";

/** Tests only: where Composio calls go. */
export const ga4v2Deps: { composio?: ComposioDeps } = {};

/** Which property a query reads: one the sign-in can, from ga4v2_properties. A plain pattern: tool schemas become JSON Schema. */
const propertyId = z
  .string()
  .regex(/^(properties\/)?\d{4,15}$/, "Use a propertyId from ga4v2_properties (numbers, not the G- measurement ID).")
  .describe("The GA4 property, from ga4v2_properties.");

type WithProperty<Args> = Args & { propertyId: string };

const propertiesTool: SourceTool<Ga4v2Config, Record<string, never>> = {
  name: "ga4v2_properties",
  description: "The Google Analytics 4 properties this sign-in can read: propertyId (for ga4v2_report and ga4v2_fields), name, account and type.",
  parameters: z.object({}),
  output: {
    columns: ["propertyId", "name", "account", "type"],
    rows: [{ propertyId: "123456789", name: "acme.com", account: "Acme", type: "PROPERTY_TYPE_ORDINARY" }],
    truncated: false,
  },
  callers: ["agent"],
  execute: (connection, _args, { signal }) => listSignedInProperties(connection, signal, ga4v2Deps.composio),
};

// The legacy source's report and fields tools, run as the sign-in on the property the query names.
const report: SourceTool<Ga4v2Config, WithProperty<Ga4Report>> = {
  ...reportTool,
  name: "ga4v2_report",
  description: reportTool.description
    .replace("on the connection's property", "on one property (propertyId, from ga4v2_properties)")
    .replaceAll("ga4_fields", "ga4v2_fields"),
  parameters: reportParameters.extend({ propertyId }),
  execute: (connection, { propertyId: property, ...args }, { caller, signal }) =>
    runSignedInReport(connection, property, args, appConfig().googleAnalytics.maxRows[caller], signal, ga4v2Deps.composio),
};

const fields: SourceTool<Ga4v2Config, WithProperty<FieldOptions>> = {
  ...fieldsTool,
  name: "ga4v2_fields",
  description: fieldsTool.description.replace("this GA4 property offers", "a GA4 property offers (propertyId, from ga4v2_properties)"),
  parameters: fieldsParameters.extend({ propertyId }),
  execute: (connection, { propertyId: property, ...options }, { signal }) =>
    listSignedInFields(connection, property, options, signal, ga4v2Deps.composio),
};

export const ga4v2Source: ConnectionSource<Ga4v2Config> = {
  ...ga4v2Catalog,
  credential: composioCredential(ga4v2Catalog.label, "composio-ga4"),
  async test(config, credential, signal) {
    // The account must be this sign-in's and active, and Google must answer as it: listing its properties proves both.
    await checkAccount(GA4_TOOLKIT, readComposioCredential(credential), ga4v2Deps.composio, signal);
    await listSignedInProperties({ id: "", name: "", config, credential }, signal ?? new AbortController().signal, ga4v2Deps.composio);
    return [];
  },
  available: () => isConfigured(GA4_TOOLKIT, ga4v2Deps.composio),
  release: (credential) => releaseAccount(credential, ga4v2Deps.composio),
  signIn: composioSignIn(GA4_TOOLKIT, () => ga4v2Deps.composio),
  toError: (error) => {
    // A property the sign-in can't read fails that query, not the connection: Google's refusal, told apart by its own words.
    if (error instanceof ComposioError && error.toolkit === GA4_TOOLKIT && error.code === "bad_request" && /PERMISSION_DENIED|sufficient permissions/i.test(error.detail ?? "")) {
      return {
        status: "unavailable",
        error: { code: "access_denied", message: "This Google account can't read that GA4 property. Use a propertyId from ga4v2_properties." },
      };
    }
    return composioToError({ toolkit: GA4_TOOLKIT, label: ga4v2Catalog.label }, error);
  },
  tools: [propertiesTool, report, fields],
};
