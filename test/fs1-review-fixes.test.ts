// FS1a fix round 1: an opportunity attack needs sight of the mover, the move preview names nobody the mover cannot
// perceive, a later part of one blow logs its own amount, the MCP doors queue on the fight's lock, and Eldritch Spear.
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Client, InMemoryTransport } from '@modelcontextprotocol/client';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { act } from '../src/combat/act.js';
import { attachEffect } from '../src/combat/effects.js';
import { damageCombatant, startEncounter, useAction, type EnemySpec } from '../src/combat/engine.js';
import { damageInstance } from '../src/combat/hp.js';
import { FEATURES } from '../src/combat/features/registry.js';
import type { BattleMap } from '../src/combat/map.js';
import { withCombatLock } from '../src/combat/mutex.js';
import { previewMove } from '../src/combat/preview.js';
import { letOpenReactionsGo, openPendingReactions } from '../src/combat/reactions.js';
import { moveWithReactions } from '../src/combat/runner.js';
import { combatSheet } from '../src/combat/sheet.js';
import { spellInfoOf, spellFill } from '../src/combat/spells.js';
import { activeEncounter, getBattleState, getCombatant, listCombatants, saveCombatant, type Combatant } from '../src/combat/state.js';
import { bus, type GameEvent } from '../src/core/bus.js';
import { createCampaign, getCharacterSheet } from '../src/core/campaign.js';
import { createCharacter, grantFeature } from '../src/core/character.js';
import { clausesSchema } from '../src/core/mechanics.js';
import { saveHomebrew } from '../src/core/progression.js';
import { openDb, type Db } from '../src/db/connection.js';
import { createGameServer } from '../src/mcp/server.js';
import { resolvePendingRollsImmediately } from './helpers.js';
import { replyText } from './helpers/reply.js';

process.env.DND_AI_PORTRAITS_DIR ??= mkdtempSync(join(tmpdir(), 'dnd-portraits-fs1-review-fixes-'));

const realRandom = Math.random;
/** A name nothing else in a reply can produce, planted on the creature that must not be named. */
const PLANTED = 'Zorvexquillian';

let db: Db;

beforeEach(() => {
  db = openDb(':memory:');
});

afterEach(() => {
  Math.random = realRandom;
});

const tick = (ms = 5): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

interface Fight {
  campaignId: number;
  encounterId: number;
  pc: number;
  foes: number[];
}

const open = (w = 20, h = 10): BattleMap => ({ w, h, rows: Array.from({ length: h }, () => '.'.repeat(w)), features: [] });

function borg(campaignId: number): void {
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
}

async function openFight(
  enemies: EnemySpec[],
  opts: { driver?: 'chat' | 'window'; pc?: (campaignId: number) => void; before?: (campaignId: number) => void; map?: BattleMap } = {},
): Promise<Fight> {
  const campaignId = createCampaign(db, { name: 'Review fixes', story_shape: 'sandbox', settings: { player_rolls: 'none' } }).campaign_id;
  (opts.pc ?? borg)(campaignId);
  opts.before?.(campaignId);
  const clicking = resolvePendingRollsImmediately(db);
  await startEncounter(db, { campaign_id: campaignId, seed: 5, terrain: 'road', size: 'small', enemies, driver: opts.driver ?? 'window' });
  clicking();
  const encounterId = activeEncounter(db, campaignId)!.id;
  db.prepare('UPDATE encounter SET map_json = ? WHERE id = ?').run(JSON.stringify(opts.map ?? open()), encounterId);
  const all = listCombatants(db, encounterId);
  all.forEach((c, i) => db.prepare('UPDATE combatant SET x = ?, y = 9 WHERE id = ?').run(19 - i, c.id));
  return { campaignId, encounterId, pc: all.find((c) => c.kind === 'pc')!.id, foes: all.filter((c) => c.team === 'enemy').map((c) => c.id) };
}

const place = (id: number, x: number, y: number): void => {
  db.prepare('UPDATE combatant SET x = ?, y = ? WHERE id = ?').run(x, y, id);
};

const get = (f: Fight, id: number): Combatant => getCombatant(db, f.encounterId, id);

/** The initiative order exactly as listed, the turn handed fresh to the first. */
function order(f: Fight, ids: number[]): void {
  ids.forEach((id, i) => db.prepare('UPDATE combatant SET initiative_order = ? WHERE id = ?').run(i, id));
  db.prepare('UPDATE encounter SET turn_index = 0 WHERE id = ?').run(f.encounterId);
  db.prepare('UPDATE combatant SET action_used = 0, bonus_used = 0, reaction_used = 0, movement_left = speed WHERE id = ?').run(ids[0]!);
}

