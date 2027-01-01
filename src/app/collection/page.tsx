"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { Check, Copy, Crown, Eye, EyeOff, Library, Minus, Plus, RefreshCw, Upload, WandSparkles } from "lucide-react";
import { CardArt } from "@/components/card-art";
import { useDialog } from "@/components/dialog";
import { useToast } from "@/components/toast";
import {
  Button,
  buttonClassName,
  EmptyState,
  PageHeader,
  Panel,
  selectClassName,
  StatChip,
} from "@/components/ui";
import { classifyCard } from "@/domain/cards/classifier";
import {
  CARD_ROLE_LABELS,
  type Card,
  type CardRole,
  type Color,
  type InventoryItem,
} from "@/domain/types";
import { fetchCardsBySet, fetchSetNames } from "@/lib/cards/client";
import {
  importArchidektCollectionCsv,
  type CollectionImportResult,
} from "@/lib/collection/import-collection";
import { usePersistedState } from "@/lib/hooks/use-persisted-state";
import { useInventory } from "@/lib/hooks/use-repository";
import { getRepository } from "@/lib/storage";
import { collectionValue, isPriceStale, oldestPriceDate, rowValue } from "@/domain/collection/value";
import { refreshCardPrices, type RefreshProgress } from "@/lib/collection/refresh-prices";
import { cardEurPrice, cn, formatCardPrices, formatEur, formatRelative } from "@/lib/utils";

type CollectionSort = "name" | "quantity" | "price" | "manaValue";
type ColorFilter = "all" | Color | "C";
type TypeFilter =
  | "all"
  | "creature"
  | "instant"
  | "sorcery"
  | "artifact"
  | "enchantment"
  | "planeswalker"
  | "land"
  | "other";

const SORT_KEY = "mtg-deck-doctor:collection-sort";
const COLOR_KEY = "mtg-deck-doctor:collection-color";
const TYPE_KEY = "mtg-deck-doctor:collection-type";
const SET_KEY = "mtg-deck-doctor:collection-set";

const SORT_OPTIONS: { value: CollectionSort; label: string }[] = [
  { value: "name", label: "Name" },
  { value: "quantity", label: "Quantity" },
  { value: "price", label: "Price (EUR)" },
  { value: "manaValue", label: "Mana value" },
];

const COLOR_OPTIONS: { value: ColorFilter; label: string }[] = [
  { value: "all", label: "All colors" },
  { value: "W", label: "White" },
  { value: "U", label: "Blue" },
  { value: "B", label: "Black" },
  { value: "R", label: "Red" },
  { value: "G", label: "Green" },
  { value: "C", label: "Colorless" },
];

const TYPE_OPTIONS: { value: TypeFilter; label: string }[] = [
  { value: "all", label: "All types" },
  { value: "creature", label: "Creature" },
  { value: "instant", label: "Instant" },
  { value: "sorcery", label: "Sorcery" },
  { value: "artifact", label: "Artifact" },
  { value: "enchantment", label: "Enchantment" },
  { value: "planeswalker", label: "Planeswalker" },
  { value: "land", label: "Land" },
  { value: "other", label: "Other" },
];

const ROLE_FILTER_OPTIONS: CardRole[] = [
  "RAMP",
  "CARD_DRAW",
  "SPOT_REMOVAL",
  "BOARD_WIPE",
  "COUNTERSPELL",
  "TUTOR",
  "PROTECTION",
  "WIN_CONDITION",
  "LAND",
];

function isCollectionSort(value: string): value is CollectionSort {
  return value === "name" || value === "quantity" || value === "price" || value === "manaValue";
}

function isColorFilter(value: string): value is ColorFilter {
  return value === "all" || value === "W" || value === "U" || value === "B" || value === "R" || value === "G" || value === "C";
}

function isTypeFilter(value: string): value is TypeFilter {
  return (
    value === "all" ||
    value === "creature" ||
    value === "instant" ||
    value === "sorcery" ||
    value === "artifact" ||
    value === "enchantment" ||
    value === "planeswalker" ||
    value === "land" ||
    value === "other"
  );
}

