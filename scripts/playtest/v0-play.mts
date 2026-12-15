// Harness v0: a scripted player that plays whole skirmishes through the window's own routes and WebSocket, with no
// model and no browser, checking the invariants on every reply and event. The CLI is v0.mts; the report is v0-report.mts.
/* eslint-disable @typescript-eslint/no-explicit-any */
import { randomBytes } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { sweepDone } from '../../src/combat/act.js';
import { combatLockBusy } from '../../src/combat/mutex.js';
import { seededRng } from '../../src/core/dice.js';
import { openDb, type Db } from '../../src/db/connection.js';
import { startHttpServer } from '../../src/transport/http.js';
import { bounded, Feed, Http, Stuck, type CallRecord, type Reply, type ServerEvent } from './v0-client.mjs';
import {
  dmNotes,
  exprBase,
  logTotals,
  reasonOf,
  rollsIn,
  shapeErrors,
  SHAPES,
  stateLeaks,
  targetNumbers,
  timingOf,
  whyNotOk,
  type Timing,
} from './v0-invariants.mjs';

export const SCENARIOS = ['tutorial', 'ambush', 'crypt', 'veterans', 'practice'] as const;

export interface HarnessOptions {
  scenarios: string[];
  /** Battlefields per scenario: the scenario's own, then rematches on new ones. */
  seeds: number;
  /** Pins Math.random, which the engine's dice draw from; null leaves the dice free. */
  diceSeed: number | null;
  watch: boolean;
  /** A fight still running past this round is abandoned and fails the run. */
  rounds: number;
  /** Lets attack reaction cards go and takes the first option of every other card. */
  flipReactions?: boolean;
  /** The bound on one wait for the foes' turns, in ms. */
  waitMs?: number;
  /** One line per fight as it ends. */
  progress?: (line: string) => void;
  /** Every act the player sends and the fight-log lines it gets back, for reading a fight through. */
  trace?: (line: string) => void;
  /** Tests only: a reply returned here stands in for the server's, so a test can show a check failing. */
  fakeRoute?: (request: { kind: string; method: 'GET' | 'POST'; path: string; body?: unknown }, db: Db) => Reply | null;
}

export type CheckId =
  | 'replies'
  | 'refusal_atomic'
  | 'hidden'
  | 'shapes'
  | 'ends'
  | 'cards_closed'
  | 'lock_free'
  | 'record'
  | 'undo'
  | 'dice_log'
  | 'engine_errors';

export const CHECKS: Record<CheckId, string> = {
  replies: 'Every reply is a success or a refusal the policy expected',
  refusal_atomic: 'A refusal changes nothing (a deliberate refused move at the start of every fight, and every other refusal)',
  hidden:
    'Nothing the player must not see: no foe AC or dm_note, no AC/DC beside a roll, and no hidden dice-log row in the rolls route, a combat event or a roll event',
  shapes: 'Replies, previews and events keep the shape the window reads',
  ends: 'The fight ends with an outcome within the round limit',
  cards_closed: 'No roll card or reaction card is open at the end',
  lock_free: 'The combat lock is free at the end',
  record: "The skirmish's fight record adds up to the fight log's totals",
  undo: "An undo after one of the player's moves puts the mover back (tried each party turn until one is undone)",
  dice_log: 'The dice log has a row for every open die on the party side (the first party turn with dice; none in a fight where the party rolls none)',
  engine_errors: 'The fight drive logs no error',
};

/** Checks the harness can always make happen: one that did not run in a fight is a break there (undo once the party has had a turn). */
export const MUST_RUN: readonly CheckId[] = ['replies', 'refusal_atomic', 'hidden', 'shapes', 'ends', 'cards_closed', 'lock_free', 'record', 'undo', 'engine_errors'];

/** Checks that need the fight to give them something; one that never ran in a run of all five scenarios fails it. */
export const FIGHT_DEPENDENT: readonly CheckId[] = ['dice_log'];

/** Checks watch mode cannot make: the engine moves the party, so there is no step of the player's to undo. */
export const NOT_IN_WATCH: readonly CheckId[] = ['undo'];

export type CheckStatus = 'pass' | 'fail' | 'not checked' | 'known failure';

export interface Break {
  check: CheckId;
  turn: string;
  detail: string;
  request?: string;
  reply?: string;
}

export interface FightResult {
  scenario: string;
  mode: 'scripted' | 'watch';
  index: number;
  battlefield_seed: number;
  skirmish_id: number;
  outcome: string | null;
  won: boolean;
  abandoned: boolean;
  stuck: string | null;
  rounds: number;
  party: Array<{ name: string; hp: number; hp_max: number; alive: boolean; dropped: boolean }>;
  party_hp_left: number;
  party_hp_max: number;
  dropped: string[];
  /** Cards raised over the fight, and how the harness answered them (none while watching: the engine answers). */
  cards: { raised: number; rolls: number; reactions_taken: number; reactions_let_go: number };
  refusals: { expected: number; unexpected: number; reasons: Record<string, number> };
  party_turns: number;
  calls: number;
  wall_ms: number;
  checks: Record<CheckId, CheckStatus>;
  /** The checks that ran in this fight; a status of pass means one of these held. */
  ran: CheckId[];
  /** The refused call made on purpose at the start, and what the server answered. */
  deliberate_refusal: { request: string; status: number; error: string | null } | null;
  /** Steps the undo check took before one was undone (or the fight ended). */
  undo_tries: number;
  /** Hidden dice-log rows the fight made: the ones the hidden check looked for in what the player saw. */
  hidden_rolls: number;
  breaks: Break[];
}

export interface Coverage {
  fights: number;
  /** How many fights each check ran in. */
  ran_in: Record<CheckId, number>;
  /** Checks that ran in no fight, leaving out those the mode cannot make. */
  never_ran: CheckId[];
  not_in_mode: CheckId[];
  /** The run covered all five scenarios, so a check that never ran fails it. */
  full: boolean;
}

export interface HarnessResult {
  options: HarnessOptions;
  started_at: string;
  wall_ms: number;
  fights: FightResult[];
  timings: Record<string, Timing>;
  refusals: Record<string, number>;
  coverage: Coverage;
  ok: boolean;
}

/** Whether a run holds: no check failed in any fight, and in a run of all five scenarios every check ran somewhere. */
export function judge(fights: FightResult[], options: Pick<HarnessOptions, 'scenarios' | 'watch'>): { ok: boolean; coverage: Coverage } {
  const ids = Object.keys(CHECKS) as CheckId[];
  const notInMode = options.watch ? [...NOT_IN_WATCH] : [];
  const ranIn = Object.fromEntries(ids.map((id) => [id, fights.filter((f) => f.ran.includes(id)).length])) as Record<CheckId, number>;
  const neverRan = ids.filter((id) => !notInMode.includes(id) && ranIn[id] === 0);
  const full = SCENARIOS.every((s) => options.scenarios.includes(s));
  const held = fights.every((f) => Object.values(f.checks).every((status) => status === 'pass' || status === 'not checked'));
  return {
    ok: fights.length > 0 && held && !(full && neverRan.length > 0),
    coverage: { fights: fights.length, ran_in: ranIn, never_ran: neverRan, not_in_mode: notInMode, full },
  };
}

