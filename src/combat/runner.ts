// The basic turn runner: one whole turn for a combatant the player does not click for, played through the engine's own calls.
import { mixSeed, rngPick, seededRng } from '../core/dice.js';
import type { Db } from '../db/connection.js';
import type { StatBlockAction } from '../srd/data.js';
import { actionsFor, legalActions } from './actions.js';
import { isIncapacitated } from './conditions.js';
import { sheetOf } from './engine-core.js';
import { advanceTurn, attack, moveToken, useAction } from './engine.js';
import { feedsOnFallen, strikesTheFallen } from './foe-nature.js';
import { canStand, distanceBetween, hasLineOfSight, planMove, reachableCells, type Point } from './grid.js';
import { opportunityPauses, walkBudget } from './movement.js';
import {
  askReaction,
  asksThePlayer,
  letGoThisRound,
  offerCards,
  opportunityCard,
  playerReacts,
  type OfferingResult,
  type ReactionCall,
} from './reactions.js';
import {
  activeCombatant,
  activeEncounter,
  encounterMap,
  getCombatant,
  listCombatants,
  type Combatant,
  type CombatLogEntry,
  type EncounterRow,
  type Team,
} from './state.js';

/** Swings one runner turn may take, whatever the engine keeps offering. */
const MAX_SWINGS = 8;
/** Legs one move may take between the pauses for opportunity attacks. */
const MAX_MOVE_LEGS = 8;
/** Plenty of feet for "how far is the walk", as tacticsBetween measures it. */
const PATH_BUDGET_FT = 1000;

const standing = (c: Combatant): boolean => c.alive && c.hp_current > 0;

/** A plain Error is an engine refusal; these are programming slips and must not read as one. */
export const isSlip = (err: unknown): boolean =>
  err instanceof TypeError || err instanceof ReferenceError || err instanceof RangeError;

function swallowRefusal(err: unknown): void {
  if (isSlip(err) || !(err instanceof Error)) throw err;
}

const opposing = (team: Team): Team | null => (team === 'party' ? 'enemy' : team === 'enemy' ? 'party' : null);

interface Weapon {
  name: string;
  action: StatBlockAction;
}

/** The attacks the engine offers this combatant right now, in its own order, with their reach and range. */
function weaponsOf(db: Db, self: Combatant): Weapon[] {
  const sheet = sheetOf(db, self);
  const all = actionsFor(self, sheet);
  return legalActions(self, sheet)
    .filter((a) => a.id.startsWith('attack:'))
    .map((a) => a.id.slice('attack:'.length))
    .flatMap((name) => {
      const action = all.find((one) => one.name === name);
      return action ? [{ name, action }] : [];
    });
}

/** Whether this weapon reaches the target from where the attacker stands; long range only when asked. */
function reaches(encounter: EncounterRow, from: Combatant, target: Combatant, action: StatBlockAction, long: boolean): boolean {
  const away = distanceBetween(from, target);
  if (action.kind === 'melee_weapon_attack') return away <= (action.reach_ft ?? 5);
  const range = long ? (action.long_range_ft ?? action.range_ft ?? 0) : (action.range_ft ?? 0);
  return away <= range && hasLineOfSight(encounterMap(encounter), from, target);
}

const canHit = (encounter: EncounterRow, from: Combatant, target: Combatant, weapons: Weapon[], long: boolean): boolean =>
  weapons.some((w) => reaches(encounter, from, target, w.action, long));

/** The generator for this combatant's picks this round, keyed from the fight's seed. */
const rngFor = (encounter: EncounterRow, self: Combatant): (() => number) =>
  seededRng(mixSeed(encounter.seed, encounter.round, self.id));

/**
 * The foe to go for: those it can strike this turn first, then (for one that feeds on the fallen) the downed,
 * then the cheapest walk, a seeded pick breaking ties. A downed foe counts only when foe-nature says so.
 */
