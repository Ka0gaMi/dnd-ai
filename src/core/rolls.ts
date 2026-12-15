import { EventEmitter } from 'node:events';
import { maskFlat, maskedExpr, maskedGroups, playerKeySalt, scrubPurpose } from '../combat/log-view.js';
import type { Db } from '../db/connection.js';
import { bus } from './bus.js';
import {
  advanceTime,
  setCalendar,
  type CalendarSet,
  type NowState,
  type SetCalendarInput,
  type TimeChange,
} from './calendar.js';
import { getCampaign, logEvent, pcRow, type RollRecord } from './campaign.js';
import {
  rechargeDailyItems,
  rest,
  spendFeatureResource,
  spendInspiration,
  type RestInput,
  type RestResult,
  type RestRollRequest,
  type RestRollSource,
} from './character.js';
import { maskItemKeys, type RollBoost } from '../combat/homebrew.js';
import { playerPurpose } from '../combat/player-view.js';
import { fightColumns, type FightColumns, type FightRollType } from '../combat/roll-record.js';
import {
  applyRollOverride,
  expressionDice,
  rollDice,
  withoutLuckPool,
  type Advantage,
  type RollDetail,
  type RollType,
} from './dice.js';
import { getSettings, luckBiasFor } from './settings.js';

export type RollSource = 'player' | 'auto' | 'override';

/** The combat step a player-clicked die belongs to, as the engine asks for it step by step. */
export type RollStep = 'attack' | 'damage' | 'save' | 'check' | 'initiative' | 'death_save';

/** What the card and the DM's tool result need to place a combat roll: which fight, step and tokens. */
export interface RollContext {
  /** Null for a roll made outside a fight, e.g. a death save between encounters. */
  encounter_id: number | null;
  tool: string;
  step: RollStep;
  /** The combatant rolling, or the character when there is no encounter. */
  actor_id: number;
  target_id?: number;
}

/** One line of where a d20 modifier came from, for the player's own card. */
export interface ModifierPart {
  label: string;
  value: number;
}

/** The homebrew boosts a pending roll offers and the ones chosen, carried in its context payload. */
export interface PendingRollBoosts {
  boosts_available?: RollBoost[];
  boosts_chosen?: string[];
  /** Whose sheet the chosen boosts are spent from when the roll resolves. */
  boosts_character_id?: number;
  /** Where a sheet-composed flat modifier came from, in the order the sheet added it. */
  modifier_parts?: ModifierPart[];
  /** Why the dice are what they are, e.g. a spell's scaling and a critical's doubling. */
  dice_notes?: string[];
}

/** What is stored in context_json: the combat step when there is one, the boosts either way, and every advantage source. */
type StoredContext = Partial<RollContext> &
  PendingRollBoosts & {
    /** Every source behind the stored `advantage`, so a later boost re-nets the whole list instead of one enum. */
    advantage_sources?: Advantage[];
    /** RollInput.reroll_ones, kept so the card the player clicks gets the same reroll. */
    reroll_ones?: string;
    /** RollInput.hidden_bonus: DM-only, never in the player's copy of the context. */
    hidden_bonus?: number;
  };

export interface PendingRollRow {
  id: number;
  campaign_id: number;
  expr: string;
  purpose: string;
  dc: number | null;
  roll_type: RollType;
  advantage: Advantage;
  created_at: string;
  resolved_at: string | null;
  result_json: string | null;
  source: RollSource | null;
  /** The roll the cheat-mode player was shown before deciding; resolving uses it instead of rolling again. */
  preview_json: string | null;
  /** The combat step this roll belongs to, or null for a free-standing roll. */
  context_json: string | null;
}

export interface RollInput {
  expr: string;
  purpose: string;
  dc?: number;
  campaign_id?: number;
  advantage?: Advantage;
  roll_type?: RollType;
  roller?: 'player' | 'dm';
  /** Whose roll this is; absent means the player character, as it does everywhere else. */
  character_id?: number;
  context?: RollContext;
  /** The homebrew clauses this roll could be boosted with; the card offers them before it is rolled. */
  boosts_available?: RollBoost[];
  /** Where a sheet-composed flat modifier came from; the player's card shows it. */
  modifier_parts?: ModifierPart[];
  /** Why the dice are what they are, shown beside the expression on the player's card. */
  dice_notes?: string[];
  /** Every source behind `advantage`, kept so a later boost re-nets the list rather than the single enum. */
  advantage_sources?: Advantage[];
  /** A DM roll behind the screen: logged for the DM as a secret_roll event, never shown to the player. */
  hidden?: boolean;
  /** The trait that rerolls a natural 1 on this d20 and keeps the new roll: Halfling Luck. */
  reroll_ones?: string;
  /** The +N unidentified gear puts on this roll: rolled in full, shown to the player as "+?". */
  hidden_bonus?: number;
}

export interface RollOverride {
  /** One value per die the expression rolls, in written order: what cheat mode edits. */
  dice?: number[];
  /** Kept for the older shape: a single d20's face. */
  natural?: number;
  /** Kept for the older shape; the total is not editable on its own. */
  total?: number;
}

/** Cheat mode sets dice, never sums: this turns whatever the caller sent into the dice it means. */
function overrideDice(expr: string, override: RollOverride): number[] {
  const sides = expressionDice(expr);
  if (!sides) throw new RollError(`The dice of "${expr}" cannot be edited.`, 400);
  const wanted = override.dice ?? (override.natural === undefined ? null : [override.natural]);
  if (!wanted) {
    throw new RollError('A roll is edited by its dice, not by its total: send dice, one value per die.', 400);
  }
  if (wanted.length !== sides.length) {
    throw new RollError(`This roll has ${sides.length} dice; send one value for each.`, 400);
  }
  wanted.forEach((value, index) => {
    const faces = sides[index]!;
    if (!Number.isInteger(value) || value < 1 || value > faces) {
      throw new RollError(`A d${faces} shows 1 to ${faces}, not ${value}.`, 400);
    }
  });
  return wanted;
}