/** The run's one-line verdict: "every invariant held" only when every check ran in every fight and held. */
export function verdictOf(result: Pick<HarnessResult, 'fights' | 'coverage' | 'ok'>): string {
  const ids = Object.keys(CHECKS) as CheckId[];
  const { coverage } = result;
  const n = result.fights.length;
  const ran = ids.filter((id) => coverage.ran_in[id] > 0);
  const partial = ran.filter((id) => coverage.ran_in[id] < n);
  const failing = ids.filter((id) => result.fights.some((f) => f.checks[id] === 'fail' || f.checks[id] === 'known failure'));
  const parts = [`${ran.length} of ${ids.length} checks ran over ${n} fight${n === 1 ? '' : 's'}`];
  if (partial.length > 0) parts.push(`only in some: ${partial.map((id) => `${id} in ${coverage.ran_in[id]} of ${n}`).join(', ')}`);
  if (coverage.never_ran.length > 0) parts.push(`never ran: ${coverage.never_ran.join(', ')}`);
  if (coverage.not_in_mode.length > 0) parts.push(`not made in watch mode: ${coverage.not_in_mode.join(', ')}`);
  const head =
    failing.length > 0
      ? `INVARIANTS BROKEN (${failing.join(', ')}), see the report`
      : !result.ok
        ? n === 0
          ? 'NO FIGHT WAS PLAYED'
          : 'NOT EVERY INVARIANT WAS CHECKED, see the report'
        : ran.length === ids.length && partial.length === 0
          ? 'every invariant held'
          : 'every check that ran held';
  return `${head}: ${parts.join('; ')}`;
}

/** Known engine defects the harness meets: a break whose detail matches is reported as a known failure, never hidden. */
export const KNOWN_FAILURES: Array<{ check: CheckId; match: RegExp; reason: string }> = [];

const BUSY = /still being resolved/i;
const tick = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));
const short = (value: unknown, max = 600): string => {
  const text = typeof value === 'string' ? value : JSON.stringify(value);
  return text === undefined ? 'undefined' : text.length > max ? `${text.slice(0, max)}...` : text;
};

type Expect = 'ok' | 'refusal' | 'either' | 'gone';

interface View {
  id: number;
  name: string;
  team: string;
  kind: string;
  x: number;
  y: number;
  hp_current: number;
  hp_max: number;
  alive: boolean;
  visible: boolean;
  footprint: number;
  movement_left: number;
  distance_ft: number | null;
  [key: string]: any;
}

/** Cells between two tokens on the grid, footprints included: 1 is adjacent. */
function gap(ax: number, ay: number, afp: number, b: View): number {
  const dx = Math.max(0, b.x - (ax + afp - 1), ax - (b.x + b.footprint - 1));
  const dy = Math.max(0, b.y - (ay + afp - 1), ay - (b.y + b.footprint - 1));
  return Math.max(dx, dy);
}

/** Steps (diagonals count one) from each open cell to one beside the foe, walking around the map's walls; a breadth-first search. */
function walkingSteps(map: { w: number; h: number; rows: string[] }, footprint: number, foe: View): Map<string, number> {
  const open = (x: number, y: number): boolean => {
    if (x < 0 || y < 0 || x + footprint > map.w || y + footprint > map.h) return false;
    for (let dy = 0; dy < footprint; dy += 1) for (let dx = 0; dx < footprint; dx += 1) if (map.rows[y + dy]?.[x + dx] === '#') return false;
    return true;
  };
  const steps = new Map<string, number>();
  let frontier: Array<[number, number]> = [];
  for (let y = 0; y < map.h; y += 1) {
    for (let x = 0; x < map.w; x += 1) {
      if (gap(x, y, footprint, foe) === 1 && open(x, y)) {
        steps.set(`${x},${y}`, 0);
        frontier.push([x, y]);
      }
    }
  }
  for (let d = 1; frontier.length > 0; d += 1) {
    const next: Array<[number, number]> = [];
    for (const [x, y] of frontier) {
      for (let dy = -1; dy <= 1; dy += 1) {
        for (let dx = -1; dx <= 1; dx += 1) {
          const key = `${x + dx},${y + dy}`;
          if (steps.has(key) || !open(x + dx, y + dy) || gap(x + dx, y + dy, footprint, foe) === 0) continue;
          steps.set(key, d);
          next.push([x + dx, y + dy]);
        }
      }
    }
    frontier = next;
  }
  return steps;
}

/** What a refusal must leave untouched, read off the player's battle state. */
function fingerprint(state: any): string {
  if (!state) return 'no fight';
  return JSON.stringify({
    round: state.round,
    turn: state.turn_index,
    status: state.encounter?.status,
    combatants: (state.combatants ?? []).map((c: any) => [
      c.id,
      c.x,
      c.y,
      c.hp_current,
      c.temp_hp,
      [...(c.conditions ?? [])].sort(),
      c.movement_left,
      c.action_used,
      c.bonus_used,
      c.reaction_used,
      c.alive,
      c.death_saves,
      c.concentration,
    ]),
    effects: (state.effects ?? []).map((e: any) => [e.id, e.active, e.remaining_rounds]),
    log: (state.log_tail ?? []).at(-1)?.id ?? null,
  });
}

const isParty = (c: { team: string; kind: string } | null | undefined): boolean => !!c && c.team === 'party' && c.kind !== 'monster';

/** One fight, from launch to its end checks. */
class Fight {
  readonly breaks: Break[] = [];
  readonly checked = new Set<CheckId>();
  readonly reasons: Record<string, number> = {};
  expected = 0;
  unexpected = 0;
  calls = 0;
  partyTurns = 0;
  cards = { raised: 0, rolls: 0, reactions_taken: 0, reactions_let_go: 0 };
  private readonly raised = new Set<string>();
  turn = 'launch';
  hidden = true;
  campaignId = 0;
  skirmishId = 0;
  encounterId = 0;
  seed = 0;
  /** The player's battle state as last read; null once the fight is over. */
  state: any = null;
  /** The last state read while the fight ran. */
  live: any = null;
  endEvent: any = null;
  readonly seenRolls = new Set<number>();
  /** The event ids of the roll events the player's feed carried; a hidden roll's row names its event. */
  readonly seenRollEvents = new Set<number>();
  hiddenRolls = 0;
  /** Why a must-run check could not run, for the break that says so. */
  private readonly whyNot = new Map<CheckId, string>();
  deliberate: FightResult['deliberate_refusal'] = null;
  private readonly answered = new Set<string>();
  private readonly inflight = new Set<Promise<unknown>>();
  private dice: { logIds: number[]; dice: Array<{ expr: string; total: number; line: string }>; turn: string } | null = null;
  private diceDone = false;
  private undoDone = false;
  undoTries = 0;
  private probeDone = false;
  private stopping = false;

