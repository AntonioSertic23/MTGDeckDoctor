import type { Card, Deck, DeckCard, DeckFolder, DeckWithCards, InventoryItem } from "@/domain/types";
import { classifyCard } from "@/domain/cards/classifier";
import {
  archidektOpenUrl,
  formatArchidektDecklist,
  type ArchidektExportEntry,
} from "@/domain/export/archidekt-text";
import { normalizeDeck } from "@/domain/decks/normalize";
import { getRepository } from "@/lib/storage";

export const DECK_FILE_VERSION = 1 as const;

export interface DeckExportFile {
  version: typeof DECK_FILE_VERSION;
  exportedAt: string;
  app: "mtg-deck-doctor";
  decks: DeckWithCards[];
  cards: Card[];
  inventory: InventoryItem[];
  /** Added later; older backups have none. */
  folders?: DeckFolder[];
}

/** Build a downloadable JSON snapshot of one or all decks. */
export async function buildExportPayload(deckIds?: string[]): Promise<DeckExportFile> {
  const all = await getRepository().listDecksWithCards();
  const decks = deckIds ? all.filter((d) => deckIds.includes(d.deck.id)) : all;
  const inventory = await getRepository().listInventory();
  const allFolders = await getRepository().listFolders();
  const usedFolders = new Set(decks.map((d) => d.deck.folderId).filter(Boolean));

  const oracleIds = new Set<string>();
  for (const { cards } of decks) {
    for (const card of cards) oracleIds.add(card.oracleId);
  }
  for (const item of inventory) oracleIds.add(item.oracleId);

  const cards = await getRepository().getCards([...oracleIds]);

  return {
    version: DECK_FILE_VERSION,
    exportedAt: new Date().toISOString(),
    app: "mtg-deck-doctor",
    decks,
    cards,
    inventory: deckIds ? inventory.filter((i) => oracleIds.has(i.oracleId)) : inventory,
    folders: deckIds ? allFolders.filter((f) => usedFolders.has(f.id)) : allFolders,
  };
}