/** Carries the HTTP status the resolve route answers with. */
export class RollError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
  }
}

/** Advantage and Disadvantage never stack: one of each cancels, however many sources there are. */
export function netAdvantage(sources: Advantage[]): Advantage {
  const up = sources.includes('advantage');
  const down = sources.includes('disadvantage');
  return up && down ? 'none' : up ? 'advantage' : down ? 'disadvantage' : 'none';
}

/** Wakes the tool call blocking on a pending roll the moment the player resolves it. */
const waiters = new EventEmitter();

const nowIso = (): string => new Date().toISOString();

function parseResult(json: string | null): { roll?: RollRecord } | null {
  if (!json) return null;
  try {
    return JSON.parse(json) as { roll?: RollRecord };
  } catch {
    return null;
  }
}

function parseContext(json: string | null): StoredContext | null {
  if (!json) return null;
  try {
    return JSON.parse(json) as StoredContext;
  } catch {
    return null;
  }
}

/** The boosts on offer for this roll and the ones already chosen, for the card and the DM's reply. */
export function rollBoosts(
  row: PendingRollRow,
): Required<Pick<PendingRollBoosts, 'boosts_available' | 'boosts_chosen'>> &
  Pick<PendingRollBoosts, 'modifier_parts' | 'dice_notes'> {
  const context = parseContext(row.context_json);
  return {
    boosts_available: context?.boosts_available ?? [],
    boosts_chosen: context?.boosts_chosen ?? [],
    ...(context?.modifier_parts?.length ? { modifier_parts: context.modifier_parts } : {}),
    ...(context?.dice_notes?.length ? { dice_notes: context.dice_notes } : {}),
  };
}

/** Whether the player's window may see the DC or AC a roll is made against: the table's dc_disclosure. */
const dcShown = (db: Db, campaignId: number): boolean => getSettings(db, campaignId).dc_disclosure === 'shown';

/** A roll as the player's window may read it: the DC is taken out, and cut from the purpose, unless the table shows it. */
function forPlayer<T extends { dc: number | null; purpose?: string }>(db: Db, campaignId: number, roll: T): T {
  if (dcShown(db, campaignId)) return roll;
  return roll.purpose === undefined ? { ...roll, dc: null } : { ...roll, dc: null, purpose: scrubPurpose(roll.purpose) };
}

/** The +N unidentified gear put on a pending roll, which the player's window reads as "+?". */
const hiddenBonusOf = (row: PendingRollRow): number => parseContext(row.context_json)?.hidden_bonus ?? 0;

/** A rolled result in the player's words: an unidentified item's +N cut from every expression, printout and sum. */
function maskedRoll<T extends RollDetail & { purpose?: string }>(roll: T, hidden: number): T {
  if (!hidden) return roll;
  return {
    ...roll,
    expr: maskedExpr(roll.expr, hidden),
    requested_expr: maskedExpr(roll.requested_expr, hidden),
    output: maskFlat(roll.output, hidden) ?? roll.output,
    groups: maskedGroups(roll.groups, hidden) as RollDetail['groups'],
    ...(roll.purpose === undefined ? {} : { purpose: maskFlat(roll.purpose, hidden) ?? roll.purpose }),
  };
}

/**
 * Whether a previewed roll may say how it went: under cheat mode, or while the table shows DCs. A player
 * previewing only to decide on Heroic Inspiration sees the dice and the total, not success or failure.
 */
const previewOutcomeShown = (db: Db, campaignId: number): boolean =>
  getSettings(db, campaignId).cheat_mode || dcShown(db, campaignId);

/** A previewed roll as the player may read it: masked, without its DC, and without its outcome when that is not theirs to see. */
function previewForPlayer<T extends RollDetail & { purpose?: string }>(db: Db, row: PendingRollRow, detail: T): T {
  const shown = forPlayer(db, row.campaign_id, maskedRoll(detail, hiddenBonusOf(row)));
  return previewOutcomeShown(db, row.campaign_id) ? shown : { ...shown, outcome: null };
}

/**
 * A pending roll as the player's window may read it, the DC gone from its purpose and any previewed dice
 * as well, and an unidentified item's +N shown as "+?". A boost off a magic item carries its counter key in an opaque form.
 */
function pendingForPlayer(db: Db, raw: PendingRollRow): PendingRollRow & { timeout_s: number | null } {
  const salt = playerKeySalt(db, raw.campaign_id);
  const context = parseContext(raw.context_json);
  const hidden = context?.hidden_bonus ?? 0;
  let shownContext: StoredContext | null = null;
  if (context) {
    const { hidden_bonus: _secret, ...rest } = context;
    shownContext = hidden && rest.dice_notes ? { ...rest, dice_notes: rest.dice_notes.map((note) => maskFlat(note, hidden) ?? note) } : rest;
  }
  const preview = storedPreview(raw);
  const row: PendingRollRow & { timeout_s: number | null } = {
    ...raw,
    timeout_s: waitsWithoutLimit(db, raw) ? null : getSettings(db, raw.campaign_id).roll_timeout_s,
    ...(shownContext ? { context_json: JSON.stringify(maskItemKeys(shownContext, salt)) } : {}),
    ...(hidden ? { expr: maskedExpr(raw.expr, hidden), purpose: maskFlat(raw.purpose, hidden) ?? raw.purpose } : {}),
    ...(preview ? { preview_json: JSON.stringify(previewForPlayer(db, raw, preview)) } : {}),
  };
  if (dcShown(db, row.campaign_id)) return row;
  return { ...row, purpose: scrubPurpose(row.purpose), dc: null };
}