  constructor(
    private readonly http: Http,
    private readonly feed: Feed,
    private readonly db: Db,
    readonly scenario: string,
    readonly index: number,
    private readonly options: HarnessOptions,
    /** Every console.error line of the run; the ones written during this fight are its engine errors. */
    private readonly errors: string[],
  ) {}

  fail(check: CheckId, detail: string, call?: CallRecord): void {
    this.breaks.push({
      check,
      turn: this.turn,
      detail,
      ...(call ? { request: `${call.method} ${call.path}${call.body === undefined ? '' : ` ${short(call.body, 300)}`}` } : {}),
      ...(call ? { reply: `${call.reply.status} ${short(call.reply.body)}` } : {}),
    });
  }

  /** Every reply passes here: its shape and what it shows the player. */
  watchCall(call: CallRecord): void {
    this.calls += 1;
    const body = call.reply.body;
    if (this.options.trace && (call.kind.startsWith('act:') || call.kind === 'undo')) {
      this.options.trace(`[${this.turn}] ${call.kind} ${short(call.body ?? '', 200)} -> ${call.reply.status}${call.reply.status >= 300 ? ` ${short(body?.error, 200)}` : ''}`);
      for (const line of Array.isArray(body?.log) ? body.log : []) this.options.trace(`    ${line.text}`);
    }
    const where = `${call.method} ${call.path.replace(/\?.*$/, '')}`;
    const leaks = dmNotes(body, 'reply');
    if (this.hidden && call.reply.status < 300) {
      if (call.kind.startsWith('act:')) {
        leaks.push(...targetNumbers(body?.log, 'reply.log'), ...stateLeaks(body?.state, 'reply.state', true));
      } else if (call.kind === 'undo') {
        leaks.push(...targetNumbers(body?.log, 'reply.log'), ...stateLeaks(body?.state, 'reply.state', true));
      } else if (['get:pending-rolls', 'get:reactions', 'get:rolls', 'get:combat-log', 'roll:resolve', 'reaction:answer'].includes(call.kind)) {
        leaks.push(...targetNumbers(body, 'reply'));
      } else if (call.kind === 'preview:attack') {
        leaks.push(...targetNumbers(body?.reasons, 'reply.reasons'));
      }
    }
    if (call.kind === 'get:rolls' && Array.isArray(body)) for (const row of body) this.seenRolls.add(row.id);
    if (leaks.length > 0) this.fail('hidden', `${where} shows ${leaks.slice(0, 5).join('; ')}`, call);
    if (call.reply.status >= 300) return;
    const shape: string[] = [];
    if (call.kind.startsWith('act:')) {
      shape.push(...shapeErrors(body, SHAPES.actReply, 'reply'), ...this.stateShape(body?.state, 'reply.state'));
    } else if (call.kind === 'preview:move') {
      shape.push(...shapeErrors(body, SHAPES.movePreview, 'reply'));
      if (!whyNotOk(body?.why_not)) shape.push('reply.why_not is not a string or null');
    } else if (call.kind === 'preview:attack') {
      shape.push(...shapeErrors(body, SHAPES.aimPreview, 'reply'));
      if (!whyNotOk(body?.why_not)) shape.push('reply.why_not is not a string or null');
    } else if (call.kind === 'skirmish:launch' || call.kind === 'skirmish:rematch') {
      shape.push(...shapeErrors(body, SHAPES.launch, 'reply'), ...shapeErrors(body?.skirmish, SHAPES.skirmish, 'reply.skirmish'));
    }
    if (shape.length > 0) this.fail('shapes', `${where}: ${shape.join('; ')}`, call);
  }

  private stateShape(state: any, where: string): string[] {
    const out = shapeErrors(state, SHAPES.state, where);
    for (const c of Array.isArray(state?.combatants) ? state.combatants.slice(0, 1) : []) out.push(...shapeErrors(c, SHAPES.combatant, `${where}.combatants[0]`));
    return out;
  }

  /** Every event passes here: what it shows, the cards it raises, the fight's end and the turn checked against the dice log. */
  watchEvent(event: ServerEvent): void {
    const payload = event.payload as any;
    const leaks = dmNotes(event, 'event');
    if (this.hidden) {
      if (['pending_roll', 'roll', 'pending_reaction', 'reaction_answered'].includes(event.kind)) {
        leaks.push(...targetNumbers(event.text, `${event.kind}.text`), ...targetNumbers(payload, `${event.kind}.payload`));
      }
      if (event.kind === 'combat') {
        leaks.push(
          ...targetNumbers(event.text, 'combat.text'),
          ...targetNumbers(payload?.log, 'combat.log'),
          ...targetNumbers(payload?.rolls, 'combat.rolls'),
          ...stateLeaks(payload?.state, 'combat.state', true),
        );
      }
    }
    if (leaks.length > 0) this.fail('hidden', `a ${event.kind} event shows ${leaks.slice(0, 5).join('; ')}`, undefined);
    if (event.kind === 'roll' && typeof event.event_id === 'number') this.seenRollEvents.add(event.event_id);
    if (event.kind === 'secret_roll') this.fail('hidden', `a secret_roll event reached the player: ${short(event.text, 200)}`);
    if (event.kind === 'combat') {
      const shape = payload?.state ? this.stateShape(payload.state, 'combat.state') : [];
      if (!Array.isArray(payload?.log)) shape.push('combat.log is not array');
      if (shape.length > 0) this.fail('shapes', `a combat event (${payload?.tool}): ${shape.join('; ')}`);
      for (const row of payload?.rolls ?? []) this.seenRolls.add(row.id);
      if (this.options.trace) for (const line of payload?.log ?? []) this.options.trace(`    (event ${payload.tool}) ${line.text}`);
      if (payload?.tool === 'end_encounter') this.endEvent = payload;
      this.noteDice(payload);
      const round = payload?.state?.round;
      if (this.options.watch && !this.stopping && typeof round === 'number' && round > this.options.rounds) {
        this.stopping = true;
        this.track(this.act({ kind: 'watch', on: false }, 'either'));
      }
    } else if (event.kind === 'pending_roll') {
      const shape = shapeErrors(payload, SHAPES.rollCard, 'pending_roll');
      if (shape.length > 0) this.fail('shapes', shape.join('; '));
      if (payload?.resolved_at === null) this.raise(`roll:${payload.id}`);
      // While watching, the engine answers every card itself; a click racing it would make the run unrepeatable.
      if (payload?.resolved_at === null && !this.options.watch) this.answerRoll(payload);
    } else if (event.kind === 'pending_reaction') {
      const shape = shapeErrors(payload, SHAPES.reactionCard, 'pending_reaction');
      if (shape.length > 0) this.fail('shapes', shape.join('; '));
      if (payload?.answered_at === null) this.raise(`reaction:${payload.id}`);
      if (payload?.answered_at === null && !this.options.watch) this.answerReaction(payload);
    }
  }

  private raise(key: string): void {
    if (this.raised.has(key)) return;
    this.raised.add(key);
    this.cards.raised += 1;
  }

