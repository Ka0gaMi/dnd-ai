// What a move or an attack would mean, worked out from the current state for the window's hover; nothing is written.
import { getSettings } from '../core/settings.js';
import type { Db } from '../db/connection.js';
import { findAction, isAttack, weaponAbility, weaponOfAction } from './actions.js';
import { isIncapacitated, speedZeroBy } from './conditions.js';
import { charmedBy, d20Context, frighteners } from './d20.js';
import { sheetOf } from './engine-core.js';
import { attackSources, defenceSources, type RollSource } from './features.js';
import { canStand, distanceToPoint, planMove, type Point } from './grid.js';
import { playerNotes, scrub } from './log-view.js';
import { crowdedShot, opportunityPauses, tacticsBetween, walkBudget } from './movement.js';
import { attacksAllowed, requireEconomy, turnLimits, requireTurnLimit } from './resources.js';
import { standardId } from './standard-actions.js';
import {
  activeCombatant,
  activeEncounter,
  encounterMap,
  listCombatants,
  listEffects,
  type Combatant,
  type EncounterRow,
} from './state.js';

/** A preview refused before anything is worked out: 404 with no fight, 409 for anything else. */
export class PreviewRefusal extends Error {
  constructor(
    message: string,
    readonly status: 404 | 409,
  ) {
    super(message);
    this.name = 'PreviewRefusal';
  }
}

export interface MovePreview {
  reachable: boolean;
  path: Point[];
  cost_ft: number;
  movement_left_after: number;
  provokes: Array<{ id: number; name: string }>;
  stops_at: Point | null;
  why_not: string | null;
}

export interface AttackPreview {
  can_attack: boolean;
  why_not: string | null;
  distance_ft: number;
  line_of_sight: boolean;
  cover: 'none' | 'half' | 'three-quarters' | 'total';
  range: 'reach' | 'normal' | 'long' | 'out';
  advantage: 'advantage' | 'disadvantage' | 'none';
  reasons: string[];
}

/** The window's own turn in a fight it runs, with the same refusals act.ts gives before a window action. */
function windowTurn(db: Db, campaignId: number, actorId: number): { encounter: EncounterRow; combatants: Combatant[]; actor: Combatant } {
  const encounter = activeEncounter(db, campaignId);
  if (!encounter) throw new PreviewRefusal('There is no fight running in this campaign. Start one first.', 404);
  if (encounter.driver !== 'window') {
    throw new PreviewRefusal('This fight is run from the chat, so the window cannot act in it. Say what you do in the chat instead.', 409);
  }
  const combatants = listCombatants(db, encounter.id);
  const active = activeCombatant(combatants, encounter.turn_index);
  const actor = combatants.find((c) => c.id === actorId);
  if (!active || !actor) throw new PreviewRefusal(`Nobody with id ${actorId} is in this fight. Pick one of your party from the board.`, 409);
  if (actor.team !== 'party' || actor.kind === 'monster') {
    throw new PreviewRefusal(`${actor.name} is not in your party, so you cannot act for them. Wait for your party's turn.`, 409);
  }
  if (active.id !== actor.id) {
    throw new PreviewRefusal(`It is ${active.name}'s turn, not ${actor.name}'s. Wait for ${actor.name}'s turn.`, 409);
  }
  return { encounter, combatants, actor };
}

/** Why the mover cannot walk at all right now, in the player's words, or null. */
function cannotMove(mover: Combatant): string | null {
  if (!mover.alive || mover.hp_current === 0) return `${mover.name} is down and cannot move. End the turn instead.`;
  const stuck = speedZeroBy(mover.conditions);
  if (stuck.length > 0) return `${mover.name} has Speed 0 while ${stuck.join(' and ')}. Act from where they stand, or end the turn.`;
  if (mover.flags.steadied) return `${mover.name} took Steady Aim and cannot move this turn. Attack from where they stand.`;
  try {
    requireTurnLimit(mover, 'move', 'moving');
  } catch {
    return `${mover.name} may only move, act or take a Bonus Action this turn (${turnLimits(mover).join(', ')}) and has done one already. End the turn instead.`;
  }
  return null;
}

/** The walk the engine's move_token would make to this cell for the active party member, without making it. */
export function previewMove(db: Db, campaignId: number, actorId: number, to: Point): MovePreview {
  const { encounter, combatants, actor: mover } = windowTurn(db, campaignId, actorId);
  const refused = (why: string): MovePreview => ({
    reachable: false,
    path: [],
    cost_ft: 0,
    movement_left_after: mover.movement_left,
    provokes: [],
    stops_at: null,
    why_not: why,
  });
  const stopped = cannotMove(mover);
  if (stopped) return refused(stopped);
  if (to.x === mover.x && to.y === mover.y) return refused(`${mover.name} is already there. Pick another cell.`);
  const map = encounterMap(encounter);
  const { dragged, speed_limit: budget } = walkBudget(mover, combatants);
  const plan = planMove(map, combatants, mover, to, budget);
  if (plan.path.length === 0 || !plan.reached) {
    if (!canStand(map, combatants, mover, to.x, to.y)) return refused('That cell is blocked or taken. Pick an open cell.');
    if (budget <= 0) return refused(`${mover.name} has no movement left this turn. Act from where they stand, or end the turn.`);
    if (plan.budget_exhausted) return refused('The way there is too long to work out from here. Move to a nearer cell first.');
    return refused(`That cell is too far for the ${budget} ft of movement ${mover.name} has left. Pick a nearer cell.`);
  }
  const from = { x: mover.x, y: mover.y };
  const scary = frighteners(db, encounter, mover);
  const closer = (cell: Point): Combatant | undefined =>
    scary.find((one) => distanceToPoint(one, cell) < distanceToPoint(one, from));
  const walk = opportunityPauses(db, map, combatants, mover, plan.path, dragged);
  const stopIndex = walk.pause?.stop_index ?? null;
  const stopsAt = stopIndex === null ? null : stopIndex < 0 ? from : { x: plan.path[stopIndex]!.x, y: plan.path[stopIndex]!.y };
  const afraid = closer(plan.destination) ?? (stopsAt && stopIndex! >= 0 ? closer(stopsAt) : undefined);
  if (afraid) return refused(`${mover.name} is frightened of ${afraid.name} and cannot move closer to them. Move away or to one side.`);
  // Each foe in the order the walk meets it, so the first one named is the one the walk pauses for.
  const provokes = [...walk.pending]
    .sort((a, b) => a.index - b.index)
    .map((p) => ({ id: p.combatant.id, name: p.combatant.name }));
  return {
    reachable: true,
    path: plan.path.map((step) => ({ x: step.x, y: step.y })),
    cost_ft: plan.cost_ft,
    movement_left_after: mover.movement_left - plan.cost_ft,
    provokes,
    stops_at: stopsAt,
    why_not: null,
  };
}