/** A card raised in a fight the window runs waits for its answer: no chat host's call is there to time out. */
function waitsWithoutLimit(db: Db, row: PendingRollRow): boolean {
  const encounterId = parseContext(row.context_json)?.encounter_id;
  if (typeof encounterId !== 'number') return false;
  const fight = db.prepare('SELECT driver FROM encounter WHERE id = ?').get(encounterId) as { driver: string } | undefined;
  return fight?.driver === 'window';
}

/** No character named means the player character; a named one is only the PC when their row says so. */
function isPlayerCharacter(db: Db, campaignId: number, characterId?: number): boolean {
  if (characterId === undefined) return true;
  const row = db.prepare('SELECT is_pc FROM character WHERE id = ? AND campaign_id = ?').get(characterId, campaignId) as
    | { is_pc: number }
    | undefined;
  return row?.is_pc === 1;
}

/**
 * The luck dial follows whoever the card was pushed for: outside a fight the context names them, and
 * inside one only the player character is ever asked to click.
 */
function pendingRollLuck(db: Db, row: PendingRollRow): number {
  const context = parseContext(row.context_json);
  const characterId = context && context.encounter_id === null ? context.actor_id : undefined;
  return luckBiasFor(db, row.campaign_id, isPlayerCharacter(db, row.campaign_id, characterId));
}

export function getPendingRoll(db: Db, id: number): PendingRollRow | undefined {
  return db.prepare('SELECT * FROM pending_roll WHERE id = ?').get(id) as PendingRollRow | undefined;
}

/** The rolls still waiting on the player, as their window may read them; timeout_s is null when the card has no time limit. */
export function openPendingRolls(db: Db, campaignId: number): Array<PendingRollRow & { timeout_s: number | null }> {
  return (
    db
      .prepare('SELECT * FROM pending_roll WHERE campaign_id = ? AND resolved_at IS NULL ORDER BY id')
      .all(campaignId) as PendingRollRow[]
  ).map((row) => pendingForPlayer(db, row));
}

/** Writes the roll the player is asked for and pushes it to the companion window. */
export function createPendingRoll(db: Db, input: RollInput & { campaign_id: number }): PendingRollRow {
  getCampaign(db, input.campaign_id);
  const ts = nowIso();
  const purpose = playerPurpose(db, input.campaign_id, input.purpose);
  const id = Number(
    db
      .prepare(
        'INSERT INTO pending_roll (campaign_id, expr, purpose, dc, roll_type, advantage, created_at, context_json) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
      )
      .run(
        input.campaign_id,
        input.expr,
        purpose,
        input.dc ?? null,
        input.roll_type ?? 'other',
        input.advantage ?? 'none',
        ts,
        storedContext(input),
      ).lastInsertRowid,
  );
  const row = getPendingRoll(db, id)!;
  const shown = pendingForPlayer(db, row);
  // An attack is made against the target's AC, which the card's dc carries as it does a DC.
  const against = row.roll_type === 'attack' ? 'AC' : 'DC';
  bus.publish({
    campaign_id: row.campaign_id,
    event_id: null,
    kind: 'pending_roll',
    text: `${shown.purpose}${shown.dc === null ? '' : ` vs ${against} ${shown.dc}`}`,
    ts,
    payload: { ...shown, ...rollBoosts(shown) },
  });
  return row;
}

/** The context column: the combat step, the boosts the clauses offer, the modifier parts, the dice notes and the advantage sources. */
function storedContext(input: RollInput & { campaign_id: number }): string | null {
  const boosts = input.boosts_available ?? [];
  const parts = input.modifier_parts ?? [];
  const notes = input.dice_notes ?? [];
  const sources = (input.advantage_sources ?? []).filter((one) => one !== 'none');
  const hidden = input.hidden_bonus ?? 0;
  if (!input.context && boosts.length === 0 && parts.length === 0 && notes.length === 0 && !input.reroll_ones && !hidden) return null;
  const stored: StoredContext = {
    ...(input.context ?? {}),
    ...(boosts.length ? { boosts_available: boosts } : {}),
    ...(boosts.length && input.character_id !== undefined ? { boosts_character_id: input.character_id } : {}),
    ...(parts.length ? { modifier_parts: parts } : {}),
    ...(notes.length ? { dice_notes: notes } : {}),
    ...(sources.length ? { advantage_sources: sources } : {}),
    ...(input.reroll_ones ? { reroll_ones: input.reroll_ones } : {}),
    ...(hidden ? { hidden_bonus: hidden } : {}),
  };
  return JSON.stringify(stored);
}

const signed = (value: number): string => (value < 0 ? String(value) : `+${value}`);

/**
 * The advantage sources behind a pending roll: the stored list, or the single netted enum for a row
 * written before lists were kept. A Disadvantage an earlier cancellation removed cannot come back here.
 */
function storedAdvantageSources(context: StoredContext | null, row: PendingRollRow): Advantage[] {
  const stored = context?.advantage_sources;
  if (stored !== undefined) return stored;
  return row.advantage === 'none' ? [] : [row.advantage];
}

/**
 * A boost the player chose before rolling: the roll is recomputed with it and the choice recorded. The
 * use is not spent here - it is spent when the roll resolves, so a card left open costs nothing.
 */
