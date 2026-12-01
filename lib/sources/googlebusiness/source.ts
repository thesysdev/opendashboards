import "server-only";

import { z } from "zod";

import { config as appConfig } from "@/config";
import { logWarning } from "@/lib/log";

import { ComposioError, isConfigured, isRecord, type ComposioDeps } from "../composio/client";
import { composioSignIn } from "../composio/sign-in";
import { checkAccount, composioCredential, composioToError, readComposioCredential, releaseAccount, runAs } from "../composio/shared";
import type { ConnectionSource, QueryResult, SourceTool } from "../types";

import { googleBusinessCatalog, type GoogleBusinessConfig } from "./catalog";

/**
 * Google Business Profile through Composio. Read-only, enforced here and only
 * here: Google has one scope for it (business.manage), with no read-only
 * version, so every sign-in could also reply to reviews or change the
 * listing, and Composio's toolkit has tools that do. Only the read tools
 * below are ever called (each tagged readOnlyHint by Composio).
 */

export const GOOGLE_BUSINESS_TOOLKIT = "google_business_profile";

const TOOLS = {
  accounts: "GOOGLE_BUSINESS_PROFILE_GET_ACCOUNTS",
  locations: "GOOGLE_BUSINESS_PROFILE_LIST_LOCATIONS",
  metrics: "GOOGLE_BUSINESS_PROFILE_GET_DAILY_METRICS",
  reviews: "GOOGLE_BUSINESS_PROFILE_GET_REVIEWS",
  keywords: "GOOGLE_BUSINESS_PROFILE_LIST_SEARCH_KEYWORD_IMPRESSIONS",
} as const;

/** Tests only: where Composio calls go. */
export const googleBusinessDeps: { composio?: ComposioDeps } = {};

const run = (connection: Parameters<typeof runAs>[1], slug: string, args: Record<string, unknown>, signal: AbortSignal) =>
  runAs(GOOGLE_BUSINESS_TOOLKIT, connection, slug, args, signal, googleBusinessDeps.composio);

/**
 * A location as googlebusiness_locations lists it (accounts/1/locations/2),
 * or without its account (locations/2, or 2). A plain pattern: tool schemas
 * become JSON Schema.
 */
const location = z
  .string()
  .regex(/^(accounts\/\d{1,30}\/locations\/|locations\/)?\d{1,30}$/, "Use a location from googlebusiness_locations, e.g. accounts/111/locations/1234567890.")
  .describe("The location, from googlebusiness_locations (accounts/…/locations/…).");

/** A location's account (accounts/1), if given, and its own name (locations/2), the one metrics and keywords take. */
function parseLocation(value: string): { account: string | null; location: string } {
  const [, account, id] = /^(?:accounts\/(\d+)\/)?(?:locations\/)?(\d+)$/.exec(value) ?? [];
  if (!id) throw new ComposioError("bad_request", `Use a location from googlebusiness_locations, not ${value}.`, GOOGLE_BUSINESS_TOOLKIT);
  return { account: account ? `accounts/${account}` : null, location: `locations/${id}` };
}

/** Google's limit for one page of accounts. */
const ACCOUNT_PAGE = 20;
/** Pages of accounts read at most: 200 accounts. */
const MAX_ACCOUNT_PAGES = 10;
/** Google's limit for one page of locations. */
const LOCATION_PAGE = 100;
/** Google's limit for one page of search keywords. */
const KEYWORD_PAGE = 100;
/** Search keywords read at most, to sort: 100 pages. */
const MAX_KEYWORDS = 10_000;

/**
 * The accounts this sign-in can see (accounts/…): the person's own, and the
 * groups and organizations they manage locations in. Past the cap the rest
 * are left out, with a warning in our logs: their locations won't list.
 */
