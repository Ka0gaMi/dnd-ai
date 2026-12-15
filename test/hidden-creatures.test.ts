// Hidden creatures stay hidden: every copy the player reads leaves out, or masks, a creature the party cannot perceive.
import { createHash } from 'node:crypto';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import WebSocket from 'ws';
import { act, sweepDone } from '../src/combat/act.js';
import { advanceTurn, attack, endEncounter, startEncounter, undoLastCombatAction } from '../src/combat/engine.js';
import type { BattleMap } from '../src/combat/map.js';
import { withCombatLock } from '../src/combat/mutex.js';
import { previewAttack, previewMove } from '../src/combat/preview.js';
import {
  activeEncounter,
  combatLog,
  getBattleState,
  getCombatant,
  insertCombatant,
  listCombatants,
  type BattleState,
  type Combatant,
} from '../src/combat/state.js';
import { campaignSnapshot, createCampaign } from '../src/core/campaign.js';
import { createCharacter, grantFeature } from '../src/core/character.js';
import { clausesSchema } from '../src/core/mechanics.js';
import { saveHomebrew } from '../src/core/progression.js';
import { openDb, type Db } from '../src/db/connection.js';
import { fightRecord } from '../src/skirmish/record.js';
import { HOST, startHttpServer } from '../src/transport/http.js';
import { resolvePendingRollsImmediately } from './helpers.js';

process.env.DND_AI_PORTRAITS_DIR ??= mkdtempSync(join(tmpdir(), 'dnd-portraits-hidden-creatures-'));

const PLANTED = 'Zorvexquillian';
/** Planted on the unseen foe: hit points, Armor Class and initiative no other number in a reply can be. */
const NUMBERS = ['54321', '12345', '31337'];
const realRandom = Math.random;

let db: Db;
let base: string;
let wsUrl: string;
let stop: () => Promise<void>;

