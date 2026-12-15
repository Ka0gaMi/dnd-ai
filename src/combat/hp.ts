// Combat engine: hit points, knock-outs and conditions on the character mirror.
import {
  applyDamage as applyPcDamage,
  heal as healPc,
  setCondition as setPcCondition,
} from '../core/character.js';
import { refusal } from '../core/refusals.js';
import { conditionNames } from '../srd/lookup.js';
import type { Db } from '../db/connection.js';
import { combatSheet } from './sheet.js';
import {
  getCombatant,
  listEffects,
  logCombat,
  releaseEffectHolds,
  requireEncounter,
  saveCombatant,
  type Combatant,
  type EncounterRow,
} from './state.js';
import { damageLinesOf, damageFactor, damageNote, rollDamage, type DamageResult } from './damage-math.js';
import { finish } from './engine-core.js';
import { underSnapshot } from './undo.js';
import { noteRoll } from './roll-record.js';

/** PCs and companions own a character row: their HP, conditions and death saves live there, not here. */
export const characterOf = (combatant: Combatant): number | null =>
  combatant.kind === 'monster' ? null : combatant.character_id;

/** Mirrors a character's own row back into the combatant after character.ts has changed it. */
export function mirrorCharacter(db: Db, combatant: Combatant): void {
  if (!combatant.character_id) return;
  const sheet = combatSheet(db, combatant.character_id);
  combatant.hp_current = sheet.hp_current;
  combatant.hp_max = sheet.hp_max;
  combatant.temp_hp = sheet.temp_hp;
  combatant.conditions = sheet.conditions;
  combatant.death_saves = sheet.death_saves;
  combatant.alive = sheet.status !== 'dead';
}

export function addCondition(combatant: Combatant, condition: string): void {
  if (!combatant.conditions.includes(condition)) combatant.conditions.push(condition);
}

/** The 2024 Unconscious condition carries Prone, and a character's sheet keeps it after waking. */
function fallUnconscious(db: Db, encounter: EncounterRow, target: Combatant): void {
  addCondition(target, 'unconscious');
  addCondition(target, 'prone');
  const characterId = characterOf(target);
  if (characterId) {
    setPcCondition(db, {
      campaign_id: encounter.campaign_id,
      character_id: characterId,
      condition: 'prone',
      active: true,
      mirror: false,
    });
  }
}

/** SRD 2024 Knock Out: the creature is left at 1 HP and Unconscious, and it starts a Short Rest. */
function logKnockOut(db: Db, encounter: EncounterRow, target: Combatant): void {
  logCombat(db, encounter, {
    target_id: target.id,
    kind: 'knock_out',
    payload: { name: target.name, hp_current: target.hp_current },
    // The SRD's "starts a Short Rest" is not modelled: a rest is refused during a fight. What has
    // teeth is the waking rule, which is the DM's to apply.
    text: `${target.name} is knocked out rather than killed: 1 HP and unconscious, until they regain any hit points or someone spends an action on first aid (DC 10 Wisdom (Medicine)).`,
  });
}

/** Whether a combatant is at 0 HP and alive right now; Relentless Rage can undo a drop inside afterDamage. */
export function isDowned(db: Db, encounter: EncounterRow, id: number): boolean {
  const now = getCombatant(db, encounter.id, id);
  return now.hp_current === 0 && now.alive;
}

/**
 * The Resistance cantrip: 1d4 off damage of the chosen type, once per turn. The use is read off the fight
 * log by the turn's round and slot, skipping lines an undo struck through, so undo gives it back.
 */
