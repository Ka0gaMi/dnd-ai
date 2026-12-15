// The fight record of a skirmish, read off the ended encounter and its fight log; it carries no foe's hit points.
import { partySight, UNSEEN_NAME } from '../combat/player-view.js';
import { combatLog, listCombatants, type EncounterRow, type OutcomeDetail, type Team } from '../combat/state.js';
import type { Db } from '../db/connection.js';

export interface RecordCombatant {
  id: number;
  name: string;
  team: Team;
  damage_dealt: number;
  damage_taken: number;
  healed: number;
  alive: boolean;
}

export interface FightRecord {
  outcome: string | null;
  /** What the foes did with a beaten party, as the battle state carried it while the fight ran; null for any other ending. */
  outcome_detail: OutcomeDetail | null;
  rounds: number;
  combatants: RecordCombatant[];
  /** The most damage one blow dealt: every damage line of one action on one target, taken together. */
  biggest_hit: { by: string; on: string; amount: number } | null;
  /** Everyone who dropped to 0 hit points at some point in the fight, in the order they fell. */
  dropped: string[];
}

interface DamagePayload {
  applied?: number;
  amount?: number;
  action?: string;
  hp_current?: number;
  downed?: boolean;
  dead?: boolean;
  result?: { applied?: number; hp_current?: number; downed?: boolean; dead?: boolean };
}

function outcomeDetail(encounter: EncounterRow): OutcomeDetail | null {
  if (!encounter.outcome_detail) return null;
  try {
    const detail = JSON.parse(encounter.outcome_detail) as Partial<OutcomeDetail> | null;
    return detail && typeof detail.defeat === 'string' && typeof detail.by === 'string' ? { defeat: detail.defeat, by: detail.by } : null;
  } catch {
    return null;
  }
}

/** The record of an ended fight, totalled the way the engine's end-of-fight summary totals it; null while it runs. */
export function fightRecord(db: Db, encounter: EncounterRow): FightRecord | null {
  if (encounter.status !== 'ended') return null;
  const combatants = listCombatants(db, encounter.id);
  const byId = new Map(combatants.map((c) => [c.id, c]));
  const totals = new Map<number, RecordCombatant>(
    combatants.map((c) => [c.id, { id: c.id, name: c.name, team: c.team, damage_dealt: 0, damage_taken: 0, healed: 0, alive: c.alive }]),
  );
  // What an undo took back never happened, so its rows stay out as they do from the engine's own totals.
  const entries = combatLog(db, encounter.id, { omitReverted: true });
  const hits: Array<{ key: string; by: number; on: number; amount: number }> = [];
  const dropped: number[] = [];
  const drop = (id: number | null): void => {
    if (id !== null && byId.has(id) && !dropped.includes(id)) dropped.push(id);
  };
  for (const entry of entries) {
    const payload = entry.payload as DamagePayload | null;
    const result = entry.kind === 'effect_tick' ? payload?.result : payload;
    const applied = result?.applied;
    if ((entry.kind === 'damage' || entry.kind === 'effect_tick') && applied) {
      if (entry.target_id) totals.get(entry.target_id)!.damage_taken += applied;
      if (entry.actor_id) totals.get(entry.actor_id)!.damage_dealt += applied;
      if (entry.actor_id && entry.target_id) {
        const key = `${entry.kind}:${entry.actor_id}:${entry.target_id}:${payload?.action ?? entry.id}`;
        const last = hits.at(-1);
        if (entry.kind === 'damage' && last?.key === key) last.amount += applied;
        else hits.push({ key, by: entry.actor_id, on: entry.target_id, amount: applied });
      }
    }
    if ((entry.kind === 'damage' || entry.kind === 'effect_tick') && (result?.downed || result?.dead || result?.hp_current === 0)) {
      drop(entry.target_id);
    }
    if (entry.kind === 'downed') drop(entry.target_id);
    if (entry.kind === 'heal' && payload?.amount && entry.target_id) totals.get(entry.target_id)!.healed += payload.amount;
  }
  const best = hits.reduce<(typeof hits)[number] | null>((top, hit) => (!top || hit.amount > top.amount ? hit : top), null);
  // The player reads the record: a creature the party does not perceive as the fight ends stays out of it, or unnamed.
  const { unseen } = partySight(combatants);
  const named = (id: number): string => (unseen.has(id) ? UNSEEN_NAME : byId.get(id)!.name);
  const unseenSet = new Set(combatants.filter((c) => unseen.has(c.id)).map((c) => c.name));
  const detail = outcomeDetail(encounter);
  return {
    outcome: encounter.outcome,
    outcome_detail: detail ? { ...detail, by: unseenSet.has(detail.by) ? UNSEEN_NAME : detail.by } : null,
    rounds: encounter.round,
    combatants: [...totals.values()].filter((c) => !unseen.has(c.id)),
    biggest_hit: best ? { by: named(best.by), on: named(best.on), amount: best.amount } : null,
    dropped: dropped.filter((id) => !unseen.has(id)).map((id) => byId.get(id)!.name),
  };
}
