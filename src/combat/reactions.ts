// A reaction as a card that waits: the party member who may react, what set it off and the options, in the
// player's words; the engine call that raised it waits for the answer, with no timer to let it go.
import { EventEmitter } from 'node:events';
import { bus } from '../core/bus.js';
import type { Db } from '../db/connection.js';
import { actionsFor } from './actions.js';
import { isIncapacitated } from './conditions.js';
import { sheetOf } from './engine-core.js';
import type { ReactionOffer } from './features.js';
import { distanceBetween } from './grid.js';
import { getCombatant, logCombat, type Combatant, type CombatLogEntry, type EncounterRow } from './state.js';

/** The option every card carries: the chance goes by and nothing is spent. */
export const PASS = 'pass';

/** One choice on a card, as the player reads it. */
export interface ReactionOption {
  id: string;
  label: string;
  /** What taking it does, in a short clause. */
  does: string;
}

export type ReactionKind = 'opportunity_attack' | 'class_reaction';
export type ReactionSource = 'player' | 'auto';

/** A reaction card: the shape the routes answer with and the pending_reaction event carries. */
export interface PendingReaction {
  id: number;
  campaign_id: number;
  encounter_id: number;
  kind: ReactionKind;
  reactor_id: number;
  reactor_name: string;
  /** The creature whose move or attack set it off. */
  trigger_id: number | null;
  trigger: string;
  options: ReactionOption[];
  created_at: string;
  answered_at: string | null;
  choice: string | null;
  source: ReactionSource | null;
}

/** The engine call an option makes; it stays on the server and never rides on the card. */
export type ReactionCall =
  | { kind: 'attack'; attacker_id: number; target_id: number; action_name: string; reason: string }
  | { kind: 'use'; actor_id: number; action_name: string; target_id?: number; reason: string };

/** A card before it is asked: its options each with the call that takes it. */
export interface PlannedCard {
  kind: ReactionKind;
  reactor: Combatant;
  trigger_id: number | null;
  trigger: string;
  options: Array<ReactionOption & { call: ReactionCall }>;
  pass: ReactionOption;
}

/** Carries the HTTP status the answer route replies with. */
export class ReactionError extends Error {
  constructor(
    message: string,
    readonly status: 404 | 409,
  ) {
    super(message);
    this.name = 'ReactionError';
  }
}

/** Wakes the engine call waiting on a card the moment it is answered. */
const waiters = new EventEmitter();
waiters.setMaxListeners(0);

const nowIso = (): string => new Date().toISOString();

interface Row {
  id: number;
  campaign_id: number;
  encounter_id: number;
  round: number;
  kind: string;
  reactor_id: number;
  reactor_name: string;
  trigger_id: number | null;
  trigger_text: string;
  options_json: string;
  created_at: string;
  answered_at: string | null;
  choice: string | null;
  source: string | null;
}

const toCard = (row: Row): PendingReaction => ({
  id: row.id,
  campaign_id: row.campaign_id,
  encounter_id: row.encounter_id,
  kind: row.kind as ReactionKind,
  reactor_id: row.reactor_id,
  reactor_name: row.reactor_name,
  trigger_id: row.trigger_id,
  trigger: row.trigger_text,
  options: JSON.parse(row.options_json) as ReactionOption[],
  created_at: row.created_at,
  answered_at: row.answered_at,
  choice: row.choice,
  source: row.source as ReactionSource | null,
});

const rowOf = (db: Db, id: number): Row | undefined =>
  db.prepare('SELECT * FROM pending_reaction WHERE id = ?').get(id) as Row | undefined;

export function getPendingReaction(db: Db, id: number): PendingReaction | undefined {
  const row = rowOf(db, id);
  return row ? toCard(row) : undefined;
}

/** The cards still waiting on the player in this campaign, oldest first. */
export function openPendingReactions(db: Db, campaignId: number): PendingReaction[] {
  return (
    db.prepare('SELECT * FROM pending_reaction WHERE campaign_id = ? AND answered_at IS NULL ORDER BY id').all(campaignId) as Row[]
  ).map(toCard);
}

