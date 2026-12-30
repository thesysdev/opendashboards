"use client";

import { ArrowRightIcon, CheckIcon, Loader2Icon, PlusIcon, SearchIcon } from "lucide-react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useEffect, useRef, useState, useTransition } from "react";

import { createAppAction } from "@/app/(app)/apps/actions";
import { addConnectionWithSignInAction, installDemoAction } from "@/app/(app)/connections/actions";
import { ConnectDialog } from "@/components/connections/add-connection-button";
import type { SecretMode } from "@/components/connections/connection-form-dialog";
import { signInErrorMessage } from "@/components/connections/sign-in-result";
import { SourceTile } from "@/components/connections/source-tile";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { trackClient } from "@/lib/analytics-client";
import { workspacePath } from "@/lib/apps/paths";
import { MAX_APP_SOURCES } from "@/lib/apps/schemas";
import { useWorkspaceId } from "@/lib/apps/use-workspace";
import type { ConnectionType, SourceOption } from "@/lib/sources/catalog";
import { ANY_MCP_SERVER, CATALOG_CATEGORIES, isLegacyConnector, searchCatalog, type CatalogEntry } from "@/lib/sources/directory";
import { mcpService, type McpServiceKey } from "@/lib/sources/mcp/services";
import { cn } from "@/lib/utils";

import { firstPrompt, isPickKey, PICKS, pickOfType, type Pick as DataPick, type PickKey } from "./picks";

export type OnboardingConnection = {
  id: string;
  name: string;
  type: ConnectionType;
  /** "PostHog US", "Postgres". */
  source: string;
  tile: string;
  /** Set when it's an installed demo dataset. */
  demo: string | null;
  /** Whether this person can query it now: false for a sign-in that's still to be made, or expired. */
  ready: boolean;
};

export type OnboardingSource = SourceOption;

export type OnboardingDemo = {
  key: string;
  name: string;
  description: string;
  prompts: string[];
  connectionId: string | null;
};

/** What's under way: the whole screen waits for it, so nothing else is started that it would then interrupt. */
type Busy = { kind: "sample" } | { kind: "signIn"; service: McpServiceKey };

const UNREACHABLE = "Couldn't reach OpenDashboards. Check your connection and try again.";

/** What a connect dialog opens for: a source, or a known MCP server, with fields filled in. */
type Opening = { source: Pick<SourceOption, "type" | "flavor">; service?: McpServiceKey; initialValues?: Record<string, string> };

/**
 * What a user with no apps sees in place of the home page, in two steps:
 * where their data is, then connecting it. Then it opens the new app, whose
 * chat is already building from a first message that fits what they picked;
 * the app suggests sharing once the first dashboard is there.
 *
 * A source that signs in leaves the page and comes back here with
 * `?signed_in=<connection id>`: onboarding picks up where it left off, from
 * that connection's source.
 */