export function applyRollBoost(db: Db, id: number, boostId: string): PendingRollRow & PendingRollBoosts {
  const row = getPendingRoll(db, id);
  if (!row) throw new RollError(`No pending roll with id ${id}.`, 404);
  if (row.resolved_at) throw new RollError(`Pending roll ${id} was already resolved.`, 409);
  if (row.preview_json) throw new RollError('The dice are already on the table; a boost is chosen before the roll.', 409);
  const context = parseContext(row.context_json) ?? {};
  // The player's card names a magic item's boost by its opaque key, so either form is taken.
  const salt = playerKeySalt(db, row.campaign_id);
  const boost = (context.boosts_available ?? []).find((one) => one.id === boostId || maskItemKeys(one.id, salt) === boostId);
  if (!boost) {
    const names = (context.boosts_available ?? []).map((one) => maskItemKeys(one.id, salt)).join(', ') || 'none';
    throw new RollError(`No boost "${boostId}" on this roll. Available: ${names}.`, 400);
  }
  const chosen = context.boosts_chosen ?? [];
  if (chosen.includes(boost.id)) throw new RollError(`${boost.name} is already on this roll.`, 409);
  // Advantage and Disadvantage cancel, as they do everywhere else; a flat bonus goes into the expression.
  // The whole source list is re-netted, so a Disadvantage an earlier cancellation removed is still there.
  const sources = boost.advantage
    ? [...storedAdvantageSources(context, row), 'advantage' as Advantage]
    : storedAdvantageSources(context, row);
  const advantage: Advantage = netAdvantage(sources);
  const expr = boost.bonus ? `${row.expr}${signed(boost.bonus)}` : row.expr;
  // A flat bonus joins the card's breakdown too, so the parts keep summing to the modifier in expr.
  const parts =
    boost.bonus && context.modifier_parts?.length
      ? { modifier_parts: [...context.modifier_parts, { label: boost.name, value: boost.bonus }] }
      : {};
  const purpose = playerPurpose(db, row.campaign_id, row.purpose);
  db.prepare('UPDATE pending_roll SET expr = ?, purpose = ?, advantage = ?, context_json = ? WHERE id = ?').run(
    expr,
    purpose,
    advantage,
    JSON.stringify({ ...context, ...parts, boosts_chosen: [...chosen, boost.id], advantage_sources: sources }),
    id,
  );
  const card = pendingForPlayer(db, getPendingRoll(db, id)!);
  const shown = { ...card, ...rollBoosts(card) };
  bus.publish({
    campaign_id: row.campaign_id,
    event_id: null,
    kind: 'pending_roll',
    text: `${shown.purpose} (${boost.name})`,
    ts: nowIso(),
    payload: shown,
  });
  return shown;
}

/**
 * The chosen boosts, spent once the roll stands - and only then, which is what "you can" buys. A roll
 * made inside a fight is not paid for here: the engine spends it inside the snapshot the call runs in,
 * so undoing the attack gives the use back.
 */
function spendChosenBoosts(db: Db, row: PendingRollRow): void {
  const context = parseContext(row.context_json);
  const chosen = context?.boosts_chosen ?? [];
  if (chosen.length === 0 || context?.encounter_id != null) return;
  for (const id of chosen) {
    const boost = (context?.boosts_available ?? []).find((one) => one.id === id);
    if (!boost) continue;
    const characterId = context?.boosts_character_id ?? pcRow(db, row.campaign_id)?.id;
    if (typeof characterId !== 'number') continue;
    spendFeatureResource(db, {
      campaign_id: row.campaign_id,
      character_id: characterId,
      resource: boost.id,
      label: boost.label,
      max: boost.max,
      per: boost.per,
    });
  }
}

function storedPreview(row: PendingRollRow): RollDetail | null {
  if (!row.preview_json) return null;
  try {
    return JSON.parse(row.preview_json) as RollDetail;
  } catch {
    return null;
  }
}

/** A d20 test: the only kind of roll Heroic Inspiration may be spent on. */
const isD20Test = (row: PendingRollRow): boolean => row.roll_type !== 'damage' && /^\s*1?d20/i.test(row.expr);

/** Whether the player has Heroic Inspiration in hand for this roll. */
function canInspire(db: Db, row: PendingRollRow): boolean {
  if (!isD20Test(row)) return false;
  return pcRow(db, row.campaign_id)?.inspiration === 1;
}

/**
 * Rolls the pending roll once and keeps it, so the player can see the result before it stands:
 * cheat mode may edit it, and a player holding Heroic Inspiration may reroll it. Resolving afterwards
 * uses this roll rather than rolling again.
 */
export function previewPendingRoll(db: Db, id: number): RollRecord {
  const row = getPendingRoll(db, id);
  if (!row) throw new RollError(`No pending roll with id ${id}.`, 404);
  if (row.resolved_at) throw new RollError(`Pending roll ${id} was already resolved.`, 409);
  const settings = getSettings(db, row.campaign_id);
  if (!settings.cheat_mode && !canInspire(db, row)) {
    throw new RollError('Cheat mode is off; a roll cannot be previewed.', 403);
  }

  let detail = storedPreview(row);
  if (!detail) {
    const luck = pendingRollLuck(db, row);
    // Halfling Luck lands before the player sees the die, so the preview is the roll that stands.
    detail = luckyD20(
      rollDice(row.expr, { advantage: row.advantage, dc: row.dc, roll_type: row.roll_type, luck_bias: luck }),
      parseContext(row.context_json)?.reroll_ones,
      luck,
    );
    db.prepare('UPDATE pending_roll SET preview_json = ? WHERE id = ?').run(JSON.stringify(detail), id);
  }
  return previewForPlayer(db, row, { ...detail, id: null, purpose: row.purpose, campaign_id: row.campaign_id });
}

/**
 * Records the pending roll and answers with what the player's window may read of it. Without an override
 * the previewed (or freshly rolled) result stands; with one (cheat mode only) the edited values become final.
 */
