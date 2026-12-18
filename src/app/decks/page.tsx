"use client";

import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { Suspense, useMemo, useState, useTransition } from "react";
import { ChevronRight, FolderPlus, MoreHorizontal, RefreshCw } from "lucide-react";
import { DeckClinicList } from "@/components/deck-clinic-list";
import { FolderTile, UnfiledDropLink } from "@/components/deck-folders";
import { useDialog } from "@/components/dialog";
import { ManaCost } from "@/components/mana-cost";
import { useToast } from "@/components/toast";
import {
  Button,
  buttonClassName,
  EmptyState,
  Menu,
  PageHeader,
  Panel,
  Select,
  Skeleton,
} from "@/components/ui";
import {
  commanderColors,
  compareColorSets,
  groupDecksByColors,
} from "@/domain/decks/color-groups";
import type { Card, Color, Deck, DeckAnalysis, DeckFolder } from "@/domain/types";
import { summarizeSync, syncArchidekt } from "@/lib/decks/archidekt-sync";
import { exportDecksToFile } from "@/lib/decks/file-io";
import { usePersistedState } from "@/lib/hooks/use-persisted-state";
import { useDeckShelf } from "@/lib/hooks/use-repository";
import { getRepository } from "@/lib/storage";
import { createId } from "@/lib/utils";

type DeckSort = "name" | "created" | "updated" | "colors";
type ReadyFilter = "all" | "ready" | "not-ready";
type GroupBy = "folders" | "colors";

const DECK_SORT_KEY = "mtg-deck-doctor:decks-sort";
const DECK_READY_FILTER_KEY = "mtg-deck-doctor:decks-ready-filter";
const DECK_GROUP_KEY = "mtg-deck-doctor:decks-group";
const ARCHIDEKT_USER_KEY = "mtg-deck-doctor:archidekt-username";

const SORT_OPTIONS: { value: DeckSort; label: string }[] = [
  { value: "name", label: "Alphabetical" },
  { value: "created", label: "Date added" },
  { value: "updated", label: "Last modified" },
  { value: "colors", label: "Colors" },
];

const READY_FILTER_OPTIONS: { value: ReadyFilter; label: string }[] = [
  { value: "all", label: "All decks" },
  { value: "ready", label: "Ready to play" },
  { value: "not-ready", label: "Not ready" },
];

const GROUP_OPTIONS: { value: GroupBy; label: string }[] = [
  { value: "folders", label: "Folders" },
  { value: "colors", label: "Color combination" },
];

function isDeckSort(value: string): value is DeckSort {
  return value === "name" || value === "created" || value === "updated" || value === "colors";
}

function isReadyFilter(value: string): value is ReadyFilter {
  return value === "all" || value === "ready" || value === "not-ready";
}

function isGroupBy(value: string): value is GroupBy {
  return value === "folders" || value === "colors";
}

function isUsername(value: string): value is string {
  return /^[\w.-]{0,64}$/.test(value);
}

function filterDecks(decks: Deck[], readyFilter: ReadyFilter): Deck[] {
  if (readyFilter === "all") return decks;
  if (readyFilter === "ready") return decks.filter((deck) => deck.ready);
  return decks.filter((deck) => !deck.ready);
}

function sortDecks(decks: Deck[], cards: Map<string, Card>, sort: DeckSort): Deck[] {
  const byName = (a: Deck, b: Deck) => a.name.localeCompare(b.name, undefined, { sensitivity: "base" });
  const copy = [...decks];
  copy.sort((a, b) => {
    switch (sort) {
      case "name":
        return byName(a, b);
      case "created":
        return Date.parse(b.createdAt) - Date.parse(a.createdAt);
      case "updated":
        return Date.parse(b.updatedAt) - Date.parse(a.updatedAt);
      case "colors":
        return compareColorSets(commanderColors(a, cards), commanderColors(b, cards)) || byName(a, b);
      default:
        return 0;
    }
  });
  return copy;
}

