// Hidden creatures stay hidden across roll purposes, the fight's end, and the active turn's legal actions.
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import WebSocket from 'ws';
import { sweepDone } from '../src/combat/act.js';
import { driveFight } from '../src/combat/drive.js';
import { damageCombatant, startEncounter } from '../src/combat/engine.js';
import type { BattleMap } from '../src/combat/map.js';
import {
  activeEncounter,
  battleState,
  getBattleState,
  getCombatant,
  listCombatants,
  type BattleState,
  type Combatant,
  type EncounterRow,
} from '../src/combat/state.js';
import { createCampaign } from '../src/core/campaign.js';
import { createCharacter } from '../src/core/character.js';
import type { PendingRollRow } from '../src/core/rolls.js';
import { openDb, type Db } from '../src/db/connection.js';
import { fightRecord } from '../src/skirmish/record.js';
import { HOST, startHttpServer } from '../src/transport/http.js';
import { resolvePendingRollsImmediately } from './helpers.js';

process.env.DND_AI_PORTRAITS_DIR ??= mkdtempSync(join(tmpdir(), 'dnd-portraits-hidden-leftovers-'));

const PLANTED = 'Zorvexquillian';
const NUMBERS = ['54321', '12345', '31337'];
const realRandom = Math.random;

let db: Db;
let base: string;
let wsUrl: string;
let stop: () => Promise<void>;

beforeAll(async () => {
  db = openDb(':memory:');
  db.prepare("INSERT INTO sqlite_sequence (name, seq) VALUES ('combatant', 70000)").run();
  const started = await startHttpServer(db, { port: 0, secret: 'hiddenleftovers0123456789abcdef01' });
  base = `http://${HOST}:${started.port}`;
  wsUrl = `ws://${HOST}:${started.port}/ws`;
  stop = started.close;
});

afterAll(async () => {
  await stop();
});

afterEach(() => {
  Math.random = realRandom;
});

interface Seen {
  surface: string;
  text: string;
  status?: number;
}

async function call(method: string, url: string, body?: unknown): Promise<Seen & { status: number; json: unknown }> {
  const res = await fetch(`${base}${url}`, {
    method,
    ...(body === undefined ? {} : { headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }),
  });
  const text = await res.text();
  let json: unknown = null;
  try {
    json = JSON.parse(text);
  } catch {
    json = null;
  }
  return { surface: `${method} ${url}`, status: res.status, text, json };
}

async function playerSocket(campaignId: number): Promise<{ seen: Seen[]; close: () => Promise<void> }> {
  const seen: Seen[] = [];
  const socket = new WebSocket(wsUrl);
  let arrived: () => void = () => undefined;
  const subscribe = (): Promise<void> =>
    new Promise<void>((resolve) => {
      arrived = resolve;
      socket.send(JSON.stringify({ type: 'subscribe', campaignId }));
    });
  socket.on('message', (raw) => {
    const text = String(raw);
    const message = JSON.parse(text) as { type: string; event?: { kind: string } };
    seen.push({ surface: `ws ${message.type}${message.event ? ` ${message.event.kind}` : ''}`, text });
    if (message.type === 'snapshot') arrived();
  });
  await new Promise<void>((resolve, reject) => {
    socket.once('error', reject);
    socket.once('open', () => resolve());
  });
  await subscribe();
  return {
    seen,
    close: async () => {
      await subscribe();
      socket.close();
    },
  };
}

const open = (w = 20, h = 10): BattleMap => ({ w, h, rows: Array.from({ length: h }, () => '.'.repeat(w)), features: [] });

interface Fight {
  campaignId: number;
  encounterId: number;
  pc: number;
  goblin: number;
}

