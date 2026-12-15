// FS1a package 1: the window's act route plays the party's turn in a window-run fight, as the player sees it.
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Client, InMemoryTransport } from '@modelcontextprotocol/client';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { startEncounter } from '../src/combat/engine.js';
import type { BattleMap } from '../src/combat/map.js';
import { activeEncounter, getBattleState, listCombatants, type Combatant } from '../src/combat/state.js';
import { createCampaign } from '../src/core/campaign.js';
import { createCharacter, createCompanion, grantFeature } from '../src/core/character.js';
import { clausesSchema, type ClauseInput } from '../src/core/mechanics.js';
import { saveHomebrew } from '../src/core/progression.js';
import { openDb, type Db } from '../src/db/connection.js';
import { createGameServer } from '../src/mcp/server.js';
import { startHttpServer } from '../src/transport/http.js';
import { replyText } from './helpers/reply.js';

process.env.DND_AI_PORTRAITS_DIR ??= mkdtempSync(join(tmpdir(), 'dnd-portraits-fs1-act-'));

const SECRET = 'fs1actsecret0123456789abcdef0123';
/** Pins every d20 to a natural 20; zero pins it to a natural 1. */
const NAT_20 = 0.041;
const NAT_1 = 0;
const realRandom = Math.random;

let db: Db;
let campaignId: number;
let pcCharacter: number;
let base: string;
let stop: () => Promise<void>;

function makeCampaign(name: string): number {
  return createCampaign(db, { name, story_shape: 'sandbox', settings: { player_rolls: 'none' } }).campaign_id;
}

function makeFighter(campaign: number, name = 'Borg'): number {
  return createCharacter(db, {
    campaign_id: campaign,
    name,
    species: 'Dwarf',
    class: 'Fighter',
    background: 'Soldier',
    ability_method: 'standard_array',
    abilities: { str: 15, dex: 10, con: 14, int: 8, wis: 12, cha: 13 },
    ability_bonuses: { str: 2, con: 1 },
    skill_choices: ['athletics', 'perception'],
  }).character!.id;
}

beforeEach(async () => {
  db = openDb(':memory:');
  campaignId = makeCampaign('Window Fight');
  pcCharacter = makeFighter(campaignId);
  createCompanion(db, {
    campaign_id: campaignId,
    name: 'Sella',
    source: { class: 'Cleric', species: 'Human', background: 'Acolyte', cantrips: ['Sacred Flame', 'Guidance', 'Thaumaturgy'] },
  });
  const started = await startHttpServer(db, { port: 0, secret: SECRET });
  base = `http://127.0.0.1:${started.port}`;
  stop = started.close;
});

afterEach(async () => {
  Math.random = realRandom;
  await stop();
});

interface Fight {
  encounterId: number;
  pc: number;
  companion: number;
  goblin: number;
}

/** Opens a fight on an open map: the PC beside one sturdy goblin, the companion three cells off, the PC to act. */
async function openFight(campaign = campaignId, driver: 'chat' | 'window' = 'window'): Promise<Fight> {
  await startEncounter(db, {
    campaign_id: campaign,
    seed: 7,
    terrain: 'road',
    size: 'small',
    enemies: [{ creature: 'Goblin Warrior' }],
    driver,
  });
  const encounterId = activeEncounter(db, campaign)!.id;
  const map: BattleMap = { w: 20, h: 10, rows: Array.from({ length: 10 }, () => '.'.repeat(20)), features: [] };
  db.prepare('UPDATE encounter SET map_json = ? WHERE id = ?').run(JSON.stringify(map), encounterId);
  const all = listCombatants(db, encounterId);
  const pc = all.find((c) => c.kind === 'pc')!.id;
  const companion = all.find((c) => c.kind === 'companion')?.id ?? -1;
  const goblin = all.find((c) => c.team === 'enemy')!.id;
  db.prepare('UPDATE combatant SET x = 3, y = 5 WHERE id = ?').run(pc);
  if (companion > 0) db.prepare('UPDATE combatant SET x = 3, y = 8 WHERE id = ?').run(companion);
  db.prepare('UPDATE combatant SET x = 4, y = 5, hp_max = 100, hp_current = 100 WHERE id = ?').run(goblin);
  turnTo(encounterId, pc);
  return { encounterId, pc, companion, goblin };
}

/** Hands the turn to this combatant with a fresh action economy, as a new turn would. */
function turnTo(encounterId: number, combatantId: number): void {
  const index = listCombatants(db, encounterId).findIndex((c) => c.id === combatantId);
  db.prepare('UPDATE encounter SET turn_index = ? WHERE id = ?').run(index, encounterId);
  db.prepare('UPDATE combatant SET action_used = 0, bonus_used = 0, reaction_used = 0, movement_left = speed WHERE id = ?').run(
    combatantId,
  );
}

