import type { Deck, DeckFormat } from "@/domain/types";

/** Fill defaults for decks saved before newer fields existed. */
export function normalizeDeck(deck: Partial<Deck> & Pick<Deck, "id" | "name">): Deck {
  return {
    id: deck.id,
    name: deck.name,
    format: (deck.format as DeckFormat) || "commander",
    commanderOracleIds: Array.isArray(deck.commanderOracleIds) ? deck.commanderOracleIds : [],
    description: deck.description,
    ready: Boolean(deck.ready),
    createdAt: deck.createdAt || new Date().toISOString(),
    updatedAt: deck.updatedAt || new Date().toISOString(),
    analysisSnapshot: deck.analysisSnapshot ?? null,
    folderId: deck.folderId ?? null,
    archidekt:
      deck.archidekt && typeof deck.archidekt.id === "number"
        ? { id: deck.archidekt.id, updatedAt: String(deck.archidekt.updatedAt ?? "") }
        : null,
  };
}