export function downloadJson(filename: string, data: unknown): void {
  const blob = new Blob([JSON.stringify(data, null, 2)], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = filename;
  anchor.click();
  URL.revokeObjectURL(url);
}

export async function exportDecksToFile(deckIds?: string[]): Promise<void> {
  const payload = await buildExportPayload(deckIds);
  const stamp = new Date().toISOString().slice(0, 10);
  const name =
    deckIds?.length === 1
      ? `mtg-deck-doctor-${slug(payload.decks[0]?.deck.name ?? "deck")}-${stamp}.json`
      : `mtg-deck-doctor-backup-${stamp}.json`;
  downloadJson(name, payload);
}

/** A deck's cards in export form, with the commander kept even if missing from the list. */
async function loadExportEntries(deckId: string): Promise<{ entries: ArchidektExportEntry[]; commanderIds: string[] }> {
  const repo = getRepository();
  const deck = await repo.getDeck(deckId);
  if (!deck) throw new Error("Deck not found.");

  const oracleIds = [
    ...deck.cards.map((c) => c.oracleId),
    ...deck.deck.commanderOracleIds,
  ];
  const cards = await repo.getCards([...new Set(oracleIds)]);
  const byId = new Map(cards.map((c) => [c.oracleId, c]));

  const entries: ArchidektExportEntry[] = deck.cards
    .map((deckCard) => {
      const card = byId.get(deckCard.oracleId);
      if (!card) return null;
      return {
        card,
        quantity: deckCard.quantity,
        roles: classifyCard(card),
        isCommander: deck.deck.commanderOracleIds.includes(deckCard.oracleId),
      };
    })
    .filter((entry): entry is NonNullable<typeof entry> => entry !== null);

  // Commander might be missing from deck_cards in odd states — still emit it.
  for (const commanderId of deck.deck.commanderOracleIds) {
    if (entries.some((e) => e.card.oracleId === commanderId)) continue;
    const card = byId.get(commanderId);
    if (card) {
      entries.unshift({
        card,
        quantity: 1,
        roles: classifyCard(card),
        isCommander: true,
      });
    }
  }

  return { entries, commanderIds: deck.deck.commanderOracleIds };
}

/** Copy one deck as Archidekt plain text to the clipboard (for paste-import). */
export async function copyDeckToArchidektClipboard(deckId: string): Promise<void> {
  const { entries, commanderIds } = await loadExportEntries(deckId);
  await navigator.clipboard.writeText(formatArchidektDecklist(entries, commanderIds));
}

/**
 * Opens the deck in Archidekt's sandbox in a new tab (same link format EDHREC
 * uses). Call it straight from a click: the tab opens before the deck loads,
 * so popup blockers allow it.
 */
export async function openDeckInArchidekt(deckId: string): Promise<void> {
  const tab = window.open("about:blank", "_blank");
  try {
    const { entries, commanderIds } = await loadExportEntries(deckId);
    if (entries.length === 0) throw new Error("This deck has no cards to send.");
    const url = archidektOpenUrl(entries, commanderIds);
    if (tab) {
      tab.opener = null;
      tab.location.href = url;
    } else {
      window.location.href = url;
    }
  } catch (err) {
    tab?.close();
    throw err;
  }
}

/** Import decks/cards from a previously exported JSON file into active storage. */
export async function importDecksFromFile(file: File): Promise<{ imported: number }> {
  const text = await file.text();
  const raw = JSON.parse(text) as DeckExportFile;

  if (!raw || raw.app !== "mtg-deck-doctor" || raw.version !== DECK_FILE_VERSION) {
    throw new Error("This file is not a MTG Deck Doctor export.");
  }
  if (!Array.isArray(raw.decks) || !Array.isArray(raw.cards)) {
    throw new Error("Export file is missing decks or cards.");
  }

  await getRepository().saveCards(raw.cards);

  const folderIds = new Set<string>();
  if (Array.isArray(raw.folders)) {
    for (const folder of raw.folders) {
      if (!folder?.id || !folder.name) continue;
      await getRepository().saveFolder({
        id: String(folder.id),
        name: String(folder.name),
        sortOrder: Number(folder.sortOrder) || 0,
        createdAt: folder.createdAt || new Date().toISOString(),
      });
      folderIds.add(String(folder.id));
    }
  }

  let imported = 0;
  for (const entry of raw.decks) {
    const deck = sanitizeDeck(entry.deck, folderIds);
    const cards = sanitizeDeckCards(entry.cards);
    const existing = await getRepository().getDeck(deck.id);
    if (existing) {
      await getRepository().updateDeck(deck);
      await getRepository().setDeckCards(deck.id, cards);
    } else {
      await getRepository().createDeck(deck, cards);
    }
    imported += 1;
  }

  if (Array.isArray(raw.inventory)) {
    for (const item of raw.inventory) {
      if (item?.oracleId && typeof item.quantity === "number") {
        await getRepository().setInventoryQuantity(item.oracleId, item.quantity);
      }
    }
  }

  return { imported };
}

function sanitizeDeck(deck: Deck, folderIds: Set<string>): Deck {
  return normalizeDeck({
    id: String(deck.id),
    name: String(deck.name || "Imported deck"),
    format: deck.format === "other" ? "other" : "commander",
    commanderOracleIds: Array.isArray(deck.commanderOracleIds)
      ? deck.commanderOracleIds.map(String)
      : [],
    description: deck.description,
    ready: Boolean(deck.ready),
    createdAt: deck.createdAt || new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    analysisSnapshot: null,
    // A folder missing from the file would break the foreign key in Supabase.
    folderId: deck.folderId && folderIds.has(deck.folderId) ? deck.folderId : null,
    archidekt: deck.archidekt ?? null,
  });
}

function sanitizeDeckCards(cards: DeckCard[]): DeckCard[] {
  return (cards ?? [])
    .filter((c) => c?.oracleId && c.quantity > 0)
    .map((c) => ({ oracleId: String(c.oracleId), quantity: Number(c.quantity) }));
}

function slug(value: string): string {
  return value
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "")
    .slice(0, 40) || "deck";
}
