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

/** The most items Google returns in one page of each list. */
const PAGE_SIZE = { accounts: 20, locations: 100, keywords: 100 } as const;

/** The most accounts read. Past it, the rest are left out with a warning in our logs. */
const MAX_ACCOUNTS = 200;
/** The most locations read from one account when looking for a location's account. */
const MAX_LOCATIONS_PER_ACCOUNT = 10_000;
/** The most search keywords read, all of which are sorted before any are returned. */
const MAX_KEYWORDS = 10_000;

type PagedRequest = {
  /** The Composio tool to call. */
  tool: string;
  /** Its arguments, apart from page_size and cursor. */
  args: Record<string, unknown>;
  /** Where each page's items are in the response, e.g. "locations". */
  itemsKey: string;
  /** The most items Google returns in one page. */
  pageSize: number;
  /** Stop once this many items have been read. */
  limit: number;
};

/**
 * Reads a list that Google returns in pages, one page after another, until
 * it ends or `limit` items have been read. `hasMore` says whether pages were
 * left unread because of the limit.
 */
async function readPages(
  connection: Parameters<typeof runAs>[1],
  request: PagedRequest,
  signal: AbortSignal,
): Promise<{ items: Record<string, unknown>[]; hasMore: boolean }> {
  const items: Record<string, unknown>[] = [];
  let cursor: string | undefined;

  while (items.length < request.limit) {
    const pageSize = Math.min(request.pageSize, request.limit - items.length);
    const args = { ...request.args, page_size: pageSize, ...(cursor && { cursor }) };
    const data = await run(connection, request.tool, args, signal);

    const page = isRecord(data) ? data : {};
    items.push(...records(page[request.itemsKey]));

    const nextCursor = text(page.next_cursor);
    const isLastPage = page.has_more !== true || nextCursor === null;
    if (isLastPage) return { items, hasMore: false };
    cursor = nextCursor;
  }

  return { items, hasMore: true };
}

/**
 * The accounts this sign-in can see (accounts/…): the person's own, and the
 * groups and organizations they manage locations in.
 */
async function listAccounts(connection: Parameters<typeof runAs>[1], signal: AbortSignal): Promise<string[]> {
  const { items: accounts, hasMore } = await readPages(
    connection,
    { tool: TOOLS.accounts, args: {}, itemsKey: "accounts", pageSize: PAGE_SIZE.accounts, limit: MAX_ACCOUNTS },
    signal,
  );
  if (hasMore) {
    // The locations of the accounts left out won't be listed.
    logWarning("googlebusiness.accounts_capped", { accounts: accounts.length, limit: MAX_ACCOUNTS });
  }
  return accounts.map((account) => text(account.name)).filter((name): name is string => name !== null);
}

/** Up to `limit` of one account's locations. Google names each locations/…, without the account. */
function listLocations(connection: Parameters<typeof runAs>[1], account: string, limit: number, signal: AbortSignal) {
  return readPages(
    connection,
    {
      tool: TOOLS.locations,
      args: { account_name: account, read_mask: "name,title,storeCode,storefrontAddress,websiteUri" },
      itemsKey: "locations",
      pageSize: PAGE_SIZE.locations,
      limit,
    },
    signal,
  );
}

/**
 * The account a location is under (accounts/…), which the reviews API needs.
 * When the location came without its account, looks through each of the
 * sign-in's accounts for it.
 */
async function accountOf(connection: Parameters<typeof runAs>[1], place: string, signal: AbortSignal): Promise<string> {
  const { account, location } = parseLocation(place);
  if (account) return account;

  for (const candidate of await listAccounts(connection, signal)) {
    const { items: locations } = await listLocations(connection, candidate, MAX_LOCATIONS_PER_ACCOUNT, signal);
    const isUnderThisAccount = locations.some((found) => text(found.name) === location);
    if (isUnderThisAccount) return candidate;
  }

  throw new ComposioError("bad_request", `This sign-in doesn't manage ${location}. Use a location from googlebusiness_locations.`, GOOGLE_BUSINESS_TOOLKIT);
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
    // Account by account, not all at once with accounts/-: Google names a
    // location without its account, and the reviews API needs the account.
    const rowLimit = appConfig().composio.maxRows[caller];
    const rows: Record<string, unknown>[] = [];
    const listed = new Set<string>();
    let truncated = false;

    for (const account of await listAccounts(connection, signal)) {
      if (rows.length >= rowLimit) {
        truncated = true;
        break;
      }

      const { items: locations, hasMore } = await listLocations(connection, account, rowLimit - rows.length, signal);
      if (hasMore) truncated = true;

      for (const place of locations) {
        const name = text(place.name);
        // A location in both a person's own account and a group they manage is listed once, under the first.
        if (!name || listed.has(name)) continue;
        listed.add(name);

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
    // Read every page, not only as many rows as the caller gets: the keywords
    // with the most impressions could be on any page, so all are sorted first.
    const { items: keywordCounts, hasMore } = await readPages(
      connection,
      {
        tool: TOOLS.keywords,
        args: { location_name: parseLocation(place).location, start_month: startMonth, end_month: endMonth },
        itemsKey: "search_keyword_counts",
        pageSize: PAGE_SIZE.keywords,
        limit: MAX_KEYWORDS,
      },
      signal,
    );
    if (hasMore) {
      logWarning("googlebusiness.keywords_capped", { keywords: keywordCounts.length, limit: MAX_KEYWORDS });
    }

    const sorted = toKeywordRows({ search_keyword_counts: keywordCounts });
    const rowLimit = appConfig().composio.maxRows[caller];
    return {
      columns: ["keyword", "impressions", "below"],
      rows: sorted.slice(0, rowLimit),
      truncated: hasMore || sorted.length > rowLimit,
    };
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
