// Drives a window-run fight: the runner plays every turn the player does not click for, until a party turn waits or the fight ends.
import { bus } from '../core/bus.js';
import { resolvePendingRoll, RollError, type PendingRollRow } from '../core/rolls.js';
import type { Db } from '../db/connection.js';
import { isIncapacitated } from './conditions.js';
import { advanceTurn, endEncounter } from './engine.js';
import { defeatKind } from './foe-nature.js';
import { answerPendingReaction, PASS, ReactionError, type PendingReaction } from './reactions.js';
import { runTurn } from './runner.js';
import { activeCombatant, activeEncounter, listCombatants, type Combatant, type EncounterRow } from './state.js';
import { dropAllSnapshots } from './undo.js';

/** Turns one drive may play before it stops at a turn boundary, so a fight nobody can win never spins forever. */
const STEP_CAP = 200;

const standing = (c: Combatant): boolean => c.alive && c.hp_current > 0;

/** Who plays the active combatant: the runner, a plain turn end for one who can do nothing, or the player. */
function whoPlays(encounter: EncounterRow, active: Combatant): 'runner' | 'pass' | 'player' {
  if (active.kind === 'monster' || active.team !== 'party') return 'runner';
  if (encounter.auto_party === 1) return 'runner';
  // Down (its death save made as the turn opened) or incapacitated: nothing to click, so the turn passes.
  if (!standing(active) || isIncapacitated(active.conditions)) return 'pass';
  return 'player';
}

/**
 * Ends the fight once a side has nobody standing: victory when no enemy stands, else defeat when no party
 * member does, with what the strongest foe left standing does with them (a house rule, see foe-nature).
 */
function endIfDecided(db: Db, encounter: EncounterRow): boolean {
  const all = listCombatants(db, encounter.id);
  const foes = all.filter((c) => c.team === 'enemy' && standing(c));
  if (foes.length === 0) {
    endEncounter(db, { campaign_id: encounter.campaign_id, outcome: 'victory' });
    return true;
  }
  if (all.some((c) => c.team === 'party' && standing(c))) return false;
  const leader = foes.reduce((best, c) => ((c.stat_block?.cr ?? 0) > (best.stat_block?.cr ?? 0) ? c : best));
  endEncounter(db, { campaign_id: encounter.campaign_id, outcome: 'defeat' }, { defeat: defeatKind(leader.stat_block), by: leader.name });
  return true;
}

/** While the window watches, the party's roll cards are answered at once the way the auto timeout would, and reaction cards let go. */
function answerWhileWatching(db: Db, campaignId: number): () => void {
  return bus.subscribe((event) => {
    if (event.campaign_id !== campaignId) return;
    if (event.kind !== 'pending_roll' && event.kind !== 'pending_reaction') return;
    if (activeEncounter(db, campaignId)?.auto_party !== 1) return;
    if (event.kind === 'pending_reaction') {
      try {
        answerPendingReaction(db, (event.payload as PendingReaction).id, PASS, 'auto');
      } catch (err) {
        if (!(err instanceof ReactionError)) throw err;
      }
      return;
    }
    try {
      resolvePendingRoll(db, (event.payload as PendingRollRow).id, undefined, 'auto');
    } catch (err) {
      // Already answered by a click that got there first: the waiting call reads that answer instead.
      if (!(err instanceof RollError)) throw err;
    }
  });
}

const nextTick = (): Promise<void> => new Promise((resolve) => setImmediate(resolve));

/**
 * In an active window-run fight, plays on until a party member the player controls can act or the fight ends.
 * The caller holds the campaign's combat lock; a chat-run fight, or nothing to do, leaves everything as it was.
 */
export async function driveFight(db: Db, campaignId: number): Promise<void> {
  const opened = activeEncounter(db, campaignId);
  if (!opened || opened.driver !== 'window') return;
  const stopAnswering = answerWhileWatching(db, campaignId);
  try {
    for (let steps = 0; ; steps += 1) {
      const encounter = activeEncounter(db, campaignId);
      if (!encounter || encounter.id !== opened.id) return;
      if (endIfDecided(db, encounter)) return;
      const active = activeCombatant(listCombatants(db, encounter.id), encounter.turn_index);
      if (!active) return;
      const who = whoPlays(encounter, active);
      if (who === 'player') return;
      if (steps >= STEP_CAP) {
        console.error(new Date().toISOString(), `fight ${encounter.id} in campaign ${campaignId}: the drive stopped after ${STEP_CAP} turns.`);
        return;
      }
      if (who === 'runner') await runTurn(db, campaignId);
      else await advanceTurn(db, campaignId);
      // The window's undo never reaches into a turn the engine played, nor back past the turn now starting.
      dropAllSnapshots(db, encounter.id);
      // Each step reaches the window as its own event before the next one runs.
      await nextTick();
    }
  } finally {
    stopAnswering();
  }
}