export function resolvePendingRoll(
  db: Db,
  id: number,
  override?: RollOverride,
  source: RollSource = override ? 'override' : 'player',
): RollRecord {
  const roll = settlePendingRoll(db, id, override, source);
  const row = getPendingRoll(db, id)!;
  return forPlayer(db, roll.campaign_id!, maskedRoll(roll, hiddenBonusOf(row)));
}

/** The resolve itself, answering with the whole roll: the waiting tool reads this, the DC included. */
function settlePendingRoll(db: Db, id: number, override: RollOverride | undefined, source: RollSource): RollRecord {
  const row = getPendingRoll(db, id);
  if (!row) throw new RollError(`No pending roll with id ${id}.`, 404);
  const settings = getSettings(db, row.campaign_id);
  if (override && !settings.cheat_mode) throw new RollError('Cheat mode is off; a roll cannot be overridden.', 403);
  // Checked before the roll is claimed, so a rejected edit leaves it waiting for the player.
  const edited = override ? overrideDice(row.expr, override) : null;

  const claimed = db
    .prepare('UPDATE pending_roll SET resolved_at = ?, source = ? WHERE id = ? AND resolved_at IS NULL')
    .run(nowIso(), source, id);
  if (claimed.changes === 0) throw new RollError(`Pending roll ${id} was already resolved.`, 409);

  const luck = pendingRollLuck(db, row);
  const original =
    storedPreview(row) ??
    luckyD20(
      rollDice(row.expr, { advantage: row.advantage, dc: row.dc, roll_type: row.roll_type, luck_bias: luck }),
      parseContext(row.context_json)?.reroll_ones,
      luck,
    );
  // Cheat mode's edited dice are the final word, a reroll included.
  const final = edited ? applyRollOverride(withoutReroll(original), edited) : original;
  const roll = recordRoll(db, final, row.campaign_id, row.purpose, luck, {
    overridden: Boolean(override),
    pending_roll_id: id,
    hidden_bonus: hiddenBonusOf(row),
  });
  db.prepare('UPDATE pending_roll SET result_json = ? WHERE id = ?').run(
    JSON.stringify({
      roll,
      source,
      overridden: Boolean(override),
      original: override ? { total: original.total, natural_d20: original.natural_d20, outcome: original.outcome } : null,
    }),
    id,
  );
  spendChosenBoosts(db, row);
  waiters.emit(`roll:${id}`);
  return roll;
}

/** The faces of the leading d20 pool: the die, plus one for Advantage and any the luck dial added. */
function d20Pool(detail: RollDetail): number[] {
  const first = detail.groups[0];
  return typeof first === 'object' && first !== null ? first.dice.map((die) => die.value) : [];
}

/**
 * Heroic Inspiration rerolls one die, not the pool: a fresh d20 replaces the one that counted, the other
 * dice of an advantage pool stand, and the pool keeps its higher-or-lower rule.
 */
function inspiredD20(shown: RollDetail, natural: number, pool: number[], luck: number): RollDetail {
  const fresh = rollDice('1d20').natural_d20;
  if (fresh === null) throw new RollError('Heroic Inspiration rerolls a d20; this roll has none.', 400);
  const rerolled = [...pool];
  rerolled[Math.max(0, rerolled.indexOf(natural))] = fresh;
  const high = shown.advantage === 'advantage' || (shown.advantage === 'none' && luck > 0);
  return applyRollOverride(shown, [high ? Math.max(...rerolled) : Math.min(...rerolled)]);
}

/** A roll with the reroll Halfling Luck may have noted on it. */
type LuckyDetail = RollDetail & Pick<RollRecord, 'rerolled'>;

/** The roll without the reroll an earlier pass noted on it: a preview's, or the die Heroic Inspiration replaced. */
const withoutReroll = ({ rerolled: _dropped, ...detail }: LuckyDetail): RollDetail => detail;

/**
 * Halfling Luck on a plain d20 test: a natural 1 is rolled again from dice.ts and the new roll stands.
 * Only the die that came up 1 is replaced, so an Advantage pool keeps its other die, as Heroic Inspiration does.
 */
function luckyD20(detail: LuckyDetail, trait: string | undefined, luck: number): LuckyDetail {
  const plain = withoutReroll(detail);
  if (!trait || plain.natural_d20 !== 1 || expressionDice(plain.requested_expr)?.join() !== '20') return plain;
  const fresh = rollDice('1d20').natural_d20 ?? 1;
  const faces = d20Pool(plain);
  if (faces.length === 0) faces.push(1);
  faces[Math.max(0, faces.indexOf(1))] = fresh;
  const high = plain.advantage === 'advantage' || (plain.advantage === 'none' && luck > 0);
  const kept = high ? Math.max(...faces) : Math.min(...faces);
  const again = applyRollOverride(plain, [kept]);
  return {
    ...again,
    output: `${plain.output}; ${trait} rerolls the 1: ${again.output.slice(again.output.indexOf(':') + 1).trim()}`,
    rerolled: { trait, from: 1, to: kept },
  };
}

/**
 * Heroic Inspiration, as the 2024 rules have it: the player sees the d20, spends their inspiration and
 * must take the reroll. The dice are the server's throughout.
 */