function toughen(id: number, hp = 300): void {
  db.prepare('UPDATE combatant SET hp_max = ?, hp_current = ? WHERE id = ?').run(hp, hp, id);
  db.prepare('UPDATE character SET hp_max = ?, hp_current = ? WHERE id = (SELECT character_id FROM combatant WHERE id = ?)').run(hp, hp, id);
}

/** Hidden by a Hide (the flag and the Invisible it brings), Invisible alone, or hidden by the table. */
type Unseen = 'hidden' | 'invisible' | 'table';

function unseen(id: number, how: Unseen): void {
  if (how === 'table') db.prepare('UPDATE combatant SET visible = 0 WHERE id = ?').run(id);
  if (how === 'hidden') db.prepare(`UPDATE combatant SET flags_json = '{"hidden":true}', conditions_json = '["invisible"]' WHERE id = ?`).run(id);
  if (how === 'invisible') db.prepare(`UPDATE combatant SET conditions_json = '["invisible"]' WHERE id = ?`).run(id);
}

const plant = (id: number): void => {
  db.prepare('UPDATE combatant SET name = ? WHERE id = ?').run(PLANTED, id);
};

interface LogRow {
  kind: string;
  actor_id: number | null;
  target_id: number | null;
  text: string;
  payload_json: string | null;
}

const opportunityBy = (f: Fight, id: number): LogRow[] =>
  (db.prepare('SELECT kind, actor_id, target_id, text, payload_json FROM combat_log WHERE encounter_id = ? ORDER BY id').all(f.encounterId) as LogRow[]).filter(
    (e) => e.kind === 'attack' && e.actor_id === id && JSON.parse(e.payload_json ?? '{}').opportunity_attack === true,
  );

const cardsIn = (campaignId: number): Array<Record<string, unknown>> =>
  db.prepare('SELECT * FROM pending_reaction WHERE campaign_id = ? ORDER BY id').all(campaignId) as Array<Record<string, unknown>>;

/** A window move by the active party member, under the lock as the route takes it. */
const windowMove = (f: Fight, to: { x: number; y: number }) =>
  withCombatLock(f.campaignId, () => act(db, f.campaignId, { kind: 'move', actor_id: f.pc, to }));

/** A foe's runner move that a card may stop: it is given time to raise one, and any card raised is let go. */
async function foeMoves(f: Fight, foe: number, to: { x: number; y: number }): Promise<{ raised: Array<Record<string, unknown>> }> {
  const events: GameEvent[] = [];
  const unsubscribe = bus.subscribe((event) => {
    if (event.kind === 'pending_reaction') events.push(event);
  });
  const run = withCombatLock(f.campaignId, () => moveWithReactions(db, f.campaignId, foe, { to }));
  await Promise.race([run, tick(150)]);
  const raised = [...cardsIn(f.campaignId), ...events.map((e) => ({ text: e.text, payload: e.payload }))];
  letOpenReactionsGo(db, f.campaignId);
  await run;
  unsubscribe();
  return { raised };
}

async function mcp(): Promise<{ call: (name: string, args: Record<string, unknown>) => Promise<string>; close: () => Promise<void> }> {
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: 'test', version: '0.0.0' });
  await Promise.all([createGameServer(db).connect(serverTransport), client.connect(clientTransport)]);
  return {
    call: async (name, args) => replyText(await client.callTool({ name, arguments: args })),
    close: () => client.close(),
  };
}

// --- 1 and 3: an opportunity attack needs sight of the mover ---------------------------

