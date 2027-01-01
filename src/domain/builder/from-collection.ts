import { classifyCard } from "@/domain/cards/classifier";
import { detectThemes, THEMES } from "@/domain/cards/themes";
import {
  BUILD_QUOTA_LABELS,
  fillStepsFor,
  maxNonbasicLandSlots,
  quotasForCommander,
  type Bracket,
  type BuildQuotaId,
  type BuildQuotas,
} from "@/domain/builder/quotas";
import type { Card, CardRole, Color, ThemeId } from "@/domain/types";

export type { Bracket } from "@/domain/builder/quotas";

export interface OwnedCopy {
  card: Card;
  quantity: number;
}

/** Which step put a card in the list; the preview groups by it. */
export type BuildSlot =
  | "COMMANDER"
  | "LOCKED"
  | "LAND"
  | "RAMP"
  | "CARD_DRAW"
  | "SPOT_REMOVAL"
  | "BOARD_WIPE"
  | "INTERACTION"
  | "WIN_CONDITION"
  | "SYNERGY";

export const BUILD_SLOT_LABELS: Record<BuildSlot, string> = {
  COMMANDER: "Commander",
  LOCKED: "Locked by you",
  LAND: "Lands",
  RAMP: "Ramp",
  CARD_DRAW: "Card draw",
  SPOT_REMOVAL: "Spot removal",
  BOARD_WIPE: "Board wipes",
  INTERACTION: "Interaction",
  WIN_CONDITION: "Win conditions",
  SYNERGY: "Synergy & best of the rest",
};

export const BUILD_SLOT_ORDER: BuildSlot[] = [
  "COMMANDER",
  "LOCKED",
  "RAMP",
  "CARD_DRAW",
  "SPOT_REMOVAL",
  "BOARD_WIPE",
  "INTERACTION",
  "WIN_CONDITION",
  "SYNERGY",
  "LAND",
];

export interface BuildOptions {
  /** Power level. Default "focused". */
  bracket?: Bracket;
  /** Theme to lean into; null/undefined = every commander theme equally. */
  focusTheme?: ThemeId | null;
  /** Oracle ids that must be in the list (if owned and legal). */
  locked?: string[];
  /** Oracle ids that must never be picked. */
  excluded?: string[];
  /** Basic land cards. Treated as unlimited, so the list always reaches 100. */
  basics?: Card[];
}

export interface BuildCard {
  card: Card;
  quantity: number;
  roles: CardRole[];
  themes: ThemeId[];
  slot: BuildSlot;
  /** Short explanation of why the card is in the list. */
  reason: string;
}

export interface QuotaStatus {
  id: BuildQuotaId;
  label: string;
  want: number;
  have: number;
}

export interface CollectionBuildResult {
  commander: Card;
  cards: BuildCard[];
  totalCards: number;
  quotas: QuotaStatus[];
  gaps: QuotaStatus[];
  bracket: Bracket;
  focusTheme: ThemeId | null;
  /** Nonland mana curve, keyed like the deck charts ("0" … "7+"). */
  curve: Record<string, number>;
  averageManaValue: number;
  gameChangers: number;
}

export interface SwapSuggestion {
  card: Card;
  reason: string;
}

interface PoolItem {
  card: Card;
  owned: number;
  roles: CardRole[];
  themes: ThemeId[];
  isLand: boolean;
  isBasic: boolean;
}

interface Ctx {
  identity: Set<Color>;
  commanderId: string;
  commanderThemes: Set<ThemeId>;
  commanderIsStax: boolean;
  focusTheme: ThemeId | null;
  bracket: Bracket;
  quotas: BuildQuotas;
  curveTargets: Record<string, number>;
  picked: Map<string, BuildCard>;
  /** Snapshot of the picked list, refreshed before each pick (see snapshot()). */
  curveNow: Record<string, number>;
  gameChangersNow: number;
}

const COLORS: Color[] = ["W", "U", "B", "R", "G"];
const MAX_FOCUSED_GAME_CHANGERS = 3;