export function inspirePendingRoll(db: Db, id: number): RollRecord {
  const row = getPendingRoll(db, id);
  if (!row) throw new RollError(`No pending roll with id ${id}.`, 404);
  if (row.resolved_at) throw new RollError(`Pending roll ${id} was already resolved.`, 409);
  if (!isD20Test(row)) throw new RollError('Heroic Inspiration rerolls a d20 test; this roll is not one.', 400);
  if (!canInspire(db, row)) throw new RollError('There is no Heroic Inspiration to spend.', 409);
  const shown = storedPreview(row);
  if (!shown) throw new RollError('Roll it first: Heroic Inspiration rerolls a roll the player has seen.', 400);

  const claimed = db
    .prepare("UPDATE pending_roll SET resolved_at = ?, source = 'player' WHERE id = ? AND resolved_at IS NULL")
    .run(nowIso(), id);
  if (claimed.changes === 0) throw new RollError(`Pending roll ${id} was already resolved.`, 409);

  const luck = pendingRollLuck(db, row);
  const pool = d20Pool(shown);
  // The new die is a d20 roll like any other: a natural 1 on it gets Halfling Luck's reroll too.
  const again = luckyD20(
    expressionDice(shown.requested_expr)?.length === 1 && pool.length > 0 && shown.natural_d20 !== null
      ? inspiredD20(shown, shown.natural_d20, pool, luck)
      : rollDice(row.expr, {
          advantage: row.advantage,
          dc: row.dc,
          roll_type: row.roll_type,
          luck_bias: luck,
        }),
    parseContext(row.context_json)?.reroll_ones,
    luck,
  );
  const recorded = recordRoll(db, again, row.campaign_id, row.purpose, luck, { pending_roll_id: id, hidden_bonus: hiddenBonusOf(row) });
  // The boost the player chose is on this reroll as much as on the first one: it is spent all the same.
  spendChosenBoosts(db, row);
  const inspired = { from: shown.total, to: recorded.total };
  spendInspiration(db, { campaign_id: row.campaign_id, note: `${inspired.from} → ${inspired.to}` });
  const roll: RollRecord = { ...recorded, inspired };
  db.prepare('UPDATE pending_roll SET result_json = ? WHERE id = ?').run(
    JSON.stringify({
      roll,
      source: 'player',
      overridden: false,
      original: { total: shown.total, natural_d20: shown.natural_d20, outcome: shown.outcome },
      inspired,
    }),
    id,
  );
  waiters.emit(`roll:${id}`);
  return forPlayer(db, row.campaign_id, maskedRoll(roll, hiddenBonusOf(row)));
}

/** A rewind drops the rolls nobody answered; a tool still waiting rolls them itself. */
export function cancelPendingRolls(db: Db, campaignId: number): number {
  const open = openPendingRolls(db, campaignId);
  for (const row of open) {
    db.prepare("UPDATE pending_roll SET resolved_at = ?, source = 'auto', result_json = ? WHERE id = ?").run(
      nowIso(),
      JSON.stringify({ cancelled: true }),
      row.id,
    );
    waiters.emit(`roll:${row.id}`);
  }
  return open.length;
}

/**
 * The `roll` tool: a player roll waits for the click (up to roll_timeout_s, then it auto-rolls),
 * everything else rolls straight away.
 */
export async function rollForTool(db: Db, input: RollInput): Promise<RollRecord> {
  if (input.campaign_id === undefined) {
    const detail = rollDice(input.expr, {
      advantage: input.advantage,
      dc: input.dc ?? null,
      roll_type: input.roll_type,
    });
    return { ...detail, id: null, purpose: input.purpose, campaign_id: null };
  }
  const campaignId = input.campaign_id;
  const settings = getSettings(db, campaignId);
  // Only the player character's own dice reach their window: a companion the DM sends through the
  // player flow is rolled by the server, as the engine rolls one.
  const isPc = isPlayerCharacter(db, campaignId, input.character_id);
  if (input.roller === 'player' && isPc && settings.roll_mode === 'player') {
    const pending = createPendingRoll(db, { ...input, campaign_id: campaignId });
    return awaitPendingRoll(db, pending, settings.roll_timeout_s * 1000);
  }
  // The luck dial is the player's own thumb on the scale: it never touches a companion's, a monster's
  // or a hidden roll, which is what roller 'dm' means.
  return rollNow(
    db,
    { ...input, campaign_id: campaignId },
    input.roller === 'player' ? luckBiasFor(db, campaignId, isPc) : 0,
    { hidden: input.hidden },
  );
}

/**
 * Whether the player clicks this die themselves: only their own character's, only while they roll,
 * and damage only when they asked for every die.
 */
export function playerRollsStep(db: Db, campaignId: number, isPlayerCharacter: boolean, step: RollStep): boolean {
  if (!isPlayerCharacter) return false;
  // While the window watches a fight, the server rolls the player character's dice as it rolls a companion's.
  const watched = db.prepare("SELECT 1 FROM encounter WHERE campaign_id = ? AND status = 'active' AND auto_party = 1").get(campaignId);
  if (watched) return false;
  const settings = getSettings(db, campaignId);
  if (settings.roll_mode !== 'player' || settings.player_rolls === 'none') return false;
  return settings.player_rolls === 'all' || step !== 'damage';
}

/** One step of a combat chain: the card goes out, the engine waits, the timeout rolls it instead (none in a fight the window runs). */
export async function awaitPlayerRoll(
  db: Db,
  input: RollInput & { campaign_id: number; context: RollContext },
): Promise<RollRecord & { boosts_chosen?: string[] }> {
  const settings = getSettings(db, input.campaign_id);
  const pending = createPendingRoll(db, { ...input, campaign_id: input.campaign_id });
  const roll = await awaitPendingRoll(db, pending, settings.roll_timeout_s * 1000);
  // What the player toggled on the card goes back to the engine, which spends it where it can undo it.
  const chosen = rollBoosts(getPendingRoll(db, pending.id) ?? pending).boosts_chosen;
  return chosen.length ? { ...roll, boosts_chosen: chosen } : roll;
}

/** A rest or recharge die the player has not answered yet: the operation pauses until the card resolves. */
class RestRollPending extends Error {
  constructor(readonly request: RestRollRequest) {
    super(`Waiting for the player to roll ${request.expr} (${request.purpose}).`);
  }
}