describe('an opportunity attack needs sight of the mover', () => {
  for (const how of ['hidden', 'invisible'] as const) {
    it(`a party member ${how} walks out of a foe's reach in a window-run fight: no attack, no card, the foe keeps its reaction`, async () => {
      const f = await openFight([{ creature: 'Goblin Warrior' }]);
      const [goblin] = f.foes as [number];
      toughen(f.pc);
      place(f.pc, 5, 5);
      place(goblin, 6, 5);
      order(f, [f.pc, goblin]);
      unseen(f.pc, how);
      const moved = await windowMove(f, { x: 2, y: 5 });
      expect(get(f, f.pc)).toMatchObject({ x: 2, y: 5 });
      expect(opportunityBy(f, goblin)).toEqual([]);
      expect(get(f, goblin).reaction_used).toBe(false);
      expect(moved.move?.opportunity_attacks).toBeUndefined();
      expect(cardsIn(f.campaignId)).toEqual([]);
    });
  }

  it('the same walk seen by the foe still draws the attack', async () => {
    const f = await openFight([{ creature: 'Goblin Warrior' }]);
    const [goblin] = f.foes as [number];
    toughen(f.pc);
    place(f.pc, 5, 5);
    place(goblin, 6, 5);
    order(f, [f.pc, goblin]);
    const moved = await windowMove(f, { x: 2, y: 5 });
    expect(opportunityBy(f, goblin).map((e) => e.target_id)).toEqual([f.pc]);
    expect(get(f, goblin).reaction_used).toBe(true);
    expect(moved.move?.opportunity_attacks).toEqual([{ id: goblin, name: get(f, goblin).name }]);
  });

  for (const how of ['hidden', 'invisible', 'table'] as const) {
    it(`a foe ${how === 'table' ? 'the table hides' : how} walks out of Borg's reach: no card is raised and nothing names it`, async () => {
      const f = await openFight([{ creature: 'Goblin Warrior' }]);
      const [goblin] = f.foes as [number];
      toughen(f.pc);
      toughen(goblin);
      place(f.pc, 5, 5);
      place(goblin, 6, 5);
      order(f, [goblin, f.pc]);
      unseen(goblin, how);
      plant(goblin);
      const { raised } = await foeMoves(f, goblin, { x: 10, y: 5 });
      expect(raised).toEqual([]);
      expect(JSON.stringify(cardsIn(f.campaignId))).not.toMatch(new RegExp(PLANTED));
      expect(get(f, goblin)).toMatchObject({ x: 10, y: 5 });
      expect(get(f, f.pc).reaction_used).toBe(false);
    });
  }

  it('a foe Borg sees still raises the card', async () => {
    const f = await openFight([{ creature: 'Goblin Warrior' }]);
    const [goblin] = f.foes as [number];
    toughen(f.pc);
    toughen(goblin);
    place(f.pc, 5, 5);
    place(goblin, 6, 5);
    order(f, [goblin, f.pc]);
    const { raised } = await foeMoves(f, goblin, { x: 10, y: 5 });
    expect(raised.length).toBeGreaterThan(0);
    expect(cardsIn(f.campaignId)[0]).toMatchObject({ trigger_text: `${get(f, goblin).name} is leaving Borg's reach.` });
  });

  it('a monster with Blindsight sees an Invisible mover within its range and still strikes', async () => {
    const f = await openFight([{ creature: 'Goblin Warrior' }]);
    const [goblin] = f.foes as [number];
    const block = get(f, goblin).stat_block!;
    db.prepare('UPDATE combatant SET stat_block_json = ? WHERE id = ?').run(JSON.stringify({ ...block, senses: ['blindsight 10 ft.'] }), goblin);
    toughen(f.pc);
    place(f.pc, 5, 5);
    place(goblin, 6, 5);
    order(f, [f.pc, goblin]);
    unseen(f.pc, 'invisible');
    await windowMove(f, { x: 2, y: 5 });
    expect(opportunityBy(f, goblin).map((e) => e.target_id)).toEqual([f.pc]);
  });

  it('a chat-run move_token for a mover the reactor cannot see names no opportunity attack; one it can see reads as before', async () => {
    const f = await openFight([{ creature: 'Goblin Warrior' }], { driver: 'chat' });
    const [goblin] = f.foes as [number];
    toughen(f.pc);
    toughen(goblin);
    const { call, close } = await mcp();
    try {
      place(f.pc, 5, 5);
      place(goblin, 6, 5);
      order(f, [goblin, f.pc]);
      unseen(goblin, 'invisible');
      const unseenMove = await call('move_token', { campaign_id: f.campaignId, combatant_id: goblin, to: { x: 10, y: 5 } });
      expect(get(f, goblin)).toMatchObject({ x: 10, y: 5 });
      expect(unseenMove).not.toMatch(/opportunity attack|paused for reactions/i);
      expect(unseenMove).not.toMatch(/Leaves the reach/);

      // The party member hidden from the goblin, walked by the DM.
      db.prepare(`UPDATE combatant SET conditions_json = '[]' WHERE id = ?`).run(goblin);
      place(goblin, 6, 5);
      order(f, [f.pc, goblin]);
      unseen(f.pc, 'hidden');
      const hiddenMove = await call('move_token', { campaign_id: f.campaignId, combatant_id: f.pc, to: { x: 2, y: 5 } });
      expect(get(f, f.pc)).toMatchObject({ x: 2, y: 5 });
      expect(hiddenMove).not.toMatch(/opportunity attack|paused for reactions/i);

      db.prepare(`UPDATE combatant SET flags_json = '{}', conditions_json = '[]' WHERE id = ?`).run(f.pc);
      place(f.pc, 5, 5);
      place(goblin, 6, 5);
      order(f, [goblin, f.pc]);
      const seenMove = await call('move_token', { campaign_id: f.campaignId, combatant_id: goblin, to: { x: 10, y: 5 } });
      expect(seenMove).toContain(`- Move paused for reactions from #${f.pc} Borg; remaining target (10,5).`);
      expect(seenMove).toContain(
        `- Borg may take an opportunity attack against ${get(f, goblin).name} as they leave its reach; resolve it with attack {out_of_turn: true, reason: ...} or pass waive_reactions to move_token to let it go, then call move_token again to continue.`,
      );
    } finally {
      await close();
    }
  });

  it('homebrew: a party member made Invisible by a homebrew feature walks away unstruck', async () => {
    const clauses = clausesSchema.parse([{ when: 'action', do: [{ kind: 'condition', name: 'invisible', until: 'end_of_your_next_turn' }] }]);
    const f = await openFight([{ creature: 'Goblin Warrior' }], {
      before: (campaignId) => {
        const entry = saveHomebrew(db, { campaign_id: campaignId, kind: 'feature', name: 'Fade', schema: { name: 'Fade', text: 'Fade', clauses } });
        const pc = db.prepare('SELECT id FROM character WHERE campaign_id = ?').get(campaignId) as { id: number };
        grantFeature(db, { campaign_id: campaignId, character_id: pc.id, name: 'Fade', text: 'Fade', source: 'homebrew', mechanics: { homebrew_id: entry.id } });
      },
    });
    const [goblin] = f.foes as [number];
    toughen(f.pc);
    place(f.pc, 5, 5);
    place(goblin, 6, 5);
    order(f, [f.pc, goblin]);
    const listed = getBattleState(db, f.campaignId, true)!.legal_actions.find((a) => a.label.includes('Fade'));
    expect(listed).toBeDefined();
    await withCombatLock(f.campaignId, () => act(db, f.campaignId, { kind: 'use', actor_id: f.pc, action_name: listed!.id.replace(/^feature:/, '') }));
    expect(get(f, f.pc).conditions).toContain('invisible');
    await windowMove(f, { x: 2, y: 5 });
    expect(get(f, f.pc)).toMatchObject({ x: 2, y: 5 });
    expect(opportunityBy(f, goblin)).toEqual([]);
    expect(get(f, goblin).reaction_used).toBe(false);
  });
});