const BASIC_NAME: Record<Color, string> = {
  W: "plains",
  U: "island",
  B: "swamp",
  R: "mountain",
  G: "forest",
};

const THEME_LABEL = new Map(THEMES.map((theme) => [theme.id, theme.label]));

const ROLE_REASON: Partial<Record<CardRole, string>> = {
  RAMP: "Ramp",
  CARD_DRAW: "Draws cards",
  SPOT_REMOVAL: "Removal",
  BOARD_WIPE: "Board wipe",
  COUNTERSPELL: "Counterspell",
  PROTECTION: "Protection",
  WIN_CONDITION: "Win condition",
  TUTOR: "Tutor",
  VALUE_ENGINE: "Value engine",
  RECURSION: "Recursion",
};

/** Share of the nonland slots per curve bucket. Scaled to the real slot count. */
const CURVE_SHAPE: Record<string, number> = { "0": 2, "1": 7, "2": 14, "3": 13, "4": 10, "5": 7, "6": 4, "7+": 1 };

const PREFERRED_LANDS = new Set([
  "command tower",
  "exotic orchard",
  "path of ancestry",
  "city of brass",
  "mana confluence",
  "reflecting pool",
  "forbidden orchard",
  "reliquary tower",
  "bojuka bog",
  "strip mine",
  "ancient tomb",
  "field of the dead",
  "cabaretti courtyard",
  "evolving wilds",
  "terramorphic expanse",
  "fabled passage",
  "prismatic vista",
]);

/**
 * Assemble a Commander deck from owned cards for the chosen commander.
 *
 * Order: commander → locked cards → nonbasic lands → role quotas (ramp, draw,
 * removal, …) → interaction → synergy → basics split by colour pips. Every
 * pick uses one score: popularity (EDHREC rank), commander themes, mana-curve
 * fit and power level.
 */
export function buildDeckFromCollection(
  commander: Card,
  owned: OwnedCopy[],
  options: BuildOptions = {},
): CollectionBuildResult {
  const { ctx, pool } = prepare(commander, owned, options);
  const { picked, quotas } = ctx;

  add(picked, commander, 1, meta(commander), "COMMANDER", "Commander");

  for (const id of new Set(options.locked ?? [])) {
    const item = pool.find((entry) => entry.card.oracleId === id);
    if (item) tryAdd(ctx, item, 1, "LOCKED", "Locked by you");
  }

  fillNonbasicLands(ctx, pool);
  for (const step of fillStepsFor(quotas)) {
    fillRole(ctx, pool, step.role, step.want, step.id as BuildSlot);
  }
  fillInteraction(ctx, pool);

  // Spells stop where the remaining land slots begin.
  const spellLimit = () => quotas.deckSize - Math.max(0, quotas.lands - countLands(picked, ctx.commanderId));
  fillSynergy(ctx, pool, spellLimit);
  fillBasics(ctx, pool, quotas.lands - countLands(picked, ctx.commanderId));
  padToSize(ctx, pool);

  const cards = [...picked.values()].sort((a, b) => {
    if (a.card.oracleId === commander.oracleId) return -1;
    if (b.card.oracleId === commander.oracleId) return 1;
    return a.card.name.localeCompare(b.card.name, undefined, { sensitivity: "base" });
  });

  const status = measureQuotas(cards, commander.oracleId, quotas);
  const { curve, averageManaValue } = measureCurve(cards, commander.oracleId);
  return {
    commander,
    cards,
    totalCards: countCards(picked),
    quotas: status,
    gaps: status.filter((q) => q.have < q.want),
    bracket: ctx.bracket,
    focusTheme: ctx.focusTheme,
    curve,
    averageManaValue,
    gameChangers: countGameChangers(picked, commander.oracleId),
  };
}

/**
 * Best owned cards that could replace `oracleId` in a built list: same slot
 * (or role), not already picked, scored like the builder scores them.
 */
