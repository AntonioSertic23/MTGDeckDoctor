import { describe, expect, it } from "vitest";
import {
  buildDeckFromCollection,
  isCommanderCandidate,
  suggestSwaps,
  themeOptionsFor,
} from "@/domain/builder/from-collection";
import { quotasForCommander } from "@/domain/builder/quotas";
import type { Card } from "@/domain/types";

function card(partial: Partial<Card> & Pick<Card, "oracleId" | "name">): Card {
  return {
    scryfallId: partial.oracleId,
    manaCost: "{2}{G}",
    manaValue: 3,
    typeLine: "Creature — Beast",
    oracleText: "",
    colors: ["G"],
    colorIdentity: partial.colorIdentity ?? ["G"],
    keywords: [],
    producedMana: [],
    power: "2",
    toughness: "2",
    imageUri: null,
    setCode: "test",
    rarity: "common",
    prices: { usd: null, eur: null },
    legalities: {},
    updatedAt: new Date().toISOString(),
    ...partial,
  };
}

function many(
  prefix: string,
  count: number,
  extra: Partial<Card> & { oracleText: string; typeLine: string },
): Card[] {
  return Array.from({ length: count }, (_, i) =>
    card({
      oracleId: `${prefix}-${i}`,
      name: `${prefix} ${i}`,
      ...extra,
    }),
  );
}

describe("quotasForCommander", () => {
  it("asks for more ramp/lands on an expensive green commander", () => {
    const cheap = quotasForCommander(
      card({
        oracleId: "c1",
        name: "Cheap",
        typeLine: "Legendary Creature — Soldier",
        manaValue: 2,
        manaCost: "{1}{W}",
        colorIdentity: ["W"],
        colors: ["W"],
      }),
    );
    const expensiveGreen = quotasForCommander(
      card({
        oracleId: "c2",
        name: "Big Green",
        typeLine: "Legendary Creature — Elemental",
        manaValue: 6,
        manaCost: "{4}{G}{G}",
        colorIdentity: ["G"],
        colors: ["G"],
        oracleText: "Creatures you control get +1/+1.",
      }),
    );

    expect(expensiveGreen.ramp).toBeGreaterThan(cheap.ramp);
    expect(expensiveGreen.lands).toBeGreaterThanOrEqual(cheap.lands);
  });

  it("leans into draw/interaction for blue commanders", () => {
    const blue = quotasForCommander(
      card({
        oracleId: "c3",
        name: "Blue Mage",
        typeLine: "Legendary Creature — Wizard",
        manaValue: 3,
        manaCost: "{2}{U}",
        colorIdentity: ["U"],
        colors: ["U"],
        oracleText: "Whenever you cast an instant or sorcery spell, draw a card.",
      }),
    );
    const green = quotasForCommander(
      card({
        oracleId: "c4",
        name: "Green Mage",
        typeLine: "Legendary Creature — Druid",
        manaValue: 3,
        manaCost: "{2}{G}",
        colorIdentity: ["G"],
        colors: ["G"],
      }),
    );

    expect(blue.cardDraw).toBeGreaterThan(green.cardDraw);
    expect(blue.interaction).toBeGreaterThan(green.interaction);
  });
});

