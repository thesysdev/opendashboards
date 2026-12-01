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
};

export type OnboardingSource = SourceOption;

export type OnboardingDemo = {
  key: string;
  name: string;
  description: string;
  prompts: string[];
  connectionId: string | null;
};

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
  // Back from an SEO or ads sign-in: on that pick's step, to add more or go on.
  const [pick, setPick] = useState<PickKey | null>(arrival.pick === "seo" || arrival.pick === "ads" ? arrival.pick : arrival.landing);
  const [opening, setOpening] = useState<Opening | null>(null);
  const [dialogOpen, setDialogOpen] = useState(false);
  const [error, setError] = useState<string | null>(arrival.error);
  const [building, startBuilding] = useTransition();
  const returnTo = workspacePath(orgId, "apps");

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
    if (arrival.landing) trackClient("onboarding_pick_selected", { pick: arrival.landing, from: "landing" }, orgId);
    router.replace(pathname);
    if (arrival.connection && arrival.pick !== "seo" && arrival.pick !== "ads") build([arrival.connection.id], arrival.pick ?? "search");
    // What the URL said on arrival doesn't change.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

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
      <Steps current={current ? 1 : 0} onBack={() => setPick(null)} disabled={building} />

      {current ? (
        <ConnectStep
          pick={current}
          offered={offered}
          connections={connections}
          building={building}
          onOpen={open}
          onBuild={(ids) => build(ids, current.key)}
        />
      ) : (
        <PickStep
          picks={picks}
          offered={offered}
          connections={connections}
          demos={demos}
          building={building}
          onPick={choose}
          onOpen={(entry) => {
            trackClient("onboarding_pick_selected", { pick: "search", source: entry.key }, orgId);
            open(entry.open.kind === "mcp" ? { source: { type: "mcp", flavor: null }, service: entry.open.service } : { source: entry.open.source });
          }}
          onBuild={build}
          onError={setError}
        />
      )}

      {error && (
        <p role="alert" className="mt-6 text-center text-sm text-destructive">
          {error}
        </p>
      )}

      {opening && (
        <ConnectDialog
          key={`${opening.source.type}:${opening.source.flavor ?? ""}:${opening.service ?? ""}:${opening.initialValues?.url ?? ""}`}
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

function PickStep({
  picks,
  offered,
  connections,
  demos,
  building,
  onPick,
  onOpen,
  onBuild,
  onError,
}: {
  picks: DataPick[];
  offered: Map<string, SourceOption>;
  connections: OnboardingConnection[];
  demos: OnboardingDemo[];
  building: boolean;
  onPick: (pick: PickKey) => void;
  onOpen: (entry: CatalogEntry) => void;
  onBuild: (ids: string[], from: "sample" | "existing") => void;
  onError: (message: string | null) => void;
}) {
  const orgId = useWorkspaceId();
  const [query, setQuery] = useState("");
  const [installing, setInstalling] = useState(false);
  const entries = startingEntries(offered);
  const typed = query.trim();
  // Before typing: what the cards don't cover. Typing finds everything, and a covered one opens its card's step.
  const shown = typed ? searchCatalog(typed).filter((entry) => entries.some((candidate) => candidate.key === entry.key)) : entries.filter((entry) => !coveredBy(entry, picks));
  const own = connections.filter((connection) => !connection.demo);
  const demo = demos[0];

  function sample() {
    if (!demo) return;
    onError(null);
    if (demo.connectionId) return onBuild([demo.connectionId], "sample");
    setInstalling(true);
    void installDemoAction({ orgId, dataset: demo.key }).then((result) => {
      setInstalling(false);
      if (result.ok) onBuild([result.data.id], "sample");
      else onError(result.error.message);
    });
  }

  return (
    <>
      <Heading title="Where's your data?" description="Pick where your numbers live. OpenDashboards connects to it, read-only, and builds your first dashboard on it." />

      {own.length > 0 && (
        <section className="mb-8 flex flex-wrap items-center justify-between gap-3 rounded-xl border p-3.5">
          <span className="min-w-0 text-sm">
            <span className="font-medium">Already connected: </span>
            <span className="text-muted-foreground">{own.map((connection) => connection.name).join(", ")}</span>
          </span>
          <Button size="sm" disabled={building} onClick={() => onBuild(own.map((connection) => connection.id), "existing")}>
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
              <button type="button" onClick={() => onPick(pick.key)} disabled={building} className={cn(card, "flex w-full items-center gap-3.5 p-4 text-left")}>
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
                  disabled={building}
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
            <button type="button" onClick={() => onPick("mcp")} className="font-medium text-foreground underline-offset-2 hover:underline">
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
            onClick={sample}
            disabled={building || installing}
            className={cn(card, "flex w-full items-center gap-3.5 border-dashed bg-neutral-50/60 p-4 text-left")}
          >
            <SourceTile label="DM" className="size-10" />
            <span className="min-w-0 flex-1">
              <span className="block text-[0.9375rem] font-medium">Try it with sample data</span>
              <span className="mt-0.5 line-clamp-2 text-sm text-muted-foreground">{demo.description}</span>
              <span className="mt-0.5 block text-sm text-muted-foreground">Connect your own any time.</span>
            </span>
            <span className="flex shrink-0 items-center gap-1 rounded-md border bg-background px-2.5 py-1.5 text-xs font-medium">
              {installing || building ? <Loader2Icon className="size-3.5 animate-spin text-muted-foreground" aria-hidden /> : "Explore sample"}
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
  building,
  onOpen,
  onBuild,
}: {
  pick: DataPick;
  offered: Map<string, SourceOption>;
  connections: OnboardingConnection[];
  building: boolean;
  onOpen: (opening: Opening) => void;
  onBuild: (ids: string[]) => void;
}) {
  const copy = CONNECT_COPY[pick.key];
  return (
    <>
      <Heading title={copy.title} description={copy.description} />
      {pick.key === "mcp" ? (
        <McpConnect offered={offered} connections={connections} building={building} onOpen={onOpen} />
      ) : pick.key === "database" ? (
        <ul className="flex flex-col gap-2.5">
          {pick.sources.flatMap((key) => offered.get(key) ?? []).map((source) => (
            <li key={source.key}>
              <button type="button" disabled={building} onClick={() => onOpen({ source })} className={cn(card, "flex w-full items-center gap-3.5 p-4 text-left")}>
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
        <SignInList pick={pick} offered={offered} connections={connections} building={building} onOpen={onOpen} onBuild={onBuild} />
      )}
    </>
  );
}

/** SEO and ads: a sign-in per platform, as many as they like, then on to the app with all of them. */
function SignInList({
  pick,
  offered,
  connections,
  building,
  onOpen,
  onBuild,
}: {
  pick: DataPick;
  offered: Map<string, SourceOption>;
  connections: OnboardingConnection[];
  building: boolean;
  onOpen: (opening: Opening) => void;
  onBuild: (ids: string[]) => void;
}) {
  const types = new Set(pick.sources);
  const connected = connections.filter((connection) => !connection.demo && types.has(connection.type));
  return (
    <>
      <ul className="divide-y rounded-xl border">
        {pick.sources.flatMap((key) => offered.get(key) ?? []).map((source) => {
          const mine = connected.filter((connection) => connection.type === source.type);
          return (
            <li key={source.key} className="flex items-center gap-3.5 p-4">
              <SourceTile label={source.tile} className="size-10" />
              <span className="min-w-0 flex-1">
                <span className="block text-[0.9375rem] font-medium">{source.label}</span>
                <span className="mt-0.5 block truncate text-sm text-muted-foreground">
                  {mine.length ? `Connected: ${mine.map((connection) => connection.name).join(", ")}` : source.blurb}
                </span>
              </span>
              <Button variant={mine.length ? "ghost" : "outline"} size="sm" disabled={building} onClick={() => onOpen({ source })}>
                {mine.length ? <PlusIcon aria-hidden /> : null}
                {mine.length ? "Add another" : "Sign in"}
              </Button>
            </li>
          );
        })}
      </ul>
      <div className="mt-6 flex justify-end">
        <Button disabled={building || connected.length === 0} onClick={() => onBuild(connected.map((connection) => connection.id))}>
          {building && <Loader2Icon className="animate-spin" aria-hidden />}
          {building ? "Opening your app…" : "Build my dashboard"}
          {!building && <ArrowRightIcon aria-hidden />}
        </Button>
      </div>
    </>
  );
}

/** `name`, or if a connection has it, the first of "name 2", "name 3"… that's free. */
function freeName(name: string, taken: string[]): string {
  const used = new Set(taken.map((other) => other.trim().toLowerCase()));
  if (!used.has(name.toLowerCase())) return name;
  for (let n = 2; ; n++) if (!used.has(`${name} ${n}`.toLowerCase())) return `${name} ${n}`;
}

/**
 * Any MCP server by its URL, first and in plain sight; the known ones below.
 * A known one that signs in is one click: its own sign-in page, shared with
 * the workspace under its own name, and back here. One that needs a key
 * opens the form for it.
 */
function McpConnect({
  offered,
  connections,
  building,
  onOpen,
}: {
  offered: Map<string, SourceOption>;
  connections: OnboardingConnection[];
  building: boolean;
  onOpen: (opening: Opening) => void;
}) {
  const orgId = useWorkspaceId();
  const [url, setUrl] = useState("");
  const [signingIn, setSigningIn] = useState<McpServiceKey | null>(null);
  const [error, setError] = useState<string | null>(null);
  const presets = startingEntries(offered).filter((entry) => entry.open.kind === "mcp");
  const mcp = { type: "mcp" as const, flavor: null };

  async function signIn(service: McpServiceKey, label: string) {
    setError(null);
    setSigningIn(service);
    trackClient("onboarding_mcp_one_click", { service }, orgId);
    const name = freeName(label, connections.map((connection) => connection.name));
    const result = await addConnectionWithSignInAction({ orgId, type: "mcp", name, sharing: "org", service, returnTo: workspacePath(orgId, "apps") });
    if (!result.ok) {
      setSigningIn(null);
      return setError(result.error.message);
    }
    window.location.assign(result.data.authorizationUrl);
  }

  function pickPreset(entry: CatalogEntry) {
    if (entry.open.kind !== "mcp") return;
    const service = entry.open.service;
    if (mcpService(service)?.auth.includes("oauth")) void signIn(service, entry.label);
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
          <Button type="submit" disabled={building || !url.trim()}>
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
                  disabled={building || signingIn !== null}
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

      {error && (
        <p role="alert" className="mt-4 text-sm text-destructive">
          {error}
        </p>
      )}

      {building && (
        <p role="status" className="mt-6 flex items-center justify-center gap-2 text-sm text-muted-foreground">
          <Loader2Icon className="size-4 animate-spin" aria-hidden />
          Connected. Opening your app…
        </p>
      )}
    </>
  );
}

