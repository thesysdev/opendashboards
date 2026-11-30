"use client";

import { PlusIcon } from "lucide-react";
import { useState } from "react";

import { Button } from "@/components/ui/button";
import type { SourceOption } from "@/lib/sources/catalog";
import type { McpServiceKey } from "@/lib/sources/mcp/services";

import { PostHogFormDialog, type SecretMode } from "./connection-form-dialog";
import { PostgresFormDialog } from "./postgres-form-dialog";
import { SourceFormDialog } from "./source-form-dialog";
import { SOURCE_FORMS } from "./source-forms";

export function AddConnectionButton({
  source,
  secretMode,
}: {
  source: Pick<SourceOption, "type" | "flavor">;
  secretMode: SecretMode;
}) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button variant="outline" size="sm" onClick={() => setOpen(true)}>
        <PlusIcon aria-hidden />
        Add connection
      </Button>
      <ConnectDialog source={source} open={open} onOpenChange={setOpen} secretMode={secretMode} />
    </>
  );
}

/** The connect dialog for a source, or for a known MCP server (a preset on the MCP form). */
export function ConnectDialog({
  source,
  service,
  open,
  onOpenChange,
  secretMode,
  onCreated,
}: {
  source: Pick<SourceOption, "type" | "flavor">;
  service?: McpServiceKey;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  secretMode: SecretMode;
  onCreated?: (id: string) => void;
}) {
  // A sign-in whose legacy source takes a key can switch to that source's form: until closed.
  const [keyInstead, setKeyInstead] = useState(false);
  const close = (next: boolean) => {
    onOpenChange(next);
    if (!next) setKeyInstead(false);
  };
  const dialog = { mode: "create" as const, open, onOpenChange: close, secretMode, onCreated };
  if (source.type === "postgres") return <PostgresFormDialog {...dialog} flavor={source.flavor} />;
  if (source.type === "posthog") return <PostHogFormDialog {...dialog} />;
  const legacy = keyInstead ? SOURCE_FORMS[source.type].keyInstead : undefined;
  if (legacy) return <SourceFormDialog key={legacy} {...dialog} type={legacy} />;
  // Keyed by preset, so switching between servers starts from a fresh form.
  return <SourceFormDialog key={service ?? source.type} {...dialog} type={source.type} service={service} onUseKey={() => setKeyInstead(true)} />;
}
