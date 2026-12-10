"use client";

import { openDB, type DBSchema, type IDBPDatabase } from "idb";
import type {
  Card,
  CardAllocation,
  Deck,
  DeckCard,
  DeckFolder,
  InventoryItem,
} from "@/domain/types";
import { normalizeDeck } from "@/domain/decks/normalize";
import type { DeckRepository } from "@/lib/storage/repository";

const DB_NAME = "mtg-deck-doctor";
const DB_VERSION = 2;

interface StoredDeckCard extends DeckCard {
  id: string;
  deckId: string;
}

interface StoredAllocation extends CardAllocation {
  id: string;
}

interface DoctorDB extends DBSchema {
  decks: { key: string; value: Deck };
  deckCards: { key: string; value: StoredDeckCard; indexes: { byDeck: string } };
  cards: { key: string; value: Card };
  inventory: { key: string; value: InventoryItem };
  allocations: { key: string; value: StoredAllocation; indexes: { byDeck: string } };
  folders: { key: string; value: DeckFolder };
}

let dbPromise: Promise<IDBPDatabase<DoctorDB>> | null = null;

function getDb(): Promise<IDBPDatabase<DoctorDB>> {
  dbPromise ??= openDB<DoctorDB>(DB_NAME, DB_VERSION, {
    upgrade(db, oldVersion) {
      if (oldVersion < 1) {
        db.createObjectStore("decks", { keyPath: "id" });

        const deckCards = db.createObjectStore("deckCards", { keyPath: "id" });
        deckCards.createIndex("byDeck", "deckId");

        db.createObjectStore("cards", { keyPath: "oracleId" });
        db.createObjectStore("inventory", { keyPath: "oracleId" });

        const allocations = db.createObjectStore("allocations", { keyPath: "id" });
        allocations.createIndex("byDeck", "deckId");
      }
      if (oldVersion < 2) {
        db.createObjectStore("folders", { keyPath: "id" });
      }
    },
  });
  return dbPromise;
}

const deckCardKey = (deckId: string, oracleId: string) => `${deckId}:${oracleId}`;

