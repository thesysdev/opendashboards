"use client";

import { CheckIcon, CopyIcon, Loader2Icon } from "lucide-react";
import { useState, useTransition } from "react";
import { toast } from "sonner";

import { disconnectAgentAction } from "@/app/(app)/settings/agent-actions";
import { Button } from "@/components/ui/button";
import type { Level } from "@/lib/tools/define";

import { LEVEL_WORDS } from "./levels";

export type AgentRow = { clientId: string; clientName: string; level: Level; /** Null: every workspace. */ workspace: string | null; lastUsedAt: string | null };

const date = (iso: string) => new Date(iso).toLocaleDateString("en-US", { month: "long", day: "numeric", year: "numeric" });

/** The address to give an agent, and the ones this person let in. Everyone sees only their own. */
export function ConnectedAgents({ url, agents }: { url: string; agents: AgentRow[] }) {
  const [copied, setCopied] = useState(false);
  async function copy() {
    try {
      await navigator.clipboard.writeText(url);
      setCopied(true);
      setTimeout(() => setCopied(false), 2_000);
    } catch {
      toast.error("Couldn't copy it. Select the address instead.");
    }
  }
  return (
    <div className="rounded-xl border">
      <div className="p-3.5">
        <p className="text-sm font-medium">Use OpenDashboards from your own agent</p>
        <p className="mt-0.5 text-sm text-muted-foreground">Add this address as a connector (MCP server) in Claude, Cursor or another agent. You then sign in and choose what it may do.</p>
        <div className="mt-3 flex items-center gap-2">
          <code className="min-w-0 flex-1 truncate rounded-md border bg-neutral-50 px-2.5 py-1.5 text-sm select-all">{url}</code>
          <Button variant="outline" size="sm" onClick={copy}>
            {copied ? <CheckIcon aria-hidden /> : <CopyIcon aria-hidden />}
            {copied ? "Copied" : "Copy"}
          </Button>
        </div>
      </div>
      {agents.length > 0 && (
        <ul className="divide-y border-t">
          {agents.map((agent) => (
            <ConnectedAgent key={agent.clientId} agent={agent} />
          ))}
        </ul>
      )}
    </div>
  );
}

function ConnectedAgent({ agent }: { agent: AgentRow }) {
  const [pending, startTransition] = useTransition();
  const disconnect = () =>
    startTransition(async () => {
      const result = await disconnectAgentAction({ clientId: agent.clientId });
      if (result.ok) toast.success(`${agent.clientName} is disconnected`);
      else toast.error(result.error.message);
    });
  return (
    <li className="flex items-center gap-4 p-3.5">
      <div className="min-w-0 flex-1">
        <p className="truncate text-sm font-medium">{agent.clientName}</p>
        <p className="text-sm text-muted-foreground">
          {LEVEL_WORDS[agent.level].label}, {agent.workspace ? `only in ${agent.workspace}` : "in every workspace"} · {agent.lastUsedAt ? `Last used ${date(agent.lastUsedAt)}` : "Not used yet"}
        </p>
      </div>
      <Button variant="outline" size="sm" disabled={pending} onClick={disconnect} aria-label={`Disconnect ${agent.clientName}`}>
        {pending && <Loader2Icon className="animate-spin" aria-hidden />}
        Disconnect
      </Button>
    </li>
  );
}
