import {
  archidektDeckToText,
  type ArchidektDeck,
  type ArchidektDeckSummary,
} from "@/domain/import/archidekt-deck";
import type { ArchidektLink, Deck, DeckFolder } from "@/domain/types";
import { importAndSaveDeck, replaceDeckList } from "@/lib/decks/import-and-save";
import { invalidateStoredCardCaches } from "@/lib/hooks/use-repository";
import { getRepository } from "@/lib/storage";
import { createId } from "@/lib/utils";

export interface ArchidektSyncResult {
  added: number;
  updated: number;
  /** Decks imported by hand earlier that the sync matched by name and linked. */
  linked: number;
  unchanged: number;
  failed: { name: string; error: string }[];
  /** Card names that could not be resolved, per deck. */
  unresolved: { name: string; cards: string[] }[];
  /** Linked local decks that are no longer public on Archidekt (left untouched). */
  missingRemotely: string[];
}

export type SyncProgress = (progress: { done: number; total: number; deckName: string }) => void;

async function getJson<T>(url: string): Promise<T> {
  const response = await fetch(url);
  const data = (await response.json().catch(() => ({}))) as T & { error?: string };
  if (!response.ok) throw new Error(data.error ?? `Request failed (${response.status}).`);
  return data;
}

export async function fetchArchidektDecks(username: string): Promise<ArchidektDeckSummary[]> {
  const params = new URLSearchParams({ username: username.trim() });
  const data = await getJson<{ decks: ArchidektDeckSummary[] }>(`/api/archidekt/decks?${params}`);
  return data.decks;
}

async function fetchArchidektDeck(id: number): Promise<ArchidektDeck> {
  const data = await getJson<{ deck: ArchidektDeck }>(`/api/archidekt/decks/${id}`);
  return data.deck;
}

function sameName(a: string, b: string): boolean {
  return a.localeCompare(b, undefined, { sensitivity: "base" }) === 0;
}

function isNewer(remote: string, local: string | undefined): boolean {
  if (!local) return true;
  const remoteTime = Date.parse(remote);
  const localTime = Date.parse(local);
  if (Number.isNaN(remoteTime) || Number.isNaN(localTime)) return remote !== local;
  return remoteTime > localTime;
}

/**
 * Pulls every public deck of an Archidekt user into local storage:
 * - new decks are imported into a folder named like their Archidekt folder,
 * - linked decks are re-imported when Archidekt has a newer version,
 * - unlinked local decks with the same name are linked instead of duplicated.
 * Local folder moves, "ready" and play counters are kept. Nothing is deleted.
 */
export async function syncArchidekt(
  username: string,
  onProgress?: SyncProgress,
): Promise<ArchidektSyncResult> {
  const repo = getRepository();
  const [remote, localDecks, folders] = await Promise.all([
    fetchArchidektDecks(username),
    repo.listDecks(),
    repo.listFolders(),
  ]);

  const result: ArchidektSyncResult = {
    added: 0,
    updated: 0,
    linked: 0,
    unchanged: 0,
    failed: [],
    unresolved: [],
    missingRemotely: [],
  };

  const byArchidektId = new Map<number, Deck>();
  for (const deck of localDecks) {
    if (deck.archidekt) byArchidektId.set(deck.archidekt.id, deck);
  }
  const unlinked = localDecks.filter((deck) => !deck.archidekt);
  const knownFolders: DeckFolder[] = [...folders];

  async function folderFor(name: string | null): Promise<string | null> {
    if (!name) return null;
    const existing = knownFolders.find((folder) => sameName(folder.name, name));
    if (existing) return existing.id;
    const folder: DeckFolder = {
      id: createId(),
      name,
      sortOrder: knownFolders.reduce((max, f) => Math.max(max, f.sortOrder), -1) + 1,
      createdAt: new Date().toISOString(),
    };
    await repo.saveFolder(folder);
    knownFolders.push(folder);
    return folder.id;
  }

  const remoteIds = new Set(remote.map((deck) => deck.id));
  for (const deck of localDecks) {
    if (deck.archidekt && !remoteIds.has(deck.archidekt.id)) result.missingRemotely.push(deck.name);
  }

  let done = 0;
  for (const summary of remote) {
    onProgress?.({ done, total: remote.length, deckName: summary.name });
    const link: ArchidektLink = { id: summary.id, updatedAt: summary.updatedAt };

    try {
      const linked = byArchidektId.get(summary.id);
      const adoptIndex = linked ? -1 : unlinked.findIndex((deck) => sameName(deck.name, summary.name));

      if (linked && !isNewer(summary.updatedAt, linked.archidekt?.updatedAt)) {
        result.unchanged += 1;
      } else {
        const text = archidektDeckToText(await fetchArchidektDeck(summary.id));
        if (!text) throw new Error("The deck has no cards on Archidekt.");

        let unresolved: string[];
        if (linked) {
          // Keep the local name: the user may have renamed it here.
          ({ unresolved } = await replaceDeckList(linked.id, text, { archidekt: link }));
          result.updated += 1;
        } else if (adoptIndex >= 0) {
          const [adopted] = unlinked.splice(adoptIndex, 1);
          ({ unresolved } = await replaceDeckList(adopted.id, text, { archidekt: link }));
          result.linked += 1;
        } else {
          ({ unresolved } = await importAndSaveDeck(text, {
            name: summary.name,
            folderId: await folderFor(summary.folderName),
            archidekt: link,
          }));
          result.added += 1;
        }
        if (unresolved.length > 0) result.unresolved.push({ name: summary.name, cards: unresolved });
      }
    } catch (err) {
      result.failed.push({
        name: summary.name,
        error: err instanceof Error ? err.message : "Import failed.",
      });
    }
    done += 1;
  }
  onProgress?.({ done, total: remote.length, deckName: "" });

  invalidateStoredCardCaches();
  return result;
}

export function summarizeSync(result: ArchidektSyncResult): string {
  const parts: string[] = [];
  if (result.added) parts.push(`${result.added} new`);
  if (result.updated) parts.push(`${result.updated} updated`);
  if (result.linked) parts.push(`${result.linked} linked`);
  if (result.unchanged) parts.push(`${result.unchanged} unchanged`);
  if (result.failed.length) parts.push(`${result.failed.length} failed`);
  let text = parts.length > 0 ? `Archidekt sync: ${parts.join(", ")}.` : "No public decks found on Archidekt.";
  if (result.failed.length) {
    text += ` Failed: ${result.failed.map((f) => `${f.name} (${f.error})`).join("; ")}.`;
  }
  const unresolvedCount = result.unresolved.reduce((sum, u) => sum + u.cards.length, 0);
  if (unresolvedCount) text += ` ${unresolvedCount} card name(s) could not be resolved.`;
  if (result.missingRemotely.length) {
    text += ` No longer on Archidekt (kept here): ${result.missingRemotely.join(", ")}.`;
  }
  return text;
}