/** Whether the table asked the player to click every non-d20 die (rests, item recharges). */
function playerRollsAllDice(db: Db, campaignId: number): boolean {
  const settings = getSettings(db, campaignId);
  return settings.roll_mode === 'player' && settings.player_rolls === 'all';
}

/**
 * Whether the player rolls their own rest dice: their own character's, and only when they asked for
 * every die. A companion's rest never waits, and neither does a rest under roll_mode 'auto'.
 */
function restRollsToPlayer(db: Db, campaignId: number, characterId?: number): boolean {
  return playerRollsAllDice(db, campaignId) && isPlayerCharacter(db, campaignId, characterId);
}

/** Runs a synchronous operation that may pause for player rolls, pushing each pending card outside any transaction. */
async function runWithPlayerRolls<T>(db: Db, campaignId: number, run: (source: RestRollSource) => T): Promise<T> {
  const timeoutMs = getSettings(db, campaignId).roll_timeout_s * 1000;
  const answers: RollRecord[] = [];
  for (;;) {
    let served = 0;
    const source: RestRollSource = (request) => {
      if (served < answers.length) return answers[served++]!;
      throw new RestRollPending(request);
    };
    try {
      return run(source);
    } catch (err) {
      if (!(err instanceof RestRollPending)) throw err;
      // Outside any transaction, so creating and awaiting the card never rolls back or holds a lock.
      const pending = createPendingRoll(db, { ...err.request, campaign_id: campaignId });
      answers.push(await awaitPendingRoll(db, pending, timeoutMs));
    }
  }
}

/**
 * A rest the way the table asked for it: under player_rolls 'all' the hit dice, homebrew rest healing
 * and PC dawn/dusk recharge dice wait on a card like every other player roll, with the same timeout fallback.
 */
export async function restWithPlayerRolls(db: Db, input: RestInput): Promise<RestResult> {
  if (!restRollsToPlayer(db, input.campaign_id, input.character_id)) return rest(db, input);
  return runWithPlayerRolls(db, input.campaign_id, (source) => rest(db, input, source));
}

/** Recharges daily items across a clock jump, routing PC recharge dice to the player under player_rolls 'all'. */
export async function rechargeDailyItemsWithPlayerRolls(
  db: Db,
  campaignId: number,
  before: NowState,
  after: NowState,
): Promise<string[]> {
  if (!playerRollsAllDice(db, campaignId)) return rechargeDailyItems(db, campaignId, before, after);
  return runWithPlayerRolls(db, campaignId, (source) => rechargeDailyItems(db, campaignId, before, after, source));
}

/** Advances the campaign clock, routing PC dawn/dusk item recharge dice to the player under player_rolls 'all'. */
export async function advanceTimeWithPlayerRolls(
  db: Db,
  campaignId: number,
  delta: { minutes?: number; hours?: number; days?: number } = {},
): Promise<TimeChange> {
  if (!playerRollsAllDice(db, campaignId)) return advanceTime(db, campaignId, delta);
  return runWithPlayerRolls(db, campaignId, (source) => advanceTime(db, campaignId, delta, source));
}

/** Sets the campaign calendar, routing PC dawn/dusk item recharge dice to the player under player_rolls 'all'. */
export async function setCalendarWithPlayerRolls(
  db: Db,
  campaignId: number,
  input: SetCalendarInput,
): Promise<CalendarSet> {
  if (!playerRollsAllDice(db, campaignId)) return setCalendar(db, campaignId, input);
  return runWithPlayerRolls(db, campaignId, (source) => setCalendar(db, campaignId, input, source));
}

async function awaitPendingRoll(db: Db, pending: PendingRollRow, timeoutMs: number): Promise<RollRecord> {
  const key = `roll:${pending.id}`;
  // A listener on the pushed card can resolve the roll before we start waiting: do not wait for a
  // wake-up that has already happened.
  if (getPendingRoll(db, pending.id)?.resolved_at === null) {
    const unlimited = waitsWithoutLimit(db, pending);
    await new Promise<void>((resolve) => {
      const done = (): void => {
        if (timer) clearTimeout(timer);
        resolve();
      };
      const timer = unlimited
        ? null
        : setTimeout(() => {
            waiters.off(key, done);
            resolve();
          }, timeoutMs);
      waiters.once(key, done);
    });
  }

  const stored = parseResult(getPendingRoll(db, pending.id)?.result_json ?? null);
  if (stored?.roll) return stored.roll;
  try {
    return settlePendingRoll(db, pending.id, undefined, 'auto');
  } catch (err) {
    if (!(err instanceof RollError) || err.status !== 409) throw err;
    // Resolved between the wake-up and the claim, or cancelled by a rewind: read it back or roll now.
    const late = parseResult(getPendingRoll(db, pending.id)?.result_json ?? null);
    if (late?.roll) return late.roll;
    return rollNow(
      db,
      {
        expr: pending.expr,
        purpose: pending.purpose,
        dc: pending.dc ?? undefined,
        campaign_id: pending.campaign_id,
        advantage: pending.advantage,
        roll_type: pending.roll_type,
        reroll_ones: parseContext(pending.context_json)?.reroll_ones,
      },
      pendingRollLuck(db, pending),
      { pending_roll_id: pending.id, hidden_bonus: hiddenBonusOf(pending) },
    );
  }
}

