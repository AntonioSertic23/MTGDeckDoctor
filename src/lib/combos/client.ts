import type { DeckCombo, ResolvedDeck } from "@/domain/types";

/**
 * Combos in the deck, or `undefined` when the lookup fails (offline, rate
 * limited): the analysis then runs on themes alone instead of failing.
 */
export async function fetchDeckCombos(resolved: ResolvedDeck): Promise<DeckCombo[] | undefined> {
  const commanders = resolved.entries.filter((e) => e.isCommander).map((e) => e.card.name);
  const main = resolved.entries.filter((e) => !e.isCommander).map((e) => e.card.name);
  if (main.length === 0) return [];
  try {
    const response = await fetch("/api/combos", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ commanders, main }),
    });
    if (!response.ok) return undefined;
    const data = (await response.json()) as { combos?: DeckCombo[] };
    return Array.isArray(data.combos) ? data.combos : undefined;
  } catch {
    return undefined;
  }
}
