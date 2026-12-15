// Combat engine: finding places to stand and moving tokens.
import type { Db } from '../db/connection.js';
import { actionsFor } from './actions.js';
import { isIncapacitated, speedZeroBy } from './conditions.js';
import {
  canStand,
  cellsOf,
  CELL_FT,
  distanceToPoint,
  coverBetween,
  COVER_ORDER,
  distanceBetween,
  hasLineOfSight,
  planMove,
  reachableCells,
  type Cover,
  type Point,
  type SizeCode,
} from './grid.js';
import { featureCells, type BattleMap } from './map.js';
import { dropSnapshot, lastSnapshot, underSnapshot } from './undo.js';
import {
  encounterMap,
  getCombatant,
  listCombatants,
  logCombat,
  requireEncounter,
  saveCombatant,
  type Combatant,
  type EncounterRow,
} from './state.js';
import { finish, sheetOf } from './engine-core.js';
import { requireTurn, requireReaction, reactionText, recordTurnDone, requireTurnLimit } from './resources.js';
import { frighteners } from './d20.js';
import { perceives } from './perception.js';

// --- finding a place to stand ----------------------------------------------

/** What the caller wants out of a cell: the fields find_position and move_token both take. */
export interface PositionIntent {
  cover_from?: number;
  line_of_sight_to?: number;
  within_reach_of?: number;
  within_range_ft_of?: { combatant_id: number; range_ft: number };
  adjacent_to_feature?: string;
  max_ft?: number;
}

export interface PositionCandidate extends Point {
  cost_ft: number;
  cover_from_target: Cover | null;
  line_of_sight: boolean | null;
  distance_ft_to_target: number | null;
  note: string;
}

export const hasIntent = (intent: PositionIntent): boolean =>
  intent.cover_from !== undefined ||
  intent.line_of_sight_to !== undefined ||
  intent.within_reach_of !== undefined ||
  intent.within_range_ft_of !== undefined ||
  intent.adjacent_to_feature !== undefined;

/** The combatant a candidate is measured against: the first one the intent names. */
const intentTarget = (intent: PositionIntent): number | null =>
  intent.cover_from ??
  intent.line_of_sight_to ??
  intent.within_reach_of ??
  intent.within_range_ft_of?.combatant_id ??
  null;

/** A cell is beside a feature when it is one of the feature's own cells or touches one, never merely inside its box. */
function besideFeature(map: BattleMap, cell: Point, wanted: string): boolean {
  const needle = wanted.trim().toLowerCase();
  return map.features.some(
    (f) =>
      (f.kind.includes(needle) || f.label.toLowerCase().includes(needle)) &&
      featureCells(map, f).some((own) => Math.abs(own.x - cell.x) <= 1 && Math.abs(own.y - cell.y) <= 1),
  );
}

