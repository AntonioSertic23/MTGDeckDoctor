import {
  archidektDeckToText,
  type ArchidektDeck,
  type ArchidektDeckSummary,
} from "@/domain/import/archidekt-deck";
import {
  planArchidektPlacement,
  planArchidektSync,
  type ArchidektSyncOptions,
} from "@/domain/import/archidekt-sync-plan";
import type { ArchidektLink, DeckFolder } from "@/domain/types";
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
  /** Linked decks moved to the folder they are in on Archidekt. */
  moved: number;
  /** Linked decks renamed to their Archidekt name. */
  renamed: number;
  failed: { name: string; error: string }[];
  /** Card names that could not be resolved, per deck. */
  unresolved: { name: string; cards: string[] }[];
  /** Linked local decks that are no longer public on Archidekt (left untouched). */
  missingRemotely: string[];
  /**
   * True when storage dropped the Archidekt links (Supabase without
   * add-folders-archidekt.sql). Every sync would then re-import every deck.
   */
  linksNotSaved: boolean;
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

/**
 * Folder names for the given ids (null = Home). Ids that fail to load are left
 * out, so those decks keep their folder instead of the sync failing or unfiling them.
 */
async function fetchFolderNames(ids: number[]): Promise<Map<number, string | null>> {
  const unique = [...new Set(ids)];
  const names = new Map<number, string | null>();
  for (let i = 0; i < unique.length; i += 100) {
    const chunk = unique.slice(i, i + 100);
    try {
      const data = await getJson<{ names: Record<string, string | null> }>(
        `/api/archidekt/folders?ids=${chunk.join(",")}`,
      );
      for (const id of chunk) {
        if (id in data.names) names.set(id, data.names[id] ?? null);
      }
    } catch {
      // Unknown folders: those decks stay where they are.
    }
  }
  return names;
}

/**
 * Pulls every public deck of an Archidekt user into local storage.
 *
 * One request lists the decks with their last-change time. Only decks that are
 * new, newer on Archidekt, or about to be linked are downloaded and re-analysed;
 * the rest are skipped; `force` re-imports every linked deck. Archidekt decides
 * the name and folder of every linked deck, changed or not (a move there does not
 * always change its `updatedAt`). "Ready" and play counters are kept. Nothing is deleted.
 */
export async function syncArchidekt(
  username: string,
  onProgress?: SyncProgress,
  options: ArchidektSyncOptions = {},
): Promise<ArchidektSyncResult> {
  const repo = getRepository();
  const [remote, localDecks, folders] = await Promise.all([
    fetchArchidektDecks(username),
    repo.listDecks(),
    repo.listFolders(),
  ]);

  const plan = planArchidektSync(remote, localDecks, options);
  const result: ArchidektSyncResult = {
    added: 0,
    updated: 0,
    linked: 0,
    unchanged: plan.unchanged,
    moved: 0,
    renamed: 0,
    failed: [],
    unresolved: [],
    missingRemotely: plan.missingRemotely,
    linksNotSaved: false,
  };

  const total = plan.update.length + plan.link.length + plan.add.length;

  const folderNames = await fetchFolderNames(
    remote.map((deck) => deck.folderId).filter((id): id is number => id != null),
  );
  const knownFolders: DeckFolder[] = [...folders];

  /** Local folder with this name, created when missing; null = unfiled. */
  async function localFolderFor(name: string | null | undefined): Promise<string | null> {
    if (!name) return null;
    const existing = knownFolders.find(
      (folder) => folder.name.localeCompare(name, undefined, { sensitivity: "base" }) === 0,
    );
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

  type Job = { summary: ArchidektDeckSummary; run: (text: string, link: ArchidektLink) => Promise<string[]> };
  const jobs: Job[] = [
    ...plan.update.map(({ remote: summary, local }) => ({
      summary,
      // Keep the local name: the user may have renamed it here.
      run: async (text: string, link: ArchidektLink) => {
        const { unresolved } = await replaceDeckList(local.id, text, { archidekt: link });
        result.updated += 1;
        return unresolved;
      },
    })),
    ...plan.link.map(({ remote: summary, local }) => ({
      summary,
      run: async (text: string, link: ArchidektLink) => {
        const { unresolved } = await replaceDeckList(local.id, text, { archidekt: link });
        result.linked += 1;
        return unresolved;
      },
    })),
    ...plan.add.map((summary) => ({
      summary,
      run: async (text: string, link: ArchidektLink) => {
        const { unresolved } = await importAndSaveDeck(text, {
          name: summary.name,
          folderId: await localFolderFor(
            summary.folderId != null ? folderNames.get(summary.folderId) : null,
          ),
          archidekt: link,
        });
        result.added += 1;
        return unresolved;
      },
    })),
  ];

  for (const [index, { summary, run }] of jobs.entries()) {
    onProgress?.({ done: index, total, deckName: summary.name });
    try {
      const text = archidektDeckToText(await fetchArchidektDeck(summary.id));
      if (!text) throw new Error("The deck has no cards on Archidekt.");
      const unresolved = await run(text, { id: summary.id, updatedAt: summary.updatedAt });
      if (unresolved.length > 0) result.unresolved.push({ name: summary.name, cards: unresolved });
    } catch (err) {
      result.failed.push({
        name: summary.name,
        error: err instanceof Error ? err.message : "Import failed.",
      });
    }
  }
  onProgress?.({ done: total, total, deckName: "" });

  // Names and folders follow Archidekt, also for decks whose list did not change.
  const current = total > 0 ? await repo.listDecks() : localDecks;
  for (const change of planArchidektPlacement(remote, current, knownFolders, folderNames)) {
    try {
      const folderId =
        change.folderName !== undefined ? await localFolderFor(change.folderName) : change.deck.folderId;
      await repo.updateDeck({ ...change.deck, name: change.name ?? change.deck.name, folderId });
      if (change.name !== undefined) result.renamed += 1;
      if (change.folderName !== undefined) result.moved += 1;
    } catch (err) {
      result.failed.push({
        name: change.deck.name,
        error: err instanceof Error ? err.message : "Could not move or rename it.",
      });
    }
  }

  // If storage silently dropped the links, the next sync would redo everything.
  const synced = result.added + result.updated + result.linked;
  if (synced > 0) {
    const after = await repo.listDecks();
    result.linksNotSaved = !after.some((deck) => deck.archidekt);
  }

  invalidateStoredCardCaches();
  return result;
}

export function summarizeSync(result: ArchidektSyncResult): string {
  const parts: string[] = [];
  if (result.added) parts.push(`${result.added} new`);
  if (result.updated) parts.push(`${result.updated} updated`);
  if (result.linked) parts.push(`${result.linked} linked`);
  if (result.moved) parts.push(`${result.moved} moved`);
  if (result.renamed) parts.push(`${result.renamed} renamed`);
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
  if (result.linksNotSaved) {
    text +=
      " Links to Archidekt were not saved, so the next sync will re-import everything. Run supabase/add-folders-archidekt.sql in Supabase.";
  }
  return text;
}