async function listAccounts(connection: Parameters<typeof runAs>[1], signal: AbortSignal): Promise<string[]> {
  const names: string[] = [];
  let cursor: string | undefined;
  for (let page = 0; page < MAX_ACCOUNT_PAGES; page++) {
    const data = await run(connection, TOOLS.accounts, { page_size: ACCOUNT_PAGE, ...(cursor && { cursor }) }, signal);
    const body = isRecord(data) ? data : {};
    names.push(...records(body.accounts).map((account) => text(account.name)).filter((name): name is string => name !== null));
    cursor = text(body.next_cursor) ?? undefined;
    if (body.has_more !== true || !cursor) return names;
  }
  logWarning("googlebusiness.accounts_capped", { accounts: names.length, limit: ACCOUNT_PAGE * MAX_ACCOUNT_PAGES });
  return names;
}

/** One account's locations, up to `max`. Google names them locations/…, without the account. */
async function listLocations(
  connection: Parameters<typeof runAs>[1],
  account: string,
  max: number,
  signal: AbortSignal,
): Promise<{ locations: Record<string, unknown>[]; more: boolean }> {
  const locations: Record<string, unknown>[] = [];
  let cursor: string | undefined;
  let more = false;
  do {
    const data = await run(
      connection,
      TOOLS.locations,
      { account_name: account, read_mask: "name,title,storeCode,storefrontAddress,websiteUri", page_size: Math.min(LOCATION_PAGE, max - locations.length), ...(cursor && { cursor }) },
      signal,
    );
    const body = isRecord(data) ? data : {};
    locations.push(...records(body.locations));
    cursor = text(body.next_cursor) ?? undefined;
    more = body.has_more === true && cursor !== undefined;
  } while (more && locations.length < max);
  return { locations, more };
}

/**
 * The account a location is under, for the APIs that name it
 * accounts/…/locations/… (reviews). Searches the sign-in's accounts when the
 * location came without one.
 */
async function accountOf(connection: Parameters<typeof runAs>[1], place: string, signal: AbortSignal): Promise<string> {
  const { account, location: name } = parseLocation(place);
  if (account) return account;
  for (const candidate of await listAccounts(connection, signal)) {
    let cursor: string | undefined;
    do {
      const data = await run(connection, TOOLS.locations, { account_name: candidate, read_mask: "name", page_size: LOCATION_PAGE, ...(cursor && { cursor }) }, signal);
      const body = isRecord(data) ? data : {};
      if (records(body.locations).some((found) => text(found.name) === name)) return candidate;
      cursor = body.has_more === true ? (text(body.next_cursor) ?? undefined) : undefined;
    } while (cursor);
  }
  throw new ComposioError("bad_request", `This sign-in doesn't manage ${name}. Use a location from googlebusiness_locations.`, GOOGLE_BUSINESS_TOOLKIT);
}

const DAY = /^\d{4}-\d{2}-\d{2}$/;
const MONTH = /^\d{4}-\d{2}$/;

/** Google's daily metrics, as the Performance API names them. */
export const DAILY_METRICS = [
  "BUSINESS_IMPRESSIONS_DESKTOP_MAPS",
  "BUSINESS_IMPRESSIONS_DESKTOP_SEARCH",
  "BUSINESS_IMPRESSIONS_MOBILE_MAPS",
  "BUSINESS_IMPRESSIONS_MOBILE_SEARCH",
  "BUSINESS_CONVERSATIONS",
  "BUSINESS_DIRECTION_REQUESTS",
  "CALL_CLICKS",
  "WEBSITE_CLICKS",
  "BUSINESS_BOOKINGS",
  "BUSINESS_FOOD_ORDERS",
  "BUSINESS_FOOD_MENU_CLICKS",
] as const;

const records = (value: unknown): Record<string, unknown>[] => (Array.isArray(value) ? value.filter(isRecord) : []);
const text = (value: unknown): string | null => (typeof value === "string" && value ? value : null);
const number = (value: unknown): number | null => {
  const parsed = typeof value === "number" ? value : typeof value === "string" && value ? Number(value) : NaN;
  return Number.isFinite(parsed) ? parsed : null;
};

/**
 * Daily metrics as one row per day, one column per metric. Google leaves a
 * day's value out when it's zero, so a missing value is 0. Exported for tests.
 */