  private track(promise: Promise<unknown>): void {
    const tracked = promise.catch((err: unknown) => this.fail('replies', `a card or switch call failed: ${(err as Error).message}`));
    this.inflight.add(tracked);
    void tracked.finally(() => this.inflight.delete(tracked));
  }

  /** A roll card is answered by rolling: the server rolls. */
  private answerRoll(card: any): void {
    const key = `roll:${card.id}`;
    if (this.answered.has(key)) return;
    this.answered.add(key);
    this.track(
      this.call('roll:resolve', 'POST', `/api/rolls/${card.id}/resolve`, undefined, this.options.watch ? 'either' : 'ok').then((reply) => {
        if (reply.status === 200) this.cards.rolls += 1;
      }),
    );
  }

  /** A reaction card: its first option when that is an attack, else let go; the flag flips both. */
  private answerReaction(card: any): void {
    const key = `reaction:${card.id}`;
    if (this.answered.has(key)) return;
    this.answered.add(key);
    const first = card.options?.[0];
    const attack = typeof first?.id === 'string' && /^(attack|retaliation):/.test(first.id);
    const take = first && first.id !== 'pass' && (this.options.flipReactions ? !attack : attack);
    const choice = take ? first.id : 'pass';
    this.track(
      this.call('reaction:answer', 'POST', `/api/reactions/${card.id}/answer`, { choice }, this.options.watch ? 'either' : 'ok').then((reply) => {
        if (reply.status !== 200) return;
        if (take) this.cards.reactions_taken += 1;
        else this.cards.reactions_let_go += 1;
      }),
    );
  }

  /** The first batch of fight-log lines with a party member's own dice becomes the turn checked against the dice log. */
  private noteDice(payload: any): void {
    if (this.dice || this.diceDone || !Array.isArray(payload?.log) || !payload?.state) return;
    const party = new Set((payload.state.combatants ?? []).filter((c: any) => c.team === 'party').map((c: any) => c.id));
    const dice = payload.log
      .filter((line: any) => party.has(line.actor_id) && line.kind !== 'undo')
      .flatMap((line: any) => rollsIn(line.payload).map((roll) => ({ ...roll, line: `${line.id} ${line.kind}: ${line.text}` })));
    if (dice.length === 0) return;
    this.dice = { logIds: payload.log.map((line: any) => line.id), dice, turn: this.turn };
  }

  private async checkDice(): Promise<void> {
    const pending = this.dice;
    if (!pending || this.diceDone) return;
    this.diceDone = true;
    const reply = await this.call('get:rolls', 'GET', `/api/campaigns/${this.campaignId}/rolls?limit=200`);
    if (!Array.isArray(reply.body)) {
      this.breaks.push({ check: 'dice_log', turn: pending.turn, detail: `the dice log could not be read: ${reply.status} ${short(reply.body, 300)}` });
      return;
    }
    const from = Math.min(...pending.logIds);
    const to = Math.max(...pending.logIds);
    const rows = reply.body.filter((row: any) => row.log_id !== null && row.log_id >= from && row.log_id <= to);
    const used = new Set<number>();
    const missing: string[] = [];
    for (const die of pending.dice) {
      const row = rows.find((r: any) => !used.has(r.id) && r.total === die.total && exprBase(r.expr) === exprBase(die.expr));
      if (row) used.add(row.id);
      else missing.push(`${die.expr} = ${die.total} (log ${die.line.slice(0, 120)})`);
    }
    this.checked.add('dice_log');
    if (missing.length > 0) {
      this.breaks.push({
        check: 'dice_log',
        turn: pending.turn,
        detail: `no dice-log row for ${missing.join('; ')}; rows for those lines: ${short(rows.map((r: any) => `${r.id} ${r.expr}=${r.total} log ${r.log_id}`), 400)}`,
      });
    }
  }

  /** One HTTP call with the policy's expectation: a busy refusal is retried, anything unexpected is a break. */
  async call(kind: string, method: 'GET' | 'POST', path: string, body?: unknown, expect: Expect = 'ok'): Promise<Reply> {
    for (let attempt = 0; ; attempt += 1) {
      const faked = this.options.fakeRoute?.({ kind, method, path, ...(body === undefined ? {} : { body }) }, this.db) ?? null;
      const reply = faked ?? (method === 'GET' ? await this.http.get(kind, path) : await this.http.post(kind, path, body));
      const call: CallRecord = { kind, method, path, ...(body === undefined ? {} : { body }), reply };
      if (reply.status < 300) {
        if (expect === 'refusal' || expect === 'gone') {
          this.unexpected += 1;
          this.fail('replies', `${kind} succeeded where the policy expected a refusal`, call);
        }
        return reply;
      }
      const message = reply.body?.error;
      const reason = `${kind} ${reply.status}: ${reasonOf(message)}`;
      this.reasons[reason] = (this.reasons[reason] ?? 0) + 1;
      if (reply.status === 409 && BUSY.test(String(message)) && attempt < 100) {
        this.expected += 1;
        await tick(20);
        continue;
      }
      const fine = expect === 'either' || (expect === 'refusal' && reply.status === 409) || (expect === 'gone' && reply.status === 404);
      if (fine) this.expected += 1;
      else {
        this.unexpected += 1;
        this.fail('replies', `${kind} was refused with ${reply.status}`, call);
      }
      return reply;
    }
  }

  act(action: Record<string, unknown>, expect: Expect = 'ok', kind = `act:${String(action.kind)}`): Promise<Reply> {
    return this.call(kind, 'POST', `/api/campaigns/${this.campaignId}/combat/act`, action, expect);
  }

  /** Waits for the foes' turns and any card call in flight, then reads the player's battle state off a fresh snapshot. */
  async settle(): Promise<any> {
    const started = performance.now();
    const waitMs = this.options.waitMs ?? 60_000;
    await bounded(sweepDone(this.campaignId), waitMs, "the foes' turns");
    for (let i = 0; combatLockBusy(this.campaignId); i += 1) {
      if (i * 5 > waitMs) throw new Stuck('the combat lock stayed held after the drive settled');
      if (this.inflight.size > 0) await bounded(Promise.allSettled([...this.inflight]), waitMs, 'the card answers');
      await tick(5);
      await sweepDone(this.campaignId);
    }
    await bounded(Promise.allSettled([...this.inflight]), waitMs, 'the card answers');
    const settledMs = performance.now() - started;
    const list = this.http.timings.get('settle (drive after the reply)') ?? [];
    list.push(settledMs);
    this.http.timings.set('settle (drive after the reply)', list);
    const snapshot: any = await this.feed.snapshot(this.campaignId, this.http.timings);
    for (const odd of this.feed.errors.splice(0)) this.fail('shapes', odd);
    const leaks = [...dmNotes(snapshot, 'snapshot'), ...stateLeaks(snapshot?.encounter, 'snapshot.encounter', this.hidden)];
    if (leaks.length > 0) this.fail('hidden', `the snapshot shows ${leaks.slice(0, 5).join('; ')}`);
    if (snapshot?.campaign?.settings?.dc_disclosure) this.hidden = snapshot.campaign.settings.dc_disclosure !== 'shown';
    const state = snapshot?.encounter ?? null;
    this.state = state;
    if (state) {
      const shape = this.stateShape(state, 'snapshot.encounter');
      if (shape.length > 0) this.fail('shapes', shape.join('; '));
      this.live = state;
    }
    await this.checkDice();
    return state;
  }