export function suggestSwaps(
  result: CollectionBuildResult,
  oracleId: string,
  owned: OwnedCopy[],
  options: BuildOptions = {},
  limit = 3,
): SwapSuggestion[] {
  const target = result.cards.find((entry) => entry.card.oracleId === oracleId);
  if (!target || target.slot === "COMMANDER") return [];

  const { ctx, pool } = prepare(result.commander, owned, options);
  for (const entry of result.cards) {
    if (entry.card.oracleId === oracleId) continue;
    ctx.picked.set(entry.card.oracleId, { ...entry });
  }

  snapshot(ctx);
  const pickedIds = new Set(result.cards.map((entry) => entry.card.oracleId));
  const candidates = pool.filter((item) => !pickedIds.has(item.card.oracleId) && !item.isBasic);

  if (target.slot === "LAND" || target.roles.includes("LAND")) {
    return candidates
      .filter((item) => item.isLand)
      .sort((a, b) => landScore(b, ctx.identity) - landScore(a, ctx.identity))
      .slice(0, limit)
      .map((item) => ({ card: item.card, reason: landReason(item, ctx.identity) }));
  }

  const slotRole = SLOT_ROLE[target.slot];
  const sharesRole = (item: PoolItem) =>
    slotRole ? item.roles.includes(slotRole) : item.roles.some((role) => target.roles.includes(role));
  const sharesTheme = (item: PoolItem) => item.themes.some((theme) => target.themes.includes(theme));

  return candidates
    .filter((item) => !item.isLand && allowed(item, ctx) && (sharesRole(item) || (!slotRole && sharesTheme(item))))
    .map((item) => ({ item, score: scoreCard(item, ctx, slotRole ? "role" : "synergy") }))
    .sort((a, b) => b.score - a.score)
    .slice(0, limit)
    .map(({ item }) => ({
      card: item.card,
      reason: spellReason(item, ctx, slotRole ? (ROLE_REASON[slotRole] ?? null) : null),
    }));
}

/** Commander themes the user can focus on, with display labels. */
export function themeOptionsFor(commander: Card): { id: ThemeId; label: string }[] {
  return detectThemes(commander).map((id) => ({ id, label: THEME_LABEL.get(id) ?? id }));
}

/**
 * Legendary creatures, plus cards that say they can be your commander (some
 * planeswalkers). Only the front face counts; cards banned in Commander do not.
 */
export function isCommanderCandidate(card: Card): boolean {
  if (card.legalities.commander === "banned") return false;
  const front = card.typeLine.split("//")[0].toLowerCase();
  if (front.includes("legendary") && front.includes("creature")) return true;
  return /can be your commander/i.test(card.oracleText);
}

const SLOT_ROLE: Partial<Record<BuildSlot, CardRole>> = {
  RAMP: "RAMP",
  CARD_DRAW: "CARD_DRAW",
  SPOT_REMOVAL: "SPOT_REMOVAL",
  BOARD_WIPE: "BOARD_WIPE",
  WIN_CONDITION: "WIN_CONDITION",
};

function prepare(commander: Card, owned: OwnedCopy[], options: BuildOptions): { ctx: Ctx; pool: PoolItem[] } {
  const bracket = options.bracket ?? "focused";
  const quotas = quotasForCommander(commander, bracket);
  const identity = new Set(commander.colorIdentity);
  const commanderMeta = meta(commander);
  const excluded = new Set(options.excluded ?? []);

  const pool: PoolItem[] = [];
  const byId = new Map<string, PoolItem>();
  for (const { card, quantity } of owned) {
    if (quantity <= 0) continue;
    if (card.oracleId === commander.oracleId) continue;
    if (excluded.has(card.oracleId)) continue;
    if (!isLegal(card, identity)) continue;
    const item: PoolItem = {
      card,
      owned: quantity,
      ...meta(card),
      isLand: card.typeLine.toLowerCase().includes("land"),
      isBasic: isBasicLand(card),
    };
    pool.push(item);
    byId.set(card.oracleId, item);
  }

  // Basics are free to add: make them unlimited, keeping an owned printing if there is one.
  for (const basic of options.basics ?? []) {
    if (!isLegal(basic, identity)) continue;
    const existing = byId.get(basic.oracleId);
    if (existing) {
      existing.owned = Number.POSITIVE_INFINITY;
      continue;
    }
    const item: PoolItem = {
      card: basic,
      owned: Number.POSITIVE_INFINITY,
      ...meta(basic),
      isLand: true,
      isBasic: true,
    };
    pool.push(item);
    byId.set(basic.oracleId, item);
  }

  const nonlandSlots = Math.max(1, quotas.deckSize - 1 - quotas.lands);
  const shapeTotal = Object.values(CURVE_SHAPE).reduce((sum, value) => sum + value, 0);
  const curveTargets: Record<string, number> = {};
  for (const [bucket, share] of Object.entries(CURVE_SHAPE)) {
    curveTargets[bucket] = Math.max(1, Math.round((share / shapeTotal) * nonlandSlots));
  }

  return {
    pool,
    ctx: {
      identity,
      commanderId: commander.oracleId,
      commanderThemes: new Set(commanderMeta.themes),
      commanderIsStax: commanderMeta.roles.includes("STAX"),
      focusTheme: options.focusTheme ?? null,
      bracket,
      quotas,
      curveTargets,
      picked: new Map(),
      curveNow: {},
      gameChangersNow: 0,
    },
  };
}

