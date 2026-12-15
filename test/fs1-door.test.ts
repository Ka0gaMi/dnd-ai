// FS1a package 15: follow-ups at the window's door - cards that wait, exact moves, one turn test, heavy weapons
// in the aim preview, an offer that names its holder, a later reach still asked about, and monsters' dice.
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Client, InMemoryTransport } from '@modelcontextprotocol/client';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { sweepDone } from '../src/combat/act.js';
import { advanceTurn, attack, startEncounter, useAction, damageCombatant, type EnemySpec } from '../src/combat/engine.js';
import type { BattleMap } from '../src/combat/map.js';
import { letOpenReactionsGo, openPendingReactions, type PendingReaction } from '../src/combat/reactions.js';
import { activeEncounter, listCombatants, type Combatant } from '../src/combat/state.js';
import { createCampaign, getCharacterSheet } from '../src/core/campaign.js';
import { addItem, awardXp, createCharacter, createCompanion, levelUp, levelUpOptions, type CreateCharacterInput, type LevelUpChoices } from '../src/core/character.js';
import { clausesSchema } from '../src/core/mechanics.js';
import { playProfile } from '../src/core/progression.js';
import { getPendingRoll, openPendingRolls, rollForTool, type PendingRollRow } from '../src/core/rolls.js';
import { XP_THRESHOLDS, type Ability } from '../src/core/rules.js';
import { type CampaignSettings } from '../src/core/settings.js';
import { openDb, type Db } from '../src/db/connection.js';
import { createGameServer } from '../src/mcp/server.js';
import { classLevelRow, findClass, findSpecies, skillChoiceGroups, spellsForClass } from '../src/srd/lookup.js';
import { startHttpServer } from '../src/transport/http.js';
import { resolvePendingRollsImmediately } from './helpers.js';
import { replyText } from './helpers/reply.js';

process.env.DND_AI_PORTRAITS_DIR ??= mkdtempSync(join(tmpdir(), 'dnd-portraits-fs1-door-'));

const SECRET = 'fs1doorsecret0123456789abcdef012';
const NAT_1 = 0;
const realRandom = Math.random;

let db: Db;
let base: string;
let stop: () => Promise<void>;
const opened: number[] = [];

beforeEach(async () => {
  db = openDb(':memory:');
  const started = await startHttpServer(db, { port: 0, secret: SECRET });
  base = `http://127.0.0.1:${started.port}`;
  stop = started.close;
});

const tick = (ms = 5): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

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

async function getJson(path: string): Promise<Reply> {
  const res = await fetch(`${base}${path}`);
  return { status: res.status, body: JSON.parse(await res.text()) };
}

/** Lets every card and roll a test left open go, until the campaign's sweep has finished. */
async function drain(campaignId: number): Promise<void> {
  db.prepare('UPDATE encounter SET auto_party = 0 WHERE campaign_id = ?').run(campaignId);
  for (let tries = 0; tries < 2000; tries += 1) {
    letOpenReactionsGo(db, campaignId);
    for (const row of openPendingRolls(db, campaignId)) await post(`/api/rolls/${row.id}/resolve`);
    const done = await Promise.race([sweepDone(campaignId).then(() => true), tick(5).then(() => false)]);
    if (done) return;
  }
  throw new Error('The sweep never finished.');
}

afterEach(async () => {
  for (const campaignId of opened.splice(0)) await drain(campaignId);
  Math.random = realRandom;
  await stop();
});

interface Fight {
  campaignId: number;
  encounterId: number;
  pc: number;
  mate: (name: string) => number;
  foe: (name: string) => number;
}

const OPEN: BattleMap = { w: 20, h: 10, rows: Array.from({ length: 10 }, () => '.'.repeat(20)), features: [] };

type Mate = string | { name: string; creature: string };

