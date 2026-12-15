// FS1a package 3: the fight runs itself - the drive after a window action, the fight's end, the foes' opportunity
// attacks, the window's undo fence, watch mode, and a chat-run fight left alone.
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { playerWords, setWatch, sweepDone } from '../src/combat/act.js';
import { driveFight } from '../src/combat/drive.js';
import { advanceTurn, damageCombatant, moveToken, startEncounter, type EnemySpec } from '../src/combat/engine.js';
import type { BattleMap } from '../src/combat/map.js';
import { combatLockBusy, withCombatLock } from '../src/combat/mutex.js';
import { activeCombatant, activeEncounter, battleState, listCombatants, type Combatant, type EncounterRow } from '../src/combat/state.js';
import { bus, type GameEvent } from '../src/core/bus.js';
import { createCampaign } from '../src/core/campaign.js';
import { createCharacter, createCompanion, grantFeature } from '../src/core/character.js';
import { clausesSchema, type ClauseInput } from '../src/core/mechanics.js';
import { saveHomebrew } from '../src/core/progression.js';
import { openPendingRolls, type PendingRollRow } from '../src/core/rolls.js';
import type { CampaignSettings } from '../src/core/settings.js';
import { openDb, type Db } from '../src/db/connection.js';
import { startHttpServer } from '../src/transport/http.js';
import { resolvePendingRollsImmediately } from './helpers.js';

process.env.DND_AI_PORTRAITS_DIR ??= mkdtempSync(join(tmpdir(), 'dnd-portraits-fs1-drive-'));

const SECRET = 'fs1drivesecret0123456789abcdef01';
const NAT_1 = 0;
const NAT_20 = 0.041;
const realRandom = Math.random;

let db: Db;
let base: string;
let stop: () => Promise<void>;
/** The campaigns a test opened, so a sweep it left waiting is settled before the next test reuses the ids. */
const opened: number[] = [];

beforeEach(async () => {
  db = openDb(':memory:');
  const started = await startHttpServer(db, { port: 0, secret: SECRET });
  base = `http://127.0.0.1:${started.port}`;
  stop = started.close;
});

afterEach(async () => {
  for (const campaignId of opened.splice(0)) {
    for (const row of openPendingRolls(db, campaignId)) await post(`/api/rolls/${row.id}/resolve`);
    db.prepare('UPDATE encounter SET auto_party = 0 WHERE campaign_id = ?').run(campaignId);
    await sweepDone(campaignId);
  }
  Math.random = realRandom;
  vi.restoreAllMocks();
  await stop();
});

const tick = (ms = 5): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

interface Fight {
  campaignId: number;
  encounterId: number;
  pc: number;
  companion: number;
  foes: number[];
}

const OPEN: BattleMap = { w: 20, h: 10, rows: Array.from({ length: 10 }, () => '.'.repeat(20)), features: [] };