export function Onboarding({
  connections,
  sources,
  demos,
  secretMode,
}: {
  connections: OnboardingConnection[];
  sources: OnboardingSource[];
  demos: OnboardingDemo[];
  secretMode: SecretMode;
}) {
  const orgId = useWorkspaceId();
  const router = useRouter();
  const pathname = usePathname();
  const params = useSearchParams();
  const offered = new Map(sources.map((source) => [source.key, source]));
  // A pick shows only where at least one of its sources can be added here (Composio's are off until set up).
  const picks = PICKS.filter((pick) => pick.sources.some((key) => offered.has(key)));

  // What the URL said on arrival, read once: a landing page's pick, or how a sign-in that started here ended.
  const [arrival] = useState(() => {
    const landing = params.get("use");
    const signInError = params.get("sign_in_error");
    const connection = connections.find((candidate) => candidate.id === params.get("signed_in")) ?? null;
    return {
      landing: isPickKey(landing) && picks.some((candidate) => candidate.key === landing) ? landing : null,
      error: signInError ? signInErrorMessage(signInError) : null,
      connection,
      pick: connection ? pickOfType(connection.type) : null,
      any: params.has("use") || params.has("signed_in") || params.has("sign_in_error"),
    };
  });
  // Back from a sign-in, however it ended: on the step it was started from.
  const [pick, setPick] = useState<PickKey | null>(arrival.pick ?? arrival.landing);
  const [opening, setOpening] = useState<Opening | null>(null);
  const [dialogOpen, setDialogOpen] = useState(false);
  const [error, setError] = useState<string | null>(arrival.error);
  const [building, startBuilding] = useTransition();
  const [busy, setBusy] = useState<Busy | null>(null);
  const locked = building || busy !== null;
  const returnTo = `${workspacePath(orgId, "apps")}${pick ? `?use=${pick}` : ""}`;

  /** Opens the new app with its chat building from the first message. On success the page moves on; it only returns on failure. */
  function build(ids: string[], from: PickKey | "search" | "sample" | "existing") {
    const types = connections.filter((connection) => ids.includes(connection.id)).map((connection) => connection.type);
    startBuilding(async () => {
      setError(null);
      trackClient("onboarding_build_started", { pick: from, source_types: [...new Set(types)], connection_count: ids.length }, orgId);
      const result = await createAppAction({ orgId, prompt: firstPrompt(types), connectionIds: ids });
      if (result && !result.ok) setError(result.error.message);
    });
  }

  // Once, on arrival: tidy the URL, and back from any other sign-in, straight into the app: there's nothing more to connect.
  const handled = useRef(false);
  useEffect(() => {
    if (handled.current || !arrival.any) return;
    handled.current = true;
    if (arrival.landing && !arrival.connection && !arrival.error) trackClient("onboarding_pick_selected", { pick: arrival.landing, from: "landing" }, orgId);
    router.replace(pathname);
    if (arrival.connection && arrival.pick !== "seo" && arrival.pick !== "ads") build([arrival.connection.id], arrival.pick ?? "search");
    // What the URL said on arrival doesn't change.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Back from another site's sign-in page, the browser may show this page as it was left: waiting for a sign-in that's over.
  useEffect(() => {
    const restored = (event: PageTransitionEvent) => {
      if (event.persisted) setBusy(null);
    };
    window.addEventListener("pageshow", restored);
    return () => window.removeEventListener("pageshow", restored);
  }, []);

  /** Installs the sample data, then builds on it. */
  async function sample(demo: OnboardingDemo) {
    setError(null);
    if (demo.connectionId) return build([demo.connectionId], "sample");
    setBusy({ kind: "sample" });
    try {
      const result = await installDemoAction({ orgId, dataset: demo.key });
      if (result.ok) build([result.data.id], "sample");
      else setError(result.error.message);
    } catch {
      setError(UNREACHABLE);
    }
    setBusy(null);
  }

  /** A known MCP server in one click: its own sign-in page, shared with the workspace under its own name, and back here. */
  async function signInToMcp(service: McpServiceKey, label: string) {
    setError(null);
    setBusy({ kind: "signIn", service });
    trackClient("onboarding_mcp_one_click", { service }, orgId);
    try {
      const name = freeName(label, connections);
      const result = await addConnectionWithSignInAction({ orgId, type: "mcp", name, sharing: "org", service, returnTo });
      // Stays busy while the browser leaves for the sign-in page.
      if (result.ok) return window.location.assign(result.data.authorizationUrl);
      setError(result.error.message);
    } catch {
      setError(UNREACHABLE);
    }
    setBusy(null);
  }

  function choose(next: PickKey) {
    trackClient("onboarding_pick_selected", { pick: next, from: "screen" }, orgId);
    setError(null);
    setPick(next);
  }

  function open(next: Opening) {
    setError(null);
    setOpening(next);
    setDialogOpen(true);
  }

  /** A connection saved without leaving the page (a key or a password): SEO and ads may add more, the rest go straight on. */
  function created(id: string) {
    router.refresh();
    if (pick === "seo" || pick === "ads") return;
    build([id], pick ?? "search");
  }

  const current = picks.find((candidate) => candidate.key === pick) ?? null;

  return (
    <div className="relative mx-auto w-full max-w-2xl px-6 pt-16 pb-16 sm:pt-24">
      <Steps current={current ? 1 : 0} onBack={() => { setError(null); setPick(null); }} disabled={locked} />

      {current ? (
        <ConnectStep
          pick={current}
          offered={offered}
          connections={connections}
          locked={locked}
          signingIn={busy?.kind === "signIn" ? busy.service : null}
          onOpen={open}
          onSignIn={signInToMcp}
          onBuild={(ids) => build(ids, current.key)}
        />
      ) : (
        <PickStep
          picks={picks}
          offered={offered}
          connections={connections}
          demo={demos[0]}
          locked={locked}
          installing={busy?.kind === "sample"}
          onPick={choose}
          onOpen={(entry) => {
            trackClient("onboarding_pick_selected", { pick: "search", source: entry.key }, orgId);
            open(entry.open.kind === "mcp" ? { source: { type: "mcp", flavor: null }, service: entry.open.service } : { source: entry.open.source });
          }}
          onBuild={(ids) => build(ids, "existing")}
          onSample={sample}
        />
      )}

      {building && (
        <p role="status" className="mt-6 flex items-center justify-center gap-2 text-sm text-muted-foreground">
          <Loader2Icon className="size-4 animate-spin" aria-hidden />
          Opening your app…
        </p>
      )}

      {error && (
        <p role="alert" className="mt-6 text-center text-sm text-destructive">
          {error}
        </p>
      )}

      {opening && (
        <ConnectDialog
          key={`${opening.source.type}:${opening.source.flavor ?? ""}:${opening.service ?? ""}:${opening.initialValues?.url ?? ""}:${opening.initialValues?.name ?? ""}`}
          source={opening.source}
          service={opening.service}
          initialValues={opening.initialValues}
          open={dialogOpen}
          onOpenChange={setDialogOpen}
          secretMode={secretMode}
          onCreated={created}
          returnTo={returnTo}
          defaultSharing="org"
        />
      )}
    </div>
  );
}

/** Two steps, and the one before the current one can be gone back to. */
function Steps({ current, onBack, disabled }: { current: 0 | 1; onBack: () => void; disabled: boolean }) {
  const steps = ["Where's your data", "Connect"];
  return (
    <ol className="mb-8 flex items-center justify-center gap-3 text-xs" aria-label="Getting started">
      {steps.map((label, index) => {
        const done = index < current;
        const active = index === current;
        const mark = (
          <span
            aria-hidden
            className={cn(
              "flex size-5 items-center justify-center rounded-full border text-[0.6875rem]",
              active && "border-foreground bg-foreground text-background",
              done && "border-foreground/30 text-foreground",
            )}
          >
            {done ? <CheckIcon className="size-3" /> : index + 1}
          </span>
        );
        return (
          <li key={label} className="flex items-center gap-3">
            {index > 0 && <span aria-hidden className="h-px w-8 bg-border" />}
            {done ? (
              <button
                type="button"
                onClick={onBack}
                disabled={disabled}
                className="flex items-center gap-2 rounded-md px-1 py-1 text-foreground underline decoration-border underline-offset-4 hover:decoration-foreground focus-visible:ring-2 focus-visible:ring-ring/50 focus-visible:outline-none disabled:opacity-60"
              >
                {mark}
                {label}
              </button>
            ) : (
              <span className={cn("flex items-center gap-2 px-1 py-1", active ? "font-medium text-foreground" : "text-muted-foreground")} aria-current={active ? "step" : undefined}>
                {mark}
                {label}
              </span>
            )}
          </li>
        );
      })}
    </ol>
  );
}

function Heading({ title, description }: { title: string; description: string }) {
  return (
    <div className="mb-10 text-center">
      <h1 className="text-3xl font-bold tracking-tight sm:text-[2.25rem] sm:leading-tight">{title}</h1>
      <p className="mx-auto mt-3 max-w-md text-[0.9375rem] text-muted-foreground">{description}</p>
    </div>
  );
}

const card =
  "rounded-xl border bg-background transition-colors hover:border-neutral-300 hover:bg-neutral-50/60 focus-visible:ring-2 focus-visible:ring-ring/50 focus-visible:outline-none disabled:cursor-not-allowed disabled:opacity-60";

/** Every catalog entry someone just starting can connect, but legacy ones. */
function startingEntries(offered: Map<string, SourceOption>): CatalogEntry[] {
  const isOffered = (entry: CatalogEntry) => offered.has(entry.open.kind === "mcp" ? ANY_MCP_SERVER.key : entry.key);
  return CATALOG_CATEGORIES.flatMap((category) => category.entries).filter((entry) => isOffered(entry) && !isLegacyConnector(entry.key));
}

/** The pick a catalog entry is covered by, if one of the cards connects it. */
function coveredBy(entry: CatalogEntry, picks: DataPick[]): PickKey | null {
  if (entry.open.kind === "mcp") return picks.some((pick) => pick.key === "mcp") ? "mcp" : null;
  return picks.find((pick) => pick.sources.includes(entry.key))?.key ?? null;
}

/** `name`, or if a connection has it, the first of "name 2", "name 3"… that's free. */
function freeName(name: string, connections: OnboardingConnection[]): string {
  const used = new Set(connections.map((connection) => connection.name.trim().toLowerCase()));
  if (!used.has(name.toLowerCase())) return name;
  for (let n = 2; ; n++) if (!used.has(`${name} ${n}`.toLowerCase())) return `${name} ${n}`;
}

/**
 * Which of `available` to build on: all of them at first, up to what an app
 * takes. Kept as what was unticked, so one just added starts out ticked.
 */
function useChoice(available: OnboardingConnection[]) {
  const [unticked, setUnticked] = useState<ReadonlySet<string>>(new Set());
  const ticked = available.filter((connection) => !unticked.has(connection.id));
  const chosen = ticked.slice(0, MAX_APP_SOURCES).map((connection) => connection.id);
  function toggle(id: string) {
    // From what's shown as ticked: past the limit, the rest count as unticked.
    const next = new Set(available.map((connection) => connection.id).filter((other) => !chosen.includes(other)));
    if (next.has(id)) next.delete(id);
    else next.add(id);
    setUnticked(next);
  }
  return { chosen, full: chosen.length >= MAX_APP_SOURCES, toggle };
}

/** Connections to tick, for building on some of them. */
function ConnectionChoice({ connections, choice, disabled }: { connections: OnboardingConnection[]; choice: ReturnType<typeof useChoice>; disabled: boolean }) {
  return (
    <ul className="flex flex-wrap gap-x-4 gap-y-1.5">
      {connections.map((connection) => {
        const checked = choice.chosen.includes(connection.id);
        return (
          <li key={connection.id} className="min-w-0">
            <label className="flex items-center gap-2 text-sm">
              <input
                type="checkbox"
                checked={checked}
                disabled={disabled || (!checked && choice.full)}
                onChange={() => choice.toggle(connection.id)}
                className="size-4 shrink-0 accent-foreground"
              />
              <span className="truncate">{connection.name}</span>
            </label>
          </li>
        );
      })}
    </ul>
  );
}

function PickStep({
  picks,
  offered,
  connections,
  demo,
  locked,
  installing,
  onPick,
  onOpen,
  onBuild,
  onSample,
}: {
  picks: DataPick[];
  offered: Map<string, SourceOption>;
  connections: OnboardingConnection[];
  demo: OnboardingDemo | undefined;
  /** Something is under way: nothing else can be started. */
  locked: boolean;
  installing: boolean;
  onPick: (pick: PickKey) => void;
  onOpen: (entry: CatalogEntry) => void;
  onBuild: (ids: string[]) => void;
  onSample: (demo: OnboardingDemo) => void;
}) {
  const [query, setQuery] = useState("");
  const entries = startingEntries(offered);
  const typed = query.trim();
  // Before typing: what the cards don't cover. Typing finds everything, and a covered one opens its card's step.
  const shown = typed ? searchCatalog(typed).filter((entry) => entries.some((candidate) => candidate.key === entry.key)) : entries.filter((entry) => !coveredBy(entry, picks));
  const own = connections.filter((connection) => !connection.demo && connection.ready);
  const choice = useChoice(own);

  return (
    <>
      <Heading title="Where's your data?" description="Pick where your numbers live. OpenDashboards connects to it, read-only, and builds your first dashboard on it." />

      {own.length > 0 && (
        <section aria-labelledby="onboarding-connected" className="mb-8 flex flex-wrap items-end justify-between gap-3 rounded-xl border p-3.5">
          <div className="min-w-0 flex-1 basis-64">
            <h2 id="onboarding-connected" className="mb-2 text-sm font-medium">
              Already connected
            </h2>
            <ConnectionChoice connections={own} choice={choice} disabled={locked} />
          </div>
          <Button size="sm" disabled={locked || choice.chosen.length === 0} onClick={() => onBuild(choice.chosen)}>
            Build with these
            <ArrowRightIcon aria-hidden />
          </Button>
        </section>
      )}

      <ul className="flex flex-col gap-2.5">
        {picks.map((pick) => {
          const tile = pick.key === "mcp" ? ANY_MCP_SERVER.tile : offered.get(pick.sources.find((key) => offered.has(key)) ?? "")?.tile ?? "";
          return (
            <li key={pick.key}>
              <button type="button" onClick={() => onPick(pick.key)} disabled={locked} className={cn(card, "flex w-full items-center gap-3.5 p-4 text-left")}>
                <SourceTile label={tile} className="size-10" />
                <span className="min-w-0 flex-1">
                  <span className="block text-[0.9375rem] font-medium">{pick.title}</span>
                  <span className="mt-0.5 block text-sm text-muted-foreground">{pick.blurb}</span>
                </span>
                <ArrowRightIcon className="size-4 shrink-0 text-muted-foreground" aria-hidden />
              </button>
            </li>
          );
        })}
      </ul>

      <section className="mt-6">
        <label htmlFor="onboarding-search" className="mb-2 block text-sm font-medium">
          Somewhere else? Search all sources
        </label>
        <div className="relative">
          <SearchIcon className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground" aria-hidden />
          <Input
            id="onboarding-search"
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="PostHog, BigQuery, MySQL…"
            className="pl-9"
          />
        </div>
        {/* At most two lines: the cards above are the main way in. */}
        <ul className="mt-2.5 flex max-h-[4.75rem] flex-wrap gap-2 overflow-hidden">
          {shown.map((entry) => {
            const covered = coveredBy(entry, picks);
            return (
              <li key={entry.key}>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  disabled={locked}
                  onClick={() => (covered ? onPick(covered) : onOpen(entry))}
                >
                  <SourceTile label={entry.tile} className="size-4 rounded-[4px] text-[0.5rem]" />
                  {entry.label}
                </Button>
              </li>
            );
          })}
        </ul>
        {typed && shown.length === 0 && (
          <p className="mt-2 text-sm text-muted-foreground">
            Nothing called &ldquo;{typed}&rdquo; yet. If it has a remote MCP server, connect it under{" "}
            <button type="button" onClick={() => onPick("mcp")} disabled={locked} className="font-medium text-foreground underline-offset-2 hover:underline">
              MCP Server
            </button>
            .
          </p>
        )}
      </section>

      {demo && (
        <section className="mt-10">
          <div className="mb-4 flex items-center gap-3 text-xs text-muted-foreground">
            <span aria-hidden className="h-px flex-1 bg-border" />
            Not ready to connect?
            <span aria-hidden className="h-px flex-1 bg-border" />
          </div>
          <button
            type="button"
            onClick={() => onSample(demo)}
            disabled={locked}
            className={cn(card, "flex w-full items-center gap-3.5 border-dashed bg-neutral-50/60 p-4 text-left")}
          >
            <SourceTile label="DM" className="size-10" />
            <span className="min-w-0 flex-1">
              <span className="block text-[0.9375rem] font-medium">Try it with sample data</span>
              <span className="mt-0.5 line-clamp-2 text-sm text-muted-foreground">{demo.description}</span>
              <span className="mt-0.5 block text-sm text-muted-foreground">Connect your own any time.</span>
            </span>
            <span className="flex shrink-0 items-center gap-1 rounded-md border bg-background px-2.5 py-1.5 text-xs font-medium">
              {installing ? <Loader2Icon className="size-3.5 animate-spin text-muted-foreground" aria-hidden /> : "Explore sample"}
            </span>
          </button>
        </section>
      )}
    </>
  );
}

const CONNECT_COPY: Record<PickKey, { title: string; description: string }> = {
  seo: {
    title: "Connect Google Analytics, Search Console and Business Profile",
    description: "Sign in with the Google account that can see your client's site. Connect one or all three; OpenDashboards only reads.",
  },
  ads: { title: "Connect your ad platforms", description: "Sign in to one or both. OpenDashboards only reads reports, never changes campaigns." },
  database: { title: "Connect your database", description: "Paste the connection string. A read-only database user is preferred." },
  mcp: { title: "Connect an MCP server", description: "Paste any server's URL, or pick a popular app. If it needs a sign-in, you'll come straight back here." },
};

function ConnectStep({
  pick,
  offered,
  connections,
  locked,
  signingIn,
  onOpen,
  onSignIn,
  onBuild,
}: {
  pick: DataPick;
  offered: Map<string, SourceOption>;
  connections: OnboardingConnection[];
  locked: boolean;
  signingIn: McpServiceKey | null;
  onOpen: (opening: Opening) => void;
  onSignIn: (service: McpServiceKey, label: string) => void;
  onBuild: (ids: string[]) => void;
}) {
  const copy = CONNECT_COPY[pick.key];
  return (
    <>
      <Heading title={copy.title} description={copy.description} />
      {pick.key === "mcp" ? (
        <McpConnect offered={offered} locked={locked} signingIn={signingIn} onOpen={onOpen} onSignIn={onSignIn} />
      ) : pick.key === "database" ? (
        <ul className="flex flex-col gap-2.5">
          {pick.sources.flatMap((key) => offered.get(key) ?? []).map((source) => (
            <li key={source.key}>
              <button type="button" disabled={locked} onClick={() => onOpen({ source })} className={cn(card, "flex w-full items-center gap-3.5 p-4 text-left")}>
                <SourceTile label={source.tile} className="size-10" />
                <span className="min-w-0 flex-1">
                  <span className="block text-[0.9375rem] font-medium">{source.label}</span>
                  <span className="mt-0.5 block text-sm text-muted-foreground">{source.blurb}</span>
                </span>
                <ArrowRightIcon className="size-4 shrink-0 text-muted-foreground" aria-hidden />
              </button>
            </li>
          ))}
        </ul>
      ) : (
        <SignInList pick={pick} offered={offered} connections={connections} locked={locked} onOpen={onOpen} onBuild={onBuild} />
      )}
    </>
  );
}

/** SEO and ads: a sign-in per platform, as many as they like, then on to the app with all of them. */
function SignInList({
  pick,
  offered,
  connections,
  locked,
  onOpen,
  onBuild,
}: {
  pick: DataPick;
  offered: Map<string, SourceOption>;
  connections: OnboardingConnection[];
  locked: boolean;
  onOpen: (opening: Opening) => void;
  onBuild: (ids: string[]) => void;
}) {
  const types = new Set(pick.sources);
  const connected = connections.filter((connection) => !connection.demo && connection.ready && types.has(connection.type));
  const choice = useChoice(connected);
  return (
    <>
      <ul className="divide-y rounded-xl border">
        {pick.sources.flatMap((key) => offered.get(key) ?? []).map((source) => {
          const mine = connected.filter((connection) => connection.type === source.type);
          return (
            <li key={source.key} className="flex items-center gap-3.5 p-4">
              <SourceTile label={source.tile} className="size-10" />
              <div className="min-w-0 flex-1">
                <p className="text-[0.9375rem] font-medium">{source.label}</p>
                {mine.length ? (
                  <div className="mt-1.5">
                    <ConnectionChoice connections={mine} choice={choice} disabled={locked} />
                  </div>
                ) : (
                  <p className="mt-0.5 truncate text-sm text-muted-foreground">{source.blurb}</p>
                )}
              </div>
              {/* A name of its own from the start: shared connections with the same one can't be told apart. */}
              <Button
                variant={mine.length ? "ghost" : "outline"}
                size="sm"
                disabled={locked}
                onClick={() => onOpen({ source, initialValues: { name: freeName(source.label, connections) } })}
              >
                {mine.length ? <PlusIcon aria-hidden /> : null}
                {mine.length ? "Add another" : "Sign in"}
              </Button>
            </li>
          );
        })}
      </ul>
      <div className="mt-6 flex justify-end">
        <Button disabled={locked || choice.chosen.length === 0} onClick={() => onBuild(choice.chosen)}>
          Build my dashboard
          <ArrowRightIcon aria-hidden />
        </Button>
      </div>
    </>
  );
}

/**
 * Any MCP server by its URL, first and in plain sight; the known ones below.
 * A known one that signs in is one click; one that needs a key opens the form
 * for it.
 */
function McpConnect({
  offered,
  locked,
  signingIn,
  onOpen,
  onSignIn,
}: {
  offered: Map<string, SourceOption>;
  locked: boolean;
  signingIn: McpServiceKey | null;
  onOpen: (opening: Opening) => void;
  onSignIn: (service: McpServiceKey, label: string) => void;
}) {
  const [url, setUrl] = useState("");
  const presets = startingEntries(offered).filter((entry) => entry.open.kind === "mcp");
  const mcp = { type: "mcp" as const, flavor: null };

  function pickPreset(entry: CatalogEntry) {
    if (entry.open.kind !== "mcp") return;
    const service = entry.open.service;
    if (mcpService(service)?.auth.includes("oauth")) onSignIn(service, entry.label);
    else onOpen({ source: mcp, service });
  }

  return (
    <>
      <form
        onSubmit={(event) => {
          event.preventDefault();
          onOpen({ source: mcp, initialValues: { url: url.trim() } });
        }}
        className="rounded-xl border p-4"
      >
        <label htmlFor="onboarding-mcp-url" className="mb-2 block text-sm font-medium">
          Server URL
        </label>
        <div className="flex flex-wrap gap-2">
          <Input
            id="onboarding-mcp-url"
            type="url"
            value={url}
            onChange={(e) => setUrl(e.target.value)}
            placeholder="https://mcp.example.com/mcp"
            autoComplete="off"
            spellCheck={false}
            className="min-w-60 flex-1 font-mono text-[0.8125rem]"
          />
          <Button type="submit" disabled={locked || !url.trim()}>
            Connect
          </Button>
        </div>
        <p className="mt-2 text-xs text-muted-foreground">Next you name it and choose how it signs in: with an account on the server, or an API key.</p>
      </form>

      {presets.length > 0 && (
        <section className="mt-8">
          <h2 className="mb-2.5 text-sm font-medium">Or pick a popular app</h2>
          <ul className="grid grid-cols-2 gap-2.5 sm:grid-cols-3">
            {presets.map((entry) => (
              <li key={entry.key}>
                <button
                  type="button"
                  disabled={locked}
                  onClick={() => pickPreset(entry)}
                  className={cn(card, "flex h-full w-full items-center gap-3 p-3 text-left")}
                >
                  <SourceTile label={entry.tile} className="size-8" />
                  <span className="min-w-0 flex-1 truncate text-sm font-medium">{entry.label}</span>
                  {entry.open.kind === "mcp" && signingIn === entry.open.service && (
                    <Loader2Icon className="size-4 shrink-0 animate-spin text-muted-foreground" aria-hidden />
                  )}
                </button>
              </li>
            ))}
          </ul>
        </section>
      )}

    </>
  );
}

