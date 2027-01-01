"use client";

import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { Suspense, useCallback, useEffect, useMemo, useRef, useState, useTransition } from "react";
import { Lock, MoreHorizontal, RotateCcw, WandSparkles, X } from "lucide-react";
import { CardArt } from "@/components/card-art";
import { ManaCurveChart } from "@/components/deck/deck-charts";
import { Button, buttonClassName, EmptyState, Menu, PageHeader, Panel, Select, StatChip, type MenuItem } from "@/components/ui";
import {
  BUILD_SLOT_LABELS,
  BUILD_SLOT_ORDER,
  buildDeckFromCollection,
  isCommanderCandidate,
  suggestSwaps,
  themeOptionsFor,
  type BuildCard,
  type BuildOptions,
  type CollectionBuildResult,
} from "@/domain/builder/from-collection";
import { BRACKET_HINTS, BRACKET_LABELS, isBracket, type Bracket } from "@/domain/builder/quotas";
import type { Card, ThemeId } from "@/domain/types";
import { saveBuiltDeck } from "@/lib/builder/save-built-deck";
import { resolveCardNames } from "@/lib/cards/client";
import { refreshCardPrices } from "@/lib/collection/refresh-prices";
import { usePersistedState } from "@/lib/hooks/use-persisted-state";
import { useInventory } from "@/lib/hooks/use-repository";
import { cn } from "@/lib/utils";

const BRACKET_KEY = "mtg-deck-doctor:build-bracket";
const BRACKETS: Bracket[] = ["casual", "focused", "optimized"];
const BASIC_NAMES = ["Plains", "Island", "Swamp", "Mountain", "Forest", "Wastes"];

/** Basic land cards, resolved once per session; the builder treats them as unlimited. */
let basicsCache: Card[] | null = null;
/** The popularity backfill runs at most once per session. */
let backfillStarted = false;

export default function BuildPage() {
  return (
    <Suspense fallback={<p className="text-sm text-muted">Loading collection…</p>}>
      <DeckBuilder />
    </Suspense>
  );
}

