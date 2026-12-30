import { defineConfig, globalIgnores } from "eslint/config";
import nextVitals from "eslint-config-next/core-web-vitals";
import nextTs from "eslint-config-next/typescript";

const eslintConfig = defineConfig([
  ...nextVitals,
  ...nextTs,
  {
    rules: {
      "@typescript-eslint/no-unused-vars": [
        "warn",
        { argsIgnorePattern: "^_", varsIgnorePattern: "^_" },
      ],
      // Connectors only talk to remote servers: the MCP SDK's stdio transport starts
      // a program on our side, and its SSE transport lets the server pick the URL we post to.
      "no-restricted-imports": [
        "error",
        {
          patterns: [
            {
              group: ["@modelcontextprotocol/sdk/client/stdio*", "@modelcontextprotocol/sdk/client/sse*", "@modelcontextprotocol/sdk/client/websocket*"],
              message: "Only the Streamable HTTP transport, through lib/sources/mcp, is allowed.",
            },
          ],
        },
      ],
    },
  },
  // Enforcement and billing never know about each other: lib/plans is the only code that joins them.
  {
    files: ["lib/entitlements/**"],
    rules: {
      "no-restricted-imports": [
        "error",
        {
          patterns: [
            { group: ["@/lib/billing*", "@/lib/plans*", "stripe", "@/config", "@/config/*"], message: "Enforcement knows entitlements only: no plans, billing or Stripe." },
          ],
        },
      ],
    },
  },
  {
    files: ["lib/billing/**"],
    rules: {
      "no-restricted-imports": [
        "error",
        {
          patterns: [
            { group: ["@/lib/entitlements*", "@/lib/plans*", "@/lib/orgs*"], message: "Billing knows plan ids and seats only: no entitlements, plans or members." },
          ],
        },
      ],
    },
  },
  // What the app can do, once, for people and agents alike: it knows nothing of who calls it or how it's shown.
  {
    files: ["lib/capabilities/**"],
    rules: {
      "no-restricted-imports": [
        "error",
        {
          patterns: [
            { group: ["@/lib/tools*", "@/lib/agent", "@/lib/agent/*", "@/lib/agent-auth*", "@/lib/mcp-server*", "@/lib/skills*", "@/lib/handoffs*", "@/app/*", "@/components/*"], message: "Capabilities don't know their callers: no tools, agents, handoffs or UI." },
            { group: ["next/cache", "next/headers", "next/navigation"], message: "Refreshing pages and redirecting are the Server Action's job; an agent has no page." },
          ],
        },
      ],
    },
  },
  // Tools describe capabilities to a model. The Build chat and MCP both use them, so they know neither.
  {
    files: ["lib/tools/**"],
    rules: {
      "no-restricted-imports": [
        "error",
        {
          patterns: [
            { group: ["@/lib/agent", "@/lib/agent/*", "@/lib/agent-auth*", "@/lib/mcp-server*", "@/lib/billing*", "@/lib/db", "@/lib/db/*", "@/app/*", "@/components/*"], message: "A tool calls a capability and nothing else: put what it does there." },
          ],
        },
      ],
    },
  },
  // Override default ignores of eslint-config-next.
  globalIgnores([
    // Default ignores of eslint-config-next:
    ".next/**",
    "out/**",
    "build/**",
    "next-env.d.ts",
    "packages/*/dist/**",
    // Other checkouts of this repo (git worktrees) and their build output.
    ".claude/**",
  ]),
]);

export default eslintConfig;