/** A Fighter with these ability scores; the default is Borg, strong enough for a greatsword. */
const fighter =
  (abilities: Record<Ability, number> = { str: 15, dex: 10, con: 14, int: 8, wis: 12, cha: 13 }, bonuses: Partial<Record<Ability, number>> = { str: 2, con: 1 }, gear?: string[]) =>
  (campaignId: number): void => {
    const id = createCharacter(db, {
      campaign_id: campaignId,
      name: 'Borg',
      species: 'Dwarf',
      class: 'Fighter',
      background: 'Soldier',
      ability_method: 'manual',
      abilities,
      ability_bonuses: bonuses,
      skill_choices: ['athletics', 'perception'],
    } as CreateCharacterInput).character!.id;
    if (gear) {
      db.prepare('UPDATE character SET inventory_json = ? WHERE id = ?').run(
        JSON.stringify(gear.map((item) => ({ name: item, qty: item.endsWith('Bolts') || item.endsWith('Arrows') ? 20 : 1, equipped: true }))),
        id,
      );
    }
  };

async function openFight(
  enemies: EnemySpec[],
  opts: { pc?: (campaignId: number) => void; mates?: Mate[]; settings?: Partial<CampaignSettings>; driver?: 'chat' | 'window'; map?: BattleMap } = {},
): Promise<Fight> {
  const campaignId = createCampaign(db, { name: 'Door', story_shape: 'sandbox', settings: opts.settings ?? { player_rolls: 'none' } }).campaign_id;
  opened.push(campaignId);
  (opts.pc ?? fighter())(campaignId);
  for (const mate of opts.mates ?? []) {
    if (typeof mate === 'string') {
      createCompanion(db, {
        campaign_id: campaignId,
        name: mate,
        source: { class: 'Cleric', species: 'Human', background: 'Acolyte', cantrips: ['Sacred Flame', 'Guidance', 'Thaumaturgy'] },
      });
    } else {
      createCompanion(db, { campaign_id: campaignId, name: mate.name, source: { creature: mate.creature } });
    }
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
    mate: (name) => all.find((c) => c.kind === 'companion' && c.name === name)!.id,
    foe: (name) => all.find((c) => c.team === 'enemy' && c.stat_block?.name === name)!.id,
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

interface LogRow {
  id: number;
  kind: string;
  actor_id: number | null;
  target_id: number | null;
  text: string;
  payload_json: string | null;
}

const logSince = (f: Fight, after: number): LogRow[] =>
  db
    .prepare('SELECT id, kind, actor_id, target_id, text, payload_json FROM combat_log WHERE encounter_id = ? AND id > ? ORDER BY id')
    .all(f.encounterId, after) as LogRow[];

const lastLogId = (f: Fight): number =>
  (db.prepare('SELECT COALESCE(MAX(id), 0) AS id FROM combat_log WHERE encounter_id = ?').get(f.encounterId) as { id: number }).id;

const opportunityBy = (f: Fight, after: number, id: number): LogRow[] =>
  logSince(f, after).filter((e) => e.kind === 'attack' && e.actor_id === id && JSON.parse(e.payload_json ?? '{}').opportunity_attack === true);

/** Every cell a move was held at the edge of a reach since this log line, once per hold. */
const holds = (f: Fight, after: number, moverId: number): string[] =>
  logSince(f, after)
    .filter((e) => e.kind === 'move' && e.actor_id === moverId)
    .map((e) => JSON.parse(e.payload_json ?? '{}') as { from: { x: number; y: number }; to: { x: number; y: number }; paused_for?: number[] })
    .filter((p) => p.paused_for && p.from.x === p.to.x && p.from.y === p.to.y)
    .map((p) => `${p.from.x},${p.from.y}`);

const act = (f: Fight, body: unknown): Promise<Reply> => post(`/api/campaigns/${f.campaignId}/combat/act`, body);
const answer = (card: PendingReaction, choice: string): Promise<Reply> => post(`/api/reactions/${card.id}/answer`, { choice });
const previewMove = (f: Fight, actor: number, x: number, y: number): Promise<Reply> =>
  getJson(`/api/campaigns/${f.campaignId}/combat/preview/move?actor=${actor}&x=${x}&y=${y}`);
const previewAttack = (f: Fight, actor: number, target: number, action: string): Promise<Reply> =>
  getJson(`/api/campaigns/${f.campaignId}/combat/preview/attack?actor=${actor}&target=${target}&action=${encodeURIComponent(action)}`);

async function nextCard(f: Fight, after = 0): Promise<PendingReaction> {
  for (let tries = 0; tries < 600; tries += 1) {
    const open = (await getJson(`/api/campaigns/${f.campaignId}/reactions`)).body as PendingReaction[];
    const fresh = open.filter((c) => c.id > after);
    if (fresh.length > 0) return fresh[0]!;
    await tick();
  }
  throw new Error('No reaction card was raised.');
}

async function nextAsk(campaignId: number): Promise<PendingRollRow & { timeout_s: number | null }> {
  for (let tries = 0; tries < 600; tries += 1) {
    const open = openPendingRolls(db, campaignId);
    if (open.length > 0) return open[0]!;
    await tick();
  }
  throw new Error('The engine never asked the player to roll.');
}

/** Waits for the sweep, failing at once if it stops on a card instead. */
async function settles(f: Fight): Promise<void> {
  for (let tries = 0; tries < 2000; tries += 1) {
    const open = openPendingReactions(db, f.campaignId);
    if (open.length > 0) throw new Error(`A card was raised: ${open[0]!.trigger}`);
    const done = await Promise.race([sweepDone(f.campaignId).then(() => true), tick(5).then(() => false)]);
    if (done) return;
  }
  throw new Error('The sweep never finished.');
}

/** Everything a refused move must leave as it was: combatants, the log and the undo stack. */
function fingerprint(f: Fight): unknown {
  return {
    combatants: db.prepare('SELECT * FROM combatant WHERE encounter_id = ? ORDER BY id').all(f.encounterId),
    log: db.prepare('SELECT id FROM combat_log WHERE encounter_id = ? ORDER BY id').all(f.encounterId),
    undo: db.prepare('SELECT id, tool FROM combat_undo WHERE encounter_id = ? ORDER BY id').all(f.encounterId),
  };
}

async function mcpClient(): Promise<{ call: (name: string, args: Record<string, unknown>) => Promise<string>; close: () => Promise<void> }> {
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: 'test', version: '0.0.0' });
  await Promise.all([createGameServer(db).connect(serverTransport), client.connect(clientTransport)]);
  return {
    call: async (name, args) => replyText(await client.callTool({ name, arguments: args })),
    close: () => client.close(),
  };
}