/** Borg the Fighter against one Goblin Warrior on an open field, with the chosen player-roll setting. */
async function openFight(opts: { rolls?: 'all' | 'none'; on?: Db } = {}): Promise<Fight> {
  const on = opts.on ?? db;
  const campaignId = createCampaign(on, {
    name: 'Hidden leftovers',
    story_shape: 'sandbox',
    settings: { player_rolls: opts.rolls ?? 'none' },
  }).campaign_id;
  createCharacter(on, {
    campaign_id: campaignId,
    name: 'Borg',
    species: 'Dwarf',
    class: 'Fighter',
    background: 'Soldier',
    ability_method: 'standard_array',
    abilities: { str: 15, dex: 10, con: 14, int: 8, wis: 12, cha: 13 },
    ability_bonuses: { str: 2, con: 1 },
    skill_choices: ['athletics', 'perception'],
  });
  const clicking = resolvePendingRollsImmediately(on);
  await startEncounter(on, {
    campaign_id: campaignId,
    seed: 5,
    terrain: 'road',
    size: 'small',
    enemies: [{ creature: 'Goblin Warrior' }],
    driver: 'window',
  });
  clicking();
  const encounterId = activeEncounter(on, campaignId)!.id;
  on.prepare('UPDATE encounter SET map_json = ? WHERE id = ?').run(JSON.stringify(open()), encounterId);
  const all = listCombatants(on, encounterId);
  return { campaignId, encounterId, pc: all.find((c) => c.kind === 'pc')!.id, goblin: all.find((c) => c.team === 'enemy')!.id };
}

const place = (id: number, x: number, y: number, on: Db = db): void => {
  on.prepare('UPDATE combatant SET x = ?, y = ? WHERE id = ?').run(x, y, id);
};

const get = (f: Fight, id: number): Combatant => getCombatant(db, f.encounterId, id);

/** The initiative order exactly as listed, the turn handed fresh to the first. */
function order(f: Fight, ids: number[], on: Db = db): void {
  ids.forEach((id, i) => on.prepare('UPDATE combatant SET initiative_order = ? WHERE id = ?').run(i, id));
  on.prepare('UPDATE encounter SET turn_index = 0 WHERE id = ?').run(f.encounterId);
  on.prepare('UPDATE combatant SET action_used = 0, bonus_used = 0, reaction_used = 0, movement_left = speed WHERE id = ?').run(ids[0]!);
}

function toughen(id: number, hp = 300): void {
  db.prepare('UPDATE combatant SET hp_max = ?, hp_current = ? WHERE id = ?').run(hp, hp, id);
  db.prepare('UPDATE character SET hp_max = ?, hp_current = ? WHERE id = (SELECT character_id FROM combatant WHERE id = ?)').run(hp, hp, id);
}

/** The planted name and numbers on the foe that must not be told. */
function plant(id: number): void {
  db.prepare('UPDATE combatant SET name = ?, hp_max = 54321, hp_current = 54321, ac = 12345, initiative = 31337 WHERE id = ?').run(PLANTED, id);
}

/** Hidden by the table, by a Hide's flag alone, Invisible and hidden, or Invisible alone. */
type Way = 'table' | 'hide' | 'invisible hidden' | 'invisible';

function unseen(id: number, how: Way): void {
  db.prepare(
    `UPDATE combatant SET visible = ?, flags_json = ${how === 'hide' || how === 'invisible hidden' ? `json_set(COALESCE(flags_json, '{}'), '$.hidden', json('true'))` : `json_remove(COALESCE(flags_json, '{}'), '$.hidden')`}, conditions_json = ? WHERE id = ?`,
  ).run(how === 'table' ? 0 : 1, how === 'invisible' || how === 'invisible hidden' ? '["invisible"]' : '[]', id);
}

function grapple(f: Fight, grappler: number): void {
  const pc = get(f, f.pc);
  const foe = get(f, grappler);
  db.prepare('UPDATE combatant SET conditions_json = ?, flags_json = ? WHERE id = ?').run(
    JSON.stringify([...new Set([...pc.conditions, 'grappled'])]),
    JSON.stringify({ ...pc.flags, grappled_by: grappler }),
    f.pc,
  );
  db.prepare('UPDATE combatant SET flags_json = ? WHERE id = ?').run(
    JSON.stringify({ ...foe.flags, grappling: [...new Set([...(foe.flags.grappling ?? []), f.pc])] }),
    grappler,
  );
}

const leaks = (text: string, id: number): string[] => {
  const found: string[] = [];
  if (text.includes(PLANTED)) found.push('name');
  for (const n of NUMBERS) if (text.includes(n)) found.push(n);
  if (new RegExp(`\\b${id}\\b`).test(text)) found.push('id');
  return found;
};