/** Every cell in reach that satisfies the intent, best cover first, then the shortest walk. */
export function findPositions(
  db: Db,
  input: { campaign_id: number; combatant_id: number; limit?: number } & PositionIntent,
): { combatant_id: number; budget_ft: number; candidates: PositionCandidate[]; reason: string | null } {
  const encounter = requireEncounter(db, input.campaign_id);
  const mover = getCombatant(db, encounter.id, input.combatant_id);
  const combatants = listCombatants(db, encounter.id);
  const map = encounterMap(encounter);
  const budget = input.max_ft ?? mover.movement_left;
  const targetId = intentTarget(input);
  const target = targetId === null ? null : getCombatant(db, encounter.id, targetId);
  const reach = reachOf(db, mover);

  const candidates: PositionCandidate[] = [];
  for (const cell of reachableCells(map, combatants, mover, budget)) {
    const standing = { ...mover, x: cell.x, y: cell.y };
    const others = combatants.map((c) => (c.id === mover.id ? standing : c));
    const named = (id: number): Combatant => others.find((c) => c.id === id) ?? getCombatant(db, encounter.id, id);
    const notes: string[] = [];
    let ok = true;

    let cover: Cover | null = null;
    if (input.cover_from !== undefined) {
      const from = named(input.cover_from);
      cover = coverBetween(map, others, from, standing).cover;
      if (cover === 'none') ok = false;
      else notes.push(`${cover.replace('_', '-')} cover from ${from.name}`);
    }
    let sight: boolean | null = null;
    if (ok && input.line_of_sight_to !== undefined) {
      const to = named(input.line_of_sight_to);
      sight = hasLineOfSight(map, standing, to);
      if (!sight) ok = false;
      else notes.push(`line of sight to ${to.name}`);
    }
    if (ok && input.within_reach_of !== undefined) {
      const to = named(input.within_reach_of);
      if (distanceBetween(standing, to) > reach) ok = false;
      else notes.push(`within ${reach} ft reach of ${to.name}`);
    }
    if (ok && input.within_range_ft_of !== undefined) {
      const to = named(input.within_range_ft_of.combatant_id);
      const away = distanceBetween(standing, to);
      if (away > input.within_range_ft_of.range_ft) ok = false;
      else notes.push(`${away} ft from ${to.name}, inside ${input.within_range_ft_of.range_ft} ft`);
    }
    if (ok && input.adjacent_to_feature !== undefined) {
      if (!besideFeature(map, cell, input.adjacent_to_feature)) ok = false;
      else notes.push(`beside the ${input.adjacent_to_feature}`);
    }
    if (!ok) continue;

    const measured = target === null ? null : others.find((c) => c.id === target.id)!;
    candidates.push({
      x: cell.x,
      y: cell.y,
      cost_ft: cell.cost_ft,
      cover_from_target: cover ?? (measured ? coverBetween(map, others, measured, standing).cover : null),
      line_of_sight: sight ?? (measured ? hasLineOfSight(map, standing, measured) : null),
      distance_ft_to_target: measured ? distanceBetween(standing, measured) : null,
      note: `${cell.cost_ft} ft away${notes.length ? `: ${notes.join(', ')}` : ''}.`,
    });
  }

  candidates.sort(
    (a, b) =>
      COVER_ORDER.indexOf(b.cover_from_target ?? 'none') - COVER_ORDER.indexOf(a.cover_from_target ?? 'none') ||
      a.cost_ft - b.cost_ft ||
      a.x - b.x ||
      a.y - b.y,
  );
  const limited = candidates.slice(0, input.limit ?? 5);
  const name = (id: number): string => getCombatant(db, encounter.id, id).name;
  const wanted: string[] = [];
  if (input.cover_from !== undefined) wanted.push(`cover from ${name(input.cover_from)}`);
  if (input.line_of_sight_to !== undefined) wanted.push(`line of sight to ${name(input.line_of_sight_to)}`);
  if (input.within_reach_of !== undefined) wanted.push(`${reach} ft reach of ${name(input.within_reach_of)}`);
  if (input.within_range_ft_of !== undefined) {
    wanted.push(`${input.within_range_ft_of.range_ft} ft of ${name(input.within_range_ft_of.combatant_id)}`);
  }
  if (input.adjacent_to_feature !== undefined) wanted.push(`a cell beside the ${input.adjacent_to_feature}`);
  return {
    combatant_id: mover.id,
    budget_ft: budget,
    candidates: limited,
    reason:
      limited.length > 0
        ? null
        : `No cell ${mover.name} can reach with ${budget} ft of movement gives ${
            wanted.length > 0 ? wanted.join(' and ') : 'anything asked for'
          }. Raise max_ft for a Dash, drop a constraint, or move somewhere else first.`,
  };
}

export interface TacticsView {
  distance_ft: number;
  line_of_sight: boolean;
  cover: 'none' | 'half' | 'three-quarters' | 'total';
  in_reach: boolean;
  in_range: { normal: boolean; long: boolean } | null;
  path_cost_ft: number | null;
}

/** Plenty of feet for "how far is the walk", whatever the movement left. */
const PATH_BUDGET_FT = 1000;

