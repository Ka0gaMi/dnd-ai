// The window's own turn: one dispatcher that moves, attacks, uses and ends the turn through the engine the MCP tools call.
import { z } from 'zod';
import { openPendingRolls, resolvePendingRoll, RollError } from '../core/rolls.js';
import { getSettings } from '../core/settings.js';
import type { Db } from '../db/connection.js';
import { driveFight } from './drive.js';
import { advanceTurn, attack, useAction } from './engine.js';
import { logFor, scrub } from './log-view.js';
import { perceives } from './perception.js';
import { previewMove } from './preview.js';
import { letOpenReactionsGo } from './reactions.js';
import { answerOffers, isSlip, moveWithReactions } from './runner.js';
import {
  activeCombatant,
  activeEncounter,
  getBattleState,
  listCombatants,
  type BattleState,
  type Combatant,
  type CombatLogEntry,
  type EncounterRow,
} from './state.js';
import { dropAllSnapshots, dropSnapshot, snapshotCombat } from './undo.js';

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
  // Watch: the engine plays the party's characters too, until the window turns it off.
  z.strictObject({ kind: z.literal('watch'), on: z.boolean() }),
  // Resume: changes nothing itself, so the drive after the reply gets a stalled fight moving again.
  z.strictObject({ kind: z.literal('resume') }),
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
    /** The foes that struck at the mover as it left their reach, before the move went on. */
    opportunity_attacks?: Array<{ id: number; name: string }>;
  };
}

/** The active fight when the window runs it, or the refusal that stops a window action before it costs anything. */
function requireWindowFight(db: Db, campaignId: number): EncounterRow {
  const encounter = activeEncounter(db, campaignId);
  if (!encounter) throw new ActRefusal('There is no fight running in this campaign. Start one first.', 404);
  if (encounter.driver !== 'window') {
    throw new ActRefusal('This fight is run from the chat, so the window cannot act in it. Say what you do in the chat instead.', 409);
  }
  return encounter;
}

/** The active fight, its driver and its active party member, or the refusal that stops a window action (or its preview) before it costs anything. */
export function requireWindowTurn(
  db: Db,
  campaignId: number,
  actorId: number,
): { encounter: EncounterRow; combatants: Combatant[]; actor: Combatant } {
  const encounter = requireWindowFight(db, campaignId);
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
  return { encounter, combatants, actor };
}

