import type {
  Card,
  DeckAnalysis,
  DeckWithCards,
  ResolvedDeck,
  ResolvedDeckEntry,
} from "@/domain/types";
import { classifyCard } from "@/domain/cards/classifier";
import {
  commanderTribalTypes,
  detectThemes,
  hasTriggeredAbility,
  isTribalPiece,
} from "@/domain/cards/themes";
import { calculateStatistics } from "@/domain/analysis/statistics";
import { calculateSynergy } from "@/domain/analysis/synergy";
import { calculateHealth } from "@/domain/analysis/health";
import { detectProblems } from "@/domain/analysis/problems";
import { suggestCuts } from "@/domain/recommendations/cuts";
import { enrichProblemsWithSuggestions } from "@/domain/recommendations/problem-suggestions";
import { explainDeck } from "@/domain/analysis/explain";

/**
 * The analyzer pipeline from PRD §25:
 * resolve → classify → statistics → synergy → health → problems → cuts → explanation.
 *
 * Synchronous and pure: given the same deck and cards it always produces the
 * same analysis.
 */
export function resolveDeck(
  deck: DeckWithCards,
  cards: Map<string, Card>,
  options: { combos?: ResolvedDeck["combos"] } = {},
): ResolvedDeck {
  const entries: ResolvedDeckEntry[] = [];
  const unresolved: string[] = [];
  const commanderIds = new Set(deck.deck.commanderOracleIds);

  for (const deckCard of deck.cards) {
    const card = cards.get(deckCard.oracleId);
    if (!card) {
      unresolved.push(deckCard.oracleId);
      continue;
    }
    entries.push({
      card,
      quantity: deckCard.quantity,
      roles: classifyCard(card),
      themes: detectThemes(card),
      isCommander: commanderIds.has(card.oracleId),
    });
  }

  addCommanderRelativeThemes(entries);

  return {
    deck: deck.deck,
    entries,
    commanders: entries.filter((e) => e.isCommander).map((e) => e.card),
    unresolved,
    ...(options.combos ? { combos: options.combos } : {}),
  };
}

/**
 * Themes that only make sense next to this commander: its creature type (a
 * Ninja commander makes every Ninja and changeling a tribal piece) and, when it
 * has triggered abilities, trigger doubling.
 */
function addCommanderRelativeThemes(entries: ResolvedDeckEntry[]): void {
  const commanders = entries.filter((e) => e.isCommander);
  if (commanders.length === 0) return;
  const others = entries.filter((e) => !e.isCommander && !e.roles.includes("LAND"));

  const tribal = commanderTribalTypes(
    commanders.map((e) => e.card),
    others.map((e) => e.card),
  );
  for (const entry of [...commanders, ...others]) {
    if (!entry.themes.includes("TRIBAL") && (entry.isCommander ? tribal.length > 0 : isTribalPiece(entry.card, tribal))) {
      entry.themes.push("TRIBAL");
    }
  }

  for (const commander of commanders) {
    if (!commander.themes.includes("TRIGGERS") && hasTriggeredAbility(commander.card)) {
      commander.themes.push("TRIGGERS");
    }
  }
}

export function analyzeDeck(resolved: ResolvedDeck): DeckAnalysis {
  const statistics = calculateStatistics(resolved);
  const synergy = calculateSynergy(resolved);
  const health = calculateHealth(statistics, synergy);
  const problems = enrichProblemsWithSuggestions(
    detectProblems(resolved, statistics, synergy),
    resolved,
    statistics,
    synergy,
  );
  const cuts = suggestCuts(resolved, statistics, synergy, problems);
  const explanation = explainDeck(resolved, statistics, synergy, problems);

  return {
    deckId: resolved.deck.id,
    generatedAt: new Date().toISOString(),
    statistics,
    health,
    problems,
    cuts,
    explanation,
    synergy,
    unresolved: resolved.unresolved,
  };
}