function pickTarget(
  db: Db,
  encounter: EncounterRow,
  self: Combatant,
  weapons: Weapon[],
  rng: () => number,
  hereOnly = false,
): Combatant | null {
  const side = opposing(self.team);
  if (!side) return null;
  const combatants = listCombatants(db, encounter.id);
  const map = encounterMap(encounter);
  const scored = combatants
    .filter((c) => c.team === side && c.alive)
    .map((c) => {
      if (canHit(encounter, self, c, weapons, hereOnly)) return { c, cost: 0 };
      if (hereOnly) return { c, cost: null };
      const plan = planMove(map, combatants, self, { x: c.x, y: c.y }, PATH_BUDGET_FT, true);
      return { c, cost: plan.reached ? plan.cost_ft : null };
    })
    .filter((s): s is { c: Combatant; cost: number } => s.cost !== null);
  const thisTurn = (cost: number): boolean => cost <= self.movement_left;
  const standingNear = scored.some((s) => standing(s.c) && thisTurn(s.cost));
  const fallen = strikesTheFallen(self, standingNear);
  const eligible = scored.filter((s) => standing(s.c) || fallen);
  if (eligible.length === 0) return null;
  const feeds = feedsOnFallen(self.stat_block);
  const rank = (s: { c: Combatant; cost: number }): number[] => [
    thisTurn(s.cost) ? 0 : 1,
    feeds && !standing(s.c) ? 0 : 1,
    s.cost,
  ];
  const order = (a: number[], b: number[]): number => {
    for (let i = 0; i < a.length; i += 1) if (a[i] !== b[i]) return a[i]! - b[i]!;
    return 0;
  };
  eligible.sort((a, b) => order(rank(a), rank(b)));
  const best = rank(eligible[0]!);
  const tied = eligible.filter((s) => order(rank(s), best) === 0);
  return rngPick(rng, tied).c;
}

/** The cheapest cell within this turn's movement from which one of its weapons reaches the target, or null. */
function approachCell(encounter: EncounterRow, db: Db, self: Combatant, target: Combatant, weapons: Weapon[], rng: () => number): Point | null {
  const combatants = listCombatants(db, encounter.id);
  const cells = reachableCells(encounterMap(encounter), combatants, self, self.movement_left).filter((cell) =>
    canHit(encounter, { ...self, x: cell.x, y: cell.y }, target, weapons, false),
  );
  if (cells.length === 0) return null;
  const cheapest = Math.min(...cells.map((c) => c.cost_ft));
  const pick = rngPick(
    rng,
    cells.filter((c) => c.cost_ft === cheapest),
  );
  return { x: pick.x, y: pick.y };
}

/** Takes the reaction a card's answer chose, as an ordinary engine call; a refusal costs nothing and takes nothing. */
async function takeReaction(db: Db, campaignId: number, call: ReactionCall): Promise<CombatLogEntry[]> {
  let done: { log: CombatLogEntry[] };
  try {
    done =
      call.kind === 'attack'
        ? await attack(db, {
            campaign_id: campaignId,
            attacker_id: call.attacker_id,
            target_id: call.target_id,
            action_name: call.action_name,
            out_of_turn: true,
            reason: call.reason,
          })
        : await useAction(db, {
            campaign_id: campaignId,
            actor_id: call.actor_id,
            action_name: call.action_name,
            ...(call.target_id === undefined ? {} : { target_id: call.target_id }),
            out_of_turn: true,
            reason: call.reason,
          });
  } catch (err) {
    swallowRefusal(err);
    return [];
  }
  return [...done.log, ...(await answerOffers(db, campaignId, done))];
}

/**
 * The reactions an engine result offers party members the player clicks for, each raised as a card in the
 * engine's order and taken as chosen. Nothing is asked in a chat-run fight or while the window watches.
 */
export async function answerOffers(db: Db, campaignId: number, result: object): Promise<CombatLogEntry[]> {
  const opened = activeEncounter(db, campaignId);
  if (!asksThePlayer(opened)) return [];
  const log: CombatLogEntry[] = [];
  for (const card of offerCards(db, opened, result as OfferingResult)) {
    const encounter = activeEncounter(db, campaignId);
    if (!asksThePlayer(encounter) || encounter.id !== opened.id) break;
    const call = await askReaction(db, encounter, card);
    if (call) log.push(...(await takeReaction(db, campaignId, call)));
  }
  return log;
}

/** A party member whose reach an enemy's move leaves: a card asks the player whether to strike, and the answer is taken. */
export async function offerPartyReaction(db: Db, campaignId: number, reactorId: number, moverId: number): Promise<CombatLogEntry[]> {
  const encounter = activeEncounter(db, campaignId);
  if (!asksThePlayer(encounter)) return [];
  // A chance the engine already let go for the player (a restart) is not asked again this round.
  if (letGoThisRound(db, encounter, reactorId, moverId)) return [];
  const card = opportunityCard(db, getCombatant(db, encounter.id, reactorId), getCombatant(db, encounter.id, moverId));
  if (!card) return [];
  const call = await askReaction(db, encounter, card);
  return call ? takeReaction(db, campaignId, call) : [];
}

