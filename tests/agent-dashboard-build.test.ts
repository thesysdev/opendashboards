import { OpenUIApiError } from "@openuidev/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

/** Stands in for OpenUI Cloud's streamed build: the messages it yields, in order, then the error it throws, if any. */
let messages: string[] = [];
let failure: Error | undefined;
const record = vi.fn(async () => ({ id: "row" }));
const share = vi.fn(async () => true);

vi.mock("@/lib/dashboards", () => ({
  // Cloud's real messages carry a content line; here a message names its dashboard as "id=…".
  artifactOf: (response: string) => {
    const id = /id=(\S+)/.exec(response)?.[1];
    return id ? { id } : null;
  },
  getDashboards: () => ({
    create: (_params: unknown, _context: unknown, options: { stream?: boolean }) => {
      expect(options.stream).toBe(true);
      return (async function* () {
        yield* messages;
        if (failure) throw failure;
      })();
    },
  }),
  getDashboardService: () => ({ record }),
  shareDashboardsWithApp: share,
  deleteDashboard: vi.fn(),
  readDashboard: vi.fn(),
}));
vi.mock("@/lib/analytics", () => ({ track: vi.fn() }));

const { agentTools } = await import("@/lib/agent");
const { BILLING_REFUSED, isBillingRefusal } = await import("@/lib/agent/refusals");

const input = JSON.stringify({ title: "Orders", description: "Orders by day.", prompt: "Orders by day from pg." });

/** Runs create_dashboard as the tool loop does, with the model's latest message holding the given calls. */
async function runCreate(toolCallIds = ["call_1"]) {
  const tool = agentTools().find((candidate) => candidate.function.name === "create_dashboard")!;
  const sent: [string, string][] = [];
  const turn = {
    userId: "u",
    appId: "a",
    orgId: "o",
    groupIds: [],
    signal: new AbortController().signal,
    dashboards: [] as string[],
    onDashboardStarted: ({ toolCallId, response }: { toolCallId: string; response: string }) => sent.push([toolCallId, response]),
  };
  const runner = {
    messages: [
      { role: "user", content: "Build it" },
      {
        role: "assistant",
        content: null,
        tool_calls: toolCallIds.map((id) => ({ id, type: "function", function: { name: "create_dashboard", arguments: input } })),
      },
    ],
  };
  const fn = tool.function as unknown as {
    parse: (raw: string) => unknown;
    function: (parsed: unknown, runner: unknown, turn: unknown) => Promise<unknown>;
  };
  const run = () => fn.function(fn.parse(input), runner, turn);
  return { run, sent, turn };
}

beforeEach(() => {
  record.mockClear();
  share.mockClear();
  failure = undefined;
});

describe("create_dashboard, streamed", () => {
  it("tells the chat as soon as the dashboard has an id, and returns the last message", async () => {
    messages = ["Started Orders. id=art_1", "Created Orders. id=art_1"];
    const { run, sent, turn } = await runCreate();
    await expect(run()).resolves.toBe("Created Orders. id=art_1");
    expect(sent).toEqual([["call_1", "Started Orders. id=art_1"]]);
    expect(record).toHaveBeenCalledOnce();
    expect(share).toHaveBeenCalledWith("a", ["art_1"]);
    expect(turn.dashboards).toEqual(["art_1"]);
  });

  it("returns a build that failed after it started, for the model to read", async () => {
    messages = ["Started Orders. id=art_1", "Couldn't build Orders: the query failed. id=art_1"];
    const { run } = await runCreate();
    await expect(run()).resolves.toBe("Couldn't build Orders: the query failed. id=art_1");
  });

  it("reports Cloud's own reason when the build never got an id", async () => {
    messages = ["Couldn't start: the prompt is empty."];
    const { run, sent } = await runCreate();
    await expect(run()).resolves.toEqual({ error: { code: "build_failed", message: "Couldn't start: the prompt is empty." } });
    expect(sent).toEqual([]);
    expect(record).not.toHaveBeenCalled();
  });

  it("gives two identical calls in one round one id each", async () => {
    messages = ["Started Orders. id=art_1", "Created Orders. id=art_1"];
    const { run, sent } = await runCreate(["call_1", "call_2"]);
    await run();
    await run();
    expect(sent.map(([id]) => id)).toEqual(["call_1", "call_2"]);
  });
});

describe("create_dashboard, refused for billing", () => {
  it("says the API key is out of credits when Cloud refuses with a 429", async () => {
    messages = [];
    failure = new OpenUIApiError("The organization has insufficient balance.", "http_error", 429);
    const { run } = await runCreate();
    await expect(run()).resolves.toEqual({ error: { code: "billing_refused", message: BILLING_REFUSED } });
  });

  it("keeps a real rate limit apart", async () => {
    messages = [];
    failure = new OpenUIApiError("Too many requests", "http_error", 429);
    const { run } = await runCreate();
    await expect(run()).resolves.toEqual({ error: { code: "internal", message: "The tool failed unexpectedly." } });
  });

  it("rewords a build refused after it started, keeping its content line", async () => {
    messages = ["Started Orders. id=art_1", "Couldn't create the dashboard: The organization has insufficient balance.\nid=art_1"];
    const { run } = await runCreate();
    await expect(run()).resolves.toBe(`Couldn't create the dashboard: ${BILLING_REFUSED}\nid=art_1`);
  });
});

describe("isBillingRefusal", () => {
  it.each([
    "The organization has insufficient balance.",
    "The active promotion limit was exceeded.",
    "A configured billing limit was exceeded.",
    "Usage limit exceeded for gemini-2.5-flash. Please try again later.",
    "Organization billing suspended due to threshold limit. Please reach out to support to continue usage.",
    "You have exceeded your plan quota. Please upgrade your plan.",
    "Billing is blocked; only free resources within quota are allowed.",
  ])("reads %j on a 429 as billing", (message) => {
    expect(isBillingRefusal(429, message)).toBe(true);
  });

  it.each(["Too many requests", "ThrottlerException: Too Many Requests", "Billing is temporarily unavailable."])(
    "reads %j on a 429 as not billing",
    (message) => {
      expect(isBillingRefusal(429, message)).toBe(false);
    },
  );

  it("goes by the denial code when there is one, and by 402", () => {
    expect(isBillingRefusal(429, "429 Rate limited", [null, "insufficient_balance"])).toBe(true);
    expect(isBillingRefusal(429, "429 Rate limited", [null, "rate_limit_error"])).toBe(false);
    expect(isBillingRefusal(402, "Payment required")).toBe(true);
    expect(isBillingRefusal(500, "A configured billing limit was exceeded.")).toBe(false);
  });
});
