import { Client, InMemoryTransport } from '@modelcontextprotocol/client';
import { McpServer } from '@modelcontextprotocol/server';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { applyEffect } from '../src/combat/effects.js';
import { startEncounter } from '../src/combat/encounter.js';
import { getBattleState } from '../src/combat/state.js';
import { createCampaign, logEvent, rollAndRecord } from '../src/core/campaign.js';
import { createCharacter, createCompanion } from '../src/core/character.js';
import { upsertEntity } from '../src/core/codex.js';
import { playProfile } from '../src/core/progression.js';
import { createPendingRoll, resolvePendingRoll } from '../src/core/rolls.js';
import { addRumour } from '../src/core/story.js';
import { estimateTokens, TOOLS_LIST_RATCHET } from '../src/core/token-budget.js';
import { openDb, type Db } from '../src/db/connection.js';
import { createGameServer } from '../src/mcp/server.js';
import { isReadOnlyCall, isReadOnlyOp, readOnlyOpsOf, registerOpTool } from '../src/mcp/tools/op.js';
import { resolvePendingRollsImmediately } from './helpers.js';

let db: Db;
let campaignId: number;

function makePc(name = 'Vex'): number {
  return createCharacter(db, {
    campaign_id: campaignId,
    name,
    species: 'Human',
    class: 'Rogue',
    background: 'Criminal',
    ability_method: 'standard_array',
    abilities: { str: 8, dex: 15, con: 14, int: 13, wis: 12, cha: 10 },
    ability_bonuses: { dex: 2, int: 1 },
    skill_choices: ['acrobatics', 'perception', 'persuasion', 'athletics', 'survival'],
  }).character!.id;
}

function makeCompanion(name = 'Rook'): number {
  return createCompanion(db, {
    campaign_id: campaignId,
    name,
    source: { class: 'Fighter', species: 'Dwarf', background: 'Soldier' },
  }).companion!.id;
}

beforeEach(() => {
  db = openDb(':memory:');
  campaignId = createCampaign(db, { name: 'A2b1', story_shape: 'sandbox' }).campaign_id;
});

afterEach(() => {
  db.close();
});