function fillNonbasicLands(ctx: Ctx, pool: PoolItem[]): void {
  const cap = maxNonbasicLandSlots(ctx.identity.size, ctx.quotas.lands);
  const already = [...ctx.picked.values()].filter(
    (entry) => entry.card.oracleId !== ctx.commanderId && isLandCard(entry.card),
  ).length;

  const nonbasics = pool
    .filter((item) => item.isLand && !item.isBasic)
    .sort((a, b) => landScore(b, ctx.identity) - landScore(a, ctx.identity));

  let taken = already;
  for (const item of nonbasics) {
    if (taken >= cap || countLands(ctx.picked, ctx.commanderId) >= ctx.quotas.lands) break;
    if (tryAdd(ctx, item, 1, "LAND", landReason(item, ctx.identity)) > 0) taken += 1;
  }
}

function fillRole(ctx: Ctx, pool: PoolItem[], role: CardRole, want: number, slot: BuildSlot): void {
  while (countRole(ctx.picked, role, ctx.commanderId) < want && countCards(ctx.picked) < ctx.quotas.deckSize) {
    const next = best(
      ctx,
      pool,
      (item) => !item.isLand && item.roles.includes(role),
      (item) => scoreCard(item, ctx, "role"),
    );
    if (!next) break;
    tryAdd(ctx, next, 1, slot, spellReason(next, ctx, ROLE_REASON[role] ?? null));
  }
}

function fillInteraction(ctx: Ctx, pool: PoolItem[]): void {
  while (
    countInteraction(ctx.picked, ctx.commanderId) < ctx.quotas.interaction &&
    countCards(ctx.picked) < ctx.quotas.deckSize
  ) {
    const next = best(
      ctx,
      pool,
      (item) => !item.isLand && (item.roles.includes("COUNTERSPELL") || item.roles.includes("PROTECTION")),
      (item) => scoreCard(item, ctx, "role"),
    );
    if (!next) break;
    const label = next.roles.includes("COUNTERSPELL") ? "Counterspell" : "Protection";
    tryAdd(ctx, next, 1, "INTERACTION", spellReason(next, ctx, label));
  }
}

function fillSynergy(ctx: Ctx, pool: PoolItem[], limit: () => number): void {
  while (countCards(ctx.picked) < limit()) {
    const next = best(
      ctx,
      pool,
      (item) => !item.isLand,
      (item) => scoreCard(item, ctx, "synergy"),
    );
    if (!next) break;
    tryAdd(ctx, next, 1, "SYNERGY", spellReason(next, ctx, null));
  }
}