function DeckBuilder() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const { inventory, cards, loading, error, applyCards } = useInventory();
  const [query, setQuery] = useState("");
  const [commanderId, setCommanderId] = useState<string | null>(() => searchParams.get("commander"));
  const [focusTheme, setFocusTheme] = useState<ThemeId | null>(null);
  const [locked, setLocked] = useState<string[]>([]);
  const [excluded, setExcluded] = useState<string[]>([]);
  const [swapFor, setSwapFor] = useState<string | null>(null);
  const [bracket, setBracket] = usePersistedState<Bracket>(BRACKET_KEY, "focused", isBracket);
  const [basics, setBasics] = useState<Card[]>(() => basicsCache ?? []);
  const [backfill, setBackfill] = useState<{ done: number; total: number } | null>(null);
  const [pending, startTransition] = useTransition();
  const [saveError, setSaveError] = useState<string | null>(null);
  const swapPanel = useRef<HTMLDivElement>(null);

  const owned = useMemo(
    () =>
      inventory
        .map((item) => {
          const card = cards.get(item.oracleId);
          return card ? { card, quantity: item.quantity } : null;
        })
        .filter((row): row is { card: Card; quantity: number } => row !== null),
    [inventory, cards],
  );

  useEffect(() => {
    if (basicsCache) return;
    resolveCardNames(BASIC_NAMES)
      .then(({ cards: resolved }) => {
        basicsCache = resolved;
        setBasics(resolved);
      })
      .catch(() => {
        // Offline: the builder falls back to the basics you own.
      });
  }, []);

  const runBackfill = useCallback(
    async (missing: Card[]) => {
      try {
        await refreshCardPrices(missing, {
          onProgress: (progress) => setBackfill(progress),
          onBatch: applyCards,
        });
      } finally {
        setBackfill(null);
      }
    },
    [applyCards],
  );

  // Cards cached before popularity was stored have no EDHREC rank yet: fetch them once.
  useEffect(() => {
    if (loading || backfillStarted || owned.length === 0) return;
    const missing = owned.map((row) => row.card).filter((card) => card.edhrecRank === undefined);
    if (missing.length === 0) return;
    backfillStarted = true;
    void runBackfill(missing);
  }, [loading, owned, runBackfill]);

  const commanders = useMemo(() => {
    const q = query.trim().toLowerCase();
    return owned
      .filter((row) => isCommanderCandidate(row.card))
      .filter((row) => !q || row.card.name.toLowerCase().includes(q))
      .sort((a, b) => a.card.name.localeCompare(b.card.name, undefined, { sensitivity: "base" }));
  }, [owned, query]);

  const commander = commanderId ? cards.get(commanderId) : undefined;
  const themeOptions = useMemo(() => (commander ? themeOptionsFor(commander) : []), [commander]);

  const options = useMemo<BuildOptions>(
    () => ({ bracket, focusTheme, locked, excluded, basics }),
    [bracket, focusTheme, locked, excluded, basics],
  );

  const result = useMemo<CollectionBuildResult | null>(
    () => (commander ? buildDeckFromCollection(commander, owned, options) : null),
    [commander, owned, options],
  );

  const swaps = useMemo(
    () => (result && swapFor ? suggestSwaps(result, swapFor, owned, options) : []),
    [result, swapFor, owned, options],
  );

  const sections = useMemo(() => {
    if (!result) return [];
    return BUILD_SLOT_ORDER.map((slot) => {
      const entries = result.cards.filter((entry) => entry.slot === slot);
      return { slot, entries, count: entries.reduce((sum, e) => sum + e.quantity, 0) };
    }).filter((section) => section.entries.length > 0);
  }, [result]);

  function selectCommander(id: string) {
    if (id === commanderId) return;
    setCommanderId(id);
    setFocusTheme(null);
    setLocked([]);
    setExcluded([]);
    setSwapFor(null);
  }

  function toggleLock(id: string) {
    setLocked((current) => (current.includes(id) ? current.filter((x) => x !== id) : [...current, id]));
  }

  function exclude(id: string) {
    setLocked((current) => current.filter((x) => x !== id));
    setExcluded((current) => (current.includes(id) ? current : [...current, id]));
    if (swapFor === id) setSwapFor(null);
  }

  function swap(oldId: string, newId: string) {
    setExcluded((current) => [...current.filter((x) => x !== newId), oldId]);
    setLocked((current) => [...current.filter((x) => x !== oldId), newId]);
    setSwapFor(null);
  }

  function openSwap(id: string) {
    setSwapFor(id);
    requestAnimationFrame(() => swapPanel.current?.scrollIntoView({ behavior: "smooth", block: "center" }));
  }

  function save() {
    if (!result) return;
    setSaveError(null);
    startTransition(async () => {
      try {
        const id = await saveBuiltDeck(result);
        router.push(`/decks/${id}`);
      } catch (err) {
        setSaveError(err instanceof Error ? err.message : "Could not save that deck.");
      }
    });
  }

  if (loading) return <p className="text-sm text-muted">Loading collection…</p>;
  if (error) return <p className="text-sm text-rose-600">{error}</p>;

  if (owned.length === 0) {
    return (
      <div>
        <PageHeader
          eyebrow="From collection"
          title="Build a Commander deck"
          description="Pick a commander you own. The app fills lands, ramp, draw and interaction from the rest of your collection."
        />
        <EmptyState
          title="Import your collection first"
          description="The builder only uses cards you own."
          action={
            <Link href="/collection" className={buttonClassName()}>
              Go to Collection
            </Link>
          }
        />
      </div>
    );
  }

  const swapTarget = swapFor ? result?.cards.find((entry) => entry.card.oracleId === swapFor) : undefined;
  const changes = locked.length + excluded.length;

  return (
    <div className="space-y-5">
      <PageHeader
        eyebrow="From collection"
        title="Build a Commander deck"
        description="Pick a commander. The builder prefers well-played cards (EDHREC), keeps a sane mana curve, and splits basics by your colour pips. Lock, cut or swap any card and the rest rebuilds."
      />

      {backfill ? (
        <p className="text-sm text-muted" role="status">
          Updating card popularity {backfill.done}/{backfill.total}… The list improves when it finishes.
        </p>
      ) : null}

      <Panel className="space-y-3">
        <label className="block space-y-1.5">
          <span className="text-xs font-medium text-muted">Commander</span>
          <input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search legendary creatures you own"
            className="w-full rounded-xl border border-[var(--border)] bg-[var(--background)] px-3 py-2.5 text-sm outline-none ring-accent focus:ring-2"
          />
        </label>
        {commanders.length === 0 ? (
          <p className="text-sm text-muted">No legendary creatures in your collection match that search.</p>
        ) : (
          <ul className="grid grid-cols-3 gap-2 sm:grid-cols-5 md:grid-cols-6">
            {commanders.slice(0, 48).map(({ card }) => {
              const selected = card.oracleId === commanderId;
              return (
                <li key={card.oracleId}>
                  <button
                    type="button"
                    onClick={() => selectCommander(card.oracleId)}
                    className={cn(
                      "w-full rounded-xl text-left transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent",
                      selected ? "ring-2 ring-accent" : "hover:opacity-90",
                    )}
                  >
                    <CardArt name={card.name} imageUri={card.imageUri} prices={card.prices} size="fill" enlarge={false} />
                    <span className="mt-1 block truncate px-0.5 text-[11px] font-medium leading-snug text-ink">
                      {card.name}
                    </span>
                  </button>
                </li>
              );
            })}
          </ul>
        )}
        {commanders.length > 48 ? (
          <p className="text-xs text-muted">Showing 48 of {commanders.length}. Type to narrow the list.</p>
        ) : null}
      </Panel>

      {result && commander ? (
        <div className="space-y-4">
          <div className="flex flex-wrap items-end justify-between gap-3">
            <div>
              <p className="text-xs font-semibold uppercase tracking-[0.14em] text-accent-strong">Preview</p>
              <h2 className="font-[family-name:var(--font-display)] text-2xl font-semibold text-ink">
                {commander.name}
              </h2>
              <p className="text-sm text-muted">
                {commander.colorIdentity.length > 0 ? commander.colorIdentity.join(" ") : "Colorless"}
                {" · "}
                {result.totalCards} / 100 cards
              </p>
            </div>
            <Button type="button" disabled={pending} onClick={save}>
              <WandSparkles className="h-4 w-4" aria-hidden />
              {pending ? "Saving…" : "Save deck"}
            </Button>
          </div>

          {saveError ? <p className="text-sm text-rose-600">{saveError}</p> : null}

          <Panel className="space-y-4">
            <div className="flex flex-col gap-4 sm:flex-row sm:flex-wrap sm:items-end">
              <fieldset className="space-y-1.5">
                <legend className="text-xs font-medium text-muted">Power level</legend>
                <div className="inline-flex rounded-xl border border-[var(--border)] p-0.5">
                  {BRACKETS.map((value) => (
                    <button
                      key={value}
                      type="button"
                      aria-pressed={bracket === value}
                      title={BRACKET_HINTS[value]}
                      onClick={() => setBracket(value)}
                      className={cn(
                        "rounded-lg px-3 py-1.5 text-sm font-medium transition",
                        bracket === value ? "bg-accent text-white dark:text-black" : "text-ink hover:bg-black/5 dark:hover:bg-white/5",
                      )}
                    >
                      {BRACKET_LABELS[value]}
                    </button>
                  ))}
                </div>
                <p className="text-xs text-muted">{BRACKET_HINTS[bracket]}</p>
              </fieldset>

              {themeOptions.length > 1 ? (
                <Select
                  label="Focus"
                  wrapperClassName="sm:w-56"
                  value={focusTheme ?? ""}
                  onChange={(e) => setFocusTheme((e.target.value || null) as ThemeId | null)}
                >
                  <option value="">Balanced</option>
                  {themeOptions.map((theme) => (
                    <option key={theme.id} value={theme.id}>
                      {theme.label}
                    </option>
                  ))}
                </Select>
              ) : null}

              {changes > 0 ? (
                <div className="flex items-center gap-2 text-sm text-muted sm:ml-auto">
                  <span>
                    {locked.length} locked · {excluded.length} cut
                  </span>
                  <Button
                    variant="secondary"
                    onClick={() => {
                      setLocked([]);
                      setExcluded([]);
                      setSwapFor(null);
                    }}
                  >
                    <RotateCcw className="h-4 w-4" aria-hidden />
                    Reset changes
                  </Button>
                </div>
              ) : null}
            </div>
          </Panel>

          <div className="grid gap-4 lg:grid-cols-2">
            <Panel className="space-y-2">
              <h3 className="text-sm font-semibold text-ink">Quotas</h3>
              <ul className="space-y-2">
                {result.quotas.map((quota) => {
                  const short = quota.have < quota.want;
                  const pct = Math.min(100, Math.round((quota.have / Math.max(1, quota.want)) * 100));
                  return (
                    <li key={quota.id}>
                      <div className="mb-1 flex justify-between text-xs">
                        <span className="text-ink">{quota.label}</span>
                        <span className={short ? "text-amber-700 dark:text-amber-300" : "text-muted"}>
                          {quota.have}/{quota.want}
                        </span>
                      </div>
                      <div className="h-1.5 overflow-hidden rounded-full bg-black/10 dark:bg-white/10">
                        <div
                          className={cn("h-full rounded-full", short ? "bg-amber-500" : "bg-accent")}
                          style={{ width: `${pct}%` }}
                        />
                      </div>
                    </li>
                  );
                })}
              </ul>
              {result.gaps.length > 0 ? (
                <p className="pt-1 text-sm text-amber-800 dark:text-amber-200">
                  Short on {result.gaps.map((g) => g.label.toLowerCase()).join(", ")}. Save anyway, then use
                  Adds to fill from staples.
                </p>
              ) : (
                <p className="pt-1 text-sm text-muted">All role quotas met from your collection.</p>
              )}
            </Panel>
            <Panel className="space-y-3">
              <ManaCurveChart curve={result.curve} averageManaValue={result.averageManaValue} />
              <div className="grid grid-cols-2 gap-2">
                <StatChip label="Avg. mana value" value={result.averageManaValue.toFixed(2)} />
                <StatChip label="Game Changers" value={`${result.gameChangers}`} />
              </div>
            </Panel>
          </div>

          {swapTarget ? (
            <div ref={swapPanel}>
              <Panel className="space-y-3 border-accent/50">
                <div className="flex items-start justify-between gap-3">
                  <div>
                    <h3 className="text-sm font-semibold text-ink">Swap {swapTarget.card.name} for…</h3>
                    <p className="text-xs text-muted">Best cards you own for the same job that are not in the list.</p>
                  </div>
                  <button
                    type="button"
                    aria-label="Close swap suggestions"
                    className="rounded-lg p-1 text-muted hover:bg-black/5 hover:text-ink dark:hover:bg-white/10"
                    onClick={() => setSwapFor(null)}
                  >
                    <X className="h-4 w-4" aria-hidden />
                  </button>
                </div>
                {swaps.length === 0 ? (
                  <p className="text-sm text-muted">Nothing else in your collection does this job.</p>
                ) : (
                  <ul className="grid grid-cols-3 gap-3 sm:grid-cols-4 md:grid-cols-6">
                    {swaps.map((option) => (
                      <li key={option.card.oracleId} className="min-w-0">
                        <button
                          type="button"
                          className="w-full rounded-xl text-left transition hover:opacity-90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
                          onClick={() => swap(swapTarget.card.oracleId, option.card.oracleId)}
                        >
                          <CardArt name={option.card.name} imageUri={option.card.imageUri} size="fill" enlarge={false} />
                          <span className="mt-1 block truncate text-[11px] font-medium text-ink">{option.card.name}</span>
                          <span className="line-clamp-2 text-[11px] leading-snug text-muted">{option.reason}</span>
                        </button>
                      </li>
                    ))}
                  </ul>
                )}
              </Panel>
            </div>
          ) : null}

          {sections.map((section) => (
            <section key={section.slot} className="space-y-2">
              <h3 className="flex items-baseline gap-2 font-[family-name:var(--font-display)] text-lg font-semibold text-ink">
                {BUILD_SLOT_LABELS[section.slot]}
                <span className="text-sm font-normal tabular-nums text-muted">{section.count}</span>
              </h3>
              <ul className="grid grid-cols-3 gap-3 sm:grid-cols-5 md:grid-cols-6">
                {section.entries.map((entry) => (
                  <BuildTile
                    key={entry.card.oracleId}
                    entry={entry}
                    locked={locked.includes(entry.card.oracleId)}
                    onToggleLock={() => toggleLock(entry.card.oracleId)}
                    onExclude={() => exclude(entry.card.oracleId)}
                    onSwap={() => openSwap(entry.card.oracleId)}
                  />
                ))}
              </ul>
            </section>
          ))}
        </div>
      ) : (
        <p className="text-sm text-muted">Select a commander above to preview a list.</p>
      )}
    </div>
  );
}