/** An opportunity attack the engine takes on a mover leaving its reach, with its first melee attack the engine accepts. */
async function opportunityAttack(db: Db, campaignId: number, reactor: Combatant, mover: Combatant): Promise<CombatLogEntry[]> {
  const melee = actionsFor(reactor, sheetOf(db, reactor)).filter((a) => a.kind === 'melee_weapon_attack');
  for (const weapon of melee) {
    let done: Awaited<ReturnType<typeof attack>>;
    try {
      done = await attack(db, {
        campaign_id: campaignId,
        attacker_id: reactor.id,
        target_id: mover.id,
        action_name: weapon.name,
        out_of_turn: true,
        reason: `opportunity attack as ${mover.name} leaves its reach`,
      });
    } catch (err) {
      swallowRefusal(err);
      continue;
    }
    return [...done.log, ...(await answerOffers(db, campaignId, done))];
  }
  return [];
}

export type MoveResult = ReturnType<typeof moveToken>;

/**
 * The cell the rest of a move stops on to give the first creature not yet asked on this move its chance,
 * by the planner move_token uses; null when nobody is left to ask or the walk cannot stop short of them.
 */
function nextUnaskedEdge(db: Db, encounter: EncounterRow, moverId: number, to: Point, asked: Set<number>): Point | null {
  const combatants = listCombatants(db, encounter.id);
  const mover = combatants.find((c) => c.id === moverId);
  if (!mover) return null;
  const map = encounterMap(encounter);
  const { dragged, speed_limit: budget } = walkBudget(mover, combatants);
  const plan = planMove(map, combatants, mover, to, budget);
  if (plan.path.length === 0) return null;
  const later = opportunityPauses(db, map, combatants, mover, plan.path, dragged).pending.filter((p) => !asked.has(p.combatant.id));
  if (later.length === 0) return null;
  let stop = Math.min(...later.map((p) => p.index)) - 1;
  while (stop >= 0 && !canStand(map, combatants, mover, plan.path[stop]!.x, plan.path[stop]!.y)) stop -= 1;
  return stop < 0 ? null : { x: plan.path[stop]!.x, y: plan.path[stop]!.y };
}

/**
 * One move to its end: each creature the mover leaves takes its opportunity attack (a party member the player
 * clicks for is asked on a card), then the move goes on while it can.
 */
export async function moveWithReactions(
  db: Db,
  campaignId: number,
  moverId: number,
  dest: { to: Point } | { toward: number },
): Promise<{ result: MoveResult; log: CombatLogEntry[]; reacted: Array<{ id: number; name: string }>; interrupted: boolean }> {
  let result = moveToken(db, { campaign_id: campaignId, combatant_id: moverId, ...dest });
  const log = [...result.log];
  const reacted: Array<{ id: number; name: string }> = [];
  // Everyone who has had their chance on this move; a reach the walk leaves later is still asked about.
  const asked = new Set<number>();
  const interrupted = Boolean(result.paused_for_reactions);
  for (let leg = 1; leg < MAX_MOVE_LEGS && result.paused_for_reactions && result.remaining_target; leg += 1) {
    const encounter = activeEncounter(db, campaignId);
    if (!encounter) break;
    for (const pause of result.paused_for_reactions) {
      asked.add(pause.id);
      const reactor = getCombatant(db, encounter.id, pause.id);
      // While the window watches, the engine takes a party member's chance as it takes a foe's.
      const lines =
        playerReacts(reactor) && asksThePlayer(activeEncounter(db, campaignId))
          ? await offerPartyReaction(db, campaignId, reactor.id, moverId)
          : await opportunityAttack(db, campaignId, reactor, getCombatant(db, encounter.id, moverId));
      if (lines.length > 0) reacted.push({ id: reactor.id, name: reactor.name });
      log.push(...lines);
    }
    const mover = getCombatant(db, encounter.id, moverId);
    if (!standing(mover) || mover.movement_left <= 0) break;
    // A reactor that let its chance go would hold the mover at the same edge again, so the walk waives past it:
    // to the edge of the next reach not yet asked about, or to the end when there is none.
    const unspent = result.paused_for_reactions.some((p) => !getCombatant(db, encounter.id, p.id).reaction_used);
    const target = result.remaining_target;
    const edge = unspent ? nextUnaskedEdge(db, encounter, moverId, target, asked) : null;
    try {
      if (edge) {
        // The edge is a stop on the way, not the cell the move was for.
        result = { ...moveToken(db, { campaign_id: campaignId, combatant_id: moverId, to: edge, waive_reactions: true }), reached_target: false };
        log.push(...result.log);
        const walked = getCombatant(db, encounter.id, moverId);
        if (!standing(walked) || walked.movement_left <= 0) break;
      }
      result = moveToken(db, {
        campaign_id: campaignId,
        combatant_id: moverId,
        to: target,
        ...(unspent && !edge ? { waive_reactions: true } : {}),
      });
      log.push(...result.log);
    } catch (err) {
      swallowRefusal(err);
      break;
    }
  }
  return { result, log, reacted, interrupted };
}