  /** An act the policy sends during a turn; a refusal is checked to have changed nothing. */
  async turnAct(action: Record<string, unknown>, expect: Expect = 'ok', kind?: string): Promise<{ reply: Reply; state: any }> {
    const before = fingerprint(this.state);
    const reply = await this.act(action, expect, kind);
    const state = await this.settle();
    if (reply.status >= 300) {
      this.checked.add('refusal_atomic');
      const after = fingerprint(state);
      if (after !== before) this.fail('refusal_atomic', `the refused ${String(action.kind)} changed the fight: before ${short(before, 300)} after ${short(after, 300)}`);
    }
    return { reply, state };
  }

  /**
   * Once a fight, before anything moves: a party member (the one whose turn it is, else the first) is sent onto the
   * cell of another living creature, which the engine must refuse whatever the dice did, and the refusal must cost nothing.
   */
  private async deliberateRefusal(state: any): Promise<void> {
    const living = ((state?.combatants ?? []) as View[]).filter((c) => c.alive).sort((a, b) => a.id - b.id);
    const actor = isParty(state?.active) ? living.find((c) => c.id === state.active.id) : living.find((c) => isParty(c));
    const onto = living
      .filter((c) => c.id !== actor?.id && c.visible !== false)
      .sort((a, b) => Number(isParty(a)) - Number(isParty(b)) || a.id - b.id)[0];
    if (!actor || !onto) {
      this.whyNot.set('refusal_atomic', `no party member and other creature to make the deliberate refusal with`);
      return;
    }
    const action = { kind: 'move', actor_id: actor.id, to: { x: onto.x, y: onto.y } };
    const { reply } = await this.turnAct(action, 'refusal', 'act:move (deliberate refusal)');
    this.deliberate = { request: `${actor.name} onto ${onto.name}'s cell (${onto.x},${onto.y})`, status: reply.status, error: reply.body?.error ?? null };
    if (reply.status < 300) this.fail('refusal_atomic', `the deliberate refusal was accepted: ${this.deliberate.request} answered ${reply.status}`);
  }

  me(state: any, id: number): View | undefined {
    return state?.combatants?.find((c: View) => c.id === id);
  }

  private stillMine(state: any, id: number): boolean {
    return !!state && state.encounter?.status === 'active' && state.active?.id === id;
  }

  private foes(state: any): View[] {
    return (state.combatants as View[])
      .filter((c) => c.team !== 'party' && c.alive && c.visible !== false && c.hp_current > 0)
      .sort((a, b) => (a.distance_ft ?? 9999) - (b.distance_ft ?? 9999) || a.id - b.id);
  }

  /** The attack to make from here: on the nearest foe any attack can reach, the best by range and advantage (lower is better). */
  private async chooseAttack(state: any, actorId: number): Promise<{ target: number; action: string; score: number } | null> {
    const attacks = (state.legal_actions as Array<{ id: string }>).filter((a) => a.id.startsWith('attack:')).map((a) => a.id.slice(7));
    if (attacks.length === 0) return null;
    let probe: { target: number; action: string } | null = null;
    let pick: { target: number; action: string; score: number } | null = null;
    for (const foe of this.foes(state).slice(0, 4)) {
      for (const action of attacks) {
        const aim = await this.call(
          'preview:attack',
          'GET',
          `/api/campaigns/${this.campaignId}/combat/preview/attack?actor=${actorId}&target=${foe.id}&action=${encodeURIComponent(action)}`,
        );
        if (aim.status !== 200) continue;
        if (!aim.body.can_attack) {
          if (!probe && /beyond/.test(String(aim.body.why_not))) probe = { target: foe.id, action };
          this.options.trace?.(`    aim ${foe.name} with ${action}: ${aim.body.why_not}`);
          continue;
        }
        const score = (aim.body.range === 'long' ? 1 : 0) + (aim.body.advantage === 'disadvantage' ? 2 : aim.body.advantage === 'advantage' ? -1 : 0);
        if (!pick || score < pick.score) pick = { target: foe.id, action, score };
      }
      if (pick) break;
    }
    if (probe) await this.probe(actorId, probe);
    return pick;
  }

  /** Once a fight: an attack the aim preview said is out of reach must be refused and cost nothing. */
  private async probe(actorId: number, probe: { target: number; action: string }): Promise<void> {
    if (this.probeDone || this.options.watch) return;
    this.probeDone = true;
    await this.turnAct({ kind: 'attack', actor_id: actorId, target_id: probe.target, action_name: probe.action }, 'refusal');
  }

  private canWalk(state: any, actorId: number): boolean {
    const me = this.me(state, actorId);
    return !!me && me.movement_left >= 5 && (state.legal_actions as Array<{ id: string }>).some((a) => a.id === 'move');
  }

  /** Cells the mover could stand in, not walls nor another living creature's. */
  private freeCells(state: any, me: View, reach: number): Array<{ x: number; y: number; walk: number }> {
    const map = state.map as { w: number; h: number; rows: string[] };
    const living = (state.combatants as View[]).filter((c) => c.alive && c.id !== me.id);
    const cells: Array<{ x: number; y: number; walk: number }> = [];
    for (let dy = -reach; dy <= reach; dy += 1) {
      for (let dx = -reach; dx <= reach; dx += 1) {
        const x = me.x + dx;
        const y = me.y + dy;
        if (x < 0 || y < 0 || x + me.footprint > map.w || y + me.footprint > map.h || (dx === 0 && dy === 0)) continue;
        if (map.rows[y]?.[x] === '#' || living.some((c) => gap(x, y, me.footprint, c) === 0)) continue;
        cells.push({ x, y, walk: Math.max(Math.abs(dx), Math.abs(dy)) });
      }
    }
    return cells;
  }