describe('#24 per-op readOnly metadata', () => {
  it('tags read-only op lines and tracks per-server read-only metadata', async () => {
    const server = new McpServer({ name: 'ro-test', version: '0.0.0' });
    registerOpTool(server, 'sample_mixed', {
      title: 'Mixed tool',
      description: 'Reads and writes.',
      fields: { campaign_id: z.number().int() },
      ops: {
        write: {
          summary: 'Write something',
          requires: [],
          run: () => ({ content: [{ type: 'text', text: 'wrote' }] }),
        },
        read: {
          summary: 'Read something',
          requires: [],
          readOnly: true,
          run: () => ({ content: [{ type: 'text', text: 'read' }] }),
        },
      },
      annotations: { readOnlyHint: false },
    });
    registerOpTool(server, 'sample_all_ro', {
      title: 'All read-only tool',
      description: 'Only reads.',
      fields: { campaign_id: z.number().int() },
      ops: {
        peek: {
          summary: 'Peek at data',
          requires: [],
          readOnly: true,
          run: () => ({ content: [{ type: 'text', text: 'peek' }] }),
        },
      },
      annotations: {},
    });

    expect(isReadOnlyOp('sample_mixed', 'read', server)).toBe(true);
    expect(isReadOnlyOp('sample_mixed', 'write', server)).toBe(false);
    expect(isReadOnlyOp('sample_mixed', 'missing', server)).toBe(false);
    expect(isReadOnlyCall('sample_mixed', { op: 'read', campaign_id: 1 }, server)).toBe(true);
    expect(isReadOnlyCall('sample_mixed', { op: 'write', campaign_id: 1 }, server)).toBe(false);
    expect(isReadOnlyCall('sample_mixed', null, server)).toBe(false);
    expect(readOnlyOpsOf('sample_mixed', server)).toEqual(['read']);

    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    const client = new Client({ name: 'ro-client', version: '0.0.0' });
    await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
    const { tools } = await client.listTools();
    const mixed = tools.find((t) => t.name === 'sample_mixed')!;
    const allRo = tools.find((t) => t.name === 'sample_all_ro')!;

    expect(mixed.annotations?.readOnlyHint).toBe(false);
    expect(mixed.description).toContain('op=read: Read something. Nothing else needed. [read-only]');
    expect(mixed.description).toContain('op=write: Write something. Nothing else needed.');
    expect(mixed.description).not.toContain('op=write: Write something. Nothing else needed. [read-only]');
    expect(allRo.annotations?.readOnlyHint).toBe(true);
    await client.close();
  });

  it('marks genuine read-only ops on the game server, stays within budget, and writes nothing', async () => {
    makePc();
    addRumour(db, { campaign_id: campaignId, text: 'The bridge fell last night.' });
    upsertEntity(db, { campaign_id: campaignId, kind: 'npc', name: 'Mira', summary: 'Innkeeper.' });

    const server = createGameServer(db);
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    const client = new Client({ name: 'game-ro-client', version: '0.0.0' });
    await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);

    const { tools } = await client.listTools();
    expect(estimateTokens(JSON.stringify(tools))).toBeLessThanOrEqual(TOOLS_LIST_RATCHET);

    const expectedReadOnly: Array<[string, string, Record<string, unknown>]> = [
      ['inventory', 'list', { campaign_id: campaignId, op: 'list' }],
      ['rumour', 'get', { campaign_id: campaignId, op: 'get' }],
      ['entity', 'get', { campaign_id: campaignId, op: 'get', name: 'Mira' }],
      ['library', 'list', { op: 'list' }],
    ];

    for (const [toolName, op] of expectedReadOnly) {
      expect(isReadOnlyOp(toolName, op, server), `${toolName}.${op}`).toBe(true);
      expect(isReadOnlyOp(toolName, op), `${toolName}.${op} global`).toBe(true);
      expect(isReadOnlyCall(toolName, { op }, server), `${toolName}.${op} call`).toBe(true);
      expect(readOnlyOpsOf(toolName, server)).toContain(op);
      const tool = tools.find((t) => t.name === toolName)!;
      expect(tool.annotations?.readOnlyHint, `${toolName} stays write-marked at tool level`).toBe(false);
      const opLine = (tool.description ?? '').split('\n').find((l) => l.startsWith(`op=${op}:`));
      expect(opLine, `${toolName}.${op} description`).toContain('[read-only]');
    }

    // Write ops and lazy-seeding ops (region.get, world.get) must not be marked read-only.
    for (const [toolName, op] of [
      ['inventory', 'add'],
      ['inventory', 'gold'],
      ['rumour', 'add'],
      ['rumour', 'tell'],
      ['entity', 'upsert'],
      ['library', 'save'],
      ['region', 'get'],
      ['world', 'get'],
    ] as const) {
      expect(isReadOnlyOp(toolName, op, server), `${toolName}.${op}`).toBe(false);
    }

    const totalChanges = (): number => (db.prepare('SELECT total_changes() AS n').get() as { n: number }).n;
    for (const [toolName, op, args] of expectedReadOnly) {
      const before = totalChanges();
      const reply = (await client.callTool({ name: toolName, arguments: args })) as { isError?: boolean };
      expect(reply.isError, `${toolName}.${op}`).toBeFalsy();
      expect(totalChanges(), `${toolName}.${op} wrote to DB`).toBe(before);
    }

    await client.close();
  });
});