function resistanceCantrip(db: Db, encounter: EncounterRow, target: Combatant, amount: number, type: string | null): number {
  if (amount <= 0 || !type) return 0;
  const wanted = type.trim().toLowerCase();
  const effect = listEffects(db, encounter.id).find(
    (e) => e.target_id === target.id && /^resistance(\s*\(.*\))?$/i.test(e.name.trim()) && e.damage_type?.trim().toLowerCase() === wanted,
  );
  if (!effect) return 0;
  const turn = db.prepare('SELECT round, turn_index FROM encounter WHERE id = ?').get(encounter.id) as {
    round: number;
    turn_index: number;
  };
  const used = db
    .prepare(
      `SELECT 1 FROM combat_log l
        WHERE l.encounter_id = ? AND l.target_id = ? AND l.kind = 'feature_note' AND l.round = ?
          AND json_extract(l.payload_json, '$.spell') = 'Resistance' AND json_extract(l.payload_json, '$.turn_index') = ?
          AND NOT EXISTS (
            SELECT 1 FROM combat_log u WHERE u.encounter_id = l.encounter_id AND u.kind = 'undo'
               AND l.id BETWEEN json_extract(u.payload_json, '$.reverted_log_ids.from')
                            AND json_extract(u.payload_json, '$.reverted_log_ids.to'))`,
    )
    .get(encounter.id, target.id, turn.round, turn.turn_index);
  if (used) return 0;
  const rolled = rollDamage('1d4', false);
  noteRoll(db, encounter, target, 'other', 'Resistance', rolled);
  const reduced = Math.min(amount, rolled.total);
  logCombat(db, encounter, {
    actor_id: effect.source_id,
    target_id: target.id,
    kind: 'feature_note',
    payload: { spell: 'Resistance', effect_id: effect.id, reduced, roll: rolled.output, turn_index: turn.turn_index },
    text: `Resistance: ${target.name} takes ${reduced} less ${wanted} damage (${rolled.output}).`,
  });
  return reduced;
}

/**
 * One instance of damage, by creature: every part and rider of one hit, or a spell's damage and what rides on
 * it. A creature is in it once the instance has reached it at 0 HP, with the damage it has taken down there.
 */
export type DamageInstance = Map<number, { carried: number }>;

export const damageInstance = (): DamageInstance => new Map();

/**
 * A later part of an instance that already reached this character at 0 HP: temporary hit points soak it first,
 * and what is left only counts toward the instance's massive damage, never toward another failure.
 */
function laterPartAtZero(
  db: Db,
  encounter: EncounterRow,
  target: Combatant,
  characterId: number,
  input: { amount: number; type?: string | null; source?: string },
  applied: number,
  note: string | null,
  carried: number,
  instance: DamageInstance,
): DamageResult {
  const absorbed = target.alive ? Math.min(target.temp_hp, applied) : 0;
  const pc = (amount: number, earlier?: number) =>
    applyPcDamage(db, {
      campaign_id: encounter.campaign_id,
      character_id: characterId,
      amount,
      type: input.type ?? undefined,
      source: input.source,
      mirror: false,
      ...(earlier === undefined ? {} : { carried: earlier }),
    });
  if (absorbed > 0) pc(absorbed);
  const rest = target.alive ? applied - absorbed : 0;
  const total = carried + rest;
  instance.set(target.id, { carried: total });
  // The instance's damage below 0 reaching the maximum is massive damage, which kills whatever the failures say.
  // The part is logged with its own amount; the earlier parts ride along only to weigh the massive damage.
  if (rest > 0 && total >= target.hp_max) pc(rest, carried);
  mirrorCharacter(db, target);
  saveCombatant(db, target);
  return {
    rolled: input.amount,
    applied,
    absorbed_by_temp_hp: absorbed,
    resistance: note,
    hp_current: target.hp_current,
    hp_max: target.hp_max,
    downed: target.hp_current === 0 && target.alive,
    dead: !target.alive,
  };
}

/**
 * Applies damage of one type to one combatant. The PC and companions go through character.ts so their
 * sheets stay the single source of truth; monsters are resolved here against the combatant row.
 */