/** Writes the card and pushes it to the player's window. */
export function createPendingReaction(db: Db, encounter: EncounterRow, card: PlannedCard): PendingReaction {
  const ts = nowIso();
  const round = (db.prepare('SELECT round FROM encounter WHERE id = ?').get(encounter.id) as { round: number }).round;
  const options = [...card.options.map(({ id, label, does }) => ({ id, label, does })), card.pass];
  const id = Number(
    db
      .prepare(
        `INSERT INTO pending_reaction (campaign_id, encounter_id, round, kind, reactor_id, reactor_name, trigger_id, trigger_text, options_json, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        encounter.campaign_id,
        encounter.id,
        round,
        card.kind,
        card.reactor.id,
        card.reactor.name,
        card.trigger_id,
        card.trigger,
        JSON.stringify(options),
        ts,
      ).lastInsertRowid,
  );
  const shown = getPendingReaction(db, id)!;
  bus.publish({ campaign_id: shown.campaign_id, event_id: null, kind: 'pending_reaction', text: shown.trigger, ts, payload: shown });
  return shown;
}

/** Settles one card with an option it has; a card already answered, or a choice it lacks, is refused. */
export function answerPendingReaction(db: Db, id: number, choice: string, source: ReactionSource = 'player'): PendingReaction {
  const card = getPendingReaction(db, id);
  if (!card) throw new ReactionError('There is no reaction waiting by that id. Reload the window and pick one of the open cards.', 404);
  if (card.answered_at !== null) {
    throw new ReactionError('That reaction has already been answered, so there is nothing left to choose. Wait for the next card.', 409);
  }
  const option = card.options.find((o) => o.id === choice);
  if (!option) throw new ReactionError('That is not one of the choices on this card. Pick one of its options, or let it go.', 409);
  const ts = nowIso();
  const claimed = db
    .prepare('UPDATE pending_reaction SET answered_at = ?, choice = ?, source = ? WHERE id = ? AND answered_at IS NULL')
    .run(ts, choice, source, id).changes;
  if (claimed === 0) {
    throw new ReactionError('That reaction has already been answered, so there is nothing left to choose. Wait for the next card.', 409);
  }
  const answered = getPendingReaction(db, id)!;
  waiters.emit(`reaction:${id}`);
  bus.publish({
    campaign_id: answered.campaign_id,
    event_id: null,
    kind: 'reaction_answered',
    text: `${answered.reactor_name}: ${option.label}`,
    ts,
    payload: answered,
  });
  return answered;
}

/** Lets every open card of this fight go, as the engine answering for the player (watch mode, a restart). */
export function letOpenReactionsGo(db: Db, campaignId: number, encounterId?: number): PendingReaction[] {
  const closed: PendingReaction[] = [];
  for (const card of openPendingReactions(db, campaignId)) {
    if (encounterId !== undefined && card.encounter_id !== encounterId) continue;
    try {
      closed.push(answerPendingReaction(db, card.id, PASS, 'auto'));
    } catch (err) {
      // Answered by a click that got there first: that answer stands.
      if (!(err instanceof ReactionError)) throw err;
    }
  }
  return closed;
}

/** Raises the card and waits for the answer with no timeout; the chosen option's call, or null when let go. */
export async function askReaction(db: Db, encounter: EncounterRow, card: PlannedCard): Promise<ReactionCall | null> {
  const asked = createPendingReaction(db, encounter, card);
  const key = `reaction:${asked.id}`;
  // A listener on the pushed card can answer it before the wait starts: no waiting for a wake-up already past.
  if (rowOf(db, asked.id)?.answered_at === null) await new Promise<void>((resolve) => waiters.once(key, () => resolve()));
  const choice = rowOf(db, asked.id)?.choice ?? PASS;
  return card.options.find((o) => o.id === choice)?.call ?? null;
}

/** Whether this reactor already let this mover go this round on a card the engine closed for the player. */
export function letGoThisRound(db: Db, encounter: EncounterRow, reactorId: number, moverId: number): boolean {
  const round = (db.prepare('SELECT round FROM encounter WHERE id = ?').get(encounter.id) as { round: number }).round;
  return (
    db
      .prepare(
        `SELECT 1 FROM pending_reaction WHERE encounter_id = ? AND round = ? AND kind = 'opportunity_attack'
         AND reactor_id = ? AND trigger_id = ? AND choice = ? AND source = 'auto'`,
      )
      .get(encounter.id, round, reactorId, moverId, PASS) !== undefined
  );
}

/** A party member the player clicks for: a character on the party's side, never a creature the engine plays. */
export const playerReacts = (c: Combatant): boolean => c.team === 'party' && c.kind !== 'monster';

/** Whether cards are raised in this fight at all: only one the window runs, and not while it watches. */
export const asksThePlayer = (encounter: EncounterRow | null): encounter is EncounterRow =>
  encounter !== null && encounter.driver === 'window' && encounter.auto_party !== 1;

const canReact = (c: Combatant): boolean => c.alive && c.hp_current > 0 && !isIncapacitated(c.conditions);

/** The reactor's melee attacks that reach the other creature from where it stands, in the engine's order. */
function meleeReaching(db: Db, reactor: Combatant, other: Combatant): string[] {
  const away = distanceBetween(reactor, other);
  return actionsFor(reactor, sheetOf(db, reactor))
    .filter((a) => a.kind === 'melee_weapon_attack' && away <= (a.reach_ft ?? 5))
    .map((a) => a.name);
}

/** The card for an opportunity attack on a mover leaving this party member's reach, or null when none is open. */
export function opportunityCard(db: Db, reactor: Combatant, mover: Combatant): PlannedCard | null {
  if (!canReact(reactor) || reactor.reaction_used || reactor.flags.no_opportunity_attacks) return null;
  const weapons = meleeReaching(db, reactor, mover);
  if (weapons.length === 0) return null;
  const reason = `opportunity attack as ${mover.name} leaves its reach`;
  return {
    kind: 'opportunity_attack',
    reactor,
    trigger_id: mover.id,
    trigger: `${mover.name} is leaving ${reactor.name}'s reach.`,
    options: weapons.map((name) => ({
      id: `attack:${name}`,
      label: `Attack with ${name}`,
      does: `one attack on ${mover.name} before it gets away, using ${reactor.name}'s reaction`,
      call: { kind: 'attack', attacker_id: reactor.id, target_id: mover.id, action_name: name, reason },
    })),
    pass: { id: PASS, label: 'Let it go', does: `${mover.name} goes on its way and ${reactor.name} keeps the reaction` },
  };
}

/** What each class reaction the engine offers does, in the player's words; one not listed reads plainly. */
const OFFER_WORDS: Record<string, (reactor: string, attacker: string) => string> = {
  uncanny_dodge: (reactor) => `halves the damage of the next attack that hits ${reactor} this round, using the reaction`,
  deflect_attacks: (reactor) => `softens the next bludgeoning, piercing or slashing hit on ${reactor}, using the reaction`,
  superior_hunters_defense: (reactor) =>
    `gives ${reactor} Resistance to the next damage taken, and to that type for the rest of the turn, using the reaction`,
  cutting_words: (reactor, attacker) =>
    `takes a Bardic Inspiration die off ${attacker}'s next attack roll, using ${reactor}'s reaction and a use of Bardic Inspiration`,
};

/** What an engine result offers beside its log: the fields a DM is told to take with a follow-up call. */
export interface OfferingResult {
  attacker_id?: number;
  target_id?: number;
  hit?: boolean;
  reactions_available?: ReactionOffer[];
  deflect_redirect_available?: { attacker_id: number; within_ft: number };
}

/** The one a class reaction offer is for: the bard its hint names (Cutting Words), else the creature that was hit. */
function offerHolder(offer: ReactionOffer, hitId: number | undefined): number | undefined {
  const named = /\bactor_id: (\d+)/.exec(offer.hint);
  return named ? Number(named[1]) : hitId;
}

/**
 * The cards an engine result's offers raise for party members the player clicks for, one per member in the
 * engine's order. Bardic Inspiration held for a later swing, boosts and the like are not reactions and stay out.
 */
export function offerCards(db: Db, encounter: EncounterRow, result: OfferingResult): PlannedCard[] {
  const attackerId = result.attacker_id;
  if (attackerId === undefined) return [];
  const attacker = getCombatant(db, encounter.id, attackerId);
  const cards = new Map<number, PlannedCard>();
  const cardFor = (holderId: number, trigger: string): PlannedCard | null => {
    const known = cards.get(holderId);
    if (known) return known;
    const reactor = getCombatant(db, encounter.id, holderId);
    if (!playerReacts(reactor) || !canReact(reactor)) return null;
    const card: PlannedCard = {
      kind: 'class_reaction',
      reactor,
      trigger_id: attacker.id,
      trigger,
      options: [],
      pass: { id: PASS, label: 'Let it go', does: `${reactor.name} keeps the reaction` },
    };
    cards.set(holderId, card);
    return card;
  };
  const hitName = result.target_id === undefined ? null : getCombatant(db, encounter.id, result.target_id).name;
  for (const offer of result.reactions_available ?? []) {
    const holderId = offerHolder(offer, result.target_id);
    if (holderId === undefined) continue;
    const trigger =
      holderId === result.target_id
        ? `${attacker.name} has just ${result.hit ? 'hit' : 'attacked'} ${hitName}.`
        : `${attacker.name} has just attacked ${hitName ?? 'someone'}, close enough for ${getCombatant(db, encounter.id, holderId).name} to answer.`;
    const card = cardFor(holderId, trigger);
    if (!card || card.reactor.reaction_used) continue;
    const reason = offer.name;
    if (offer.action === 'retaliation') {
      for (const name of meleeReaching(db, card.reactor, attacker)) {
        card.options.push({
          id: `retaliation:${name}`,
          label: `Strike back with ${name}`,
          does: `one attack on ${attacker.name}, using the reaction`,
          call: { kind: 'attack', attacker_id: card.reactor.id, target_id: attacker.id, action_name: name, reason },
        });
      }
      continue;
    }
    if (card.options.some((o) => o.id === offer.action)) continue;
    card.options.push({
      id: offer.action,
      label: `Use ${offer.name}`,
      does: OFFER_WORDS[offer.action]?.(card.reactor.name, attacker.name) ?? `uses ${card.reactor.name}'s reaction`,
      call: { kind: 'use', actor_id: card.reactor.id, action_name: offer.action, reason },
    });
  }
  const redirect = result.deflect_redirect_available;
  if (redirect && result.target_id !== undefined) {
    const card = cardFor(result.target_id, `${hitName} has deflected ${attacker.name}'s blow.`);
    if (card) {
      card.options.push({
        id: 'deflect_redirect',
        label: `Throw the blow back at ${attacker.name}`,
        does: `spends 1 Focus Point to hurl the deflected force at ${attacker.name}`,
        call: { kind: 'use', actor_id: card.reactor.id, action_name: 'deflect_redirect', target_id: redirect.attacker_id, reason: 'Deflect Attacks' },
      });
      card.pass = { id: PASS, label: 'Let it go', does: 'nothing is spent' };
    }
  }
  return [...cards.values()].filter((card) => card.options.length > 0);
}

/** The fight-log line for a card the restart closed, in the player's words. */
export function logLetGoOnRestart(db: Db, encounter: EncounterRow, card: PendingReaction): CombatLogEntry {
  return logCombat(db, encounter, {
    actor_id: card.reactor_id,
    target_id: card.trigger_id,
    kind: 'note',
    text: `${card.reactor_name} let the moment pass (${card.trigger.replace(/\.$/, '')}): the game restarted while that reaction waited.`,
  });
}
