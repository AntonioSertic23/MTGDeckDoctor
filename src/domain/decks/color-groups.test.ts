import { describe, expect, it } from "vitest";
import {
  colorComboName,
  groupDecksByColors,
  NO_COMMANDER_KEY,
} from "@/domain/decks/color-groups";
import type { Card, Color, Deck } from "@/domain/types";

const ALL: Color[] = ["W", "U", "B", "R", "G"];

function card(oracleId: string, colorIdentity: Color[]): Card {
  return {
    oracleId,
    scryfallId: oracleId,
    name: oracleId,
    manaCost: null,
    manaValue: 0,
    typeLine: "Legendary Creature",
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

function deck(id: string, commanders: string[]): Deck {
  return {
    id,
    name: id,
    format: "commander",
    commanderOracleIds: commanders,
    ready: false,
    createdAt: "",
    updatedAt: "",
  };
}

describe("colorComboName", () => {
  it("names every one of the 32 color identities uniquely", () => {
    const names = new Set<string>();
    for (let mask = 0; mask < 32; mask += 1) {
      const colors = ALL.filter((_, index) => mask & (1 << index));
      const name = colorComboName(colors);
      expect(name).not.toMatch(/^[WUBRGC]+$/);
      names.add(name);
    }
    expect(names.size).toBe(32);
  });

  it("ignores input order", () => {
    expect(colorComboName(["B", "W"])).toBe("Orzhov");
    expect(colorComboName(["R", "U"])).toBe("Izzet");
    expect(colorComboName(["G", "R", "B", "U", "W"])).toBe("5-color");
    expect(colorComboName([])).toBe("Colorless");
    expect(colorComboName(["U", "B", "R", "G"])).toBe("Glint-Eye");
  });
});

describe("groupDecksByColors", () => {
  it("orders groups by color count, then WUBRG, with unknown commanders last", () => {
    const cards = new Map(
      [
        card("izzet", ["U", "R"]),
        card("orzhov", ["W", "B"]),
        card("mono-g", ["G"]),
        card("five", ALL),
        card("partner-w", ["W"]),
        card("partner-b", ["B"]),
        card("artifact", []),
      ].map((c) => [c.oracleId, c]),
    );
    const decks = [
      deck("a", ["izzet"]),
      deck("b", ["five"]),
      deck("c", ["orzhov"]),
      deck("d", ["mono-g"]),
      deck("e", ["partner-w", "partner-b"]),
      deck("f", ["missing"]),
      deck("g", ["artifact"]),
    ];

    const groups = groupDecksByColors(decks, cards);
    expect(groups.map((g) => g.name)).toEqual([
      "Colorless",
      "Mono-Green",
      "Orzhov",
      "Izzet",
      "5-color",
      "Commander not set",
    ]);
    expect(groups.find((g) => g.name === "Orzhov")?.decks.map((d) => d.id)).toEqual(["c", "e"]);
    expect(groups.at(-1)?.key).toBe(NO_COMMANDER_KEY);
  });
});