/** Basics split by the colour pips of the chosen spells (largest remainder). */
function fillBasics(ctx: Ctx, pool: PoolItem[], need: number): void {
  if (need <= 0) return;
  const colors = COLORS.filter((c) => ctx.identity.has(c));

  if (colors.length === 0) {
    const wastes = pool.find((item) => item.isBasic && /wastes/i.test(item.card.name));
    if (wastes) tryAdd(ctx, wastes, need, "LAND", "Basic land");
    return;
  }

  const available = colors.filter((color) => findBasic(pool, color));
  if (available.length === 0) return;

  const pips = countPips(ctx.picked, ctx.identity);
  const weights = available.map((color) => Math.max(pips[color], 0.25));
  const totalWeight = weights.reduce((sum, w) => sum + w, 0);
  const exact = weights.map((w) => (w / totalWeight) * need);
  const counts = exact.map(Math.floor);
  let left = need - counts.reduce((sum, n) => sum + n, 0);
  const order = exact
    .map((value, index) => ({ index, rest: value - Math.floor(value) }))
    .sort((a, b) => b.rest - a.rest);
  for (const { index } of order) {
    if (left <= 0) break;
    counts[index] += 1;
    left -= 1;
  }

  const totalPips = colors.reduce((sum, c) => sum + pips[c], 0);
  available.forEach((color, index) => {
    const basic = findBasic(pool, color);
    if (!basic || counts[index] <= 0) return;
    const share = totalPips > 0 ? Math.round((pips[color] / totalPips) * 100) : 0;
    const reason = totalPips > 0 ? `Basic · ${share}% of your coloured pips are ${color}` : "Basic land";
    tryAdd(ctx, basic, counts[index], "LAND", reason);
  });

  // Owned basics can run out; top up with any other basic in the colours.
  let still = ctx.quotas.lands - countLands(ctx.picked, ctx.commanderId);
  for (const color of available) {
    if (still <= 0) break;
    const basic = findBasic(pool, color);
    if (basic) still -= tryAdd(ctx, basic, still, "LAND", "Basic land");
  }
}

function padToSize(ctx: Ctx, pool: PoolItem[]): void {
  const deckSize = ctx.quotas.deckSize;
  // Any spells left first, then extra basics, then whatever lands remain.
  fillSynergy(ctx, pool, () => deckSize);
  while (countCards(ctx.picked) < deckSize) {
    const basic = best(ctx, pool, (item) => item.isBasic, (item) => landScore(item, ctx.identity));
    if (basic) {
      tryAdd(ctx, basic, deckSize - countCards(ctx.picked), "LAND", "Basic land · fills the last slots");
      continue;
    }
    const land = best(ctx, pool, (item) => item.isLand, (item) => landScore(item, ctx.identity));
    if (!land) break;
    tryAdd(ctx, land, 1, "LAND", landReason(land, ctx.identity));
  }
}

// --- scoring ---------------------------------------------------------------

/** 0–30 from EDHREC rank: #1 → 30, #1000 → 12, #100000 → 0. Unknown → 6. */
export function qualityScore(card: Card): number {
  const rank = card.edhrecRank;
  if (typeof rank !== "number" || rank <= 0) return 6;
  return Math.max(0, Math.min(30, 30 - 6 * Math.log10(rank)));
}

function scoreCard(item: PoolItem, ctx: Ctx, mode: "role" | "synergy"): number {
  const mv = item.card.manaValue;
  let score = qualityScore(item.card);
  score += themeScore(item.themes, ctx);
  score += curveScore(mv, ctx);
  if (mode === "role") score += Math.max(0, 4 - mv) * 3;
  // Grows with cost: MV 4 −2.5, MV 5 −7, MV 6 −13, MV 7 −20.
  score -= Math.max(0, mv - 3) ** 1.5 * 2.5;
  if (item.roles.includes("VALUE_ENGINE")) score += 4;
  if (item.roles.includes("STAX") && !ctx.commanderIsStax) score -= 18;

  if (ctx.bracket === "casual") {
    if (item.roles.includes("TUTOR")) score -= 10;
    if (item.roles.includes("STAX")) score -= 12;
  } else if (ctx.bracket === "optimized") {
    if (item.card.gameChanger) score += 12;
    if (item.roles.includes("TUTOR")) score += 6;
  }
  return score;
}

