"use client";

import { Trash2Icon } from "lucide-react";
import { usePathname } from "next/navigation";

import { parseAppPath } from "@/lib/apps/paths";

/** Apps the Build chat deleted in this tab. Only this tab knows: the server says the same of a deleted app and one that isn't yours. */
const deleted = new Set<string>();

export const markAppDeleted = (appId: string) => void deleted.add(appId);

/** Says the app was deleted if this tab's chat just did it; otherwise shows `children`. */
export function DeletedAppOr({ children }: { children: React.ReactNode }) {
  const { appId } = parseAppPath(usePathname());
  if (!appId || !deleted.has(appId)) return children;
  return (
    <>
      <div className="mb-4 flex size-11 items-center justify-center rounded-xl border bg-background">
        <Trash2Icon className="size-5 text-muted-foreground" aria-hidden />
      </div>
      <h1 className="text-xl font-bold tracking-tight">This app was deleted</h1>
      <p className="mt-2 max-w-md text-sm text-muted-foreground">You asked the Build chat to delete it. Its dashboards are gone too.</p>
    </>
  );
}