describe("buildDeckFromCollection", () => {
  it("builds a 100-card list and stacks basic lands", () => {
    const commander = card({
      oracleId: "cmd",
      name: "Green Commander",
      typeLine: "Legendary Creature — Elf Druid",
      manaCost: "{2}{G}{G}",
      manaValue: 4,
      oracleText: "Creatures you control get +1/+1.",
      power: "3",
      toughness: "3",
      colorIdentity: ["G"],
    });

    const owned = [
      { card: commander, quantity: 1 },
      {
        card: card({
          oracleId: "forest",
          name: "Forest",
          typeLine: "Basic Land — Forest",
          oracleText: "{T}: Add {G}.",
          manaCost: "",
          manaValue: 0,
          colors: [],
          colorIdentity: [],
          producedMana: ["G"],
          power: null,
          toughness: null,
        }),
        quantity: 40,
      },
      // Many unique nonbasics — must not consume every land slot as 1x each.
      ...many("dual", 30, {
        typeLine: "Land",
        oracleText: "{T}: Add {G}.",
        manaCost: "",
        manaValue: 0,
        colors: [],
        colorIdentity: [],
        producedMana: ["G"],
        power: null,
        toughness: null,
      }).map((c) => ({ card: c, quantity: 1 })),
      ...many("ramp", 12, {
        typeLine: "Sorcery",
        oracleText:
          "Search your library for up to two basic land cards, put one onto the battlefield tapped and the other into your hand.",
        manaCost: "{2}{G}",
        manaValue: 3,
        power: null,
        toughness: null,
      }).map((c) => ({ card: c, quantity: 1 })),
      ...many("draw", 12, {
        typeLine: "Sorcery",
        oracleText: "You draw three cards.",
        manaCost: "{3}{G}",
        manaValue: 4,
        power: null,
        toughness: null,
      }).map((c) => ({ card: c, quantity: 1 })),
      ...many("kill", 10, {
        typeLine: "Instant",
        oracleText: "Destroy target creature.",
        manaCost: "{1}{G}",
        manaValue: 2,
        power: null,
        toughness: null,
      }).map((c) => ({ card: c, quantity: 1 })),
      ...many("wipe", 4, {
        typeLine: "Sorcery",
        oracleText: "Destroy all creatures.",
        manaCost: "{4}{G}",
        manaValue: 5,
        power: null,
        toughness: null,
      }).map((c) => ({ card: c, quantity: 1 })),
      ...many("hexproof", 8, {
        typeLine: "Instant",
        oracleText: "Target creature you control gains hexproof until end of turn.",
        manaCost: "{G}",
        manaValue: 1,
        power: null,
        toughness: null,
      }).map((c) => ({ card: c, quantity: 1 })),
      ...many("finisher", 4, {
        typeLine: "Creature — Beast",
        oracleText: "Trample",
        power: "7",
        toughness: "7",
        manaValue: 6,
        manaCost: "{5}{G}",
      }).map((c) => ({ card: c, quantity: 1 })),
      ...many("vanilla", 30, {
        typeLine: "Creature — Beast",
        oracleText: "",
        power: "2",
        toughness: "2",
      }).map((c) => ({ card: c, quantity: 1 })),
    ];

    const result = buildDeckFromCollection(commander, owned);
    const targets = quotasForCommander(commander);

    expect(result.totalCards).toBe(100);
    expect(result.cards.some((c) => c.card.oracleId === "cmd")).toBe(true);

    const forest = result.cards.find((c) => c.card.oracleId === "forest");
    expect(forest).toBeTruthy();
    expect(forest!.quantity).toBeGreaterThan(1);

    const landQuota = result.quotas.find((q) => q.id === "LAND");
    expect(landQuota?.want).toBe(targets.lands);
    expect(landQuota?.have).toBe(targets.lands);
  });

  it("reports gaps when the collection is too thin", () => {
    const commander = card({
      oracleId: "cmd",
      name: "Green Commander",
      typeLine: "Legendary Creature — Elf",
      colorIdentity: ["G"],
    });
    const result = buildDeckFromCollection(commander, [
      { card: commander, quantity: 1 },
      {
        card: card({
          oracleId: "forest",
          name: "Forest",
          typeLine: "Basic Land — Forest",
          oracleText: "{T}: Add {G}.",
          manaCost: "",
          manaValue: 0,
          colors: [],
          colorIdentity: [],
          producedMana: ["G"],
          power: null,
          toughness: null,
        }),
        quantity: 8,
      },
    ]);

    expect(result.totalCards).toBeLessThan(100);
    expect(result.gaps.some((g) => g.id === "LAND" && g.have < g.want)).toBe(true);
    expect(result.gaps.some((g) => g.id === "RAMP")).toBe(true);
  });
});