/** What one combatant needs to know about another: distance, sight, cover, reach, range and the walk. */
export function tacticsBetween(db: Db, campaignId: number, fromId: number, toId: number): TacticsView {
  const encounter = requireEncounter(db, campaignId);
  const from = getCombatant(db, encounter.id, fromId);
  const to = getCombatant(db, encounter.id, toId);
  const combatants = listCombatants(db, encounter.id);
  const map = encounterMap(encounter);
  const away = distanceBetween(from, to);
  const cover = coverBetween(map, combatants, from, to);
  const ranged = actionsFor(from, sheetOf(db, from)).filter((a) => a.kind === 'ranged_weapon_attack');
  const normal = Math.max(0, ...ranged.map((a) => a.range_ft ?? 0));
  const long = Math.max(normal, ...ranged.map((a) => a.long_range_ft ?? 0));
  const plan = planMove(map, combatants, from, { x: to.x, y: to.y }, PATH_BUDGET_FT, true);
  return {
    distance_ft: away,
    line_of_sight: cover.line_of_sight,
    cover: cover.cover.replace('_', '-') as TacticsView['cover'],
    in_reach: away <= reachOf(db, from),
    in_range: ranged.length > 0 ? { normal: away <= normal, long: away <= long } : null,
    path_cost_ft: away <= 5 ? 0 : plan.reached ? plan.cost_ft : null,
  };
}

// --- movement ---------------------------------------------------------------

export function moveToken(db: Db, input: Parameters<typeof runMoveToken>[1]) {
  return underSnapshot(db, requireEncounter(db, input.campaign_id), 'move_token', () => runMoveToken(db, input));
}

