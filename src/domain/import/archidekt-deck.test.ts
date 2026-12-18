import { describe, expect, it } from "vitest";
import { archidektDeckToText, type ArchidektDeck } from "@/domain/import/archidekt-deck";
import { importDeck } from "@/domain/import/text-importer";

const deck: ArchidektDeck = {
  id: 1,
  name: "Fun With Fungus",
  updatedAt: "2018-03-12T05:12:58Z",
  categories: [
    { name: "Commander", isPremier: true, includedInDeck: true },
    { name: "Ramp", isPremier: false, includedInDeck: true },
    { name: "Maybeboard", isPremier: false, includedInDeck: false },
    // Users can switch the Sideboard flag on; it still is not the finished deck.
    { name: "Sideboard", isPremier: false, includedInDeck: true },
    { name: "Draw", isPremier: false, includedInDeck: true },
    { name: "Considering", isPremier: false, includedInDeck: false },
  ],
  cards: [
    {
      quantity: 1,
      categories: ["Commander"],
      card: {
        collectorNumber: "227",
        edition: { editioncode: "tsp" },
        oracleCard: { name: "Thelon of Havenwood" },
      },
    },
    {
      quantity: 1,
      categories: null,
      card: { collectorNumber: "16", edition: { editioncode: "mps" }, oracleCard: { name: "Mana Crypt" } },
    },
    {
      quantity: 1,
      categories: ["Ramp", "Maybeboard"],
      card: { collectorNumber: "263", edition: { editioncode: "c21" }, oracleCard: { name: "Sol Ring" } },
    },
    {
      quantity: 1,
      categories: ["Maybeboard"],
      card: { collectorNumber: "1", edition: { editioncode: "lea" }, oracleCard: { name: "Black Lotus" } },
    },
    {
      quantity: 1,
      categories: ["Maybeboard", "Draw"],
      card: { collectorNumber: "1", edition: { editioncode: "m21" }, oracleCard: { name: "Maybe Draw" } },
    },
    {
      quantity: 1,
      categories: ["Sideboard", "Draw"],
      card: { collectorNumber: "2", edition: { editioncode: "m21" }, oracleCard: { name: "Side Draw" } },
    },
    {
      quantity: 1,
      categories: ["Considering"],
      card: { collectorNumber: "3", edition: { editioncode: "m21" }, oracleCard: { name: "Custom Excluded" } },
    },
    {
      quantity: 12,
      categories: [],
      card: { collectorNumber: null, edition: null, oracleCard: { name: "Swamp" } },
    },
    {
      quantity: 1,
      categories: null,
      deletedAt: "2020-01-01T00:00:00Z",
      card: { oracleCard: { name: "Removed Card" } },
    },
    {
      quantity: 1,
      categories: null,
      card: {
        collectorNumber: "7",
        edition: { editioncode: "khm" },
        oracleCard: { name: "Valki, God of Lies // Tibalt, Cosmic Impostor" },
      },
    },
  ],
};

describe("archidektDeckToText", () => {
  it("writes printings, tags commanders, and drops maybeboard, sideboard and deleted cards", () => {
    expect(archidektDeckToText(deck).split("\n")).toEqual([
      "1x Thelon of Havenwood (tsp) 227 [Commander]",
      "1x Mana Crypt (mps) 16",
      "1x Sol Ring (c21) 263",
      "12x Swamp",
      "1x Valki, God of Lies // Tibalt, Cosmic Impostor (khm) 7",
    ]);
  });

  it("round-trips through the text importer", async () => {
    const imported = await importDeck(archidektDeckToText(deck));
    const commander = imported.cards.find((c) => c.isCommander);
    expect(commander?.name).toBe("Thelon of Havenwood");
    expect(commander?.setCode).toBe("tsp");
    expect(commander?.collectorNumber).toBe("227");
    expect(imported.cards.find((c) => c.name === "Swamp")?.quantity).toBe(12);
    expect(imported.cards.some((c) => c.name === "Black Lotus")).toBe(false);
  });
});
