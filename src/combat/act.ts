// The window's own turn: one dispatcher that moves, attacks, uses and ends the turn through the engine the MCP tools call.
import { z } from 'zod';
import { getSettings } from '../core/settings.js';
import type { Db } from '../db/connection.js';
import { advanceTurn, attack, moveToken, useAction } from './engine.js';
import { logFor, scrub } from './log-view.js';
import {
  activeCombatant,
  activeEncounter,
  getBattleState,
  listCombatants,
  type BattleState,
  type CombatLogEntry,
} from './state.js';

const ID = z.number().int();
const POINT = z.strictObject({ x: z.number().int(), y: z.number().int() });

/** The player's own choices on a swing; the DM's powers (a pre-rolled die, out of turn, advantage by fiat) are not here. */
const ATTACK = z.strictObject({
  kind: z.literal('attack'),
  actor_id: ID,
  target_id: ID,
  action_name: z.string().min(1),
  grip: z.enum(['one_hand', 'two_hands']).optional(),
  knock_out: z.boolean().optional(),
  cleave_from: ID.optional(),
  no_push: z.boolean().optional(),
  reckless: z.boolean().optional(),
  sneak_attack: z.boolean().optional(),
  cunning_strike: z.array(z.enum(['poison', 'trip', 'withdraw', 'stealth_attack', 'daze', 'knock_out', 'obscure'])).optional(),
  stunning_strike: z.boolean().optional(),
  flurry: z.boolean().optional(),
  empowered_strike: z.boolean().optional(),
  brutal_strike: z
    .union([
      z.enum(['forceful', 'hamstring', 'staggering', 'sundering']),
      z.array(z.enum(['forceful', 'hamstring', 'staggering', 'sundering'])),
    ])
    .optional(),
  quivering_palm: z.boolean().optional(),
  hurl_through_hell: z.boolean().optional(),
  prey_target_id: ID.optional(),
  mastery_property: z.enum(['push', 'sap', 'slow']).optional(),
  sacred_weapon: z.boolean().optional(),
  sacred_radiant: z.boolean().optional(),
  open_hand: z.enum(['addle', 'push', 'topple']).optional(),
  lifedrinker: z
    .strictObject({ type: z.enum(['necrotic', 'psychic', 'radiant']).optional(), heal: z.boolean().optional() })
    .optional(),
  eldritch_smite: z.boolean().optional(),
  inspiration: z.boolean().optional(),
  peerless_aim: z.boolean().optional(),
  boosts: z.array(z.string()).optional(),
});

/** A spell, class feature, bonus action or standard action; the engine fills in every number from the rules. */
const USE = z.strictObject({
  kind: z.literal('use'),
  actor_id: ID,
  action_name: z.string().min(1),
  target_id: ID.optional(),
  target_ids: z.array(ID).optional(),
  point: POINT.optional(),
  choice: z.string().optional(),
  spell: z.string().optional(),
  slot_level: z.number().int().min(1).optional(),
  amount: z.number().int().min(1).optional(),
  option: z.string().optional(),
  metamagic: z.array(z.string()).optional(),
  sculpt: z.array(ID).optional(),
  careful_targets: z.array(ID).optional(),
  twin_target: ID.optional(),
  heighten_target: ID.optional(),
  transmute_to: z.enum(['acid', 'cold', 'fire', 'lightning', 'poison', 'thunder']).optional(),
  free_cast: z
    .enum([
      'divine_intervention',
      'natural_recovery',
      'wild_companion',
      'pact_of_the_chain',
      'mystic_arcanum',
      'spell_mastery',
      'signature_spell',
    ])
    .optional(),
  overchannel: z.boolean().optional(),
  boosts: z.array(z.string()).optional(),
  ally_target_id: ID.optional(),
  trigger: z.string().optional(),
  readied_action: z.string().optional(),
  shove_prone: z.boolean().optional(),
});

/** One thing the player's window asks the active party member to do; unknown keys are refused, so no die or ruling rides along. */
export const windowActionSchema = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('move'), actor_id: ID, to: POINT }),
  ATTACK,
  USE,
  z.strictObject({ kind: z.literal('end_turn'), actor_id: ID }),
]);

export type WindowAction = z.infer<typeof windowActionSchema>;

/** A window action refused before the engine ran: 404 with no fight, 409 for anything else. */
export class ActRefusal extends Error {
  constructor(
    message: string,
    readonly status: 404 | 409,
  ) {
    super(message);
    this.name = 'ActRefusal';
  }
}

