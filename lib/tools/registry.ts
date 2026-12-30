import "server-only";

import { z } from "zod";

import { mayExplore } from "@/lib/capabilities/connections";

import { appTools } from "./apps";
import { connectionTools } from "./connections";
import { dashboardTools } from "./dashboards";
import { type DataTool, dataToolsFor } from "./data";
import { type Tool, unwrap } from "./define";
import { parseArgs, ToolError } from "./error";
import { handoffTools } from "./handoffs";
import { memberTools } from "./members";
import { sharingTools } from "./sharing";
import { skillTools } from "./skills";
import { workspaceTools } from "./workspaces";

/*
 * Every tool an agent gets, in one list: the Build chat and agents connected
 * over MCP alike. What a person may do decides what a call does; nothing here
 * differs by who's asking. Add a tool to its file and both have it.
 */

let all: Tool[] | undefined;

export function agentTools(): Tool[] {
  all ??= [
    ...skillTools,
    ...workspaceTools,
    ...memberTools,
    ...connectionTools,
    ...dataToolsFor("agent").map(exploring),
    ...appTools,
    ...dashboardTools,
    ...sharingTools,
    ...handoffTools,
  ];
  return all;
}

const connectionRef = z.looseObject({ connection: z.string() });

/** A source's own tool, for an agent looking at the data: only on a connection the person may query themselves. */
function exploring(tool: DataTool): Tool {
  return {
    name: tool.name,
    title: titleOf(tool.name),
    description: tool.description,
    parameters: tool.parameters,
    level: "read",
    // A source's tools only read: queries are read-only, and an MCP server's writing tools are refused.
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true },
    async run(args, { actor, signal }) {
      const { connection } = parseArgs(connectionRef, args);
      const { orgId } = unwrap(await mayExplore(actor, connection));
      try {
        return await tool.run(args, { userId: actor.userId, orgId }, { signal, caller: "agent" });
      } catch (error) {
        // The sources know nothing of skills: what to do about a sign-in is in one.
        if (error instanceof ToolError && ["sign_in_required", "nobody_signed_in", "reauth_required", "auth_failed"].includes(error.code)) {
          throw new ToolError(error.code, error.message, { skill: "connect-sources" });
        }
        throw error;
      }
    },
  };
}

const NAMES: Record<string, string> = { mcp: "MCP server", mysql: "MySQL", postgres: "Postgres", posthog: "PostHog", bigquery: "BigQuery", clickhouse: "ClickHouse", googleads: "Google Ads", metaads: "Meta Ads", searchconsole: "Search Console", googlebusiness: "Google Business", ga4: "Google Analytics" };

/** "postgres_tables" → "Postgres: tables". */
function titleOf(name: string): string {
  const [source, ...rest] = name.split("_");
  return `${NAMES[source] ?? source[0].toUpperCase() + source.slice(1)}: ${rest.join(" ")}`;
}
