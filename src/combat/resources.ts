// Combat engine: turn ownership, action economy and resource spending.
import { slotsLeft, spendFeatureResource } from '../core/character.js';
import type { Db } from '../db/connection.js';
import { resourceRow, resourceSpec, turnDone, type FeatureCost } from './features.js';
import { attacksPerAction, type CombatSheet } from './sheet.js';
import { boostsFor, ROLL_HOOK, type ClauseCtx } from './homebrew.js';
import { type ClauseWhen } from '../core/mechanics.js';
import {
  activeCombatant,
  listCombatants,
  logCombat,
  type Combatant,
  type CombatLogEntry,
  type EncounterRow,
} from './state.js';

// --- turn ownership ---------------------------------------------------------

/** Only the combatant whose turn it is may act; out_of_turn covers reactions, opportunity attacks and DM rulings. */
export function requireTurn(db: Db, encounter: EncounterRow, actor: Combatant, outOfTurn?: boolean): void {
  if (outOfTurn) return;
  const active = activeCombatant(listCombatants(db, encounter.id), encounter.turn_index);
  if (active && active.id !== actor.id) {
    throw new Error(
      `It is ${active.name}'s turn, not ${actor.name}'s. Call advance_turn first, or pass out_of_turn true for a reaction, an opportunity attack or a DM ruling.`,
    );
  }
}

const NUMBER_WORDS: Record<string, number> = { one: 1, two: 2, three: 3, four: 4, five: 5, six: 6 };