// --- 2: the move preview names nobody the mover cannot perceive -------------------------

describe('the move preview and the window move name only what the mover perceives', () => {
  for (const how of ['hidden', 'table'] as const) {
    it(`a foe ${how === 'table' ? 'the table hides' : 'hidden'} beside Borg is neither listed nor named, in the preview or the move's reply`, async () => {
      const f = await openFight([{ creature: 'Goblin Warrior' }]);
      const [goblin] = f.foes as [number];
      toughen(f.pc);
      place(f.pc, 5, 5);
      place(goblin, 6, 5);
      order(f, [f.pc, goblin]);
      unseen(goblin, how);
      if (how === 'table') db.prepare(`UPDATE combatant SET flags_json = '{"hidden":true}' WHERE id = ?`).run(goblin);
      plant(goblin);
      const preview = previewMove(db, f.campaignId, f.pc, { x: 2, y: 5 });
      expect(preview).toMatchObject({ reachable: true, provokes: [], stops_at: null });
      expect(JSON.stringify(preview)).not.toMatch(new RegExp(PLANTED));

      const moved = await windowMove(f, { x: 2, y: 5 });
      // The goblin sees Borg and may strike; the reply's own move still names nobody Borg cannot perceive.
      const shown = JSON.stringify(moved.move);
      expect(shown).not.toMatch(new RegExp(PLANTED));
      expect(shown).not.toMatch(new RegExp(`"id":${goblin}\\b`));
    });
  }

  it('the same foe seen is listed as today', async () => {
    const f = await openFight([{ creature: 'Goblin Warrior' }]);
    const [goblin] = f.foes as [number];
    place(f.pc, 5, 5);
    place(goblin, 6, 5);
    order(f, [f.pc, goblin]);
    const preview = previewMove(db, f.campaignId, f.pc, { x: 2, y: 5 });
    expect(preview.provokes).toEqual([{ id: goblin, name: get(f, goblin).name }]);
    expect(preview.stops_at).toEqual({ x: 5, y: 5 });
  });

  it('a frightened mover is refused a step toward a hidden source without its name', async () => {
    const f = await openFight([{ creature: 'Goblin Warrior' }]);
    const [goblin] = f.foes as [number];
    place(f.pc, 5, 5);
    place(goblin, 9, 5);
    order(f, [f.pc, goblin]);
    attachEffect(db, activeEncounter(db, f.campaignId)!, { target_id: f.pc, source_id: goblin, name: 'frightened', kind: 'condition', tick: 'end', ends: 'manual' });
    plant(goblin);
    const seen = previewMove(db, f.campaignId, f.pc, { x: 7, y: 5 });
    expect(seen.why_not).toContain(`frightened of ${PLANTED}`);
    unseen(goblin, 'hidden');
    const hidden = previewMove(db, f.campaignId, f.pc, { x: 7, y: 5 });
    expect(hidden.reachable).toBe(false);
    expect(hidden.why_not).toMatch(/frightened/);
    expect(JSON.stringify(hidden)).not.toMatch(new RegExp(PLANTED));
  });
});