export function toMetricRows(data: unknown, metrics: readonly string[], maxRows: number): QueryResult {
  const byDate = new Map<string, Record<string, unknown>>();
  for (const series of records(isRecord(data) ? data.metric_time_series : undefined)) {
    const metric = text(series.daily_metric);
    if (!metric) continue;
    for (const point of records(series.dated_values)) {
      const date = isRecord(point.date) ? point.date : {};
      const [year, month, day] = [number(date.year), number(date.month), number(date.day)];
      if (year === null || month === null || day === null) continue;
      const key = `${year}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
      const row = byDate.get(key) ?? { date: key, ...Object.fromEntries(metrics.map((name) => [name, 0])) };
      row[metric] = number(point.value) ?? 0;
      byDate.set(key, row);
    }
  }
  const rows = [...byDate.values()].sort((a, b) => String(a.date).localeCompare(String(b.date)));
  return { columns: ["date", ...metrics], rows: rows.slice(0, maxRows), truncated: rows.length > maxRows };
}

const STARS: Record<string, number> = { ONE: 1, TWO: 2, THREE: 3, FOUR: 4, FIVE: 5 };

/** Reviews as rows, newest first as Google sends them. Exported for tests. */
export function toReviewRows(reviews: unknown[]): Record<string, unknown>[] {
  return records(reviews).map((review) => {
    const reply = isRecord(review.review_reply) ? review.review_reply : null;
    return {
      createTime: text(review.create_time),
      starRating: STARS[String(review.star_rating)] ?? null,
      comment: text(review.comment),
      reviewer: isRecord(review.reviewer) ? text(review.reviewer.display_name) : null,
      replied: Boolean(reply && text(reply.comment)),
      replyTime: reply ? text(reply.update_time) : null,
    };
  });
}

/**
 * Search keywords as rows. Below Google's privacy threshold there's no count,
 * only the threshold it's under. Exported for tests.
 */
export function toKeywordRows(data: unknown): Record<string, unknown>[] {
  const rows = records(isRecord(data) ? data.search_keyword_counts : undefined).map((count) => {
    const insights = isRecord(count.insights_value) ? count.insights_value : {};
    return { keyword: text(count.search_keyword), impressions: number(insights.value), below: number(insights.threshold) };
  });
  // Most impressions first; those under the threshold last.
  return rows.sort((a, b) => (b.impressions ?? -1) - (a.impressions ?? -1));
}

const locationsTool: SourceTool<GoogleBusinessConfig, Record<string, never>> = {
  name: "googlebusiness_locations",
  description:
    "The Google Business Profile locations this sign-in manages: location (accounts/…/locations/…, for the other googlebusiness tools), title, store code, city and website. " +
    "No rows means the Google account manages no locations: say so rather than guessing one.",
  parameters: z.object({}),
  output: {
    columns: ["location", "title", "storeCode", "city", "website"],
    rows: [
      { location: "accounts/111/locations/1234567890", title: "Acme Bakery, Indiranagar", storeCode: "BLR-01", city: "Bengaluru", website: "https://acme.example" },
    ],
    truncated: false,
  },
  callers: ["agent"],
  async execute(connection, _args, { signal, caller }) {
    // Account by account, not accounts/-: Google names a location without its account, and reviews need it.
    const max = appConfig().composio.maxRows[caller];
    const rows: Record<string, unknown>[] = [];
    const seen = new Set<string>();
    let truncated = false;
    for (const account of await listAccounts(connection, signal)) {
      if (rows.length >= max) {
        truncated = true;
        break;
      }
      const { locations, more } = await listLocations(connection, account, max - rows.length, signal);
      truncated ||= more;
      for (const place of locations) {
        const name = text(place.name);
        // A location in both a person's account and a group they manage is listed once, under the first.
        if (!name || seen.has(name)) continue;
        seen.add(name);
        const address = isRecord(place.storefront_address) ? place.storefront_address : isRecord(place.storefrontAddress) ? place.storefrontAddress : {};
        rows.push({
          location: `${account}/${name}`,
          title: text(place.title),
          storeCode: text(place.store_code ?? place.storeCode),
          city: text(address.locality),
          website: text(place.website_uri ?? place.websiteUri),
        });
      }
    }
    return { columns: ["location", "title", "storeCode", "city", "website"], rows, truncated };
  },
};

type MetricsArgs = { location: string; metrics: (typeof DAILY_METRICS)[number][]; startDate: string; endDate: string };

const metricsTool: SourceTool<GoogleBusinessConfig, MetricsArgs> = {
  name: "googlebusiness_metrics",
  description:
    "Daily performance of one Google Business Profile location: how often it was seen and what people did. Metrics: " +
    "BUSINESS_IMPRESSIONS_{DESKTOP,MOBILE}_{MAPS,SEARCH} (profile views on Maps or Search), CALL_CLICKS, WEBSITE_CLICKS, " +
    "BUSINESS_DIRECTION_REQUESTS, BUSINESS_CONVERSATIONS (messages), BUSINESS_BOOKINGS, BUSINESS_FOOD_ORDERS, BUSINESS_FOOD_MENU_CLICKS. " +
    "Dates are YYYY-MM-DD, inclusive; Google keeps about 18 months and the last few days fill in late. " +
    "Returns { columns, rows, truncated }: one row per day, one column per metric.",
  parameters: z.object({
    location,
    metrics: z.array(z.enum(DAILY_METRICS)).min(1).max(DAILY_METRICS.length),
    startDate: z.string().regex(DAY),
    endDate: z.string().regex(DAY),
  }),
  output: {
    columns: ["date", "CALL_CLICKS", "WEBSITE_CLICKS", "BUSINESS_DIRECTION_REQUESTS"],
    rows: [{ date: "2026-11-01", CALL_CLICKS: 12, WEBSITE_CLICKS: 31, BUSINESS_DIRECTION_REQUESTS: 9 }],
    truncated: false,
  },
  callers: ["agent", "dashboard"],
  async execute(connection, { location: place, metrics, startDate, endDate }, { signal, caller }) {
    const data = await run(connection, TOOLS.metrics, { location_name: parseLocation(place).location, daily_metrics: metrics, start_date: startDate, end_date: endDate }, signal);
    return toMetricRows(data, metrics, appConfig().composio.maxRows[caller]);
  },
};

type ReviewsArgs = { location: string; orderBy?: "updateTime desc" | "rating" | "rating desc"; limit?: number };

/** Reviews come 50 to a page. */
const REVIEW_PAGE = 50;

const reviewsTool: SourceTool<GoogleBusinessConfig, ReviewsArgs> = {
  name: "googlebusiness_reviews",
  description:
    "Reviews of one verified Google Business Profile location: createTime, starRating (1-5), comment, reviewer, and whether and when it was replied to. " +
    "Newest first unless orderBy says otherwise. Returns { columns, rows, truncated, averageRating, totalReviewCount }: " +
    "averageRating and totalReviewCount are for all of the location's reviews, not only the rows returned.",
  parameters: z.object({
    location,
    orderBy: z.enum(["updateTime desc", "rating", "rating desc"]).optional(),
    limit: z.number().int().min(1).max(1_000).optional(),
  }),
  output: {
    columns: ["createTime", "starRating", "comment", "reviewer", "replied", "replyTime"],
    rows: [{ createTime: "2026-11-02T10:15:00Z", starRating: 5, comment: "Great croissants.", reviewer: "Asha", replied: true, replyTime: "2026-11-03T08:00:00Z" }],
    truncated: false,
    averageRating: 4.6,
    totalReviewCount: 213,
  },
  callers: ["agent", "dashboard"],
  async execute(connection, { location: place, orderBy, limit }, { signal, caller }) {
    const want = Math.min(limit ?? appConfig().composio.maxRows[caller], appConfig().composio.maxRows[caller]);
    const rows: Record<string, unknown>[] = [];
    let cursor: string | undefined;
    let more = false;
    let summary: { averageRating: number | null; totalReviewCount: number | null } = { averageRating: null, totalReviewCount: null };
    // Reviews are the one API that names a location with its account: accounts/…/locations/….
    const name = `${await accountOf(connection, place, signal)}/${parseLocation(place).location}`;
    do {
      const data = await run(
        connection,
        TOOLS.reviews,
        { location_name: name, page_size: Math.min(REVIEW_PAGE, want - rows.length), ...(orderBy && { order_by: orderBy }), ...(cursor && { cursor }) },
        signal,
      );
      const page = isRecord(data) ? data : {};
      summary = { averageRating: number(page.average_rating), totalReviewCount: number(page.total_review_count) };
      rows.push(...toReviewRows(records(page.reviews)));
      cursor = text(page.next_cursor) ?? undefined;
      more = page.has_more === true && cursor !== undefined;
    } while (more && rows.length < want);
    return {
      columns: ["createTime", "starRating", "comment", "reviewer", "replied", "replyTime"],
      rows: rows.slice(0, want),
      truncated: more || rows.length > want,
      ...summary,
    };
  },
};

type KeywordsArgs = { location: string; startMonth: string; endMonth: string };

const keywordsTool: SourceTool<GoogleBusinessConfig, KeywordsArgs> = {
  name: "googlebusiness_keywords",
  description:
    "The Google searches that showed one Business Profile location, with monthly impressions summed over the months asked (YYYY-MM, inclusive). " +
    "A keyword below Google's privacy threshold has no count: impressions is null and below is the number it's under. " +
    "Returns { columns, rows, truncated }, most impressions first.",
  parameters: z.object({ location, startMonth: z.string().regex(MONTH), endMonth: z.string().regex(MONTH) }),
  output: {
    columns: ["keyword", "impressions", "below"],
    rows: [
      { keyword: "bakery near me", impressions: 1840, below: null },
      { keyword: "acme croissant", impressions: null, below: 15 },
    ],
    truncated: false,
  },
  callers: ["agent", "dashboard"],
  async execute(connection, { location: place, startMonth, endMonth }, { signal, caller }) {
    // Every page up to the cap, not only the caller's rows: "most impressions first" needs them all to sort.
    const counts: unknown[] = [];
    let cursor: string | undefined;
    let more = false;
    do {
      const data = await run(
        connection,
        TOOLS.keywords,
        { location_name: parseLocation(place).location, start_month: startMonth, end_month: endMonth, page_size: KEYWORD_PAGE, ...(cursor && { cursor }) },
        signal,
      );
      const body = isRecord(data) ? data : {};
      counts.push(...records(body.search_keyword_counts));
      cursor = text(body.next_cursor) ?? undefined;
      more = body.has_more === true && cursor !== undefined;
    } while (more && counts.length < MAX_KEYWORDS);
    if (more) logWarning("googlebusiness.keywords_capped", { keywords: counts.length, limit: MAX_KEYWORDS });
    const rows = toKeywordRows({ search_keyword_counts: counts });
    const max = appConfig().composio.maxRows[caller];
    return { columns: ["keyword", "impressions", "below"], rows: rows.slice(0, max), truncated: more || rows.length > max };
  },
};

export const googleBusinessSource: ConnectionSource<GoogleBusinessConfig> = {
  ...googleBusinessCatalog,
  credential: composioCredential(googleBusinessCatalog.label, "composio-googlebusiness"),
  async test(config, credential, signal) {
    // The account must be this sign-in's and active, and Google must answer as it: one page of its accounts proves both.
    await checkAccount(GOOGLE_BUSINESS_TOOLKIT, readComposioCredential(credential), googleBusinessDeps.composio, signal);
    await run({ id: "", name: "", config, credential }, TOOLS.accounts, { page_size: 1 }, signal ?? new AbortController().signal);
    return [];
  },
  available: () => isConfigured(GOOGLE_BUSINESS_TOOLKIT, googleBusinessDeps.composio),
  release: (credential) => releaseAccount(credential, googleBusinessDeps.composio),
  signIn: composioSignIn(GOOGLE_BUSINESS_TOOLKIT, () => googleBusinessDeps.composio),
  toError: (error) => composioToError({ toolkit: GOOGLE_BUSINESS_TOOLKIT, label: googleBusinessCatalog.label }, error),
  tools: [locationsTool, metricsTool, reviewsTool, keywordsTool],
};