function themeScore(themes: ThemeId[], ctx: Ctx): number {
  let score = 0;
  for (const theme of themes) {
    if (ctx.focusTheme) {
      if (theme === ctx.focusTheme) score += 35;
      else if (ctx.commanderThemes.has(theme)) score += 15;
    } else if (ctx.commanderThemes.has(theme)) {
      score += 28;
    }
  }
  return score;
}

/**
 * Mild tiebreaker toward the target curve: +3 while a bucket has room, down to −8
 * once it is full. Kept small so themes and card quality still decide.
 */
function curveScore(manaValue: number, ctx: Ctx): number {
  const bucket = curveBucket(manaValue);
  const have = ctx.curveNow[bucket] ?? 0;
  const target = ctx.curveTargets[bucket] ?? 1;
  return have < target ? 3 : -Math.min(8, have - target + 1);
}

/** Bracket limits on Game Changers. */
function allowed(item: PoolItem, ctx: Ctx): boolean {
  if (!item.card.gameChanger) return true;
  if (ctx.bracket === "casual") return false;
  if (ctx.bracket === "focused") {
    return ctx.gameChangersNow < MAX_FOCUSED_GAME_CHANGERS;
  }
  return true;
}

function landScore(item: PoolItem, identity: Set<Color>): number {
  if (item.isBasic) return 1;
  let score = 4;
  const produced = item.card.producedMana.filter((c) => c !== "C");
  const useful = produced.filter((c) => identity.has(c as Color));
  score += useful.length * 10;
  if (identity.size > 1 && useful.length >= 2) score += 14;
  if (item.card.colorIdentity.length === 0) score += 6;
  if (PREFERRED_LANDS.has(normalizeName(item.card.name))) score += 22;
  if ((item.card.oracleText ?? "").length > 50) score += 5;
  score += qualityScore(item.card) / 3;
  return score;
}

// --- reasons ---------------------------------------------------------------

function rankText(card: Card): string | null {
  const rank = card.edhrecRank;
  if (typeof rank !== "number") return null;
  if (rank <= 100) return "top 100 on EDHREC";
  if (rank <= 1000) return "top 1000 on EDHREC";
  if (rank <= 5000) return "widely played";
  return null;
}

function spellReason(item: PoolItem, ctx: Ctx, roleLabel: string | null): string {
  const parts: string[] = [];
  const matched = item.themes.filter(
    (theme) => theme === ctx.focusTheme || ctx.commanderThemes.has(theme),
  );
  if (roleLabel) parts.push(roleLabel);
  if (matched.length > 0) {
    parts.push(`fits ${matched.map((t) => THEME_LABEL.get(t) ?? t).join(", ")}`);
  } else if (!roleLabel) {
    const role = item.roles.map((r) => ROLE_REASON[r]).find(Boolean);
    parts.push(role ?? "Best remaining card");
  }
  parts.push(`${item.card.manaValue} MV`);
  const rank = rankText(item.card);
  if (rank) parts.push(rank);
  if (item.card.gameChanger) parts.push("Game Changer");
  const text = parts.join(" · ");
  return text.charAt(0).toUpperCase() + text.slice(1);
}

function landReason(item: PoolItem, identity: Set<Color>): string {
  const makes = [...new Set(item.card.producedMana.filter((c) => identity.has(c as Color)))];
  if (makes.length >= 2) return `Land · makes ${makes.join("/")}`;
  if (PREFERRED_LANDS.has(normalizeName(item.card.name))) return "Land · format staple";
  if (makes.length === 1) return `Land · makes ${makes[0]}`;
  return "Utility land";
}

// --- bookkeeping -----------------------------------------------------------

function best(
  ctx: Ctx,
  pool: PoolItem[],
  eligible: (item: PoolItem) => boolean,
  score: (item: PoolItem) => number,
): PoolItem | null {
  snapshot(ctx);
  let winner: PoolItem | null = null;
  let top = -Infinity;
  for (const item of pool) {
    if (!eligible(item)) continue;
    if (remainingCopies(ctx.picked, item) <= 0) continue;
    if (!allowed(item, ctx)) continue;
    const value = score(item);
    if (value > top) {
      top = value;
      winner = item;
    }
  }
  return winner;
}

