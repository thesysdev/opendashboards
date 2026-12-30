"use client";

import { CircleCheckIcon, CircleSlashIcon, Loader2Icon } from "lucide-react";
import { useState, useTransition } from "react";

import { answerAgentAction } from "@/app/(app)/settings/agent-actions";
import { Button } from "@/components/ui/button";
import type { ApprovalRequest } from "@/lib/agent-auth/approve";

type Props = {
  request: ApprovalRequest;
  /** The signed request itself, sent back with the answer. */
  query: string;
  email: string;
};

export function ApproveAgent({ request, query, email }: Props) {
  const [answered, setAnswered] = useState<"allowed" | "denied" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  const { clientName, publisher, returnsTo, onThisDevice } = request;

  const answer = (allow: boolean) =>
    startTransition(async () => {
      setError(null);
      const result = await answerAgentAction({ query, allow });
      if (!result.ok) return setError(result.error.message);
      setAnswered(allow ? "allowed" : "denied");
      // An app on this computer may not replace this page: it then says what happened.
      window.location.assign(result.data.url);
    });

  if (answered) {
    const Icon = answered === "allowed" ? CircleCheckIcon : CircleSlashIcon;
    return (
      <div role="status" className="flex flex-col items-center text-center">
        <Icon className="mb-3 size-6 text-muted-foreground" aria-hidden />
        <h1 className="text-xl font-bold tracking-tight break-words">{answered === "allowed" ? `${clientName} is connected` : "Not connected"}</h1>
        <p className="mt-2 text-sm text-muted-foreground">You can go back to it now.</p>
      </div>
    );
  }

  return (
    <div>
      <h1 className="text-center text-xl font-bold tracking-tight break-words">Let &ldquo;{clientName}&rdquo; use OpenDashboards?</h1>
      <p className="mt-2 text-center text-sm text-muted-foreground">
        It can do everything you can, as {email}, until you disconnect it in Workspace settings. It never sees your passwords or keys.
      </p>

      <p className="mt-5 text-xs text-muted-foreground">
        That name is what it calls itself; we haven&apos;t checked it. {publisher && <>It&apos;s published by <strong className="font-medium text-foreground">{publisher}</strong>. </>}
        {onThisDevice ? "You go back to a program on this computer" : <>You go back to <strong className="font-medium break-all text-foreground">{returnsTo}</strong></>}. If you didn&apos;t just start this, choose Deny.
      </p>
      {error && (
        <p role="alert" className="mt-4 text-sm text-destructive">
          {error}
        </p>
      )}
      <div className="mt-6 flex justify-end gap-2">
        <Button variant="outline" disabled={pending} onClick={() => answer(false)}>
          Deny
        </Button>
        <Button disabled={pending} onClick={() => answer(true)}>
          {pending && <Loader2Icon className="animate-spin" aria-hidden />}
          Allow
        </Button>
      </div>
    </div>
  );
}