export const idbRepository: DeckRepository = {
  async listDecks() {
    const db = await getDb();
    const decks = await db.getAll("decks");
    return decks.map(normalizeDeck).sort((a, b) => a.name.localeCompare(b.name));
  },

  async getDeck(id) {
    const db = await getDb();
    const deck = await db.get("decks", id);
    if (!deck) return null;
    const cards = await db.getAllFromIndex("deckCards", "byDeck", id);
    return { deck: normalizeDeck(deck), cards: cards.map(toDeckCard) };
  },

  async listDecksWithCards() {
    const db = await getDb();
    const decks = await db.getAll("decks");
    const all = await db.getAll("deckCards");

    const byDeck = new Map<string, DeckCard[]>();
    for (const stored of all) {
      const list = byDeck.get(stored.deckId) ?? [];
      list.push(toDeckCard(stored));
      byDeck.set(stored.deckId, list);
    }

    return decks
      .map(normalizeDeck)
      .sort((a, b) => {
        if (a.ready !== b.ready) return a.ready ? -1 : 1;
        return a.name.localeCompare(b.name);
      })
      .map((deck) => ({ deck, cards: byDeck.get(deck.id) ?? [] }));
  },

  async createDeck(deck, cards) {
    const db = await getDb();
    const tx = db.transaction(["decks", "deckCards"], "readwrite");
    await tx.objectStore("decks").put(normalizeDeck(deck));
    const store = tx.objectStore("deckCards");
    for (const card of cards) {
      await store.put({ ...card, id: deckCardKey(deck.id, card.oracleId), deckId: deck.id });
    }
    await tx.done;
  },

  async updateDeck(deck) {
    const db = await getDb();
    await db.put("decks", {
      ...normalizeDeck(deck),
      updatedAt: new Date().toISOString(),
    });
  },

  async setDeckCards(deckId, cards) {
    const db = await getDb();
    const tx = db.transaction(["decks", "deckCards"], "readwrite");
    const store = tx.objectStore("deckCards");

    for (const existing of await store.index("byDeck").getAllKeys(deckId)) {
      await store.delete(existing);
    }
    for (const card of cards) {
      await store.put({ ...card, id: deckCardKey(deckId, card.oracleId), deckId });
    }

    const deck = await tx.objectStore("decks").get(deckId);
    if (deck) {
      await tx.objectStore("decks").put({
        ...deck,
        analysisSnapshot: null,
        updatedAt: new Date().toISOString(),
      });
    }
    await tx.done;
  },

  async setDeckFolder(deckId, folderId) {
    const db = await getDb();
    const deck = await db.get("decks", deckId);
    if (!deck) return;
    await db.put("decks", { ...deck, folderId });
  },

  async listFolders() {
    const db = await getDb();
    const folders = await db.getAll("folders");
    return folders.sort(compareFolders);
  },

  async saveFolder(folder) {
    const db = await getDb();
    await db.put("folders", folder);
  },

  async deleteFolder(id) {
    const db = await getDb();
    const tx = db.transaction(["folders", "decks"], "readwrite");
    await tx.objectStore("folders").delete(id);
    const decks = tx.objectStore("decks");
    for (const deck of await decks.getAll()) {
      if (deck.folderId === id) await decks.put({ ...deck, folderId: null });
    }
    await tx.done;
  },

  async saveAnalysisSnapshot(deckId, snapshot) {
    const db = await getDb();
    const deck = await db.get("decks", deckId);
    if (!deck) return;
    await db.put("decks", { ...deck, analysisSnapshot: snapshot });
  },

  async deleteDeck(id) {
    const db = await getDb();
    const tx = db.transaction(["decks", "deckCards", "allocations"], "readwrite");
    await tx.objectStore("decks").delete(id);

    const deckCards = tx.objectStore("deckCards");
    for (const key of await deckCards.index("byDeck").getAllKeys(id)) {
      await deckCards.delete(key);
    }

    const allocations = tx.objectStore("allocations");
    for (const key of await allocations.index("byDeck").getAllKeys(id)) {
      await allocations.delete(key);
    }
    await tx.done;
  },

  async getCards(oracleIds) {
    const db = await getDb();
    const cards = await Promise.all(oracleIds.map((id) => db.get("cards", id)));
    return cards.filter((c): c is Card => c !== undefined);
  },

  async getAllCards() {
    const db = await getDb();
    return db.getAll("cards");
  },

  async saveCards(cards) {
    if (cards.length === 0) return;
    const db = await getDb();
    const tx = db.transaction("cards", "readwrite");
    for (const card of cards) await tx.store.put(card);
    await tx.done;
  },

  async listInventory() {
    const db = await getDb();
    return db.getAll("inventory");
  },

  async setInventoryQuantity(oracleId, quantity) {
    await this.setInventoryItems([{ oracleId, quantity }]);
  },

  async setInventoryItems(items) {
    if (items.length === 0) return;
    const db = await getDb();
    const tx = db.transaction("inventory", "readwrite");
    for (const item of items) {
      if (item.quantity <= 0) {
        await tx.store.delete(item.oracleId);
        continue;
      }
      // Keep foil / purchase details; only the quantity changes here.
      const existing = await tx.store.get(item.oracleId);
      await tx.store.put({
        ...existing,
        oracleId: item.oracleId,
        quantity: item.quantity,
        foilQuantity: Math.min(item.quantity, existing?.foilQuantity ?? 0),
      });
    }
    await tx.done;
  },

  async setInventoryDetails(items) {
    if (items.length === 0) return true;
    const db = await getDb();
    const tx = db.transaction("inventory", "readwrite");
    for (const item of items) {
      if (item.quantity <= 0) continue;
      await tx.store.put({
        oracleId: item.oracleId,
        quantity: item.quantity,
        foilQuantity: Math.min(item.quantity, Math.max(0, item.foilQuantity ?? 0)),
        purchaseEur: item.purchaseEur ?? null,
      });
    }
    await tx.done;
    return true;
  },

  async clearInventory() {
    const db = await getDb();
    await db.clear("inventory");
  },

  async listAllocations() {
    const db = await getDb();
    return db.getAll("allocations");
  },

  async setAllocation(allocation) {
    const db = await getDb();
    const id = deckCardKey(allocation.deckId, allocation.oracleId);
    if (allocation.quantity <= 0) await db.delete("allocations", id);
    else await db.put("allocations", { ...allocation, id });
  },

  async clearAllocation(oracleId, deckId) {
    const db = await getDb();
    await db.delete("allocations", deckCardKey(deckId, oracleId));
  },
};

function compareFolders(a: DeckFolder, b: DeckFolder): number {
  if (a.sortOrder !== b.sortOrder) return a.sortOrder - b.sortOrder;
  return a.name.localeCompare(b.name, undefined, { sensitivity: "base" });
}

function toDeckCard(stored: StoredDeckCard): DeckCard {
  return { oracleId: stored.oracleId, quantity: stored.quantity };
}