export function damageCombatant(
  db: Db,
  encounter: EncounterRow,
  target: Combatant,
  input: {
    amount: number;
    type?: string | null;
    source?: string;
    critical?: boolean;
    knock_out?: boolean;
    /** Boon of Irresistible Offense: this damage is not softened by Resistance. */
    ignore_resistance?: boolean;
    /** Overchannel's backlash: neither Resistance nor Immunity softens it. */
    ignore_immunity?: boolean;
    /** The hit or casting this damage is one part of, so a creature at 0 HP owes its failures once for all of it. */
    instance?: DamageInstance;
  },
): DamageResult {
  const read = damageFactor(damageLinesOf(db, target), input.type ?? null);
  // Overchannel's backlash ignores Resistance and Immunity; the Boon of Irresistible Offense only
  // Resistance. Vulnerability is never cancelled by either.
  const immune = read.immune && input.ignore_immunity !== true;
  const resisted = read.resistant && input.ignore_resistance !== true && input.ignore_immunity !== true;
  // The SRD applies a penalty such as the Resistance cantrip's 1d4 before Resistance and Vulnerability.
  const lessened = immune ? 0 : resistanceCantrip(db, encounter, target, input.amount, input.type ?? null);
  // The cantrip rides in the note so every damage line the DM reads says why the number is lower.
  const note =
    [
      lessened > 0 ? `Resistance spell -${lessened}` : null,
      damageNote(read, input.ignore_resistance === true || input.ignore_immunity === true, input.ignore_immunity === true),
    ]
      .filter(Boolean)
      .join(', ') || null;
  // SRD 2024 order: Resistance halves and rounds down first, then Vulnerability doubles what is left.
  const adjust = (amount: number): number => {
    if (immune) return 0;
    const afterResistance = resisted ? Math.floor((amount - lessened) / 2) : amount - lessened;
    return read.vulnerable ? afterResistance * 2 : afterResistance;
  };
  // Pulling the blow: the damage stops at 0 HP, so nobody is killed outright by it.
  const applied = input.knock_out ? Math.min(adjust(input.amount), target.hp_current) : adjust(input.amount);

  const characterId = characterOf(target);
  let knockedOut = false;
  // SRD 5.2.1, Damage at 0 Hit Points: "If you take any damage while you have 0 Hit Points, you suffer a Death
  // Saving Throw failure", two from a Critical Hit; every part of one hit is that one damage, so it owes them once.
  const prior = input.instance?.get(target.id);
  if (characterId && prior && target.hp_current === 0) {
    return laterPartAtZero(db, encounter, target, characterId, input, applied, note, prior.carried, input.instance!);
  }
  const hpBefore = target.hp_current;
  if (characterId) {
    const pcResult = applyPcDamage(db, {
      campaign_id: encounter.campaign_id,
      character_id: characterId,
      amount: applied,
      type: input.type ?? undefined,
      source: input.source,
      critical: input.critical,
      mirror: false,
    });
    // 2024 Knock Out: a pulled blow that lands leaves them at 1 HP and Unconscious, not dying at 0.
    // Only a blow that lands, though - hitting someone already at 0 costs them death saves
    // (2024: an automatic critical, two failures), it does not tuck them in.
    knockedOut = input.knock_out === true && applied > 0 && pcResult.hp_current === 0 && pcResult.status !== 'dead';
    if (knockedOut) {
      // Healing to 1 HP clears the Unconscious the blow just gave them, so it goes back on the sheet.
      healPc(db, { campaign_id: encounter.campaign_id, character_id: characterId, amount: 1, mirror: false });
      setPcCondition(db, {
        campaign_id: encounter.campaign_id,
        character_id: characterId,
        condition: 'unconscious',
        active: true,
        mirror: false,
      });
      fallUnconscious(db, encounter, target);
    } else if (pcResult.hp_current === 0 && pcResult.status !== 'dead') {
      // A character dropped to 0 has the Unconscious condition, which brings Prone with it; a dead one
      // is a corpse and keeps neither.
      fallUnconscious(db, encounter, target);
    }
    mirrorCharacter(db, target);
    saveCombatant(db, target);
    if (knockedOut) logKnockOut(db, encounter, target);
    // Reaching them at 0, or dropping them there, puts them in the instance with what got past their hit points.
    const below = applied - pcResult.absorbed_by_temp_hp - hpBefore;
    if (input.instance && !knockedOut && target.hp_current === 0 && below >= 0 && (hpBefore > 0 || below > 0)) {
      input.instance.set(target.id, { carried: below });
    }
    return {
      rolled: input.amount,
      applied,
      absorbed_by_temp_hp: pcResult.absorbed_by_temp_hp,
      resistance: note,
      hp_current: target.hp_current,
      hp_max: target.hp_max,
      downed: target.hp_current === 0 && target.alive,
      dead: !target.alive,
    };
  }

  const absorbed = Math.min(target.temp_hp, applied);
  target.temp_hp -= absorbed;
  const remaining = applied - absorbed;
  // A party ally with no sheet falls Unconscious and makes death saves as a character does; enemies and
  // neutrals die at 0 HP.
  const diesAtZero = target.kind === 'monster' && target.team !== 'party';
  if (remaining > 0 && target.hp_current === 0 && !diesAtZero) {
    // Damage at 0 HP undoes a stabilisation and costs a death save, two on a critical, once per instance; the
    // instance's damage down here reaching the maximum is massive damage, which still kills.
    target.flags = { ...target.flags, stable: undefined };
    if (!prior) target.death_saves.failures += input.critical ? 2 : 1;
    const carried = (prior?.carried ?? 0) + remaining;
    input.instance?.set(target.id, { carried });
    if (target.death_saves.failures >= 3 || carried >= target.hp_max) target.alive = false;
  } else if (remaining > 0) {
    const after = target.hp_current - remaining;
    if (after <= 0) {
      target.hp_current = 0;
      if (!input.knock_out && !diesAtZero) input.instance?.set(target.id, { carried: -after });
      if (input.knock_out) {
        // 2024 Knock Out: 1 HP and Unconscious, and it starts a Short Rest; no stable flag is needed.
        target.hp_current = 1;
        fallUnconscious(db, encounter, target);
        target.death_saves = { successes: 0, failures: 0 };
        target.flags = { ...target.flags, stable: undefined };
        knockedOut = true;
      } else if (diesAtZero || -after >= target.hp_max) target.alive = false;
      else {
        fallUnconscious(db, encounter, target);
        target.death_saves = { successes: 0, failures: 0 };
      }
    } else {
      target.hp_current = after;
    }
  }
  // A corpse is dead, not unconscious: it keeps neither the Unconscious nor the Prone a fall would add.
  if (!target.alive) target.conditions = target.conditions.filter((c) => c !== 'unconscious' && c !== 'prone');
  saveCombatant(db, target);
  if (knockedOut) logKnockOut(db, encounter, target);
  return {
    rolled: input.amount,
    applied,
    absorbed_by_temp_hp: absorbed,
    resistance: note,
    hp_current: target.hp_current,
    hp_max: target.hp_max,
    downed: target.hp_current === 0 && target.alive,
    dead: !target.alive,
  };
}