function BuildTile({
  entry,
  locked,
  onToggleLock,
  onExclude,
  onSwap,
}: {
  entry: BuildCard;
  locked: boolean;
  onToggleLock: () => void;
  onExclude: () => void;
  onSwap: () => void;
}) {
  const isCommander = entry.slot === "COMMANDER";
  const isBasic = /\bbasic\b/i.test(entry.card.typeLine);
  const items: MenuItem[] = isCommander
    ? []
    : isBasic
      ? [{ label: "Cut from this build", onSelect: onExclude }]
      : [
          { label: locked ? "Unlock" : "Lock in the list", onSelect: onToggleLock },
          { label: "Swap for…", onSelect: onSwap },
          { label: "Cut from this build", onSelect: onExclude, danger: true },
        ];

  return (
    <li className="relative min-w-0">
      <CardArt name={entry.card.name} imageUri={entry.card.imageUri} prices={entry.card.prices} size="fill" />
      {locked ? (
        <span
          className="absolute left-1.5 top-1.5 rounded-md bg-accent p-1 text-white shadow dark:text-black"
          title="Locked"
        >
          <Lock className="h-3 w-3" aria-label="Locked" />
        </span>
      ) : null}
      {items.length > 0 ? (
        <div className="absolute right-1.5 top-1.5">
          <Menu
            items={items}
            trigger={(props) => (
              <button
                type="button"
                aria-label={`Options for ${entry.card.name}`}
                className="rounded-lg bg-black/55 p-1 text-white shadow backdrop-blur-sm transition hover:bg-black/75"
                {...props}
              >
                <MoreHorizontal className="h-4 w-4" aria-hidden />
              </button>
            )}
          />
        </div>
      ) : null}
      <div className="mt-1 truncate text-[11px] font-medium text-ink">
        {entry.card.name}
        {entry.quantity > 1 ? <span className="tabular-nums text-muted"> ×{entry.quantity}</span> : null}
      </div>
      <p className="line-clamp-2 text-[11px] leading-snug text-muted">{entry.reason}</p>
    </li>
  );
}