  /** Walks as near as it can to the nearest foe it can get nearer to, asking the move preview for candidate cells. */
  private async approach(state: any, actorId: number): Promise<boolean> {
    const me = this.me(state, actorId);
    if (!me || !this.canWalk(state, actorId)) return false;
    const free = this.freeCells(state, me, Math.floor(me.movement_left / 5));
    for (const foe of this.foes(state).slice(0, 3)) {
      // Nearness is the walk around the map's walls to the foe's side, or the straight line when no walk gets there.
      const steps = walkingSteps(state.map, me.footprint, foe);
      const near = (x: number, y: number): number => steps.get(`${x},${y}`) ?? 1000 + gap(x, y, me.footprint, foe);
      const now = near(me.x, me.y);
      const cells = free
        .map((cell) => ({ ...cell, d: near(cell.x, cell.y) }))
        .filter((cell) => cell.d < now)
        .sort((a, b) => a.d - b.d || a.walk - b.walk || a.y - b.y || a.x - b.x);
      let fallback: { x: number; y: number } | null = null;
      let chosen: { x: number; y: number } | null = null;
      for (const cell of cells.slice(0, 40)) {
        const preview = await this.call('preview:move', 'GET', `/api/campaigns/${this.campaignId}/combat/preview/move?actor=${actorId}&x=${cell.x}&y=${cell.y}`);
        if (preview.status !== 200 || !preview.body.reachable) {
          this.options.trace?.(`    walk to (${cell.x},${cell.y}): ${preview.body?.why_not ?? preview.body?.error}`);
          continue;
        }
        if (preview.body.provokes.length === 0) {
          chosen = cell;
          break;
        }
        fallback ??= cell;
      }
      const to = chosen ?? fallback;
      if (!to) continue;
      const { reply } = await this.turnAct({ kind: 'move', actor_id: actorId, to: { x: to.x, y: to.y } });
      return reply.status === 200;
    }
    return false;
  }

  /**
   * Before the policy acts, each party turn until one is undone: a one-cell step that provokes nothing, then the undo,
   * which must put the mover back with its movement. A step refused or not taken is tried again next turn.
   */
  private async checkUndo(state: any, actorId: number): Promise<void> {
    const me = this.me(state, actorId);
    if (this.undoDone || this.options.watch || !me || !this.canWalk(state, actorId)) return;
    for (const cell of this.freeCells(state, me, 1).sort((a, b) => a.y - b.y || a.x - b.x)) {
      const preview = await this.call('preview:move', 'GET', `/api/campaigns/${this.campaignId}/combat/preview/move?actor=${actorId}&x=${cell.x}&y=${cell.y}`);
      if (preview.status !== 200 || !preview.body.reachable || preview.body.provokes.length > 0) continue;
      this.undoTries += 1;
      const from = { x: me.x, y: me.y, movement_left: me.movement_left };
      const { reply: moved, state: after } = await this.turnAct({ kind: 'move', actor_id: actorId, to: { x: cell.x, y: cell.y } }, 'ok', 'act:move (undo check)');
      const stepped = this.me(after, actorId);
      if (moved.status !== 200 || !stepped || (stepped.x === from.x && stepped.y === from.y)) {
        this.options.trace?.(`    undo check: the step to (${cell.x},${cell.y}) was not taken (${moved.status}); tried again next party turn`);
        return;
      }
      this.undoDone = true;
      const reply = await this.call('undo', 'POST', `/api/campaigns/${this.campaignId}/combat/undo`);
      const back = this.me(await this.settle(), actorId);
      this.checked.add('undo');
      if (reply.status !== 200 || !back || back.x !== from.x || back.y !== from.y || back.movement_left !== from.movement_left) {
        this.fail(
          'undo',
          `after the undo ${me.name} is at (${back?.x},${back?.y}) with ${back?.movement_left} ft left; before the step (${from.x},${from.y}) with ${from.movement_left} ft (undo replied ${reply.status})`,
        );
      }
      return;
    }
  }

  /**
   * One party turn by the policy: attack from here when an attack can hit without a long-range or Disadvantage penalty,
   * else walk nearer first and attack with what can then hit; heal under half hit points; end the turn.
   */
  private async partyTurn(state: any): Promise<void> {
    const actorId = state.active.id as number;
    this.partyTurns += 1;
    const me = this.me(state, actorId);
    this.turn = `round ${state.round}, ${me?.name ?? actorId}`;
    this.options.trace?.(
      `[${this.turn}] at (${me?.x},${me?.y}) ${me?.hp_current}/${me?.hp_max} hp, ${me?.movement_left} ft, conditions [${me?.conditions?.join(', ') ?? ''}]; ` +
        `foes ${(state.combatants as View[])
          .filter((c) => c.team !== 'party' && c.alive)
          .map((c) => `${c.name}@(${c.x},${c.y})${c.visible === false ? ' unseen' : ''} ${c.distance_ft}ft`)
          .join('; ')}; legal ${(state.legal_actions as Array<{ id: string }>).map((a) => a.id).join(' ')}`,
    );
    await this.checkUndo(state, actorId);
    let current = this.state;
    if (me && me.hp_current > 0) {
      let walked = false;
      for (let step = 0; step < 12 && this.stillMine(current, actorId); step += 1) {
        const pick = await this.chooseAttack(current, actorId);
        if ((!pick || pick.score > 0) && !walked && this.canWalk(current, actorId)) {
          walked = true;
          if (await this.approach(current, actorId)) {
            current = this.state;
            continue;
          }
        }
        if (!pick) break;
        const done = await this.turnAct({ kind: 'attack', actor_id: actorId, target_id: pick.target, action_name: pick.action });
        current = done.state;
        if (done.reply.status !== 200) break;
      }
      const now = this.me(current, actorId);
      const heal = ((current?.legal_actions ?? []) as Array<{ id: string; hint: string }>).find(
        (a) => a.id.startsWith('feature:') && /^Regain\b.*hit points/i.test(a.hint),
      );
      if (this.stillMine(current, actorId) && now && heal && now.hp_current < now.hp_max / 2) {
        current = (await this.turnAct({ kind: 'use', actor_id: actorId, action_name: heal.id.slice('feature:'.length) })).state;
      }
    }
    if (this.stillMine(current, actorId)) {
      await this.act({ kind: 'end_turn', actor_id: actorId });
    }
  }

  async abandon(): Promise<void> {
    if (this.options.watch) {
      await this.act({ kind: 'watch', on: false }, 'either');
      await this.settle();
    }
    await this.call('skirmish:abandon', 'POST', `/api/skirmishes/${this.skirmishId}/abandon`);
  }