/** Pins the d20s: each call to Math.random hands out the next value, the last one repeating. */
function dice(...values: number[]): void {
  let i = 0;
  Math.random = () => values[Math.min(i++, values.length - 1)]!;
}

const tick = (ms = 5): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

const rawPending = (campaignId: number): PendingRollRow[] =>
  db.prepare('SELECT * FROM pending_roll WHERE campaign_id = ? ORDER BY id').all(campaignId) as PendingRollRow[];

const openPending = (campaignId: number): PendingRollRow | undefined =>
  db.prepare('SELECT * FROM pending_roll WHERE campaign_id = ? AND resolved_at IS NULL ORDER BY id').get(campaignId) as PendingRollRow | undefined;

async function waitForPending(campaignId: number): Promise<PendingRollRow> {
  for (let tries = 0; tries < 400; tries += 1) {
    const row = openPending(campaignId);
    if (row) return row;
    await tick();
  }
  throw new Error('The engine never asked the player to roll.');
}

interface EventMessage {
  type: string;
  event?: { kind: string; text: string; payload: Record<string, unknown> };
}

const eventMessages = (seen: Seen[]): EventMessage[] =>
  seen.map((one) => JSON.parse(one.text) as EventMessage).filter((message) => message.type === 'event' && message.event !== undefined);

/** Answers the player's roll cards until the act reply settles, collecting each card row and socket event. */
async function answerCardsUntil(
  acting: Promise<Seen & { status: number; json: unknown }>,
  campaignId: number,
  socket: Seen[],
): Promise<{ reply: Seen & { status: number; json: unknown }; pending: PendingRollRow[] }> {
  let done = false;
  let reply: Seen & { status: number; json: unknown } | undefined;
  void acting.then((one) => {
    done = true;
    reply = one;
  });
  const pending: PendingRollRow[] = [];
  for (let tries = 0; tries < 800 && !done; tries += 1) {
    const row = openPending(campaignId);
    if (row) {
      pending.push(row);
      const resolved = await call('POST', `/api/rolls/${row.id}/resolve`, {});
      expect(resolved.status).toBe(200);
    } else {
      await tick();
    }
  }
  const answered = await acting;
  await sweepDone(campaignId);
  // Let the socket flush its queued events before the caller reads them.
  await tick(20);
  void socket;
  return { reply: reply ?? answered, pending };
}

/** Runs Borg's escape from a grapple through the window's act route with the player's own die on the card. */
async function escapeThroughWindow(f: Fight): Promise<{
  answer: { reply: Seen & { status: number; json: unknown }; pending: PendingRollRow[] };
  rows: PendingRollRow[];
  rolls: Seen & { status: number; json: unknown };
  seen: Seen[];
}> {
  const socket = await playerSocket(f.campaignId);
  const acting = call('POST', `/api/campaigns/${f.campaignId}/combat/act`, {
    kind: 'use',
    actor_id: f.pc,
    action_name: 'escape_grapple',
  });
  const card = await waitForPending(f.campaignId);
  expect(card.purpose).toBeDefined();
  // Wait until the card's socket event has arrived before answering it.
  for (let tries = 0; tries < 200 && !eventMessages(socket.seen).some((m) => m.event?.kind === 'pending_roll'); tries += 1) await tick();
  const answer = await answerCardsUntil(acting, f.campaignId, socket.seen);
  await socket.close();
  const rows = rawPending(f.campaignId);
  const rolls = await call('GET', `/api/campaigns/${f.campaignId}/rolls?limit=200`);
  return { answer, rows, rolls, seen: socket.seen };
}

// --- 2: roll purposes name no unseen creature -------------------------------------------------

