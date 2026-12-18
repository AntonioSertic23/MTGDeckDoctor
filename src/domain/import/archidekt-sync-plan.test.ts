import { describe, expect, it } from "vitest";
import type { ArchidektDeckSummary } from "@/domain/import/archidekt-deck";
import { planArchidektSync } from "@/domain/import/archidekt-sync-plan";
import type { Deck } from "@/domain/types";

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
