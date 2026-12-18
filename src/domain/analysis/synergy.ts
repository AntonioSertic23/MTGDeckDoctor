import type {
  CardRole,
  DeckCombo,
  ResolvedDeck,
  ResolvedDeckEntry,
  SynergySummary,
  ThemeId,
} from "@/domain/types";
import { themeLabel } from "@/domain/cards/themes";
import { clamp } from "@/domain/analysis/health-config";

/**
 * Explainable card-to-deck synergy (PRD §27).
 *
 * A card scores well when it shares themes with the commander and with the
 * rest of the deck, or when it is a piece of a combo the deck contains. Every
 * point can be traced back to a named theme or combo, which is what makes the
 * Suggested Cuts explanations honest.
 */

/** Roles every deck needs whatever its plan. Such cards are neutral, not off-plan. */
export const UTILITY_ROLES: ReadonlySet<CardRole> = new Set<CardRole>([
  "RAMP",
  "FIXING",
  "SPOT_REMOVAL",
  "BOARD_WIPE",
  "CARD_DRAW",
  "PROTECTION",
  "COUNTERSPELL",
  "TUTOR",
  "COST_REDUCTION",
]);

/** Score of a card that is part of at least one combo in the deck. */
const COMBO_PIECE_SCORE = 95;

export function calculateSynergy(deck: ResolvedDeck): SynergySummary {
  const nonland = deck.entries.filter((e) => !e.roles.includes("LAND"));

  const deckThemeCounts = new Map<ThemeId, number>();
  for (const entry of nonland) {
    for (const theme of entry.themes) {
      deckThemeCounts.set(theme, (deckThemeCounts.get(theme) ?? 0) + entry.quantity);
    }
  }

  const commanderThemes = new Set<ThemeId>(
    deck.entries.filter((e) => e.isCommander).flatMap((e) => e.themes),
  );

  // Only themes with real support count as the deck's identity; a single card
  // mentioning "treasure" is noise, not a strategy. Commander alone is not
  // enough — need a few supporting pieces so cuts/adds are not hijacked.
  const supportThreshold = Math.max(5, Math.round(nonland.length * 0.1));
  const themes = [...deckThemeCounts.entries()]
    .filter(
      ([id, count]) =>
        count >= supportThreshold || (commanderThemes.has(id) && count >= 3),
    )
    .sort((a, b) => b[1] - a[1])
    .map(([id, count]) => ({ id, label: themeLabel(id), count }));

  const coreThemes = new Set(themes.slice(0, 5).map((t) => t.id));
  const combos = deck.combos ?? [];
  const comboPieces = matchComboPieces(deck.entries, combos);
  const cardScores: Record<string, number> = {};

  for (const entry of deck.entries) {
    const themeScore = scoreCard(
      entry.themes,
      coreThemes,
      commanderThemes,
      deckThemeCounts,
      nonland.length,
    );
    cardScores[entry.card.oracleId] = comboPieces[entry.card.oracleId]
      ? Math.max(themeScore, COMBO_PIECE_SCORE)
      : themeScore;
  }

  return {
    themes,
    cardScores,
    averageScore: deckSynergyScore(nonland, cardScores, combos.length),
    combos,
    comboPieces,
  };
}

/**
 * Deck-level synergy: the average over the cards that carry the game plan.
 * Ramp, draw, removal and protection with no theme are left out of the average
 * (every deck needs them; they are not "off-plan"). Combos add a bonus.
 */
function deckSynergyScore(
  nonland: ResolvedDeckEntry[],
  cardScores: Record<string, number>,
  comboCount: number,
): number {
  const plan = nonland.filter(
    (e) => e.themes.length > 0 || !e.roles.some((r) => UTILITY_ROLES.has(r)),
  );
  const scored = (plan.length > 0 ? plan : nonland).map((e) => cardScores[e.card.oracleId] ?? 0);
  const average = scored.length > 0 ? scored.reduce((a, b) => a + b, 0) / scored.length : 0;
  const comboBonus = comboCount > 0 ? Math.min(15, 5 + comboCount * 2) : 0;
  return clamp(average + comboBonus, 0, 100);
}

function scoreCard(
  cardThemes: ThemeId[],
  coreThemes: Set<ThemeId>,
  commanderThemes: Set<ThemeId>,
  deckThemeCounts: Map<ThemeId, number>,
  nonlandTotal: number,
): number {
  if (cardThemes.length === 0) return 20;

  let score = 20;
  for (const theme of cardThemes) {
    const support = deckThemeCounts.get(theme) ?? 0;
    const density = nonlandTotal > 0 ? support / nonlandTotal : 0;

    if (commanderThemes.has(theme)) score += 25;
    if (coreThemes.has(theme)) score += 15;
    score += density * 40;
  }

  return Math.round(clamp(score, 0, 100));
}

export function normalizeCardName(name: string): string {
  return name.trim().toLowerCase().normalize("NFKD").replace(/[̀-ͯ]/g, "");
}

/** Oracle id → indexes of the combos the card is in. Matches full and front-face names. */
export function matchComboPieces(
  entries: ResolvedDeckEntry[],
  combos: DeckCombo[],
): Record<string, number[]> {
  const byName = new Map<string, string>();
  for (const entry of entries) {
    const full = normalizeCardName(entry.card.name);
    byName.set(full, entry.card.oracleId);
    byName.set(full.split(" // ")[0], entry.card.oracleId);
  }

  const pieces: Record<string, number[]> = {};
  combos.forEach((combo, index) => {
    for (const name of combo.cards) {
      const normalized = normalizeCardName(name);
      const oracleId = byName.get(normalized) ?? byName.get(normalized.split(" // ")[0]);
      if (!oracleId) continue;
      (pieces[oracleId] ??= []).push(index);
    }
  });
  return pieces;
}

/** "Bloodletter of Aclazotz + Grievous Wound: infinite lifeloss for target opponent". */
export function describeCombo(combo: DeckCombo): string {
  const result = combo.results[0];
  return `${combo.cards.join(" + ")}${result ? `: ${result.charAt(0).toLowerCase()}${result.slice(1)}` : ""}`;
}

/**
 * Cards in the deck that share at least one theme with the given card, used by
 * the card detail view and by addition explanations.
 */
export function findSynergyPartners(
  deck: ResolvedDeck,
  oracleId: string,
  limit = 8,
): { name: string; sharedThemes: string[] }[] {
  const target = deck.entries.find((e) => e.card.oracleId === oracleId);
  if (!target) return [];

  return deck.entries
    .filter((e) => e.card.oracleId !== oracleId && !e.roles.includes("LAND"))
    .map((entry) => ({
      name: entry.card.name,
      sharedThemes: entry.themes.filter((t) => target.themes.includes(t)).map(themeLabel),
    }))
    .filter((p) => p.sharedThemes.length > 0)
    .sort((a, b) => b.sharedThemes.length - a.sharedThemes.length)
    .slice(0, limit);
}