/**
 * Reads the hit points back into a combatant object the caller is still holding. Anything that heals or
 * hurts the actor itself writes the stored row, and saving the stale object afterwards would undo it.
 */
export function refreshVitals(db: Db, encounter: EncounterRow, combatant: Combatant): void {
  const fresh = getCombatant(db, encounter.id, combatant.id);
  combatant.hp_current = fresh.hp_current;
  combatant.hp_max = fresh.hp_max;
  combatant.temp_hp = fresh.temp_hp;
  combatant.conditions = fresh.conditions;
  combatant.death_saves = fresh.death_saves;
  combatant.alive = fresh.alive;
}

export function healCombatant(db: Db, encounter: EncounterRow, target: Combatant, amount: number): void {
  const characterId = characterOf(target);
  if (characterId) {
    healPc(db, { campaign_id: encounter.campaign_id, character_id: characterId, amount, mirror: false });
    mirrorCharacter(db, target);
  } else {
    target.hp_current = Math.min(target.hp_max, target.hp_current + amount);
    if (target.hp_current > 0) {
      target.conditions = target.conditions.filter((c) => c !== 'unconscious');
      target.death_saves = { successes: 0, failures: 0 };
      target.flags = { ...target.flags, stable: undefined };
    }
  }
  saveCombatant(db, target);
}

/** Stabilises a party ally with no sheet at 0 HP: no more death saves until damage or healing lands. */
export function stabilizeCombatant(db: Db, input: { campaign_id: number; combatant_id: number; source?: string }) {
  return underSnapshot(db, requireEncounter(db, input.campaign_id), 'condition', () => runStabilizeCombatant(db, input));
}