// --- 1. cards wait in a fight the window runs ----------------------------------------

const PLAYER_ROLLS: Partial<CampaignSettings> = { roll_mode: 'player', player_rolls: 'd20_only', roll_timeout_s: 1 };

describe('a roll card in a fight the window runs', () => {
  it('waits past the timeout until the player answers, and says it has no time limit', async () => {
    Math.random = () => NAT_1;
    const f = await openFight([{ creature: 'Goblin Warrior' }], { settings: PLAYER_ROLLS });
    const goblin = f.foe('Goblin Warrior');
    toughen(f.pc);
    toughen(goblin);
    place(f.pc, 5, 5);
    place(goblin, 6, 5);
    order(f, [f.pc, goblin]);

    let finished = false;
    const swing = act(f, { kind: 'attack', actor_id: f.pc, target_id: goblin, action_name: 'Greatsword' }).then((r) => {
      finished = true;
      return r;
    });
    const ask = await nextAsk(f.campaignId);
    await tick(1600);
    expect(getPendingRoll(db, ask.id)?.resolved_at).toBeNull();
    expect(finished).toBe(false);
    // The player's copy says so, on the card and in the window's list.
    expect(openPendingRolls(db, f.campaignId).find((row) => row.id === ask.id)?.timeout_s).toBeNull();
    const listed = (await getJson(`/api/campaigns/${f.campaignId}/pending-rolls`)).body as Array<{ id: number; timeout_s: number | null }>;
    expect(listed.find((row) => row.id === ask.id)?.timeout_s).toBeNull();

    expect((await post(`/api/rolls/${ask.id}/resolve`)).status).toBe(200);
    const swung = await swing;
    expect(swung.status).toBe(200);
    expect(getPendingRoll(db, ask.id)?.source).toBe('player');
  });

  it('still auto-rolls at the timeout in a chat-run fight, and outside any fight', async () => {
    Math.random = () => NAT_1;
    const f = await openFight([{ creature: 'Goblin Warrior' }], { settings: PLAYER_ROLLS, driver: 'chat' });
    const goblin = f.foe('Goblin Warrior');
    toughen(f.pc);
    toughen(goblin);
    place(f.pc, 5, 5);
    place(goblin, 6, 5);
    order(f, [f.pc, goblin]);

    const started = Date.now();
    const swing = attack(db, { campaign_id: f.campaignId, attacker_id: f.pc, target_id: goblin, action_name: 'Greatsword' });
    const ask = await nextAsk(f.campaignId);
    expect(ask.timeout_s).toBe(1);
    await swing;
    expect(Date.now() - started).toBeGreaterThanOrEqual(900);
    expect(getPendingRoll(db, ask.id)?.source).toBe('auto');

    // A free-standing roll keeps its timer whoever runs the fight.
    const free = await openFight([{ creature: 'Goblin Warrior' }], { settings: PLAYER_ROLLS });
    const rolling = rollForTool(db, { campaign_id: free.campaignId, expr: '1d20', purpose: 'Perception check', roller: 'player', roll_type: 'check' });
    const loose = await nextAsk(free.campaignId);
    expect(loose.timeout_s).toBe(1);
    await rolling;
    expect(getPendingRoll(db, loose.id)?.source).toBe('auto');
  });
});