// --- fix round 2: each way of being unseen, alone ----------------------------------------

/** Exactly one way of being unseen and nothing else: the table hides it, a Hide's flag without its Invisible, or Invisible alone. */
type Alone = 'table' | 'hide flag' | 'invisible';
const ALONE: Alone[] = ['table', 'hide flag', 'invisible'];

function unseenAlone(id: number, how: Alone): void {
  db.prepare(
    `UPDATE combatant SET visible = ?, flags_json = ${how === 'hide flag' ? `json_set(COALESCE(flags_json, '{}'), '$.hidden', json('true'))` : `json_remove(COALESCE(flags_json, '{}'), '$.hidden')`}, conditions_json = ? WHERE id = ?`,
  ).run(how === 'table' ? 0 : 1, how === 'invisible' ? '["invisible"]' : '[]', id);
}

/** The same creature seen again: whichever mark it had is lifted. */
function seenAgain(id: number): void {
  db.prepare(`UPDATE combatant SET visible = 1, flags_json = json_remove(COALESCE(flags_json, '{}'), '$.hidden'), conditions_json = '[]' WHERE id = ?`).run(id);
}

/** Which marks a creature carries: [hidden by the table, Hide's flag, Invisible]. */
const marks = (f: Fight, id: number): [boolean, boolean, boolean] => {
  const c = get(f, id);
  return [!c.visible, c.flags.hidden === true, c.conditions.includes('invisible')];
};
const only = (how: Alone): [boolean, boolean, boolean] => [how === 'table', how === 'hide flag', how === 'invisible'];

describe('each way of being unseen, alone, and its opposite', () => {
  for (const how of ALONE) {
    it(`opportunity attack, ${how} alone: Borg walks out of a goblin's reach and draws no attack and no card`, async () => {
      const f = await openFight([{ creature: 'Goblin Warrior' }]);
      const [goblin] = f.foes as [number];
      toughen(f.pc);
      place(f.pc, 5, 5);
      place(goblin, 6, 5);
      order(f, [f.pc, goblin]);
      unseenAlone(f.pc, how);
      expect(marks(f, f.pc)).toEqual(only(how));
      const moved = await windowMove(f, { x: 2, y: 5 });
      expect(get(f, f.pc)).toMatchObject({ x: 2, y: 5 });
      expect(opportunityBy(f, goblin)).toEqual([]);
      expect(get(f, goblin).reaction_used).toBe(false);
      expect(moved.move?.opportunity_attacks).toBeUndefined();
      expect(cardsIn(f.campaignId)).toEqual([]);
    });

    it(`opportunity attack, ${how} lifted: the same walk seen is attacked`, async () => {
      const f = await openFight([{ creature: 'Goblin Warrior' }]);
      const [goblin] = f.foes as [number];
      toughen(f.pc);
      place(f.pc, 5, 5);
      place(goblin, 6, 5);
      order(f, [f.pc, goblin]);
      unseenAlone(f.pc, how);
      seenAgain(f.pc);
      expect(marks(f, f.pc)).toEqual([false, false, false]);
      await windowMove(f, { x: 2, y: 5 });
      expect(opportunityBy(f, goblin).map((e) => e.target_id)).toEqual([f.pc]);
      expect(get(f, goblin).reaction_used).toBe(true);
    });

    it(`move preview, ${how} alone: a goblin beside Borg is not listed in provokes nor named`, async () => {
      const f = await openFight([{ creature: 'Goblin Warrior' }]);
      const [goblin] = f.foes as [number];
      place(f.pc, 5, 5);
      place(goblin, 6, 5);
      order(f, [f.pc, goblin]);
      unseenAlone(goblin, how);
      expect(marks(f, goblin)).toEqual(only(how));
      plant(goblin);
      const preview = previewMove(db, f.campaignId, f.pc, { x: 2, y: 5 });
      expect(preview).toMatchObject({ reachable: true, provokes: [], stops_at: null });
      expect(JSON.stringify(preview)).not.toMatch(new RegExp(PLANTED));
    });

    it(`move preview, ${how} lifted: the same goblin seen is listed`, async () => {
      const f = await openFight([{ creature: 'Goblin Warrior' }]);
      const [goblin] = f.foes as [number];
      place(f.pc, 5, 5);
      place(goblin, 6, 5);
      order(f, [f.pc, goblin]);
      unseenAlone(goblin, how);
      seenAgain(goblin);
      expect(marks(f, goblin)).toEqual([false, false, false]);
      const preview = previewMove(db, f.campaignId, f.pc, { x: 2, y: 5 });
      expect(preview.provokes).toEqual([{ id: goblin, name: get(f, goblin).name }]);
      expect(preview.stops_at).toEqual({ x: 5, y: 5 });
    });
  }
});

