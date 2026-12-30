import { describe, expect, it, vi } from "vitest";

import { viewProgram } from "@/lib/dashboards/view";

const program = `root = Dashboard([filters, lead, charts])
$range = "30d"
r = @DateRange($range)
totals = Query("run_sql", {query: "totals", from: r.start}, {rows: []})
growth = Query("run_sql", {query: "growth", from: r.start}, {rows: []})
regions = Query("run_sql", {query: "regions"}, {rows: []})
now = @First(totals.rows)
filters = FilterBar([DateRangeFilter($range, [{value: "30d", label: "Last 30 days"}, {value: "90d", label: "Last 90 days"}])])
lead = Section("", [Kpis([Kpi("Revenue", now.revenue, "number")])])
charts = Section("Trends", [Row([Card("Growth", [TimeSeries(growth.rows.day, [Series("Growth", growth.rows.pct)])]), Card("Regions", [TimeSeries(regions.rows.day, [Series("Sales", regions.rows.sales)])])])])`;

const run = async (_tool: string, args: Record<string, unknown>) => {
  if (args.query === "totals") return { rows: [{ revenue: 4200 }] };
  if (args.query === "growth") throw new Error('column "pct" does not exist');
  return { rows: [] };
};

describe("viewProgram", () => {
  it("fills in the data, and says which chart failed and which is empty, and why", async () => {
    const view = await viewProgram({ program, run });
    const kpi = view.components.find((component) => component.type === "Kpi")!;
    expect(kpi).toMatchObject({ status: "ok", queries: ["totals"] });
    expect(Object.values(kpi.shows)).toContain(4200);

    const [growth, regions] = view.components.filter((component) => component.type === "TimeSeries");
    expect(growth).toMatchObject({ status: "failed", queries: ["growth"] });
    expect(regions).toMatchObject({ status: "empty", queries: ["regions"] });

    expect(view.queries).toEqual([
      expect.objectContaining({ name: "totals", status: "ok", rows: 1 }),
      expect.objectContaining({ name: "growth", status: "failed", error: expect.stringContaining('column "pct" does not exist') }),
      expect.objectContaining({ name: "regions", status: "empty", rows: 0 }),
    ]);
    expect(view.incomplete).toBeUndefined();
  });

  it("uses the filters someone picked instead of the defaults", async () => {
    const calls = vi.fn(run);
    const days = (ago: number) => new Date(Date.now() - ago * 86_400_000).toISOString().slice(0, 7);
    const view = await viewProgram({ program, run: calls, state: { $range: "90d" } });
    expect(view.filters).toEqual([{ name: "$range", value: "90d", default: "30d" }]);
    const asked = calls.mock.calls.filter(([, args]) => args.query === "totals").map(([, args]) => String(args.from).slice(0, 7));
    expect(asked.at(-1)).toBe(days(89));
  });

  it("gives up on a query that never answers", async () => {
    const view = await viewProgram({ program, run: () => new Promise(() => {}), timeoutMs: 50 });
    expect(view.incomplete).toBe(true);
    expect(view.queries.every((query) => query.status === "waiting")).toBe(true);
  });

  it("reports a program that doesn't parse into a dashboard", async () => {
    const view = await viewProgram({ program: "root = Nope([])", run });
    expect(view.components).toEqual([]);
    expect(view.problems.length).toBeGreaterThan(0);
  });
});