// --- 2. a window move goes where it was asked or not at all ---------------------------

const ONE_WALL: BattleMap = { w: 20, h: 10, rows: Array.from({ length: 10 }, (_, y) => (y === 2 ? '...#' + '.'.repeat(16) : '.'.repeat(20))), features: [] };

describe("a window move to one cell", () => {
  it('is refused at no cost with the preview`s sentence when too far, walled or taken, and goes to a reachable cell', async () => {
    const f = await openFight([{ creature: 'Goblin Warrior' }], { map: ONE_WALL });
    const goblin = f.foe('Goblin Warrior');
    toughen(goblin);
    place(f.pc, 3, 5);
    place(goblin, 8, 8);
    order(f, [f.pc, goblin]);

    for (const [x, y, why] of [
      [18, 5, /too far/],
      [3, 2, /blocked or taken/],
      [8, 8, /blocked or taken/],
    ] as const) {
      const preview = await previewMove(f, f.pc, x, y);
      expect(preview.body.reachable).toBe(false);
      expect(preview.body.why_not).toMatch(why);
      const before = fingerprint(f);
      const moved = await act(f, { kind: 'move', actor_id: f.pc, to: { x, y } });
      expect(moved.status).toBe(409);
      expect(moved.body.error).toBe(preview.body.why_not);
      expect(fingerprint(f)).toEqual(before);
    }

    const moved = await act(f, { kind: 'move', actor_id: f.pc, to: { x: 3, y: 7 } });
    expect(moved.status).toBe(200);
    expect(moved.body.move).toMatchObject({ position: { x: 3, y: 7 }, reached_target: true });
    expect(get(f, f.pc)).toMatchObject({ x: 3, y: 7 });
  });

  it('leaves a DM`s move_token toward an unreachable cell walking as near as it can', async () => {
    const f = await openFight([{ creature: 'Goblin Warrior' }], { driver: 'chat' });
    const goblin = f.foe('Goblin Warrior');
    place(f.pc, 3, 5);
    place(goblin, 8, 8);
    order(f, [f.pc, goblin]);
    const mcp = await mcpClient();
    const text = await mcp.call('move_token', { campaign_id: f.campaignId, combatant_id: f.pc, to: { x: 18, y: 5 } });
    await mcp.close();
    expect(text).toMatch(/Borg moves to/);
    expect(get(f, f.pc).x).toBeGreaterThan(3);
    expect(get(f, f.pc).x).toBeLessThan(18);
  });
});

// --- 3. one test of "may the window act now" -----------------------------------------