  async play(launch: () => Promise<Reply>): Promise<FightResult> {
    const started = performance.now();
    let abandoned = false;
    let stuck: string | null = null;
    const errorsAt = this.errors.length;
    try {
      const launched = await launch();
      if (launched.status !== 201) throw new Stuck(`the launch was refused: ${short(launched.body)}`);
      this.campaignId = launched.body.campaign_id;
      this.skirmishId = launched.body.skirmish.id;
      this.seed = launched.body.skirmish.seed;
      this.turn = 'start';
      let state = await this.settle();
      this.encounterId = state?.encounter?.id ?? 0;
      await this.deliberateRefusal(state);
      // A foe up first waits for the window; resume is harmless when the player is up.
      await this.act({ kind: 'resume' });
      if (this.options.watch) await this.act({ kind: 'watch', on: true });
      let stalls = 0;
      const limit = this.options.rounds * 20 + 50;
      for (let step = 0; step < limit; step += 1) {
        state = await this.settle();
        if (!state || state.encounter?.status !== 'active') break;
        if (state.round > this.options.rounds) {
          this.turn = `round ${state.round}`;
          abandoned = true;
          await this.abandon();
          break;
        }
        if (!this.options.watch && isParty(state.active) && !state.encounter.auto_party) {
          stalls = 0;
          await this.partyTurn(state);
          continue;
        }
        stalls += 1;
        if (stalls > 5) throw new Stuck(`the fight stood still on ${state.active?.name ?? 'nobody'}'s turn after ${stalls - 1} resumes`);
        this.turn = `round ${state.round}, ${state.active?.name ?? '?'} (resume)`;
        await this.act({ kind: 'resume' });
      }
    } catch (err) {
      stuck = (err as Error).message;
      this.fail('ends', `the fight did not finish: ${stuck}`);
      try {
        if (this.skirmishId) {
          // Any card still waiting is answered so the drive can stop, then the fight is left.
          for (const card of (await this.call('get:pending-rolls', 'GET', `/api/campaigns/${this.campaignId}/pending-rolls`)).body ?? []) this.answerRoll(card);
          for (const card of (await this.call('get:reactions', 'GET', `/api/campaigns/${this.campaignId}/reactions`)).body ?? []) this.answerReaction(card);
          await bounded(sweepDone(this.campaignId), this.options.waitMs ?? 60_000, 'the drive after a stuck fight');
          const left = await this.call('skirmish:abandon', 'POST', `/api/skirmishes/${this.skirmishId}/abandon`, undefined, 'either');
          abandoned = left.status === 200;
        }
      } catch {
        // The fight is reported stuck either way; the next one launches fresh.
      }
    }
    this.turn = 'end';
    const result = await this.finish(abandoned, stuck);
    for (const line of this.errors.slice(errorsAt)) this.fail('engine_errors', line.slice(0, 800));
    this.checked.add('engine_errors');
    this.mustHaveRun();
    result.wall_ms = Math.round(performance.now() - started);
    result.breaks = this.breaks;
    result.checks = this.statuses();
    result.ran = (Object.keys(CHECKS) as CheckId[]).filter((id) => this.checked.has(id));
    result.deliberate_refusal = this.deliberate;
    result.undo_tries = this.undoTries;
    result.hidden_rolls = this.hiddenRolls;
    result.refusals = { expected: this.expected, unexpected: this.unexpected, reasons: this.reasons };
    result.calls = this.calls;
    return result;
  }

  /** A must-run check that did not run is a break of this fight, with the reason; undo only once the party has had a turn. */
  private mustHaveRun(): void {
    if (this.partyTurns > 0) {
      this.whyNot.set('undo', `${this.partyTurns} party turn(s), ${this.undoTries} step(s) tried, none taken and undone`);
    }
    for (const id of MUST_RUN) {
      if (this.checked.has(id) || this.breaks.some((b) => b.check === id)) continue;
      if (this.options.watch && NOT_IN_WATCH.includes(id)) continue;
      if (id === 'undo' && this.partyTurns === 0) continue;
      const why = this.whyNot.get(id) ?? (this.campaignId ? 'nothing in the fight reached it' : 'the fight never launched');
      this.fail(id, `did not run in this fight: ${why}`);
    }
  }

  private statuses(): Record<CheckId, CheckStatus> {
    return Object.fromEntries(
      (Object.keys(CHECKS) as CheckId[]).map((id) => {
        const mine = this.breaks.filter((b) => b.check === id);
        if (mine.length === 0) return [id, this.checked.has(id) ? 'pass' : 'not checked'];
        const known = mine.every((b) => KNOWN_FAILURES.some((k) => k.check === id && k.match.test(b.detail)));
        return [id, known ? 'known failure' : 'fail'];
      }),
    ) as Record<CheckId, CheckStatus>;
  }

  /** The end checks: an outcome in time, no card open, the lock free, the record against the log, no hidden roll shown. */
  private async finish(abandoned: boolean, stuck: string | null): Promise<FightResult> {
    await bounded(Promise.allSettled([...this.inflight]), this.options.waitMs ?? 60_000, 'the card answers').catch(() => undefined);
    const final = this.endEvent?.state ?? this.live;
    const outcome: string | null = final?.encounter?.outcome ?? null;
    const rounds: number = final?.round ?? 0;
    this.checked.add('ends');
    if (!stuck && (abandoned || !outcome)) this.fail('ends', abandoned ? `still running after round ${this.options.rounds}: abandoned` : 'the fight ended with no outcome');
    this.checked.add('replies');
    this.checked.add('shapes');
    this.checked.add('hidden');

    if (this.campaignId) {
      const rolls = await this.call('get:pending-rolls', 'GET', `/api/campaigns/${this.campaignId}/pending-rolls`);
      const reactions = await this.call('get:reactions', 'GET', `/api/campaigns/${this.campaignId}/reactions`);
      this.checked.add('cards_closed');
      if (!Array.isArray(rolls.body) || rolls.body.length > 0) this.fail('cards_closed', `roll cards still open: ${short(rolls.body, 300)}`);
      if (!Array.isArray(reactions.body) || reactions.body.length > 0) this.fail('cards_closed', `reaction cards still open: ${short(reactions.body, 300)}`);

      this.checked.add('lock_free');
      if (combatLockBusy(this.campaignId)) this.fail('lock_free', 'the combat lock is held after the fight');
      const door = await this.act({ kind: 'resume' }, 'gone');
      if (door.status !== 404) this.fail('lock_free', `an act after the end answered ${door.status}: ${short(door.body?.error ?? door.body, 200)}`);

      await this.checkRecord(outcome, rounds);
      const hiddenRows = this.db
        .prepare('SELECT id, event_id FROM roll WHERE campaign_id = ? AND hidden = 1')
        .all(this.campaignId) as Array<{ id: number; event_id: number | null }>;
      this.hiddenRolls = hiddenRows.length;
      const shown = hiddenRows.filter((row) => this.seenRolls.has(row.id) || (row.event_id !== null && this.seenRollEvents.has(row.event_id)));
      if (shown.length > 0) this.fail('hidden', `hidden rolls reached the player: ${shown.map((r) => r.id).join(', ')}`);
    }

    const record = await this.recordOf();
    const party = ((final?.combatants ?? []) as View[]).filter((c) => c.team === 'party');
    const droppedNames = new Set<string>(record?.dropped ?? []);
    const members = party.map((c) => ({ name: c.name, hp: c.hp_current, hp_max: c.hp_max, alive: c.alive, dropped: droppedNames.has(c.name) }));
    return {
      scenario: this.scenario,
      mode: this.options.watch ? 'watch' : 'scripted',
      index: this.index,
      battlefield_seed: this.seed,
      skirmish_id: this.skirmishId,
      outcome,
      won: outcome === 'victory',
      abandoned,
      stuck,
      rounds,
      party: members,
      party_hp_left: members.reduce((sum, m) => sum + m.hp, 0),
      party_hp_max: members.reduce((sum, m) => sum + m.hp_max, 0),
      dropped: members.filter((m) => m.dropped).map((m) => m.name),
      cards: { ...this.cards },
      refusals: { expected: 0, unexpected: 0, reasons: {} },
      party_turns: this.partyTurns,
      calls: 0,
      wall_ms: 0,
      checks: {} as Record<CheckId, CheckStatus>,
      ran: [],
      deliberate_refusal: null,
      undo_tries: 0,
      hidden_rolls: 0,
      breaks: [],
    };
  }

