"use client";

import type {
  Card,
  Color,
  Deck,
  DeckAnalysisSnapshot,
  DeckCard,
  DeckFolder,
  DeckFormat,
} from "@/domain/types";
import type { DeckRepository } from "@/lib/storage/repository";
import { ensureSupabaseUserId, getSupabaseBrowserClient } from "@/lib/supabase/client";

interface CardRow {
  oracle_id: string;
  scryfall_id: string;
  name: string;
  mana_cost: string | null;
  mana_value: number;
  type_line: string;
  oracle_text: string;
  colors: string[];
  color_identity: string[];
  keywords: string[];
  produced_mana: string[];
  power: string | null;
  toughness: string | null;
  image_uri: string | null;
  set_code: string;
  rarity: string;
  price_usd: string | null;
  price_eur: string | null;
  /** Added by supabase/add-price-tracking.sql. */
  price_eur_foil?: string | null;
  /** Added by supabase/add-card-ranks.sql. */
  edhrec_rank?: number | null;
  game_changer?: boolean | null;
  legalities: Record<string, string>;
  updated_at: string;
}

interface DeckRow {
  id: string;
  user_id: string;
  name: string;
  format: string;
  commander_oracle_ids: string[];
  description: string | null;
  ready?: boolean | null;
  times_brought?: number | null;
  times_played?: number | null;
  created_at: string;
  updated_at: string;
  analysis_snapshot?: DeckAnalysisSnapshot | null;
  /** Added by supabase/add-folders-archidekt.sql. */
  folder_id?: string | null;
  archidekt_id?: number | null;
  archidekt_updated_at?: string | null;
}

interface FolderRow {
  id: string;
  user_id: string;
  name: string;
  sort_order: number;
  created_at: string;
}

const FOLDERS_MIGRATION_HINT =
  "Folders need a database update. Run supabase/add-folders-archidekt.sql in the Supabase SQL Editor.";

function isMissingTableError(error: { code?: string; message?: string } | null): boolean {
  if (!error) return false;
  return error.code === "42P01" || error.code === "PGRST205" || /relation .* does not exist|could not find the table/i.test(error.message ?? "");
}

/** Folder / Archidekt columns on `decks`, as written by createDeck and updateDeck. */
function deckLinkColumns(deck: Deck) {
  return {
    folder_id: deck.folderId ?? null,
    archidekt_id: deck.archidekt?.id ?? null,
    archidekt_updated_at: deck.archidekt?.updatedAt || null,
  };
}

interface DeckCardRow {
  deck_id: string;
  oracle_id: string;
  quantity: number;
}

function toCard(row: CardRow): Card {
  return {
    oracleId: row.oracle_id,
    scryfallId: row.scryfall_id,
    name: row.name,
    manaCost: row.mana_cost,
    manaValue: row.mana_value,
    typeLine: row.type_line,
    oracleText: row.oracle_text,
    colors: (row.colors ?? []) as Color[],
    colorIdentity: (row.color_identity ?? []) as Color[],
    keywords: row.keywords ?? [],
    producedMana: row.produced_mana ?? [],
    power: row.power,
    toughness: row.toughness,
    imageUri: row.image_uri,
    setCode: row.set_code,
    rarity: row.rarity,
    prices: { usd: row.price_usd, eur: row.price_eur, eurFoil: row.price_eur_foil ?? null },
    legalities: row.legalities ?? {},
    updatedAt: row.updated_at,
    // Missing key = column not there yet; null from the column = "fetched, no rank" only when
    // game_changer was also written, otherwise treat it as never fetched.
    edhrecRank:
      row.edhrec_rank === undefined || (row.edhrec_rank === null && row.game_changer == null)
        ? undefined
        : row.edhrec_rank,
    gameChanger: row.game_changer ?? undefined,
  };
}

function fromCard(card: Card): CardRow {
  return {
    oracle_id: card.oracleId,
    scryfall_id: card.scryfallId,
    name: card.name,
    mana_cost: card.manaCost,
    mana_value: card.manaValue,
    type_line: card.typeLine,
    oracle_text: card.oracleText,
    colors: card.colors,
    color_identity: card.colorIdentity,
    keywords: card.keywords,
    produced_mana: card.producedMana,
    power: card.power,
    toughness: card.toughness,
    image_uri: card.imageUri,
    set_code: card.setCode,
    rarity: card.rarity,
    price_usd: card.prices.usd,
    price_eur: card.prices.eur,
    ...(priceTracking.cardFoilColumn ? { price_eur_foil: card.prices.eurFoil ?? null } : {}),
    ...(priceTracking.cardRankColumns && card.edhrecRank !== undefined
      ? { edhrec_rank: card.edhrecRank, game_changer: card.gameChanger ?? false }
      : {}),
    legalities: card.legalities,
    updated_at: card.updatedAt || new Date().toISOString(),
  };
}