describe('the preview and the act route', () => {
  it('give the same text and status for every refusal of the turn', async () => {
    const f = await openFight([{ creature: 'Goblin Warrior' }], { mates: ['Sella'] });
    const goblin = f.foe('Goblin Warrior');
    const sella = f.mate('Sella');
    order(f, [f.pc, goblin, sella]);
    const same = async (campaignId: number, actor: number): Promise<void> => {
      const preview = await getJson(`/api/campaigns/${campaignId}/combat/preview/move?actor=${actor}&x=1&y=1`);
      const acted = await post(`/api/campaigns/${campaignId}/combat/act`, { kind: 'move', actor_id: actor, to: { x: 1, y: 1 } });
      expect(preview.status).toBeGreaterThanOrEqual(400);
      expect({ status: acted.status, error: acted.body.error }).toEqual({ status: preview.status, error: preview.body.error });
    };
    await same(f.campaignId, sella);
    await same(f.campaignId, goblin);
    await same(f.campaignId, 99999);
    const chat = await openFight([{ creature: 'Goblin Warrior' }], { driver: 'chat' });
    await same(chat.campaignId, chat.pc);
    const none = createCampaign(db, { name: 'Quiet', story_shape: 'sandbox' }).campaign_id;
    await same(none, 1);
  });

  it('has one copy of the refusals, in act.ts', () => {
    const preview = readFileSync(new URL('../src/combat/preview.ts', import.meta.url), 'utf8');
    expect(preview).not.toMatch(/Pick one of your party from the board|is not in your party|Start one first|run from the chat/);
  });
});

// --- 4. the aim preview knows about heavy weapons ------------------------------------

const WEAK = { str: 8, dex: 10, con: 14, int: 10, wis: 12, cha: 13 };
const CLUMSY = { str: 14, dex: 8, con: 14, int: 10, wis: 12, cha: 10 };

describe('a heavy weapon in the aim preview', () => {
  it('shows Disadvantage for a weak wielder, with the reason the real attack logs', async () => {
    Math.random = () => NAT_1;
    const f = await openFight([{ creature: 'Goblin Warrior' }], { pc: fighter(WEAK, { con: 2, dex: 1 }, ['Greatsword']) });
    const goblin = f.foe('Goblin Warrior');
    toughen(goblin);
    place(f.pc, 5, 5);
    place(goblin, 6, 5);
    order(f, [f.pc, goblin]);
    const aim = await previewAttack(f, f.pc, goblin, 'Greatsword');
    expect(aim.status).toBe(200);
    expect(aim.body.advantage).toBe('disadvantage');
    const reason = 'Greatsword is heavy and Borg has STR 8';
    expect(aim.body.reasons.some((r: string) => r.includes(reason))).toBe(true);
    const swung = await act(f, { kind: 'attack', actor_id: f.pc, target_id: goblin, action_name: 'Greatsword' });
    expect(swung.status).toBe(200);
    expect(JSON.stringify(swung.body.log)).toContain(reason);
  });

  it('shows it for a heavy ranged weapon and a low Dexterity, and none for a wielder with 13 or more', async () => {
    const f = await openFight([{ creature: 'Goblin Warrior' }], { pc: fighter(CLUMSY, { con: 2, str: 1 }, ['Heavy Crossbow', 'Crossbow Bolts']) });
    const goblin = f.foe('Goblin Warrior');
    toughen(goblin);
    place(f.pc, 3, 5);
    place(goblin, 9, 5);
    order(f, [f.pc, goblin]);
    const aim = await previewAttack(f, f.pc, goblin, 'Heavy Crossbow');
    expect(aim.status).toBe(200);
    expect(aim.body.advantage).toBe('disadvantage');
    expect(aim.body.reasons).toContain('Heavy Crossbow is heavy and Borg has DEX 8');

    const strong = await openFight([{ creature: 'Goblin Warrior' }], { pc: fighter(undefined, undefined, ['Greatsword']) });
    const other = strong.foe('Goblin Warrior');
    place(strong.pc, 5, 5);
    place(other, 6, 5);
    order(strong, [strong.pc, other]);
    const fine = await previewAttack(strong, strong.pc, other, 'Greatsword');
    expect(fine.body.advantage).toBe('none');
    expect(fine.body.reasons.join(' ')).not.toMatch(/heavy/);
  });

  it('shows it for a homebrew weapon built on a heavy base', async () => {
    const f = await openFight([{ creature: 'Goblin Warrior' }], { pc: fighter(WEAK, { con: 2, dex: 1 }, []) });
    const goblin = f.foe('Goblin Warrior');
    place(f.pc, 5, 5);
    place(goblin, 6, 5);
    order(f, [f.pc, goblin]);
    addItem(db, {
      campaign_id: f.campaignId,
      character_id: get(f, f.pc).character_id!,
      name: 'Cinderbrand',
      equipped: true,
      magic: {
        rarity: 'uncommon',
        attunement: false,
        base: 'Greatsword',
        mechanics: {
          clauses: clausesSchema.parse([
            { when: 'hit', if: { weapon: { melee: true } }, do: [{ kind: 'extra_damage', dice: '1d4', type: 'fire' }], uses: 'once_per_turn' },
          ]),
        },
      },
    });
    const aim = await previewAttack(f, f.pc, goblin, 'Cinderbrand');
    expect(aim.status).toBe(200);
    expect(aim.body.advantage).toBe('disadvantage');
    expect(aim.body.reasons).toContain('Cinderbrand is heavy and Borg has STR 8');
  });
});

