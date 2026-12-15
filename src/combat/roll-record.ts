// Roll rows for the dice a fight rolls: noted where the engine rolls them, written when the call finishes.
import { getSettings, luckBiasFor } from '../core/settings.js';
import type { Db } from '../db/connection.js';
import { maskFlat, maskedExpr, maskedGroups, scrubPurpose } from './log-view.js';
import { partySight, playerPurpose } from './player-view.js';
import { listCombatants, type Combatant, type EncounterRow } from './state.js';

/** What a fight's roll was: the dice log labels each row by it. */
export type FightRollType = 'attack' | 'save' | 'check' | 'damage' | 'healing' | 'initiative' | 'death_save' | 'other';

/** The fight columns of one roll row; the clicked-roll and roll-tool writers fill them too. */
export interface FightColumns {
  encounter_id: number;
  combatant_id: number | null;
  roller: string | null;
  team: string | null;
  roll_type: FightRollType;
  hidden: boolean;
  call_id: number;
}

/** A roll as the engine made it: what rollD20, rollDamage and rollDice hand back has these. */
export interface EngineRoll {
  expr: string;
  output: string;
  total: number;
  /** A die the player clicked: its row is the clicked-roll writer's, so it is not noted twice. */
  injected?: boolean;
}

interface Noted extends FightColumns {
  expr: string;
  groups: unknown[];
  total: number;
  purpose: string;
  dc: number | null;
  luck: number;
  ts: string;
}

/** The rolls noted per database and encounter, waiting for their call to finish. */
const pending = new WeakMap<Db, Map<number, Noted[]>>();

/** The newest snapshot of the fight: the call under way, since every mutating call takes one before it rolls. */
export function currentCallId(db: Db, encounterId: number): number {
  return (
    db.prepare('SELECT COALESCE(MAX(id), 0) AS id FROM combat_undo WHERE encounter_id = ?').get(encounterId) as { id: number }
  ).id;
}

/**
 * Whether the party could not perceive this creature's roll: a foe hidden from them right now, or a foe's
 * Stealth or Hide check. A party member's roll is always open.
 */
export function rollHiddenFrom(roller: Pick<Combatant, 'team' | 'flags' | 'visible'> | null, stealth = false): boolean {
  if (!roller || roller.team === 'party') return false;
  return stealth || roller.flags.hidden === true || roller.visible === false;
}

/**
 * Whether the party cannot perceive this roller as it rolls: its row is then never the player's, like a hidden
 * foe's, so no row names "an unseen creature" or carries its numbers.
 */
function unseenRoller(db: Db, encounter: EncounterRow, roller: Combatant | null): boolean {
  if (!roller || roller.team === 'party') return false;
  return partySight(listCombatants(db, encounter.id)).unseen.has(roller.id);
}

/** The fight columns for a row a writer outside the engine makes: a clicked die or the roll tool's. */
export function fightColumns(
  db: Db,
  encounterId: number,
  combatantId: number | null,
  type: FightRollType,
  hidden = false,
): FightColumns {
  const who =
    combatantId === null
      ? undefined
      : (db.prepare('SELECT name, team FROM combatant WHERE id = ?').get(combatantId) as { name: string; team: string } | undefined);
  return {
    encounter_id: encounterId,
    combatant_id: combatantId,
    roller: who?.name ?? null,
    team: who?.team ?? null,
    roll_type: type,
    hidden,
    call_id: currentCallId(db, encounterId),
  };
}

/** The dice of a printout ("2d20kh1+5: [13, 7d]+5 = 18") as roll groups, a dropped die marked as dropped. */
export function groupsFromOutput(output: string): unknown[] {
  const colon = output.indexOf(': ');
  if (colon < 0) return [];
  const body = output.slice(colon + 2).split(/ = |; /)[0] ?? '';
  const groups: unknown[] = [];
  for (const match of body.matchAll(/\[([^\]]*)\]|[+\-*/]|\d+/g)) {
    if (match[1] === undefined) {
      groups.push(/^\d+$/.test(match[0]) ? Number(match[0]) : match[0]);
      continue;
    }
    const dice = match[1]
      .split(',')
      .map((face) => face.trim())
      .filter((face) => /^\d+/.test(face))
      .map((face) => ({ value: Number(/^\d+/.exec(face)![0]), modifiers: /d$/.test(face) ? ['drop'] : [] }));
    groups.push({ value: dice.filter((die) => die.modifiers.length === 0).reduce((sum, die) => sum + die.value, 0), dice });
  }
  return groups;
}

