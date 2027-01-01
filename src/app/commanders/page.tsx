"use client";

import Link from "next/link";
import { useMemo, useState } from "react";
import { Layers, WandSparkles } from "lucide-react";
import { CardArt } from "@/components/card-art";
import { ManaCost } from "@/components/mana-cost";
import { buttonClassName, EmptyState, inputClassName, PageHeader, Panel } from "@/components/ui";
import {
  groupCommandersByColors,
  listCommanders,
  matchesCommanderColors,
  type CommanderColorFilter,
  type CommanderOption,
} from "@/domain/collection/commanders";
import { usePersistedState } from "@/lib/hooks/use-persisted-state";
import { useDeckShelf, useInventory } from "@/lib/hooks/use-repository";
import { cn } from "@/lib/utils";

type DeckFilter = "all" | "free" | "used";

const COLORS_KEY = "mtg-deck-doctor:commanders-colors";
const DECKS_KEY = "mtg-deck-doctor:commanders-decks";

const COLOR_BUTTONS: { value: CommanderColorFilter; label: string }[] = [
  { value: "W", label: "White" },
  { value: "U", label: "Blue" },
  { value: "B", label: "Black" },
  { value: "R", label: "Red" },
  { value: "G", label: "Green" },
  { value: "C", label: "Colorless" },
];

const DECK_FILTERS: { value: DeckFilter; label: string }[] = [
  { value: "all", label: "All" },
  { value: "free", label: "No deck yet" },
  { value: "used", label: "Has a deck" },
];

function isDeckFilter(value: string): value is DeckFilter {
  return DECK_FILTERS.some((opt) => opt.value === value);
}

/** Selected colors stored as letters, e.g. "WB"; "all" means no color filter. */
function isColorSelection(value: string): value is string {
  return value === "all" || /^(C|[WUBRG]{1,5})$/.test(value);
}

function matchesDeckFilter(option: CommanderOption, filter: DeckFilter): boolean {
  if (filter === "all") return true;
  return filter === "used" ? option.decks.length > 0 : option.decks.length === 0;
}

