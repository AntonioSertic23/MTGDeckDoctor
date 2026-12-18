import type {
  CutCandidate,
  CardRole,
  DeckStatistics,
  Problem,
  ResolvedDeck,
  ResolvedDeckEntry,
  SynergySummary,
} from "@/domain/types";
import { CARD_ROLE_LABELS } from "@/domain/types";
import { clamp } from "@/domain/analysis/health-config";
import { describeCombo, UTILITY_ROLES } from "@/domain/analysis/synergy";
import { STAPLES } from "@/domain/recommendations/staples";
import {
  inventoryCutAdjustment,
  type CollectionContext,
} from "@/domain/recommendations/collection-aware";

/**
 * Ranks cut candidates (PRD §10).
 *
 * The score is a sum of named components so the UI can always answer "why is
 * this card here?" — the product never just says "cut these cards".
 *
 * Utility staples (ramp, draw, removal, protection) are heavily protected so
 * the list surfaces true theme/curve misfits instead of Sol Ring.
 */
interface ScoreComponent {
  points: number;
  reason: string;
}

/** Known staples that fill utility roles — almost never the right cut. */
const PROTECTED_STAPLES = new Set(
  STAPLES.filter((s) => s.roles.some((r) => UTILITY_ROLES.has(r))).map((s) =>
    normalizeName(s.name),
  ),
);

/** Minimum score before a card appears in Suggested Cuts. */
const MIN_CUT_SCORE = 18;

export function suggestCuts(
  deck: ResolvedDeck,
  stats: DeckStatistics,
  synergy: SynergySummary,
  problems: Problem[],
  limit = 12,
  options: { minScore?: number; relaxFilters?: boolean; collection?: CollectionContext | null } = {},
): CutCandidate[] {
  const minScore = options.minScore ?? MIN_CUT_SCORE;
  const relax = options.relaxFilters === true;
  const collection = options.collection ?? null;
  const nonland = deck.entries.filter((e) => !e.roles.includes("LAND") && !e.isCommander);
  const roleTotals = countSoleRoles(nonland);
  const scarceRoles = findScarceRoles(stats, problems);

  const candidates = nonland.map((entry) => {
    const inventory = collection
      ? inventoryCutAdjustment(entry.card.oracleId, entry.quantity, collection)
      : null;
    const components = [
      comboShield(entry, synergy),
      lowSynergy(entry, synergy),
      roleRedundancy(entry, roleTotals),
      curvePenalty(entry, stats),
      lowDeckRelevance(entry, synergy),
      coreRoleImportance(entry, scarceRoles),
      commanderSynergy(entry, deck),
      stapleShield(entry),
      utilityShield(entry, roleTotals),
      inventory,
    ].filter((c): c is ScoreComponent => c !== null);

    const raw = components.reduce((sum, c) => sum + c.points, 0);
    const positiveReasons = components
      .filter((c) => c.points > 0)
      .sort((a, b) => b.points - a.points)
      .map((c) => c.reason);

    const elsewhere = collection?.otherDecks.get(entry.card.oracleId);

    return {
      oracleId: entry.card.oracleId,
      name: entry.card.name,
      cutScore: Math.round(clamp(raw, 0, 100)),
      reasons:
        positiveReasons.length > 0
          ? positiveReasons
          : relax
            ? ["Helps bring the deck to the legal size"]
            : [],
      imageUri: entry.card.imageUri,
      prices: entry.card.prices,
      ownedCopies: collection ? (collection.ownedQty.get(entry.card.oracleId) ?? 0) : undefined,
      otherDeckNames: elsewhere?.names,
    };
  });

  const ranked = candidates.sort((a, b) => b.cutScore - a.cutScore);

  if (relax) return ranked.slice(0, limit);

  return ranked
    .filter((c) => c.cutScore >= minScore && c.reasons.length > 0)
    .slice(0, limit);
}

function lowSynergy(entry: ResolvedDeckEntry, synergy: SynergySummary): ScoreComponent | null {
  const score = synergy.cardScores[entry.card.oracleId] ?? 50;
  const utility = hasUtilityRole(entry);

  // Utility cards often have no themes — that is not a reason to cut them.
  if (utility) {
    if (score >= 30) return null;
    return {
      points: Math.round((30 - score) * 0.35),
      reason: "Only loosely connected to the deck's themes",
    };
  }

  if (score >= 45) return null;
  return {
    points: Math.round((45 - score) * 0.8),
    reason:
      score < 25
        ? "Does not connect to any of the deck's themes"
        : "Only loosely connected to the deck's themes",
  };
}

function roleRedundancy(
  entry: ResolvedDeckEntry,
  roleTotals: Map<string, number>,
): ScoreComponent | null {
  const meaningful = entry.roles.filter((r) => r !== "LAND" && r !== "GRAVEYARD");
  if (meaningful.length !== 1) return null;

  const role = meaningful[0];
  // Extra finishers are the deck's plan, not dead weight.
  if (role === "WIN_CONDITION") return null;
  const count = roleTotals.get(role) ?? 0;
  const floor = UTILITY_ROLES.has(role as CardRole) ? 10 : 6;
  if (count < floor) return null;

  return {
    points: Math.min(25, (count - (floor - 1)) * 4),
    reason: `${count} other cards already fill the same role (${CARD_ROLE_LABELS[role as CardRole].toLowerCase()})`,
  };
}