// --- fix round 2: a known gap, recorded, not fixed ----------------------------------------

describe("known gap: the window move's reply log still names a hidden foe that strikes as the mover leaves its reach", () => {
  /** A goblin the table hides, who still sees Borg and strikes as Borg walks off; a Hide would end with the strike, the table's mark does not. */
  async function walkPastHiddenStriker(): Promise<{ f: Fight; goblin: number; moved: Awaited<ReturnType<typeof windowMove>> }> {
    const f = await openFight([{ creature: 'Goblin Warrior' }]);
    const [goblin] = f.foes as [number];
    toughen(f.pc);
    place(f.pc, 5, 5);
    place(goblin, 6, 5);
    order(f, [f.pc, goblin]);
    unseenAlone(goblin, 'table');
    plant(goblin);
    const moved = await windowMove(f, { x: 2, y: 5 });
    return { f, goblin, moved };
  }

  it('known gap, pinned today: the goblin strikes, and the reply\'s move field names it nowhere', async () => {
    const { f, goblin, moved } = await walkPastHiddenStriker();
    expect(opportunityBy(f, goblin).map((e) => e.target_id)).toEqual([f.pc]);
    const shown = JSON.stringify(moved.move);
    expect(shown).not.toMatch(new RegExp(PLANTED));
    expect(shown).not.toMatch(new RegExp(`"id":${goblin}\\b`));
  });

  it.skip("known gap, wanted, skipped until a later package takes hidden creatures out of the player's data: the reply's log names no hidden striker", async () => {
    const { moved } = await walkPastHiddenStriker();
    expect(JSON.stringify(moved.log)).not.toMatch(new RegExp(PLANTED));
  });
});

// --- 4: a later part of one blow is logged with its own amount --------------------------

describe('a later part of one hit at 0 hit points', () => {
  it('kills by massive damage and logs each part with its own amount', async () => {
    const f = await openFight([{ creature: 'Goblin Warrior' }], { driver: 'chat' });
    toughen(f.pc, 40);
    const encounter = activeEncounter(db, f.campaignId)!;
    damageCombatant(db, encounter, get(f, f.pc), { amount: 40 });
    expect(get(f, f.pc)).toMatchObject({ hp_current: 0, alive: true });
    const before = (db.prepare("SELECT COALESCE(MAX(id), 0) AS id FROM event WHERE campaign_id = ? AND kind = 'damage'").get(f.campaignId) as { id: number }).id;
    const blow = damageInstance();
    damageCombatant(db, encounter, get(f, f.pc), { amount: 35, type: 'slashing', instance: blow });
    expect(get(f, f.pc).alive).toBe(true);
    damageCombatant(db, encounter, get(f, f.pc), { amount: 8, type: 'fire', instance: blow });
    expect(get(f, f.pc).alive).toBe(false);
    const events = db
      .prepare("SELECT text, payload_json FROM event WHERE campaign_id = ? AND kind = 'damage' AND id > ? ORDER BY id")
      .all(f.campaignId, before) as Array<{ text: string; payload_json: string }>;
    expect(events.map((e) => JSON.parse(e.payload_json).amount)).toEqual([35, 8]);
    expect(events[1]!.text).toMatch(/takes 8 fire damage[^]*and dies/);
  });
});

// --- 5: every MCP door that changes a combatant takes the fight's lock ------------------

interface Door {
  door: string;
  args: (f: Fight, character: number) => Record<string, unknown>;
  setup?: (f: Fight) => void;
  read: (f: Fight) => unknown;
}

const pcRow = (f: Fight): Combatant => get(f, f.pc);
const downPc = (f: Fight): void => {
  toughen(f.pc, 40);
  damageCombatant(db, activeEncounter(db, f.campaignId)!, pcRow(f), { amount: 40 });
};
const armourOf = (f: Fight): string => {
  const sheet = getCharacterSheet(db, f.campaignId, pcRow(f).character_id!)!;
  const worn = (sheet.inventory as Array<{ name: string; equipped?: boolean }>).find((i) => i.equipped && /mail|armor|leather|plate/i.test(i.name));
  return worn!.name;
};