/**
 * Notes one die the engine rolled in a fight; the call's finish writes it. A call that throws never finishes,
 * so what it rolled is dropped with its snapshot.
 */
export function noteRoll(
  db: Db,
  encounter: EncounterRow,
  roller: Combatant | null,
  type: FightRollType,
  purpose: string,
  roll: EngineRoll,
  options: { dc?: number | null; hidden?: boolean; hidden_bonus?: number; stealth?: boolean } = {},
): void {
  if (roll.injected) return;
  const groups = groupsFromOutput(roll.output);
  // No dice in the printout means none were rolled: Supreme Healing sets every die at its highest.
  if (groups.length === 0) return;
  const hiddenBonus = options.hidden_bonus ?? 0;
  const hiddenRoll = options.hidden === true || rollHiddenFrom(roller, options.stealth) || unseenRoller(db, encounter, roller);
  const purposeWords = hiddenRoll ? purpose : playerPurpose(db, encounter.campaign_id, purpose);
  const d20 = type === 'attack' || type === 'save' || type === 'check' || type === 'initiative' || type === 'death_save';
  const entry: Noted = {
    encounter_id: encounter.id,
    combatant_id: roller?.id ?? null,
    roller: roller?.name ?? null,
    team: roller?.team ?? null,
    roll_type: type,
    hidden: hiddenRoll,
    call_id: currentCallId(db, encounter.id),
    // An unidentified item's +N is stored the way the clicked rolls store it, as "+?".
    expr: hiddenBonus ? maskedExpr(roll.expr, hiddenBonus) : roll.expr,
    groups: hiddenBonus ? maskedGroups(groups, hiddenBonus) : groups,
    total: roll.total,
    purpose: hiddenBonus ? (maskFlat(purposeWords, hiddenBonus) ?? purposeWords) : purposeWords,
    dc: options.dc ?? null,
    luck: d20 && roller ? luckBiasFor(db, encounter.campaign_id, roller.kind === 'pc') : 0,
    ts: new Date().toISOString(),
  };
  let byEncounter = pending.get(db);
  if (!byEncounter) {
    byEncounter = new Map();
    pending.set(db, byEncounter);
  }
  byEncounter.set(encounter.id, [...(byEncounter.get(encounter.id) ?? []), entry]);
}

/**
 * Writes the rolls this call noted, tied to its newest fight-log line, and stamps the clicked rows it made
 * the same way. Answers with the ids written, oldest first; rolls left by a call that threw are dropped.
 */