function isSetFilter(value: string): value is string {
  return value === "all" || /^[a-z0-9]{3,6}$/.test(value);
}

function matchesType(card: Card | undefined, filter: TypeFilter): boolean {
  if (filter === "all") return true;
  if (!card) return filter === "other";
  const type = card.typeLine.toLowerCase();
  if (filter === "land") return type.includes("land");
  if (filter === "creature") return type.includes("creature");
  if (filter === "instant") return type.includes("instant");
  if (filter === "sorcery") return type.includes("sorcery");
  if (filter === "artifact") return type.includes("artifact");
  if (filter === "enchantment") return type.includes("enchantment");
  if (filter === "planeswalker") return type.includes("planeswalker");
  return !(
    type.includes("land") ||
    type.includes("creature") ||
    type.includes("instant") ||
    type.includes("sorcery") ||
    type.includes("artifact") ||
    type.includes("enchantment") ||
    type.includes("planeswalker")
  );
}

function matchesColor(card: Card | undefined, filter: ColorFilter): boolean {
  if (filter === "all") return true;
  if (!card) return false;
  if (filter === "C") return card.colorIdentity.length === 0;
  return card.colorIdentity.includes(filter);
}

interface CollectionRow {
  item: InventoryItem;
  card: Card | undefined;
  roles: CardRole[];
  /** True when this tile is a set checklist gap, not an owned inventory row. */
  missing?: boolean;
}