describe("isCommanderCandidate", () => {
  it("accepts legendary creatures", () => {
    expect(
      isCommanderCandidate(
        card({
          oracleId: "x",
          name: "Hero",
          typeLine: "Legendary Creature — Human",
        }),
      ),
    ).toBe(true);
  });

  it("accepts planeswalkers only when their text allows it", () => {
    const walker = card({ oracleId: "x", name: "Walker", typeLine: "Legendary Planeswalker — Teferi" });
    expect(isCommanderCandidate(walker)).toBe(false);
    expect(
      isCommanderCandidate({ ...walker, oracleText: "Teferi can be your commander." }),
    ).toBe(true);
  });

  it("rejects banned cards and legends only on the back face", () => {
    const legend = card({ oracleId: "x", name: "Hero", typeLine: "Legendary Creature — Human" });
    expect(isCommanderCandidate({ ...legend, legalities: { commander: "banned" } })).toBe(false);
    expect(
      isCommanderCandidate({ ...legend, typeLine: "Creature — Human // Legendary Creature — God" }),
    ).toBe(false);
  });

  it("rejects non-legendary creatures", () => {
    expect(
      isCommanderCandidate(
        card({
          oracleId: "x",
          name: "Bear",
          typeLine: "Creature — Bear",
        }),
      ),
    ).toBe(false);
  });
});