/**
 * Price-tracking columns are optional until supabase/add-price-tracking.sql
 * runs. The first "unknown column" error switches the matching feature off
 * for this session instead of failing the whole write.
 */
const priceTracking = { cardFoilColumn: true, inventoryDetailColumns: true, cardRankColumns: true };

/** Same idea for supabase/add-folders-archidekt.sql. */
const deckLinks = { columns: true };

function isMissingColumnError(error: { code?: string; message?: string } | null): boolean {
  if (!error) return false;
  return error.code === "PGRST204" || error.code === "42703" || /column .* does not exist|could not find the .* column/i.test(error.message ?? "");
}

function toDeck(row: DeckRow): Deck {
  return {
    id: row.id,
    name: row.name,
    format: (row.format as DeckFormat) || "commander",
    commanderOracleIds: row.commander_oracle_ids ?? [],
    description: row.description ?? undefined,
    ready: Boolean(row.ready),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    analysisSnapshot: row.analysis_snapshot ?? null,
    folderId: row.folder_id ?? null,
    archidekt:
      row.archidekt_id != null
        ? { id: Number(row.archidekt_id), updatedAt: row.archidekt_updated_at ?? "" }
        : null,
  };
}

async function requireUserId(): Promise<string> {
  return ensureSupabaseUserId();
}

/** Keep `.in()` filters under typical URL / gateway limits. */
const IN_FILTER_CHUNK = 100;

/** PostgREST default max rows is 1000 — page past it for large collections. */
const PAGE_SIZE = 1000;

/** Upsert body size stays reasonable on Netlify / Supabase gateways. */
const UPSERT_CHUNK = 200;

function chunkIds<T>(items: T[], size: number): T[][] {
  if (items.length === 0) return [];
  const chunks: T[][] = [];
  for (let i = 0; i < items.length; i += size) {
    chunks.push(items.slice(i, i + size));
  }
  return chunks;
}

type SupabaseClient = ReturnType<typeof getSupabaseBrowserClient>;

/** Walk `.range()` until a short page — required once inventory exceeds 1000 rows. */
async function fetchAllRows<T>(
  fetchPage: (from: number, to: number) => PromiseLike<{ data: T[] | null; error: { message: string } | null }>,
): Promise<T[]> {
  const rows: T[] = [];
  let from = 0;
  for (;;) {
    const to = from + PAGE_SIZE - 1;
    const { data, error } = await fetchPage(from, to);
    if (error) throw error;
    const page = data ?? [];
    rows.push(...page);
    if (page.length < PAGE_SIZE) break;
    from += PAGE_SIZE;
  }
  return rows;
}

async function fetchAllDeckCards(
  supabase: SupabaseClient,
  deckIds: string[],
): Promise<DeckCardRow[]> {
  if (deckIds.length === 0) return [];

  const rows: DeckCardRow[] = [];
  for (const idChunk of chunkIds(deckIds, IN_FILTER_CHUNK)) {
    const pageRows = await fetchAllRows<DeckCardRow>((from, to) =>
      supabase
        .from("deck_cards")
        .select("deck_id, oracle_id, quantity")
        .in("deck_id", idChunk)
        .range(from, to),
    );
    rows.push(...pageRows);
  }
  return rows;
}