function runMoveToken(
  db: Db,
  input: {
    campaign_id: number;
    combatant_id: number;
    to?: Point;
    toward?: number;
    out_of_turn?: boolean;
    reason?: string;
    ruling?: { reason: string };
    waive_reactions?: boolean;
  } & PositionIntent,
) {
  const encounter = requireEncounter(db, input.campaign_id);
  const mover = getCombatant(db, encounter.id, input.combatant_id);
  if (!mover.alive || mover.hp_current === 0) throw new Error(`${mover.name} is down and cannot move.`);
  const stuck = speedZeroBy(mover.conditions);
  if (stuck.length > 0) {
    throw new Error(
      `${mover.name} has speed 0 while ${stuck.join(' and ')} and cannot move. End the condition first - a grapple ends with an escape, a Restrained effect with effect {op: end}.`,
    );
  }
  requireTurn(db, encounter, mover, input.out_of_turn);
  // Steady Aim: Speed 0 until the turn ends, so no movement handed out after it - a Dash, a Withdraw - is walked.
  if (mover.flags.steadied) {
    throw new Error(
      `${mover.name} took Steady Aim this turn and has Speed 0 until it ends. Call advance_turn first, or attack from where they stand.`,
    );
  }
  const reaction = requireReaction(mover, input.out_of_turn, input.reason);
  // Daze and Abjure Foes: a creature that took an action or a Bonus Action first has no move left this turn.
  if (!input.out_of_turn) requireTurnLimit(mover, 'move', 'move_token');
  // Moving on ends the opportunity the last pause offered: whoever let it go has no record of it left.
  forgetOpportunities(db, encounter, mover);
  const combatants = listCombatants(db, encounter.id);
  const map = encounterMap(encounter);
  const ruling = input.ruling?.reason.trim();
  if (input.ruling && !ruling) throw new Error('A DM ruling needs a reason: what the player did to earn it.');
  const { dragged, speed_limit: speedLimit } = walkBudget(mover, combatants);
  const budget = Math.min(speedLimit, input.max_ft ?? speedLimit);

  let target: Point;
  let adjacent = false;
  if (input.to) {
    target = input.to;
  } else if (input.toward !== undefined) {
    const other = getCombatant(db, encounter.id, input.toward);
    target = { x: other.x, y: other.y };
    adjacent = true;
  } else if (hasIntent(input)) {
    // The same intent find_position answers, resolved to its best cell and walked to.
    const found = findPositions(db, { ...input, limit: 1 });
    const best = found.candidates[0];
    if (!best) throw new Error(found.reason!);
    target = { x: best.x, y: best.y };
  } else {
    throw new Error('Pass to {x,y}, toward <combatant_id>, or an intent such as cover_from <combatant_id>.');
  }

  const before = combatants.filter(
    (c) => c.id !== mover.id && c.alive && c.team !== mover.team && distanceBetween(mover, c) <= reachOf(db, c),
  );
  let plan = planMove(map, combatants, mover, target, budget, adjacent, Boolean(ruling));
  if (plan.path.length === 0) {
    throw new Error(
      plan.budget_exhausted
        ? `${mover.name} cannot reach (${target.x},${target.y}): the path search ran out of budget on this map, so there may well be a way round. Move to a nearer waypoint first, then on from there.`
        : `${mover.name} cannot reach (${target.x},${target.y}) with ${budget} ft of movement - blocked, occupied or too far.`,
    );
  }

  // Frightened: the destination may not be closer to a frightener than the cell stepped off, ruling or not.
  const scarySources = frighteners(db, encounter, mover);
  for (const scary of scarySources) {
    if (distanceToPoint(scary, plan.destination) < distanceToPoint(scary, { x: mover.x, y: mover.y })) {
      throw new Error(
        `${mover.name} is frightened of ${scary.name} and cannot move closer to them. Move away or to one side, or end the condition with effect {op: end}.`,
      );
    }
  }

  const from = { x: mover.x, y: mover.y };
  const originalDestination = plan.destination;
  // Movement that provokes no opportunity attacks (Forceful Blow, Withdraw, Tactical Shift, Remarkable Athlete) goes first.
  const freeFt = mover.flags.no_oa_move_ft ?? 0;

  const walk = opportunityPauses(db, map, combatants, mover, plan.path, dragged);
  let pausedFor: Array<{ id: number; name: string; hint: string }> | null = null;
  if (!input.waive_reactions && walk.pause) {
    const { leaving, barred, stop_index: stopIndex } = walk.pause;
    pausedFor = leaving.map((c) => ({
      id: c.id,
      name: c.name,
      hint: `${c.name} may take an opportunity attack against ${mover.name} as they leave its reach; resolve it with attack {out_of_turn: true, reason: ...} or pass waive_reactions to move_token to let it go, then call move_token again to continue.`,
    }));
    recordOpportunities(db, encounter, leaving, mover);
    recordBarred(db, encounter, barred, mover);
    if (stopIndex < 0) {
      // Already at the edge: the pause moves nobody, so it leaves no undo snapshot. One log line says
      // whose reach holds the mover, so the turn text tells the DM without a battle-state read.
      const snapshot = lastSnapshot(db, encounter.id);
      if (snapshot) dropSnapshot(db, snapshot.id);
      const held = logCombat(db, encounter, {
        actor_id: mover.id,
        kind: 'move',
        payload: { from, to: from, movement_left: mover.movement_left, paused_for: pausedFor.map((p) => p.id) },
        text: `${mover.name} holds at (${from.x},${from.y}) on the edge of ${pausedFor.map((p) => p.name).join(', ')}'s reach; the next step leaves it.`,
      });
      return finish(db, encounter, 'move_token', `${mover.name} holds at the edge of reach.`, [held], {
        combatant_id: mover.id,
        position: from,
        cost_ft: 0,
        movement_left: mover.movement_left,
        ...(ruling ? { ruling } : {}),
        reached_target: false,
        remaining_target: originalDestination,
        paused_for_reactions: pausedFor,
        path: [],
        adjacent_enemies: combatants
          .filter((c) => c.id !== mover.id && c.alive && c.team !== mover.team && distanceBetween(mover, c) <= reachOf(db, c))
          .map((c) => ({ id: c.id, name: c.name, distance_ft: distanceBetween(mover, c) })),
        opportunity_attack_warning: [],
      });
    }
    const stopCell = plan.path[stopIndex]!;
    // The pause stops short of the planned destination, so the Frightened rule must hold for that cell too.
    for (const scary of scarySources) {
      if (distanceToPoint(scary, stopCell) < distanceToPoint(scary, from)) {
        throw new Error(
          `${mover.name} is frightened of ${scary.name} and cannot move closer to them. Move away or to one side, or end the condition with effect {op: end}.`,
        );
      }
    }
    // Walk the original plan's prefix: re-planning to the stop cell can pick a different equal-cost route.
    plan = {
      path: plan.path.slice(0, stopIndex + 1),
      cost_ft: stopCell.cost,
      destination: { x: stopCell.x, y: stopCell.y },
      reached: false,
      budget_exhausted: false,
    };
  }

  mover.x = plan.destination.x;
  mover.y = plan.destination.y;
  mover.movement_left -= plan.cost_ft;
  const freeSpent = Math.min(freeFt, plan.cost_ft);
  // Steady Aim asks whether its Rogue has moved: this is the one place a creature moves itself.
  mover.flags = {
    ...mover.flags,
    moved_this_turn: true,
    ...(freeFt > 0 ? { no_oa_move_ft: freeFt - freeSpent > 0 ? freeFt - freeSpent : undefined } : {}),
  };
  if (!input.out_of_turn) recordTurnDone(mover, 'move');
  // An out-of-turn move that paused has not happened yet: spend the reaction only when it completes.
  if (reaction && !pausedFor) mover.reaction_used = true;
  saveCombatant(db, mover);
  const dragging = dragged.map((c) => dragAlong(db, encounter, mover, c, from));

  const after = combatants.filter((c) => c.id !== mover.id && c.alive && c.team !== mover.team);
  // The path holds every cell after the one moved from, so walking through someone's reach counts too.
  const walkedThroughReach = (c: Combatant): boolean =>
    plan.path.some((step) => distanceBetween({ ...mover, x: step.x, y: step.y }, c) <= reachOf(db, c));
  // Movement from the no-opportunity-attack budget: only a reach left after it is spent counts.
  const leftOnPaidSteps = (c: Combatant): boolean => {
    const reach = reachOf(db, c);
    let inReach = distanceBetween({ ...mover, ...from }, c) <= reach;
    for (const step of plan.path) {
      const here = distanceBetween({ ...mover, x: step.x, y: step.y }, c) <= reach;
      if (inReach && !here && step.cost > freeFt) return true;
      inReach = here;
    }
    return false;
  };
  // Disengage is the whole point of the action: nobody gets an opportunity attack for this move.
  const leftReach = mover.flags.disengaged || plan.cost_ft <= freeFt
    ? []
    : after.filter(
        (c) =>
          perceives(c, { ...mover, ...from }) &&
          distanceBetween(mover, c) > reachOf(db, c) &&
          (freeFt > 0 ? leftOnPaidSteps(c) : before.includes(c) || walkedThroughReach(c)),
      );
  const adjacentNow = after.filter((c) => distanceBetween(mover, c) <= reachOf(db, c));

  const log = [
    logCombat(db, encounter, {
      actor_id: mover.id,
      kind: 'move',
      payload: {
        from,
        to: plan.destination,
        cost_ft: plan.cost_ft,
        movement_left: mover.movement_left,
        opportunity_attacks: leftReach.map((c) => c.id),
        ...(freeSpent > 0 ? { no_opportunity_attacks_ft: freeSpent } : {}),
        ...(dragging.length ? { dragged: dragging } : {}),
        ...(ruling ? { ruling } : {}),
        ...(reaction ? { out_of_turn: true, reason: reaction } : {}),
      },
      text: reactionText(
        reaction,
        pausedFor
          ? `${ruling ? `DM ruling: ${ruling}. ` : ''}${mover.name} moves to (${mover.x},${mover.y}) for ${plan.cost_ft} ft, ${mover.movement_left} ft left, and stops at the edge of ${pausedFor.map((p) => p.name).join(', ')}'s reach.`
          : `${ruling ? `DM ruling: ${ruling}. ` : ''}${mover.name} moves to (${mover.x},${mover.y}) for ${plan.cost_ft} ft, ${mover.movement_left} ft left.${
              dragging.length ? ` Drags ${dragging.map((d) => d.name).join(', ')} along.` : ''
            }${mover.flags.disengaged ? ' Disengaged, so no opportunity attacks.' : ''}${
              freeSpent > 0 ? ` ${freeSpent} ft of it provokes no opportunity attacks.` : ''
            }${
              leftReach.length ? ` Leaves the reach of ${leftReach.map((c) => c.name).join(', ')}.` : ''
            }`,
      ),
    }),
  ];
  return finish(db, encounter, 'move_token', `${mover.name} moves.`, log, {
    combatant_id: mover.id,
    position: plan.destination,
    cost_ft: plan.cost_ft,
    movement_left: mover.movement_left,
    ...(ruling ? { ruling } : {}),
    ...(dragging.length ? { dragged: dragging } : {}),
    reached_target: pausedFor ? false : plan.reached,
    ...(pausedFor ? { remaining_target: originalDestination, paused_for_reactions: pausedFor } : {}),
    // The A* search has a budget: on a big map "did not get there" is not proof there is no way.
    ...(plan.budget_exhausted && !plan.reached
      ? { search_note: 'The path search ran out of budget before finding the way there; move to a nearer waypoint and go on from it.' }
      : {}),
    path: plan.path,
    adjacent_enemies: adjacentNow.map((c) => ({ id: c.id, name: c.name, distance_ft: distanceBetween(mover, c) })),
    opportunity_attack_warning: leftReach.map((c) => ({
      id: c.id,
      name: c.name,
      hint: `${c.name} may spend its reaction on an opportunity attack against ${mover.name}.`,
    })),
  });
}

