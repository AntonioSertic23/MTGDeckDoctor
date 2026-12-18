/**
 * Archidekt deck JSON → the plain-text format our importer already reads.
 *
 * Shapes cover only the fields we use from the public endpoints
 * `/api/decks/v3/?ownerUsername=` and `/api/decks/{id}/`.
 */

export interface ArchidektCategory {
  name: string;
  isPremier: boolean;
  includedInDeck: boolean;
}

export interface ArchidektCardEntry {
  quantity: number;
  categories: string[] | null;
  deletedAt?: string | null;
  card: {
    collectorNumber?: string | null;
    edition?: { editioncode?: string | null } | null;
    oracleCard: { name: string };
  };
}

export interface ArchidektDeck {
  id: number;
  name: string;
  updatedAt: string;
  categories: ArchidektCategory[] | null;
  cards: ArchidektCardEntry[];
}

/** One row of the deck list returned by our `/api/archidekt/decks` route. */
export interface ArchidektDeckSummary {
  id: number;
  name: string;
  updatedAt: string;
  /** Archidekt folder id; resolve names with `/api/archidekt/folders`. */
  folderId: number | null;
}

/** Boards that are never part of the finished deck, whatever their in-deck flag says. */
const SIDE_BOARDS = new Set(["maybeboard", "sideboard"]);

function isSideBoard(name: string): boolean {
  return SIDE_BOARDS.has(name.trim().toLowerCase());
}

/**
 * Builds `1x Name (set) 123` lines. Commander-zone cards (premier categories)
 * get a `[Commander]` tag. Only the finished deck is kept: maybeboard and
 * sideboard cards are left out.
 *
 * Archidekt files a card under its first (primary) category; the rest are only
 * tags. So "Maybeboard, Draw" sits in the maybeboard, while "Ramp, Maybeboard"
 * is in the deck under Ramp.
 */
export function archidektDeckToText(deck: ArchidektDeck): string {
  const categories = new Map((deck.categories ?? []).map((c) => [c.name, c]));
  const lines: string[] = [];

  for (const entry of deck.cards) {
    if (entry.deletedAt) continue;
    if (!Number.isFinite(entry.quantity) || entry.quantity <= 0) continue;
    const name = entry.card?.oracleCard?.name?.trim();
    if (!name) continue;

    // Uncategorised cards are in the deck.
    const primary = entry.categories?.[0];
    if (primary !== undefined) {
      if (isSideBoard(primary)) continue;
      if (categories.get(primary)?.includedInDeck === false) continue;
    }

    const entryCategories = (entry.categories ?? [])
      .map((cat) => categories.get(cat))
      .filter((cat): cat is ArchidektCategory => Boolean(cat));
    const isCommander = entryCategories.some((cat) => cat.isPremier && cat.includedInDeck);
    const set = entry.card.edition?.editioncode?.trim();
    const number = entry.card.collectorNumber?.trim();
    const printing = set ? ` (${set})${number ? ` ${number}` : ""}` : "";
    lines.push(`${entry.quantity}x ${name}${printing}${isCommander ? " [Commander]" : ""}`);
  }

  return lines.join("\n");
}
