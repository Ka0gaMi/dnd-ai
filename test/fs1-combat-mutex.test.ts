// FS1a package 1: one mutating combat call at a time per campaign, no deadlock on a player's roll, and recovery at start.
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Client, InMemoryTransport } from '@modelcontextprotocol/client';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { startEncounter } from '../src/combat/engine.js';
import type { BattleMap } from '../src/combat/map.js';
import { CombatBusyError, combatLockBusy, tryCombatLock, withCombatLock } from '../src/combat/mutex.js';
import { activeEncounter, listCombatants } from '../src/combat/state.js';
import { snapshotCombat } from '../src/combat/undo.js';
import { createCampaign } from '../src/core/campaign.js';
import { createCharacter } from '../src/core/character.js';
import { createPendingRoll, getPendingRoll, openPendingRolls, type PendingRollRow } from '../src/core/rolls.js';
import { openDb, type Db } from '../src/db/connection.js';
import { createGameServer } from '../src/mcp/server.js';
import { startHttpServer } from '../src/transport/http.js';
import { resolvePendingRollsImmediately } from './helpers.js';

process.env.DND_AI_PORTRAITS_DIR ??= mkdtempSync(join(tmpdir(), 'dnd-portraits-fs1-mutex-'));

const SECRET = 'fs1mutexsecret0123456789abcdef01';
const NAT_20 = 0.041;
const realRandom = Math.random;

let db: Db;
const stops: Array<() => Promise<void>> = [];

beforeEach(() => {
  db = openDb(':memory:');
});

afterEach(async () => {
  Math.random = realRandom;
  for (const stop of stops.splice(0)) await stop();
});

const tick = (ms = 5): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

describe('the combat lock', () => {
  it('runs queued calls first in first out, refuses a window call while held, and frees itself after a throw', async () => {
    const order: string[] = [];
    let release!: () => void;
    const held = new Promise<void>((resolve) => (release = resolve));
    const first = withCombatLock(901, async () => {
      order.push('first:start');
      await held;
      order.push('first:end');
    });
    const second = withCombatLock(901, () => {
      order.push('second');
    });
    const third = withCombatLock(901, async () => {
      order.push('third');
    });
    // Another campaign has a lock of its own.
    await withCombatLock(902, () => order.push('other campaign'));
    await expect(tryCombatLock(901, () => order.push('window'))).rejects.toBeInstanceOf(CombatBusyError);
    expect(combatLockBusy(901)).toBe(true);
    release();
    await Promise.all([first, second, third]);
    expect(order).toEqual(['first:start', 'other campaign', 'first:end', 'second', 'third']);
    await tick();
    expect(combatLockBusy(901)).toBe(false);

    await expect(withCombatLock(901, () => Promise.reject(new Error('refused')))).rejects.toThrow('refused');
    await expect(
      withCombatLock(901, () => {
        throw new Error('thrown at once');
      }),
    ).rejects.toThrow('thrown at once');
    await tick();
    expect(combatLockBusy(901)).toBe(false);
    await expect(tryCombatLock(901, () => 'free again')).resolves.toBe('free again');
  });
});

interface Fight {
  campaignId: number;
  encounterId: number;
  pc: number;
  goblin: number;
}

/** A fight with the player clicking their own d20s, the PC beside one sturdy goblin and the PC to act. */
async function openFight(driver: 'chat' | 'window', name = 'Lock Fight'): Promise<Fight> {
  const campaignId = createCampaign(db, {
    name,
    story_shape: 'sandbox',
    settings: { roll_mode: 'player', player_rolls: 'd20_only', roll_timeout_s: 60 },
  }).campaign_id;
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
  const stopClicking = resolvePendingRollsImmediately(db);
  await startEncounter(db, { campaign_id: campaignId, seed: 7, terrain: 'road', size: 'small', enemies: [{ creature: 'Goblin Warrior' }], driver });
  stopClicking();
  const encounterId = activeEncounter(db, campaignId)!.id;
  const map: BattleMap = { w: 20, h: 10, rows: Array.from({ length: 10 }, () => '.'.repeat(20)), features: [] };
  db.prepare('UPDATE encounter SET map_json = ? WHERE id = ?').run(JSON.stringify(map), encounterId);
  const all = listCombatants(db, encounterId);
  const pc = all.find((c) => c.kind === 'pc')!.id;
  const goblin = all.find((c) => c.team === 'enemy')!.id;
  db.prepare('UPDATE combatant SET x = 3, y = 5, action_used = 0, bonus_used = 0, reaction_used = 0 WHERE id = ?').run(pc);
  db.prepare('UPDATE combatant SET x = 4, y = 5, hp_max = 100, hp_current = 100 WHERE id = ?').run(goblin);
  const index = listCombatants(db, encounterId).findIndex((c) => c.id === pc);
  db.prepare('UPDATE encounter SET turn_index = ? WHERE id = ?').run(index, encounterId);
  return { campaignId, encounterId, pc, goblin };
}