/** `{W}{B}` for the group heading; colorless shows `{C}`. */
function colorPips(colors: Color[]): string {
  return colors.length === 0 ? "{C}" : colors.map((c) => `{${c}}`).join("");
}

export default function DecksPage() {
  return (
    <Suspense fallback={<p className="text-sm text-muted">Loading…</p>}>
      <DecksShelf />
    </Suspense>
  );
}

function DecksShelf() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const dialog = useDialog();
  const toast = useToast();
  const { decks, cards, folders, loading, error, refresh, moveDeck } = useDeckShelf();

  const scores = useMemo(() => {
    const next: Record<string, DeckAnalysis> = {};
    for (const deck of decks) {
      if (deck.analysisSnapshot?.analysis) next[deck.id] = deck.analysisSnapshot.analysis;
    }
    return next;
  }, [decks]);
  const [pending, startTransition] = useTransition();
  const [syncStatus, setSyncStatus] = useState<string | null>(null);
  const [sort, setSort] = usePersistedState(DECK_SORT_KEY, "name", isDeckSort);
  const [readyFilter, setReadyFilter] = usePersistedState(DECK_READY_FILTER_KEY, "all", isReadyFilter);
  const [groupBy, setGroupBy] = usePersistedState(DECK_GROUP_KEY, "folders", isGroupBy);
  const [archidektUser, setArchidektUser] = usePersistedState(ARCHIDEKT_USER_KEY, "", isUsername);

  const folderIds = useMemo(() => new Set(folders.map((f) => f.id)), [folders]);
  const currentFolder = folders.find((f) => f.id === searchParams.get("folder")) ?? null;

  /** Filtered + sorted decks of the current scope (one folder, or everything). */
  const visibleDecks = useMemo(() => {
    const scoped = currentFolder ? decks.filter((d) => d.folderId === currentFolder.id) : decks;
    return sortDecks(filterDecks(scoped, readyFilter), cards, sort);
  }, [decks, cards, sort, readyFilter, currentFolder]);

  const decksByFolder = useMemo(() => {
    const map = new Map<string, Deck[]>();
    for (const deck of visibleDecks) {
      if (!deck.folderId || !folderIds.has(deck.folderId)) continue;
      const list = map.get(deck.folderId) ?? [];
      list.push(deck);
      map.set(deck.folderId, list);
    }
    return map;
  }, [visibleDecks, folderIds]);

  const unfiledDecks = useMemo(
    () => visibleDecks.filter((d) => !d.folderId || !folderIds.has(d.folderId)),
    [visibleDecks, folderIds],
  );

  const colorGroups = useMemo(
    () => (groupBy === "colors" ? groupDecksByColors(visibleDecks, cards) : []),
    [groupBy, visibleDecks, cards],
  );

  const readyFilterLabel =
    READY_FILTER_OPTIONS.find((o) => o.value === readyFilter)?.label ?? "All decks";
  const syncing = syncStatus !== null;

  function handleMove(deckId: string, folderId: string | null) {
    const deck = decks.find((d) => d.id === deckId);
    if (!deck || (deck.folderId ?? null) === folderId) return;
    const target = folderId ? folders.find((f) => f.id === folderId)?.name : null;
    moveDeck(deckId, folderId).then(
      () => toast(target ? `Moved “${deck.name}” to ${target}.` : `Took “${deck.name}” out of its folder.`),
      (err: unknown) => toast(err instanceof Error ? err.message : "Could not move the deck.", { tone: "error" }),
    );
  }

  async function askFolderName(title: string, defaultValue?: string): Promise<string | null> {
    const name = await dialog.prompt({ title, label: "Folder name", defaultValue, confirmLabel: "Save" });
    if (!name) return null;
    const clash = folders.some(
      (f) => f.name.localeCompare(name, undefined, { sensitivity: "base" }) === 0 && f.name !== defaultValue,
    );
    if (clash) {
      toast(`A folder named “${name}” already exists.`, { tone: "error" });
      return null;
    }
    return name;
  }

  async function createFolder() {
    const name = await askFolderName("New folder");
    if (!name) return;
    const folder: DeckFolder = {
      id: createId(),
      name,
      sortOrder: folders.reduce((max, f) => Math.max(max, f.sortOrder), -1) + 1,
      createdAt: new Date().toISOString(),
    };
    try {
      await getRepository().saveFolder(folder);
      await refresh();
      toast(`Created folder “${name}”. Drag decks onto it.`);
    } catch (err) {
      toast(err instanceof Error ? err.message : "Could not create the folder.", { tone: "error" });
    }
  }

  async function renameFolder(folder: DeckFolder) {
    const name = await askFolderName("Rename folder", folder.name);
    if (!name || name === folder.name) return;
    try {
      await getRepository().saveFolder({ ...folder, name });
      await refresh();
    } catch (err) {
      toast(err instanceof Error ? err.message : "Could not rename the folder.", { tone: "error" });
    }
  }

  async function deleteFolder(folder: DeckFolder) {
    const ok = await dialog.confirm({
      title: `Delete “${folder.name}”?`,
      description: "The decks inside are kept and move back to the main shelf.",
      confirmLabel: "Delete folder",
      danger: true,
    });
    if (!ok) return;
    try {
      await getRepository().deleteFolder(folder.id);
      if (currentFolder?.id === folder.id) router.replace("/decks");
      await refresh();
    } catch (err) {
      toast(err instanceof Error ? err.message : "Could not delete the folder.", { tone: "error" });
    }
  }

  async function askArchidektUser(): Promise<string | null> {
    const name = await dialog.prompt({
      title: "Archidekt username",
      description:
        "Your public and unlisted Archidekt decks are imported. New decks go into a folder named like their Archidekt folder.",
      label: "Username",
      defaultValue: archidektUser,
      placeholder: "e.g. MyArchidektName",
      confirmLabel: "Save",
    });
    if (!name) return null;
    if (!isUsername(name)) {
      toast("That does not look like an Archidekt username.", { tone: "error" });
      return null;
    }
    setArchidektUser(name);
    return name;
  }

  async function runSync(force = false) {
    const username = archidektUser || (await askArchidektUser());
    if (!username) return;
    setSyncStatus(force ? "Re-importing every Archidekt deck…" : "Checking Archidekt for changes…");
    try {
      const result = await syncArchidekt(
        username,
        ({ done, total, deckName }) =>
          setSyncStatus(
            total > 0 && deckName
              ? `Importing ${force ? "" : "changed "}deck ${done + 1}/${total}: ${deckName}`
              : "Finishing…",
          ),
        { force },
      );
      await refresh();
      toast(summarizeSync(result), {
        tone: result.failed.length > 0 || result.linksNotSaved ? "error" : "success",
        durationMs: 9000,
      });
    } catch (err) {
      toast(err instanceof Error ? err.message : "Archidekt sync failed.", { tone: "error" });
    } finally {
      setSyncStatus(null);
    }
  }

  const header = (
    <PageHeader
      eyebrow="Library"
      title={currentFolder ? currentFolder.name : "Decks"}
      description={
        currentFolder
          ? undefined
          : "Every Commander list with art, health score, and a quick pulse across categories."
      }
      actions={
        <>
          <Button variant="secondary" disabled={syncing} onClick={() => void runSync()}>
            <RefreshCw className={syncing ? "h-4 w-4 animate-spin" : "h-4 w-4"} aria-hidden />
            Sync Archidekt
          </Button>
          <Button
            variant="secondary"
            disabled={syncing}
            onClick={() => void runSync(true)}
            title="Download every Archidekt deck again, even the ones that did not change"
          >
            Full re-sync
          </Button>
          <Button variant="secondary" onClick={() => void createFolder()}>
            <FolderPlus className="h-4 w-4" aria-hidden />
            New folder
          </Button>
          {decks.length > 1 ? (
            <Link href="/decks/compare" className={buttonClassName("secondary")}>
              Compare
            </Link>
          ) : null}
          {decks.length > 0 ? (
            <Button
              variant="secondary"
              disabled={pending}
              onClick={() => startTransition(async () => exportDecksToFile())}
            >
              Export all
            </Button>
          ) : null}
          <Link href="/decks/new" className={buttonClassName()}>
            Import deck
          </Link>
        </>
      }
    />
  );

  return (
    <div>
      {currentFolder ? (
        <nav aria-label="Breadcrumb" className="-mb-3 flex items-center gap-1 text-sm">
          <UnfiledDropLink onDropDeck={(deckId) => handleMove(deckId, null)} />
          <ChevronRight className="h-4 w-4 text-muted" aria-hidden />
          <span className="truncate text-muted">{currentFolder.name}</span>
          <Menu
            align="left"
            items={[
              { label: "Rename folder", onSelect: () => void renameFolder(currentFolder) },
              { label: "Delete folder", onSelect: () => void deleteFolder(currentFolder), danger: true },
            ]}
            trigger={(props) => (
              <button
                type="button"
                aria-label="Folder actions"
                className="rounded-lg p-1 text-muted transition hover:bg-black/5 hover:text-ink dark:hover:bg-white/10"
                {...props}
              >
                <MoreHorizontal className="h-4 w-4" aria-hidden />
              </button>
            )}
          />
        </nav>
      ) : null}

      {header}

      {syncStatus ? (
        <p className="mb-4 text-sm text-muted" role="status">
          {syncStatus}
        </p>
      ) : null}

      {loading && decks.length === 0 ? (
        <ul className="grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-4" aria-busy aria-label="Loading decks">
          {Array.from({ length: 8 }, (_, index) => (
            <li key={index} className="rounded-2xl border border-[var(--border)] bg-[var(--card)] p-2">
              <Skeleton className="aspect-[5/7] w-full rounded-lg" />
              <Skeleton className="mt-3 h-1.5 w-full" />
              <Skeleton className="mt-3 h-4 w-3/4" />
              <Skeleton className="mt-1.5 h-3 w-1/2" />
            </li>
          ))}
        </ul>
      ) : null}
      {error ? <p className="text-sm text-rose-600">{error}</p> : null}

      {!loading && decks.length === 0 ? (
        <EmptyState
          title="No decks yet"
          description="Sync your public Archidekt decks, or import a plain-text Commander list to start the first checkup."
          action={
            <div className="flex flex-wrap justify-center gap-2">
              <Button onClick={() => void runSync()} disabled={syncing}>
                Sync Archidekt
              </Button>
              <Link href="/decks/new" className={buttonClassName("secondary")}>
                Import deck
              </Link>
            </div>
          }
        />
      ) : null}

      {decks.length > 0 ? (
        <div className="space-y-5">
          <Panel>
            <div className="flex flex-col gap-3 sm:flex-row sm:flex-wrap">
              <Select
                label="Group by"
                wrapperClassName="flex-1 sm:max-w-xs"
                value={groupBy}
                onChange={(e) => setGroupBy(e.target.value as GroupBy)}
              >
                {GROUP_OPTIONS.map((option) => (
                  <option key={option.value} value={option.value}>
                    {option.label}
                  </option>
                ))}
              </Select>
              <Select
                label="Sort by"
                wrapperClassName="flex-1 sm:max-w-xs"
                value={sort}
                onChange={(e) => setSort(e.target.value as DeckSort)}
              >
                {SORT_OPTIONS.map((option) => (
                  <option key={option.value} value={option.value}>
                    {option.label}
                  </option>
                ))}
              </Select>
              <Select
                label="Show"
                wrapperClassName="flex-1 sm:max-w-xs"
                value={readyFilter}
                onChange={(e) => setReadyFilter(e.target.value as ReadyFilter)}
              >
                {READY_FILTER_OPTIONS.map((option) => (
                  <option key={option.value} value={option.value}>
                    {option.label}
                  </option>
                ))}
              </Select>
            </div>
            {archidektUser ? (
              <p className="mt-3 text-xs text-muted">
                Archidekt: <span className="font-medium text-ink">{archidektUser}</span>{" "}
                <button
                  type="button"
                  className="font-medium text-accent-strong hover:underline"
                  onClick={() => void askArchidektUser()}
                >
                  change
                </button>
              </p>
            ) : null}
          </Panel>

          {visibleDecks.length === 0 && (groupBy === "colors" || currentFolder || folders.length === 0) ? (
            <p className="text-sm text-muted">
              {currentFolder && readyFilter === "all"
                ? "This folder is empty. On the Decks page, drag a deck onto the folder or use ⋯ → Move to folder."
                : `No decks match “${readyFilterLabel}”. Try another filter or import a new list.`}
            </p>
          ) : groupBy === "colors" ? (
            <ColorGroups
              groups={colorGroups}
              cards={cards}
              scores={scores}
              folders={folders}
              onMove={handleMove}
            />
          ) : (
            <>
              {!currentFolder && folders.length > 0 ? (
                <section aria-label="Folders">
                  <ul className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
                    {folders.map((folder) => (
                      <FolderTile
                        key={folder.id}
                        folder={folder}
                        decks={decksByFolder.get(folder.id) ?? []}
                        cards={cards}
                        onDropDeck={(deckId) => handleMove(deckId, folder.id)}
                      />
                    ))}
                  </ul>
                  <p className="mt-2 text-xs text-muted">
                    Drag a deck onto a folder, or use ⋯ on its art.
                  </p>
                </section>
              ) : null}

              {(currentFolder ? visibleDecks : unfiledDecks).length > 0 ? (
                <section className="space-y-3" aria-label={currentFolder ? currentFolder.name : "Decks without a folder"}>
                  {!currentFolder && folders.length > 0 ? (
                    <h2 className="text-sm font-semibold uppercase tracking-wide text-muted">
                      Not in a folder
                    </h2>
                  ) : null}
                  <DeckClinicList
                    decks={currentFolder ? visibleDecks : unfiledDecks}
                    cards={cards}
                    scores={scores}
                    folders={folders}
                    onMove={handleMove}
                  />
                </section>
              ) : null}
            </>
          )}
        </div>
      ) : null}
    </div>
  );
}

