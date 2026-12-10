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
  /** Name of the Archidekt folder the deck sits in; null for the root ("Home"). */
  folderName: string | null;
}

/**
 * Builds `1x Name (set) 123` lines. Commander-zone cards (premier categories)
 * get a `[Commander]` tag. Maybeboard / sideboard cards are left out.
 */
export function archidektDeckToText(deck: ArchidektDeck): string {
  const categories = new Map((deck.categories ?? []).map((c) => [c.name, c]));
  const lines: string[] = [];

  for (const entry of deck.cards) {
    if (entry.deletedAt) continue;
    if (!Number.isFinite(entry.quantity) || entry.quantity <= 0) continue;
    const name = entry.card?.oracleCard?.name?.trim();
    if (!name) continue;

    const entryCategories = (entry.categories ?? [])
      .map((cat) => categories.get(cat))
      .filter((cat): cat is ArchidektCategory => Boolean(cat));

    // Uncategorised cards are in the deck. A card is out only when every one of its
    // categories is excluded from the deck.
    if (entryCategories.length > 0 && entryCategories.every((cat) => !cat.includedInDeck)) {
      continue;
    }

    const isCommander = entryCategories.some((cat) => cat.isPremier && cat.includedInDeck);
    const set = entry.card.edition?.editioncode?.trim();
    const number = entry.card.collectorNumber?.trim();
    const printing = set ? ` (${set})${number ? ` ${number}` : ""}` : "";
    lines.push(`${entry.quantity}x ${name}${printing}${isCommander ? " [Commander]" : ""}`);
  }

  return lines.join("\n");
}