/**
 * House rule: a walk planned on the player's board, past a creature the party cannot perceive, stops on the last
 * cell it can end on before the first step into that creature's space. Null when nothing unseen is in the way.
 */
export function stopBeforeUnseen(map: BattleMap, combatants: Combatant[], mover: Combatant, path: Point[], unseen: Combatant[]): Point | null {
  const held = new Set(unseen.filter((c) => c.alive && c.id !== mover.id).flatMap((c) => cellsOf(c).map((cell) => `${cell.x},${cell.y}`)));
  if (held.size === 0) return null;
  const blocked = path.findIndex((step) => cellsOf({ ...mover, x: step.x, y: step.y }).some((cell) => held.has(`${cell.x},${cell.y}`)));
  if (blocked < 0) return null;
  for (let i = blocked - 1; i >= 0; i -= 1) {
    if (canStand(map, combatants, mover, path[i]!.x, path[i]!.y)) return { x: path[i]!.x, y: path[i]!.y };
  }
  return { x: mover.x, y: mover.y };
}

/** The creatures the mover drags along and the feet it may walk: dragging halves speed unless the held one is Tiny or two sizes smaller. */
export function walkBudget(mover: Combatant, combatants: Combatant[]): { dragged: Combatant[]; speed_limit: number } {
  const dragged = (mover.flags.grappling ?? [])
    .map((id) => combatants.find((c) => c.id === id))
    .filter((c): c is Combatant => c !== undefined && c.alive && c.flags.grappled_by === mover.id);
  const heavy = dragged.some((c) => c.size !== 'T' && footprintSizes(mover.size) - footprintSizes(c.size) < 2);
  return { dragged, speed_limit: dragged.length > 0 && heavy ? Math.floor(mover.movement_left / 2) : mover.movement_left };
}

