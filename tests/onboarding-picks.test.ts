import { describe, expect, it } from "vitest";

import { DISCOVERY_PROMPT } from "@/components/onboarding/discovery-prompt";
import { firstPrompt, isPickKey, pickOfType } from "@/components/onboarding/picks";
import { RETURN_PATH } from "@/lib/connections/schemas";

describe("onboarding's picks", () => {
  it("knows the picks a landing page may preselect, and nothing else", () => {
    expect(["seo", "ads", "database", "mcp"].every(isPickKey)).toBe(true);
    expect(isPickKey("supabase")).toBe(false);
    expect(isPickKey(null)).toBe(false);
  });

  it("finds the pick a signed-in connection was for", () => {
    expect(pickOfType("ga4v2")).toBe("seo");
    expect(pickOfType("googlebusiness")).toBe("seo");
    expect(pickOfType("metaads")).toBe("ads");
    expect(pickOfType("postgres")).toBe("database");
    expect(pickOfType("mcp")).toBe("mcp");
    expect(pickOfType("posthog")).toBeNull();
  });

  it("starts SEO and ads with a report that asks only for what's connected, and the rest by exploring", () => {
    const seo = firstPrompt(["ga4v2", "googlebusiness"]);
    expect(seo).toMatch(/monthly SEO report/);
    expect(seo).toMatch(/Google Analytics/);
    expect(seo).toMatch(/Business Profile/);
    expect(seo).not.toMatch(/Search Console/);
    expect(firstPrompt(["metaads"])).toMatch(/across my Meta Ads accounts/);
    expect(firstPrompt(["googleads", "metaads"])).toMatch(/Google Ads and Meta Ads/);
    // Mixed, or anything else: explore first.
    expect(firstPrompt(["ga4v2", "googleads"])).toBe(DISCOVERY_PROMPT);
    expect(firstPrompt(["postgres"])).toBe(DISCOVERY_PROMPT);
    expect(firstPrompt([])).toBe(DISCOVERY_PROMPT);
  });
});

describe("where a sign-in may come back to", () => {
  const id = "3b241101-e2bb-4255-8caf-4136c566a962";
  it("is a workspace's home (with the pick it was for), an app or one of its dashboards", () => {
    for (const path of [`/w/${id}/apps`, `/w/${id}/apps?use=seo`, `/w/${id}/apps/${id}`, `/w/${id}/apps/${id}/${id}`]) expect(RETURN_PATH.test(path)).toBe(true);
  });
  it("is nothing else", () => {
    for (const path of [`/w/${id}/apps/`, `/w/${id}/connections`, `/w/${id}/apps?x=1`, `/w/${id}/apps?use=seo&x=1`, `/w/${id}/apps?use=//evil`, `/w/${id}/apps/${id}?use=seo`, "/apps", `https://evil.example.com/w/${id}/apps`]) {
      expect(RETURN_PATH.test(path)).toBe(false);
    }
  });
});
