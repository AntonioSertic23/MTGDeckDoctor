import type { ArchidektDeckSummary } from "@/domain/import/archidekt-deck";
import type { Deck, DeckFolder } from "@/domain/types";

export interface ArchidektSyncPlan {
  /** Not here yet: import as new decks. */
  add: ArchidektDeckSummary[];
  /** Linked and newer on Archidekt: re-import the list. */
  update: { remote: ArchidektDeckSummary; local: Deck }[];
  /** Unlinked local deck with the same name (pasted by hand earlier): link it and re-import once. */
  link: { remote: ArchidektDeckSummary; local: Deck }[];
  /** Linked and not changed since the last sync: nothing is fetched. */
  unchanged: number;
  /** Names of linked local decks that are no longer public on Archidekt. Left untouched. */
  missingRemotely: string[];
}

function sameName(a: string, b: string): boolean {
  return a.trim().localeCompare(b.trim(), undefined, { sensitivity: "base" }) === 0;
}

/** True when Archidekt's version is newer than the one imported last time. */
export function isNewerOnArchidekt(remote: string, local: string | undefined): boolean {
  if (!local) return true;
  const remoteTime = Date.parse(remote);
  const localTime = Date.parse(local);
  if (Number.isNaN(remoteTime) || Number.isNaN(localTime)) return remote !== local;
  return remoteTime > localTime;
}

export interface ArchidektSyncOptions {
  /** Re-import every linked deck, changed or not (e.g. after an importer fix). */
  force?: boolean;
}

/**
 * Decides per Archidekt deck what the sync must do, from the deck list alone (one
 * request). Only `add`, `update` and `link` need the full deck fetched.
 */
export function planArchidektSync(
  remote: ArchidektDeckSummary[],
  localDecks: Deck[],
  options: ArchidektSyncOptions = {},
): ArchidektSyncPlan {
  const plan: ArchidektSyncPlan = { add: [], update: [], link: [], unchanged: 0, missingRemotely: [] };

  const byArchidektId = new Map<number, Deck>();
  for (const deck of localDecks) {
    if (deck.archidekt) byArchidektId.set(deck.archidekt.id, deck);
  }
  const unlinked = localDecks.filter((deck) => !deck.archidekt);

  for (const summary of remote) {
    const linked = byArchidektId.get(summary.id);
    if (linked) {
      if (options.force || isNewerOnArchidekt(summary.updatedAt, linked.archidekt?.updatedAt)) {
        plan.update.push({ remote: summary, local: linked });
      } else {
        plan.unchanged += 1;
      }
      continue;
    }
    const matchIndex = unlinked.findIndex((deck) => sameName(deck.name, summary.name));
    if (matchIndex >= 0) {
      const [local] = unlinked.splice(matchIndex, 1);
      plan.link.push({ remote: summary, local });
    } else {
      plan.add.push(summary);
    }
  }

  const remoteIds = new Set(remote.map((deck) => deck.id));
  for (const deck of localDecks) {
    if (deck.archidekt && !remoteIds.has(deck.archidekt.id)) plan.missingRemotely.push(deck.name);
  }
  return plan;
}

/** A linked deck whose name or folder differs from Archidekt's. */
export interface ArchidektPlacementChange {
  deck: Deck;
  /** New name, when Archidekt's differs. */
  name?: string;
  /** Archidekt folder name to move to; null = unfiled. Absent = stays put. */
  folderName?: string | null;
}

/**
 * Archidekt decides the name and folder of every linked deck, on every sync:
 * moving or renaming a deck there does not always change its `updatedAt`, so
 * this looks at the deck list, not at which lists were re-imported.
 *
 * `folderNames` maps Archidekt folder ids to names (null = Home, unfiled). A
 * folder missing from it could not be looked up: the deck keeps its folder.
 */
export function planArchidektPlacement(
  remote: ArchidektDeckSummary[],
  localDecks: Deck[],
  folders: DeckFolder[],
  folderNames: Map<number, string | null>,
): ArchidektPlacementChange[] {
  const byArchidektId = new Map<number, Deck>();
  for (const deck of localDecks) {
    if (deck.archidekt) byArchidektId.set(deck.archidekt.id, deck);
  }
  const folderName = (id: string | null | undefined) =>
    (id && folders.find((folder) => folder.id === id)?.name) || null;

  const changes: ArchidektPlacementChange[] = [];
  for (const summary of remote) {
    const deck = byArchidektId.get(summary.id);
    if (!deck) continue;
    const change: ArchidektPlacementChange = { deck };

    const name = summary.name.trim();
    if (name && name !== deck.name) change.name = name;

    const wanted = summary.folderId == null ? null : folderNames.get(summary.folderId);
    if (wanted !== undefined) {
      const current = folderName(deck.folderId);
      const same = wanted == null || current == null ? wanted === current : sameName(wanted, current);
      if (!same) change.folderName = wanted;
    }

    if (change.name !== undefined || change.folderName !== undefined) changes.push(change);
  }
  return changes;
}
