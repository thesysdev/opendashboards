import "server-only";

import { dataSources, type ElementNode, type Library, type OpenUIError } from "@openuidev/lang-core";
import { createRendererRuntime } from "@openuidev/lang-core/runtime";

import { dashboardFunctions } from "./generated/dashboard.functions.mjs";
import spec from "./generated/dashboard.spec.json";

/**
 * What someone looking at a dashboard sees: each component on screen with its
 * data filled in, the filters' values, and what failed or came back empty.
 *
 * It runs the dashboard's program with the renderer's own engine
 * (lang-core's runtime, the one behind LiveArtifactRenderer), without a
 * browser: the same queries, filters and expressions. What it can't see is
 * drawing itself, so a chart that crashes the browser only shows in what the
 * page reports.
 */

export type ViewedQuery = {
  name: string;
  tool: string | null;
  arguments: unknown;
  /** waiting: it reads another query that failed, or ran out of time. */
  status: "ok" | "empty" | "failed" | "waiting";
  /** How many rows came back, where the result has rows. */
  rows?: number;
  error?: string;
};

export type ViewedComponent = {
  id: string;
  type: string;
  /** failed: a query it reads failed, so it shows an error. empty: it has nothing to draw. */
  status: "ok" | "empty" | "failed";
  /** What it draws, lists cut to the first few items. */
  shows: Record<string, unknown>;
  /** The queries behind it, by name. */
  queries?: string[];
};

export type DashboardView = {
  filters: { name: string; value: unknown; default: unknown }[];
  components: ViewedComponent[];
  queries: ViewedQuery[];
  /** Problems in the program itself: a wrong argument, an expression that failed. */
  problems: string[];
  /** The queries didn't all finish in time. */
  incomplete?: true;
};

const { schema } = spec as unknown as { schema: ReturnType<Library["toJSONSchema"]> };

/** What the runtime needs of the library: its schema and functions. A filter's binding reads as its value. */
const library = {
  root: (spec as { root?: string }).root,
  components: {},
  functions: Object.fromEntries(dashboardFunctions.map((fn) => [fn.name, fn])),
  toJSONSchema: () => schema,
} as unknown as Library;

/** Components that only hold others. */
const CONTAINERS = new Set(["Dashboard", "FilterBar", "Section", "Row", "Kpis", "Split", "States"]);

const LIST_ITEMS = 12;
const TEXT_CHARS = 400;

const isElement = (value: unknown): value is ElementNode =>
  typeof value === "object" && value !== null && (value as { type?: unknown }).type === "element" && "typeName" in value;