function fingerprint(encounterId: number): unknown {
  return {
    combatants: db.prepare('SELECT * FROM combatant WHERE encounter_id = ? ORDER BY id').all(encounterId),
    effects: db.prepare('SELECT * FROM effect WHERE encounter_id = ? ORDER BY id').all(encounterId),
    characters: db.prepare('SELECT id, hp_current, temp_hp, features_json FROM character ORDER BY id').all(),
    log: (db.prepare('SELECT COUNT(*) AS n FROM combat_log WHERE encounter_id = ?').get(encounterId) as { n: number }).n,
    undo: db.prepare('SELECT id, tool FROM combat_undo WHERE encounter_id = ? ORDER BY id').all(encounterId),
    turn: db.prepare('SELECT round, turn_index, status FROM encounter WHERE id = ?').get(encounterId),
  };
}

async function nextAsk(campaignId: number): Promise<PendingRollRow> {
  for (let tries = 0; tries < 200; tries += 1) {
    const open = openPendingRolls(db, campaignId);
    if (open.length > 0) return open[0]!;
    await tick();
  }
  throw new Error('The engine never asked the player to roll.');
}

describe('the act route under the lock', () => {
  it('refuses a second window action while a roll waits, queues an MCP call behind it, and finishes on the roll click', async () => {
    const started = await startHttpServer(db, { port: 0, secret: SECRET });
    stops.push(started.close);
    const base = `http://127.0.0.1:${started.port}`;
    const post = (path: string, body?: unknown): Promise<Response> =>
      fetch(`${base}${path}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
    const f = await openFight('window');
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    const client = new Client({ name: 'test', version: '0.0.0' });
    await Promise.all([createGameServer(db).connect(serverTransport), client.connect(clientTransport)]);

    Math.random = () => NAT_20;
    const swinging = post(`/api/campaigns/${f.campaignId}/combat/act`, {
      kind: 'attack',
      actor_id: f.pc,
      target_id: f.goblin,
      action_name: 'Greatsword',
    });
    const ask = await nextAsk(f.campaignId);
    expect(JSON.parse(ask.context_json!)).toMatchObject({ encounter_id: f.encounterId, step: 'attack' });

    const waiting = fingerprint(f.encounterId);
    const second = await post(`/api/campaigns/${f.campaignId}/combat/act`, { kind: 'end_turn', actor_id: f.pc });
    expect(second.status).toBe(409);
    expect(((await second.json()) as { error: string }).error).toMatch(/still being resolved/);
    const undo = await post(`/api/campaigns/${f.campaignId}/combat/undo`);
    expect(undo.status).toBe(409);
    expect(fingerprint(f.encounterId)).toEqual(waiting);

    // The DM's call queues behind the window's, and has not run while the roll waits.
    const turnBefore = activeEncounter(db, f.campaignId)!.turn_index;
    const advancing = client.callTool({ name: 'advance_turn', arguments: { campaign_id: f.campaignId } });
    await tick(30);
    expect(activeEncounter(db, f.campaignId)!.turn_index).toBe(turnBefore);
    expect(fingerprint(f.encounterId)).toEqual(waiting);

    // The roll route never needs the lock, so the click wakes the waiting call.
    const clicked = await post(`/api/rolls/${ask.id}/resolve`);
    expect(clicked.status).toBe(200);
    const swung = await swinging;
    expect(swung.status).toBe(200);
    const advanced = await advancing;
    expect(advanced.isError).toBeFalsy();

    const log = db
      .prepare("SELECT id, kind FROM combat_log WHERE encounter_id = ? AND kind IN ('attack', 'turn_start') ORDER BY id")
      .all(f.encounterId) as Array<{ id: number; kind: string }>;
    const attackAt = log.find((e) => e.kind === 'attack')!.id;
    const turnAt = log.filter((e) => e.kind === 'turn_start').at(-1)!.id;
    expect(attackAt).toBeLessThan(turnAt);
    expect(activeEncounter(db, f.campaignId)!.turn_index).not.toBe(turnBefore);
    await tick();
    expect(combatLockBusy(f.campaignId)).toBe(false);
    await client.close();
  });

  it('frees the lock after a refused window action', async () => {
    const started = await startHttpServer(db, { port: 0, secret: SECRET });
    stops.push(started.close);
    const base = `http://127.0.0.1:${started.port}`;
    const f = await openFight('window');
    const act = (body: unknown): Promise<Response> =>
      fetch(`${base}/api/campaigns/${f.campaignId}/combat/act`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
      });
    const refused = await act({ kind: 'attack', actor_id: f.pc, target_id: f.goblin, action_name: 'No Such Blade' });
    expect(refused.status).toBe(409);
    expect(combatLockBusy(f.campaignId)).toBe(false);
    const moved = await act({ kind: 'move', actor_id: f.pc, to: { x: 3, y: 4 } });
    expect(moved.status).toBe(200);
  });
});

