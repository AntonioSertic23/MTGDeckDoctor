import { describe, expect, it } from "vitest";
import {
  groupCommandersByColors,
  listCommanders,
  matchesCommanderColors,
} from "@/domain/collection/commanders";
import type { Card, Color, Deck } from "@/domain/types";

function card(oracleId: string, colorIdentity: Color[], typeLine = "Legendary Creature — Human"): Card {
  return {
    oracleId,
    scryfallId: oracleId,
    name: oracleId,
    manaCost: null,
    manaValue: 0,
    typeLine,
    oracleText: "",
    colors: colorIdentity,
    colorIdentity,
    keywords: [],
    producedMana: [],
    power: null,
    toughness: null,
    imageUri: null,
    setCode: "",
    rarity: "rare",
    prices: { usd: null, eur: null },
    legalities: {},
    updatedAt: "",
  };
}

function deck(id: string, commanderOracleIds: string[]): Deck {
  return { id, name: id, format: "commander", commanderOracleIds, ready: false, createdAt: "", updatedAt: "" };
}

const byId = (...cards: Card[]) => new Map(cards.map((c) => [c.oracleId, c]));
const own = (...ids: string[]) => ids.map((oracleId) => ({ oracleId, quantity: 1 }));

describe("listCommanders", () => {
  it("lists owned legends by name with the decks they lead, partners included", () => {
    const cards = byId(card("Zed", ["W"]), card("Ana", ["U"]), card("Bear", ["G"], "Creature — Bear"));
    const result = listCommanders(
      own("Zed", "Ana", "Bear"),
      cards,
      [deck("d1", ["Zed"]), deck("d2", ["Other", "Zed"])],
      new Map(),
    );
    expect(result.map((o) => [o.card.name, o.decks.map((d) => d.id), o.owned])).toEqual([
      ["Ana", [], true],
      ["Zed", ["d1", "d2"], true],
    ]);
  });

  it("keeps a deck's commander that is not in the collection", () => {
    const result = listCommanders([], new Map(), [deck("d1", ["Zed"])], byId(card("Zed", ["W"])));
    expect(result).toHaveLength(1);
    expect(result[0].owned).toBe(false);
  });
});

describe("matchesCommanderColors", () => {
  it("requires every selected color and treats C as strictly colorless", () => {
    const esper = card("e", ["W", "U", "B"]);
    expect(matchesCommanderColors(esper, [])).toBe(true);
    expect(matchesCommanderColors(esper, ["W", "B"])).toBe(true);
    expect(matchesCommanderColors(esper, ["W", "R"])).toBe(false);
    expect(matchesCommanderColors(esper, ["C"])).toBe(false);
    expect(matchesCommanderColors(card("c", []), ["C"])).toBe(true);
  });
});

describe("groupCommandersByColors", () => {
  it("groups by exact identity, fewest colors first", () => {
    const options = [card("a", ["U", "W"]), card("b", ["W"]), card("c", ["W", "U"]), card("d", [])].map(
      (c) => ({ card: c, decks: [], owned: true }),
    );
    expect(groupCommandersByColors(options).map((g) => [g.name, g.commanders.length])).toEqual([
      ["Colorless", 1],
      ["Mono-White", 1],
      ["Azorius", 2],
    ]);
  });
});