describe('a roll purpose names no unseen creature', () => {
  for (const how of ['table', 'invisible hidden'] as const) {
    it(`2a ${how}: escaping a grapple reads "something unseen" in the card, its event, the roll row and the reply`, async () => {
      dice(0.5);
      const f = await openFight({ rolls: 'all' });
      toughen(f.pc);
      place(f.pc, 5, 5);
      place(f.goblin, 6, 5);
      order(f, [f.pc, f.goblin]);
      plant(f.goblin);
      unseen(f.goblin, how);
      grapple(f, f.goblin);

      const { answer, rows, rolls, seen } = await escapeThroughWindow(f);
      const expected = "Escape something unseen's grapple: athletics";
      const card = rows.find((row) => row.purpose.includes('Escape'))!;
      expect(card.purpose).toBe(expected);
      expect(JSON.stringify(rows)).not.toContain(PLANTED);
      const pendingEvent = eventMessages(seen).find((message) => message.event?.kind === 'pending_roll')!;
      expect(pendingEvent).toBeDefined();
      expect(pendingEvent.event!.payload.purpose).toBe(expected);
      expect(pendingEvent.event!.text).toContain(expected);
      expect(JSON.stringify(seen)).not.toContain(PLANTED);
      const rollRow = (rolls.json as Array<{ purpose: string | null }>).find((row) => (row.purpose ?? '').includes('Escape'))!;
      expect(rollRow).toBeDefined();
      expect(rollRow.purpose).toBe(expected);
      expect(rolls.text).not.toContain(PLANTED);
      expect(answer.pending.map((row) => row.purpose)).toEqual([expected]);
      expect(answer.reply.text).not.toContain(PLANTED);
    });
  }

  it('2b a foe the party sees is still named in the escape purpose, exactly as before', async () => {
    dice(0.5);
    const f = await openFight({ rolls: 'all' });
    toughen(f.pc);
    place(f.pc, 5, 5);
    place(f.goblin, 6, 5);
    order(f, [f.pc, f.goblin]);
    plant(f.goblin);
    grapple(f, f.goblin);

    const { answer, rows, rolls, seen } = await escapeThroughWindow(f);
    const expected = `Escape ${PLANTED}'s grapple: athletics`;
    const card = rows.find((row) => row.purpose.includes('Escape'))!;
    expect(card.purpose).toBe(expected);
    const pendingEvent = eventMessages(seen).find((message) => message.event?.kind === 'pending_roll')!;
    expect(pendingEvent.event!.payload.purpose).toBe(expected);
    const rollRow = (rolls.json as Array<{ purpose: string | null }>).find((row) => (row.purpose ?? '').includes('Escape'))!;
    expect(rollRow.purpose).toBe(expected);
    expect(answer.pending.map((row) => row.purpose)).toEqual([expected]);
  });

  it('2c an Invisible foe that has not hidden, attacked with player rolls on, names itself on no roll surface', async () => {
    dice(0.9, 0.5);
    const f = await openFight({ rolls: 'all' });
    toughen(f.pc);
    place(f.pc, 5, 5);
    place(f.goblin, 6, 5);
    order(f, [f.pc, f.goblin]);
    plant(f.goblin);
    unseen(f.goblin, 'invisible');
    // Keep the marker's hit points and name planted but let the blow land, so attack and damage cards both rise.
    db.prepare('UPDATE combatant SET ac = 5 WHERE id = ?').run(f.goblin);
    const swing = getBattleState(db, f.campaignId, true)!
      .legal_actions.find((a) => a.id.startsWith('attack:'))!
      .id.slice('attack:'.length);

    const socket = await playerSocket(f.campaignId);
    const acting = call('POST', `/api/campaigns/${f.campaignId}/combat/act`, {
      kind: 'attack',
      actor_id: f.pc,
      target_id: f.goblin,
      action_name: swing,
    });
    const answer = await answerCardsUntil(acting, f.campaignId, socket.seen);
    await socket.close();
    const rows = rawPending(f.campaignId);
    const rolls = await call('GET', `/api/campaigns/${f.campaignId}/rolls?limit=200`);
    expect(answer.reply.status).toBe(200);
    expect(rows.length).toBeGreaterThan(0);
    expect(JSON.stringify(rows)).not.toContain(PLANTED);
    const pendingEvents = eventMessages(socket.seen).filter((message) => message.event?.kind === 'pending_roll');
    expect(pendingEvents.length).toBeGreaterThan(0);
    expect(JSON.stringify(pendingEvents)).not.toContain(PLANTED);
    expect(rolls.text).not.toContain(PLANTED);
    expect(rows.every((row) => !row.purpose.includes(PLANTED))).toBe(true);
  });
});

// --- 3: the fight's end names no unseen creature ------------------------------------------------