/** A foe whose reach the walk leaves, on movement that provokes, and the index of the step that leaves it. */
export interface ReachLeft {
  combatant: Combatant;
  index: number;
}

/** Where a walk pauses for opportunity attacks: who it leaves first, who is barred, and the last path index to stop on (-1: hold). */
export interface WalkPause {
  first_index: number;
  leaving: Combatant[];
  barred: Combatant[];
  stop_index: number;
}

/**
 * Which foes could take an opportunity attack on this walk, and where move_token pauses for the first of them.
 * Reads only: move_token writes the records; the preview passes known so it weighs only the foes its mover perceives.
 */
export function opportunityPauses(
  db: Db,
  map: BattleMap,
  combatants: Combatant[],
  mover: Combatant,
  path: Array<Point & { cost: number }>,
  dragged: Combatant[],
  known?: (reactor: Combatant) => boolean,
): { pending: ReachLeft[]; pause: WalkPause | null } {
  const freeFt = mover.flags.no_oa_move_ft ?? 0;
  // Where along the path the mover first leaves this creature's reach, on movement that provokes.
  const leaveAt = (c: Combatant): ReachLeft | null => {
    const reach = reachOf(db, c);
    let inReach = distanceBetween(mover, c) <= reach;
    for (let i = 0; i < path.length; i += 1) {
      const step = path[i]!;
      const here = distanceBetween({ ...mover, x: step.x, y: step.y }, c);
      if (here > reach && inReach && step.cost > freeFt) return { combatant: c, index: i };
      inReach = here <= reach;
    }
    return null;
  };
  // Opportunity attacks interrupt the move: stop at the edge of the first reach the mover would leave,
  // so the reaction can be resolved while it is still in reach.
  const pending = mover.flags.disengaged
    ? []
    : combatants
        // A creature being dragged along moves with the mover, so it never sees the mover leave its reach.
        // Only one that could actually take the reaction does: awake, sighted, seeing the mover and not barred from it.
        .filter(
          (c) =>
            c.id !== mover.id &&
            c.alive &&
            c.team !== mover.team &&
            !c.reaction_used &&
            !c.flags.no_opportunity_attacks &&
            !dragged.includes(c) &&
            !isIncapacitated(c.conditions) &&
            !c.conditions.includes('blinded') &&
            hasLineOfSight(map, c, mover) &&
            // SRD 5.2.1: "You can make an Opportunity Attack when a creature that you can see leaves your reach."
            perceives(c, mover) &&
            (known === undefined || known(c)),
        )
        .map(leaveAt)
        .filter((p): p is ReachLeft => p !== null);
  if (pending.length === 0) return { pending, pause: null };
  const firstIndex = Math.min(...pending.map((p) => p.index));
  const leaving = pending.filter((p) => p.index === firstIndex).map((p) => p.combatant);
  // Addle and Staggering Blow: one barred whose reach this move leaves is named too, so its swing is refused whatever the reason says.
  const barred = combatants
    .filter((c) => c.id !== mover.id && c.alive && c.team !== mover.team && c.flags.no_opportunity_attacks && !dragged.includes(c))
    .filter((c) => known === undefined || known(c))
    .map(leaveAt)
    .filter((p): p is ReachLeft => p !== null && p.index <= firstIndex)
    .map((p) => p.combatant);
  // The stop cell must be one the mover can end on: back off past anyone standing there (the plan let
  // the mover pass through them, never finish on them), down to not moving at all.
  let stopIndex = firstIndex - 1;
  while (stopIndex >= 0 && !canStand(map, combatants, mover, path[stopIndex]!.x, path[stopIndex]!.y)) {
    stopIndex -= 1;
  }
  return { pending, pause: { first_index: firstIndex, leaving, barred, stop_index: stopIndex } };
}