export async function viewProgram({
  program,
  state,
  run,
  timeoutMs = 60_000,
}: {
  program: string;
  /** Filter values to use instead of the defaults, by name: `{ $range: "90d" }`. */
  state?: Record<string, unknown>;
  /** Runs one of the dashboard's data calls, as its interpreter does for the page. */
  run: (tool: string, args: Record<string, unknown>) => Promise<unknown>;
  timeoutMs?: number;
}): Promise<DashboardView> {
  let errors: OpenUIError[] = [];
  // Any tool, by name. `callTool` is how the runtime recognizes an MCP client, which this isn't.
  const provider = new Proxy<Record<string, (args: Record<string, unknown>) => Promise<unknown>>>(
    {},
    { get: (_target, tool) => (typeof tool === "string" && tool !== "callTool" ? (args: Record<string, unknown>) => run(tool, args) : undefined) },
  );
  const runtime = createRendererRuntime({
    library,
    initialState: () => state,
    toolProvider: () => provider,
    callbacks: () => ({ onError: (current) => void (errors = current) }),
  });

  const draw = () => {
    const rendered = runtime.render(program, false);
    runtime.commit();
    return rendered;
  };

  let incomplete = false;
  try {
    runtime.mount();
    draw();
    const deadline = Date.now() + timeoutMs;
    // Each change to the store or a query draws again, as the page would, until nothing is loading.
    await new Promise<void>((resolve) => {
      const settle = () => {
        clearTimeout(timer);
        unsubscribe();
        resolve();
      };
      let scheduled = false;
      const check = () => {
        if (scheduled) return;
        scheduled = true;
        queueMicrotask(() => {
          scheduled = false;
          const { view } = draw();
          if (!view.queryManager.isAnyLoading()) settle();
        });
      };
      const unsubscribe = runtime.subscribe(check);
      const timer = setTimeout(() => {
        incomplete = true;
        settle();
      }, Math.max(0, deadline - Date.now()));
      check();
    });

    const { view, tree } = draw();
    const parsed = runtime.getParseResult();
    if (!parsed) return { filters: [], components: [], queries: [], problems: errors.map((error) => error.message) };

    const failures = new Map(tree.queryErrors.map((error) => [error.statementId ?? "", error.message]));
    const queries = parsed.queryStatements.map(({ statementId }): ViewedQuery => {
      const call = view.queryManager.getCall?.(statementId) ?? null;
      const result = view.queryManager.getResult(statementId);
      const base = { name: statementId, tool: call?.toolName ?? null, arguments: call?.args ?? null };
      const error = failures.get(statementId);
      if (error !== undefined) return { ...base, status: "failed", error };
      if (!call || view.queryManager.isLoading(statementId)) return { ...base, status: "waiting" };
      const rows = rowsOf(result);
      return { ...base, status: isEmpty(result) ? "empty" : "ok", ...(rows !== null ? { rows } : {}) };
    });

    const sources = dataSources(parsed);
    const broken = new Set(queries.filter((query) => query.status === "failed" || query.status === "waiting").map((query) => query.name));
    const components: ViewedComponent[] = [];
    walk(tree.root, (element) => {
      if (CONTAINERS.has(element.typeName) && !titleOf(element)) return;
      const id = element.componentId ?? element.statementId ?? element.typeName;
      const source = sources?.components[id];
      const reads = source?.queries ?? [];
      // The values it draws straight from data: when all of them are empty, so is it.
      const fromData = Object.entries(source?.props ?? {}).filter(([, prop]) => prop.queries.length > 0).map(([name]) => element.props[name]);
      const status = reads.some((name) => broken.has(name)) ? "failed" : fromData.length > 0 && fromData.every(isEmpty) ? "empty" : "ok";
      components.push({ id, type: element.typeName, status, shows: show(element.props), ...(reads.length ? { queries: reads } : {}) });
    });

    return {
      filters: Object.entries(parsed.stateDeclarations).map(([name, initial]) => ({ name, value: view.store.get(name) ?? null, default: initial })),
      components,
      queries,
      problems: [
        ...parsed.meta.errors.map((error) => `${error.component}${error.path}: ${error.message}`),
        ...parsed.meta.unresolved.map((name) => `${name} is used but not defined.`),
        ...errors.filter((error) => error.source === "runtime").map((error) => error.message),
      ].filter((problem, index, all) => all.indexOf(problem) === index),
      ...(incomplete ? { incomplete: true as const } : {}),
    };
  } finally {
    runtime.unmount();
  }
}

const titleOf = (element: ElementNode) => typeof element.props.title === "string" && element.props.title !== "";

/** Every component on screen, in order, parents first. */
function walk(value: unknown, visit: (element: ElementNode) => void): void {
  if (Array.isArray(value)) return value.forEach((item) => walk(item, visit));
  if (typeof value !== "object" || value === null) return;
  if (isElement(value)) visit(value);
  Object.values(isElement(value) ? value.props : value).forEach((item) => walk(item, visit));
}

/** A component's own values: its child components are listed on their own. */
function show(props: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(
    Object.entries(props).flatMap(([name, value]) => {
      const cut = shorten(value);
      return cut === undefined || cut === null ? [] : [[name, cut]];
    }),
  );
}

function shorten(value: unknown): unknown {
  if (isElement(value)) return undefined;
  if (typeof value === "string") return value.length > TEXT_CHARS ? `${value.slice(0, TEXT_CHARS)}…` : value;
  if (Array.isArray(value)) {
    if (value.length && value.every(isElement)) return undefined;
    const items = value.slice(0, LIST_ITEMS).map((item) => shorten(item) ?? null);
    return value.length > LIST_ITEMS ? [...items, `… ${value.length - LIST_ITEMS} more`] : items;
  }
  if (typeof value === "object" && value !== null) {
    // An action waits for a click: nothing to show.
    if ("steps" in value) return undefined;
    return show(value as Record<string, unknown>);
  }
  return value;
}

/** Nothing to draw: null, no items, only nulls, or a result whose rows are none. */
function isEmpty(value: unknown): boolean {
  if (value === null || value === undefined || value === "") return true;
  if (isElement(value)) return false;
  if (Array.isArray(value)) return value.every((item) => item === null || item === undefined);
  if (typeof value === "object") return rowsOf(value) === 0;
  return false;
}

function rowsOf(result: unknown): number | null {
  if (Array.isArray(result)) return result.length;
  const rows = (result as { rows?: unknown } | null | undefined)?.rows;
  return Array.isArray(rows) ? rows.length : null;
}
