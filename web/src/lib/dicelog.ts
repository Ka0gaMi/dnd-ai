// The dice log's rows: a fight's rolls name who rolled and what kind of roll it was, and arrive on its combat events.
import { roll as words } from '../shell/strings/roll';
import type { CombatEventPayload, CombatLogEntry, RollEntry, RollRow } from './types';

/** What a fight's roll was, as the server's roll row says. */
export type FightRollType = 'attack' | 'save' | 'check' | 'damage' | 'healing' | 'initiative' | 'death_save' | 'other';

/** A roll row with the fight fields the server now sends; a roll made outside a fight has them null. */
export interface FightRollRow extends RollRow {
  roll_type?: string | null;
  encounter_id?: number | null;
  combatant_id?: number | null;
  roller?: string | null;
  team?: string | null;
  /** The fight-log line of the call that rolled it, which an undo's reverted range takes back. */
  log_id?: number | null;
  /** Only with include_undone: the call was taken back. */
  undone?: boolean;
  /** Never sent to the player; a row that says so anyway is not shown. */
  hidden?: boolean;
}

/** One line of the dice log. */
export interface DiceEntry extends RollEntry {
  roll_type?: string | null;
  encounter_id?: number | null;
  roller?: string | null;
  team?: string | null;
  log_id?: number | null;
}

/** A combat event that may carry the call's open rolls as the player may read them. */
export type CombatEventWithRolls = CombatEventPayload & { rolls?: FightRollRow[] };

/** Same key for the event's entry and the refetched row, so the list does not re-animate. */
export function rollKey(eventId: number | null, rollId: number | null): string {
  return eventId !== null ? `e${eventId}` : `r${rollId ?? Math.random()}`;
}

export function entryFromRow(row: FightRollRow): DiceEntry {
  return {
    key: rollKey(row.event_id, row.id),
    purpose: row.purpose ?? 'Roll',
    expr: row.expr,
    groups: row.groups ?? [],
    total: row.total,
    dc: row.dc,
    outcome: row.outcome,
    natural: row.natural ?? null,
    overridden: row.overridden === 1,
    ...(row.rules_applied?.length ? { rules_applied: row.rules_applied } : {}),
    ts: row.ts,
    ...(row.roll_type ? { roll_type: row.roll_type } : {}),
    ...(row.encounter_id != null ? { encounter_id: row.encounter_id } : {}),
    ...(row.roller ? { roller: row.roller } : {}),
    ...(row.team ? { team: row.team } : {}),
    ...(row.log_id != null ? { log_id: row.log_id } : {}),
  };
}

/** The rows the dice log may show: never a hidden one, nor one an undo took back. */
export const shownRows = (rows: FightRollRow[]): FightRollRow[] => rows.filter((row) => !row.hidden && !row.undone);

/** "Goblin Warrior · attack" for a fight's roll, and the roll's own purpose for one made outside a fight. */
export function rollLabel(entry: DiceEntry): string {
  if (!entry.roller) return entry.purpose;
  const kind = (entry.roll_type ?? 'other') as FightRollType;
  return words.label(entry.roller, words.kinds[kind] ?? words.kinds.other);
}

/** Whether the target number of this roll is an AC: an attack's is, and the row now says which rolls are attacks. */
export const againstAc = (entry: DiceEntry): boolean => entry.roll_type === 'attack';

/** Newer entries go on top; one already listed under the same key is replaced where it stands. */
export function mergeRolls(list: DiceEntry[], incoming: DiceEntry[], limit: number): DiceEntry[] {
  const fresh = new Map(incoming.map((entry) => [entry.key, entry]));
  const kept = list.map((entry) => fresh.get(entry.key) ?? entry);
  const known = new Set(list.map((entry) => entry.key));
  const added = incoming.filter((entry) => !known.has(entry.key)).reverse();
  return [...added, ...kept].slice(0, limit);
}

/** The fight-log ranges an undo line in this event names. */
function revertedRanges(log: CombatLogEntry[]): Array<{ from: number; to: number }> {
  return log.flatMap((entry) => {
    const range = (entry.payload as { reverted_log_ids?: { from?: unknown; to?: unknown } } | null)?.reverted_log_ids;
    return entry.kind === 'undo' && typeof range?.from === 'number' && typeof range.to === 'number'
      ? [{ from: range.from, to: range.to }]
      : [];
  });
}

/**
 * The list after one combat event: an undo takes its call's rolls back off it, and the call's open rolls go on
 * top, oldest last, without a duplicate of a roll already shown.
 */
export function applyCombatRolls(list: DiceEntry[], payload: CombatEventWithRolls, limit: number): DiceEntry[] {
  const reverted = revertedRanges(payload.log ?? []);
  const standing =
    reverted.length === 0
      ? list
      : list.filter((entry) => entry.log_id == null || !reverted.some((range) => entry.log_id! >= range.from && entry.log_id! <= range.to));
  const incoming = shownRows(payload.rolls ?? []).map(entryFromRow);
  return incoming.length === 0 && standing === list ? list : mergeRolls(standing, incoming, limit);
}