export function flushRolls(db: Db, encounter: EncounterRow): number[] {
  const byEncounter = pending.get(db);
  const noted = byEncounter?.get(encounter.id) ?? [];
  byEncounter?.delete(encounter.id);
  const callId = currentCallId(db, encounter.id);
  const logId =
    (db.prepare('SELECT MAX(id) AS id FROM combat_log WHERE encounter_id = ?').get(encounter.id) as { id: number | null }).id ?? null;
  const live = (id: number): boolean =>
    id === 0 || id === callId || db.prepare('SELECT 1 FROM combat_undo WHERE id = ?').get(id) !== undefined;
  const insert = db.prepare(
    `INSERT INTO roll (campaign_id, event_id, expr, results_json, total, purpose, dc, outcome, luck_bias_applied, ts,
       encounter_id, combatant_id, roller, team, roll_type, hidden, call_id, log_id)
     VALUES (?, NULL, ?, ?, ?, ?, ?, NULL, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  );
  const ids = noted
    .filter((entry) => live(entry.call_id))
    .map((entry) =>
      Number(
        insert.run(
          encounter.campaign_id,
          entry.expr,
          JSON.stringify(entry.groups),
          entry.total,
          entry.purpose,
          entry.dc,
          entry.luck,
          entry.ts,
          entry.encounter_id,
          entry.combatant_id,
          entry.roller,
          entry.team,
          entry.roll_type,
          entry.hidden ? 1 : 0,
          entry.call_id,
          logId,
        ).lastInsertRowid,
      ),
    );
  const clicked = (
    db
      .prepare('SELECT id FROM roll WHERE encounter_id = ? AND call_id = ? AND log_id IS NULL AND event_id IS NOT NULL')
      .all(encounter.id, callId) as Array<{ id: number }>
  ).map((row) => row.id);
  if (logId !== null && clicked.length > 0) {
    db.prepare(`UPDATE roll SET log_id = ? WHERE id IN (${clicked.map(() => '?').join(', ')})`).run(logId, ...clicked);
  }
  return [...clicked, ...ids].sort((a, b) => a - b);
}

/** One roll as the player's window reads it: the dice log's row. */
export interface PlayerRoll {
  id: number;
  event_id: number | null;
  expr: string;
  groups: unknown;
  total: number;
  purpose: string | null;
  dc: number | null;
  outcome: string | null;
  overridden: number;
  ts: string;
  roll_type: string | null;
  encounter_id: number | null;
  combatant_id: number | null;
  roller: string | null;
  team: string | null;
  log_id: number | null;
  /** Only with include_undone: the call that rolled it was taken back. */
  undone?: boolean;
}

interface StoredRoll extends Omit<PlayerRoll, 'groups' | 'undone'> {
  results_json: string;
  undone: number;
}

/** A row whose call an undo took back: its line falls inside an undo line's reverted_log_ids range. */
const UNDONE = `EXISTS (SELECT 1 FROM combat_log u WHERE u.encounter_id = roll.encounter_id AND u.kind = 'undo'
  AND roll.log_id BETWEEN json_extract(u.payload_json, '$.reverted_log_ids.from') AND json_extract(u.payload_json, '$.reverted_log_ids.to'))`;

/**
 * The rolls the player may read, newest first: never a hidden one or one behind the DM's screen, nor one whose
 * call threw after writing it; an undone call's only when asked. The DC follows today's dc_disclosure.
 */
export function playerRolls(
  db: Db,
  campaignId: number,
  options: { limit?: number; include_undone?: boolean; ids?: number[]; dm_only_kinds: readonly string[] },
): PlayerRoll[] {
  const ids = options.ids;
  if (ids && ids.length === 0) return [];
  const rows = db
    .prepare(
      `SELECT id, event_id, expr, results_json, total, purpose, dc, outcome, overridden, ts, roll_type, encounter_id,
              combatant_id, roller, team, log_id, ${UNDONE} AS undone
         FROM roll WHERE campaign_id = ? AND hidden = 0
          ${ids ? `AND id IN (${ids.map(() => '?').join(', ')})` : ''}
          AND NOT EXISTS (SELECT 1 FROM event WHERE event.id = roll.event_id AND event.kind IN (${options.dm_only_kinds.map(() => '?').join(', ')}))
          AND (roll.log_id IS NULL OR EXISTS (SELECT 1 FROM combat_log l WHERE l.id = roll.log_id))
          ${options.include_undone ? '' : `AND NOT ${UNDONE}`}
        ORDER BY id DESC LIMIT ?`,
    )
    .all(campaignId, ...(ids ?? []), ...options.dm_only_kinds, options.limit ?? ids?.length ?? 50) as StoredRoll[];
  // Read against today's dc_disclosure, so turning it on later shows the DCs of past rolls too.
  const dcShown = rows.length > 0 && getSettings(db, campaignId).dc_disclosure === 'shown';
  return rows.map(({ results_json, undone, ...roll }) => ({
    ...roll,
    purpose: dcShown || roll.purpose === null ? roll.purpose : scrubPurpose(roll.purpose),
    dc: dcShown ? roll.dc : null,
    groups: safeParse(results_json),
    ...(options.include_undone ? { undone: undone === 1 } : {}),
  }));
}

function safeParse(json: string): unknown {
  try {
    return JSON.parse(json);
  } catch {
    return null;
  }
}