export default function CollectionPage() {
  const { inventory, cards, loading, error, refresh, setQuantity, applyCards } = useInventory();
  const [priceRefresh, setPriceRefresh] = useState<RefreshProgress | null>(null);
  const dialog = useDialog();
  const toast = useToast();
  const fileRef = useRef<HTMLInputElement>(null);
  const priceRefreshRunning = useRef(false);
  const autoRefreshDone = useRef(false);
  const [query, setQuery] = useState("");
  const [roleFilter, setRoleFilter] = useState<CardRole | "all">("all");
  const [sort, setSort] = usePersistedState(SORT_KEY, "name", isCollectionSort);
  const [colorFilter, setColorFilter] = usePersistedState(COLOR_KEY, "all", isColorFilter);
  const [typeFilter, setTypeFilter] = usePersistedState(TYPE_KEY, "all", isTypeFilter);
  const [setFilter, setSetFilter] = usePersistedState<string>(SET_KEY, "all", isSetFilter);
  const [showMissing, setShowMissing] = useState(false);
  const [setCards, setSetCards] = useState<Card[]>([]);
  const [loadingSet, setLoadingSet] = useState(false);
  const [setError, setSetError] = useState<string | null>(null);
  const [setNames, setSetNames] = useState<Map<string, string>>(() => new Map());
  const [copiedMissing, setCopiedMissing] = useState(false);
  const [importing, setImporting] = useState(false);
  const [clearing, setClearing] = useState(false);
  const [importMessage, setImportMessage] = useState<string | null>(null);
  const [lastImport, setLastImport] = useState<CollectionImportResult | null>(null);

  const ownedOracleIds = useMemo(
    () => new Set(inventory.map((item) => item.oracleId)),
    [inventory],
  );

  useEffect(() => {
    let cancelled = false;
    void fetchSetNames()
      .then((names) => {
        if (!cancelled) setSetNames(names);
      })
      .catch(() => {
        // Labels fall back to set codes when the catalog is unavailable.
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const setOptions = useMemo(() => {
    const counts = new Map<string, number>();
    for (const item of inventory) {
      const code = cards.get(item.oracleId)?.setCode?.trim().toLowerCase();
      if (!code) continue;
      counts.set(code, (counts.get(code) ?? 0) + 1);
    }
    return [...counts.entries()]
      .map(([code, ownedCount]) => ({
        code,
        ownedCount,
        name: setNames.get(code) ?? code.toUpperCase(),
      }))
      .sort((a, b) => a.name.localeCompare(b.name));
  }, [inventory, cards, setNames]);

  useEffect(() => {
    if (setFilter !== "all" && !setOptions.some((opt) => opt.code === setFilter)) {
      setSetFilter("all");
      setShowMissing(false);
    }
  }, [setFilter, setOptions, setSetFilter]);

  useEffect(() => {
    if (setFilter === "all") {
      setShowMissing(false);
      setSetCards([]);
      setSetError(null);
      setLoadingSet(false);
    }
  }, [setFilter]);

  useEffect(() => {
    if (!showMissing || setFilter === "all") {
      setSetCards([]);
      setSetError(null);
      setLoadingSet(false);
      return;
    }

    let cancelled = false;
    setLoadingSet(true);
    setSetError(null);
    void fetchCardsBySet(setFilter)
      .then((cardsInSet) => {
        if (cancelled) return;
        setSetCards(cardsInSet);
      })
      .catch((err) => {
        if (cancelled) return;
        setSetCards([]);
        setSetError(err instanceof Error ? err.message : "Could not load that set.");
      })
      .finally(() => {
        if (!cancelled) setLoadingSet(false);
      });

    return () => {
      cancelled = true;
    };
  }, [showMissing, setFilter]);

  const rows = useMemo<CollectionRow[]>(() => {
    return inventory.map((item) => {
      const card = cards.get(item.oracleId);
      return {
        item,
        card,
        roles: card ? classifyCard(card) : [],
      };
    });
  }, [inventory, cards]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    const list = rows.filter((row) => {
      if (setFilter !== "all") {
        const code = row.card?.setCode?.trim().toLowerCase() ?? "";
        if (code !== setFilter) return false;
      }
      if (!matchesColor(row.card, colorFilter)) return false;
      if (!matchesType(row.card, typeFilter)) return false;
      if (roleFilter !== "all" && !row.roles.includes(roleFilter)) return false;
      if (!q) return true;
      const name = row.card?.name ?? row.item.oracleId;
      return name.toLowerCase().includes(q);
    });

    if (showMissing && setFilter !== "all") {
      for (const card of setCards) {
        if (ownedOracleIds.has(card.oracleId)) continue;
        const roles = classifyCard(card);
        if (!matchesColor(card, colorFilter)) continue;
        if (!matchesType(card, typeFilter)) continue;
        if (roleFilter !== "all" && !roles.includes(roleFilter)) continue;
        if (q && !card.name.toLowerCase().includes(q)) continue;
        list.push({
          item: { oracleId: card.oracleId, quantity: 0 },
          card,
          roles,
          missing: true,
        });
      }
    }

    list.sort((a, b) => {
      if (Boolean(a.missing) !== Boolean(b.missing)) {
        return a.missing ? 1 : -1;
      }
      switch (sort) {
        case "quantity":
          return b.item.quantity - a.item.quantity || compareName(a, b);
        case "price": {
          const pa = cardEurPrice(a.card) ?? -1;
          const pb = cardEurPrice(b.card) ?? -1;
          return pb - pa || compareName(a, b);
        }
        case "manaValue": {
          const ma = a.card?.manaValue ?? -1;
          const mb = b.card?.manaValue ?? -1;
          return ma - mb || compareName(a, b);
        }
        case "name":
        default:
          return compareName(a, b);
      }
    });

    return list;
  }, [
    rows,
    query,
    colorFilter,
    typeFilter,
    roleFilter,
    sort,
    setFilter,
    showMissing,
    setCards,
    ownedOracleIds,
  ]);

  const totalCopies = useMemo(
    () => inventory.reduce((sum, item) => sum + item.quantity, 0),
    [inventory],
  );

  const filtersActive =
    query.trim() !== "" ||
    setFilter !== "all" ||
    colorFilter !== "all" ||
    typeFilter !== "all" ||
    roleFilter !== "all";

  // Value of exactly what the filters show, so a set / color / type filter
  // answers "what is this part of my collection worth?".
  const shownValue = useMemo(
    () =>
      collectionValue(
        filtered
          .filter((row) => !row.missing)
          .map((row) => ({
            card: row.card,
            quantity: row.item.quantity,
            foilQuantity: row.item.foilQuantity,
            purchaseEur: row.item.purchaseEur,
          })),
      ),
    [filtered],
  );

  // One non-foil copy of each missing card that matches the filters.
  const missingValue = useMemo(
    () =>
      collectionValue(
        filtered.filter((row) => row.missing).map((row) => ({ card: row.card, quantity: 1 })),
      ),
    [filtered],
  );

  const ownedCards = useMemo(
    () => inventory.map((item) => cards.get(item.oracleId)).filter((card): card is Card => Boolean(card)),
    [inventory, cards],
  );
  const pricesFrom = useMemo(() => oldestPriceDate(ownedCards), [ownedCards]);

  const runPriceRefresh = useCallback(
    async (targets: Card[], announce: boolean) => {
      if (targets.length === 0 || priceRefreshRunning.current) return;
      priceRefreshRunning.current = true;
      try {
        const result = await refreshCardPrices(targets, {
          onProgress: setPriceRefresh,
          onBatch: applyCards,
        });
        if (announce || result.failed > 0) {
          toast(
            result.failed > 0
              ? `Updated ${result.refreshed} price(s); ${result.failed} could not be refreshed.`
              : `Updated ${result.refreshed} price(s).`,
            { tone: result.failed > 0 && result.refreshed === 0 ? "error" : "success" },
          );
        }
      } finally {
        priceRefreshRunning.current = false;
        setPriceRefresh(null);
      }
    },
    [applyCards, toast],
  );

  // Once per visit: refresh prices older than a day in the background.
  useEffect(() => {
    if (loading || autoRefreshDone.current || ownedCards.length === 0) return;
    autoRefreshDone.current = true;
    const now = Date.now();
    const stale = ownedCards.filter((card) => isPriceStale(card, now));
    void runPriceRefresh(stale, false);
  }, [loading, ownedCards, runPriceRefresh]);

  const missingInSet = useMemo(() => {
    if (setFilter === "all" || setCards.length === 0) return [] as Card[];
    return setCards
      .filter((card) => !ownedOracleIds.has(card.oracleId))
      .slice()
      .sort((a, b) => a.name.localeCompare(b.name));
  }, [setFilter, setCards, ownedOracleIds]);

  const missingCount = missingInSet.length;

  const selectedSetLabel =
    setFilter === "all"
      ? "All sets"
      : (setNames.get(setFilter) ?? setFilter.toUpperCase());

  async function copyMissingNames() {
    if (missingInSet.length === 0) return;
    const text = missingInSet.map((card) => card.name).join("\n");
    try {
      await navigator.clipboard.writeText(text);
      setCopiedMissing(true);
      window.setTimeout(() => setCopiedMissing(false), 2000);
    } catch {
      setImportMessage("Could not copy missing card names.");
    }
  }

  async function setOwned(oracleId: string, quantity: number) {
    try {
      await setQuantity(oracleId, quantity);
    } catch {
      // Hook rolls inventory back via refresh; surface nothing extra for a tap.
    }
  }

  async function clearCollection() {
    if (inventory.length === 0 || clearing) return;
    const ok = await dialog.confirm({
      title: "Delete your entire collection?",
      description:
        "Owned-card counts will be removed. Deck lists stay. This cannot be undone.",
      confirmLabel: "Delete collection",
      danger: true,
    });
    if (!ok) return;
    setClearing(true);
    setImportMessage(null);
    try {
      await getRepository().clearInventory();
      await refresh();
      toast("Collection deleted.");
    } catch (err) {
      setImportMessage(err instanceof Error ? err.message : "Could not delete the collection.");
    } finally {
      setClearing(false);
    }
  }

  async function onFileSelected(file: File | null) {
    if (!file) return;
    setImporting(true);
    setImportMessage("Starting import…");
    setLastImport(null);
    try {
      const text = await file.text();
      const result = await importArchidektCollectionCsv(text, (progress) => {
        setImportMessage(progress.message);
      });
      setLastImport(result);
      setImportMessage(null);
      await refresh();
    } catch (err) {
      setImportMessage(err instanceof Error ? err.message : "Import failed.");
    } finally {
      setImporting(false);
      if (fileRef.current) fileRef.current.value = "";
    }
  }

  if (loading) return <p className="text-sm text-muted">Loading collection…</p>;
  if (error) return <p className="text-sm text-rose-600">{error}</p>;

  return (
    <div className="space-y-5">
      <PageHeader
        eyebrow="Inventory"
        title="Collection"
        description="Cards you own. Re-upload an Archidekt CSV to add new cards and replace stored art with the printing in the file."
        actions={
          <>
            <input
              ref={fileRef}
              type="file"
              accept=".csv,text/csv"
              className="sr-only"
              onChange={(e) => void onFileSelected(e.target.files?.[0] ?? null)}
            />
            <Link href="/commanders" className={buttonClassName("secondary")}>
              <Crown className="h-4 w-4" aria-hidden />
              Commanders
            </Link>
            <Link href="/build" className={buttonClassName("secondary")}>
              <WandSparkles className="h-4 w-4" aria-hidden />
              Build deck
            </Link>
            {inventory.length > 0 ? (
              <Button
                type="button"
                variant="danger"
                disabled={importing || clearing}
                onClick={() => void clearCollection()}
              >
                {clearing ? "Deleting…" : "Delete collection"}
              </Button>
            ) : null}
            <Button
              type="button"
              disabled={importing || clearing}
              onClick={() => fileRef.current?.click()}
            >
              <Upload className="h-4 w-4" aria-hidden />
              {importing ? "Importing…" : "Import CSV"}
            </Button>
          </>
        }
      />

      <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-6">
        <StatChip label="Unique cards" value={inventory.length} />
        <StatChip label="Total copies" value={totalCopies} />
        <StatChip label="Showing" value={filtered.length} />
        <StatChip
          label={filtersActive ? "Value shown" : "Value"}
          value={formatEur(shownValue.totalEur)}
          hint={valueHint(shownValue.foilCopies, shownValue.unpricedCopies)}
        />
        {shownValue.paidEur !== null ? (
          <StatChip
            label="Paid"
            value={formatEur(shownValue.paidEur)}
            hint={paidHint(shownValue.paidEur, shownValue.paidRowsValueEur ?? 0, shownValue.paidRows)}
          />
        ) : null}
        {showMissing && setFilter !== "all" ? (
          <StatChip
            label="Missing in set"
            value={missingCount}
            hint={
              missingValue.pricedCopies > 0
                ? `≈ ${formatEur(missingValue.totalEur)} to complete`
                : undefined
            }
          />
        ) : null}
      </div>

      {inventory.length > 0 ? (
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted">
          <span>
            Cardmarket prices (EUR) via Scryfall
            {pricesFrom ? ` · oldest from ${formatRelative(pricesFrom)}` : ""}
          </span>
          {priceRefresh ? (
            <span className="tabular-nums" aria-live="polite">
              Updating prices {priceRefresh.done}/{priceRefresh.total}…
            </span>
          ) : (
            <button
              type="button"
              className="inline-flex items-center gap-1 font-medium text-accent-strong hover:underline disabled:opacity-50"
              disabled={importing}
              onClick={() => void runPriceRefresh(ownedCards, true)}
            >
              <RefreshCw className="h-3 w-3" aria-hidden />
              Refresh prices
            </button>
          )}
        </div>
      ) : null}

      {(importMessage || lastImport) && (
        <Panel className="space-y-1 text-sm">
          {importMessage ? <p className="text-ink">{importMessage}</p> : null}
          {lastImport ? (
            <p className="text-ink-muted">
              Updated {lastImport.printingsUpdated} printing(s) · added {lastImport.added} · skipped{" "}
              {lastImport.skippedExisting} already owned · {lastImport.rowCount} rows in file
              {lastImport.unresolvedNames.length > 0
                ? ` · ${lastImport.unresolvedNames.length} unresolved`
                : ""}
              {lastImport.ignoredRows > 0 ? ` · ${lastImport.ignoredRows} ignored` : ""}
            </p>
          ) : null}
          {lastImport && lastImport.detailsStored === true ? (
            <p className="text-xs text-muted">
              Saved {lastImport.foilCopies} foil cop{lastImport.foilCopies === 1 ? "y" : "ies"} and
              purchase prices from the file.
            </p>
          ) : null}
          {lastImport && lastImport.detailsStored === false ? (
            <p className="text-xs text-amber-700 dark:text-amber-300">
              Foil copies and purchase prices were not saved: the database is missing the new
              columns. Run supabase/add-price-tracking.sql in Supabase, then import again.
            </p>
          ) : null}
          {lastImport && lastImport.unresolvedNames.length > 0 ? (
            <p className="text-xs text-amber-700 dark:text-amber-300">
              Could not resolve: {lastImport.unresolvedNames.slice(0, 8).join(", ")}
              {lastImport.unresolvedNames.length > 8 ? "…" : ""}
            </p>
          ) : null}
        </Panel>
      )}

      {inventory.length === 0 ? (
        <EmptyState
          title="No cards in your collection yet"
          description="Export your collection from Archidekt (CSV) and import it here. Re-import later anytime — existing cards stay as they are."
          action={
            <Button type="button" disabled={importing} onClick={() => fileRef.current?.click()}>
              <Upload className="h-4 w-4" aria-hidden />
              Import Archidekt CSV
            </Button>
          }
        />
      ) : (
        <>
          <Panel className="space-y-3">
            <label className="block space-y-1.5">
              <span className="text-xs font-medium text-muted">Search</span>
              <input
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="Search by name"
                className={selectClassName}
              />
            </label>

            <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
              <label className="block min-w-0 space-y-1.5">
                <span className="text-xs font-medium text-muted">Sort</span>
                <select
                  className={selectClassName}
                  value={sort}
                  onChange={(e) => setSort(e.target.value as CollectionSort)}
                >
                  {SORT_OPTIONS.map((opt) => (
                    <option key={opt.value} value={opt.value}>
                      {opt.label}
                    </option>
                  ))}
                </select>
              </label>
              <label className="block min-w-0 space-y-1.5">
                <span className="text-xs font-medium text-muted">Color</span>
                <select
                  className={selectClassName}
                  value={colorFilter}
                  onChange={(e) => setColorFilter(e.target.value as ColorFilter)}
                >
                  {COLOR_OPTIONS.map((opt) => (
                    <option key={opt.value} value={opt.value}>
                      {opt.label}
                    </option>
                  ))}
                </select>
              </label>
              <label className="block min-w-0 space-y-1.5">
                <span className="text-xs font-medium text-muted">Type</span>
                <select
                  className={selectClassName}
                  value={typeFilter}
                  onChange={(e) => setTypeFilter(e.target.value as TypeFilter)}
                >
                  {TYPE_OPTIONS.map((opt) => (
                    <option key={opt.value} value={opt.value}>
                      {opt.label}
                    </option>
                  ))}
                </select>
              </label>
              <label className="block min-w-0 space-y-1.5">
                <span className="text-xs font-medium text-muted">Role</span>
                <select
                  className={selectClassName}
                  value={roleFilter}
                  onChange={(e) =>
                    setRoleFilter(e.target.value === "all" ? "all" : (e.target.value as CardRole))
                  }
                >
                  <option value="all">All roles</option>
                  {ROLE_FILTER_OPTIONS.map((role) => (
                    <option key={role} value={role}>
                      {CARD_ROLE_LABELS[role]}
                    </option>
                  ))}
                </select>
              </label>
            </div>

            <div className="flex flex-col gap-3 sm:flex-row sm:items-end">
              <label className="block min-w-0 flex-1 space-y-1.5">
                <span className="text-xs font-medium text-muted">Set</span>
                <select
                  className={selectClassName}
                  value={setFilter}
                  onChange={(e) => {
                    const next = e.target.value;
                    setSetFilter(next === "all" ? "all" : next.toLowerCase());
                    if (next === "all") setShowMissing(false);
                    setCopiedMissing(false);
                  }}
                >
                  <option value="all">All sets</option>
                  {setOptions.map((opt) => (
                    <option key={opt.code} value={opt.code}>
                      {opt.name} ({opt.code.toUpperCase()}, {opt.ownedCount})
                    </option>
                  ))}
                </select>
              </label>
              <div className="flex w-full flex-col gap-1.5 sm:w-auto sm:shrink-0">
                <span className="text-xs font-medium text-muted">Checklist</span>
                <Button
                  type="button"
                  variant="secondary"
                  disabled={setFilter === "all" || loadingSet}
                  onClick={() => setShowMissing((value) => !value)}
                  className="w-full sm:w-auto"
                >
                  {showMissing ? (
                    <EyeOff className="h-4 w-4" aria-hidden />
                  ) : (
                    <Eye className="h-4 w-4" aria-hidden />
                  )}
                  {loadingSet
                    ? "Loading set…"
                    : showMissing
                      ? "Hide missing"
                      : "Show missing"}
                </Button>
              </div>
            </div>

            {setError ? <p className="text-sm text-rose-600">{setError}</p> : null}
            {showMissing && setFilter !== "all" && !loadingSet && !setError ? (
              <div className="flex flex-col gap-2 rounded-xl border border-[var(--border)] bg-[var(--background)]/60 px-3 py-2.5 sm:flex-row sm:items-center sm:justify-between">
                <p className="text-sm text-ink">
                  Missing <span className="font-semibold tabular-nums">{missingCount}</span> of{" "}
                  <span className="font-semibold tabular-nums">{setCards.length}</span> in{" "}
                  {selectedSetLabel}.
                </p>
                <Button
                  type="button"
                  variant="secondary"
                  disabled={missingCount === 0}
                  onClick={() => void copyMissingNames()}
                  className="w-full sm:w-auto"
                >
                  {copiedMissing ? (
                    <Check className="h-4 w-4" aria-hidden />
                  ) : (
                    <Copy className="h-4 w-4" aria-hidden />
                  )}
                  {copiedMissing ? "Copied" : "Copy missing names"}
                </Button>
              </div>
            ) : null}
          </Panel>

          <div>
            {filtered.length === 0 ? (
              <Panel>
                <p className="py-8 text-center text-sm text-muted">
                  {loadingSet
                    ? "Loading the rest of this set…"
                    : "No cards match these filters."}
                </p>
              </Panel>
            ) : (
              <ul className="grid grid-cols-2 gap-3 sm:grid-cols-3 sm:gap-4 md:grid-cols-4 lg:grid-cols-5">
                {filtered.map((row) => (
                  <CollectionCardTile
                    key={`${row.missing ? "missing" : "owned"}-${row.item.oracleId}`}
                    row={row}
                    onQuantityChange={(quantity) => void setOwned(row.item.oracleId, quantity)}
                  />
                ))}
              </ul>
            )}
          </div>
        </>
      )}

      <p className="flex items-center gap-2 text-xs text-muted">
        <Library className="h-3.5 w-3.5" aria-hidden />
        Archidekt CSV only for now. Printings of the same card count as one entry; foil copies are
        priced at the foil price.
      </p>
    </div>
  );
}

function valueHint(foilCopies: number, unpricedCopies: number): string | undefined {
  const parts: string[] = [];
  if (foilCopies > 0) parts.push(`${foilCopies} foil`);
  if (unpricedCopies > 0) parts.push(`${unpricedCopies} without price`);
  return parts.length > 0 ? parts.join(" · ") : undefined;
}

/** "now €12.40 (+24%) · 30 cards" — current value of the cards that have a purchase price. */
function paidHint(paid: number, now: number, rows: number): string {
  const change = paid > 0 ? Math.round(((now - paid) / paid) * 100) : null;
  const sign = change !== null && change > 0 ? "+" : "";
  return `now ${formatEur(now)}${change !== null ? ` (${sign}${change}%)` : ""} · ${rows} card${rows === 1 ? "" : "s"}`;
}

function compareName(a: CollectionRow, b: CollectionRow): number {
  const an = a.card?.name ?? a.item.oracleId;
  const bn = b.card?.name ?? b.item.oracleId;
  return an.localeCompare(bn, undefined, { sensitivity: "base" });
}

function CollectionCardTile({
  row,
  onQuantityChange,
}: {
  row: CollectionRow;
  onQuantityChange: (quantity: number) => void;
}) {
  const name = row.card?.name ?? "Unknown card";
  const missing = Boolean(row.missing);
  const value = missing
    ? null
    : rowValue({ card: row.card, quantity: row.item.quantity, foilQuantity: row.item.foilQuantity });
  // Owned: total for all copies (foil at foil price). Missing: one copy.
  const price =
    value && value.pricedCopies > 0
      ? formatEur(Math.round(value.valueEur * 100) / 100)
      : formatCardPrices(row.card?.prices);
  const foilCopies = value?.foilCopies ?? 0;
  const roleLabel = row.roles[0] ? CARD_ROLE_LABELS[row.roles[0]] : null;

  return (
    <li className={cn("min-w-0", missing && "opacity-40")}>
      <div
        className={cn(
          "relative overflow-hidden rounded-xl shadow-md ring-1 ring-black/5 dark:ring-white/10",
          missing && "grayscale",
        )}
      >
        <CardArt
          name={name}
          imageUri={row.card?.imageUri}
          prices={row.card?.prices}
          size="fill"
          className="block w-full"
        />
        {missing ? (
          <span className="pointer-events-none absolute right-1.5 top-1.5 z-10 rounded-md bg-black/70 px-1.5 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-white/90 shadow-sm">
            Missing
          </span>
        ) : (
          <span
            className="pointer-events-none absolute right-1.5 top-1.5 z-10 rounded-md bg-black/80 px-1.5 py-0.5 text-xs font-semibold tabular-nums text-white shadow-sm"
            aria-label={`Quantity ${row.item.quantity}`}
          >
            ×{row.item.quantity}
          </span>
        )}
      </div>

      {missing ? (
        <div className="mt-1.5 rounded-lg border border-dashed border-[var(--border)] bg-[var(--card)] px-2 py-2 text-center text-[11px] font-medium text-muted">
          Not in collection
        </div>
      ) : (
        <div
          className="mt-1.5 flex items-center justify-center gap-1 rounded-lg border border-[var(--border)] bg-[var(--card)] p-1"
          onClick={(event) => event.stopPropagation()}
        >
          <button
            type="button"
            className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-md text-ink transition hover:bg-black/5 dark:hover:bg-white/10"
            aria-label={`Decrease ${name}`}
            onClick={() => onQuantityChange(Math.max(0, row.item.quantity - 1))}
          >
            <Minus className="h-4 w-4" aria-hidden />
          </button>
          <span className="min-w-[1.5rem] text-center text-sm font-semibold tabular-nums text-ink">
            {row.item.quantity}
          </span>
          <button
            type="button"
            className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-md text-ink transition hover:bg-black/5 dark:hover:bg-white/10"
            aria-label={`Increase ${name}`}
            onClick={() => onQuantityChange(row.item.quantity + 1)}
          >
            <Plus className="h-4 w-4" aria-hidden />
          </button>
        </div>
      )}

      <div className="mt-1.5 space-y-0.5 px-0.5">
        <div className="truncate text-sm font-medium leading-snug text-ink" title={name}>
          {name}
        </div>
        <div className="flex items-baseline justify-between gap-2 text-[11px] text-muted">
          <span className="truncate">{row.card?.manaCost || "—"}</span>
          {price ? (
            <span
              className="shrink-0 tabular-nums"
              title={
                !missing && row.item.quantity > 1
                  ? `${row.item.quantity} copies${foilCopies ? `, ${foilCopies} foil` : ""}`
                  : undefined
              }
            >
              {price}
            </span>
          ) : null}
        </div>
        {roleLabel || foilCopies > 0 ? (
          <div className="flex items-center justify-between gap-2 text-[11px] text-ink-muted">
            <span className="truncate">{roleLabel}</span>
            {foilCopies > 0 ? (
              <span className="shrink-0 rounded bg-gradient-to-r from-amber-400/25 via-fuchsia-400/25 to-sky-400/25 px-1 font-semibold text-ink">
                {foilCopies === row.item.quantity ? "Foil" : `${foilCopies} foil`}
              </span>
            ) : null}
          </div>
        ) : null}
      </div>
    </li>
  );
}