  private recordCache: any = undefined;

  private async recordOf(): Promise<any> {
    if (this.recordCache !== undefined) return this.recordCache;
    const list = await this.call('get:skirmishes', 'GET', '/api/skirmishes');
    const item = (list.body?.skirmishes ?? []).find((s: any) => s.id === this.skirmishId);
    if (item) {
      const shape = shapeErrors(item, SHAPES.skirmish, 'skirmish');
      if (shape.length > 0) this.fail('shapes', shape.join('; '));
    }
    this.recordCache = item?.record ?? null;
    return this.recordCache;
  }

  private async checkRecord(outcome: string | null, rounds: number): Promise<void> {
    const record = await this.recordOf();
    if (!record) {
      this.fail('record', 'the skirmish list carries no record for this fight');
      return;
    }
    const shape = shapeErrors(record, SHAPES.record, 'record');
    if (shape.length > 0) this.fail('shapes', shape.join('; '));
    const log = await this.call('get:combat-log', 'GET', `/api/campaigns/${this.campaignId}/combat-log?encounter=${this.encounterId}&limit=1000`);
    if (!Array.isArray(log.body)) {
      this.fail('record', `the fight log could not be read: ${log.status} ${short(log.body, 300)}`);
      return;
    }
    if (log.body.length >= 1000) {
      this.fail('record', "the fight log is longer than the route's 1000-line page, so its totals cannot be summed");
      return;
    }
    this.checked.add('record');
    const totals = logTotals(log.body);
    const wrong: string[] = [];
    for (const c of record.combatants as any[]) {
      const sum = totals.get(c.id) ?? { damage_dealt: 0, damage_taken: 0, healed: 0 };
      for (const key of ['damage_dealt', 'damage_taken', 'healed'] as const) {
        if (c[key] !== sum[key]) wrong.push(`${c.name} ${key}: record ${c[key]}, log ${sum[key]}`);
      }
    }
    for (const c of (this.endEvent?.summary?.combatants ?? []) as any[]) {
      const mine = (record.combatants as any[]).find((r) => r.id === c.id);
      for (const key of ['damage_dealt', 'damage_taken', 'healed'] as const) {
        if (mine && mine[key] !== c[key]) wrong.push(`${c.name} ${key}: record ${mine[key]}, end summary ${c[key]}`);
      }
    }
    if (record.outcome !== outcome) wrong.push(`outcome: record ${record.outcome}, fight ${outcome}`);
    if (record.rounds !== rounds) wrong.push(`rounds: record ${record.rounds}, fight ${rounds}`);
    if (wrong.length > 0) this.fail('record', wrong.slice(0, 8).join('; '));
  }
}

/** Starts the server in-process on a throwaway database, plays every fight asked for, and answers with the numbers. */
export async function runHarness(options: HarnessOptions): Promise<HarnessResult> {
  const startedAt = new Date();
  const started = performance.now();
  const saved = {
    random: Math.random,
    log: console.log,
    error: console.error,
    portraits: process.env.DND_AI_PORTRAITS_DIR,
    cloudflare: Object.fromEntries(Object.entries(process.env).filter(([key]) => key.startsWith('CLOUDFLARE_'))),
  };
  const errors: string[] = [];
  const temp = mkdtempSync(join(tmpdir(), 'dnd-playtest-v0-'));
  // The harness's server must never reach a paid image service, whatever the shell holds.
  for (const key of Object.keys(saved.cloudflare)) delete process.env[key];
  process.env.DND_AI_PORTRAITS_DIR = join(temp, 'portraits');
  if (options.diceSeed !== null) Math.random = seededRng(options.diceSeed);
  // The server logs every request; the harness reports what it measured instead, and keeps every error.
  console.log = () => undefined;
  console.error = (...parts: unknown[]) => {
    errors.push(parts.map((p) => (p instanceof Error ? (p.stack ?? p.message) : String(p))).join(' '));
  };
  const db = openDb(join(temp, 'v0.sqlite'));
  let server: Awaited<ReturnType<typeof startHttpServer>> | null = null;
  let feed: Feed | null = null;
  const fights: FightResult[] = [];
  const timings = new Map<string, number[]>();
  try {
    server = await startHttpServer(db, { port: 0, secret: randomBytes(16).toString('hex') });
    feed = await Feed.open(server.port);
    for (const scenario of options.scenarios) {
      let previous: number | null = null;
      for (let index = 0; index < options.seeds; index += 1) {
        const http = new Http(`http://127.0.0.1:${server.port}`);
        const fight = new Fight(http, feed, db, scenario, index, options, errors);
        http.onCall = (call) => fight.watchCall(call);
        feed.onEvent = (event) => fight.watchEvent(event);
        const prior = previous;
        const launch = (): Promise<Reply> =>
          prior === null
            ? fight.call('skirmish:launch', 'POST', '/api/skirmishes', { scenario })
            : fight.call('skirmish:rematch', 'POST', `/api/skirmishes/${prior}/rematch`, { seed: 'new' });
        const result = await fight.play(async () => {
          const reply = await launch();
          // A rematch refused because the last fight never ended starts a fresh save instead.
          return reply.status === 201 || prior === null ? reply : fight.call('skirmish:launch', 'POST', '/api/skirmishes', { scenario });
        });
        fights.push(result);
        previous = result.skirmish_id || null;
        for (const [kind, list] of http.timings) timings.set(kind, [...(timings.get(kind) ?? []), ...list]);
        options.progress?.(
          `${scenario} #${index + 1} (battlefield ${result.battlefield_seed}): ${result.outcome ?? 'no outcome'} in ${result.rounds} rounds, ` +
            `party ${result.party_hp_left}/${result.party_hp_max} hp, ${result.breaks.length} invariant break(s), ${result.wall_ms} ms`,
        );
      }
    }
  } finally {
    feed?.close();
    await server?.close();
    db.close();
    Math.random = saved.random;
    console.log = saved.log;
    console.error = saved.error;
    if (saved.portraits === undefined) delete process.env.DND_AI_PORTRAITS_DIR;
    else process.env.DND_AI_PORTRAITS_DIR = saved.portraits;
    Object.assign(process.env, saved.cloudflare);
    rmSync(temp, { recursive: true, force: true });
  }
  const refusals: Record<string, number> = {};
  for (const fight of fights) for (const [reason, n] of Object.entries(fight.refusals.reasons)) refusals[reason] = (refusals[reason] ?? 0) + n;
  const { ok, coverage } = judge(fights, options);
  return {
    options,
    started_at: startedAt.toISOString(),
    wall_ms: Math.round(performance.now() - started),
    fights,
    timings: Object.fromEntries([...timings].sort(([a], [b]) => a.localeCompare(b)).map(([kind, list]) => [kind, timingOf(list)])),
    refusals,
    coverage,
    ok,
  };
}
