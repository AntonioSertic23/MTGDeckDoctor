import type { Card, Color, Deck } from "@/domain/types";
import { COLOR_RANK, sortColors } from "@/domain/decks/sort-entries";

/** Key used for decks whose commander is missing or unresolved. */
export const NO_COMMANDER_KEY = "none";

export interface ColorGroup {
  /** Colors in WUBRG order joined ("WB"), "C" for colorless, or NO_COMMANDER_KEY. */
  key: string;
  name: string;
  colors: Color[];
  decks: Deck[];
}

/** Community names for each color identity, keyed by WUBRG-ordered letters. */
const COMBO_NAMES: Record<string, string> = {
  C: "Colorless",
  W: "Mono-White",
  U: "Mono-Blue",
  B: "Mono-Black",
  R: "Mono-Red",
  G: "Mono-Green",
  WU: "Azorius",
  UB: "Dimir",
  BR: "Rakdos",
  RG: "Gruul",
  WG: "Selesnya",
  WB: "Orzhov",
  UR: "Izzet",
  BG: "Golgari",
  WR: "Boros",
  UG: "Simic",
  WUB: "Esper",
  UBR: "Grixis",
  BRG: "Jund",
  WRG: "Naya",
  WUG: "Bant",
  WBG: "Abzan",
  WUR: "Jeskai",
  UBG: "Sultai",
  WBR: "Mardu",
  URG: "Temur",
  UBRG: "Glint-Eye",
  WBRG: "Dune-Brood",
  WURG: "Ink-Treader",
  WUBG: "Witch-Maw",
  WUBR: "Yore-Tiller",
  WUBRG: "5-color",
};

export function colorComboKey(colors: Color[]): string {
  const sorted = sortColors([...new Set(colors)]);
  return sorted.length === 0 ? "C" : sorted.join("");
}

export function colorComboName(colors: Color[]): string {
  return COMBO_NAMES[colorComboKey(colors)] ?? colorComboKey(colors);
}

/** Union of the commanders' color identities, WUBRG ordered. */
export function commanderColors(deck: Deck, cards: Map<string, Card>): Color[] {
  const set = new Set<Color>();
  for (const id of deck.commanderOracleIds) {
    const card = cards.get(id);
    if (!card) continue;
    for (const color of card.colorIdentity) set.add(color);
  }
  return sortColors([...set]);
}

/** Fewer colors first, then WUBRG order of the letters. */
export function compareColorSets(a: Color[], b: Color[]): number {
  if (a.length !== b.length) return a.length - b.length;
  for (let i = 0; i < a.length; i += 1) {
    const diff = COLOR_RANK[a[i]] - COLOR_RANK[b[i]];
    if (diff !== 0) return diff;
  }
  return 0;
}

/**
 * Splits decks into color-identity groups. Deck order inside a group is kept,
 * so callers sort first. Decks without a known commander go last.
 */
export function groupDecksByColors(decks: Deck[], cards: Map<string, Card>): ColorGroup[] {
  const groups = new Map<string, ColorGroup>();
  const unknown: Deck[] = [];

  for (const deck of decks) {
    const hasCommander = deck.commanderOracleIds.some((id) => cards.has(id));
    if (!hasCommander) {
      unknown.push(deck);
      continue;
    }
    const colors = commanderColors(deck, cards);
    const key = colorComboKey(colors);
    const group = groups.get(key) ?? { key, name: colorComboName(colors), colors, decks: [] };
    group.decks.push(deck);
    groups.set(key, group);
  }

  const ordered = [...groups.values()].sort((a, b) => compareColorSets(a.colors, b.colors));
  if (unknown.length > 0) {
    ordered.push({ key: NO_COMMANDER_KEY, name: "Commander not set", colors: [], decks: unknown });
  }
  return ordered;
}
