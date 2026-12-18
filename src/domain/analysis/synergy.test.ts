import { describe, expect, it } from "vitest";
import { analyzeDeck, resolveDeck } from "@/domain/analysis/analyze";
import type { Card, DeckCombo, DeckWithCards } from "@/domain/types";

function card(partial: Partial<Card> & Pick<Card, "oracleId" | "name">): Card {
  return {
    scryfallId: partial.oracleId,
    manaCost: "{2}{B}",
    manaValue: 3,
    typeLine: "Enchantment",
    oracleText: "",
    colors: ["B"],
    colorIdentity: ["B"],
    keywords: [],
    producedMana: [],
    power: null,
    toughness: null,
    imageUri: null,
    setCode: "test",
    rarity: "rare",
    prices: { usd: null, eur: null },
    legalities: {},
    updatedAt: "",
    ...partial,
  };
}

const commander = card({
  oracleId: "cmd",
  name: "Ninja Boss",
  typeLine: "Legendary Creature — Human Ninja",
  power: "1",
  toughness: "3",
  oracleText:
    "Attacking Ninjas you control have deathtouch.\nWhenever Ninja Boss deals combat damage to a player, create a 1/1 black Ninja creature token. Then if you control five or more Ninjas, that player loses half their life, rounded up.",
});

const pool: Card[] = [
  commander,
  card({ oracleId: "ninja", name: "Sneaky Ninja", typeLine: "Creature — Human Ninja", power: "2", toughness: "1" }),
  card({
    oracleId: "shapeshifter",
    name: "Shapeshifter",
    typeLine: "Creature — Shapeshifter",
    power: "1",
    toughness: "1",
    oracleText: "Changeling\nThis creature can't block and can't be blocked.",
    keywords: ["Changeling"],
  }),
  card({ oracleId: "human", name: "Plain Human", typeLine: "Creature — Human Peasant", power: "1", toughness: "1" }),
  card({
    oracleId: "wound",
    name: "Wound Echo",
    oracleText:
      "At the beginning of each end step, each opponent loses life equal to the life they lost this turn.",
  }),
  card({
    oracleId: "bleeder",
    name: "Bleeder",
    typeLine: "Creature — Vampire",
    power: "3",
    toughness: "3",
    oracleText: "Flying\nIf an opponent would lose life during your turn, they lose twice that much life instead.",
  }),
  card({
    oracleId: "doubler",
    name: "Echo Resonator",
    typeLine: "Artifact",
    oracleText: "{2}, {T}: Copy target triggered ability you control. You may choose new targets for the copy.",
  }),
  card({ oracleId: "signet", name: "Plain Signet", typeLine: "Artifact", oracleText: "{1}, {T}: Add {W}{B}." }),
  card({ oracleId: "vanilla", name: "Vanilla Bear", typeLine: "Creature — Bear", power: "2", toughness: "2" }),
];

function build(combos?: DeckCombo[]) {
  const deck: DeckWithCards = {
    deck: {
      id: "d",
      name: "Ninjas",
      format: "commander",
      commanderOracleIds: ["cmd"],
      ready: false,
      createdAt: "",
      updatedAt: "",
    },
    cards: pool.map((c) => ({ oracleId: c.oracleId, quantity: 1 })),
  };
  const resolved = resolveDeck(deck, new Map(pool.map((c) => [c.oracleId, c])), { combos });
  return { resolved, analysis: analyzeDeck(resolved) };
}

const themesOf = (resolved: ReturnType<typeof build>["resolved"], id: string) =>
  resolved.entries.find((e) => e.card.oracleId === id)?.themes ?? [];

describe("commander-relative themes", () => {
  it("tags the commander's named creature type and changelings as tribal, not unrelated types", () => {
    const { resolved } = build();
    expect(themesOf(resolved, "cmd")).toContain("TRIBAL");
    expect(themesOf(resolved, "ninja")).toContain("TRIBAL");
    expect(themesOf(resolved, "shapeshifter")).toContain("TRIBAL");
    // Human is on the commander's type line but its text does not care about Humans.
    expect(themesOf(resolved, "human")).not.toContain("TRIBAL");
    expect(themesOf(resolved, "vanilla")).not.toContain("TRIBAL");
  });

  it("detects halving and life-loss finishers, and trigger doubling for a triggered commander", () => {
    const { resolved } = build();
    expect(themesOf(resolved, "cmd")).toEqual(expect.arrayContaining(["LIFE_LOSS", "COMBAT_DAMAGE", "TRIGGERS"]));
    expect(themesOf(resolved, "wound")).toContain("LIFE_LOSS");
    expect(themesOf(resolved, "bleeder")).toContain("LIFE_LOSS");
    expect(themesOf(resolved, "doubler")).toContain("TRIGGERS");
    expect(resolved.entries.find((e) => e.card.oracleId === "wound")?.roles).toContain("WIN_CONDITION");
  });
});

describe("calculateSynergy", () => {
  it("keeps themeless ramp out of the deck average", () => {
    const { resolved, analysis } = build();
    expect(analysis.synergy.cardScores.signet).toBe(20);
    // Every nonland card except the signet, including the off-plan vanilla bear.
    const plan = resolved.entries.filter((e) => e.card.oracleId !== "signet" && !e.roles.includes("LAND"));
    const mean = plan.reduce((sum, e) => sum + analysis.synergy.cardScores[e.card.oracleId], 0) / plan.length;
    expect(analysis.synergy.averageScore).toBeCloseTo(mean, 5);
  });

  it("scores combo pieces high, adds a deck bonus, and shields them from cuts", () => {
    const combos: DeckCombo[] = [
      { cards: ["Bleeder", "Ninja Boss"], results: ["Infinite lifeloss for target opponent"] },
    ];
    const without = build();
    const withCombo = build(combos);

    expect(withCombo.analysis.synergy.cardScores.bleeder).toBeGreaterThanOrEqual(95);
    expect(withCombo.analysis.synergy.comboPieces?.bleeder).toEqual([0]);
    expect(withCombo.analysis.synergy.averageScore).toBeGreaterThan(without.analysis.synergy.averageScore);
    expect(withCombo.analysis.cuts.map((c) => c.name)).not.toContain("Bleeder");
    expect(
      withCombo.analysis.health.categories.find((c) => c.id === "synergy")?.evidence.join(" "),
    ).toContain("Bleeder + Ninja Boss: infinite lifeloss for target opponent");
  });

  it("matches combo names to double-faced cards by their front face", () => {
    const { analysis } = build([{ cards: ["Plain Signet // Back Face", "Ninja Boss"], results: [] }]);
    expect(analysis.synergy.comboPieces?.signet).toEqual([0]);
  });
});
