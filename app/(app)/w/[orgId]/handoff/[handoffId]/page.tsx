import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { Suspense } from "react";

import { SignInResult } from "@/components/connections/sign-in-result";
import { HandoffCard, HandoffMessage } from "@/components/handoffs/handoff-card";
import { Skeleton } from "@/components/ui/skeleton";
import { getHandoffService } from "@/lib/handoffs";
import { stepOf } from "@/lib/handoffs/run";
import { requireKnownUser } from "@/lib/orgs";
import { getSecretMode } from "@/lib/secrets";

export const metadata: Metadata = { title: "Your agent needs you" };

type Params = Promise<{ orgId: string; handoffId: string }>;

/** Something an agent asked the person to do themselves. Only the person it was made for can open it. */
export default function HandoffPage({ params }: { params: Params }) {
  return (
    <div className="mx-auto flex min-h-full w-full max-w-lg flex-col justify-center px-6 py-12">
      <Suspense fallback={<Skeleton className="h-52 w-full rounded-xl" />}>
        <Handoff params={params} />
      </Suspense>
      <Suspense fallback={null}>
        <SignInResult />
      </Suspense>
    </div>
  );
}

/** Reads the user and the handoff, so it streams in behind the boundary. */
async function Handoff({ params }: { params: Params }) {
  const { orgId, handoffId } = await params;
  const user = await requireKnownUser();
  const handoff = await getHandoffService().get(user.id, handoffId);
  if (!handoff || handoff.orgId !== orgId) notFound();
  if (handoff.status !== "waiting") return <HandoffMessage status={handoff.status} />;
  const step = await stepOf({ userId: user.id, email: user.email }, { ...handoff, orgId });
  if (!step.ok) return <HandoffMessage status="refused" reason={step.error.message} />;
  return <HandoffCard id={handoff.id} orgId={orgId} step={step.data} secretMode={getSecretMode()} />;
}