/** A move that stopped at the edge of a foe's reach: who may react, and the cell it was heading for. */
export interface PausedMove {
  remaining_target: { x: number; y: number };
  reactors: Array<{ id: number; name: string }>;
}

/** What the window reads back: this call's log and the fight, both as the player may see them. */
export interface ActReply {
  action: WindowAction['kind'];
  log: CombatLogEntry[];
  state: BattleState;
  move?: {
    position: { x: number; y: number };
    movement_left: number;
    reached_target: boolean;
    paused?: PausedMove;
  };
}

/** The active fight, its driver and its active party member, or the refusal that stops a window action before it costs anything. */
function requireWindowTurn(db: Db, campaignId: number, actorId: number): void {
  const encounter = activeEncounter(db, campaignId);
  if (!encounter) throw new ActRefusal('There is no fight running in this campaign. Start one first.', 404);
  if (encounter.driver !== 'window') {
    throw new ActRefusal('This fight is run from the chat, so the window cannot act in it. Tell your DM what you do instead.', 409);
  }
  const combatants = listCombatants(db, encounter.id);
  const active = activeCombatant(combatants, encounter.turn_index);
  const actor = combatants.find((c) => c.id === actorId);
  if (!active || !actor) throw new ActRefusal(`Nobody with id ${actorId} is in this fight. Pick one of your party from the board.`, 409);
  if (actor.team !== 'party' || actor.kind === 'monster') {
    throw new ActRefusal(`${actor.name} is not in your party, so you cannot act for them. Wait for your party's turn.`, 409);
  }
  if (active.id !== actor.id) {
    throw new ActRefusal(`It is ${active.name}'s turn, not ${actor.name}'s. Wait for ${actor.name}'s turn.`, 409);
  }
}

/** An engine refusal the player will read: the AC or DC it may name is cut while the table hides them. */
function playerRefusal(db: Db, campaignId: number, err: Error): ActRefusal {
  const hidden = getSettings(db, campaignId).dc_disclosure !== 'shown';
  return new ActRefusal(hidden ? scrub(err.message) : err.message, 409);
}

/**
 * Runs one window action for the active party member through the same engine calls the MCP tools make.
 * The caller holds the campaign's combat lock; a refusal costs nothing, since every engine call runs under its own snapshot.
 */
export async function act(db: Db, campaignId: number, action: WindowAction): Promise<ActReply> {
  requireWindowTurn(db, campaignId, action.actor_id);
  try {
    switch (action.kind) {
      case 'move': {
        const moved = moveToken(db, { campaign_id: campaignId, combatant_id: action.actor_id, to: action.to });
        const paused = moved.paused_for_reactions;
        return reply(db, campaignId, 'move', moved.log, {
          move: {
            position: moved.position,
            movement_left: moved.movement_left,
            reached_target: moved.reached_target,
            ...(paused && moved.remaining_target
              ? {
                  paused: {
                    remaining_target: moved.remaining_target,
                    reactors: paused.map((p) => ({ id: p.id, name: p.name })),
                  },
                }
              : {}),
          },
        });
      }
      case 'attack': {
        const { kind, actor_id, ...options } = action;
        void kind;
        const done = await attack(db, { ...options, campaign_id: campaignId, attacker_id: actor_id });
        return reply(db, campaignId, 'attack', done.log);
      }
      case 'use': {
        const { kind, actor_id, ...options } = action;
        void kind;
        const done = await useAction(db, { ...options, campaign_id: campaignId, actor_id });
        return reply(db, campaignId, 'use', done.log);
      }
      case 'end_turn': {
        const done = await advanceTurn(db, campaignId);
        return reply(db, campaignId, 'end_turn', done.log);
      }
    }
  } catch (err) {
    // The engine refuses with a plain Error; a programming slip stays an error rather than reading as a refusal.
    const slip = err instanceof TypeError || err instanceof ReferenceError || err instanceof RangeError;
    if (err instanceof Error && !(err instanceof ActRefusal) && !slip) throw playerRefusal(db, campaignId, err);
    throw err;
  }
}

function reply(
  db: Db,
  campaignId: number,
  action: WindowAction['kind'],
  log: CombatLogEntry[],
  extra: Pick<ActReply, 'move'> = {},
): ActReply {
  return { action, ...extra, log: logFor(db, campaignId, log, true), state: getBattleState(db, campaignId, true)! };
}