// --- 5. a reaction offer says whose it is ---------------------------------------------

const ABILITIES = { str: 15, dex: 14, con: 13, int: 8, wis: 12, cha: 10 };

function skillPicks(cls: string): string[] {
  const picks: string[] = [];
  for (const group of skillChoiceGroups(findClass(cls), findSpecies('Human'))) {
    let taken = 0;
    for (const option of group.from) {
      if (taken >= group.choose) break;
      if (picks.includes(option)) continue;
      picks.push(option);
      taken += 1;
    }
  }
  return picks;
}

function climbTo(campaignId: number, characterId: number, level: number, subclass: string): void {
  const sheet = () => getCharacterSheet(db, campaignId, characterId)!;
  awardXp(db, { campaign_id: campaignId, character_id: characterId, amount: XP_THRESHOLDS[level - 1]! });
  while ((sheet().level as number) < level) {
    const options = levelUpOptions(db, campaignId, characterId) as {
      subclass_choice?: unknown;
      feature_choices?: Array<{ feature: string; choose: number; from: string[] }>;
      spellcasting?: { cantrip_options: string[]; cantrips_to_add: number; spell_options: Record<string, string[]>; spells_to_add: number };
    };
    const choices: LevelUpChoices = { hp: 'average' };
    if (options.subclass_choice) choices.subclass = subclass;
    if (options.feature_choices) {
      choices.feature_options = Object.fromEntries(options.feature_choices.map((spec) => [spec.feature, spec.from.slice(0, spec.choose)]));
    }
    if (options.spellcasting) {
      const spells = sheet().spells as { cantrips: string[]; known: string[] };
      choices.cantrips = options.spellcasting.cantrip_options.filter((name) => !spells.cantrips.includes(name)).slice(0, options.spellcasting.cantrips_to_add);
      choices.spells = Object.values(options.spellcasting.spell_options)
        .flat()
        .filter((name) => !spells.known.includes(name))
        .slice(0, options.spellcasting.spells_to_add);
    }
    levelUp(db, { campaign_id: campaignId, character_id: characterId, choices });
  }
}

/** Lyra, a College of Lore bard of level 3 with a rapier. */
function lyra(campaignId: number): void {
  const data = findClass('bard');
  const casting = classLevelRow(data.index, 1).spellcasting;
  const id = createCharacter(db, {
    campaign_id: campaignId,
    name: 'Lyra',
    class: 'bard',
    species: 'Human',
    background: 'Soldier',
    ability_method: 'manual',
    abilities: ABILITIES,
    ability_bonuses: { str: 2, con: 1 },
    skill_choices: skillPicks('bard'),
    cantrips: spellsForClass(data.index, 0).slice(0, casting?.cantrips_known ?? 0),
    spells: spellsForClass(data.index, 1).slice(0, casting?.prepared_spells ?? 0),
  } as CreateCharacterInput).character!.id;
  climbTo(campaignId, id, 3, 'College of Lore');
  db.prepare('UPDATE character SET inventory_json = ? WHERE id = ?').run(JSON.stringify([{ name: 'Rapier', qty: 1, equipped: true }]), id);
}

const WALLED: BattleMap = { w: 20, h: 10, rows: Array.from({ length: 10 }, () => '...#' + '.'.repeat(16)), features: [] };