/** What an attack by the active party member on this target would face, read the way attack does without rolling it. */
export function previewAttack(db: Db, campaignId: number, actorId: number, targetId: number, actionName: string): AttackPreview {
  const { encounter, combatants, actor: attacker } = windowTurn(db, campaignId, actorId);
  const target = combatants.find((c) => c.id === targetId);
  // A foe the character cannot perceive is not on the player's board, so it is not there to aim at either.
  if (!target || (target.team !== attacker.team && (target.flags.hidden === true || !target.visible))) {
    throw new PreviewRefusal('There is nobody you can see there to aim at. Pick a target on the board.', 409);
  }
  const tactics = tacticsBetween(db, campaignId, attacker.id, target.id);
  const distance = tactics.distance_ft;
  const sheet = sheetOf(db, attacker);
  let action: ReturnType<typeof findAction> | null = null;
  try {
    action = standardId(actionName) ? null : findAction(attacker, sheet, actionName);
  } catch {
    action = null;
  }
  const weaponAttack = action !== null && isAttack(action);
  const melee = action?.kind === 'melee_weapon_attack';
  const reach = action?.reach_ft ?? 5;
  const normal = action?.range_ft ?? 30;
  const long = action?.long_range_ft ?? normal;
  const range: AttackPreview['range'] = !weaponAttack
    ? 'out'
    : melee
      ? distance <= reach
        ? 'reach'
        : 'out'
      : distance <= normal
        ? 'normal'
        : distance <= long
          ? 'long'
          : 'out';

  let advantage: AttackPreview['advantage'] = 'none';
  let reasons: string[] = [];
  if (weaponAttack && action) {
    const extra: RollSource[] = [];
    if (!melee) {
      const crowded = crowdedShot(db, encounter, attacker);
      if (crowded) extra.push({ advantage: 'disadvantage', note: `${crowded}, so the shot is rushed` });
      if (range === 'long') extra.push({ advantage: 'disadvantage', note: `${distance} ft is long range for ${action.name}` });
    }
    if (sheet) {
      const weapon = weaponOfAction(action.name, sheet);
      extra.push(
        ...attackSources(sheet, {
          actor: attacker,
          target,
          action,
          weapon,
          ability: weaponAbility(sheet, weapon),
          melee,
          distance_ft: distance,
          combatants,
          effects: listEffects(db, encounter.id),
          options: {},
        }),
      );
    }
    const targetSheet = sheetOf(db, target);
    if (targetSheet) extra.push(...defenceSources(targetSheet, target, { attacker }));
    const context = d20Context(db, encounter, attacker, { kind: 'attack', target, distance_ft: distance, extra, dry: true });
    advantage = context.advantage;
    const hideDc = getSettings(db, campaignId).dc_disclosure !== 'shown';
    reasons = playerNotes(
      context.named_sources.map((one) => one.note),
      context.hidden_notes,
    ).map((note) => (hideDc ? scrub(note) : note));
  }

  const whyNot = ((): string | null => {
    if (!attacker.alive || attacker.hp_current === 0) return `${attacker.name} is down and cannot attack. End the turn instead.`;
    if (!target.alive) return `${target.name} is already dead. Pick another target.`;
    if (isIncapacitated(attacker.conditions)) return `${attacker.name} is incapacitated and can take no action. End the turn instead.`;
    if (charmedBy(db, encounter, attacker, target)) return `${attacker.name} is charmed by ${target.name} and cannot attack them. Pick another target.`;
    if (!action) return `${attacker.name} has no attack called "${actionName}". Pick one from the action list.`;
    if (!weaponAttack) return `${action.name} is not a weapon attack. Use it from the action list instead.`;
    try {
      requireEconomy(attacker, action.kind === 'bonus_action' ? 'bonus' : 'action', action.name, attacksAllowed(attacker, sheet));
    } catch {
      return `${attacker.name} has no ${action.kind === 'bonus_action' ? 'Bonus Action' : 'attack'} left this turn. Move, or end the turn.`;
    }
    if (range === 'out') {
      return melee
        ? `${target.name} is ${distance} ft away, beyond the ${reach} ft reach of ${action.name}. Move closer first.`
        : `${target.name} is ${distance} ft away, beyond the ${long} ft long range of ${action.name}. Move closer first.`;
    }
    if (!tactics.line_of_sight) return `${attacker.name} cannot see ${target.name} from here. Move to where they can.`;
    return null;
  })();

  return {
    can_attack: whyNot === null,
    why_not: whyNot,
    distance_ft: distance,
    line_of_sight: tactics.line_of_sight,
    cover: tactics.cover,
    range,
    advantage,
    reasons,
  };
}