const encounterRow = (f: Fight): EncounterRow => db.prepare('SELECT * FROM encounter WHERE id = ?').get(f.encounterId) as EncounterRow;

const endEventOf = (seen: Seen[]): EventMessage =>
  eventMessages(seen).find((message) => {
    const payload = message.event?.payload as { state?: BattleState } | undefined;
    return message.event?.kind === 'combat' && payload?.state?.encounter.status === 'ended';
  })!;

async function loseFight(how: 'table' | 'seen'): Promise<{
  f: Fight;
  row: EncounterRow;
  seen: Seen[];
  endEvent: EventMessage;
}> {
  dice(0.5);
  const f = await openFight({ rolls: 'none' });
  place(f.pc, 5, 5);
  place(f.goblin, 7, 5);
  order(f, [f.goblin, f.pc]);
  plant(f.goblin);
  if (how === 'table') unseen(f.goblin, 'table');
  const socket = await playerSocket(f.campaignId);
  const pc = get(f, f.pc);
  damageCombatant(db, activeEncounter(db, f.campaignId)!, pc, { amount: pc.hp_current });
  await driveFight(db, f.campaignId);
  await tick(30);
  await socket.close();
  const row = encounterRow(f);
  return { f, row, seen: socket.seen, endEvent: endEventOf(socket.seen) };
}

describe("the fight's end names no unseen foe", () => {
  it('3a a defeat at the hands of a foe hidden by the table closes as Something unseen in the player copies only', async () => {
    const { f, row, seen, endEvent } = await loseFight('table');
    expect(row).toMatchObject({ status: 'ended', outcome: 'defeat' });
    expect(JSON.parse(row.outcome_detail!)).toEqual({ defeat: 'robbed', by: PLANTED });
    const player = battleState(db, row, true);
    const engine = battleState(db, row, false);
    expect(player.encounter.outcome_detail?.by).toBe('Something unseen');
    expect(engine.encounter.outcome_detail?.by).toBe(PLANTED);
    expect(endEvent).toBeDefined();
    expect((endEvent.event!.payload.state as BattleState).encounter.outcome_detail?.by).toBe('Something unseen');
    expect(JSON.stringify(seen)).not.toContain(PLANTED);
    const record = fightRecord(db, row)!;
    expect(record.outcome_detail?.by).toBe('Something unseen');
    expect(JSON.stringify(record)).not.toContain(PLANTED);
  });

  it('3b the same defeat by a foe the party sees keeps its real name everywhere', async () => {
    const { row, endEvent } = await loseFight('seen');
    expect(row).toMatchObject({ status: 'ended', outcome: 'defeat' });
    expect(JSON.parse(row.outcome_detail!)).toEqual({ defeat: 'robbed', by: PLANTED });
    expect(battleState(db, row, true).encounter.outcome_detail?.by).toBe(PLANTED);
    expect(battleState(db, row, false).encounter.outcome_detail?.by).toBe(PLANTED);
    expect((endEvent.event!.payload.state as BattleState).encounter.outcome_detail?.by).toBe(PLANTED);
    expect(fightRecord(db, row)!.outcome_detail?.by).toBe(PLANTED);
  });
});

// --- 4: the active turn's legal actions name no unseen creature --------------------------------

describe("the active turn's legal actions", () => {
  for (const how of ['table', 'invisible'] as const) {
    it(`4a Borg grappled by a foe that is ${how === 'table' ? 'hidden by the table' : 'Invisible'} sees no planted name or number in legal_actions`, async () => {
      dice(0.5);
      const f = await openFight({ rolls: 'none' });
      place(f.pc, 5, 5);
      place(f.goblin, 6, 5);
      order(f, [f.pc, f.goblin]);
      plant(f.goblin);
      unseen(f.goblin, how);
      grapple(f, f.goblin);
      const state = getBattleState(db, f.campaignId, true)!;
      expect(state.active?.id).toBe(f.pc);
      const listed = JSON.stringify(state.legal_actions);
      expect(listed).not.toContain(PLANTED);
      for (const n of NUMBERS) expect(listed).not.toContain(n);
      expect(state.legal_actions.some((a) => a.id === 'escape_grapple')).toBe(true);
    });
  }
});