function tryAdd(ctx: Ctx, item: PoolItem, want: number, slot: BuildSlot, reason: string): number {
  const take = Math.min(want, remainingCopies(ctx.picked, item));
  if (take <= 0) return 0;
  add(ctx.picked, item.card, take, item, slot, reason);
  return take;
}

function add(
  picked: Map<string, BuildCard>,
  card: Card,
  quantity: number,
  info: { roles: CardRole[]; themes: ThemeId[] },
  slot: BuildSlot,
  reason: string,
): void {
  const existing = picked.get(card.oracleId);
  if (existing) existing.quantity += quantity;
  else picked.set(card.oracleId, { card, quantity, roles: info.roles, themes: info.themes, slot, reason });
}

function remainingCopies(picked: Map<string, BuildCard>, item: PoolItem): number {
  const used = picked.get(item.card.oracleId)?.quantity ?? 0;
  if (item.isBasic) return Math.max(0, item.owned - used);
  if (used > 0) return 0;
  return item.owned > 0 ? 1 : 0;
}

function countCards(picked: Map<string, BuildCard>): number {
  let total = 0;
  for (const entry of picked.values()) total += entry.quantity;
  return total;
}

function isLandCard(card: Card): boolean {
  return card.typeLine.toLowerCase().includes("land");
}

function countLands(picked: Map<string, BuildCard>, commanderId: string): number {
  let total = 0;
  for (const entry of picked.values()) {
    if (entry.card.oracleId === commanderId) continue;
    if (entry.roles.includes("LAND") || isLandCard(entry.card)) total += entry.quantity;
  }
  return total;
}

function countRole(picked: Map<string, BuildCard>, role: CardRole, commanderId: string): number {
  let total = 0;
  for (const entry of picked.values()) {
    if (entry.card.oracleId === commanderId) continue;
    if (entry.roles.includes(role)) total += entry.quantity;
  }
  return total;
}

function countInteraction(picked: Map<string, BuildCard>, commanderId: string): number {
  let total = 0;
  for (const entry of picked.values()) {
    if (entry.card.oracleId === commanderId) continue;
    if (entry.roles.includes("LAND")) continue;
    if (entry.roles.includes("COUNTERSPELL") || entry.roles.includes("PROTECTION")) total += entry.quantity;
  }
  return total;
}

function countGameChangers(picked: Map<string, BuildCard>, commanderId: string): number {
  let total = 0;
  for (const entry of picked.values()) {
    if (entry.card.oracleId !== commanderId && entry.card.gameChanger) total += 1;
  }
  return total;
}

function curveBucket(manaValue: number): string {
  const mv = Math.max(0, Math.floor(manaValue));
  return mv >= 7 ? "7+" : String(mv);
}

/** Curve and Game Changer counts of the current list, so scoring stays O(pool) per pick. */
function snapshot(ctx: Ctx): void {
  const curve: Record<string, number> = {};
  for (const entry of ctx.picked.values()) {
    if (entry.card.oracleId === ctx.commanderId || isLandCard(entry.card)) continue;
    const bucket = curveBucket(entry.card.manaValue);
    curve[bucket] = (curve[bucket] ?? 0) + entry.quantity;
  }
  ctx.curveNow = curve;
  ctx.gameChangersNow = countGameChangers(ctx.picked, ctx.commanderId);
}

/** Coloured pips in the chosen spells; hybrid counts half per colour. */
function countPips(picked: Map<string, BuildCard>, identity: Set<Color>): Record<Color, number> {
  const pips: Record<Color, number> = { W: 0, U: 0, B: 0, R: 0, G: 0 };
  for (const entry of picked.values()) {
    if (isLandCard(entry.card)) continue;
    for (const match of (entry.card.manaCost ?? "").matchAll(/\{([^}]+)\}/g)) {
      const colors = match[1]
        .toUpperCase()
        .split("/")
        .filter((part): part is Color => COLORS.includes(part as Color) && identity.has(part as Color));
      for (const color of colors) pips[color] += entry.quantity / colors.length;
    }
  }
  return pips;
}