export default function CommandersPage() {
  const collection = useInventory();
  const shelf = useDeckShelf();
  const [query, setQuery] = useState("");
  const [colorSelection, setColorSelection] = usePersistedState<string>(COLORS_KEY, "all", isColorSelection);
  const [deckFilter, setDeckFilter] = usePersistedState(DECKS_KEY, "all", isDeckFilter);

  const commanders = useMemo(
    () => listCommanders(collection.inventory, collection.cards, shelf.decks, shelf.cards),
    [collection.inventory, collection.cards, shelf.decks, shelf.cards],
  );

  const selectedColors = useMemo(
    () => (colorSelection === "all" ? [] : (colorSelection.split("") as CommanderColorFilter[])),
    [colorSelection],
  );

  // Name and color matches; the deck filter's counts are taken from these.
  const matching = useMemo(() => {
    const q = query.trim().toLowerCase();
    return commanders.filter(
      (option) =>
        matchesCommanderColors(option.card, selectedColors) &&
        (!q || option.card.name.toLowerCase().includes(q)),
    );
  }, [commanders, query, selectedColors]);

  const groups = useMemo(
    () => groupCommandersByColors(matching.filter((option) => matchesDeckFilter(option, deckFilter))),
    [matching, deckFilter],
  );

  function toggleColor(color: CommanderColorFilter) {
    if (selectedColors.includes(color)) {
      setColorSelection(selectedColors.filter((c) => c !== color).join("") || "all");
    } else if (color === "C") {
      setColorSelection("C");
    } else {
      setColorSelection([...selectedColors.filter((c) => c !== "C"), color].join(""));
    }
  }

  // Wait for decks too, so nothing is briefly shown as having no deck.
  if (collection.loading || shelf.loading) return <p className="text-sm text-muted">Loading commanders…</p>;
  const error = collection.error ?? shelf.error;
  if (error) return <p className="text-sm text-rose-600">{error}</p>;

  return (
    <div className="space-y-5">
      <PageHeader
        eyebrow="Collection"
        title="Commanders"
        description="Every card you own that can lead a Commander deck, and the decks it already leads."
      />

      {commanders.length === 0 ? (
        <EmptyState
          title="No commanders yet"
          description="Import your collection and every legendary creature in it shows up here."
          action={
            <Link href="/collection" className={buttonClassName()}>
              Go to Collection
            </Link>
          }
        />
      ) : (
        <>
          <Panel className="space-y-4">
            <label className="block space-y-1.5">
              <span className="text-xs font-medium text-muted">Search</span>
              <input
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="Search by name"
                className={inputClassName}
              />
            </label>

            <div className="flex flex-col gap-4 sm:flex-row sm:flex-wrap sm:items-start sm:justify-between">
              <fieldset className="space-y-1.5">
                <legend className="text-xs font-medium text-muted">Contains colors</legend>
                <div className="flex flex-wrap gap-1.5">
                  {COLOR_BUTTONS.map(({ value, label }) => {
                    const active = selectedColors.includes(value);
                    return (
                      <button
                        key={value}
                        type="button"
                        aria-pressed={active}
                        aria-label={label}
                        title={label}
                        onClick={() => toggleColor(value)}
                        className={cn(
                          "inline-flex h-10 w-10 items-center justify-center rounded-xl border transition",
                          active
                            ? "border-accent bg-accent/15 ring-1 ring-accent"
                            : "border-[var(--border)] hover:border-accent/50",
                        )}
                      >
                        <ManaCost cost={`{${value}}`} size="md" />
                      </button>
                    );
                  })}
                </div>
              </fieldset>

              <fieldset className="space-y-1.5">
                <legend className="text-xs font-medium text-muted">Deck</legend>
                <div className="inline-flex rounded-xl border border-[var(--border)] p-0.5">
                  {DECK_FILTERS.map(({ value, label }) => (
                    <button
                      key={value}
                      type="button"
                      aria-pressed={deckFilter === value}
                      onClick={() => setDeckFilter(value)}
                      className={cn(
                        "rounded-lg px-3 py-1.5 text-sm font-medium transition",
                        deckFilter === value
                          ? "bg-accent text-white dark:text-black"
                          : "text-ink hover:bg-black/5 dark:hover:bg-white/5",
                      )}
                    >
                      {label}{" "}
                      <span className="tabular-nums opacity-75">
                        {matching.filter((option) => matchesDeckFilter(option, value)).length}
                      </span>
                    </button>
                  ))}
                </div>
              </fieldset>
            </div>
          </Panel>

          {groups.length === 0 ? (
            <Panel>
              <p className="py-8 text-center text-sm text-muted">No commanders match these filters.</p>
            </Panel>
          ) : (
            groups.map((group) => (
              <section key={group.key} className="space-y-3">
                <h2 className="flex items-center gap-2 font-[family-name:var(--font-display)] text-lg font-semibold text-ink">
                  <ManaCost
                    cost={group.colors.length > 0 ? group.colors.map((c) => `{${c}}`).join("") : "{C}"}
                    size="md"
                  />
                  <span>{group.name}</span>
                  <span className="text-sm font-normal tabular-nums text-muted">{group.commanders.length}</span>
                </h2>
                <ul className="grid grid-cols-2 gap-3 sm:grid-cols-3 sm:gap-4 md:grid-cols-4 lg:grid-cols-5">
                  {group.commanders.map((option) => (
                    <CommanderTile key={option.card.oracleId} option={option} />
                  ))}
                </ul>
              </section>
            ))
          )}
        </>
      )}
    </div>
  );
}

function CommanderTile({ option }: { option: CommanderOption }) {
  const { card, decks, owned } = option;
  const used = decks.length > 0;

  return (
    <li className="min-w-0">
      <div className={cn("relative rounded-xl", used && "ring-2 ring-accent")}>
        <CardArt name={card.name} imageUri={card.imageUri} prices={card.prices} size="fill" />
        {used ? (
          <span className="pointer-events-none absolute right-1.5 top-1.5 rounded-md bg-accent px-1.5 py-0.5 text-[11px] font-semibold text-white shadow dark:text-black">
            {decks.length === 1 ? "Has a deck" : `${decks.length} decks`}
          </span>
        ) : null}
      </div>
      <div className="mt-1.5 space-y-1 px-0.5">
        <div className="truncate text-sm font-medium leading-snug text-ink" title={card.name}>
          {card.name}
        </div>
        {decks.map((deck) => (
          <Link
            key={deck.id}
            href={`/decks/${deck.id}`}
            title={deck.name}
            className="flex min-w-0 items-center gap-1 text-xs font-medium text-accent-strong hover:underline"
          >
            <Layers className="h-3 w-3 shrink-0" aria-hidden />
            <span className="truncate">{deck.name}</span>
          </Link>
        ))}
        {!used ? (
          <Link
            href={`/build?commander=${encodeURIComponent(card.oracleId)}`}
            className="inline-flex items-center gap-1 text-xs font-medium text-muted hover:text-ink hover:underline"
          >
            <WandSparkles className="h-3 w-3" aria-hidden />
            Build deck
          </Link>
        ) : null}
        {!owned ? <p className="text-[11px] text-muted">Not in collection</p> : null}
      </div>
    </li>
  );
}