/** Each creature a paused move is leaving holds a record that it may make an opportunity attack on the mover. */
function recordOpportunities(db: Db, encounter: EncounterRow, leaving: Combatant[], mover: Combatant): void {
  for (const one of leaving) {
    const fresh = getCombatant(db, encounter.id, one.id);
    const held = fresh.flags.opportunity_against ?? [];
    if (held.includes(mover.id)) continue;
    fresh.flags = { ...fresh.flags, opportunity_against: [...held, mover.id] };
    saveCombatant(db, fresh);
  }
}

/** A barred creature a paused move is leaving holds a record too, so its out-of-turn attack on the mover is refused. */
function recordBarred(db: Db, encounter: EncounterRow, barred: Combatant[], mover: Combatant): void {
  for (const one of barred) {
    const fresh = getCombatant(db, encounter.id, one.id);
    const held = fresh.flags.opportunity_barred_against ?? [];
    if (held.includes(mover.id)) continue;
    fresh.flags = { ...fresh.flags, opportunity_barred_against: [...held, mover.id] };
    saveCombatant(db, fresh);
  }
}

/** The mover moves on or does something else, so no record of an opportunity attack against it survives. */
export function forgetOpportunities(db: Db, encounter: EncounterRow, mover: Combatant): void {
  for (const one of listCombatants(db, encounter.id)) {
    const held = one.flags.opportunity_against;
    const barred = one.flags.opportunity_barred_against;
    if (!held?.includes(mover.id) && !barred?.includes(mover.id)) continue;
    const left = (held ?? []).filter((id) => id !== mover.id);
    const stillBarred = (barred ?? []).filter((id) => id !== mover.id);
    one.flags = {
      ...one.flags,
      opportunity_against: left.length ? left : undefined,
      opportunity_barred_against: stillBarred.length ? stillBarred : undefined,
    };
    saveCombatant(db, one);
  }
}