export const supabaseRepository: DeckRepository = {
  async listDecks() {
    const supabase = getSupabaseBrowserClient();
    const userId = await requireUserId();
    const { data, error } = await supabase
      .from("decks")
      .select("*")
      .eq("user_id", userId)
      .order("name");
    if (error) throw error;
    return (data as DeckRow[]).map(toDeck);
  },

  async getDeck(id) {
    const supabase = getSupabaseBrowserClient();
    const userId = await requireUserId();
    const { data: deck, error } = await supabase
      .from("decks")
      .select("*")
      .eq("id", id)
      .eq("user_id", userId)
      .maybeSingle();
    if (error) throw error;
    if (!deck) return null;

    const cards = await fetchAllRows<Pick<DeckCardRow, "oracle_id" | "quantity">>((from, to) =>
      supabase.from("deck_cards").select("oracle_id, quantity").eq("deck_id", id).range(from, to),
    );

    return {
      deck: toDeck(deck as DeckRow),
      cards: cards.map((row) => ({
        oracleId: row.oracle_id,
        quantity: row.quantity,
      })),
    };
  },

  async listDecksWithCards() {
    const supabase = getSupabaseBrowserClient();
    const userId = await requireUserId();
    const { data: decks, error } = await supabase
      .from("decks")
      .select("*")
      .eq("user_id", userId)
      .order("name");
    if (error) throw error;

    const deckRows = decks as DeckRow[];
    if (deckRows.length === 0) return [];

    const ids = deckRows.map((d) => d.id);
    const cardRows = await fetchAllDeckCards(supabase, ids);

    const byDeck = new Map<string, DeckCard[]>();
    for (const row of cardRows) {
      const list = byDeck.get(row.deck_id) ?? [];
      list.push({ oracleId: row.oracle_id, quantity: row.quantity });
      byDeck.set(row.deck_id, list);
    }

    return deckRows.map((deck) => ({
      deck: toDeck(deck),
      cards: byDeck.get(deck.id) ?? [],
    }));
  },

  async createDeck(deck, cards) {
    const supabase = getSupabaseBrowserClient();
    const userId = await requireUserId();
    const row = {
      id: deck.id,
      user_id: userId,
      name: deck.name,
      format: deck.format,
      commander_oracle_ids: deck.commanderOracleIds,
      description: deck.description ?? null,
      ready: deck.ready ?? false,
      created_at: deck.createdAt,
      updated_at: deck.updatedAt,
    };
    let { error } = await supabase
      .from("decks")
      .insert(deckLinks.columns ? { ...row, ...deckLinkColumns(deck) } : row);
    if (error && deckLinks.columns && isMissingColumnError(error)) {
      deckLinks.columns = false;
      ({ error } = await supabase.from("decks").insert(row));
    }
    if (error) throw error;

    if (cards.length > 0) {
      const { error: cardsError } = await supabase.from("deck_cards").insert(
        cards.map((card) => ({
          deck_id: deck.id,
          oracle_id: card.oracleId,
          quantity: card.quantity,
        })),
      );
      if (cardsError) throw cardsError;
    }
  },

  async updateDeck(deck) {
    const supabase = getSupabaseBrowserClient();
    const userId = await requireUserId();
    const values = {
      name: deck.name,
      format: deck.format,
      commander_oracle_ids: deck.commanderOracleIds,
      description: deck.description ?? null,
      ready: deck.ready ?? false,
      updated_at: new Date().toISOString(),
      // Keep existing snapshot unless callers cleared it (e.g. commander change).
      analysis_snapshot: deck.analysisSnapshot ?? null,
    };
    const write = (body: Record<string, unknown>) =>
      supabase.from("decks").update(body).eq("id", deck.id).eq("user_id", userId);
    let { error } = await write(deckLinks.columns ? { ...values, ...deckLinkColumns(deck) } : values);
    if (error && deckLinks.columns && isMissingColumnError(error)) {
      deckLinks.columns = false;
      ({ error } = await write(values));
    }
    if (error) throw error;
  },

  async setDeckCards(deckId, cards) {
    const supabase = getSupabaseBrowserClient();
    await requireUserId();

    const { error: deleteError } = await supabase.from("deck_cards").delete().eq("deck_id", deckId);
    if (deleteError) throw deleteError;

    if (cards.length > 0) {
      const { error } = await supabase.from("deck_cards").insert(
        cards.map((card) => ({
          deck_id: deckId,
          oracle_id: card.oracleId,
          quantity: card.quantity,
        })),
      );
      if (error) throw error;
    }

    const { error: clearError } = await supabase
      .from("decks")
      .update({
        analysis_snapshot: null,
        updated_at: new Date().toISOString(),
      })
      .eq("id", deckId);
    if (clearError) throw clearError;
  },

  async setDeckFolder(deckId, folderId) {
    const supabase = getSupabaseBrowserClient();
    const userId = await requireUserId();
    const { error } = await supabase
      .from("decks")
      .update({ folder_id: folderId })
      .eq("id", deckId)
      .eq("user_id", userId);
    if (error && isMissingColumnError(error)) throw new Error(FOLDERS_MIGRATION_HINT);
    if (error) throw error;
  },

  async listFolders() {
    const supabase = getSupabaseBrowserClient();
    const userId = await requireUserId();
    const { data, error } = await supabase
      .from("deck_folders")
      .select("*")
      .eq("user_id", userId)
      .order("sort_order")
      .order("name");
    // Before the migration the page still works, just without folders.
    if (error && isMissingTableError(error)) return [];
    if (error) throw error;
    return (data as FolderRow[]).map(
      (row): DeckFolder => ({
        id: row.id,
        name: row.name,
        sortOrder: row.sort_order ?? 0,
        createdAt: row.created_at,
      }),
    );
  },

  async saveFolder(folder) {
    const supabase = getSupabaseBrowserClient();
    const userId = await requireUserId();
    const { error } = await supabase.from("deck_folders").upsert({
      id: folder.id,
      user_id: userId,
      name: folder.name,
      sort_order: folder.sortOrder,
      created_at: folder.createdAt,
    });
    if (error && isMissingTableError(error)) throw new Error(FOLDERS_MIGRATION_HINT);
    if (error) throw error;
  },

  async deleteFolder(id) {
    const supabase = getSupabaseBrowserClient();
    const userId = await requireUserId();
    // decks.folder_id is `on delete set null`, so the decks stay.
    const { error } = await supabase.from("deck_folders").delete().eq("id", id).eq("user_id", userId);
    if (error && isMissingTableError(error)) throw new Error(FOLDERS_MIGRATION_HINT);
    if (error) throw error;
  },

  async saveAnalysisSnapshot(deckId, snapshot) {
    const supabase = getSupabaseBrowserClient();
    const userId = await requireUserId();
    const { error } = await supabase
      .from("decks")
      .update({ analysis_snapshot: snapshot })
      .eq("id", deckId)
      .eq("user_id", userId);
    if (error) throw error;
  },

  async deleteDeck(id) {
    const supabase = getSupabaseBrowserClient();
    const userId = await requireUserId();
    const { error } = await supabase.from("decks").delete().eq("id", id).eq("user_id", userId);
    if (error) throw error;
  },

  async getCards(oracleIds) {
    const unique = [...new Set(oracleIds.filter(Boolean))];
    if (unique.length === 0) return [];
    const supabase = getSupabaseBrowserClient();
    await requireUserId();

    const pages = await Promise.all(
      chunkIds(unique, IN_FILTER_CHUNK).map(async (idChunk) => {
        const { data, error } = await supabase.from("cards").select("*").in("oracle_id", idChunk);
        if (error) throw error;
        return ((data as CardRow[]) ?? []).map(toCard);
      }),
    );
    return pages.flat();
  },

  async getAllCards() {
    const decks = await this.listDecksWithCards();
    const inventory = await this.listInventory();
    const ids = new Set<string>();
    for (const { cards } of decks) {
      for (const card of cards) ids.add(card.oracleId);
    }
    for (const item of inventory) ids.add(item.oracleId);
    return this.getCards([...ids]);
  },

  async saveCards(cards) {
    if (cards.length === 0) return;
    const supabase = getSupabaseBrowserClient();
    await requireUserId();
    for (const chunk of chunkIds(cards, UPSERT_CHUNK)) {
      let { error } = await supabase.from("cards").upsert(chunk.map(fromCard), {
        onConflict: "oracle_id",
      });
      // Each optional column group switches off on its own "unknown column" error.
      for (let attempt = 0; attempt < 2 && error && isMissingColumnError(error); attempt += 1) {
        const message = error.message ?? "";
        if (priceTracking.cardRankColumns && /edhrec_rank|game_changer/.test(message)) {
          priceTracking.cardRankColumns = false;
        } else if (priceTracking.cardFoilColumn) {
          priceTracking.cardFoilColumn = false;
        } else {
          break;
        }
        ({ error } = await supabase.from("cards").upsert(chunk.map(fromCard), {
          onConflict: "oracle_id",
        }));
      }
      if (error) throw error;
    }
  },

  async listInventory() {
    const supabase = getSupabaseBrowserClient();
    const userId = await requireUserId();
    type InventoryRow = {
      oracle_id: string;
      quantity: number;
      foil_quantity?: number | null;
      purchase_eur?: number | string | null;
    };
    const load = (columns: string) =>
      fetchAllRows<InventoryRow>((from, to) =>
        supabase
          .from("inventory_items")
          .select(columns)
          .eq("user_id", userId)
          .order("oracle_id")
          .range(from, to) as unknown as PromiseLike<{
            data: InventoryRow[] | null;
            error: { message: string; code?: string } | null;
          }>,
      );

    let data: InventoryRow[];
    if (priceTracking.inventoryDetailColumns) {
      try {
        data = await load("oracle_id, quantity, foil_quantity, purchase_eur");
      } catch (error) {
        if (!isMissingColumnError(error as { code?: string; message?: string })) throw error;
        priceTracking.inventoryDetailColumns = false;
        data = await load("oracle_id, quantity");
      }
    } else {
      data = await load("oracle_id, quantity");
    }

    return data.map((row) => ({
      oracleId: row.oracle_id,
      quantity: row.quantity,
      foilQuantity: row.foil_quantity ?? 0,
      // numeric columns arrive as strings from PostgREST.
      purchaseEur:
        row.purchase_eur === null || row.purchase_eur === undefined ? null : Number(row.purchase_eur),
    }));
  },

  async setInventoryDetails(items) {
    if (items.length === 0) return true;
    if (!priceTracking.inventoryDetailColumns) return false;
    const supabase = getSupabaseBrowserClient();
    const userId = await requireUserId();
    for (const chunk of chunkIds(items.filter((item) => item.quantity > 0), UPSERT_CHUNK)) {
      const { error } = await supabase.from("inventory_items").upsert(
        chunk.map((item) => ({
          user_id: userId,
          oracle_id: item.oracleId,
          quantity: item.quantity,
          foil_quantity: Math.min(item.quantity, Math.max(0, item.foilQuantity ?? 0)),
          purchase_eur: item.purchaseEur ?? null,
        })),
      );
      if (error && isMissingColumnError(error)) {
        priceTracking.inventoryDetailColumns = false;
        return false;
      }
      if (error) throw error;
    }
    return true;
  },

  async setInventoryQuantity(oracleId, quantity) {
    await this.setInventoryItems([{ oracleId, quantity }]);
  },

  async setInventoryItems(items) {
    if (items.length === 0) return;
    const supabase = getSupabaseBrowserClient();
    const userId = await requireUserId();

    const toDelete = items.filter((item) => item.quantity <= 0).map((item) => item.oracleId);
    const toUpsert = items.filter((item) => item.quantity > 0);

    for (const idChunk of chunkIds(toDelete, IN_FILTER_CHUNK)) {
      const { error } = await supabase
        .from("inventory_items")
        .delete()
        .eq("user_id", userId)
        .in("oracle_id", idChunk);
      if (error) throw error;
    }

    for (const chunk of chunkIds(toUpsert, UPSERT_CHUNK)) {
      const { error } = await supabase.from("inventory_items").upsert(
        chunk.map((item) => ({
          user_id: userId,
          oracle_id: item.oracleId,
          quantity: item.quantity,
        })),
      );
      if (error) throw error;
    }
  },

  async clearInventory() {
    const supabase = getSupabaseBrowserClient();
    const userId = await requireUserId();
    const { error } = await supabase.from("inventory_items").delete().eq("user_id", userId);
    if (error) throw error;
  },

  async listAllocations() {
    const supabase = getSupabaseBrowserClient();
    const userId = await requireUserId();
    const data = await fetchAllRows<{ oracle_id: string; deck_id: string; quantity: number }>(
      (from, to) =>
        supabase
          .from("card_allocations")
          .select("oracle_id, deck_id, quantity")
          .eq("user_id", userId)
          .order("oracle_id")
          .range(from, to),
    );
    return data.map((row) => ({
      oracleId: row.oracle_id,
      deckId: row.deck_id,
      quantity: row.quantity,
    }));
  },

  async setAllocation(allocation) {
    const supabase = getSupabaseBrowserClient();
    const userId = await requireUserId();
    if (allocation.quantity <= 0) {
      await this.clearAllocation(allocation.oracleId, allocation.deckId);
      return;
    }
    const { error } = await supabase.from("card_allocations").upsert({
      user_id: userId,
      deck_id: allocation.deckId,
      oracle_id: allocation.oracleId,
      quantity: allocation.quantity,
    });
    if (error) throw error;
  },

  async clearAllocation(oracleId, deckId) {
    const supabase = getSupabaseBrowserClient();
    const userId = await requireUserId();
    const { error } = await supabase
      .from("card_allocations")
      .delete()
      .eq("user_id", userId)
      .eq("deck_id", deckId)
      .eq("oracle_id", oracleId);
    if (error) throw error;
  },
};