/** A sentence addressed to a DM: it names a tool, a snake_case parameter or a {…} call, says call or pass, or names the DM. */
const DM_SPEAK = [/\b[a-z]+_[a-z0-9_]+\b/, /\{/, /\b(?:re-?call|call|pass)\b/i, /\bDM\b/];

const PLAIN_FALLBACK = 'That cannot be done right now. Pick something else, or end the turn.';

/**
 * An engine refusal in the player's words: what is wrong stays, the sentences telling a DM which tool to call
 * go. A sentence that turns to the DM part way keeps its opening clause when that says something by itself.
 */
export function playerWords(message: string): string {
  const speaksToDm = (text: string): boolean => DM_SPEAK.some((pattern) => pattern.test(text));
  const kept = message.split(/(?<=[.!?])\s+(?=[A-Z"(])/).flatMap((sentence) => {
    if (!speaksToDm(sentence)) return [sentence.trim()];
    const head = sentence.split(/:|;|\s-\s|,\s(?:or|then)\s/)[0]!.trim();
    if (head === sentence.trim() || head.split(/\s+/).length < 4 || speaksToDm(head)) return [];
    return [`${head.replace(/[,.]$/, '')}.`];
  });
  return kept.length > 0 ? kept.join(' ') : PLAIN_FALLBACK;
}

/** An engine refusal the player will read: in their words, and the AC or DC it may name cut while the table hides them. */
function playerRefusal(db: Db, campaignId: number, err: Error): ActRefusal {
  const hidden = getSettings(db, campaignId).dc_disclosure !== 'shown';
  const words = playerWords(err.message);
  return new ActRefusal(hidden ? scrub(words) : words, 409);
}

/** Turns watching on or off; on, any roll card already waiting is answered at once as the timeout would, and any reaction card is let go. */
export function setWatch(db: Db, campaignId: number, on: boolean): ActReply {
  const encounter = requireWindowFight(db, campaignId);
  db.prepare('UPDATE encounter SET auto_party = ? WHERE id = ?').run(on ? 1 : 0, encounter.id);
  if (on) {
    for (const row of openPendingRolls(db, campaignId)) {
      const context = row.context_json ? (JSON.parse(row.context_json) as { encounter_id?: number }) : null;
      if (context?.encounter_id !== encounter.id) continue;
      try {
        resolvePendingRoll(db, row.id, undefined, 'auto');
      } catch (err) {
        if (!(err instanceof RollError)) throw err;
      }
    }
    letOpenReactionsGo(db, campaignId, encounter.id);
  }
  return reply(db, campaignId, 'watch', []);
}

const sweeps = new Map<number, Promise<void>>();

/**
 * Drives the fight on after a window action that has already been answered, inside the caller's lock scope.
 * An error is logged and swallowed, never left as an unhandled rejection, so the lock always comes free.
 */
export function sweepAfterReply(db: Db, campaignId: number): Promise<void> {
  const tracked: Promise<void> = driveFight(db, campaignId)
    .catch((err: unknown) => {
      console.error(new Date().toISOString(), `the fight drive for campaign ${campaignId} failed:`, err);
    })
    .finally(() => {
      if (sweeps.get(campaignId) === tracked) sweeps.delete(campaignId);
    });
  sweeps.set(campaignId, tracked);
  return tracked;
}

/** Settles once the campaign's running sweep is done, or at once when none runs. */
export function sweepDone(campaignId: number): Promise<void> {
  return sweeps.get(campaignId) ?? Promise.resolve();
}

/**
 * Runs one window action for the active party member through the same engine calls the MCP tools make.
 * The caller holds the campaign's combat lock; a refusal costs nothing, since every engine call runs under its own snapshot.
 */
export async function act(db: Db, campaignId: number, action: WindowAction): Promise<ActReply> {
  if (action.kind === 'watch') return setWatch(db, campaignId, action.on);
  if (action.kind === 'resume') {
    requireWindowFight(db, campaignId);
    return reply(db, campaignId, 'resume', []);
  }
  requireWindowTurn(db, campaignId, action.actor_id);
  const encounterId = activeEncounter(db, campaignId)!.id;
  try {
    switch (action.kind) {
      case 'move': {
        // A click names one cell: the move goes there by the engine's own plan or is refused before it costs anything.
        const planned = previewMove(db, campaignId, action.actor_id, action.to);
        if (!planned.reachable) throw new ActRefusal(planned.why_not ?? PLAIN_FALLBACK, 409);
        // A move the foes strike at is several engine calls; one snapshot ahead of them lets the undo take it all back.
        const mark = snapshotCombat(db, activeEncounter(db, campaignId)!, 'move_token');
        let done: Awaited<ReturnType<typeof moveWithReactions>>;
        try {
          done = await moveWithReactions(db, campaignId, action.actor_id, { to: action.to });
        } catch (err) {
          dropSnapshot(db, mark.id);
          throw err;
        }
        if (!done.interrupted) dropSnapshot(db, mark.id);
        else dropAllSnapshots(db, encounterId, mark.id);
        const moved = done.result;
        // Who struck or may strike is named only where the mover now perceives them.
        const fight = listCombatants(db, encounterId);
        const mover = fight.find((c) => c.id === action.actor_id);
        const known = (one: { id: number }): boolean => {
          const other = fight.find((c) => c.id === one.id);
          return mover !== undefined && other !== undefined && perceives(mover, other);
        };
        const paused = moved.paused_for_reactions?.filter(known);
        const struck = done.reacted.filter(known);
        return reply(db, campaignId, 'move', done.log, {
          move: {
            position: moved.position,
            movement_left: moved.movement_left,
            reached_target: moved.reached_target,
            ...(paused && paused.length > 0 && moved.remaining_target
              ? {
                  paused: {
                    remaining_target: moved.remaining_target,
                    reactors: paused.map((p) => ({ id: p.id, name: p.name })),
                  },
                }
              : {}),
            ...(struck.length > 0 ? { opportunity_attacks: struck } : {}),
          },
        });
      }
      case 'attack': {
        const { kind, actor_id, ...options } = action;
        void kind;
        const done = await attack(db, { ...options, campaign_id: campaignId, attacker_id: actor_id });
        // A reaction the swing opens to a party member is asked on a card before the reply.
        return reply(db, campaignId, 'attack', [...done.log, ...(await answerOffers(db, campaignId, done))]);
      }
      case 'use': {
        const { kind, actor_id, ...options } = action;
        void kind;
        const done = await useAction(db, { ...options, campaign_id: campaignId, actor_id });
        return reply(db, campaignId, 'use', [...done.log, ...(await answerOffers(db, campaignId, done))]);
      }
      case 'end_turn': {
        const done = await advanceTurn(db, campaignId);
        // The turn that ended is out of the window's reach: undo takes back only the turn now running.
        dropAllSnapshots(db, encounterId);
        return reply(db, campaignId, 'end_turn', done.log);
      }
    }
  } catch (err) {
    // The engine refuses with a plain Error; a programming slip stays an error rather than reading as a refusal.
    if (err instanceof Error && !(err instanceof ActRefusal) && !isSlip(err)) throw playerRefusal(db, campaignId, err);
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