describe('#25 playProfile scoping and engine digest', () => {
  it('scopes rolls by character_id across pending_roll context, event payload, and purpose names', () => {
    const vexId = makePc('Vex');
    const rookId = makeCompanion('Rook');

    const encounterId = Number(
      db
        .prepare("INSERT INTO encounter (campaign_id, status, seed, map_json, started_at) VALUES (?, 'ended', 1, '{}', '2026-01-01')")
        .run(campaignId).lastInsertRowid,
    );
    const vexCombatant = Number(
      db
        .prepare("INSERT INTO combatant (encounter_id, kind, character_id, name) VALUES (?, 'pc', ?, 'Vex')")
        .run(encounterId, vexId).lastInsertRowid,
    );
    const rookCombatant = Number(
      db
        .prepare("INSERT INTO combatant (encounter_id, kind, character_id, name) VALUES (?, 'companion', ?, 'Rook')")
        .run(encounterId, rookId).lastInsertRowid,
    );
    const goblinCombatant = Number(
      db
        .prepare("INSERT INTO combatant (encounter_id, kind, character_id, name) VALUES (?, 'monster', NULL, 'Goblin')")
        .run(encounterId).lastInsertRowid,
    );

    // 1. Combat pending_roll scoped via combatant actor_id -> Vex.
    const vexPending = createPendingRoll(db, {
      campaign_id: campaignId,
      expr: '1d20+5',
      purpose: 'Shortbow',
      roll_type: 'attack',
      context: { encounter_id: encounterId, tool: 'attack', step: 'attack', actor_id: vexCombatant },
    });
    resolvePendingRoll(db, vexPending.id);

    // 2. Out-of-combat pending_roll with encounter_id: null -> actor_id is character_id (Rook).
    const rookSave = createPendingRoll(db, {
      campaign_id: campaignId,
      expr: '1d20+2',
      purpose: 'CON save',
      roll_type: 'save',
      context: { encounter_id: null, tool: 'condition', step: 'death_save', actor_id: rookId },
    });
    resolvePendingRoll(db, rookSave.id);

    // 3. Enemy combatant roll -> excluded from both characters and campaign-wide profile.
    const goblinRoll = createPendingRoll(db, {
      campaign_id: campaignId,
      expr: '1d20+4',
      purpose: 'Attack: Scimitar',
      roll_type: 'attack',
      context: { encounter_id: encounterId, tool: 'attack', step: 'attack', actor_id: goblinCombatant },
    });
    resolvePendingRoll(db, goblinRoll.id);

    // 4. Group check purpose naming Rook -> attributed to Rook, not Vex.
    rollAndRecord(db, {
      campaign_id: campaignId,
      expr: '1d20+3',
      purpose: 'Athletics check (Rook)',
      roll_type: 'check',
    });

    // 5. Event with explicit character_id in payload -> attributed to Rook, with overridden flag.
    const rookEvent = logEvent(db, {
      campaign_id: campaignId,
      kind: 'roll',
      text: 'Rook perception',
      payload: { character_id: rookId, roll_type: 'check' },
    });
    db.prepare(
      "INSERT INTO roll (campaign_id, event_id, expr, results_json, total, purpose, overridden, luck_bias_applied, ts) VALUES (?, ?, '1d20+1', '[]', 20, 'Perception check', 1, 0, '2026-01-01')",
    ).run(campaignId, rookEvent.id);

    // 6. Hidden DM secret_roll -> excluded from both.
    rollAndRecord(db, {
      campaign_id: campaignId,
      expr: '1d20+2',
      purpose: 'Perception check',
      hidden: true,
    });

    // 7. Legacy unattributed roll -> falls back to PC (Vex), not companion (Rook).
    rollAndRecord(db, {
      campaign_id: campaignId,
      expr: '1d20+5',
      purpose: 'sleight_of_hand check',
    });

    // Also test combatant actor_id resolving to Rook.
    const rookAttack = createPendingRoll(db, {
      campaign_id: campaignId,
      expr: '1d20+5',
      purpose: 'Longsword',
      roll_type: 'attack',
      context: { encounter_id: encounterId, tool: 'attack', step: 'attack', actor_id: rookCombatant },
    });
    resolvePendingRoll(db, rookAttack.id);

    const vexProfile = playProfile(db, campaignId, vexId);
    expect(vexProfile.engine.skills).toEqual({ sleight_of_hand: 1 });
    expect(vexProfile.engine.rolls).toEqual({ attack: 1, check: 1 });
    expect(vexProfile.excluded_rolls).toBe(0);

    const rookProfile = playProfile(db, campaignId, rookId);
    expect(rookProfile.engine.skills).toEqual({ athletics: 1 });
    expect(rookProfile.engine.rolls).toEqual({ save: 1, check: 1, attack: 1 });
    expect(rookProfile.excluded_rolls).toBe(1);

    const partyProfile = playProfile(db, campaignId);
    expect(partyProfile.engine.skills).toEqual({ sleight_of_hand: 1, athletics: 1 });
    expect(partyProfile.engine.rolls).toEqual({ attack: 2, save: 1, check: 2 });
    expect(partyProfile.excluded_rolls).toBe(1);
  });

  it('populates engine.effects from real applyEffect logs and legacy effect_start payloads', async () => {
    const vexId = makePc('Vex');
    const stopClicking = resolvePendingRollsImmediately(db);
    try {
      await startEncounter(db, {
        campaign_id: campaignId,
        seed: 11,
        terrain: 'road',
        size: 'small',
        enemies: [{ creature: 'Goblin Warrior' }],
      });
    } finally {
      stopClicking();
    }
    const battle = getBattleState(db, campaignId, false)!;
    const pc = battle.combatants.find((c) => c.character_id === vexId)!;
    const goblin = battle.combatants.find((c) => c.team === 'enemy')!;

    applyEffect(db, {
      campaign_id: campaignId,
      target_id: goblin.id,
      source_id: pc.id,
      name: 'Faerie Fire',
      kind: 'buff',
      tick: 'end',
      ends: 'concentration',
    });

    // Legacy top-level name shape and feature_action / monster log rows.
    const log = db.prepare(
      "INSERT INTO combat_log (encounter_id, actor_id, kind, payload_json, text, ts) VALUES (?, ?, ?, ?, 'x', '2026-01-01')",
    );
    log.run(battle.encounter.id, pc.id, 'effect_start', JSON.stringify({ name: 'Caltrops' }));
    log.run(battle.encounter.id, pc.id, 'feature_action', JSON.stringify({ feature: 'second-wind', action: 'second_wind' }));
    log.run(battle.encounter.id, goblin.id, 'attack', JSON.stringify({ action: 'Scimitar' }));
    log.run(battle.encounter.id, goblin.id, 'effect_start', JSON.stringify({ effect: { name: 'Goblin Poison' } }));

    const vexProfile = playProfile(db, campaignId, vexId);
    expect(vexProfile.engine.effects).toEqual({ 'Faerie Fire': 1, Caltrops: 1 });
    expect(vexProfile.engine.actions).toEqual({ second_wind: 1 });

    // Campaign-wide profile must still exclude monster combatant actions/effects.
    const partyProfile = playProfile(db, campaignId);
    expect(partyProfile.engine.effects).toEqual({ 'Faerie Fire': 1, Caltrops: 1 });
    expect(partyProfile.engine.actions).toEqual({ second_wind: 1 });
  });

  it('classifies spell attacks and short save purposes when roll_type is absent', () => {
    const vexId = makePc('Vex');
    rollAndRecord(db, { campaign_id: campaignId, expr: '1d20+5', purpose: 'Spell attack: Fire Bolt' });
    rollAndRecord(db, { campaign_id: campaignId, expr: '1d20+2', purpose: 'DEX save' });
    rollAndRecord(db, { campaign_id: campaignId, expr: '1d20+2', purpose: 'Concentration save (Bless)' });
    rollAndRecord(db, { campaign_id: campaignId, expr: '1d10', purpose: 'Damage: 1d10 (fire)' });

    const profile = playProfile(db, campaignId, vexId);
    expect(profile.engine.rolls).toEqual({ attack: 1, save: 2, damage: 1 });
  });
});