function measureCurve(
  cards: BuildCard[],
  commanderId: string,
): { curve: Record<string, number>; averageManaValue: number } {
  const curve: Record<string, number> = { "0": 0, "1": 0, "2": 0, "3": 0, "4": 0, "5": 0, "6": 0, "7+": 0 };
  let sum = 0;
  let count = 0;
  for (const entry of cards) {
    if (entry.card.oracleId === commanderId || isLandCard(entry.card)) continue;
    curve[curveBucket(entry.card.manaValue)] += entry.quantity;
    sum += entry.card.manaValue * entry.quantity;
    count += entry.quantity;
  }
  return { curve, averageManaValue: count > 0 ? Math.round((sum / count) * 100) / 100 : 0 };
}

function measureQuotas(cards: BuildCard[], commanderId: string, quotas: BuildQuotas): QuotaStatus[] {
  const rest = cards.filter((entry) => entry.card.oracleId !== commanderId);
  const sum = (filter: (entry: BuildCard) => boolean) =>
    rest.filter(filter).reduce((total, entry) => total + entry.quantity, 0);

  const have: Record<BuildQuotaId, number> = {
    LAND: sum((e) => e.roles.includes("LAND") || isLandCard(e.card)),
    RAMP: sum((e) => e.roles.includes("RAMP")),
    CARD_DRAW: sum((e) => e.roles.includes("CARD_DRAW")),
    SPOT_REMOVAL: sum((e) => e.roles.includes("SPOT_REMOVAL")),
    BOARD_WIPE: sum((e) => e.roles.includes("BOARD_WIPE")),
    INTERACTION: sum(
      (e) => !e.roles.includes("LAND") && (e.roles.includes("COUNTERSPELL") || e.roles.includes("PROTECTION")),
    ),
    WIN_CONDITION: sum((e) => e.roles.includes("WIN_CONDITION")),
  };

  const wants: Record<BuildQuotaId, number> = {
    LAND: quotas.lands,
    RAMP: quotas.ramp,
    CARD_DRAW: quotas.cardDraw,
    SPOT_REMOVAL: quotas.spotRemoval,
    BOARD_WIPE: quotas.boardWipes,
    INTERACTION: quotas.interaction,
    WIN_CONDITION: quotas.winConditions,
  };

  return (Object.keys(wants) as BuildQuotaId[]).map((id) => ({
    id,
    label: BUILD_QUOTA_LABELS[id],
    want: wants[id],
    have: have[id],
  }));
}

function findBasic(pool: PoolItem[], color: Color): PoolItem | undefined {
  const needle = BASIC_NAME[color];
  const usable = (item: PoolItem) => item.isBasic && item.owned > 0 && normalizeName(item.card.name).includes(needle);
  return (
    pool.find((item) => usable(item) && !/snow-covered/.test(normalizeName(item.card.name))) ??
    pool.find(usable)
  );
}

function isBasicLand(card: Card): boolean {
  const type = card.typeLine.toLowerCase();
  if (/\bbasic\b/.test(type)) return true;
  const name = normalizeName(card.name);
  return (
    name === "plains" ||
    name === "island" ||
    name === "swamp" ||
    name === "mountain" ||
    name === "forest" ||
    name === "wastes" ||
    name.startsWith("snow-covered ")
  );
}

function isLegal(card: Card, identity: Set<Color>): boolean {
  return card.colorIdentity.every((c) => identity.has(c));
}

/** Roles and themes per card object; rebuilds after lock/cut/swap reuse them. */
const metaCache = new WeakMap<Card, { roles: CardRole[]; themes: ThemeId[] }>();

function meta(card: Card): { roles: CardRole[]; themes: ThemeId[] } {
  let cached = metaCache.get(card);
  if (!cached) {
    cached = { roles: classifyCard(card), themes: detectThemes(card) };
    metaCache.set(card, cached);
  }
  return cached;
}

function normalizeName(name: string): string {
  return name.toLowerCase().replace(/\s+/g, " ").trim();
}
