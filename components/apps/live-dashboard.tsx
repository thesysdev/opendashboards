"use client";

import { LiveArtifactRenderer } from "@openuidev/react-ui/cloud";
import { useRouter } from "next/navigation";
import { useCallback, useRef } from "react";

import { describeSource } from "@/lib/dashboards/describe-source";
import { SIGN_IN_LOST_HEADER } from "@/lib/dashboards/sign-in-lost";

import { useDashboardResponse } from "./app-workspace";
import { DashboardReport, reportingLibrary, useDashboardReport } from "./dashboard-report";
import { DashboardTitle } from "./dashboard-title";

type InterpreterRequest = { id: string; version?: string; name: string; arguments: Record<string, unknown> };

/** An error from the interpreter as the renderer reads it: its message, and its code when there is one. */
function interpreterError(error: unknown, status: number): Error {
  const message =
    typeof error === "string" ? error : typeof (error as { message?: unknown })?.message === "string" ? (error as { message: string }).message : null;
  const code = typeof (error as { code?: unknown })?.code === "string" ? (error as { code: string }).code : undefined;
  return Object.assign(new Error(message ?? `Interpreter request failed: ${status}`), { code });
}

/**
 * A live dashboard from OpenUI Cloud, drawn with @openuidev/dashboard-library, under
 * its title and description (OpenDashboards' own, not part of the program). Its data
 * loads fresh through our interpreter every time it opens. When the Build
 * chat creates or edits it, the renderer gets Cloud's response too, and
 * follows the new version as it's built.
 *
 * Someone who can edit the app also gets Sources, by the title: its main half turns on inspect
 * mode, where a click on a number, table or chart opens a popover with where its data comes from
 * (the query, its result, any formula); its chevron lists every source on the dashboard. Viewers
 * don't get it, as it shows the queries and table names.
 */
export function LiveDashboard({
  appId,
  dashboard,
  readOnly = false,
}: {
  appId: string;
  dashboard: { id: string; artifactId: string; title: string; description: string | null };
  /** For someone who can only view the app. */
  readOnly?: boolean;
}) {
  const response = useDashboardResponse(dashboard.artifactId);
  return (
    <DashboardView id={dashboard.artifactId} dashboardId={dashboard.id} response={response} sources={!readOnly}>
      <DashboardTitle
        appId={appId}
        dashboard={dashboard}
        readOnly={readOnly}
        actions={<DashboardActions sources={!readOnly} />}
      />
    </DashboardView>
  );
}

/**
 * The dashboard the Build chat is creating, from the moment its call starts until you leave its
 * page, in one renderer: pending, building, then done, with no remount. Until the app lists it,
 * the pending loader draws where its title and description go. Only an editor builds, so it has
 * Sources from the start.
 */
export function NewDashboard({
  appId,
  dashboard,
  response,
}: {
  appId: string;
  dashboard?: { id: string; title: string; description: string | null };
  response?: string;
}) {
  return (
    <DashboardView dashboardId={dashboard?.id} response={response} heading={!dashboard} sources>
      {dashboard && <DashboardTitle appId={appId} dashboard={dashboard} actions={<DashboardActions sources />} />}
    </DashboardView>
  );
}

/** By the title: Sources, for an editor, and Refresh, which runs the dashboard's queries again. */
function DashboardActions({ sources }: { sources: boolean }) {
  return (
    <>
      {sources && <LiveArtifactRenderer.ProvenanceToggle />}
      <LiveArtifactRenderer.RefreshButton />
    </>
  );
}

/**
 * `children` sit above the dashboard, inside the renderer's chrome, so they can hold its Sources
 * and Refresh buttons. `sources`: inspect mode, the Sources popover and the All sources menu are on.
 */
function DashboardView({
  id,
  dashboardId,
  response,
  heading = false,
  sources = false,
  children,
}: {
  id?: string;
  /** OpenDashboards' own id for it, once it has one. */
  dashboardId?: string;
  response?: string;
  /** No title above it yet: the pending loader draws one. */
  heading?: boolean;
  sources?: boolean;
  children?: React.ReactNode;
}) {
  const router = useRouter();
  const report = useDashboardReport(dashboardId);
  // Once per dashboard: a failed query may have just found a sign-in expired, which
  // marks its connection on the server. Refreshing the page's data shows the banner.
  const refreshed = useRef(false);
  const refreshOnce = useCallback(() => {
    if (refreshed.current) return;
    refreshed.current = true;
    router.refresh();
  }, [router]);
  // Runs data calls through /api/interpreter, as the renderer's own endpoint call does, and also
  // watches for a lost sign-in: a dashboard that catches its query errors still gets the banner.
  const interpreter = useCallback(
    async (request: InterpreterRequest) => {
      const response = await fetch("/api/interpreter", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(request),
      });
      if (response.headers.get(SIGN_IN_LOST_HEADER)) refreshOnce();
      const body = (await response.json().catch(() => null)) as { result?: unknown; error?: unknown } | null;
      if (!response.ok || (body?.error !== undefined && body.error !== null)) throw interpreterError(body?.error, response.status);
      return body?.result;
    },
    [refreshOnce],
  );
  return (
    // The renderer takes the height under the title, so the pending loader fills it; a taller dashboard scrolls.
    <div className="flex min-h-0 flex-1 flex-col overflow-y-auto bg-white">
      <DashboardReport value={report}>
        <LiveArtifactRenderer
          id={id}
          response={response}
          preview={false}
          className="flex-1"
          library={reportingLibrary}
          interpreter={interpreter}
          enableProvenance={sources}
          onError={(errors) => {
            report({ errors: errors.slice(0, 10).map((error) => `${"component" in error && error.component ? `${error.component}: ` : ""}${error.message}`.slice(0, 500)) });
            if (!errors.length) return;
            console.error("[dashboard]", JSON.stringify(errors));
            if (errors.some((error) => error.source === "query")) refreshOnce();
          }}
        >
          <LiveArtifactRenderer.Chrome>
            {children}
            <LiveArtifactRenderer.Content className="h-full">
              <LiveArtifactRenderer.Pending heading={heading} />
              {/* With a title above, its Refresh button says "Loading data…" instead. */}
              {!children && <LiveArtifactRenderer.Loading />}
              <LiveArtifactRenderer.Error />
              {sources && <LiveArtifactRenderer.Provenance describeSource={describeSource} />}
            </LiveArtifactRenderer.Content>
          </LiveArtifactRenderer.Chrome>
        </LiveArtifactRenderer>
      </DashboardReport>
    </div>
  );
}
