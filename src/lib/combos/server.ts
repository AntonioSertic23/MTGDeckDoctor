import "server-only";
import type { DeckCombo } from "@/domain/types";

const ENDPOINT = "https://backend.commanderspellbook.com/find-my-combos";
const TIMEOUT_MS = 20_000;

export class ComboLookupError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
    this.name = "ComboLookupError";
  }
}

interface SpellbookVariant {
  uses: { card: { name: string } }[];
  produces: { feature: { name: string } }[];
}

interface SpellbookResponse {
  results?: { included?: SpellbookVariant[] };
}

/**
 * Combos whose every piece is in the deck, from Commander Spellbook
 * (commanderspellbook.com). Only card names are sent.
 */
export async function findDeckCombos(commanders: string[], main: string[]): Promise<DeckCombo[]> {
  let response: Response;
  try {
    response = await fetch(ENDPOINT, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json",
        "User-Agent": "MTGDeckDoctor/1.0",
      },
      body: JSON.stringify({
        commanders: commanders.map((card) => ({ card })),
        main: main.map((card) => ({ card })),
      }),
      signal: AbortSignal.timeout(TIMEOUT_MS),
      cache: "no-store",
    });
  } catch {
    throw new ComboLookupError("Commander Spellbook did not answer.", 502);
  }
  if (response.status === 429) throw new ComboLookupError("Commander Spellbook is rate limiting.", 429);
  if (!response.ok) throw new ComboLookupError(`Commander Spellbook returned ${response.status}.`, 502);

  const data = (await response.json()) as SpellbookResponse;
  return (data.results?.included ?? [])
    .map((variant) => ({
      cards: variant.uses.map((use) => use.card.name),
      results: variant.produces.map((p) => p.feature.name),
    }))
    .filter((combo) => combo.cards.length > 0);
}
