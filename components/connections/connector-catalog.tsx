"use client";

import { SearchIcon } from "lucide-react";
import { useState } from "react";

import { Input } from "@/components/ui/input";
import type { SourceOption } from "@/lib/sources/catalog";
import { ANY_MCP_SERVER, CATALOG_CATEGORIES, POPULAR, searchCatalog, type CatalogEntry } from "@/lib/sources/directory";

import { LimitPrompt, useAtLimit, useViewOnly } from "@/components/billing/workspace-plan";

import { ConnectDialog } from "./add-connection-button";
import type { SecretMode } from "./connection-form-dialog";
import { SourceTile } from "./source-tile";

/**
 * Every source and known MCP server, by what people build dashboards about.
 * Picking one opens its connect dialog. `sampleData` is a tile that adds the
 * sample dataset, for someone who has connections but hasn't added it.
 * `sources`: the sources this person can add here; an entry shows only when
 * the source it connects through is one of them.
 */
export function ConnectorCatalog({
  secretMode,
  sampleData,
  sources,
}: {
  secretMode: SecretMode;
  sampleData?: React.ReactNode;
  sources: SourceOption[];
}) {
  const [query, setQuery] = useState("");
  const offered = new Set(sources.map((source) => source.key));
  // A known MCP server connects through the MCP source.
  const isOffered = (entry: CatalogEntry) => offered.has(entry.open.kind === "mcp" ? ANY_MCP_SERVER.key : entry.key);
  const shown = (entries: CatalogEntry[]) => entries.filter(isOffered);
  const [selected, setSelected] = useState<CatalogEntry | null>(null);
  const [open, setOpen] = useState(false);
  const searching = query.trim().length > 0;
  const results = searching ? shown(searchCatalog(query)) : [];

  // A new connection: paused while the workspace is over its plan or at its connection limit.
  const viewOnly = useViewOnly();
  const atLimit = useAtLimit("connections");
  const paused = viewOnly || atLimit;

  function pick(entry: CatalogEntry) {
    if (paused) return;
    setSelected(entry);
    setOpen(true);
  }

  return (
    <>
      <LimitPrompt name="connections" className="mb-4" />
      <div className="relative mb-6">
        <SearchIcon className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground" aria-hidden />
        <Input
          type="search"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="Search connectors"
          aria-label="Search connectors"
          className="pl-9"
        />
      </div>

      {searching ? (
        results.length > 0 ? (
          <Group label={`${results.length} ${results.length === 1 ? "result" : "results"}`} entries={results} onPick={pick} disabled={paused} />
        ) : (
          <p className="mb-6 text-sm text-muted-foreground">
            Nothing called &ldquo;{query.trim()}&rdquo; yet. If it has a remote MCP server, connect it below.
          </p>
        )
      ) : (
        <>
          {sampleData && (
            <section className="mb-7">
              <h3 className="mb-2.5 text-xs font-medium tracking-wide text-muted-foreground uppercase">Try it out</h3>
              <ul className="grid grid-cols-[repeat(auto-fill,minmax(11.5rem,1fr))] gap-2.5">
                <li>{sampleData}</li>
              </ul>
            </section>
          )}
          <Group label="Popular" entries={shown(POPULAR)} onPick={pick} disabled={paused} />
          {CATALOG_CATEGORIES.map((category) => (
            <Group
              key={category.key}
              label={category.label}
              description={category.description}
              collapsed={category.collapsed}
              entries={shown(category.entries)}
              onPick={pick}
              disabled={paused}
            />
          ))}
        </>
      )}

      <button
        type="button"
        onClick={() => pick(ANY_MCP_SERVER)}
        disabled={paused}
        className="flex w-full items-center gap-3 rounded-xl border border-dashed p-3.5 text-left transition-colors hover:bg-neutral-50 focus-visible:ring-[3px] focus-visible:ring-ring/50 focus-visible:outline-none disabled:pointer-events-none disabled:opacity-50"
      >
        <SourceTile label={ANY_MCP_SERVER.tile} className="size-9" />
        <span className="min-w-0">
          <span className="block text-sm font-medium">Any MCP server</span>
          <span className="block text-sm text-muted-foreground">Connect another remote server by its URL, with a sign-in or an API key.</span>
        </span>
      </button>

      {selected && (
        <ConnectDialog
          key={selected.key}
          source={selected.open.kind === "source" ? selected.open.source : { type: "mcp", flavor: null }}
          service={selected.open.kind === "mcp" ? selected.open.service : undefined}
          open={open}
          onOpenChange={setOpen}
          secretMode={secretMode}
        />
      )}
    </>
  );
}

type EntriesProps = {
  entries: CatalogEntry[];
  onPick: (entry: CatalogEntry) => void;
  disabled: boolean;
};

const HEADING = "mb-2.5 text-xs font-medium tracking-wide text-muted-foreground uppercase";

/** A category: its label, then its entries. A collapsed one stays closed until opened, and isn't shown with nothing in it. */
function Group({
  label,
  description,
  collapsed = false,
  ...entries
}: { label: string; description?: string; collapsed?: boolean } & EntriesProps) {
  const body = (
    <>
      {description && <p className="mb-2.5 text-xs text-muted-foreground">{description}</p>}
      <EntryGrid {...entries} />
    </>
  );
  if (collapsed) {
    if (entries.entries.length === 0) return null;
    return (
      <details className="mb-7">
        <summary className={`${HEADING} cursor-pointer select-none`}>{label}</summary>
        {body}
      </details>
    );
  }
  return (
    <section className="mb-7">
      <h3 className={HEADING}>{label}</h3>
      {body}
    </section>
  );
}

function EntryGrid({ entries, onPick, disabled }: EntriesProps) {
  return (
    <>
      {/* Fixed-width cards: a short row stays short instead of stretching. */}
      <ul className="grid grid-cols-[repeat(auto-fill,minmax(11.5rem,1fr))] gap-2.5">
        {entries.map((entry) => (
          <li key={entry.key}>
            <button
              type="button"
              onClick={() => onPick(entry)}
              disabled={disabled}
              className="flex h-full w-full items-start gap-3 rounded-xl border p-3 text-left transition-colors hover:bg-neutral-50 focus-visible:ring-[3px] focus-visible:ring-ring/50 focus-visible:outline-none disabled:pointer-events-none disabled:opacity-50"
            >
              <SourceTile label={entry.tile} className="size-9" />
              <span className="min-w-0">
                <span className="block truncate text-sm font-medium">{entry.label}</span>
                <span className="line-clamp-2 text-xs text-muted-foreground">{entry.blurb}</span>
              </span>
            </button>
          </li>
        ))}
      </ul>
    </>
  );
}