function curvePenalty(entry: ResolvedDeckEntry, stats: DeckStatistics): ScoreComponent | null {
  const mv = entry.card.manaValue;
  if (mv <= stats.averageManaValue + 1.5) return null;
  // Soften for cards that still do real work.
  const mult = hasUtilityRole(entry) ? 3 : 6;
  return {
    points: Math.min(20, Math.round((mv - stats.averageManaValue) * mult)),
    reason: `Costs ${mv} mana, well above the deck's average of ${stats.averageManaValue}`,
  };
}

/** Negative points: a combo piece is how the deck wins, never a cut. */
function comboShield(entry: ResolvedDeckEntry, synergy: SynergySummary): ScoreComponent | null {
  const indexes = synergy.comboPieces?.[entry.card.oracleId];
  const combo = indexes?.length ? synergy.combos?.[indexes[0]] : undefined;
  if (!combo || !indexes) return null;
  const more = indexes.length > 1 ? ` (+${indexes.length - 1} more combo${indexes.length > 2 ? "s" : ""})` : "";
  return { points: -60, reason: `Combo piece: ${describeCombo(combo)}${more}` };
}

function lowDeckRelevance(entry: ResolvedDeckEntry, synergy: SynergySummary): ScoreComponent | null {
  const meaningful = entry.roles.filter((r) => r !== "LAND" && r !== "GRAVEYARD");
  if (meaningful.length > 0) return null;
  // A card on the deck's themes has a job even when no generic role fits it.
  if ((synergy.cardScores[entry.card.oracleId] ?? 0) >= 45) return null;
  return {
    points: 22,
    reason: "No clear role detected — it neither ramps, draws, interacts nor closes games",
  };
}

/** Negative points: cards covering a role the deck is short on should stay. */
function coreRoleImportance(
  entry: ResolvedDeckEntry,
  scarceRoles: Set<string>,
): ScoreComponent | null {
  const covered = entry.roles.filter((r) => scarceRoles.has(r));
  if (covered.length === 0) return null;
  return {
    points: -22 * covered.length,
    reason: `Covers a role the deck is short on (${covered
      .map((r) => CARD_ROLE_LABELS[r as CardRole].toLowerCase())
      .join(", ")})`,
  };
}

function commanderSynergy(entry: ResolvedDeckEntry, deck: ResolvedDeck): ScoreComponent | null {
  const commanderThemes = new Set(deck.entries.filter((e) => e.isCommander).flatMap((e) => e.themes));
  if (commanderThemes.size === 0) return null;
  const shared = entry.themes.filter((t) => commanderThemes.has(t));
  if (shared.length > 0) return { points: -12, reason: "Works directly with the commander" };
  // Do not punish ramp/draw/removal for not sharing the commander's themes.
  if (hasUtilityRole(entry)) return null;
  return { points: 8, reason: "Low commander synergy" };
}

function stapleShield(entry: ResolvedDeckEntry): ScoreComponent | null {
  if (!PROTECTED_STAPLES.has(normalizeName(entry.card.name))) return null;
  return {
    points: -45,
    reason: "Core Commander staple",
  };
}

function utilityShield(
  entry: ResolvedDeckEntry,
  roleTotals: Map<string, number>,
): ScoreComponent | null {
  const utility = entry.roles.filter((r) => UTILITY_ROLES.has(r));
  if (utility.length === 0) return null;

  // Only drop the shield when every utility role on the card is overflowing.
  const allOverflowing = utility.every((r) => (roleTotals.get(r) ?? 0) >= 12);
  if (allOverflowing) return null;

  return {
    points: -20,
    reason: `Fills essential utility (${utility
      .map((r) => CARD_ROLE_LABELS[r].toLowerCase())
      .join(", ")})`,
  };
}

function hasUtilityRole(entry: ResolvedDeckEntry): boolean {
  return entry.roles.some((r) => UTILITY_ROLES.has(r));
}

function countSoleRoles(entries: ResolvedDeckEntry[]): Map<string, number> {
  const totals = new Map<string, number>();
  for (const entry of entries) {
    for (const role of entry.roles) {
      if (role === "LAND" || role === "GRAVEYARD") continue;
      totals.set(role, (totals.get(role) ?? 0) + entry.quantity);
    }
  }
  return totals;
}

/** Roles the problem detector flagged as missing — cards filling them are protected. */
function findScarceRoles(stats: DeckStatistics, problems: Problem[]): Set<string> {
  const scarce = new Set<string>();
  const byType = new Set(problems.map((p) => p.type));

  if (byType.has("LOW_RAMP")) scarce.add("RAMP");
  if (byType.has("LOW_CARD_ADVANTAGE")) scarce.add("CARD_DRAW");
  if (byType.has("LOW_REMOVAL")) scarce.add("SPOT_REMOVAL");
  if (byType.has("LOW_BOARD_WIPES")) scarce.add("BOARD_WIPE");
  if (byType.has("UNCLEAR_WIN_CONDITION")) scarce.add("WIN_CONDITION");
  if (byType.has("LOW_INTERACTION")) {
    scarce.add("COUNTERSPELL");
    scarce.add("PROTECTION");
  }
  if (stats.landCount < 34) scarce.add("FIXING");

  return scarce;
}

function normalizeName(name: string): string {
  return name.toLowerCase().split("//")[0].trim();
}