/**
 * Whether this attacker's out-of-turn attack on this target is an opportunity attack: a paused move of the
 * target's recorded it, and nothing has since barred the attacker from making one. Features read it as AttackAsk.opportunity_attack.
 */
export function opportunityAttackOn(attacker: Combatant, target: Combatant): boolean {
  return attacker.flags.opportunity_against?.includes(target.id) === true && !attacker.flags.no_opportunity_attacks;
}

/** A ranged attack with a hostile that can see you within 5 ft is rushed: disadvantage. */
export function crowdedShot(db: Db, encounter: EncounterRow, attacker: Combatant): string | null {
  const map = encounterMap(encounter);
  const foe = listCombatants(db, encounter.id).find(
    (c) =>
      c.id !== attacker.id &&
      c.alive &&
      c.hp_current > 0 &&
      c.team !== attacker.team &&
      distanceBetween(c, attacker) <= 5 &&
      !isIncapacitated(c.conditions) &&
      !c.conditions.includes('blinded') &&
      hasLineOfSight(map, c, attacker),
  );
  return foe ? `${foe.name} is within 5 ft` : null;
}

const SIZE_ORDER: SizeCode[] = ['T', 'S', 'M', 'L', 'H', 'G'];

/** A size as a number, so "two or more sizes smaller" is a subtraction. */
export const footprintSizes = (size: SizeCode): number => SIZE_ORDER.indexOf(size);

/** A grappled creature comes with its grappler: it lands in the cell the grappler just left, or beside it. */
function dragAlong(
  db: Db,
  encounter: EncounterRow,
  mover: Combatant,
  target: Combatant,
  vacated: Point,
): { id: number; name: string; x: number; y: number } {
  const map = encounterMap(encounter);
  const others = listCombatants(db, encounter.id);
  // Beside the grappler when the walk ends, as near as possible to where the held creature stood.
  const cells = cellsAround(mover).sort(
    (a, b) =>
      distanceToPoint(target, a) - distanceToPoint(target, b) ||
      Math.hypot(a.x - vacated.x, a.y - vacated.y) - Math.hypot(b.x - vacated.x, b.y - vacated.y),
  );
  const spot = cells.find((cell) => canStand(map, others, target, cell.x, cell.y));
  if (spot) {
    target.x = spot.x;
    target.y = spot.y;
    saveCombatant(db, target);
  }
  return { id: target.id, name: target.name, x: target.x, y: target.y };
}

/** The ring of cells around a combatant, nearest first. */
const cellsAround = (c: Combatant): Point[] => {
  const out: Point[] = [];
  for (let dy = -1; dy <= 1; dy += 1) for (let dx = -1; dx <= 1; dx += 1) if (dx || dy) out.push({ x: c.x + dx, y: c.y + dy });
  return out;
};

/** The furthest a combatant's melee attacks reach: 10 ft with a glaive or a whip, 5 ft otherwise. */
export const reachOf = (db: Db, combatant: Combatant): number => {
  const melee = actionsFor(combatant, sheetOf(db, combatant)).filter((a) => a.kind === 'melee_weapon_attack');
  return Math.max(5, ...melee.map((a) => a.reach_ft ?? 5));
};

/** Pushes a token straight away from another, cell by cell, stopping at whatever blocks it. */
export function pushToken(db: Db, encounter: EncounterRow, from: Combatant, target: Combatant, feet: number): number {
  const map = encounterMap(encounter);
  const others = listCombatants(db, encounter.id);
  const stepX = Math.sign(target.x - from.x);
  const stepY = Math.sign(target.y - from.y);
  if (stepX === 0 && stepY === 0) return 0;
  let moved = 0;
  for (let step = 0; step < Math.floor(feet / CELL_FT); step += 1) {
    const x = target.x + stepX;
    const y = target.y + stepY;
    if (!canStand(map, others, target, x, y)) break;
    target.x = x;
    target.y = y;
    moved += CELL_FT;
  }
  if (moved > 0) saveCombatant(db, target);
  return moved;
}