function rollNow(
  db: Db,
  input: RollInput & { campaign_id: number },
  luckBias: number,
  extra: { overridden?: boolean; pending_roll_id?: number; hidden?: boolean; hidden_bonus?: number } = {},
): RollRecord {
  const detail = luckyD20(
    rollDice(input.expr, {
      advantage: input.advantage,
      dc: input.dc ?? null,
      roll_type: input.roll_type,
      luck_bias: luckBias,
    }),
    input.reroll_ones,
    luckBias,
  );
  return recordRoll(db, detail, input.campaign_id, input.purpose, luckBias, extra);
}

/**
 * A passive check: no dice at all, 10 plus the modifier. It is no roll, so it writes no roll row and
 * nothing reaches the player's window; it is logged as a DM-only passive_check event instead.
 */
export function recordPassiveCheck(
  db: Db,
  input: {
    campaign_id: number;
    purpose: string;
    character: string;
    skill?: string | null;
    ability?: string;
    modifier: number;
    advantage: Advantage;
    total: number;
    dc?: number | null;
  },
): { event_id: number; purpose: string; total: number; dc: number | null; outcome: 'success' | 'failure' | null } {
  const campaign = getCampaign(db, input.campaign_id);
  const dc = input.dc ?? null;
  const outcome = dc === null ? null : input.total >= dc ? 'success' : 'failure';
  const purpose = `${input.purpose} (passive)`;
  // The DC and the outcome stay in the payload: the text is what a reader of the log sees first.
  const event = logEvent(db, {
    campaign_id: campaign.id,
    kind: 'passive_check',
    text: `${input.character}: ${purpose} ${input.total}`,
    payload: {
      purpose: input.purpose,
      character: input.character,
      skill: input.skill ?? null,
      ability: input.ability ?? null,
      modifier: input.modifier,
      advantage: input.advantage,
      total: input.total,
      dc,
      outcome,
    },
  });
  return { event_id: event.id, purpose, total: input.total, dc, outcome };
}

/** The kind of roll each combat step is, for the roll row. */
const STEP_TYPE: Record<RollStep, FightRollType> = {
  attack: 'attack',
  damage: 'damage',
  save: 'save',
  check: 'check',
  initiative: 'initiative',
  death_save: 'death_save',
};

/** The fight columns of a clicked die: which fight, step and combatant its card was pushed for. */
function fightOfPending(db: Db, pendingRollId: number | undefined, hidden: boolean): FightColumns | null {
  if (pendingRollId === undefined) return null;
  const context = parseContext(getPendingRoll(db, pendingRollId)?.context_json ?? null);
  if (typeof context?.encounter_id !== 'number' || !context.step) return null;
  return fightColumns(db, context.encounter_id, context.actor_id ?? null, STEP_TYPE[context.step] ?? 'other', hidden);
}

/**
 * One roll row plus its event, answering with the whole roll. The luck dial and the cheat flag stay in the
 * database; the row and the event are the player's dice log, so an unidentified item's +N reads "+?" in both.
 */
function recordRoll(
  db: Db,
  detail: LuckyDetail,
  campaignId: number,
  purpose: string,
  luckBias: number,
  extra: { overridden?: boolean; pending_roll_id?: number; hidden?: boolean; hidden_bonus?: number } = {},
): RollRecord {
  const campaign = getCampaign(db, campaignId);
  // The luck dial is the player's own: the event and the roll the tool reads back read as the roll
  // that was asked for, while the row keeps the whole pool for their ledger.
  const shown = withoutLuckPool(detail);
  const hidden = extra.hidden_bonus ?? 0;
  const purposeWords = extra.hidden ? purpose : playerPurpose(db, campaignId, purpose);
  const logged = maskedRoll({ ...shown, purpose: purposeWords }, hidden);
  const stored = maskedRoll({ ...detail, purpose: purposeWords }, hidden);
  // The event is the player's dice log too, so it names the DC, after the purpose or in it, only when the table shows it.
  const told = forPlayer(db, campaignId, { dc: detail.dc, purpose: logged.purpose });
  const fight = fightOfPending(db, extra.pending_roll_id, Boolean(extra.hidden));
  const id = db.transaction(() => {
    const event = logEvent(db, {
      campaign_id: campaign.id,
      // A DM-only kind keeps the event off the bus and the roll out of the player's dice route.
      kind: extra.hidden ? 'secret_roll' : 'roll',
      text: `${told.purpose}: ${logged.output}${told.dc === null ? '' : ` vs DC ${told.dc}`}${
        detail.outcome ? ` -> ${detail.outcome}` : ''
      }${detail.natural ? ` (natural ${detail.natural})` : ''}`,
      payload: {
        expr: logged.expr,
        total: detail.total,
        outcome: detail.outcome,
        advantage: detail.advantage,
        roll_type: detail.roll_type,
        natural: detail.natural,
        pending_roll_id: extra.pending_roll_id ?? null,
        ...(detail.rerolled ? { rerolled: detail.rerolled } : {}),
      },
    });
    return Number(
      db
        .prepare(
          `INSERT INTO roll (campaign_id, event_id, expr, results_json, total, purpose, dc, outcome, luck_bias_applied, overridden, ts,
             encounter_id, combatant_id, roller, team, roll_type, hidden, call_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          campaign.id,
          event.id,
          stored.expr,
          JSON.stringify(stored.groups),
          detail.total,
          stored.purpose,
          detail.dc,
          detail.outcome,
          luckBias,
          extra.overridden ? 1 : 0,
          event.ts,
          fight?.encounter_id ?? null,
          fight?.combatant_id ?? null,
          fight?.roller ?? null,
          fight?.team ?? null,
          fight?.roll_type ?? detail.roll_type,
          extra.hidden ? 1 : 0,
          fight?.call_id ?? null,
        ).lastInsertRowid,
    );
  })();
  return { ...shown, id, purpose: purposeWords, campaign_id: campaign.id, ...(detail.rerolled ? { rerolled: detail.rerolled } : {}) };
}