describe('a fight resumed in place', () => {
  /** What a process killed mid-roll leaves: the call's snapshot, half its writes and an unanswered combat roll. */
  function interrupt(f: Fight): { roll: PendingRollRow; before: unknown } {
    const before = fingerprint(f.encounterId);
    const encounter = activeEncounter(db, f.campaignId)!;
    snapshotCombat(db, encounter, 'attack');
    db.prepare('UPDATE combatant SET action_used = 1, hp_current = 60 WHERE id = ?').run(f.goblin);
    db.prepare(
      "INSERT INTO combat_log (encounter_id, round, actor_id, target_id, kind, payload_json, text, ts) VALUES (?, 1, ?, ?, 'note', NULL, 'half a swing', ?)",
    ).run(f.encounterId, f.pc, f.goblin, new Date().toISOString());
    const roll = createPendingRoll(db, {
      campaign_id: f.campaignId,
      expr: '1d20+5',
      purpose: 'Attack: Greatsword',
      roll_type: 'attack',
      context: { encounter_id: f.encounterId, tool: 'attack', step: 'attack', actor_id: f.pc, target_id: f.goblin },
    });
    return { roll, before };
  }

  it('restores a window-run fight to the interrupted call snapshot at start and closes its roll; a chat-run fight is left alone', async () => {
    const window = await openFight('window', 'Window Crash');
    const chat = await openFight('chat', 'Chat Crash');
    const crashed = interrupt(window);
    const chatCrashed = interrupt(chat);
    const chatAfterCrash = fingerprint(chat.encounterId);

    const started = await startHttpServer(db, { port: 0, secret: SECRET });
    stops.push(started.close);

    const restored = fingerprint(window.encounterId) as Record<string, unknown>;
    const before = crashed.before as Record<string, unknown>;
    expect(restored.combatants).toEqual(before.combatants);
    expect(restored.effects).toEqual(before.effects);
    expect(restored.characters).toEqual(before.characters);
    expect(restored.undo).toEqual(before.undo);
    expect(restored.log).toEqual(before.log);
    expect(restored.turn).toEqual(before.turn);
    const closed = getPendingRoll(db, crashed.roll.id)!;
    expect(closed.resolved_at).not.toBeNull();
    expect(openPendingRolls(db, window.campaignId)).toEqual([]);

    expect(fingerprint(chat.encounterId)).toEqual(chatAfterCrash);
    expect(getPendingRoll(db, chatCrashed.roll.id)!.resolved_at).toBeNull();
  });
});
