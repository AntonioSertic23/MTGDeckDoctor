import { CARD_ROLE_LABELS, type Card, type CardRole } from "@/domain/types";

/**
 * Archidekt-friendly plain text (paste into Archidekt → Import).
 *
 * Shape matches what our importer already accepts:
 * `1x Name (set) [Category]` with a `// Commander` section.
 */

export interface ArchidektExportEntry {
  card: Card;
  quantity: number;
  roles?: CardRole[];
  isCommander?: boolean;
}

/** Short category tags Archidekt commonly uses. */
const ARCHIDEKT_CATEGORY: Partial<Record<CardRole, string>> = {
  LAND: "Land",
  RAMP: "Ramp",
  FIXING: "Fixing",
  CARD_DRAW: "Draw",
  TUTOR: "Tutor",
  SPOT_REMOVAL: "Removal",
  BOARD_WIPE: "Board Wipe",
  COUNTERSPELL: "Counterspell",
  PROTECTION: "Protection",
  RECURSION: "Recursion",
  GRAVEYARD: "Graveyard",
  SACRIFICE_OUTLET: "Sacrifice",
  TOKEN_MAKER: "Tokens",
  COST_REDUCTION: "Cost Reduction",
  VALUE_ENGINE: "Value",
  STAX: "Stax",
  LIFEGAIN: "Lifegain",
  WIN_CONDITION: "Wincon",
};

export function formatArchidektDecklist(
  entries: ArchidektExportEntry[],
  commanderOracleIds: string[] = [],
): string {
  const commanderIds = new Set(
    commanderOracleIds.length > 0
      ? commanderOracleIds
      : entries.filter((e) => e.isCommander).map((e) => e.card.oracleId),
  );

  const commanders = entries
    .filter((e) => commanderIds.has(e.card.oracleId))
    .sort((a, b) => a.card.name.localeCompare(b.card.name, undefined, { sensitivity: "base" }));

  const main = entries
    .filter((e) => !commanderIds.has(e.card.oracleId))
    .sort((a, b) => a.card.name.localeCompare(b.card.name, undefined, { sensitivity: "base" }));

  const lines: string[] = [];

  if (commanders.length > 0) {
    lines.push("// Commander");
    for (const entry of commanders) {
      lines.push(formatLine(entry, true));
    }
    lines.push("");
  }

  lines.push("// Deck");
  for (const entry of main) {
    lines.push(formatLine(entry, false));
  }

  return `${lines.join("\n")}\n`;
}

function formatLine(entry: ArchidektExportEntry, isCommander: boolean): string {
  const qty = Math.max(1, entry.quantity);
  const set = entry.card.setCode?.trim();
  const setPart = set ? ` (${set.toLowerCase()})` : "";
  const category = isCommander ? "Commander" : categoryFor(entry.roles);
  const categoryPart = category ? ` [${category}]` : "";
  return `${qty}x ${entry.card.name}${setPart}${categoryPart}`;
}

function categoryFor(roles: CardRole[] | undefined): string | null {
  if (!roles || roles.length === 0) return null;
  const primary = roles[0]!;
  return ARCHIDEKT_CATEGORY[primary] ?? CARD_ROLE_LABELS[primary] ?? null;
}

const SCRYFALL_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * A link that opens the list in Archidekt's sandbox (no account needed; signed-in
 * users can save it from there). This is the same format EDHREC's "Archidekt"
 * export uses: `?deck=[{c:"c"|"m", f:0, q, u:scryfallId}]`, so the exact
 * printings carry over. When a card has no Scryfall id, it falls back to
 * `/cardImport?c=` with plain "1 Name" lines (names only).
 */
export function archidektOpenUrl(
  entries: ArchidektExportEntry[],
  commanderOracleIds: string[] = [],
): string {
  const commanderIds = new Set(commanderOracleIds);
  const isCommander = (entry: ArchidektExportEntry) =>
    commanderIds.has(entry.card.oracleId) || Boolean(entry.isCommander);
  const ordered = [...entries.filter(isCommander), ...entries.filter((e) => !isCommander(e))];

  if (ordered.every((entry) => SCRYFALL_ID.test(entry.card.scryfallId))) {
    const deck = ordered.map((entry) => ({
      c: isCommander(entry) ? "c" : "m",
      f: 0,
      q: entry.quantity,
      u: entry.card.scryfallId,
    }));
    return `https://archidekt.com/sandbox?${new URLSearchParams({ deck: JSON.stringify(deck) })}`;
  }

  const lines = ordered.map((entry) => `${entry.quantity} ${entry.card.name}`);
  return `https://archidekt.com/cardImport?${new URLSearchParams({ c: lines.join("\n") })}`;
}
