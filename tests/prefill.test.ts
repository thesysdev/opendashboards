import { describe, expect, it } from "vitest";

import { type Prefill, prefillProblem, settingsOf } from "@/lib/connections/prefill";
import { SOURCE_FORMS } from "@/components/connections/source-forms";
import { ANY_MCP_SERVER, CATALOG_CATEGORIES } from "@/lib/sources/directory";

const ALL = [...CATALOG_CATEGORIES.flatMap((category) => category.entries), ANY_MCP_SERVER];
const entry = (key: string) => ALL.find((each) => each.key === key)!;
const problem = (key: string, prefill: Prefill) => prefillProblem(entry(key), prefill);

describe("what an agent may fill in", () => {
  it("takes what it knows, and leaves the rest to the person", () => {
    expect(problem("mcp", { name: "CoinGecko", settings: { url: "https://mcp.example.com/mcp" }, auth: "none" })).toBeNull();
    expect(problem("postgres", { settings: { host: "db.example.com", port: "5432" } })).toBeNull();
    expect(problem("ga4v2", { settings: { propertyId: "123456789" } })).toBeNull();
    expect(problem("googleads", { name: "Ads" })).toBeNull();
    expect(problem("mcp:stripe", { name: "Payments", auth: "oauth" })).toBeNull();
    expect(problem("postgres", {})).toBeNull();
  });

  it("refuses what the form would, naming it", () => {
    expect(problem("postgres", { settings: { host: "postgres://db.example.com" } })).toMatch(/^host: /);
    expect(problem("postgres", { settings: { port: "99999" } })).toMatch(/^port: /);
    expect(problem("mcp", { settings: { url: "http://mcp.example.com/mcp" } })).toMatch(/^url: /);
    expect(problem("ga4v2", { settings: { propertyId: "G-ABC123" } })).toMatch(/^propertyId: /);
    expect(problem("mcp", { name: " " })).toMatch(/^name: /);
  });

  it("never takes a secret", () => {
    for (const settings of [{ password: "x" }, { apiKey: "x" }, { serviceAccountKey: "{}" }] as Record<string, string>[]) {
      for (const each of ALL) expect(prefillProblem(each, { settings }), each.key).toMatch(/only ever typed by the user/);
    }
    expect(problem("mcp", { settings: { url: "https://user:pass@mcp.example.com/mcp" } })).toMatch(/^url: /);
    expect(problem("mcp", { settings: { url: "https://mcp.example.com/mcp?api_key=abc" } })).toMatch(/^url: /);
    expect(problem("mcp", { settings: { url: "https://mcp.example.com/mcp?project=abc" } })).toBeNull();
  });

  it("can't point a known MCP server elsewhere, or connect in a way a source doesn't have", () => {
    expect(problem("mcp:stripe", { settings: { url: "https://evil.example.com/mcp" } })).toMatch(/no setting "url"/);
    expect(problem("mcp:stripe", { auth: "none" })).toMatch(/that way/);
    expect(problem("postgres", { auth: "key" })).toMatch(/that way/);
  });

  it("fills in only fields the form has", () => {
    for (const each of ALL) {
      if (each.open.kind !== "source" || !(each.open.source.type in SOURCE_FORMS)) continue;
      const fields = SOURCE_FORMS[each.open.source.type as keyof typeof SOURCE_FORMS].fields.map((field) => field.name);
      expect([...fields].sort(), each.key).toEqual(["name", ...settingsOf(each)].sort());
    }
  });
});
