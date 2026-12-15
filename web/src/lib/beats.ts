// The other side's turns in a fight the window runs, shown one step at a time: which events wait, and the queue they wait in.
import type { BattleState, CombatEventPayload, CombatLogEntry } from './types';

/** The pause between two shown steps, and the shorter one under reduced motion. */
export const BEAT_MS = 600;
export const BEAT_MS_REDUCED = 120;

/** A combatant the player clicks for: the player character or a companion, never a monster fighting on the party's side. */
export function playable(active: { team: string; kind: string } | null | undefined): boolean {
  return active?.team === 'party' && active.kind !== 'monster';
}

/** The fight is one the window runs, rather than the chat. */
export function windowRun(state: BattleState | null | undefined): boolean {
  return state?.encounter.driver === 'window' && state.encounter.status === 'active';
}

/** The window watches: the engine plays the party's characters too. */
export function watching(state: BattleState | null | undefined): boolean {
  return state?.encounter.auto_party === true;
}

/**
 * An event waits its turn when the fight is the window's and it belongs to a turn the player does not play: the
 * turn shown when it arrived was someone else's, the window watches, or a step before it still waits. Chat-run fights never wait.
 */
export function isBeat(shown: BattleState | null, incoming: CombatEventPayload, queued: number): boolean {
  if (incoming.state.encounter.driver !== 'window') return false;
  if (queued > 0) return true;
  if (!shown || shown.encounter.id !== incoming.encounter_id) return false;
  return shown.active !== null && (!playable(shown.active) || watching(shown) || watching(incoming.state));
}

/** A reply to the player's own call may redraw the fight only when no step waits and it is not older than what is shown. */
export function replyMayShow(reply: { log: CombatLogEntry[]; state: BattleState | null }, queued: number, newestShown: number): boolean {
  if (queued > 0 || !reply.state || reply.log.length === 0) return false;
  return Math.max(...reply.log.map((entry) => entry.id)) >= newestShown;
}

/** How long to wait between two steps, from the player's motion setting. */
export function beatPauseMs(reduce: boolean = reducedMotion()): number {
  return reduce ? BEAT_MS_REDUCED : BEAT_MS;
}

function reducedMotion(): boolean {
  return typeof window !== 'undefined' && typeof window.matchMedia === 'function'
    ? window.matchMedia('(prefers-reduced-motion: reduce)').matches
    : false;
}

/** A snapshot that waited behind the queue is applied only when it is newer than the step the queue ended on. */
export function snapshotNewer(snapshot: BattleState | null, newestShown: number): boolean {
  if (!snapshot) return true;
  const newest = Math.max(0, ...snapshot.log_tail.map((entry) => entry.id));
  return newest > newestShown;
}

/** Steps in arrival order; each tick shows one, Skip shows the rest, and a hold stops the ticks after the steps it found waiting. */
export class BeatQueue<T> {
  private items: T[] = [];
  /** While something must be answered (a reaction card): how many of the waiting steps may still show, the ones that led up to it. */
  private allowed: number | null = null;

  constructor(private readonly show: (item: T) => void) {}

  get size(): number {
    return this.items.length;
  }

  /** Held: the steps already waiting play out to the moment that is asked about, and any later one waits for the release. */
  get held(): boolean {
    return this.allowed !== null;
  }

  hold(on: boolean): void {
    if (!on) this.allowed = null;
    else if (this.allowed === null) this.allowed = this.items.length;
  }

  push(item: T): void {
    this.items.push(item);
  }

  /** Shows the oldest waiting step; false when none waits or the hold has reached its moment. */
  tick(): boolean {
    if (this.items.length === 0 || this.allowed === 0) return false;
    if (this.allowed !== null) this.allowed -= 1;
    this.show(this.items.shift()!);
    return true;
  }

  /** Shows every waiting step at once, in order, and returns how many. */
  skip(): number {
    if (this.allowed !== null) this.allowed = 0;
    const all = this.items.splice(0);
    for (const item of all) this.show(item);
    return all.length;
  }

  clear(): void {
    this.items = [];
    if (this.allowed !== null) this.allowed = 0;
  }
}