/** A window-run fight on an open map; the tokens are parked along the bottom row until a test places them. */
async function openFight(
  enemies: EnemySpec[],
  opts: { companion?: boolean; settings?: Partial<CampaignSettings>; driver?: 'chat' | 'window'; map?: BattleMap } = {},
): Promise<Fight> {
  const campaignId = createCampaign(db, {
    name: 'Drive',
    story_shape: 'sandbox',
    settings: opts.settings ?? { player_rolls: 'none' },
  }).campaign_id;
  opened.push(campaignId);
  createCharacter(db, {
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
  if (opts.companion) {
    createCompanion(db, {
      campaign_id: campaignId,
      name: 'Sella',
      source: { class: 'Cleric', species: 'Human', background: 'Acolyte', cantrips: ['Sacred Flame', 'Guidance', 'Thaumaturgy'] },
    });
  }
  const clicking = resolvePendingRollsImmediately(db);
  await startEncounter(db, { campaign_id: campaignId, seed: 5, terrain: 'road', size: 'small', enemies, driver: opts.driver ?? 'window' });
  clicking();
  const encounterId = activeEncounter(db, campaignId)!.id;
  db.prepare('UPDATE encounter SET map_json = ? WHERE id = ?').run(JSON.stringify(opts.map ?? OPEN), encounterId);
  const all = listCombatants(db, encounterId);
  all.forEach((c, i) => db.prepare('UPDATE combatant SET x = ?, y = 9 WHERE id = ?').run(19 - i, c.id));
  return {
    campaignId,
    encounterId,
    pc: all.find((c) => c.kind === 'pc')!.id,
    companion: all.find((c) => c.kind === 'companion')?.id ?? -1,
    foes: all.filter((c) => c.team === 'enemy').map((c) => c.id),
  };
}

const place = (id: number, x: number, y: number): void => {
  db.prepare('UPDATE combatant SET x = ?, y = ? WHERE id = ?').run(x, y, id);
};

const get = (f: Fight, id: number): Combatant => listCombatants(db, f.encounterId).find((c) => c.id === id)!;

/** Sets the initiative order to exactly this list and hands the turn to its first entry, fresh. */
function order(f: Fight, ids: number[]): void {
  ids.forEach((id, i) => db.prepare('UPDATE combatant SET initiative_order = ? WHERE id = ?').run(i, id));
  db.prepare('UPDATE encounter SET turn_index = 0 WHERE id = ?').run(f.encounterId);
  db.prepare('UPDATE combatant SET action_used = 0, bonus_used = 0, reaction_used = 0, movement_left = speed WHERE id = ?').run(ids[0]!);
}

function toughen(id: number, hp = 300): void {
  db.prepare('UPDATE combatant SET hp_max = ?, hp_current = ? WHERE id = ?').run(hp, hp, id);
  db.prepare('UPDATE character SET hp_max = ?, hp_current = ? WHERE id = (SELECT character_id FROM combatant WHERE id = ?)').run(hp, hp, id);
}

function down(f: Fight, id: number): void {
  const target = get(f, id);
  damageCombatant(db, activeEncounter(db, f.campaignId)!, target, { amount: target.hp_current });
}

const activeId = (f: Fight): number | undefined => {
  const encounter = activeEncounter(db, f.campaignId);
  return encounter ? activeCombatant(listCombatants(db, f.encounterId), encounter.turn_index)?.id : undefined;
};

const encounterRow = (f: Fight): EncounterRow => db.prepare('SELECT * FROM encounter WHERE id = ?').get(f.encounterId) as EncounterRow;

const logSince = (f: Fight, after: number): Array<{ id: number; kind: string; actor_id: number | null; target_id: number | null; payload_json: string | null }> =>
  db
    .prepare('SELECT id, kind, actor_id, target_id, payload_json FROM combat_log WHERE encounter_id = ? AND id > ? ORDER BY id')
    .all(f.encounterId, after) as Array<{ id: number; kind: string; actor_id: number | null; target_id: number | null; payload_json: string | null }>;

const lastLogId = (f: Fight): number =>
  (db.prepare('SELECT COALESCE(MAX(id), 0) AS id FROM combat_log WHERE encounter_id = ?').get(f.encounterId) as { id: number }).id;

function fingerprint(encounterId: number): unknown {
  return {
    combatants: db.prepare('SELECT * FROM combatant WHERE encounter_id = ? ORDER BY id').all(encounterId),
    effects: db.prepare('SELECT * FROM effect WHERE encounter_id = ? ORDER BY id').all(encounterId),
    characters: db.prepare('SELECT id, hp_current, temp_hp, death_saves_json FROM character ORDER BY id').all(),
    turn: db.prepare('SELECT round, turn_index, status FROM encounter WHERE id = ?').get(encounterId),
  };
}

interface Reply {
  status: number;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  body: any;
}

async function post(path: string, body?: unknown): Promise<Reply> {
  const res = await fetch(`${base}${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  return { status: res.status, body: JSON.parse(await res.text()) };
}

const act = (f: Fight, body: unknown): Promise<Reply> => post(`/api/campaigns/${f.campaignId}/combat/act`, body);
const undo = (f: Fight): Promise<Reply> => post(`/api/campaigns/${f.campaignId}/combat/undo`);

async function nextAsk(campaignId: number): Promise<PendingRollRow> {
  for (let tries = 0; tries < 400; tries += 1) {
    const open = openPendingRolls(db, campaignId);
    if (open.length > 0) return open[0]!;
    await tick();
  }
  throw new Error('The engine never asked the player to roll.');
}

describe('the drive after a window action', () => {
  it("plays every foe in initiative order after the player's end_turn and stops on the next party member", async () => {
    Math.random = () => NAT_1;
    const f = await openFight([{ creature: 'Wolf', count: 2 }], { companion: true });
    const [wolfA, wolfB] = f.foes as [number, number];
    toughen(f.pc);
    toughen(f.companion);
    place(f.pc, 5, 5);
    place(wolfA, 6, 5);
    place(wolfB, 4, 5);
    place(f.companion, 12, 2);
    order(f, [f.pc, wolfA, wolfB, f.companion]);
    const from = lastLogId(f);

    const ended = await act(f, { kind: 'end_turn', actor_id: f.pc });
    expect(ended.status).toBe(200);
    await sweepDone(f.campaignId);

    const after = logSince(f, from);
    expect(after.filter((e) => e.kind === 'turn_start').map((e) => e.actor_id)).toEqual([wolfA, wolfB, f.companion]);
    expect(after.filter((e) => e.kind === 'attack').map((e) => e.actor_id)).toEqual([wolfA, wolfB]);
    expect(activeId(f)).toBe(f.companion);
    await tick();
    expect(combatLockBusy(f.campaignId)).toBe(false);
  });

  it('answers before the sweep ends, sends each step as its own event, refuses a click meanwhile, and passes a downed turn after its death save', async () => {
    const f = await openFight([{ creature: 'Wolf' }], {
      companion: true,
      settings: { roll_mode: 'player', player_rolls: 'd20_only', roll_timeout_s: 60 },
    });
    const wolf = f.foes[0]!;
    toughen(f.companion);
    place(f.companion, 5, 5);
    place(wolf, 6, 5);
    place(f.pc, 2, 2);
    order(f, [f.companion, wolf, f.pc]);
    down(f, f.pc);
    // A middling d20: the wolf's bite misses and the death save is a plain success.
    Math.random = () => 0.5;
    const events: GameEvent[] = [];
    const unsubscribe = bus.subscribe((event) => {
      if (event.kind === 'combat' && event.campaign_id === f.campaignId) events.push(event);
    });

    const ended = await act(f, { kind: 'end_turn', actor_id: f.companion });
    expect(ended.status).toBe(200);
    // The reply came back while the sweep still holds the fight, waiting on Borg's death save.
    expect(combatLockBusy(f.campaignId)).toBe(true);
    const ask = await nextAsk(f.campaignId);
    expect(JSON.parse(ask.context_json!)).toMatchObject({ step: 'death_save', actor_id: f.pc });
    // Sella's turn end, then the wolf's bite, each its own event; the turn into Borg publishes once his save is in.
    const tools = events.map((e) => (e.payload as { tool: string }).tool);
    expect(tools).toEqual(['advance_turn', 'attack']);

    const busy = await act(f, { kind: 'end_turn', actor_id: f.companion });
    expect(busy.status).toBe(409);
    expect(busy.body.error).toMatch(/still being resolved/);

    const from = lastLogId(f);
    expect((await post(`/api/rolls/${ask.id}/resolve`)).status).toBe(200);
    await sweepDone(f.campaignId);
    unsubscribe();
    expect(events.length).toBeGreaterThan(2);
    const after = logSince(f, from);
    expect(after.some((e) => e.kind === 'death_save' && e.actor_id === f.pc)).toBe(true);
    expect(after.some((e) => e.kind === 'turn_end' && e.actor_id === f.pc)).toBe(true);
    expect(activeId(f)).toBe(f.companion);
    await tick();
    expect(combatLockBusy(f.campaignId)).toBe(false);
  });

  it('ends a won fight as a victory with no detail', async () => {
    const f = await openFight([{ creature: 'Goblin Warrior' }]);
    const goblin = f.foes[0]!;
    place(f.pc, 5, 5);
    place(goblin, 6, 5);
    db.prepare('UPDATE combatant SET hp_current = 1 WHERE id = ?').run(goblin);
    order(f, [f.pc, goblin]);
    Math.random = () => NAT_20;
    const weapon = battleState(db, encounterRow(f)).legal_actions.find((a) => a.id.startsWith('attack:'))!.id.slice(7);
    const swung = await act(f, { kind: 'attack', actor_id: f.pc, target_id: goblin, action_name: weapon });
    expect(swung.status, JSON.stringify(swung.body)).toBe(200);
    await sweepDone(f.campaignId);
    expect(encounterRow(f)).toMatchObject({ status: 'ended', outcome: 'victory', outcome_detail: null });
  });

  it('ends a lost fight as a defeat, recording what this kind of foe does with the party', async () => {
    const cases: Array<[string, string]> = [
      ['Bandit', 'robbed'],
      ['Cultist', 'captured'],
      ['Guard', 'ransomed'],
      ['Zombie', 'killed'],
      ['Wolf', 'left'],
    ];
    for (const [creature, defeat] of cases) {
      const f = await openFight([{ creature }]);
      place(f.pc, 5, 5);
      place(f.foes[0]!, 7, 5);
      order(f, [f.foes[0]!, f.pc]);
      down(f, f.pc);
      const hpBefore = db.prepare('SELECT hp_current, status FROM character').all();
      await driveFight(db, f.campaignId);
      const row = encounterRow(f);
      expect(row).toMatchObject({ status: 'ended', outcome: 'defeat' });
      expect(JSON.parse(row.outcome_detail!)).toEqual({ defeat, by: creature });
      expect(battleState(db, row).encounter).toMatchObject({ outcome_detail: { defeat, by: creature }, auto_party: false });
      // A stored fact only: nobody is robbed or killed by it.
      expect(db.prepare('SELECT hp_current, status FROM character').all()).toEqual(hpBefore);
    }
  });

  it('logs a drive error after the reply and frees the lock', async () => {
    Math.random = () => NAT_1;
    const errors = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const f = await openFight([{ creature: 'Wolf', count: 2 }]);
    const [wolfA, wolfB] = f.foes as [number, number];
    toughen(f.pc);
    place(f.pc, 5, 5);
    place(wolfA, 6, 5);
    place(wolfB, 15, 1);
    order(f, [f.pc, wolfA, wolfB]);
    // A stat block broken past reading: handing it the turn fails inside the sweep, after the reply went out.
    db.prepare("UPDATE combatant SET stat_block_json = '{}' WHERE id = ?").run(wolfB);
    const ended = await act(f, { kind: 'end_turn', actor_id: f.pc });
    expect(ended.status).toBe(200);
    await sweepDone(f.campaignId);
    expect(errors.mock.calls.some((call) => String(call[1]).includes('the fight drive for campaign'))).toBe(true);
    await tick();
    expect(combatLockBusy(f.campaignId)).toBe(false);
    const next = await act(f, { kind: 'end_turn', actor_id: f.pc });
    expect(next.body.error ?? '').not.toMatch(/still being resolved/);
  });

  it('stops a runaway fight at the step cap, at a turn boundary', async () => {
    const errors = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const wall = Array.from({ length: 10 }, () => '.'.repeat(10) + '#' + '.'.repeat(9));
    const f = await openFight([{ creature: 'Wolf' }], { map: { w: 20, h: 10, rows: wall, features: [] } });
    const wolf = f.foes[0]!;
    place(f.pc, 3, 5);
    place(wolf, 15, 5);
    order(f, [f.pc, wolf]);
    db.prepare('UPDATE encounter SET auto_party = 1 WHERE id = ?').run(f.encounterId);
    const from = lastLogId(f);
    await driveFight(db, f.campaignId);
    expect(encounterRow(f).status).toBe('active');
    expect(logSince(f, from).filter((e) => e.kind === 'turn_start')).toHaveLength(200);
    expect(logSince(f, from).at(-1)!.kind).toBe('turn_start');
    expect(errors.mock.calls.some((call) => String(call[1]).includes('stopped after 200 turns'))).toBe(true);
    expect(openPendingRolls(db, f.campaignId)).toEqual([]);
  });
});

describe('a stalled fight goes on', () => {
  it('is driven again at server start when a foe is up; a chat fight and a fight waiting on the player are left alone', async () => {
    Math.random = () => NAT_1;
    const stalled = await openFight([{ creature: 'Wolf' }]);
    const wolf = stalled.foes[0]!;
    toughen(stalled.pc);
    place(stalled.pc, 3, 5);
    place(wolf, 4, 5);
    order(stalled, [wolf, stalled.pc]);
    const chat = await openFight([{ creature: 'Wolf' }], { driver: 'chat' });
    place(chat.pc, 3, 5);
    place(chat.foes[0]!, 4, 5);
    order(chat, [chat.foes[0]!, chat.pc]);
    const waiting = await openFight([{ creature: 'Wolf' }]);
    place(waiting.pc, 3, 5);
    place(waiting.foes[0]!, 4, 5);
    order(waiting, [waiting.pc, waiting.foes[0]!]);
    const chatBefore = fingerprint(chat.encounterId);
    const waitingBefore = fingerprint(waiting.encounterId);

    const restarted = await startHttpServer(db, { port: 0, secret: SECRET });
    await sweepDone(stalled.campaignId);
    await sweepDone(waiting.campaignId);
    await restarted.close();
    expect(logSince(stalled, 0).some((e) => e.kind === 'attack' && e.actor_id === wolf)).toBe(true);
    expect(activeId(stalled)).toBe(stalled.pc);
    expect(fingerprint(chat.encounterId)).toEqual(chatBefore);
    expect(fingerprint(waiting.encounterId)).toEqual(waitingBefore);
  });

  it('moves on after the window asks it to resume, and changes nothing with the player up', async () => {
    Math.random = () => NAT_1;
    const f = await openFight([{ creature: 'Wolf' }]);
    const wolf = f.foes[0]!;
    toughen(f.pc);
    place(f.pc, 3, 5);
    place(wolf, 4, 5);
    order(f, [wolf, f.pc]);
    const resumed = await act(f, { kind: 'resume' });
    expect(resumed.status).toBe(200);
    expect(resumed.body.action).toBe('resume');
    await sweepDone(f.campaignId);
    expect(logSince(f, 0).some((e) => e.kind === 'attack' && e.actor_id === wolf)).toBe(true);
    expect(activeId(f)).toBe(f.pc);

    const settled = fingerprint(f.encounterId);
    const idle = await act(f, { kind: 'resume' });
    expect(idle.status).toBe(200);
    await sweepDone(f.campaignId);
    expect(fingerprint(f.encounterId)).toEqual(settled);

    const chat = await openFight([{ creature: 'Wolf' }], { driver: 'chat' });
    expect((await act(chat, { kind: 'resume' })).status).toBe(409);
    const quiet = createCampaign(db, { name: 'Quiet', story_shape: 'sandbox' }).campaign_id;
    expect((await post(`/api/campaigns/${quiet}/combat/act`, { kind: 'resume' })).status).toBe(404);
  });
});

describe('the foes take their opportunity attacks on a party move', () => {
  it('lets each foe with a reaction strike once, skips a spent or barred one, finishes the move, and undoes it whole', async () => {
    Math.random = () => NAT_1;
    const f = await openFight([{ creature: 'Goblin Warrior', count: 3 }]);
    const [fresh, spent, barred] = f.foes as [number, number, number];
    place(f.pc, 5, 5);
    place(fresh, 6, 5);
    place(spent, 5, 6);
    place(barred, 5, 4);
    order(f, [f.pc, fresh, spent, barred]);
    db.prepare('UPDATE combatant SET reaction_used = 1 WHERE id = ?').run(spent);
    db.prepare('UPDATE combatant SET flags_json = ? WHERE id = ?').run(
      JSON.stringify({ no_opportunity_attacks: { feature: 'Addle', until_start_of: barred } }),
      barred,
    );
    const before = fingerprint(f.encounterId);
    const from = lastLogId(f);

    const moved = await act(f, { kind: 'move', actor_id: f.pc, to: { x: 1, y: 5 } });
    expect(moved.status).toBe(200);
    expect(moved.body.move).toMatchObject({ position: { x: 1, y: 5 }, reached_target: true });
    expect(moved.body.move.opportunity_attacks).toEqual([{ id: fresh, name: get(f, fresh).name }]);
    const swings = logSince(f, from).filter((e) => e.kind === 'attack');
    expect(swings.map((e) => e.actor_id)).toEqual([fresh]);
    expect(JSON.parse(swings[0]!.payload_json!)).toMatchObject({ opportunity_attack: true });
    expect(get(f, fresh).reaction_used).toBe(true);
    // The reply's log covers the whole move, the foe's swing included.
    expect(moved.body.log.some((e: { kind: string; actor_id: number }) => e.kind === 'attack' && e.actor_id === fresh)).toBe(true);

    const undone = await undo(f);
    expect(undone.status).toBe(200);
    expect(fingerprint(f.encounterId)).toEqual(before);
    const again = await undo(f);
    expect(again.status).toBe(409);
  });
});

describe("the window's undo fence", () => {
  it("never takes back a foe's turn or anything before the party turn began, and says so plainly", async () => {
    Math.random = () => NAT_1;
    const f = await openFight([{ creature: 'Wolf' }]);
    const wolf = f.foes[0]!;
    toughen(f.pc);
    place(f.pc, 3, 5);
    place(wolf, 4, 5);
    order(f, [f.pc, wolf]);
    expect((await act(f, { kind: 'move', actor_id: f.pc, to: { x: 3, y: 4 } })).status).toBe(200);
    expect((await act(f, { kind: 'end_turn', actor_id: f.pc })).status).toBe(200);
    await sweepDone(f.campaignId);
    expect(activeId(f)).toBe(f.pc);

    const settled = fingerprint(f.encounterId);
    const refused = await undo(f);
    expect(refused.status).toBe(409);
    expect(refused.body.error).toMatch(/foes' turns/);
    expect(refused.body.error).not.toMatch(/[a-z]+_[a-z]+|\{|DM/);
    expect(fingerprint(f.encounterId)).toEqual(settled);

    expect((await act(f, { kind: 'move', actor_id: f.pc, to: { x: 3, y: 5 } })).status).toBe(200);
    expect((await undo(f)).status).toBe(200);
    expect(fingerprint(f.encounterId)).toEqual(settled);
    expect((await undo(f)).status).toBe(409);
  });
});

describe('watch mode', () => {
  async function watchToTheEnd(f: Fight): Promise<void> {
    const switched = await act(f, { kind: 'watch', on: true });
    expect(switched.status).toBe(200);
    expect(switched.body.state.encounter.auto_party).toBe(true);
    await sweepDone(f.campaignId);
    await tick();
    expect(encounterRow(f).status).toBe('ended');
    expect(openPendingRolls(db, f.campaignId)).toEqual([]);
  }

  it('plays a whole fight to its end with no click and no roll card left open', async () => {
    const f = await openFight([{ creature: 'Goblin Warrior' }], {
      settings: { roll_mode: 'player', player_rolls: 'd20_only', roll_timeout_s: 60 },
    });
    const goblin = f.foes[0]!;
    toughen(f.pc);
    db.prepare('UPDATE combatant SET hp_current = 5, hp_max = 5 WHERE id = ?').run(goblin);
    place(f.pc, 3, 5);
    place(goblin, 9, 5);
    order(f, [f.pc, goblin]);
    const before = (db.prepare('SELECT COALESCE(MAX(id), 0) AS id FROM pending_roll').get() as { id: number }).id;
    await watchToTheEnd(f);
    expect(encounterRow(f).outcome).toBe('victory');
    // A watched fight rolls the player character's dice as a companion's: no card is raised for them at all.
    const raised = db.prepare('SELECT COUNT(*) AS n FROM pending_roll WHERE campaign_id = ? AND id > ?').get(f.campaignId, before) as { n: number };
    expect(raised.n).toBe(0);
  });

  it('still completes the turns of a party member with a homebrew feature that grants an action', async () => {
    const f = await openFight([{ creature: 'Goblin Warrior' }]);
    const clauses: ClauseInput[] = [{ when: 'action', do: [{ kind: 'temp_hp', amount: 5 }] }];
    const entry = saveHomebrew(db, {
      campaign_id: f.campaignId,
      kind: 'feature',
      name: 'Iron Breath',
      schema: { name: 'Iron Breath', text: 'Iron Breath', clauses: clausesSchema.parse(clauses) },
    });
    const character = get(f, f.pc).character_id!;
    grantFeature(db, {
      campaign_id: f.campaignId,
      character_id: character,
      name: 'Iron Breath',
      text: 'Iron Breath',
      source: 'homebrew',
      mechanics: { homebrew_id: entry.id },
    });
    const goblin = f.foes[0]!;
    toughen(f.pc);
    db.prepare('UPDATE combatant SET hp_current = 5, hp_max = 5 WHERE id = ?').run(goblin);
    place(f.pc, 3, 5);
    place(goblin, 9, 5);
    order(f, [f.pc, goblin]);
    // On Borg's own turn, as the player's copy lists actions only for a combatant the player plays.
    expect(battleState(db, encounterRow(f)).legal_actions.length).toBeGreaterThan(0);
    await watchToTheEnd(f);
    expect(encounterRow(f).outcome).toBe('victory');
  });

  it('hands the next party turn back to the player once switched off mid-fight, and the switch never waits for the lock', async () => {
    Math.random = () => NAT_1;
    const f = await openFight([{ creature: 'Wolf' }], { companion: true });
    const wolf = f.foes[0]!;
    toughen(f.pc);
    toughen(f.companion);
    toughen(wolf);
    place(f.pc, 3, 5);
    place(wolf, 4, 5);
    place(f.companion, 3, 6);
    order(f, [f.pc, wolf, f.companion]);
    // Watching is switched off as soon as Borg's turn has been played for him.
    const unsubscribe = bus.subscribe((event) => {
      if (event.kind !== 'combat' || event.campaign_id !== f.campaignId) return;
      if ((event.payload as { tool?: string }).tool === 'advance_turn') setWatch(db, f.campaignId, false);
    });
    expect((await act(f, { kind: 'watch', on: true })).status).toBe(200);
    await sweepDone(f.campaignId);
    unsubscribe();
    expect(encounterRow(f)).toMatchObject({ status: 'active', auto_party: 0 });
    expect(activeId(f)).toBe(f.companion);
    const attacks = logSince(f, 0).filter((e) => e.kind === 'attack');
    expect(attacks.some((e) => e.actor_id === f.pc)).toBe(true);
    expect(attacks.some((e) => e.actor_id === f.companion)).toBe(false);

    let release!: () => void;
    const held = withCombatLock(f.campaignId, () => new Promise<void>((resolve) => (release = resolve)));
    const on = await act(f, { kind: 'watch', on: true });
    const off = await act(f, { kind: 'watch', on: false });
    expect([on.status, off.status]).toEqual([200, 200]);
    expect(encounterRow(f).auto_party).toBe(0);
    release();
    await held;
  });
});

describe('a chat-run fight', () => {
  it('is never driven, and keeps its undo as before', async () => {
    const f = await openFight([{ creature: 'Wolf' }], { driver: 'chat' });
    const wolf = f.foes[0]!;
    place(f.pc, 3, 5);
    place(wolf, 4, 5);
    order(f, [f.pc, wolf]);
    await advanceTurn(db, f.campaignId);
    expect(activeId(f)).toBe(wolf);
    const before = fingerprint(f.encounterId);
    await driveFight(db, f.campaignId);
    expect(fingerprint(f.encounterId)).toEqual(before);
    expect(logSince(f, 0).some((e) => e.kind === 'attack')).toBe(false);

    // Undo still reaches back over the turn change, as a chat fight's always did.
    const undone = await undo(f);
    expect(undone.status).toBe(200);
    expect(activeId(f)).toBe(f.pc);
    moveToken(db, { campaign_id: f.campaignId, combatant_id: f.pc, to: { x: 3, y: 4 } });
    expect((await undo(f)).status).toBe(200);
    expect(get(f, f.pc)).toMatchObject({ x: 3, y: 5 });
  });
});

describe('refusals in the player words', () => {
  it('keeps what is wrong and drops what a DM is told to call, across real engine refusals', () => {
    const samples: Array<[string, string]> = [
      [
        "It is Goblin Warrior's turn, not Borg's. Call advance_turn first, or pass out_of_turn true for a reaction, an opportunity attack or a DM ruling.",
        "It is Goblin Warrior's turn, not Borg's.",
      ],
      ['Borg has already used their bonus action this turn. Call advance_turn to end the turn.', 'Borg has already used their bonus action this turn.'],
      [
        'Borg has speed 0 while grappled and cannot move. End the condition first - a grapple ends with an escape, a Restrained effect with effect {op: end}.',
        'Borg has speed 0 while grappled and cannot move. End the condition first.',
      ],
      [
        'Borg took Steady Aim this turn and has Speed 0 until it ends. Call advance_turn first, or attack from where they stand.',
        'Borg took Steady Aim this turn and has Speed 0 until it ends.',
      ],
      [
        'Borg is frightened of Ogre and cannot move closer to them. Move away or to one side, or end the condition with effect {op: end}.',
        'Borg is frightened of Ogre and cannot move closer to them. Move away or to one side.',
      ],
      ['"dash" is a standard action, not a weapon: resolve it with use_action {actor_id, action_name: "dash"}.', '"dash" is a standard action, not a weapon.'],
      ['"Shove" is not an attack. Use use_action for spells, areas and abilities.', '"Shove" is not an attack.'],
      [
        'Borg cannot make Opportunity Attacks until the start of its own next turn (Addle). No opportunity attack is owed: call move_token again to let the move go on.',
        'Borg cannot make Opportunity Attacks until the start of its own next turn (Addle). No opportunity attack is owed.',
      ],
      [
        'Borg is charmed by Sella and cannot attack them; end the Charmed condition first with effect {op: end} or condition{op: set, active: false}.',
        'Borg is charmed by Sella and cannot attack them.',
      ],
      ['No combatant 12 in this encounter. Call get_battle_state for the ids.', 'No combatant 12 in this encounter.'],
      ['Campaign 3 has no active encounter. Call start_encounter to begin a fight.', 'Campaign 3 has no active encounter.'],
      [
        'Borg can only move, take an action or take a Bonus Action this turn (Daze), and has already moved, so attack (taking an action) is not open. Call advance_turn to end the turn, or move_token to keep moving.',
        'Borg can only move, take an action or take a Bonus Action this turn (Daze), and has already moved, so attack (taking an action) is not open.',
      ],
      ['Borg cannot reach (9,9) with 30 ft of movement - blocked, occupied or too far.', 'Borg cannot reach (9,9) with 30 ft of movement - blocked, occupied or too far.'],
      ['Pass to {x,y}, toward <combatant_id>, or an intent such as cover_from <combatant_id>.', 'That cannot be done right now. Pick something else, or end the turn.'],
    ];
    for (const [engine, player] of samples) {
      const words = playerWords(engine);
      expect(words, engine).toBe(player);
      expect(words).not.toMatch(/\b[a-z]+_[a-z0-9_]+\b|\{|\bcall\b|\bpass\b|\bDM\b/i);
    }
  });
});