function runStabilizeCombatant(db: Db, input: { campaign_id: number; combatant_id: number; source?: string }) {
  const encounter = requireEncounter(db, input.campaign_id);
  const target = getCombatant(db, encounter.id, input.combatant_id);
  if (!target.alive) {
    throw refusal('rules', `${target.name} is already dead`, 'Pass the combatant_id of a dying or knocked-out creature.');
  }
  // A knocked-out creature (1+ HP and Unconscious) wakes on first aid rather than stabilizing death saves.
  if (target.hp_current > 0 && target.conditions.includes('unconscious')) {
    dropCondition(db, encounter, target, 'unconscious');
    const log = [
      logCombat(db, encounter, {
        target_id: target.id,
        kind: 'stabilize',
        payload: { woken: true, source: input.source ?? null },
        text: `${target.name} wakes up${input.source ? ` from ${input.source}` : ''}: no longer unconscious.`,
      }),
    ];
    return finish(db, encounter, 'condition', `${target.name} wakes up.`, log, {
      combatant_id: target.id,
      woken: true,
      hp_current: target.hp_current,
      conditions: target.conditions,
    });
  }
  if (characterOf(target)) {
    throw refusal(
      'rules',
      `${target.name} keeps their death saves on a character sheet`,
      `Re-call with character_id ${target.character_id} instead of combatant_id.`,
    );
  }
  if (target.team !== 'party') {
    throw refusal(
      'rules',
      `${target.name} is not on the party's team, so it dies at 0 HP`,
      'Pass the combatant_id of a party ally at 0 HP.',
    );
  }
  if (target.hp_current > 0) {
    throw refusal(
      'rules',
      `${target.name} is at ${target.hp_current} HP and is not dying`,
      'Pass the combatant_id of a party ally at 0 HP or a knocked-out unconscious creature.',
    );
  }
  target.flags = { ...target.flags, stable: true };
  target.death_saves = { successes: 0, failures: 0 };
  saveCombatant(db, target);
  const log = [
    logCombat(db, encounter, {
      target_id: target.id,
      kind: 'stabilize',
      payload: { stable: true, source: input.source ?? null },
      text: `${target.name} is stabilised${input.source ? ` by ${input.source}` : ''}: still unconscious at 0 HP, but no longer dying. Damage starts the death saves again; healing wakes them.`,
    }),
  ];
  return finish(db, encounter, 'condition', `${target.name} is stable.`, log, {
    combatant_id: target.id,
    stable: true,
    hp_current: target.hp_current,
    conditions: target.conditions,
  });
}

/** Ends the condition effects holding this condition on a creature, and what the creature held for them; the caller saves. */
export function endConditionEffects(db: Db, encounterId: number, holder: Combatant, condition: string): number[] {
  const ids = (
    db
      .prepare("SELECT id FROM effect WHERE encounter_id = ? AND target_id = ? AND kind = 'condition' AND name = ? AND active = 1")
      .all(encounterId, holder.id, condition) as Array<{ id: number }>
  ).map((row) => row.id);
  db.prepare(
    "UPDATE effect SET active = 0 WHERE encounter_id = ? AND target_id = ? AND kind = 'condition' AND name = ?",
  ).run(encounterId, holder.id, condition);
  releaseEffectHolds(holder, ids);
  return ids;
}

/** Takes one condition off a combatant and its sheet, and ends the effects that were holding it there. */
export function dropCondition(db: Db, encounter: EncounterRow, target: Combatant, condition: string): void {
  const fresh = getCombatant(db, encounter.id, target.id);
  fresh.conditions = fresh.conditions.filter((c) => c !== condition);
  const ended = endConditionEffects(db, encounter.id, fresh, condition);
  saveCombatant(db, fresh);
  const characterId = characterOf(fresh);
  if (characterId && conditionNames().includes(condition)) {
    setPcCondition(db, {
      campaign_id: encounter.campaign_id,
      character_id: characterId,
      condition,
      active: false,
      mirror: false,
    });
    mirrorCharacter(db, fresh);
    saveCombatant(db, fresh);
  }
  target.conditions = fresh.conditions;
  releaseEffectHolds(target, ended);
}