describe("smarter building", () => {
  const plains = card({
    oracleId: "plains",
    name: "Plains",
    typeLine: "Basic Land — Plains",
    oracleText: "({T}: Add {W}.)",
    manaCost: "",
    manaValue: 0,
    colors: [],
    colorIdentity: [],
    producedMana: ["W"],
    power: null,
    toughness: null,
  });
  const swamp = card({ ...plains, oracleId: "swamp", name: "Swamp", typeLine: "Basic Land — Swamp", producedMana: ["B"] });
  const basics = [plains, swamp];

  const commander = card({
    oracleId: "cmd",
    name: "Orzhov Commander",
    typeLine: "Legendary Creature — Cleric",
    manaCost: "{2}{W}{B}",
    manaValue: 4,
    oracleText: "Whenever you gain life, create a 1/1 white Spirit creature token with flying.",
    colors: ["W", "B"],
    colorIdentity: ["W", "B"],
  });

  function spells(prefix: string, count: number, extra: Partial<Card>): Card[] {
    return Array.from({ length: count }, (_, i) =>
      card({
        oracleId: `${prefix}-${i}`,
        name: `${prefix} ${i}`,
        typeLine: "Sorcery",
        manaCost: "{1}{W}",
        manaValue: 2,
        colors: ["W"],
        colorIdentity: ["W"],
        power: null,
        toughness: null,
        oracleText: "",
        ...extra,
      }),
    );
  }

  const ramp = spells("ramp", 20, {
    typeLine: "Artifact",
    oracleText: "{T}: Add {W}.",
    manaCost: "{2}",
    colorIdentity: [],
  }).map((c, i) => ({ ...c, edhrecRank: (i + 1) * 1000 }));
  const draw = spells("draw", 14, { oracleText: "Draw two cards." });
  const removal = spells("kill", 12, { typeLine: "Instant", oracleText: "Destroy target creature.", manaCost: "{1}{B}", colorIdentity: ["B"] });
  const wipes = spells("wipe", 4, { oracleText: "Destroy all creatures.", manaCost: "{2}{W}{W}", manaValue: 4 });
  const tokens = spells("token", 25, { oracleText: "Create two 1/1 white Soldier creature tokens.", manaCost: "{2}{W}", manaValue: 3 });
  const lifegain = spells("life", 25, { oracleText: "You gain 4 life.", manaCost: "{1}{W}", manaValue: 2 });
  const cheap = spells("cheap", 30, { typeLine: "Creature — Human", oracleText: "", power: "2", toughness: "2" });
  const pricey = spells("pricey", 30, {
    typeLine: "Creature — Giant",
    oracleText: "",
    manaCost: "{6}{W}",
    manaValue: 7,
    power: "4",
    toughness: "4",
  });
  const changers = spells("gc", 6, { oracleText: "Draw a card.", manaCost: "{W}", manaValue: 1 }).map((c, i) => ({
    ...c,
    name: `Changer ${i}`,
    gameChanger: true,
    edhrecRank: 5,
  }));

  const pool = [commander, ...ramp, ...draw, ...removal, ...wipes, ...tokens, ...lifegain, ...cheap, ...pricey, ...changers];
  const owned = pool.map((c) => ({ card: c, quantity: 1 }));
  const ids = (result: ReturnType<typeof buildDeckFromCollection>) => new Set(result.cards.map((c) => c.card.oracleId));

  it("reaches 100 cards with unlimited basics split by colour pips", () => {
    const result = buildDeckFromCollection(commander, owned, { basics });
    expect(result.totalCards).toBe(100);
    const plainsCount = result.cards.find((c) => c.card.oracleId === "plains")?.quantity ?? 0;
    const swampCount = result.cards.find((c) => c.card.oracleId === "swamp")?.quantity ?? 0;
    expect(plainsCount).toBeGreaterThan(swampCount);
    expect(swampCount).toBeGreaterThan(0);
    expect(result.cards.every((c) => c.reason.length > 0)).toBe(true);
  });

  it("prefers better-ranked cards for the same role", () => {
    const result = buildDeckFromCollection(commander, owned, { basics });
    const pickedRamp = ramp.filter((c) => ids(result).has(c.oracleId)).map((c) => c.edhrecRank ?? 0);
    const skippedRamp = ramp.filter((c) => !ids(result).has(c.oracleId)).map((c) => c.edhrecRank ?? 0);
    expect(skippedRamp.length).toBeGreaterThan(0);
    expect(Math.max(...pickedRamp)).toBeLessThan(Math.min(...skippedRamp));
  });

  it("no longer favours expensive cards", () => {
    // Without themed cards, the free slots go to plain creatures: cheap ones must win.
    const plain = owned.filter((o) => !/^(token|life)-/.test(o.card.oracleId));
    const result = buildDeckFromCollection(commander, plain, { basics });
    const count = (prefix: string) => result.cards.filter((c) => c.card.oracleId.startsWith(prefix)).length;
    expect(count("cheap-")).toBeGreaterThan(10);
    expect(count("pricey-")).toBeLessThan(count("cheap-"));
    expect(result.averageManaValue).toBeLessThan(4);
  });

  it("follows the power level for Game Changers", () => {
    const count = (bracket: "casual" | "focused" | "optimized") =>
      buildDeckFromCollection(commander, owned, { basics, bracket }).gameChangers;
    expect(count("casual")).toBe(0);
    expect(count("focused")).toBe(3);
    expect(count("optimized")).toBe(6);
  });

  it("keeps locked cards and never picks excluded ones", () => {
    const worstRamp = ramp[19].oracleId;
    const bestRamp = ramp[0].oracleId;
    const result = buildDeckFromCollection(commander, owned, {
      basics,
      locked: [worstRamp, "pricey-0"],
      excluded: [bestRamp],
    });
    expect(ids(result).has(worstRamp)).toBe(true);
    expect(ids(result).has("pricey-0")).toBe(true);
    expect(ids(result).has(bestRamp)).toBe(false);
    expect(result.cards.find((c) => c.card.oracleId === worstRamp)?.slot).toBe("LOCKED");
    expect(result.totalCards).toBe(100);
  });

  it("leans into the chosen theme", () => {
    const count = (focusTheme: "TOKENS" | "LIFEGAIN", prefix: string) =>
      buildDeckFromCollection(commander, owned, { basics, focusTheme }).cards.filter((c) =>
        c.card.oracleId.startsWith(prefix),
      ).length;
    expect(count("TOKENS", "token-")).toBeGreaterThan(count("LIFEGAIN", "token-"));
    expect(count("LIFEGAIN", "life-")).toBeGreaterThan(count("TOKENS", "life-"));
    expect(themeOptionsFor(commander).map((t) => t.id)).toEqual(expect.arrayContaining(["TOKENS", "LIFEGAIN"]));
  });

  it("suggests same-role swaps that are not already in the list", () => {
    const result = buildDeckFromCollection(commander, owned, { basics });
    const pickedRamp = result.cards.find((c) => c.slot === "RAMP")!;
    const swaps = suggestSwaps(result, pickedRamp.card.oracleId, owned, { basics });
    expect(swaps.length).toBeGreaterThan(0);
    for (const swap of swaps) {
      expect(swap.card.oracleId.startsWith("ramp-")).toBe(true);
      expect(ids(result).has(swap.card.oracleId)).toBe(false);
    }
  });
});