beforeAll(async () => {
  db = openDb(':memory:');
  // Combatant ids far from every other id a reply carries, so a bare id in a copy is the creature's and nothing else.
  db.prepare("INSERT INTO sqlite_sequence (name, seq) VALUES ('combatant', 70000)").run();
  const started = await startHttpServer(db, { port: 0, secret: 'hiddencreatures0123456789abcdef01' });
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

/** The player's socket from the subscription on; closing it resubscribes and waits, so every event sent before has arrived. */
async function playerSocket(campaignId: number, url = wsUrl): Promise<{ seen: Seen[]; close: () => Promise<void> }> {
  const seen: Seen[] = [];
  const socket = new WebSocket(url);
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

/** Borg the Fighter against one Goblin Warrior on an open field; the player rolls nothing. */
async function openFight(driver: 'window' | 'chat' = 'window', on: Db = db, before?: (campaignId: number) => void): Promise<Fight> {
  const campaignId = createCampaign(on, { name: 'Hidden creatures', story_shape: 'sandbox', settings: { player_rolls: 'none' } }).campaign_id;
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
  before?.(campaignId);
  const clicking = resolvePendingRollsImmediately(on);
  await startEncounter(on, { campaign_id: campaignId, seed: 5, terrain: 'road', size: 'small', enemies: [{ creature: 'Goblin Warrior' }], driver });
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

/**
 * A goblin that entered the fight unseen, so no line was ever written about it in plain view; the goblin the
 * fight opened with lies dead, out of the way.
 */
function ambusher(f: Fight, how: Way, at: { x: number; y: number }): number {
  const block = get(f, f.goblin).stat_block!;
  db.prepare('UPDATE combatant SET alive = 0, hp_current = 0, x = 0, y = 0 WHERE id = ?').run(f.goblin);
  const id = insertCombatant(db, {
    encounter_id: f.encounterId,
    kind: 'monster',
    stat_block: block,
    name: PLANTED,
    team: 'enemy',
    initiative: 31337,
    x: at.x,
    y: at.y,
    size: 'S',
    hp_current: 54321,
    hp_max: 54321,
    ac: 12345,
    speed: 30,
    visible: false,
  });
  unseen(id, how);
  return id;
}

/** What one copy gives away about a creature: its name, its planted numbers, its id as a combatant, its cell. */
function leaks(text: string, id: number, cells: Array<{ x: number; y: number }> = []): string[] {
  const found: string[] = [];
  if (text.includes(PLANTED)) found.push('name');
  for (const n of NUMBERS) if (text.includes(n)) found.push(n);
  if (new RegExp(`\\b${id}\\b`).test(text)) found.push('id');
  for (const cell of cells) {
    if (text.includes(`(${cell.x},${cell.y})`) || text.includes(`"x":${cell.x},"y":${cell.y}`)) found.push(`cell ${cell.x},${cell.y}`);
  }
  return found;
}

const leaking = (seen: Seen[], id: number, cells: Array<{ x: number; y: number }> = []): string[] =>
  seen.flatMap((one) => leaks(one.text, id, cells).map((what) => `${one.surface}: ${what}`));

const json = (surface: string, value: unknown): Seen => ({ surface, text: JSON.stringify(value) });

const attackName = (f: Fight): string =>
  getBattleState(db, f.campaignId, true)!
    .legal_actions.find((a) => a.id.startsWith('attack:'))!
    .id.slice('attack:'.length);

/** Pins the d20s: each call to Math.random hands out the next value, the last one repeating. */
function dice(...values: number[]): void {
  let i = 0;
  Math.random = () => values[Math.min(i++, values.length - 1)]!;
}

// --- 1 and 2: the three ways of being unseen alone, over a round in which the foe strikes ----------------------

describe('a round in which an unseen goblin takes its turn and strikes Borg', () => {
  for (const how of ['table', 'hide', 'invisible hidden'] as const) {
    it(`${how}: no copy the player reads names, numbers, identifies or places it; the engine's copies hold all of it`, async () => {
      // Every d20 a 20, so the goblin's blow lands.
      dice(0.041);
      const opened = await openFight();
      toughen(opened.pc);
      place(opened.pc, 5, 5);
      const f = { ...opened, goblin: ambusher(opened, how, { x: 8, y: 5 }) };
      order(f, [f.pc, opened.goblin, f.goblin]);
      const swing = attackName(f);

      const socket = await playerSocket(f.campaignId);
      const before: Seen[] = [];
      // Borg's own turn: the board, the previews and the routes that take a combatant id.
      before.push(json('player battle state', getBattleState(db, f.campaignId, true)));
      before.push(await call('GET', `/api/campaigns/${f.campaignId}/combat/preview/move?actor=${f.pc}&x=5&y=3`));
      const aimed = await call('GET', `/api/campaigns/${f.campaignId}/combat/preview/attack?actor=${f.pc}&target=${f.goblin}&action=${encodeURIComponent(swing)}`);
      const nobody = await call('GET', `/api/campaigns/${f.campaignId}/combat/preview/attack?actor=${f.pc}&target=99999&action=${encodeURIComponent(swing)}`);
      expect([aimed.status, aimed.json]).toEqual([nobody.status, nobody.json]);
      const tactics = await call('GET', `/api/campaigns/${f.campaignId}/tactics?from=${f.pc}&to=${f.goblin}`);
      const noTactics = await call('GET', `/api/campaigns/${f.campaignId}/tactics?from=${f.pc}&to=99999`);
      expect([tactics.status, tactics.json]).toEqual([noTactics.status, noTactics.json]);
      before.push(aimed, tactics);
      const moved = await call('POST', `/api/campaigns/${f.campaignId}/combat/act`, { kind: 'move', actor_id: f.pc, to: { x: 5, y: 3 } });
      expect(moved.status).toBe(200);
      await sweepDone(f.campaignId);
      const ended = await call('POST', `/api/campaigns/${f.campaignId}/combat/act`, { kind: 'end_turn', actor_id: f.pc });
      expect(ended.status).toBe(200);
      await sweepDone(f.campaignId);
      await socket.close();

      // The engine played the goblin's turn and it struck Borg.
      const stored = combatLog(db, f.encounterId);
      const strikes = stored.filter((e) => e.kind === 'attack' && e.actor_id === f.goblin && e.target_id === f.pc);
      expect(strikes.length).toBeGreaterThan(0);
      const goblinCells = [{ x: 8, y: 5 }, ...stored.filter((e) => e.kind === 'move' && e.actor_id === f.goblin).map((e) => (e.payload as { to: { x: number; y: number } }).to)];
      // The engine's full copy and the stored log hold everything.
      expect(JSON.stringify(getBattleState(db, f.campaignId, false))).toContain(PLANTED);
      expect(JSON.stringify(stored)).toContain(PLANTED);

      const after: Seen[] = [
        moved,
        ended,
        json('player battle state', getBattleState(db, f.campaignId, true)),
        json('campaign snapshot', campaignSnapshot(db, f.campaignId, { forPlayer: true })),
        await call('GET', `/api/campaigns/${f.campaignId}/combat-log`),
        await call('GET', `/api/campaigns/${f.campaignId}/rolls?limit=200`),
        ...socket.seen,
      ];
      const combatLogRoute = after[4]!;
      const playerLog = JSON.parse(combatLogRoute.text) as Array<{ kind: string; text: string; round: number }>;
      // Something unseen takes its turn, and its blow on Borg reads as an unseen attacker's with the damage shown.
      expect(playerLog.some((e) => e.kind === 'turn_start' && e.text === 'Something unseen takes its turn.')).toBe(true);
      expect(JSON.stringify(socket.seen)).toContain('Something unseen takes its turn.');
      // Its dice were rolled and kept, and no row of them is the player's: not even one naming "an unseen creature".
      const rows = db.prepare('SELECT hidden FROM roll WHERE combatant_id = ?').all(f.goblin) as Array<{ hidden: number }>;
      expect(rows.length).toBeGreaterThan(0);
      // A hider's attack roll is made unseen; the damage after the strike gave it away is rolled in plain view.
      expect(how === 'hide' ? rows[0]!.hidden : rows.every((row) => row.hidden === 1)).toBe(how === 'hide' ? 1 : true);
      // While it was unseen on its own turn, the turn is masked and the order has no entry for it.
      const turns = socket.seen
        .map((one) => JSON.parse(one.text) as { event?: { kind: string; payload?: { state?: BattleState } } })
        .flatMap((one) => (one.event?.kind === 'combat' && one.event.payload?.state ? [one.event.payload.state] : []))
        .filter((state) => state.active?.unseen);
      expect(turns.length).toBeGreaterThan(0);
      expect(turns[0]!.active).toEqual({ id: 0, name: 'Something unseen', team: 'neutral', kind: 'monster', unseen: true });
      expect(turns[0]!.combatants.map((c) => c.initiative_order)).toEqual(turns[0]!.combatants.map((_, i) => i));
      expect(turns[0]!.combatants.every((c) => c.distance_ft === null)).toBe(true);
      if (how === 'hide') {
        // The strike gives a hider away: from that line on it is named, and the lines before it stay unseen.
        const firstNamed = playerLog.findIndex((e) => e.text.includes(PLANTED));
        expect(playerLog[firstNamed]!.kind).toBe('hide_end');
        expect(leaking([json('before the strike', playerLog.slice(0, firstNamed))], f.goblin, goblinCells.slice(0, -1))).toEqual([]);
        expect(leaking(before, f.goblin, goblinCells)).toEqual([]);
        expect(leaking([moved], f.goblin, goblinCells)).toEqual([]);
        return;
      }
      expect(playerLog.some((e) => /^Borg is attacked by something unseen: (?:hit|miss|critical hit)\.$/.test(e.text))).toBe(true);
      const hit = stored.find((e) => e.kind === 'damage' && e.actor_id === f.goblin)!;
      const p = hit.payload as { applied: number; type: string };
      expect(playerLog.map((e) => e.text)).toContain(`Borg takes ${p.applied} ${p.type} damage from an unseen attacker.`);
      // After its strike an Invisible hider is heard: a marker with its cell, nothing else; its old cells stay untold.
      const marker = how === 'invisible hidden' ? getBattleState(db, f.campaignId, true)!.unseen : undefined;
      if (how === 'invisible hidden') {
        const now = get(f, f.goblin);
        expect(marker).toEqual([{ id: f.goblin, x: now.x, y: now.y, team: 'enemy', unseen: true }]);
      }
      // A heard creature's copy carries its id in three places only: its marker, the attack candidates, its masked turn.
      const heard = (text: string): string =>
        text
          .split(JSON.stringify(marker![0]))
          .join('')
          .replace(/"candidates":\[[\d,]*\]/g, '"candidates":[]')
          .split(`"active":{"id":${f.goblin},"name":"Something unseen"`)
          .join('"active":{"name":"Something unseen"');
      const surfaces = [...before, ...after].map((one) => (marker ? { ...one, text: heard(one.text) } : one));
      expect(leaking(surfaces, f.goblin, how === 'table' ? goblinCells : goblinCells.slice(0, -1))).toEqual([]);

      // The skirmish record of the ended fight leaves it out as well.
      endEncounter(db, { campaign_id: f.campaignId, outcome: 'other' });
      const encounter = db.prepare('SELECT * FROM encounter WHERE id = ?').get(f.encounterId) as Parameters<typeof fightRecord>[1];
      expect(leaks(JSON.stringify(fightRecord(db, encounter)), f.goblin)).toEqual([]);
    });
  }
});

// --- 3: a Hide ends with the strike; what was unseen stays so, what was public stays named -------------------------

describe('a hider that attacks is revealed', () => {
  it('its round-1 public lines keep its name, its hidden turn stays unseen, and from its strike on it is named', async () => {
    dice(0.5);
    const f = await openFight();
    toughen(f.pc);
    toughen(f.goblin);
    place(f.pc, 5, 5);
    place(f.goblin, 6, 5);
    order(f, [f.goblin, f.pc]);
    plant(f.goblin);
    // Round 1, in plain view: the goblin's turn starts named; then it hides on Borg's turn.
    await advanceTurn(db, f.campaignId);
    unseen(f.goblin, 'hide');
    await advanceTurn(db, f.campaignId);
    // Round 2: its turn under the Hide, then its swing.
    await attack(db, { campaign_id: f.campaignId, attacker_id: f.goblin, target_id: f.pc, action_name: 'Scimitar' });
    const playerLog = (await call('GET', `/api/campaigns/${f.campaignId}/combat-log`)).json as Array<{ kind: string; text: string; actor_id: number | null }>;
    const starts = playerLog.filter((e) => e.kind === 'turn_start');
    // The opening line was written in plain view under the name it had then, and keeps it and its id.
    expect(starts.map((e) => [e.text, e.actor_id])).toEqual([
      ['Round 1: Goblin Warrior acts first.', f.goblin],
      ["Round 1: Borg's turn (30 ft of movement).", f.pc],
      ['Something unseen takes its turn.', null],
    ]);
    const reveal = playerLog.findIndex((e) => e.kind === 'hide_end');
    expect(playerLog[reveal]!.text).toBe(`${PLANTED} is seen again: attacks Borg.`);
    expect(playerLog.slice(reveal).find((e) => e.kind === 'attack')!.text).toContain(`${PLANTED} attacks Borg`);
    expect(getBattleState(db, f.campaignId, true)!.combatants.map((c) => c.name)).toContain(PLANTED);
  });
});

// --- 4 and 5: an Invisible foe that has not hidden; Blindsight; a party sharing its sight --------------------------

describe('an Invisible foe that has not hidden', () => {
  it('is the unseen marker only, a candidate, previewed and attacked through the window at Disadvantage with both d20s shown', async () => {
    const opened = await openFight();
    toughen(opened.pc);
    place(opened.pc, 5, 5);
    const f = { ...opened, goblin: ambusher(opened, 'invisible', { x: 6, y: 5 }) };
    order(f, [f.pc, opened.goblin, f.goblin]);
    const state = getBattleState(db, f.campaignId, true)!;
    expect(state.unseen).toEqual([{ id: f.goblin, x: 6, y: 5, team: 'enemy', unseen: true }]);
    expect(state.combatants.map((c) => c.id)).not.toContain(f.goblin);
    const withoutMarker = JSON.stringify({ ...state, unseen: undefined, legal_actions: [] });
    expect(leaks(withoutMarker, f.goblin)).toEqual([]);
    const swing = state.legal_actions.find((a) => a.id.startsWith('attack:'))!;
    expect(JSON.stringify(swing.needs)).toContain(`[${f.goblin}]`);

    const preview = previewAttack(db, f.campaignId, f.pc, f.goblin, swing.id.slice('attack:'.length));
    expect(preview).toMatchObject({ can_attack: true, advantage: 'disadvantage' });
    expect(leaks(JSON.stringify(preview), f.goblin, [])).toEqual([]);

    // Pinned dice: a 7 and a 10, and at Disadvantage the 7 is kept.
    dice(0.9, 0.1, 0.5);
    const reply = await withCombatLock(f.campaignId, () =>
      act(db, f.campaignId, { kind: 'attack', actor_id: f.pc, target_id: f.goblin, action_name: swing.id.slice('attack:'.length) }),
    );
    const line = combatLog(db, f.encounterId).find((e) => e.kind === 'attack' && e.actor_id === f.pc)!;
    const roll = (line.payload as { advantage: string; roll: { expr: string; output: string } }).roll;
    expect((line.payload as { advantage: string }).advantage).toBe('disadvantage');
    expect(roll.output).toBe('2d20kl1+5: [7, 10d]+5 = 12');
    const shown = reply.log.find((e) => e.kind === 'attack')!;
    expect(shown.text).toMatch(/^Borg attacks something unseen with .+: (?:hit|miss|critical hit)\.$/);
    const replyText = JSON.stringify({ log: reply.log, state: { ...reply.state, unseen: undefined, legal_actions: [] } });
    expect(leaks(replyText, f.goblin)).toEqual([]);
  });

  it('with Blindsight in range on the attacker, no Disadvantage, and the foe is fully in the copy', async () => {
    const f = await openFight();
    toughen(f.pc);
    place(f.pc, 5, 5);
    place(f.goblin, 6, 5);
    order(f, [f.pc, f.goblin]);
    const block = get(f, f.goblin).stat_block!;
    db.prepare('UPDATE combatant SET stat_block_json = ? WHERE id = ?').run(JSON.stringify({ ...block, senses: ['blindsight 10 ft.'] }), f.pc);
    unseen(f.goblin, 'invisible');
    const state = getBattleState(db, f.campaignId, true)!;
    expect(state.unseen).toBeUndefined();
    expect(state.combatants.map((c) => c.id)).toContain(f.goblin);
    dice(0.9, 0.1, 0.5);
    await withCombatLock(f.campaignId, () => act(db, f.campaignId, { kind: 'attack', actor_id: f.pc, target_id: f.goblin, action_name: 'Scimitar' }));
    const line = combatLog(db, f.encounterId).find((e) => e.kind === 'attack' && e.actor_id === f.pc)!;
    expect((line.payload as { advantage: string }).advantage).toBe('none');
  });

  it('the party shares its sight: a companion with Blindsight in range puts the foe fully in the copy', async () => {
    const f = await openFight();
    place(f.pc, 5, 5);
    place(f.goblin, 9, 5);
    const block = get(f, f.goblin).stat_block!;
    const hound = insertCombatant(db, {
      encounter_id: f.encounterId,
      kind: 'companion',
      stat_block: { ...block, senses: ['blindsight 30 ft.'] },
      name: 'Hound',
      team: 'party',
      initiative_order: 2,
      x: 8,
      y: 7,
      size: 'M',
      hp_current: 10,
      hp_max: 10,
      ac: 12,
      speed: 40,
    });
    order(f, [f.pc, f.goblin, hound]);
    unseen(f.goblin, 'invisible');
    plant(f.goblin);
    const state = getBattleState(db, f.campaignId, true)!;
    expect(state.combatants.map((c) => c.name)).toContain(PLANTED);
    expect(state.unseen).toBeUndefined();
    // Out of the companion's range, the same foe is the marker again.
    place(hound, 19, 0);
    expect(getBattleState(db, f.campaignId, true)!.unseen?.map((m) => m.id)).toEqual([f.goblin]);
  });
});

// --- 6: the walk past a creature the party cannot perceive (house rule) --------------------------------------------

describe('a walk into a creature the party cannot perceive', () => {
  for (const how of ['table', 'hide'] as const) {
    it(`${how}: no hole in the board, the walk stops before it saying something is in the way, spends what it walked, undo restores it`, async () => {
      const opened = await openFight();
      place(opened.pc, 3, 5);
      const f = { ...opened, goblin: ambusher(opened, how, { x: 7, y: 5 }) };
      order(f, [f.pc, opened.goblin, f.goblin]);
      const state = getBattleState(db, f.campaignId, true)!;
      expect(state.combatants.some((c) => c.x === 7 && c.y === 5)).toBe(false);
      // The cell it stands on, and the cells past it, read as open.
      expect(previewMove(db, f.campaignId, f.pc, { x: 7, y: 5 })).toMatchObject({ reachable: true, why_not: null });
      const preview = previewMove(db, f.campaignId, f.pc, { x: 9, y: 5 });
      expect(preview.reachable).toBe(true);
      expect(preview.path.map((p) => `${p.x},${p.y}`)).toContain('7,5');
      const reply = await withCombatLock(f.campaignId, () => act(db, f.campaignId, { kind: 'move', actor_id: f.pc, to: { x: 9, y: 5 } }));
      expect(reply.move).toEqual({ position: { x: 6, y: 5 }, movement_left: 15, reached_target: false });
      expect(get(f, f.pc)).toMatchObject({ x: 6, y: 5, movement_left: 15 });
      expect(reply.log.at(-1)).toMatchObject({ kind: 'move_blocked', text: 'Something is in the way.', actor_id: f.pc, target_id: null });
      expect(leaks(JSON.stringify(reply), f.goblin, [{ x: 7, y: 5 }])).toEqual([]);
      // Nothing else is revealed: it is as hidden as it was.
      expect(get(f, f.goblin)).toMatchObject({ visible: how !== 'table', flags: how === 'hide' ? { hidden: true } : {} });
      undoLastCombatAction(db, f.campaignId);
      expect(get(f, f.pc)).toMatchObject({ x: 3, y: 5, movement_left: 30 });
    });
  }

  it('a walk that cannot take a single step still says only that something is in the way', async () => {
    const f = await openFight();
    place(f.pc, 3, 5);
    place(f.goblin, 4, 5);
    order(f, [f.pc, f.goblin]);
    unseen(f.goblin, 'table');
    const reply = await withCombatLock(f.campaignId, () => act(db, f.campaignId, { kind: 'move', actor_id: f.pc, to: { x: 5, y: 5 } }));
    expect(reply.move).toEqual({ position: { x: 3, y: 5 }, movement_left: 30, reached_target: false });
    expect(reply.log.map((e) => e.text)).toEqual(['Something is in the way.']);
  });
});

// --- 7: the id of a creature the party cannot perceive opens nothing through the window's routes ------------------

describe("an unseen creature's id through the window's routes", () => {
  for (const how of ['table', 'hide', 'invisible hidden'] as const) {
    it(`${how}: the act route refuses it as it refuses an id nobody has, and costs nothing`, async () => {
      const f = await openFight();
      place(f.pc, 5, 5);
      place(f.goblin, 6, 5);
      order(f, [f.pc, f.goblin]);
      unseen(f.goblin, how);
      plant(f.goblin);
      const swing = attackName(f);
      const hit = await call('POST', `/api/campaigns/${f.campaignId}/combat/act`, { kind: 'attack', actor_id: f.pc, target_id: f.goblin, action_name: swing });
      const none = await call('POST', `/api/campaigns/${f.campaignId}/combat/act`, { kind: 'attack', actor_id: f.pc, target_id: 99999, action_name: swing });
      expect([hit.status, hit.json]).toEqual([none.status, none.json]);
      expect(hit.status).toBe(409);
      const used = await call('POST', `/api/campaigns/${f.campaignId}/combat/act`, { kind: 'use', actor_id: f.pc, action_name: 'shove', target_id: f.goblin });
      expect(used.json).toEqual(none.json);
      expect(get(f, f.pc).action_used).toBe(false);
    });
  }

  it("a marker's id answers the previews and tactics with nothing but what its cell tells", async () => {
    const f = await openFight();
    place(f.pc, 5, 5);
    place(f.goblin, 6, 5);
    order(f, [f.pc, f.goblin]);
    unseen(f.goblin, 'invisible');
    plant(f.goblin);
    const tactics = await call('GET', `/api/campaigns/${f.campaignId}/tactics?from=${f.pc}&to=${f.goblin}`);
    expect(tactics.status).toBe(200);
    const preview = await call('GET', `/api/campaigns/${f.campaignId}/combat/preview/attack?actor=${f.pc}&target=${f.goblin}&action=${encodeURIComponent(attackName(f))}`);
    expect(preview.status).toBe(200);
    expect(leaking([tactics, preview], f.goblin)).toEqual([]);
  });
});

// --- 8: a fight with nothing unseen reads exactly as before ---------------------------------------------------------

describe('a fight with no unseen creature', () => {
  it("the player's state, events and log of a scripted round are byte for byte what they were before", async () => {
    const own = openDb(':memory:');
    const server = await startHttpServer(own, { port: 0, secret: 'hiddencreaturesbytes0123456789ab' });
    try {
      dice(0.5);
      const f = await openFight('window', own);
      place(f.pc, 5, 5, own);
      place(f.goblin, 6, 5, own);
      order(f, [f.pc, f.goblin], own);
      const socket = await playerSocket(f.campaignId, `ws://${HOST}:${server.port}/ws`);
      const swing = getBattleState(own, f.campaignId, true)!.legal_actions.find((a) => a.id.startsWith('attack:'))!.id.slice('attack:'.length);
      const replies = [
        await withCombatLock(f.campaignId, () => act(own, f.campaignId, { kind: 'attack', actor_id: f.pc, target_id: f.goblin, action_name: swing })),
        await withCombatLock(f.campaignId, () => act(own, f.campaignId, { kind: 'move', actor_id: f.pc, to: { x: 3, y: 5 } })),
        await withCombatLock(f.campaignId, () => act(own, f.campaignId, { kind: 'end_turn', actor_id: f.pc })),
      ];
      await socket.close();
      const read = {
        replies,
        state: getBattleState(own, f.campaignId, true),
        log: (await fetch(`http://${HOST}:${server.port}/api/campaigns/${f.campaignId}/combat-log`).then((r) => r.json())) as unknown,
        events: socket.seen.map((one) => JSON.parse(one.text) as unknown),
      };
      // Times and the inventory's item ids differ run to run; everything else is the engine's.
      const text = JSON.stringify(read)
        .replace(/\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?Z/g, 'T')
        .replace(/"portrait_path":"[^"]*"/g, '"portrait_path":"P"')
        .replace(/"id":"[a-z0-9]{6}"/g, '"id":"I"');
      expect(createHash('sha256').update(text).digest('hex')).toBe(BYTES_ON_MAIN);
    } finally {
      await server.close();
    }
  });
});

/** The hash of that round's player copies as main produced them before hidden creatures were masked. */
const BYTES_ON_MAIN = '3597b324e555f8547e8af8cd06974c3bc8a6fb16f254f4cc24cd7e204d0cd163';

// --- 9: homebrew ----------------------------------------------------------------------------------------------------

describe('homebrew', () => {
  it("a foe a homebrew feature's clause turns Invisible is the marker and is attacked at Disadvantage; one the table hides is absent", async () => {
    const clauses = clausesSchema.parse([{ when: 'hit', do: [{ kind: 'condition', name: 'invisible', until: 'rounds', rounds: 3 }] }]);
    const f = await openFight('window', db, (campaignId) => {
      const entry = saveHomebrew(db, { campaign_id: campaignId, kind: 'feature', name: 'Fading Strike', schema: { name: 'Fading Strike', text: 'Fading Strike', clauses } });
      const pc = db.prepare('SELECT id FROM character WHERE campaign_id = ?').get(campaignId) as { id: number };
      grantFeature(db, { campaign_id: campaignId, character_id: pc.id, name: 'Fading Strike', text: 'Fading Strike', source: 'homebrew', mechanics: { homebrew_id: entry.id } });
    });
    toughen(f.pc);
    toughen(f.goblin);
    db.prepare('UPDATE combatant SET ac = 5 WHERE id = ?').run(f.goblin);
    place(f.pc, 5, 5);
    place(f.goblin, 6, 5);
    order(f, [f.pc, f.goblin]);
    const swing = attackName(f);
    dice(0.9);
    await withCombatLock(f.campaignId, () => act(db, f.campaignId, { kind: 'attack', actor_id: f.pc, target_id: f.goblin, action_name: swing }));
    expect(get(f, f.goblin).conditions).toContain('invisible');
    const state = getBattleState(db, f.campaignId, true)!;
    expect(state.unseen).toEqual([{ id: f.goblin, x: 6, y: 5, team: 'enemy', unseen: true }]);
    order(f, [f.pc, f.goblin]);
    dice(0.9, 0.1, 0.5);
    await withCombatLock(f.campaignId, () => act(db, f.campaignId, { kind: 'attack', actor_id: f.pc, target_id: f.goblin, action_name: swing }));
    const lines = combatLog(db, f.encounterId).filter((e) => e.kind === 'attack' && e.actor_id === f.pc);
    expect((lines.at(-1)!.payload as { advantage: string }).advantage).toBe('disadvantage');

    // The table hides it: it leaves the player's copy altogether.
    db.prepare('UPDATE combatant SET visible = 0 WHERE id = ?').run(f.goblin);
    const hidden: BattleState = getBattleState(db, f.campaignId, true)!;
    expect(hidden.unseen).toBeUndefined();
    expect(hidden.combatants.map((c) => c.id)).toEqual([f.pc]);
  });
});
