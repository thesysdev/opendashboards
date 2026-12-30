"use client";

import { CircleCheckIcon, CircleSlashIcon, Loader2Icon } from "lucide-react";
import { usePathname } from "next/navigation";
import { useId, useState, useTransition } from "react";

import { signInToConnectionAction } from "@/app/(app)/connections/actions";
import { cancelHandoffAction, confirmHandoffAction, finishConnectionHandoffAction } from "@/app/(app)/handoffs/actions";
import { ConnectDialog } from "@/components/connections/add-connection-button";
import { PostHogFormDialog, type SecretMode } from "@/components/connections/connection-form-dialog";
import { PostgresFormDialog } from "@/components/connections/postgres-form-dialog";
import { SourceFormDialog } from "@/components/connections/source-form-dialog";
import { Button } from "@/components/ui/button";
import { Field, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import type { HandoffStep } from "@/lib/handoffs/run";
import type { HandoffStatus } from "@/lib/handoffs/types";

type Ended = Exclude<HandoffStatus, "waiting"> | "refused";

const MESSAGES: Record<Ended, { title: string; detail: string }> = {
  done: { title: "Done", detail: "Go back to your agent and tell it you're done." },
  cancelled: { title: "Cancelled", detail: "Nothing was changed. You can close this page." },
  expired: { title: "This link expired", detail: "Nothing was changed. Ask your agent for a new one." },
  refused: { title: "This can't be done", detail: "" },
};

/** How it ended, or why it can't be done. */
export function HandoffMessage({ status, reason }: { status: Ended; reason?: string }) {
  const { title, detail } = MESSAGES[status];
  const Icon = status === "done" ? CircleCheckIcon : CircleSlashIcon;
  return (
    <div role="status" className="flex flex-col items-center rounded-xl border p-8 text-center">
      <Icon className="mb-3 size-6 text-muted-foreground" aria-hidden />
      <h1 className="text-lg font-semibold">{title}</h1>
      <p className="mt-1 text-sm text-muted-foreground">{reason ?? detail}</p>
    </div>
  );
}

type Props = { id: string; orgId: string; step: HandoffStep; secretMode: SecretMode };

/** The one thing to do, and a way out of it. */
export function HandoffCard({ id, orgId, step, secretMode }: Props) {
  const [ended, setEnded] = useState<"done" | "cancelled" | null>(null);
  const [open, setOpen] = useState(false);
  const [typed, setTyped] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  const pathname = usePathname();
  const inputId = useId();
  if (ended) return <HandoffMessage status={ended} />;

  const { title, detail, button } = wordsFor(step);
  const retype = step.kind === "confirm" ? step.retype : undefined;

  const end = (call: () => Promise<{ ok: true } | { ok: false; error: { message: string } }>, as: "done" | "cancelled") =>
    startTransition(async () => {
      setError(null);
      const result = await call();
      if (result.ok) setEnded(as);
      else setError(result.error.message);
    });
  const finish = (connectionId: string) => end(() => finishConnectionHandoffAction({ id, connectionId }), "done");

  function go() {
    if (step.kind === "confirm") return end(() => confirmHandoffAction({ id, ...(retype !== undefined ? { typed } : {}) }), "done");
    if (step.kind !== "sign_in") return setOpen(true);
    startTransition(async () => {
      setError(null);
      const result = await signInToConnectionAction({ orgId, connectionId: step.connection.id, returnTo: pathname });
      if (result.ok) window.location.assign(result.data.authorizationUrl);
      else setError(result.error.message);
    });
  }

  return (
    <div className="rounded-xl border p-6">
      <p className="text-xs font-medium text-muted-foreground">Your agent asked for this</p>
      <h1 className="mt-1.5 text-xl font-bold tracking-tight break-words">{title}</h1>
      <p className="mt-2 text-sm text-muted-foreground">{detail}</p>
      {retype !== undefined && (
        <Field className="mt-5">
          <FieldLabel htmlFor={inputId}>Type {retype} to confirm</FieldLabel>
          <Input id={inputId} value={typed} onChange={(event) => setTyped(event.target.value)} autoComplete="off" spellCheck={false} />
        </Field>
      )}
      {error && (
        <p role="alert" className="mt-4 text-sm text-destructive">
          {error}
        </p>
      )}
      <div className="mt-6 flex justify-end gap-2">
        <Button variant="outline" disabled={pending} onClick={() => end(() => cancelHandoffAction({ id }), "cancelled")}>
          Cancel
        </Button>
        <Button
          variant={step.kind === "confirm" && step.destructive ? "destructive" : "default"}
          disabled={pending || (retype !== undefined && typed !== retype)}
          onClick={go}
        >
          {pending && <Loader2Icon className="animate-spin" aria-hidden />}
          {button}
        </Button>
      </div>
      {step.kind === "connect_source" && (
        <ConnectDialog
          source={step.entry.open.kind === "mcp" ? { type: "mcp", flavor: null } : step.entry.open.source}
          service={step.entry.open.kind === "mcp" ? step.entry.open.service : undefined}
          open={open}
          onOpenChange={setOpen}
          secretMode={secretMode}
          onCreated={finish}
        />
      )}
      {step.kind === "replace_credential" && <ReplaceDialog connection={step.connection} open={open} onOpenChange={setOpen} secretMode={secretMode} onSaved={() => finish(step.connection.id)} />}
    </div>
  );
}

function wordsFor(step: HandoffStep): { title: string; detail: string; button: string } {
  switch (step.kind) {
    case "connect_source":
      return { title: `Connect ${step.entry.label}`, detail: "You enter its details here, or sign in. Your agent never sees them.", button: "Connect" };
    case "sign_in":
      return { title: `Sign in to ${step.connection.name}`, detail: `You go to ${step.connection.source.split(" · ")[0]}'s own page, then come back here. Your agent never sees your password.`, button: "Sign in" };
    case "replace_credential":
      return { title: `Enter a new key for ${step.connection.name}`, detail: "It's tested before it's saved. Your agent never sees it.", button: "Continue" };
    case "confirm":
      return { title: step.title, detail: step.detail, button: step.confirm };
  }
}

function ReplaceDialog({
  connection,
  ...rest
}: {
  connection: Extract<HandoffStep, { kind: "replace_credential" }>["connection"];
  open: boolean;
  onOpenChange: (open: boolean) => void;
  secretMode: SecretMode;
  onSaved: () => void;
}) {
  const dialog = { mode: "replace" as const, connection, ...rest };
  if (connection.type === "postgres") return <PostgresFormDialog {...dialog} />;
  if (connection.type === "posthog") return <PostHogFormDialog {...dialog} />;
  return <SourceFormDialog {...dialog} type={connection.type} />;
}