const DOORS: Door[] = [
  { door: 'hp damage', args: (f, c) => ({ tool: 'hp', op: 'damage', character_id: c, amount: 3 }), read: (f) => pcRow(f).hp_current },
  {
    door: 'hp heal',
    setup: (f) => {
      toughen(f.pc, 40);
      db.prepare('UPDATE combatant SET hp_current = 10 WHERE id = ?').run(f.pc);
      db.prepare('UPDATE character SET hp_current = 10 WHERE id = (SELECT character_id FROM combatant WHERE id = ?)').run(f.pc);
    },
    args: (f, c) => ({ tool: 'hp', op: 'heal', character_id: c, amount: 5 }),
    read: (f) => pcRow(f).hp_current,
  },
  { door: 'hp temp', args: (f, c) => ({ tool: 'hp', op: 'temp', character_id: c, amount: 7 }), read: (f) => pcRow(f).temp_hp },
  {
    door: 'condition set by combatant_id',
    args: (f) => ({ tool: 'condition', op: 'set', combatant_id: f.foes[0], condition: 'prone', active: true }),
    read: (f) => get(f, f.foes[0]!).conditions,
  },
  {
    door: 'condition set by character_id in a fight',
    args: (f, c) => ({ tool: 'condition', op: 'set', character_id: c, condition: 'poisoned', active: true }),
    read: (f) => pcRow(f).conditions,
  },
  {
    door: 'condition stabilize by combatant_id',
    setup: (f) => {
      const ally = f.foes[0]!;
      db.prepare("UPDATE combatant SET team = 'party', hp_max = 20, hp_current = 20 WHERE id = ?").run(ally);
      damageCombatant(db, activeEncounter(db, f.campaignId)!, get(f, ally), { amount: 20 });
    },
    args: (f) => ({ tool: 'condition', op: 'stabilize', combatant_id: f.foes[0], source: 'a healer kit' }),
    read: (f) => get(f, f.foes[0]!).flags.stable ?? false,
  },
  {
    door: 'condition stabilize by character_id',
    setup: (f) => {
      downPc(f);
      damageCombatant(db, activeEncounter(db, f.campaignId)!, pcRow(f), { amount: 1 });
    },
    args: (f, c) => ({ tool: 'condition', op: 'stabilize', character_id: c }),
    read: (f) => pcRow(f).death_saves,
  },
  {
    door: 'condition death_save',
    setup: downPc,
    args: (f, c) => ({ tool: 'condition', op: 'death_save', character_id: c }),
    read: (f) => ({ saves: pcRow(f).death_saves, hp: pcRow(f).hp_current }),
  },
  { door: 'condition exhaustion', args: (f, c) => ({ tool: 'condition', op: 'exhaustion', character_id: c, delta: 1 }), read: (f) => pcRow(f).speed },
  {
    door: 'inventory add',
    args: (f, c) => ({ tool: 'inventory', op: 'add', character_id: c, name: 'Shield', equipped: true }),
    read: (f) => pcRow(f).ac,
  },
  {
    door: 'inventory equip',
    args: (f, c) => ({ tool: 'inventory', op: 'equip', character_id: c, name: armourOf(f), equipped: false }),
    read: (f) => pcRow(f).ac,
  },
  {
    door: 'inventory remove',
    args: (f, c) => ({ tool: 'inventory', op: 'remove', character_id: c, name: armourOf(f), force: true }),
    read: (f) => pcRow(f).ac,
  },
  {
    door: 'inventory sell',
    args: (f, c) => ({ tool: 'inventory', op: 'sell', character_id: c, item: armourOf(f), force: true }),
    read: (f) => pcRow(f).ac,
  },
];

describe('every MCP door that changes a combatant queues on the fight lock', () => {
  for (const door of DOORS) {
    it(`${door.door}: waits for a call holding the lock, then applies, and the waiting call's save does not undo it`, async () => {
      Math.random = () => 0.5;
      const f = await openFight([{ creature: 'Goblin Warrior' }], { driver: 'chat' });
      door.setup?.(f);
      const character = pcRow(f).character_id!;
      const before = door.read(f);
      const { tool, ...args } = door.args(f, character);
      const { call, close } = await mcp();
      try {
        let release!: () => void;
        const gate = new Promise<void>((resolve) => (release = resolve));
        // A call waiting at an await (a roll card, a reaction card) with its combatants in memory, saved when it goes on.
        const holder = withCombatLock(f.campaignId, async () => {
          const held = listCombatants(db, f.encounterId);
          await gate;
          for (const one of held) saveCombatant(db, one);
        });
        const reply = call(tool as string, { campaign_id: f.campaignId, ...args });
        await tick(40);
        expect(door.read(f)).toEqual(before);
        release();
        await holder;
        const text = await reply;
        expect(text).not.toMatch(/^Error|isError/);
        expect(door.read(f)).not.toEqual(before);
      } finally {
        await close();
      }
    });
  }

  it('with no fight, each answers at once', async () => {
    const campaignId = createCampaign(db, { name: 'No fight', story_shape: 'sandbox', settings: { player_rolls: 'none' } }).campaign_id;
    borg(campaignId);
    const character = (db.prepare('SELECT id FROM character WHERE campaign_id = ?').get(campaignId) as { id: number }).id;
    const fake = { campaignId, encounterId: 0, pc: 0, foes: [1] } as Fight;
    const { call, close } = await mcp();
    try {
      for (const door of DOORS) {
        const { tool, ...args } = (() => {
          try {
            return door.args(fake, character);
          } catch {
            // The armour lookup reads the fight; out of one the door is asked for a plain Shield.
            return { tool: 'inventory', op: 'equip', character_id: character, name: 'Shield', equipped: true };
          }
        })();
        const answered = await Promise.race([call(tool as string, { campaign_id: campaignId, ...args }).then(() => true), tick(2000).then(() => false)]);
        expect(answered, door.door).toBe(true);
      }
    } finally {
      await close();
    }
  });
});