/** "two Claw attacks", "one Rotting Fist or Channel Negative Energy attack": a count, a few words, the attack. */
const COUNTED_ATTACKS = /\b(one|two|three|four|five|six)\s+((?:[a-z'-]+\s+){0,6}?)attacks?\b/gi;

/** The attacks a stat block's Multiattack makes, by count and by name; a bare "makes two attacks" has no name. */
export function multiattackParts(combatant: Combatant): Array<{ count: number; name: string }> {
  const block = combatant.stat_block;
  const multi = (block?.actions ?? []).find((a) => a.name.toLowerCase() === 'multiattack');
  if (!block || !multi) return [];
  // Later sentences only swap an attack for something else, and "or it makes" offers a different set instead.
  const made = multi.text.split(/\.\s/)[0]!.split(/\bor it makes\b/i)[0]!;
  // The Hydra makes "as many Bite attacks as it has heads": its Multiple Heads trait gives the starting count.
  const asHeads = /\bas many (.+?) attacks? as it has heads\b/i.exec(made);
  if (asHeads) {
    const heads = block.traits.map((trait) => /\bhas (\w+) heads\b/i.exec(trait.text)?.[1]).find(Boolean);
    const count = NUMBER_WORDS[heads?.toLowerCase() ?? ''];
    return count ? [{ count, name: asHeads[1]!.trim() }] : [];
  }
  return [...made.matchAll(COUNTED_ATTACKS)].map((m) => ({ count: NUMBER_WORDS[m[1]!.toLowerCase()]!, name: m[2]!.trim() }));
}

/** How many swings one Attack action buys: Extra Attack on a sheet, Multiattack on a stat block. */
export function attacksAllowed(combatant: Combatant, sheet: CombatSheet | null): number {
  if (sheet) return attacksPerAction(sheet);
  return multiattackParts(combatant).reduce((sum, part) => sum + part.count, 0) || 1;
}

// --- the turn limit -----------------------------------------------------------

type TurnPart = 'move' | 'action' | 'bonus';

const PART_WORDS: Record<TurnPart, { done: string; doing: string }> = {
  move: { done: 'moved', doing: 'moving' },
  action: { done: 'taken an action', doing: 'taking an action' },
  bonus: { done: 'taken a Bonus Action', doing: 'taking a Bonus Action' },
};

/** The features holding this creature to one of move, action or Bonus Action right now: Daze, Abjure Foes. */
export function turnLimits(actor: Combatant): string[] {
  const live = (actor.flags.turn_limit ?? []).filter((one) =>
    one.effect_id === undefined ? one.armed === true : actor.conditions.includes(one.condition ?? 'frightened'),
  );
  return [...new Set(live.map((one) => one.feature))];
}

/** Writes what a creature just did on its own turn onto the record the turn limit reads; the caller saves. */
export function recordTurnDone(actor: Combatant, part: TurnPart): void {
  const done = actor.flags.turn_done ?? [];
  if (!done.includes(part)) actor.flags = { ...actor.flags, turn_done: [...done, part] };
}

/** Refuses, before anything is written, a move, action or Bonus Action a turn limit rules out. */
export function requireTurnLimit(actor: Combatant, part: TurnPart, what: string): void {
  const limits = turnLimits(actor);
  if (limits.length === 0) return;
  const done = turnDone(actor);
  const first = (['move', 'action', 'bonus'] as TurnPart[]).find((one) => one !== part && done[one]);
  if (!first) return;
  throw new Error(
    `${actor.name} can only move, take an action or take a Bonus Action this turn (${limits.join(', ')}), and has already ${
      PART_WORDS[first].done
    }, so ${what} (${PART_WORDS[part].doing}) is not open. Call advance_turn to end the turn${
      first === 'move' ? ', or move_token to keep moving' : ''
    }.`,
  );
}

/** Under a turn limit the one action is one Action: an open Attack action keeps its swings, and nothing buys a second. */
function requireOneLimitedAction(actor: Combatant, what: string, swings: number): void {
  const limits = turnLimits(actor);
  if (limits.length === 0 || !turnDone(actor).action || midAttack(actor, swings)) return;
  throw new Error(
    `${actor.name} can only move, take an action or take a Bonus Action this turn (${limits.join(', ')}), and has already taken an action, so ${what} would be a second one, which the limit does not allow. Call advance_turn to end the turn.`,
  );
}

/** Action Surge and the extra_action clause buy a second action, which a turn limit never allows: refused before the use is spent. */
export function refuseSurgeUnderLimit(actor: Combatant, what: string): void {
  const limits = turnLimits(actor);
  if (limits.length === 0) return;
  throw new Error(
    `${actor.name} can only move, take an action or take a Bonus Action this turn (${limits.join(', ')}), so ${what} has no second action to give; nothing was spent. Keep ${what} for a later turn, or call advance_turn to end this one.`,
  );
}

/** One Action, one Bonus Action and one Reaction a turn: this is what refuses the second one. */
export function requireEconomy(
  actor: Combatant,
  kind: 'action' | 'bonus',
  what: string,
  swings = 1,
): void {
  requireTurnLimit(actor, kind, what);
  if (kind === 'action') requireOneLimitedAction(actor, what, swings);
  const left = `${actor.bonus_used ? '' : 'a bonus action, '}${actor.movement_left} ft of movement${
    actor.reaction_used ? '' : ' and a reaction'
  }`;
  if (kind === 'bonus') {
    if (actor.bonus_used) {
      throw new Error(`${actor.name} has already used their bonus action this turn. Call advance_turn to end the turn.`);
    }
    return;
  }
  const used = actor.flags.attacks_used ?? 0;
  if (!actor.action_used) return;
  // Extra Attack keeps its remaining swings only while the spent Action was the Attack action itself,
  // which is exactly what attacks_used counts: a Dash is not that action however many swings are owed.
  if (swings > 1 && used > 0 && used < swings) return;
  // Action Surge taken before the turn's own Action was done left one more waiting behind it.
  if (actor.flags.surge_action_banked) return;
  throw new Error(
    swings > 1 && used >= swings
      ? `${actor.name} has taken all ${swings} attacks of their Attack action this turn. Left: ${left}. Call advance_turn to end the turn.`
      : `${actor.name} has already taken their Action this turn (${what} would be a second one). Left: ${left}. Call advance_turn to end the turn.`,
  );
}

/** The Action already spent is the Attack action, with swings of it still owed. */
export const midAttack = (actor: Combatant, swings: number): boolean => {
  const used = actor.flags.attacks_used ?? 0;
  return actor.action_used && swings > 1 && used > 0 && used < swings;
};

/** Acting out of turn spends the reaction; in turn it spends the action or the bonus action. */
export function spendResource(actor: Combatant, kind: 'action' | 'bonus', outOfTurn?: boolean, swings = 1): void {
  if (outOfTurn) {
    actor.reaction_used = true;
    return;
  }
  recordTurnDone(actor, kind);
  if (kind === 'bonus') actor.bonus_used = true;
  else {
    // A second Action that is not the next swing of an open Attack action is the banked surge, with swings of its own.
    if (actor.action_used && actor.flags.surge_action_banked && !midAttack(actor, swings)) {
      actor.flags = { ...actor.flags, surge_action_banked: undefined, attacks_used: 0 };
    }
    actor.action_used = true;
    // The surged Action has gone on something, and whatever it was, it was not a spell.
    if (actor.flags.surge_action_pending) actor.flags = { ...actor.flags, surge_action_pending: undefined };
  }
}

/** Action Surge and the extra_action clause: a finished Action comes back, and one still open gets another banked behind it. */
export function grantSurgedAction(actor: Combatant, sheet: CombatSheet | null): void {
  if (actor.action_used && !midAttack(actor, attacksAllowed(actor, sheet))) {
    actor.action_used = false;
    actor.flags = { ...actor.flags, attacks_used: 0, surge_action_pending: true };
  } else {
    actor.flags = { ...actor.flags, surge_action_banked: true };
  }
}

/**
 * Out of turn is a reaction and nothing else: it needs a stated trigger and the one reaction a round.
 * Returns the reason, which every log line of that call carries.
 */
export function requireReaction(actor: Combatant, outOfTurn: boolean | undefined, reason: string | undefined): string | null {
  if (!outOfTurn) return null;
  const stated = reason?.trim();
  if (!stated) {
    throw new Error(
      `${actor.name} acting out of turn needs a reason: pass reason with the trigger, e.g. "opportunity attack as the goblin flees". Out of turn is for reactions only.`,
    );
  }
  if (actor.reaction_used) {
    throw new Error(
      `${actor.name} has already used their reaction this round. A creature gets one reaction per round and regains it at the start of its turn, so this cannot happen - resolve it on ${actor.name}'s own turn instead.`,
    );
  }
  return stated;
}

/** Marks a log line as the reaction it is, so the fight log never hides an out-of-turn action. */
export const reactionText = (reason: string | null, text: string): string => (reason ? `REACTION: ${reason}. ${text}` : text);

// --- class features ----------------------------------------------------------

/** Spends a class resource off the actor's sheet and says so in the fight log; it throws before it writes. */
export function spendFeatureCost(
  db: Db,
  encounter: EncounterRow,
  actor: Combatant,
  sheet: CombatSheet,
  cost: FeatureCost,
  what: string,
): CombatLogEntry {
  if (!actor.character_id) throw new Error(`${actor.name} has no character sheet to spend ${what} from.`);
  const spec = resourceSpec(sheet, cost.resource);
  const spent = spendFeatureResource(db, {
    campaign_id: encounter.campaign_id,
    character_id: actor.character_id,
    resource: cost.resource,
    amount: cost.amount,
    ...(spec ? { label: spec.label, max: spec.max, per: spec.per } : {}),
  });
  // The sheet in hand is read again later in this same call - once a target, in an area spell - so the
  // use it just paid for has to be on it, or the next read would spend it twice and throw.
  markSpent(sheet, cost, spent);
  return logCombat(db, encounter, {
    actor_id: actor.id,
    kind: 'feature_resource',
    payload: { feature: what, resource: cost.resource, amount: cost.amount, left: spent.left, max: spent.max },
    text: `${actor.name} spends ${cost.amount} ${spent.name}: ${spent.left} of ${spent.max} left.`,
  });
}

/** Writes a spend onto the sheet object the hooks are still reading, so nothing reads a stale count. */
function markSpent(sheet: CombatSheet, cost: FeatureCost, spent: { name: string; used: number; max: number }): void {
  const row =
    resourceRow(sheet, cost.resource) ?? sheet.features.find((f) => f.name.toLowerCase() === spent.name.toLowerCase());
  // A feature with two counters keeps each on a row of its own, which the sheet only grows once it is
  // spent: without it the second spend of this call would read the old count and charge twice.
  if (!row) {
    sheet.features.push({ name: spent.name, mechanics: { resource: cost.resource, max: spent.max, used: spent.used } });
    return;
  }
  row.mechanics = { ...row.mechanics, resource: cost.resource, max: spent.max, used: spent.used };
}

/**
 * The boosts chosen for this call: an `ask_before` clause the player or the DM named. Each is refused
 * unless it is on offer with a use left, then spent, and only then marked on the sheet the hooks read -
 * plan, validate, spend, apply, inside the call's own snapshot.
 */
export function spendChosenBoosts(
  db: Db,
  encounter: EncounterRow,
  actor: Combatant,
  sheet: CombatSheet | null,
  chosen: string[] | undefined,
  ctx: Omit<ClauseCtx, 'sheet'> = {},
  hooks: ClauseWhen[] = ROLL_HOOK,
): CombatLogEntry[] {
  if (!chosen?.length) return [];
  if (!sheet) throw new Error(`${actor.name} has no sheet, so there is no boost to spend.`);
  const offered = boostsFor(sheet, sheet.features, ctx, hooks);
  for (const id of chosen) {
    const boost = offered.find((one) => one.id === id);
    if (!boost) {
      throw new Error(
        `${actor.name} has no boost "${id}" to spend here. Available: ${offered.map((one) => one.id).join(', ') || 'none'}.`,
      );
    }
  }
  // A rider taken before the swing costs nothing until it lands: the rider carries its own spend.
  const log = chosen
    .map((id) => offered.find((one) => one.id === id)!)
    .filter((boost) => boost.spend_on_fire !== true)
    .map((boost) => spendFeatureCost(db, encounter, actor, sheet, { resource: boost.id, amount: 1 }, boost.name));
  sheet.chosen_boosts = [...(sheet.chosen_boosts ?? []), ...chosen];
  return log;
}

/** Refuses a feature that burns a spell slot before anything is written, naming the slots that are open. */
export function requireSlot(sheet: CombatSheet, actor: Combatant, level: number, what: string): void {
  const slot = sheet.spell_slots[String(level)];
  const open = Object.entries(sheet.spell_slots)
    .filter(([, entry]) => slotsLeft(entry) > 0)
    .map(([at, entry]) => `level ${at} (${slotsLeft(entry)} left)`);
  if (slot && slotsLeft(slot) > 0) return;
  throw new Error(
    `${actor.name} has no level ${level} spell slot left for ${what}. Slots remaining: ${open.length ? open.join(', ') : 'none'}.`,
  );
}

/** Refuses a feature that creates a spell slot of a level this character has none of, before it is paid for. */
export function requireSlotLevel(sheet: CombatSheet, actor: Combatant, level: number, what: string): void {
  if (sheet.spell_slots[String(level)]) return;
  const have = Object.keys(sheet.spell_slots).join(', ') || 'none';
  throw new Error(
    `${actor.name} has no level ${level} spell slots at all, so ${what} cannot create one. Slot levels available: ${have}.`,
  );
}

/** Refuses a spend before anything is written, with an error that names what is left. */
export function requireResource(sheet: CombatSheet, actor: Combatant, cost: FeatureCost, what: string): void {
  const spec = resourceSpec(sheet, cost.resource);
  const row = sheet.features.find((f) => f.mechanics?.resource === cost.resource);
  const max = spec?.max ?? row?.mechanics?.max ?? 0;
  const left = Math.max(0, max - (row?.mechanics?.used ?? 0));
  if (left >= cost.amount) return;
  throw new Error(
    `${actor.name} has ${left} of ${max} ${spec?.label ?? cost.resource} left and ${what} costs ${cost.amount}. Rest to get it back, or leave that option off.`,
  );
}
