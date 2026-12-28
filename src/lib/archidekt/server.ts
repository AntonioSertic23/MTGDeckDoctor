import "server-only";
import type {
  ArchidektCardEntry,
  ArchidektCategory,
  ArchidektDeck,
  ArchidektDeckSummary,
} from "@/domain/import/archidekt-deck";

const BASE = "https://archidekt.com/api";
const TIMEOUT_MS = 15_000;
/** Stops a runaway `next` chain; 40 pages is far more decks than anyone owns. */
const MAX_PAGES = 40;

export class ArchidektError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly retryAfterMs?: number,
  ) {
    super(message);
    this.name = "ArchidektError";
  }
}

/** Up to three retries on 429, waiting Retry-After (capped) or a growing delay. */
const MAX_RETRIES = 3;
const FOLDER_CONCURRENCY = 4;

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function getJson<T>(url: string): Promise<T> {
  for (let attempt = 0; ; attempt += 1) {
    try {
      return await getJsonOnce<T>(url);
    } catch (error) {
      if (!(error instanceof ArchidektError) || error.status !== 429 || attempt >= MAX_RETRIES) throw error;
      await wait(Math.min(error.retryAfterMs ?? 1000 * 2 ** attempt, 8000));
    }
  }
}

async function getJsonOnce<T>(url: string): Promise<T> {
  let response: Response;
  try {
    response = await fetch(url, {
      headers: { Accept: "application/json", "User-Agent": "MTGDeckDoctor/1.0" },
      signal: AbortSignal.timeout(TIMEOUT_MS),
      cache: "no-store",
    });
  } catch {
    throw new ArchidektError("Archidekt did not answer. Try again in a moment.", 502);
  }
  if (response.status === 404) throw new ArchidektError("Not found on Archidekt.", 404);
  if (response.status === 403 || response.status === 401) {
    throw new ArchidektError("That deck is private on Archidekt.", 403);
  }
  if (response.status === 429) {
    const seconds = Number(response.headers.get("retry-after"));
    throw new ArchidektError(
      "Archidekt is rate limiting. Wait a minute.",
      429,
      Number.isFinite(seconds) && seconds > 0 ? seconds * 1000 : undefined,
    );
  }
  if (!response.ok) throw new ArchidektError(`Archidekt returned ${response.status}.`, 502);
  return (await response.json()) as T;
}

interface V3Page {
  count: number;
  next: string | null;
  message?: string;
  results: {
    id: number;
    name: string;
    updatedAt: string;
    private: boolean;
    parentFolderId: number | null;
  }[];
}

interface FolderResponse {
  id: number;
  name: string;
  parentFolder: unknown;
}

/** Follows only links back to Archidekt's deck API, upgraded to https (it sends http). */
function nextPageUrl(next: string | null): string | null {
  if (!next) return null;
  try {
    const url = new URL(next);
    if (url.hostname !== "archidekt.com" || !url.pathname.startsWith("/api/decks/v3/")) return null;
    url.protocol = "https:";
    return url.toString();
  } catch {
    return null;
  }
}

/**
 * Every public deck of a user: one request per page of ~60 decks. Folder names are
 * looked up separately (getFolderNames), only for the decks that need them.
 */
export async function listUserDecks(username: string): Promise<ArchidektDeckSummary[]> {
  const rows: V3Page["results"] = [];
  let url: string | null = `${BASE}/decks/v3/?ownerUsername=${encodeURIComponent(username)}`;

  for (let page = 0; url && page < MAX_PAGES; page += 1) {
    const data: V3Page = await getJson<V3Page>(url);
    if (data.count < 0) {
      throw new ArchidektError(data.message || `No Archidekt user named "${username}".`, 404);
    }
    rows.push(...data.results);
    url = nextPageUrl(data.next);
  }

  return rows
    .filter((row) => !row.private)
    .map((row) => ({
      id: row.id,
      name: row.name,
      updatedAt: row.updatedAt,
      folderId: row.parentFolderId ?? null,
    }));
}

/**
 * Archidekt folder id → name. The root folder ("Home") maps to null: its decks
 * are unfiled. Folders that fail to load are left out, so callers can tell
 * "unfiled" from "unknown" and leave the deck where it is.
 */
export async function getFolderNames(ids: number[]): Promise<Record<number, string | null>> {
  const names: Record<number, string | null> = {};
  const queue = [...new Set(ids)];
  await Promise.all(
    Array.from({ length: Math.min(FOLDER_CONCURRENCY, queue.length) }, async () => {
      for (let id = queue.shift(); id !== undefined; id = queue.shift()) {
        try {
          const folder = await getJson<FolderResponse>(`${BASE}/decks/folders/${id}/`);
          names[id] = folder.parentFolder ? folder.name : null;
        } catch {
          // Unknown: leave it out.
        }
      }
    }),
  );
  return names;
}

interface RawDeck {
  id: number;
  name: string;
  updatedAt: string;
  categories: ArchidektCategory[] | null;
  cards: (ArchidektCardEntry & { card: ArchidektCardEntry["card"] & Record<string, unknown> })[];
}

/** One deck, trimmed to the fields the converter reads. */
export async function getDeck(id: number): Promise<ArchidektDeck> {
  const raw = await getJson<RawDeck>(`${BASE}/decks/${id}/`);
  return {
    id: raw.id,
    name: raw.name,
    updatedAt: raw.updatedAt,
    categories: (raw.categories ?? []).map((c) => ({
      name: c.name,
      isPremier: Boolean(c.isPremier),
      includedInDeck: c.includedInDeck !== false,
    })),
    cards: (raw.cards ?? []).map((entry) => ({
      quantity: entry.quantity,
      categories: entry.categories ?? null,
      deletedAt: entry.deletedAt ?? null,
      card: {
        collectorNumber: entry.card?.collectorNumber ?? null,
        edition: { editioncode: entry.card?.edition?.editioncode ?? null },
        oracleCard: { name: entry.card?.oracleCard?.name ?? "" },
      },
    })),
  };
}

export function archidektErrorResponse(error: unknown): Response {
  if (error instanceof ArchidektError) {
    return Response.json({ error: error.message }, { status: error.status });
  }
  return Response.json({ error: "Unexpected error while talking to Archidekt." }, { status: 500 });
}