// --- 6: Eldritch Spear reaches only what it should ---------------------------------------

/** A Warlock at this level holding Eldritch Spear, with Eldritch Blast and Minor Illusion known. */
const spearWarlock =
  (level: number) =>
  (campaignId: number): void => {
    const id = createCharacter(db, {
      campaign_id: campaignId,
      name: 'Vex',
      species: 'Human',
      class: 'Warlock',
      background: 'Acolyte',
      ability_method: 'standard_array',
      abilities: { str: 8, dex: 14, con: 13, int: 10, wis: 12, cha: 15 },
      ability_bonuses: { cha: 2, wis: 1 },
      skill_choices: ['arcana', 'deception', 'insight'],
      cantrips: ['Eldritch Blast', 'Minor Illusion'],
      spells: ['Hex', 'Bane'],
    } as never).character!.id;
    const row = db.prepare('SELECT features_json FROM character WHERE id = ?').get(id) as { features_json: string };
    const features = JSON.parse(row.features_json) as Array<{ name: string; mechanics?: Record<string, unknown> }>;
    const invocations = features.find((one) => one.name === 'Eldritch Invocations')!;
    invocations.mechanics = { ...(invocations.mechanics ?? {}), options: ['Eldritch Spear'] };
    db.prepare('UPDATE character SET level = ?, features_json = ? WHERE id = ?').run(level, JSON.stringify(features), id);
  };

describe('Eldritch Spear', () => {
  it('extends a damaging Warlock cantrip by 30 ft a Warlock level and leaves a harmless one at its own reach', async () => {
    Math.random = () => 0.5;
    const f = await openFight([{ creature: 'Goblin Warrior' }, { creature: 'Goblin Warrior' }], { pc: spearWarlock(11), map: open(100, 10) });
    const [far, near] = f.foes as [number, number];
    toughen(far);
    place(f.pc, 2, 5);
    place(far, 82, 5);
    place(near, 10, 4);
    order(f, [f.pc, far, near]);
    const state = getBattleState(db, f.campaignId, true)!;
    const needsOf = (id: string) => state.legal_actions.find((a) => a.id === id)!.needs!;
    const blast = needsOf('cast:Eldritch Blast');
    expect(JSON.stringify(blast.fields)).toContain(String(far));
    const illusion = needsOf('cast:Minor Illusion');
    const point = illusion.fields.find((one) => one.kind === 'point') as { range_ft: number | null } | undefined;
    expect(point?.range_ft).toBe(30);

    // 400 ft is within 120 + 330.
    const cast = await useAction(db, { campaign_id: f.campaignId, actor_id: f.pc, action_name: 'Eldritch Blast', spell: 'Eldritch Blast', target_id: far });
    expect(cast.log.some((e) => e.kind === 'spell_attack' || e.kind === 'attack' || /Eldritch Blast/.test(e.text))).toBe(true);
    order(f, [f.pc, far, near]);
    await expect(
      useAction(db, { campaign_id: f.campaignId, actor_id: f.pc, action_name: 'Minor Illusion', spell: 'Minor Illusion', point: { x: 22, y: 5 } }),
    ).rejects.toThrow(/reaches 30 ft/);
  });

  it('counts Warlock levels, not character levels', async () => {
    const f = await openFight([{ creature: 'Goblin Warrior' }], { pc: spearWarlock(11) });
    const sheet = combatSheet(db, pcRow(f).character_id!);
    const handler = FEATURES['warlock-eldritch-invocations']!;
    const blast = spellInfoOf(spellFill('Eldritch Blast', sheet)!);
    const reach = (one: typeof sheet) =>
      (handler.beforeCast!({ sheet: one, actor: pcRow(f), spell: blast } as never) as Array<{ least_ft?: number }>)[0]?.least_ft ?? null;
    expect(reach(sheet)).toBe(120 + 30 * 11);
    // The engine has no multiclassing: a sheet of another class holding the invocation has no Warlock levels to count.
    expect(reach({ ...sheet, class_index: 'fighter' })).toBe(null);
  });
});
