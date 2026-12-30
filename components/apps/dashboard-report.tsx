"use client";

import { library } from "@openuidev/dashboard-library";
import { isReactiveAssign } from "@openuidev/lang-core";
import { useGetFieldValue } from "@openuidev/react-lang";
import { createContext, useCallback, useContext, useEffect, useRef } from "react";

/*
 * What only this browser knows about an open dashboard: the filters picked on
 * it, and what failed to draw. Reported to the server for the person looking,
 * so when they tell their agent "this chart is wrong", it sees the same thing.
 */

type Seen = { filters?: Record<string, unknown>; errors?: string[] };
const Report = createContext<(seen: Seen) => void>(() => {});

/** Every filter an element binds, by name ("$range"), wherever it's nested. */
function bindingsIn(value: unknown, found = new Set<string>()): Set<string> {
  if (isReactiveAssign(value)) found.add(value.target);
  else if (Array.isArray(value)) for (const item of value) bindingsIn(item, found);
  else if (value && typeof value === "object") for (const item of Object.values(value)) bindingsIn(item, found);
  return found;
}

type Root = (typeof library.components)["Dashboard"];
const DrawnDashboard = library.components.Dashboard.component;

/** The library's root component, which also says which values its filters have. */
const ReportingDashboard: Root["component"] = (props) => {
  const report = useContext(Report);
  const valueOf = useGetFieldValue();
  const filters = JSON.stringify(Object.fromEntries([...bindingsIn(props.props)].map((name) => [name, valueOf(undefined, name) ?? null])));
  useEffect(() => report({ filters: JSON.parse(filters) }), [filters, report]);
  return <DrawnDashboard {...props} />;
};

/** @openuidev/dashboard-library, reporting. Made once: a new library would draw every dashboard again. */
export const reportingLibrary: typeof library = {
  ...library,
  components: { ...library.components, Dashboard: { ...library.components.Dashboard, component: ReportingDashboard } },
};

/** Waits for things to settle: picking a filter reloads its charts, which may then fail. */
const SETTLED_MS = 1_500;

/** Sends what's seen on one dashboard, once it settles. Nothing depends on it: a report that fails is dropped. */
export function useDashboardReport(dashboardId: string | undefined) {
  const seen = useRef<Seen>({});
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const report = useCallback(
    (change: Seen) => {
      seen.current = { ...seen.current, ...change };
      // Not drawn yet, or no page of its own yet: nothing to tell.
      if (!dashboardId || !seen.current.filters) return;
      clearTimeout(timer.current);
      timer.current = setTimeout(() => {
        void fetch(`/api/dashboards/${dashboardId}/view`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ errors: [], ...seen.current }),
        }).catch(() => {});
      }, SETTLED_MS);
    },
    [dashboardId],
  );
  // Just got its page (a new dashboard, once the app lists it): say what was seen before that.
  useEffect(() => {
    if (dashboardId) report({});
    return () => clearTimeout(timer.current);
  }, [dashboardId, report]);
  return report;
}

export const DashboardReport = Report.Provider;
