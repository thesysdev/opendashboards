import type { ConnectionType } from "@/lib/sources/catalog";

import { DISCOVERY_PROMPT } from "./discovery-prompt";

/**
 * Onboarding's first question, "Where's your data?": each answer is both what
 * someone builds dashboards about and the sources they connect for it. It
 * decides the connect step and the new app's first message.
 */
export type PickKey = "seo" | "ads" | "database" | "mcp";

export type Pick = {
  key: PickKey;
  title: string;
  blurb: string;
  /** The sources it connects, by their key in the catalog (a Postgres flavor's is its own, like "supabase"). */
  sources: string[];
};

export const PICKS: Pick[] = [
  {
    key: "seo",
    title: "Google Analytics, Search Console + Business Profile",
    blurb: "Traffic, search and local performance for each client",
    sources: ["ga4v2", "searchconsolev2", "googlebusiness"],
  },
  { key: "ads", title: "Google Ads + Meta Ads", blurb: "Spend, conversions, CPA and ROAS across platforms", sources: ["googleads", "metaads"] },
  { key: "database", title: "Supabase or Postgres", blurb: "Your product database: signups, usage, revenue", sources: ["supabase", "postgres"] },
  { key: "mcp", title: "MCP Server", blurb: "Linear, Stripe, Jira, GitHub and more", sources: ["mcp"] },
];

/** What a landing page link may preselect: `?use=seo`. */
export const isPickKey = (value: string | null): value is PickKey => PICKS.some((pick) => pick.key === value);

/** The pick a connection belongs to, by its source, to pick up where a sign-in left off. */
export function pickOfType(type: ConnectionType): PickKey | null {
  if (type === "ga4v2" || type === "searchconsolev2" || type === "googlebusiness") return "seo";
  if (type === "googleads" || type === "metaads") return "ads";
  if (type === "postgres") return "database";
  if (type === "mcp") return "mcp";
  return null;
}

/**
 * The new app's first message. SEO and ads have a report of their own, asking
 * only for what's connected; everything else starts by exploring the data.
 */
export function firstPrompt(types: ConnectionType[]): string {
  const has = (type: ConnectionType) => types.includes(type);
  if (types.length && types.every((type) => pickOfType(type) === "seo")) {
    const parts = [
      has("ga4v2") && "sessions, users and conversions from Google Analytics",
      has("searchconsolev2") && "clicks, impressions, CTR and average position from Search Console, with the top queries and pages",
      has("googlebusiness") && "calls, direction requests, website clicks and reviews from Business Profile",
    ].filter(Boolean);
    return `Build a monthly SEO report: ${parts.join("; ")}. Compare each with the previous month.`;
  }
  if (types.length && types.every((type) => pickOfType(type) === "ads")) {
    const platforms = [has("googleads") && "Google Ads", has("metaads") && "Meta Ads"].filter(Boolean).join(" and ");
    return `Build a cross-channel ad performance report across my ${platforms} accounts: spend, conversions, CPA and ROAS by platform and by campaign for the last 30 days, compared with the 30 days before.`;
  }
  return DISCOVERY_PROMPT;
}
