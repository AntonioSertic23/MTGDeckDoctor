import { describe, expect, it } from "vitest";
import type { ArchidektDeckSummary } from "@/domain/import/archidekt-deck";
import { planArchidektPlacement, planArchidektSync } from "@/domain/import/archidekt-sync-plan";
import type { Deck, DeckFolder } from "@/domain/types";

function remote(id: number, name: string, updatedAt: string, folderId: number | null = null): ArchidektDeckSummary {
  return { id, name, updatedAt, folderId };
}

function local(id: string, name: string, archidekt: Deck["archidekt"] = null): Deck {
  return {
    id,
    name,
    format: "commander",
    commanderOracleIds: [],
    ready: false,
    createdAt: "",
    updatedAt: "",
    archidekt,
  };
}

describe("planArchidektSync", () => {
  it("fetches only the one deck that changed out of many", () => {
    const remotes = Array.from({ length: 45 }, (_, i) =>
      remote(i + 1, `Deck ${i + 1}`, "2026-12-01T10:00:00.123456Z"),
    );
    remotes[6] = remote(7, "Deck 7", "2026-12-10T08:00:00.5Z");
    // Supabase hands timestamps back as +00:00 with microseconds; they must still match.
    const locals = remotes.map((r) =>
      local(`l${r.id}`, r.name, { id: r.id, updatedAt: "2026-12-01T10:00:00.123456+00:00" }),
    );

    const plan = planArchidektSync(remotes, locals);
    expect(plan.update.map((u) => u.remote.id)).toEqual([7]);
    expect(plan.add).toEqual([]);
    expect(plan.link).toEqual([]);
    expect(plan.unchanged).toBe(44);
  });

  it("links hand-pasted decks by name once, adds the rest, and reports removed ones", () => {
    const plan = planArchidektSync(
      [remote(1, "Atraxa Superfriends", "2026-01-01T00:00:00Z"), remote(2, "New One", "2026-01-01T00:00:00Z")],
      [
        local("a", "atraxa superfriends "),
        local("b", "Gone From Archidekt", { id: 99, updatedAt: "2025-01-01T00:00:00Z" }),
      ],
    );
    expect(plan.link.map((l) => [l.remote.id, l.local.id])).toEqual([[1, "a"]]);
    expect(plan.add.map((a) => a.id)).toEqual([2]);
    expect(plan.missingRemotely).toEqual(["Gone From Archidekt"]);
  });

  it("re-imports every linked deck when forced", () => {
    const remotes = [remote(1, "A", "2026-01-01T00:00:00Z"), remote(2, "B", "2026-01-01T00:00:00Z")];
    const locals = remotes.map((r) => local(`l${r.id}`, r.name, { id: r.id, updatedAt: r.updatedAt }));
    expect(planArchidektSync(remotes, locals).unchanged).toBe(2);
    const plan = planArchidektSync(remotes, locals, { force: true });
    expect(plan.update.map((u) => u.remote.id)).toEqual([1, 2]);
    expect(plan.unchanged).toBe(0);
  });

  it("re-imports a linked deck that has no stored timestamp", () => {
    const plan = planArchidektSync(
      [remote(1, "X", "2026-01-01T00:00:00Z")],
      [local("a", "X", { id: 1, updatedAt: "" })],
    );
    expect(plan.update).toHaveLength(1);
  });
});

describe("planArchidektPlacement", () => {
  const folders: DeckFolder[] = [
    { id: "f-dorada", name: "Dorada", sortOrder: 0, createdAt: "" },
    { id: "f-done", name: "Gotovi", sortOrder: 1, createdAt: "" },
  ];
  const linked = (id: number, name: string, folderId: string | null): Deck => ({
    ...local(`l${id}`, name, { id, updatedAt: "2026-01-01T00:00:00Z" }),
    folderId,
  });

  it("moves an unchanged deck out of a folder it left on Archidekt", () => {
    const changes = planArchidektPlacement(
      [remote(1, "Turtle Power", "2026-01-01T00:00:00Z", 10), remote(2, "Other", "2026-01-01T00:00:00Z", 20)],
      [linked(1, "Turtle Power", "f-dorada"), linked(2, "Other", null)],
      folders,
      new Map([
        [10, "gotovi"],
        [20, null],
      ]),
    );
    expect(changes.map((c) => [c.deck.id, c.folderName])).toEqual([["l1", "gotovi"]]);
  });

  it("unfiles a deck moved to Home, and renames decks renamed there", () => {
    const changes = planArchidektPlacement(
      [remote(1, "Turtle Power v2", "2026-01-01T00:00:00Z", 30)],
      [linked(1, "Turtle Power", "f-dorada")],
      folders,
      new Map([[30, null]]),
    );
    expect(changes).toEqual([{ deck: expect.objectContaining({ id: "l1" }), name: "Turtle Power v2", folderName: null }]);
  });

  it("leaves the folder alone when its name could not be looked up", () => {
    const changes = planArchidektPlacement(
      [remote(1, "Turtle Power", "2026-01-01T00:00:00Z", 40)],
      [linked(1, "Turtle Power", "f-dorada")],
      folders,
      new Map(),
    );
    expect(changes).toEqual([]);
  });

  it("ignores decks that are not linked", () => {
    const changes = planArchidektPlacement(
      [remote(1, "New", "2026-01-01T00:00:00Z", 10)],
      [local("x", "Hand pasted")],
      folders,
      new Map([[10, "Dorada"]]),
    );
    expect(changes).toEqual([]);
  });
});
