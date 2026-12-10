import { describe, expect, it } from "vitest";
import { archidektOpenUrl, formatArchidektDecklist } from "@/domain/export/archidekt-text";
import { parseDecklist } from "@/domain/import/text-importer";
import type { Card } from "@/domain/types";

function card(partial: Partial<Card> & Pick<Card, "oracleId" | "name">): Card {
  return {
    scryfallId: partial.oracleId,
    manaCost: "{1}",
    manaValue: 1,
    typeLine: "Artifact",
    oracleText: "",
    colors: [],
    colorIdentity: [],
    keywords: [],
    producedMana: [],
    power: null,
    toughness: null,
    imageUri: null,
    setCode: "c21",
    rarity: "common",
    prices: { usd: null, eur: null },
    legalities: {},
    updatedAt: new Date().toISOString(),
    ...partial,
  };
}

describe("formatArchidektDecklist", () => {
  it("emits commander section and Archidekt-style lines", () => {
    const text = formatArchidektDecklist(
      [
        {
          card: card({
            oracleId: "cmd",
            name: "Atraxa, Praetors' Voice",
            setCode: "c16",
            typeLine: "Legendary Creature — Phyrexian Angel Horror",
          }),
          quantity: 1,
          roles: [],
          isCommander: true,
        },
        {
          card: card({ oracleId: "sol", name: "Sol Ring", setCode: "C21" }),
          quantity: 1,
          roles: ["RAMP"],
        },
        {
          card: card({
            oracleId: "forest",
            name: "Forest",
            setCode: "one",
            typeLine: "Basic Land — Forest",
          }),
          quantity: 8,
          roles: ["LAND"],
        },
      ],
      ["cmd"],
    );

    expect(text).toContain("// Commander");
    expect(text).toContain("1x Atraxa, Praetors' Voice (c16) [Commander]");
    expect(text).toContain("// Deck");
    expect(text).toContain("1x Sol Ring (c21) [Ramp]");
    expect(text).toContain("8x Forest (one) [Land]");
  });

  it("round-trips through the text importer", () => {
    const text = formatArchidektDecklist(
      [
        {
          card: card({ oracleId: "cmd", name: "Green Commander", setCode: "mh3" }),
          quantity: 1,
          isCommander: true,
        },
        {
          card: card({ oracleId: "sol", name: "Sol Ring", setCode: "c21" }),
          quantity: 1,
          roles: ["RAMP"],
        },
      ],
      ["cmd"],
    );

    const parsed = parseDecklist(text);
    expect(parsed.cards).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ name: "Green Commander", isCommander: true, setCode: "mh3" }),
        expect.objectContaining({ name: "Sol Ring", quantity: 1, setCode: "c21" }),
      ]),
    );
  });
});

describe("archidektOpenUrl", () => {
  const cmdId = "92b0be6d-9183-4938-b7a1-ae7f04ba78a0";
  const ringId = "bd8fa327-dd41-4737-8f19-2cf5eb1f7cdd";

  it("opens the sandbox with exact printings and the commander first", () => {
    const url = new URL(
      archidektOpenUrl(
        [
          { card: card({ oracleId: "ring", name: "Sol Ring", scryfallId: ringId }), quantity: 1 },
          { card: card({ oracleId: "cmd", name: "Thelon of Havenwood", scryfallId: cmdId }), quantity: 1 },
          { card: card({ oracleId: "forest", name: "Forest", scryfallId: ringId.replace("bd", "aa") }), quantity: 30 },
        ],
        ["cmd"],
      ),
    );
    expect(url.origin + url.pathname).toBe("https://archidekt.com/sandbox");
    expect(JSON.parse(url.searchParams.get("deck") ?? "")).toEqual([
      { c: "c", f: 0, q: 1, u: cmdId },
      { c: "m", f: 0, q: 1, u: ringId },
      { c: "m", f: 0, q: 30, u: ringId.replace("bd", "aa") },
    ]);
  });

  it("falls back to a name import when a printing is unknown", () => {
    const url = new URL(
      archidektOpenUrl([{ card: card({ oracleId: "x", name: "Sol Ring", scryfallId: "not-an-id" }), quantity: 2 }]),
    );
    expect(url.pathname).toBe("/cardImport");
    expect(url.searchParams.get("c")).toBe("2 Sol Ring");
  });
});