/** What one runner turn chose, for the log reader and the tests. */
export interface RunnerTurn {
  actor_id: number;
  target_id: number | null;
  moved_to: Point | null;
  swings: number;
}

/**
 * Plays the active combatant's whole turn: pick a foe, close in if it must, attack while the engine offers an
 * attack, then end the turn with exactly one advance_turn. Every refusal on the way is taken as "try the next thing".
 */
export async function runTurn(db: Db, campaignId: number): Promise<RunnerTurn> {
  const encounter = activeEncounter(db, campaignId);
  if (!encounter) throw new Error('There is no fight running in this campaign. Start one first.');
  const self = activeCombatant(listCombatants(db, encounter.id), encounter.turn_index);
  if (!self) throw new Error('This fight has nobody in it. Add a combatant first.');
  const turn: RunnerTurn = { actor_id: self.id, target_id: null, moved_to: null, swings: 0 };
  try {
    await playTurn(db, campaignId, encounter, self, turn);
  } finally {
    // Exactly one turn end, whatever the turn did or was refused.
    if (activeEncounter(db, campaignId)?.id === encounter.id) await advanceTurn(db, campaignId);
  }
  return turn;
}

async function playTurn(db: Db, campaignId: number, encounter: EncounterRow, self: Combatant, turn: RunnerTurn): Promise<void> {
  if (!standing(self) || isIncapacitated(self.conditions)) return;
  // One with no attack to make stands where it is: a practice dummy stays a dummy.
  if (weaponsOf(db, self).length === 0) return;
  const rng = rngFor(encounter, self);
  let target = pickTarget(db, encounter, self, weaponsOf(db, self), rng);
  if (!target) return;
  turn.target_id = target.id;

  if (!canHit(encounter, self, target, weaponsOf(db, self), false)) {
    const cell = approachCell(encounter, db, self, target, weaponsOf(db, self), rng);
    try {
      const moved = await moveWithReactions(db, campaignId, self.id, cell ? { to: cell } : { toward: target.id });
      turn.moved_to = moved.result.position;
    } catch (err) {
      // Blocked, frightened or out of movement: it stays and swings if it can.
      swallowRefusal(err);
    }
  }

  for (let swing = 0; swing < MAX_SWINGS; swing += 1) {
    if (activeEncounter(db, campaignId)?.id !== encounter.id) return;
    const me = getCombatant(db, encounter.id, self.id);
    if (!standing(me) || isIncapacitated(me.conditions)) return;
    const weapons = weaponsOf(db, me);
    if (weapons.length === 0) return;
    // The same foe while it stands within reach; otherwise whoever the rules allow from here.
    const current = getCombatant(db, encounter.id, target.id);
    const foe = standing(current) && canHit(encounter, me, current, weapons, true) ? current : pickTarget(db, encounter, me, weapons, rng, true);
    if (!foe) return;
    target = foe;
    const options = weapons.filter((w) => reaches(encounter, me, foe, w.action, true));
    let swung = false;
    for (const weapon of options) {
      let done: Awaited<ReturnType<typeof attack>>;
      try {
        done = await attack(db, { campaign_id: campaignId, attacker_id: me.id, target_id: foe.id, action_name: weapon.name });
      } catch (err) {
        swallowRefusal(err);
        continue;
      }
      swung = true;
      turn.swings += 1;
      // A class reaction the blow opens to a party member is asked before the next swing.
      await answerOffers(db, campaignId, done);
      break;
    }
    if (!swung) return;
  }
}