const combatant = (encounterId: number, id: number): Combatant => listCombatants(db, encounterId).find((c) => c.id === id)!;

interface ActResult {
  status: number;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  body: any;
  text: string;
}

async function act(body: unknown, campaign = campaignId): Promise<ActResult> {
  const res = await fetch(`${base}/api/campaigns/${campaign}/combat/act`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
  const text = await res.text();
  return { status: res.status, body: JSON.parse(text), text };
}

/** Everything a refused call must leave as it was: combatants, effects, sheets, the log, the undo stack and the turn. */
function fingerprint(encounterId: number): unknown {
  return {
    combatants: db.prepare('SELECT * FROM combatant WHERE encounter_id = ? ORDER BY id').all(encounterId),
    effects: db.prepare('SELECT * FROM effect WHERE encounter_id = ? ORDER BY id').all(encounterId),
    characters: db.prepare('SELECT id, hp_current, temp_hp, spell_slots_json, features_json FROM character ORDER BY id').all(),
    log: (db.prepare('SELECT COUNT(*) AS n FROM combat_log WHERE encounter_id = ?').get(encounterId) as { n: number }).n,
    undo: db.prepare('SELECT id, tool FROM combat_undo WHERE encounter_id = ? ORDER BY id').all(encounterId),
    turn: db.prepare('SELECT round, turn_index, status FROM encounter WHERE id = ?').get(encounterId),
  };
}

/** The first attack this combatant's player view offers, by its action name. */
function firstAttack(body: { state: { legal_actions: Array<{ id: string }> } }): string {
  const found = body.state.legal_actions.find((a) => a.id.startsWith('attack:'));
  return found!.id.slice('attack:'.length);
}

/** The player's view of the fight, as the window reads it before it clicks. */
function legalFor(): { state: { legal_actions: Array<{ id: string; label: string }> } } {
  return { state: getBattleState(db, campaignId, true)! };
}

describe('the window plays the player character', () => {
  it('moves, attacks (hit and miss), uses a feature and a standard action, and ends the turn', async () => {
    const f = await openFight();

    const moved = await act({ kind: 'move', actor_id: f.pc, to: { x: 3, y: 4 } });
    expect(moved.status).toBe(200);
    expect(moved.body.action).toBe('move');
    expect(moved.body.move).toMatchObject({ position: { x: 3, y: 4 }, reached_target: true });
    expect(moved.body.move.paused).toBeUndefined();
    expect(combatant(f.encounterId, f.pc)).toMatchObject({ x: 3, y: 4 });
    expect(moved.body.log.map((e: { kind: string }) => e.kind)).toEqual(['move']);
    expect(moved.body.state.encounter.driver).toBe('window');

    const weapon = firstAttack(moved.body);
    Math.random = () => NAT_20;
    const hit = await act({ kind: 'attack', actor_id: f.pc, target_id: f.goblin, action_name: weapon });
    expect(hit.status).toBe(200);
    expect(combatant(f.encounterId, f.goblin).hp_current).toBeLessThan(100);
    expect(hit.body.log.some((e: { kind: string }) => e.kind === 'damage')).toBe(true);

    // A second swing on a fresh turn, pinned to a natural 1.
    turnTo(f.encounterId, f.pc);
    const hpBefore = combatant(f.encounterId, f.goblin).hp_current;
    Math.random = () => NAT_1;
    const miss = await act({ kind: 'attack', actor_id: f.pc, target_id: f.goblin, action_name: weapon });
    expect(miss.status).toBe(200);
    // A Greatsword's Graze mastery still nicks on a miss, so the miss is read off the attack line itself.
    const swing = miss.body.log.find((e: { kind: string }) => e.kind === 'attack');
    expect(swing.payload).toMatchObject({ hit: false, natural: 1 });
    expect(miss.body.log.some((e: { kind: string }) => e.kind === 'damage')).toBe(false);
    expect(combatant(f.encounterId, f.goblin).hp_current).toBeGreaterThanOrEqual(hpBefore - 5);
    Math.random = realRandom;

    db.prepare('UPDATE combatant SET hp_current = 5 WHERE id = ?').run(f.pc);
    const wind = await act({ kind: 'use', actor_id: f.pc, action_name: 'second_wind' });
    expect(wind.status).toBe(200);
    expect(combatant(f.encounterId, f.pc).hp_current).toBeGreaterThan(5);
    expect(combatant(f.encounterId, f.pc).bonus_used).toBe(true);

    turnTo(f.encounterId, f.pc);
    const dodge = await act({ kind: 'use', actor_id: f.pc, action_name: 'dodge' });
    expect(dodge.status).toBe(200);
    expect(combatant(f.encounterId, f.pc).flags.dodging).toBe(true);
    expect(combatant(f.encounterId, f.pc).action_used).toBe(true);

    const ended = await act({ kind: 'end_turn', actor_id: f.pc });
    expect(ended.status).toBe(200);
    expect(ended.body.state.active.id).not.toBe(f.pc);
    expect(ended.body.log.some((e: { kind: string }) => e.kind === 'turn_start')).toBe(true);
  });

  it('lets the foe a move leaves take its opportunity attack, then finishes the move, with nothing for the DM', async () => {
    const f = await openFight();
    Math.random = () => NAT_1;
    const moved = await act({ kind: 'move', actor_id: f.pc, to: { x: 1, y: 5 } });
    expect(moved.status).toBe(200);
    // Before package 3 this move stopped at the edge and named the goblin as a reactor; now the goblin swings and the move goes on.
    expect(moved.body.move.reached_target).toBe(true);
    expect(moved.body.move.paused).toBeUndefined();
    expect(moved.body.move.opportunity_attacks).toEqual([{ id: f.goblin, name: 'Goblin Warrior' }]);
    expect(moved.body.log.some((e: { kind: string; actor_id: number }) => e.kind === 'attack' && e.actor_id === f.goblin)).toBe(true);
    expect(combatant(f.encounterId, f.pc)).toMatchObject({ x: 1, y: 5 });
    // The DM's hint names the tools to call; the window gets ids and names only.
    expect(moved.text).not.toContain('waive_reactions');
    expect(moved.text).not.toContain('may take an opportunity attack');
  });

  it('keeps the dm_note and the AC or DC a roll was made against out of every reply while DCs are hidden', async () => {
    const f = await openFight();
    const encounter = activeEncounter(db, campaignId)!;
    db.prepare(
      "INSERT INTO combat_log (encounter_id, round, actor_id, target_id, kind, payload_json, text, ts) VALUES (?, 1, NULL, NULL, 'note', ?, 'A quiet moment.', '2026-01-01')",
    ).run(encounter.id, JSON.stringify({ dm_note: 'PLANTED DM NOTE: the goblin is a spy' }));

    Math.random = () => NAT_20;
    const weapon = firstAttack(legalFor());
    const swing = await act({ kind: 'attack', actor_id: f.pc, target_id: f.goblin, action_name: weapon });
    expect(swing.status).toBe(200);
    // The DM's own copy names the AC; the player's never does.
    const dmLog = db.prepare('SELECT text, payload_json FROM combat_log WHERE encounter_id = ? AND kind = ?').all(encounter.id, 'attack') as Array<{
      text: string;
      payload_json: string;
    }>;
    expect(dmLog.some((row) => /target_ac/.test(row.payload_json))).toBe(true);

    turnTo(f.encounterId, f.companion);
    const flame = await act({ kind: 'use', actor_id: f.companion, action_name: 'Sacred Flame', spell: 'Sacred Flame', target_id: f.goblin });
    expect(flame.status).toBe(200);
    const dmSave = db
      .prepare('SELECT text, payload_json FROM combat_log WHERE encounter_id = ? AND id > ?')
      .all(encounter.id, 0) as Array<{ text: string; payload_json: string | null }>;
    expect(dmSave.some((row) => /\bDC \d+/.test(row.text) || /"(save_)?dc":\d/.test(row.payload_json ?? ''))).toBe(true);

    for (const reply of [swing, flame]) {
      expect(reply.text).not.toContain('PLANTED DM NOTE');
      expect(reply.text).not.toContain('dm_note');
      expect(reply.text).not.toMatch(/"target_ac"|"effective_ac"|"save_dc":\d|"dc":\d/);
      for (const entry of [...reply.body.log, ...reply.body.state.log_tail] as Array<{ text: string }>) {
        expect(entry.text).not.toMatch(/\b(?:AC|DC) \d+/);
      }
      expect(reply.body.reminders).toBeUndefined();
    }
  });
});

describe('the window plays a companion on its own turn', () => {
  it('moves, attacks, casts a spell, takes a standard action and ends the turn', async () => {
    const f = await openFight();
    turnTo(f.encounterId, f.companion);

    const moved = await act({ kind: 'move', actor_id: f.companion, to: { x: 4, y: 6 } });
    expect(moved.status).toBe(200);
    expect(combatant(f.encounterId, f.companion)).toMatchObject({ x: 4, y: 6 });

    Math.random = () => NAT_20;
    const swing = await act({ kind: 'attack', actor_id: f.companion, target_id: f.goblin, action_name: firstAttack(moved.body) });
    expect(swing.status).toBe(200);
    expect(combatant(f.encounterId, f.goblin).hp_current).toBeLessThan(100);
    Math.random = realRandom;

    turnTo(f.encounterId, f.companion);
    const flame = await act({ kind: 'use', actor_id: f.companion, action_name: 'Sacred Flame', spell: 'Sacred Flame', target_id: f.goblin });
    expect(flame.status).toBe(200);
    expect(combatant(f.encounterId, f.companion).action_used).toBe(true);

    turnTo(f.encounterId, f.companion);
    const dash = await act({ kind: 'use', actor_id: f.companion, action_name: 'dash' });
    expect(dash.status).toBe(200);
    expect(combatant(f.encounterId, f.companion).movement_left).toBeGreaterThan(combatant(f.encounterId, f.companion).speed);

    const ended = await act({ kind: 'end_turn', actor_id: f.companion });
    expect(ended.status).toBe(200);
    expect(ended.body.state.active.id).not.toBe(f.companion);
  });
});

describe('refusals cost nothing', () => {
  it('refuses another combatant than the active one, and an enemy, with nothing changed', async () => {
    const f = await openFight();
    const before = fingerprint(f.encounterId);
    const notYours = await act({ kind: 'move', actor_id: f.companion, to: { x: 3, y: 9 } });
    expect(notYours.status).toBe(409);
    expect(notYours.body.error).toMatch(/turn/);
    expect(fingerprint(f.encounterId)).toEqual(before);

    turnTo(f.encounterId, f.goblin);
    const enemyBefore = fingerprint(f.encounterId);
    const enemy = await act({ kind: 'end_turn', actor_id: f.goblin });
    expect(enemy.status).toBe(409);
    expect(enemy.body.error).toMatch(/not in your party/);
    expect(fingerprint(f.encounterId)).toEqual(enemyBefore);
    // Nor can the window end an enemy's turn by naming its own party member.
    const early = await act({ kind: 'end_turn', actor_id: f.pc });
    expect(early.status).toBe(409);
    expect(fingerprint(f.encounterId)).toEqual(enemyBefore);
  });

  it('refuses a chat-run fight and a campaign with no fight', async () => {
    const chat = makeCampaign('Chat Fight');
    makeFighter(chat, 'Nell');
    const f = await openFight(chat, 'chat');
    const before = fingerprint(f.encounterId);
    const refused = await act({ kind: 'move', actor_id: f.pc, to: { x: 3, y: 4 } }, chat);
    expect(refused.status).toBe(409);
    expect(refused.body.error).toMatch(/run from the chat/);
    expect(fingerprint(f.encounterId)).toEqual(before);

    const quiet = await act({ kind: 'end_turn', actor_id: 1 }, makeCampaign('Quiet'));
    expect(quiet.status).toBe(404);
    expect(quiet.body.error).toMatch(/no fight/);
  });

  it('refuses an attack out of range and a second Action, with nothing changed', async () => {
    const f = await openFight();
    db.prepare('UPDATE combatant SET x = 15, y = 5 WHERE id = ?').run(f.goblin);
    const weapon = firstAttack(legalFor());
    const before = fingerprint(f.encounterId);
    const far = await act({ kind: 'attack', actor_id: f.pc, target_id: f.goblin, action_name: weapon });
    expect(far.status).toBe(409);
    expect(fingerprint(f.encounterId)).toEqual(before);

    db.prepare('UPDATE combatant SET x = 4, y = 5 WHERE id = ?').run(f.goblin);
    expect((await act({ kind: 'use', actor_id: f.pc, action_name: 'dodge' })).status).toBe(200);
    const spent = fingerprint(f.encounterId);
    const again = await act({ kind: 'attack', actor_id: f.pc, target_id: f.goblin, action_name: weapon });
    expect(again.status).toBe(409);
    expect(fingerprint(f.encounterId)).toEqual(spent);
  });

  it('refuses a body that carries a die, an out-of-turn flag, a reason, a ruling or a waiver', async () => {
    const f = await openFight();
    const weapon = firstAttack(legalFor());
    const before = fingerprint(f.encounterId);
    const bodies = [
      { kind: 'attack', actor_id: f.pc, target_id: f.goblin, action_name: weapon, roll: { total: 30, natural: 20 } },
      { kind: 'use', actor_id: f.pc, action_name: 'dodge', rolls: { [f.pc]: { total: 20 } } },
      { kind: 'attack', actor_id: f.pc, target_id: f.goblin, action_name: weapon, out_of_turn: true },
      { kind: 'attack', actor_id: f.pc, target_id: f.goblin, action_name: weapon, reason: 'because' },
      { kind: 'use', actor_id: f.pc, action_name: 'shove', target_id: f.goblin, ruling: { reason: 'charging' } },
      { kind: 'move', actor_id: f.pc, to: { x: 1, y: 5 }, waive_reactions: true },
      { kind: 'move', actor_id: f.pc, to: { x: 3, y: 4 }, ruling: { reason: 'leap' } },
      { kind: 'cast', actor_id: f.pc },
    ];
    for (const body of bodies) {
      const refused = await act(body);
      expect(refused.status, JSON.stringify(body)).toBe(400);
      expect(Array.isArray(refused.body.details)).toBe(true);
    }
    expect(fingerprint(f.encounterId)).toEqual(before);
  });
});

describe('undo and homebrew through the window', () => {
  it("the window's undo after a window action puts the fight back as it stood", async () => {
    const f = await openFight();
    const before = fingerprint(f.encounterId) as { combatants: unknown; effects: unknown; undo: unknown; turn: unknown };
    expect((await act({ kind: 'move', actor_id: f.pc, to: { x: 3, y: 4 } })).status).toBe(200);
    const res = await fetch(`${base}/api/campaigns/${campaignId}/combat/undo`, { method: 'POST' });
    expect(res.status).toBe(200);
    const after = fingerprint(f.encounterId) as typeof before;
    expect(after.combatants).toEqual(before.combatants);
    expect(after.effects).toEqual(before.effects);
    expect(after.undo).toEqual(before.undo);
    expect(after.turn).toEqual(before.turn);
  });

  it('lists a homebrew feature action among the legal actions and uses it through the act route', async () => {
    const clauses: ClauseInput[] = [{ when: 'action', do: [{ kind: 'temp_hp', amount: 5 }] }];
    const entry = saveHomebrew(db, {
      campaign_id: campaignId,
      kind: 'feature',
      name: 'Iron Breath',
      schema: { name: 'Iron Breath', text: 'Iron Breath', clauses: clausesSchema.parse(clauses) },
    });
    grantFeature(db, {
      campaign_id: campaignId,
      character_id: pcCharacter,
      name: 'Iron Breath',
      text: 'Iron Breath',
      source: 'homebrew',
      mechanics: { homebrew_id: entry.id },
    });
    const f = await openFight();
    const listed = legalFor().state.legal_actions.find((a) => a.label.includes('Iron Breath'));
    expect(listed).toBeDefined();
    const used = await act({ kind: 'use', actor_id: f.pc, action_name: listed!.id.replace(/^feature:/, '') });
    expect(used.status).toBe(200);
    expect(combatant(f.encounterId, f.pc).temp_hp).toBe(5);
  });
});

describe('a chat-run fight is untouched', () => {
  it('start_encounter over MCP opens a chat fight the tools run as before, and the window cannot act in it', async () => {
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    const client = new Client({ name: 'test', version: '0.0.0' });
    await Promise.all([createGameServer(db).connect(serverTransport), client.connect(clientTransport)]);
    const started = await client.callTool({
      name: 'start_encounter',
      arguments: { campaign_id: campaignId, terrain: 'road', size: 'small', seed: 7, enemies: [{ creature: 'Goblin Warrior' }] },
    });
    expect(started.isError).toBeFalsy();
    const encounter = activeEncounter(db, campaignId)!;
    expect(encounter.driver).toBe('chat');

    const pc = listCombatants(db, encounter.id).find((c) => c.kind === 'pc')!;
    turnTo(encounter.id, pc.id);
    const refused = await act({ kind: 'end_turn', actor_id: pc.id });
    expect(refused.status).toBe(409);

    const advanced = await client.callTool({ name: 'advance_turn', arguments: { campaign_id: campaignId } });
    expect(advanced.isError).toBeFalsy();
    expect(replyText(advanced)).toMatch(/Round|turn/i);
    const undone = await client.callTool({ name: 'undo_last_combat_action', arguments: { campaign_id: campaignId } });
    expect(undone.isError).toBeFalsy();
    expect(activeEncounter(db, campaignId)!.turn_index).toBe(listCombatants(db, encounter.id).findIndex((c) => c.id === pc.id));
    await client.close();
  });
});
