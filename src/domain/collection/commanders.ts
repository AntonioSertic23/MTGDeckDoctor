import { isCommanderCandidate } from "@/domain/builder/from-collection";
import { colorComboKey, colorComboName, compareColorSets } from "@/domain/decks/color-groups";
import { sortColors } from "@/domain/decks/sort-entries";
import type { Card, Color, Deck, InventoryItem } from "@/domain/types";

export interface CommanderOption {
  card: Card;
  /** Decks that already run this card as a commander (or partner). */
  decks: Deck[];
  /** False when a deck uses the commander but the collection has no copy. */
  owned: boolean;
}

export interface CommanderGroup {
  /** Color identity in WUBRG order joined ("WB"), or "C" for colorless. */
  key: string;
  name: string;
  colors: Color[];
  commanders: CommanderOption[];
}

/** "C" means strictly colorless and is never combined with the others. */
export type CommanderColorFilter = Color | "C";

/**
 * Every possible commander you own, sorted by name, with the decks each one
 * already leads. Commanders of existing decks are listed even when the
 * collection has no copy, so no deck goes missing from the overview.
 */
export function listCommanders(
  inventory: InventoryItem[],
  collectionCards: Map<string, Card>,
  decks: Deck[],
  deckCommanderCards: Map<string, Card>,
): CommanderOption[] {
  const decksByCommander = new Map<string, Deck[]>();
  for (const deck of decks) {
    for (const id of new Set(deck.commanderOracleIds)) {
      decksByCommander.set(id, [...(decksByCommander.get(id) ?? []), deck]);
    }
  }

  const ownedIds = new Set(inventory.filter((item) => item.quantity > 0).map((item) => item.oracleId));
  const options: CommanderOption[] = [];
  for (const id of new Set([...ownedIds, ...decksByCommander.keys()])) {
    const card = collectionCards.get(id) ?? deckCommanderCards.get(id);
    if (!card || !isCommanderCandidate(card)) continue;
    options.push({ card, decks: decksByCommander.get(id) ?? [], owned: ownedIds.has(id) });
  }
  return options.sort((a, b) =>
    a.card.name.localeCompare(b.card.name, undefined, { sensitivity: "base" }),
  );
}

/** True when the color identity contains every selected color. No selection matches all. */
export function matchesCommanderColors(card: Card, selected: CommanderColorFilter[]): boolean {
  if (selected.includes("C")) return card.colorIdentity.length === 0;
  return selected.every((color) => card.colorIdentity.includes(color as Color));
}

/** Splits commanders by exact color identity, fewest colors first. Order inside a group is kept. */
export function groupCommandersByColors(options: CommanderOption[]): CommanderGroup[] {
  const groups = new Map<string, CommanderGroup>();
  for (const option of options) {
    const key = colorComboKey(option.card.colorIdentity);
    let group = groups.get(key);
    if (!group) {
      const colors = sortColors([...new Set(option.card.colorIdentity)]);
      group = { key, name: colorComboName(colors), colors, commanders: [] };
      groups.set(key, group);
    }
    group.commanders.push(option);
  }
  return [...groups.values()].sort((a, b) => compareColorSets(a.colors, b.colors));
}