describe('a Cutting Words offer', () => {
  it('names the bard who holds it and puts the card in front of the bard when a foe attacks another party member', async () => {
    Math.random = () => NAT_1;
    const f = await openFight([{ creature: 'Goblin Warrior' }], { pc: lyra, mates: ['Sella', 'Tam'], map: WALLED });
    const goblin = f.foe('Goblin Warrior');
    const [sella, tam] = [f.mate('Sella'), f.mate('Tam')];
    toughen(f.pc);
    toughen(sella);
    toughen(goblin);
    // Lyra watches from behind the wall, so the goblin can only go for Sella.
    place(f.pc, 2, 5);
    place(sella, 5, 5);
    place(goblin, 6, 5);
    place(tam, 1, 1);
    order(f, [f.pc, goblin, tam, sella]);

    expect((await act(f, { kind: 'end_turn', actor_id: f.pc })).status).toBe(200);
    const card = await nextCard(f);
    expect(card).toMatchObject({ kind: 'class_reaction', reactor_id: f.pc, trigger_id: goblin });
    expect(card.trigger).toBe('Goblin Warrior has just attacked Sella, close enough for Lyra to answer.');
    expect(card.options.map((o) => o.id)).toEqual(['cutting_words', 'pass']);
    expect((await answer(card, 'pass')).status).toBe(200);
    await settles(f);

    expect(readFileSync(new URL('../src/combat/reactions.ts', import.meta.url), 'utf8')).not.toMatch(/actor_id: \(/);
  });

  it('carries its holder on the engine`s offer, and the DM`s reply in a chat-run fight is unchanged', async () => {
    Math.random = () => NAT_1;
    const f = await openFight([{ creature: 'Goblin Warrior' }], { pc: lyra, mates: ['Sella'], driver: 'chat' });
    const goblin = f.foe('Goblin Warrior');
    const sella = f.mate('Sella');
    toughen(f.pc);
    toughen(sella);
    toughen(goblin);
    place(f.pc, 6, 2);
    place(sella, 5, 5);
    place(goblin, 6, 5);
    order(f, [goblin, f.pc, sella]);
    const swung = (await attack(db, { campaign_id: f.campaignId, attacker_id: goblin, target_id: sella, action_name: 'Scimitar' })) as {
      reactions_available?: Array<{ action: string; holder_id?: number }>;
    };
    expect(swung.reactions_available?.find((o) => o.action === 'cutting_words')?.holder_id).toBe(f.pc);

    db.prepare('UPDATE combatant SET action_used = 0 WHERE id = ?').run(goblin);
    const mcp = await mcpClient();
    const text = await mcp.call('attack', { campaign_id: f.campaignId, attacker_id: goblin, target_id: sella, action_name: 'Scimitar' });
    await mcp.close();
    expect(text).toContain(
      `- Cutting Words: Lyra may spend their reaction and a use of Bardic Inspiration to take a d6 off Goblin Warrior's next attack roll: use_action {actor_id: ${f.pc}, action_name: "cutting_words", out_of_turn: true, reason: "Cutting Words"}.`,
    );
    expect(text).not.toContain('holder');
  });
});

// --- 6. a later reach in the same move is still asked about --------------------------

describe('a move that leaves one reach after another', () => {
  it('asks the second party member after the first lets the foe go, and never holds twice at one edge', async () => {
    Math.random = () => NAT_1;
    const f = await openFight([{ creature: 'Ghoul' }], { mates: ['Sella', 'Tam'] });
    const ghoul = f.foe('Ghoul');
    const [sella, tam] = [f.mate('Sella'), f.mate('Tam')];
    toughen(f.pc);
    toughen(sella);
    toughen(ghoul);
    place(f.pc, 5, 5);
    place(ghoul, 6, 5);
    place(sella, 9, 5);
    place(tam, 12, 5);
    damageCombatant(db, activeEncounter(db, f.campaignId)!, get(f, tam), { amount: get(f, tam).hp_current });
    order(f, [f.pc, ghoul, sella, tam]);
    const from = lastLogId(f);

    expect((await act(f, { kind: 'end_turn', actor_id: f.pc })).status).toBe(200);
    const first = await nextCard(f);
    expect(first).toMatchObject({ kind: 'opportunity_attack', reactor_id: f.pc, trigger_id: ghoul });
    expect((await answer(first, 'pass')).status).toBe(200);
    const second = await nextCard(f, first.id);
    expect(second).toMatchObject({ kind: 'opportunity_attack', reactor_id: sella, trigger_id: ghoul, trigger: "Ghoul is leaving Sella's reach." });
    expect((await answer(second, 'pass')).status).toBe(200);
    await settles(f);

    const held = holds(f, from, ghoul);
    expect(new Set(held).size).toBe(held.length);
    expect(get(f, ghoul).x).toBeGreaterThanOrEqual(10);
  });

  it('lets the second foe strike a party member`s move after the first let it go', async () => {
    Math.random = () => NAT_1;
    const f = await openFight([{ creature: 'Seahorse' }, { creature: 'Goblin Warrior' }]);
    const [seahorse, goblin] = [f.foe('Seahorse'), f.foe('Goblin Warrior')];
    toughen(f.pc);
    toughen(seahorse);
    toughen(goblin);
    place(f.pc, 5, 5);
    place(seahorse, 4, 5);
    place(goblin, 9, 5);
    order(f, [f.pc, seahorse, goblin]);
    const target = { x: 5 + get(f, f.pc).movement_left / 5, y: 5 };
    const preview = await previewMove(f, f.pc, target.x, target.y);
    expect(preview.body).toMatchObject({ reachable: true });
    expect(preview.body.provokes.map((p: { id: number }) => p.id)).toEqual([seahorse, goblin]);
    const from = lastLogId(f);

    const moved = await act(f, { kind: 'move', actor_id: f.pc, to: target });
    expect(moved.status).toBe(200);
    expect(moved.body.move).toMatchObject({ position: target, reached_target: true, opportunity_attacks: [{ id: goblin }] });
    expect(opportunityBy(f, from, goblin).map((e) => e.target_id)).toEqual([f.pc]);
    expect(opportunityBy(f, from, seahorse)).toEqual([]);
    const held = holds(f, from, f.pc);
    expect(new Set(held).size).toBe(held.length);
  });
});

// --- 7. monsters' dice stay out of the player's play profile ---------------------------

describe('the play profile after a fight', () => {
  it('counts only the player character`s own rolls for them, and a companion`s for the companion', async () => {
    Math.random = () => NAT_1;
    const f = await openFight([{ creature: 'Goblin Warrior' }], { mates: ['Sella'], driver: 'chat' });
    const goblin = f.foe('Goblin Warrior');
    const sella = f.mate('Sella');
    toughen(f.pc);
    toughen(sella);
    toughen(goblin);
    place(f.pc, 5, 5);
    place(goblin, 6, 5);
    place(sella, 5, 7);
    order(f, [f.pc, goblin, sella]);
    db.prepare('UPDATE combatant SET initiative_order = ? WHERE id = ?').run(2, sella);

    await attack(db, { campaign_id: f.campaignId, attacker_id: f.pc, target_id: goblin, action_name: 'Greatsword' });
    await advanceTurn(db, f.campaignId);
    await attack(db, { campaign_id: f.campaignId, attacker_id: goblin, target_id: f.pc, action_name: 'Scimitar' });
    await advanceTurn(db, f.campaignId);
    await useAction(db, { campaign_id: f.campaignId, actor_id: sella, action_name: 'Sacred Flame', spell: 'Sacred Flame', target_id: goblin });

    const rowsOf = (id: number): Array<{ roll_type: string }> =>
      db.prepare('SELECT roll_type FROM roll WHERE combatant_id = ?').all(id) as Array<{ roll_type: string }>;
    const monster = rowsOf(goblin).map((r) => r.roll_type);
    expect(monster).toContain('attack');
    expect(monster).toContain('save');

    const counted = (characterId: number): number => {
      const profile = playProfile(db, f.campaignId, characterId);
      return Object.values(profile.engine.rolls).reduce((sum, n) => sum + n, 0) + profile.excluded_rolls;
    };
    const pcRows = rowsOf(f.pc);
    expect(pcRows.map((r) => r.roll_type)).toContain('attack');
    expect(counted(get(f, f.pc).character_id!)).toBe(pcRows.length);
    const sellaRows = rowsOf(sella);
    expect(sellaRows.length).toBeGreaterThan(0);
    expect(counted(get(f, sella).character_id!)).toBe(sellaRows.length);
  });
});