function ColorGroups({
  groups,
  cards,
  scores,
  folders,
  onMove,
}: {
  groups: ReturnType<typeof groupDecksByColors>;
  cards: Map<string, Card>;
  scores: Record<string, DeckAnalysis>;
  folders: DeckFolder[];
  onMove: (deckId: string, folderId: string | null) => void;
}) {
  return (
    <div className="space-y-6">
      <nav aria-label="Color combinations" className="flex flex-wrap gap-2">
        {groups.map((group) => (
          <a
            key={group.key}
            href={`#colors-${group.key}`}
            className="inline-flex items-center gap-1.5 rounded-full border border-[var(--border)] bg-[var(--card)] px-3 py-1 text-sm font-medium text-ink transition hover:border-accent/50"
          >
            {group.name}
            <span className="tabular-nums text-muted">{group.decks.length}</span>
          </a>
        ))}
      </nav>

      {groups.map((group) => (
        <section key={group.key} id={`colors-${group.key}`} className="scroll-mt-24 space-y-3">
          <h2 className="flex items-center gap-2 font-[family-name:var(--font-display)] text-lg font-semibold text-ink">
            {group.key !== "none" ? <ManaCost cost={colorPips(group.colors)} size="md" /> : null}
            <span>{group.name}</span>
            <span className="text-sm font-normal tabular-nums text-muted">{group.decks.length}</span>
          </h2>
          <DeckClinicList
            decks={group.decks}
            cards={cards}
            scores={scores}
            folders={folders}
            onMove={onMove}
          />
        </section>
      ))}
    </div>
  );
}
