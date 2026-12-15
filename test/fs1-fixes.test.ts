// FS1a package 17: the server fix list - one instance of damage at 0 HP, the window's list for a foe's turn, watch
// mode without roll cards, the Monk's bonus strike, Bonus Action spells, the ended skirmish's record, the difficulty
// for the player's own party, the practice yard's armour, and the leak walk's rewind.
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { sweepDone } from '../src/combat/act.js';
import type { ActionNeeds } from '../src/combat/action-needs.js';
import { legalActions, type LegalAction } from '../src/combat/actions.js';
import { driveFight } from '../src/combat/drive.js';
import { attack, damageCombatant, startEncounter, useAction, type EnemySpec } from '../src/combat/engine.js';
import type { BattleMap } from '../src/combat/map.js';
import { withCombatLock } from '../src/combat/mutex.js';
import { combatSheet } from '../src/combat/sheet.js';
import {
  activeEncounter,
  combatLog,
  getBattleState,
  listCombatants,
  renderBattle,
  renderTurn,
  type BattleState,
  type Combatant,
} from '../src/combat/state.js';
import { bus, type GameEvent } from '../src/core/bus.js';
import { campaignSnapshot, createCampaign } from '../src/core/campaign.js';
import { addItem, createCharacter, createCompanion, grantFeature, stabilize } from '../src/core/character.js';
import { clausesSchema } from '../src/core/mechanics.js';
import { saveHomebrew } from '../src/core/progression.js';
import { openPendingRolls } from '../src/core/rolls.js';
import type { CampaignSettings } from '../src/core/settings.js';
import { estimateTokens } from '../src/core/token-budget.js';
import { openDb, type Db } from '../src/db/connection.js';
import { buildParty, practiceClasses, SCENARIOS } from '../src/skirmish/scenarios.js';
import { startHttpServer } from '../src/transport/http.js';
import { resolvePendingRollsImmediately } from './helpers.js';

process.env.DND_AI_PORTRAITS_DIR ??= mkdtempSync(join(tmpdir(), 'dnd-portraits-fs1-fixes-'));

const SECRET = 'fs1fixessecret0123456789abcdef012';
const NAT_1 = 0;
const NAT_20 = 0.999;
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

afterEach(async () => {
  for (const campaignId of opened.splice(0)) {
    for (const row of openPendingRolls(db, campaignId)) await post(`/api/rolls/${row.id}/resolve`);
    db.prepare('UPDATE encounter SET auto_party = 0 WHERE campaign_id = ?').run(campaignId);
    await sweepDone(campaignId);
  }
  Math.random = realRandom;
  await stop();
});

interface Reply {
  status: number;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  body: any;
}

async function send(method: string, path: string, body?: unknown): Promise<Reply> {
  const res = await fetch(`${base}${path}`, {
    method,
    headers: body === undefined ? {} : { 'content-type': 'application/json' },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const text = await res.text();
  return { status: res.status, body: text ? JSON.parse(text) : null };
}

const post = (path: string, body?: unknown): Promise<Reply> => send('POST', path, body);

async function act(campaignId: number, body: unknown): Promise<Reply> {
  const reply = await post(`/api/campaigns/${campaignId}/combat/act`, body);
  await sweepDone(campaignId);
  return reply;
}

const tick = (ms = 5): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

const OPEN: BattleMap = { w: 20, h: 10, rows: Array.from({ length: 10 }, () => '.'.repeat(20)), features: [] };

interface Fight {
  campaignId: number;
  encounterId: number;
  pc: number;
  companion: number;
  foes: number[];
}

/** Borg the Fighter, with Sella the Cleric if asked, against these foes on an open map; everyone parked on the bottom row. */
async function openFight(
  enemies: EnemySpec[],
  opts: { companion?: boolean; settings?: Partial<CampaignSettings>; driver?: 'chat' | 'window' } = {},
): Promise<Fight> {
  const campaignId = createCampaign(db, { name: 'Fixes', story_shape: 'sandbox', settings: opts.settings ?? { player_rolls: 'none' } }).campaign_id;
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
  await startEncounter(db, { campaign_id: campaignId, seed: 5, terrain: 'road', size: 'small', enemies, driver: opts.driver ?? 'chat' });
  clicking();
  const encounterId = activeEncounter(db, campaignId)!.id;
  db.prepare('UPDATE encounter SET map_json = ? WHERE id = ?').run(JSON.stringify(OPEN), encounterId);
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

function toughen(id: number, hp: number): void {
  db.prepare('UPDATE combatant SET hp_max = ?, hp_current = ? WHERE id = ?').run(hp, hp, id);
  db.prepare('UPDATE character SET hp_max = ?, hp_current = ? WHERE id = (SELECT character_id FROM combatant WHERE id = ?)').run(hp, hp, id);
}

/** Drops a combatant to 0 the way a blow does, so it lies unconscious and dying. */
function down(f: Fight, id: number): void {
  const target = get(f, id);
  damageCombatant(db, activeEncounter(db, f.campaignId)!, target, { amount: target.hp_current });
}

/** Hands the turn to this combatant, fresh. */
function turnTo(f: Fight, id: number): void {
  const index = listCombatants(db, f.encounterId).findIndex((c) => c.id === id);
  db.prepare('UPDATE encounter SET turn_index = ? WHERE id = ?').run(index, f.encounterId);
  db.prepare("UPDATE combatant SET action_used = 0, bonus_used = 0, reaction_used = 0, movement_left = speed, flags_json = '{}' WHERE id = ?").run(id);
}

/** A character's death saves, status and stability, off its own row. */
function dying(f: Fight, id: number): { failures: number; successes: number; status: string; stable: boolean } {
  const row = db
    .prepare('SELECT death_saves_json, status, stable FROM character WHERE id = (SELECT character_id FROM combatant WHERE id = ?)')
    .get(id) as { death_saves_json: string; status: string; stable: number };
  const saves = JSON.parse(row.death_saves_json) as { failures: number; successes: number };
  return { failures: saves.failures, successes: saves.successes, status: row.status, stable: row.stable === 1 };
}

/** Gives one of the Ghoul's bites a 10 ft reach, so a blow from two squares away is no automatic critical hit. */
function longBite(id: number): void {
  const row = db.prepare('SELECT stat_block_json FROM combatant WHERE id = ?').get(id) as { stat_block_json: string };
  const block = JSON.parse(row.stat_block_json) as { actions: Array<{ name: string; reach_ft?: number }> };
  block.actions = block.actions.map((a) => (a.name === 'Bite' ? { ...a, reach_ft: 10 } : a));
  db.prepare('UPDATE combatant SET stat_block_json = ? WHERE id = ?').run(JSON.stringify(block), id);
}

const swing = (f: Fight, attacker: number, target: number, action: string, natural = 15) =>
  attack(db, { campaign_id: f.campaignId, attacker_id: attacker, target_id: target, action_name: action, roll: { total: 25, natural } });

/** A homebrew weapon of this base whose hit carries 1d4 fire on top of its own damage, in Borg's hands. */
function fireWeapon(f: Fight, base: string, name: string): void {
  const characterId = get(f, f.pc).character_id!;
  db.prepare('UPDATE character SET inventory_json = ? WHERE id = ?').run('[]', characterId);
  addItem(db, {
    campaign_id: f.campaignId,
    character_id: characterId,
    name,
    equipped: true,
    magic: {
      rarity: 'uncommon',
      attunement: false,
      base,
      mechanics: { clauses: clausesSchema.parse([{ when: 'hit', do: [{ kind: 'extra_damage', dice: '1d4', type: 'fire' }] }]) },
    },
  });
}

// --- 1. one hit is one instance of damage --------------------------------------------------------

describe('damage at 0 hit points: one instance per hit', () => {
  it('a critical two-part Ghoul bite costs a downed character two failures, and they live', async () => {
    const f = await openFight([{ creature: 'Ghoul' }]);
    const ghoul = f.foes[0]!;
    toughen(f.pc, 40);
    place(f.pc, 3, 3);
    place(ghoul, 4, 3);
    down(f, f.pc);
    turnTo(f, ghoul);
    Math.random = () => NAT_1;
    const hit = await swing(f, ghoul, f.pc, 'Bite');
    expect(hit.critical).toBe(true);
    expect(hit.damage.map((d) => d.type)).toEqual(['piercing', 'necrotic']);
    expect(dying(f, f.pc)).toMatchObject({ failures: 2, status: 'active' });
    expect(get(f, f.pc).alive).toBe(true);
  });

  it('a two-part hit that is no critical costs one failure, and two separate hits one each', async () => {
    const f = await openFight([{ creature: 'Ghoul' }]);
    const ghoul = f.foes[0]!;
    toughen(f.pc, 40);
    longBite(ghoul);
    place(f.pc, 3, 3);
    place(ghoul, 5, 3);
    down(f, f.pc);
    turnTo(f, ghoul);
    Math.random = () => NAT_1;
    const first = await swing(f, ghoul, f.pc, 'Bite');
    expect(first.critical).toBe(false);
    expect(first.damage).toHaveLength(2);
    expect(dying(f, f.pc)).toMatchObject({ failures: 1, status: 'active' });
    db.prepare('UPDATE combatant SET action_used = 0 WHERE id = ?').run(ghoul);
    await swing(f, ghoul, f.pc, 'Bite');
    expect(dying(f, f.pc)).toMatchObject({ failures: 2, status: 'active' });
  });

  it('a one-part critical bite still costs two failures, as before', async () => {
    const f = await openFight([{ creature: 'Wolf' }]);
    const wolf = f.foes[0]!;
    toughen(f.pc, 40);
    place(f.pc, 3, 3);
    place(wolf, 4, 3);
    down(f, f.pc);
    turnTo(f, wolf);
    Math.random = () => NAT_1;
    expect((await swing(f, wolf, f.pc, 'Bite')).critical).toBe(true);
    expect(dying(f, f.pc)).toMatchObject({ failures: 2, status: 'active' });
  });

  it('massive damage in one hit still kills: one part over the maximum, or the parts together', async () => {
    const f = await openFight([{ creature: 'Ghoul' }]);
    const ghoul = f.foes[0]!;
    toughen(f.pc, 12);
    longBite(ghoul);
    place(f.pc, 3, 3);
    place(ghoul, 5, 3);
    down(f, f.pc);
    turnTo(f, ghoul);
    // High dice on a bite from 10 ft, no critical: neither part reaches the 12 maximum, the two together do.
    Math.random = () => NAT_20;
    const hit = await swing(f, ghoul, f.pc, 'Bite');
    expect(hit.critical).toBe(false);
    const parts = hit.damage.map((d) => d.applied);
    expect(parts.every((one) => one < 12) && parts[0]! + parts[1]! >= 12, String(parts)).toBe(true);
    expect(dying(f, f.pc).status).toBe('dead');

    const g = await openFight([{ creature: 'Wolf' }]);
    const other = g.foes[0]!;
    toughen(g.pc, 10);
    place(g.pc, 3, 3);
    place(other, 4, 3);
    down(g, g.pc);
    turnTo(g, other);
    await swing(g, other, g.pc, 'Bite');
    expect(dying(g, g.pc).status).toBe('dead');
  });

  it('a stabilised character loses its stability once and takes the two failures of one critical bite', async () => {
    const f = await openFight([{ creature: 'Ghoul' }]);
    const ghoul = f.foes[0]!;
    toughen(f.pc, 40);
    place(f.pc, 3, 3);
    place(ghoul, 4, 3);
    down(f, f.pc);
    stabilize(db, { campaign_id: f.campaignId, character_id: get(f, f.pc).character_id! });
    expect(dying(f, f.pc).stable).toBe(true);
    turnTo(f, ghoul);
    Math.random = () => NAT_1;
    await swing(f, ghoul, f.pc, 'Bite');
    expect(dying(f, f.pc)).toMatchObject({ failures: 2, status: 'active', stable: false });
  });

  it('a critical hit with a rider costs a downed ally with no sheet two failures, not four', async () => {
    const f = await openFight([{ creature: 'Wolf' }, { creature: 'Goblin Warrior' }]);
    const [wolf] = f.foes as [number];
    db.prepare("UPDATE combatant SET team = 'party', hp_max = 40, hp_current = 40 WHERE id = ?").run(wolf);
    fireWeapon(f, 'Greatsword', 'Cinderbrand');
    place(f.pc, 3, 3);
    place(wolf, 4, 3);
    down(f, wolf);
    expect(get(f, wolf)).toMatchObject({ alive: true, hp_current: 0 });
    turnTo(f, f.pc);
    Math.random = () => NAT_1;
    const hit = await swing(f, f.pc, wolf, 'Cinderbrand');
    expect(hit.critical).toBe(true);
    expect(hit.features?.some((one) => (one as { type?: string }).type === 'fire')).toBe(true);
    expect(get(f, wolf)).toMatchObject({ alive: true, death_saves: { failures: 2 } });
  });

  it('a spell and the fire its caster adds land together on a downed character as one failure', async () => {
    const f = await openFight([{ creature: 'Goblin Warrior' }], { companion: true });
    const clauses = clausesSchema.parse([{ when: 'spell_damage', do: [{ kind: 'extra_damage', dice: '1d4', type: 'fire' }] }]);
    const entry = saveHomebrew(db, { campaign_id: f.campaignId, kind: 'feature', name: 'Ember Prayer', schema: { name: 'Ember Prayer', text: 'Ember Prayer', clauses } });
    grantFeature(db, {
      campaign_id: f.campaignId,
      character_id: get(f, f.companion).character_id!,
      name: 'Ember Prayer',
      text: 'Ember Prayer',
      source: 'homebrew',
      mechanics: { homebrew_id: entry.id },
    });
    toughen(f.pc, 40);
    place(f.pc, 3, 3);
    place(f.companion, 6, 3);
    down(f, f.pc);
    turnTo(f, f.companion);
    Math.random = () => NAT_1;
    const cast = await useAction(db, { campaign_id: f.campaignId, actor_id: f.companion, action_name: 'Sacred Flame', spell: 'Sacred Flame', target_id: f.pc });
    const kinds = cast.log.filter((e) => (e.kind === 'damage' || e.kind === 'feature_damage') && e.target_id === f.pc).map((e) => (e.payload as { type?: string }).type);
    expect(kinds).toEqual(['radiant', 'fire']);
    expect(dying(f, f.pc)).toMatchObject({ failures: 1, status: 'active' });
  });

  it('homebrew: a weapon whose hit carries two damage types costs a downed character one failure per hit', async () => {
    const f = await openFight([{ creature: 'Goblin Warrior' }], { companion: true });
    fireWeapon(f, 'Longbow', 'Emberstring');
    toughen(f.companion, 40);
    place(f.pc, 3, 3);
    place(f.companion, 9, 3);
    down(f, f.companion);
    turnTo(f, f.pc);
    Math.random = () => NAT_1;
    const hit = await swing(f, f.pc, f.companion, 'Emberstring');
    expect(hit.critical).toBe(false);
    expect(hit.features?.some((one) => (one as { type?: string }).type === 'fire')).toBe(true);
    expect(dying(f, f.companion)).toMatchObject({ failures: 1, status: 'active' });
    db.prepare('UPDATE combatant SET action_used = 0 WHERE id = ?').run(f.pc);
    await swing(f, f.pc, f.companion, 'Emberstring');
    expect(dying(f, f.companion)).toMatchObject({ failures: 2, status: 'active' });
  });
});

// --- 2. the window's data for a combatant the player does not play -------------------------------

describe("the player's battle state lists actions only for a combatant the player plays", () => {
  it('is empty on a foe’s turn in the state, the act reply, the snapshot and the combat event; full with needs on a party turn', async () => {
    const f = await openFight([{ creature: 'Goblin Warrior' }], { companion: true, driver: 'window' });
    const goblin = f.foes[0]!;
    toughen(f.pc, 200);
    toughen(f.companion, 200);
    place(f.pc, 3, 3);
    place(goblin, 4, 3);
    place(f.companion, 3, 4);
    db.prepare('UPDATE combatant SET initiative_order = ? WHERE id = ?').run(0, f.pc);
    db.prepare('UPDATE combatant SET initiative_order = ? WHERE id = ?').run(1, goblin);
    db.prepare('UPDATE combatant SET initiative_order = ? WHERE id = ?').run(2, f.companion);
    turnTo(f, goblin);
    expect(getBattleState(db, f.campaignId, true)!.legal_actions).toEqual([]);
    expect(campaignSnapshot(db, f.campaignId, { forPlayer: true }).encounter!.legal_actions).toEqual([]);
    const dm = getBattleState(db, f.campaignId, false)!;
    expect(dm.active!.id).toBe(goblin);
    expect(dm.legal_actions.some((a) => a.id.startsWith('attack:'))).toBe(true);

    turnTo(f, f.pc);
    const states: BattleState[] = [];
    const listening = bus.subscribe((event: GameEvent) => {
      if (event.campaign_id !== f.campaignId || event.kind !== 'combat') return;
      const state = (event.payload as { state?: BattleState }).state;
      if (state) states.push(state);
    });
    Math.random = () => NAT_1;
    const ended = await post(`/api/campaigns/${f.campaignId}/combat/act`, { kind: 'end_turn', actor_id: f.pc });
    await sweepDone(f.campaignId);
    listening();
    expect(ended.status).toBe(200);
    expect(ended.body.state.active.id).toBe(goblin);
    expect(ended.body.state.legal_actions).toEqual([]);
    const foeTurns = states.filter((s) => s.active?.team === 'enemy');
    expect(foeTurns.length).toBeGreaterThan(0);
    for (const s of foeTurns) expect(s.legal_actions).toEqual([]);
    const partyTurns = states.filter((s) => s.active?.id === f.companion);
    expect(partyTurns.length).toBeGreaterThan(0);
    for (const s of partyTurns) {
      expect(s.legal_actions.length).toBeGreaterThan(3);
      expect(s.legal_actions.every((a: LegalAction) => a.needs !== undefined)).toBe(true);
    }
    const now = getBattleState(db, f.campaignId, true)!;
    expect(now.active!.id).toBe(f.companion);
    expect(now.legal_actions.every((a) => a.needs !== undefined)).toBe(true);
    expect(campaignSnapshot(db, f.campaignId, { forPlayer: true }).encounter!.legal_actions.length).toBe(now.legal_actions.length);
  });
});

// --- 3. watch mode raises no roll cards --------------------------------------------------------------

describe('watch mode', () => {
  const PLAYER_ROLLS: Partial<CampaignSettings> = { roll_mode: 'player', player_rolls: 'all', roll_timeout_s: 60 };
  const pendingRows = (campaignId: number, after: number): number =>
    (db.prepare('SELECT COUNT(*) AS n FROM pending_roll WHERE campaign_id = ? AND id > ?').get(campaignId, after) as { n: number }).n;
  const lastPending = (): number => (db.prepare('SELECT COALESCE(MAX(id), 0) AS id FROM pending_roll').get() as { id: number }).id;

  it('plays a watched fight to its end with no pending roll and no card, every die on the roll rows', async () => {
    const f = await openFight([{ creature: 'Goblin Warrior' }], { settings: PLAYER_ROLLS, driver: 'window' });
    const goblin = f.foes[0]!;
    toughen(f.pc, 200);
    db.prepare('UPDATE combatant SET hp_current = 5, hp_max = 5 WHERE id = ?').run(goblin);
    place(f.pc, 3, 5);
    place(goblin, 9, 5);
    db.prepare('UPDATE combatant SET initiative_order = ? WHERE id = ?').run(0, f.pc);
    db.prepare('UPDATE combatant SET initiative_order = ? WHERE id = ?').run(1, goblin);
    turnTo(f, f.pc);
    const before = lastPending();
    const lastRoll = (db.prepare('SELECT COALESCE(MAX(id), 0) AS id FROM roll').get() as { id: number }).id;
    let cards = 0;
    const listening = bus.subscribe((event: GameEvent) => {
      if (event.campaign_id === f.campaignId && event.kind === 'pending_roll') cards += 1;
    });
    const on = await act(f.campaignId, { kind: 'watch', on: true });
    await tick();
    listening();
    expect(on.status).toBe(200);
    expect((db.prepare('SELECT status, outcome FROM encounter WHERE id = ?').get(f.encounterId) as { status: string; outcome: string })).toEqual({
      status: 'ended',
      outcome: 'victory',
    });
    expect(pendingRows(f.campaignId, before)).toBe(0);
    expect(cards).toBe(0);
    const pcRolls = db.prepare('SELECT roll_type FROM roll WHERE combatant_id = ? AND id > ?').all(f.pc, lastRoll) as Array<{ roll_type: string }>;
    expect(pcRolls.some((r) => r.roll_type === 'attack')).toBe(true);
    expect(pcRolls.some((r) => r.roll_type === 'damage')).toBe(true);
  });

  it("rolls the player character's dice itself while watched, and raises a card again once watching stops", async () => {
    const f = await openFight([{ creature: 'Goblin Warrior' }], { settings: { ...PLAYER_ROLLS, roll_timeout_s: 1 }, driver: 'window' });
    const goblin = f.foes[0]!;
    toughen(goblin, 300);
    place(f.pc, 3, 5);
    place(goblin, 4, 5);
    turnTo(f, f.pc);
    db.prepare('UPDATE encounter SET auto_party = 1 WHERE id = ?').run(f.encounterId);
    const before = lastPending();
    await attack(db, { campaign_id: f.campaignId, attacker_id: f.pc, target_id: goblin, action_name: 'Unarmed Strike' });
    expect(pendingRows(f.campaignId, before)).toBe(0);

    db.prepare('UPDATE encounter SET auto_party = 0 WHERE id = ?').run(f.encounterId);
    db.prepare('UPDATE combatant SET action_used = 0, flags_json = ? WHERE id = ?').run('{}', f.pc);
    db.prepare("UPDATE campaign SET settings_json = json_set(settings_json, '$.roll_timeout_s', 60) WHERE id = ?").run(f.campaignId);
    const swung = attack(db, { campaign_id: f.campaignId, attacker_id: f.pc, target_id: goblin, action_name: 'Unarmed Strike' });
    let card = null;
    for (let tries = 0; tries < 200 && !card; tries += 1) {
      card = openPendingRolls(db, f.campaignId)[0] ?? null;
      if (!card) await tick();
    }
    expect(card).not.toBeNull();
    expect((await post(`/api/rolls/${card!.id}/resolve`)).status).toBe(200);
    for (const row of openPendingRolls(db, f.campaignId)) await post(`/api/rolls/${row.id}/resolve`);
    await swung;
  }, 60_000);
});

// --- 4. the Monk's bonus Unarmed Strike --------------------------------------------------------------

interface Built {
  campaignId: number;
  encounterId: number;
  actor: number;
  foe: number;
}

/** The practice build of this class and level in a window-run fight, beside a goblin too tough to fall. */
async function practiceFight(cls: string, level: number): Promise<Built> {
  const campaignId = createCampaign(db, { name: `Practice ${cls}`, story_shape: 'sandbox', settings: { player_rolls: 'none' } }).campaign_id;
  opened.push(campaignId);
  buildParty(db, campaignId, SCENARIOS.practice, { class: cls, level });
  await startEncounter(db, { campaign_id: campaignId, seed: 5, terrain: 'road', size: 'small', enemies: [{ creature: 'Goblin Warrior' }], driver: 'window' });
  const encounterId = activeEncounter(db, campaignId)!.id;
  db.prepare('UPDATE encounter SET map_json = ? WHERE id = ?').run(JSON.stringify(OPEN), encounterId);
  const all = listCombatants(db, encounterId);
  const actor = all.find((c) => c.kind === 'pc')!.id;
  const foe = all.find((c) => c.team === 'enemy')!.id;
  db.prepare('UPDATE combatant SET hp_max = 500, hp_current = 500 WHERE id = ?').run(foe);
  place(actor, 3, 3);
  place(foe, 4, 3);
  const f = { campaignId, encounterId, actor, foe };
  turnOf(f);
  return f;
}

function turnOf(f: Built): void {
  const index = listCombatants(db, f.encounterId).findIndex((c) => c.id === f.actor);
  db.prepare('UPDATE encounter SET turn_index = ? WHERE id = ?').run(index, f.encounterId);
  db.prepare("UPDATE combatant SET action_used = 0, bonus_used = 0, reaction_used = 0, movement_left = speed, flags_json = '{}' WHERE id = ?").run(f.actor);
}

const actorOf = (f: Built): Combatant => listCombatants(db, f.encounterId).find((c) => c.id === f.actor)!;

/** The active member's list as the player's battle state carries it, each with its needs. */
const playerList = (f: Built): LegalAction[] => getBattleState(db, f.campaignId, true)!.legal_actions;

/** The DM's list for the same turn, built with no fight to read needs from. */
function dmList(f: Built): LegalAction[] {
  const actor = actorOf(f);
  return legalActions(actor, combatSheet(db, actor.character_id!), false);
}

/** The act body the needs alone build: the first candidate or option of every required field. */
function bodyFrom(needs: ActionNeeds, actorId: number): Record<string, unknown> {
  const body: Record<string, unknown> = { kind: needs.kind, actor_id: actorId, ...needs.fixed };
  for (const field of needs.fields) {
    if (!field.required || field.with) continue;
    if (field.kind === 'creature') body[field.field] = field.candidates[0];
    if (field.kind === 'creatures') body[field.field] = field.candidates.slice(0, 1);
    if (field.kind === 'choice' && field.options[0]!.value !== null) body[field.field] = field.multiple ? [field.options[0]!.value] : field.options[0]!.value;
  }
  return body;
}

const logSince = (f: Built, after: number) => combatLog(db, f.encounterId, 1000).filter((e) => e.id > after);
const lastLog = (f: Built): number => combatLog(db, f.encounterId, 1000).at(-1)?.id ?? 0;

describe("a Monk's bonus Unarmed Strike", () => {
  const STRIKE = 'Unarmed Strike (Bonus Action)';

  it('is an attack roll that spends the Bonus Action, can miss and then deals nothing, and its needs round-trip', async () => {
    const f = await practiceFight('Monk', 5);
    const listed = playerList(f).find((a) => a.id === `bonus:${STRIKE}`)!;
    expect(listed).toBeDefined();
    expect(listed.needs).toMatchObject({ kind: 'attack', fixed: { action_name: STRIKE } });
    expect(listed.needs!.gap).toBeUndefined();
    expect(listed.needs!.unavailable).toBeUndefined();

    Math.random = () => NAT_1;
    const from = lastLog(f);
    const missed = await act(f.campaignId, bodyFrom(listed.needs!, f.actor));
    expect(missed.status, JSON.stringify(missed.body)).toBe(200);
    const swung = logSince(f, from);
    const roll = swung.find((e) => e.kind === 'attack' && e.actor_id === f.actor);
    expect(roll?.payload).toMatchObject({ action: STRIKE, hit: false });
    expect(swung.some((e) => e.kind === 'damage' && e.actor_id === f.actor)).toBe(false);
    expect(actorOf(f)).toMatchObject({ bonus_used: true, action_used: false });
    expect(playerList(f).some((a) => a.id === `bonus:${STRIKE}`)).toBe(false);

    turnOf(f);
    Math.random = () => NAT_20;
    const at = lastLog(f);
    const landed = await act(f.campaignId, { kind: 'attack', actor_id: f.actor, target_id: f.foe, action_name: STRIKE });
    expect(landed.status).toBe(200);
    expect(logSince(f, at).find((e) => e.kind === 'attack' && e.actor_id === f.actor)?.payload).toMatchObject({ hit: true });
    expect(logSince(f, at).some((e) => e.kind === 'damage' && e.actor_id === f.actor)).toBe(true);
  });

  it('is refused as a use, which dealt its damage with no roll, and the refusal costs nothing', async () => {
    const f = await practiceFight('Monk', 5);
    const hp = listCombatants(db, f.encounterId).find((c) => c.id === f.foe)!.hp_current;
    const used = await act(f.campaignId, { kind: 'use', actor_id: f.actor, action_name: STRIKE, target_id: f.foe });
    expect(used.status).toBe(409);
    expect(used.body.error).toMatch(/attack roll/i);
    expect(actorOf(f)).toMatchObject({ bonus_used: false, action_used: false });
    expect(listCombatants(db, f.encounterId).find((c) => c.id === f.foe)!.hp_current).toBe(hp);
  });
});

// --- 5. Bonus Action spells after the Action -------------------------------------------------------

describe('Bonus Action spells', () => {
  it('stay listed and castable once the Action is spent, unless the turn has spent its spell slot; the DM text keeps its cap', async () => {
    const f = await practiceFight('Cleric', 5);
    Math.random = () => 0.5;
    const swung = await act(f.campaignId, { kind: 'attack', actor_id: f.actor, target_id: f.foe, action_name: 'Mace' });
    expect(swung.status, JSON.stringify(swung.body)).toBe(200);
    expect(actorOf(f).action_used).toBe(true);
    const list = playerList(f);
    const word = list.find((a) => a.id === 'cast:Healing Word');
    expect(word, list.map((a) => a.id).join(', ')).toBeDefined();
    expect(word!.needs!.unavailable).toBeUndefined();
    expect(list.some((a) => a.id === 'cast:Cure Wounds')).toBe(false);
    expect(dmList(f).some((a) => a.id === 'cast:Healing Word')).toBe(true);
    const dm = getBattleState(db, f.campaignId, false)!;
    // The turn reply's cap is 300 tokens; the whole battle text with its grid is pinned by no cap, and it names the spell too.
    console.error(`[fs1-fixes] DM turn text ${estimateTokens(renderTurn(dm, combatLog(db, f.encounterId, 5)))} tokens, battle text ${estimateTokens(renderBattle(dm))}`);
    expect(estimateTokens(renderTurn(dm, combatLog(db, f.encounterId, 5)))).toBeLessThanOrEqual(300);
    expect(renderBattle(dm)).toContain('cast:Healing Word');
    const healed = await act(f.campaignId, bodyFrom(word!.needs!, f.actor));
    expect(healed.status, JSON.stringify(healed.body)).toBe(200);
    expect(actorOf(f).bonus_used).toBe(true);

    // A turn that has spent its one spell slot on the Action offers no levelled Bonus Action spell.
    turnOf(f);
    const cured = await act(f.campaignId, { kind: 'use', actor_id: f.actor, action_name: 'Cure Wounds', spell: 'Cure Wounds', slot_level: 1, target_id: f.actor });
    expect(cured.status, JSON.stringify(cured.body)).toBe(200);
    const after = playerList(f).find((a) => a.id === 'cast:Healing Word');
    expect(after === undefined || after.needs!.unavailable !== undefined).toBe(true);
    expect(dmList(f).some((a) => a.id === 'cast:Healing Word')).toBe(false);
    const refused = await act(f.campaignId, { kind: 'use', actor_id: f.actor, action_name: 'Healing Word', spell: 'Healing Word', slot_level: 1, target_id: f.actor });
    expect(refused.status).toBe(409);
  });
});

// --- 6 and 7. skirmishes -----------------------------------------------------------------------------

async function launch(body: unknown): Promise<Reply> {
  const before = Math.random;
  Math.random = () => 0;
  try {
    const reply = await post('/api/skirmishes', body);
    if (reply.status === 201) {
      opened.push(reply.body.campaign_id as number);
      await sweepDone(reply.body.campaign_id as number);
    }
    return reply;
  } finally {
    Math.random = before;
  }
}

/** Leaves one side with nobody standing and lets the drive end the fight as it would. */
async function settle(campaignId: number, side: 'party' | 'enemy'): Promise<void> {
  const encounter = activeEncounter(db, campaignId)!;
  db.prepare('UPDATE combatant SET hp_current = 0 WHERE encounter_id = ? AND team = ?').run(encounter.id, side);
  if (side === 'enemy') db.prepare('UPDATE combatant SET alive = 0 WHERE encounter_id = ? AND team = ?').run(encounter.id, side);
  await withCombatLock(campaignId, () => driveFight(db, campaignId));
}

describe("a skirmish's ended fight", () => {
  it('lists the record of a fight lost to bandits with what they did, and a victory with nothing', async () => {
    const lost = await launch({ scenario: 'tutorial', foes: [{ creature: 'Bandit', count: 2 }] });
    expect(lost.status).toBe(201);
    expect(lost.body.skirmish.record).toBeNull();
    await settle(lost.body.campaign_id, 'party');
    const won = await launch({ scenario: 'tutorial' });
    await settle(won.body.campaign_id, 'enemy');

    const listed = await send('GET', '/api/skirmishes');
    const item = (id: number) => (listed.body.skirmishes as Array<{ id: number; record: Record<string, unknown> | null }>).find((s) => s.id === id)!;
    expect(item(lost.body.skirmish.id).record).toMatchObject({ outcome: 'defeat', outcome_detail: { defeat: 'robbed', by: expect.stringMatching(/Bandit/) } });
    expect(item(won.body.skirmish.id).record).toMatchObject({ outcome: 'victory', outcome_detail: null });

    // The rematch's reply carries a running fight, and abandoning it leaves an ended record with no foes' deed.
    const again = await launch({ scenario: 'tutorial', foes: [{ creature: 'Bandit', count: 2 }] });
    const left = await post(`/api/skirmishes/${again.body.skirmish.id}/abandon`);
    expect(left.status).toBe(200);
    expect(left.body.skirmish.record).toMatchObject({ outcome: 'other', outcome_detail: null });
  });
});

const tableCounts = (): Record<string, number> =>
  Object.fromEntries(
    (db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name").all() as Array<{ name: string }>).map(
      ({ name }) => [name, (db.prepare(`SELECT COUNT(*) AS n FROM "${name}"`).get() as { n: number }).n],
    ),
  );

describe("the difficulty word for the player's own party", () => {
  it('measures the fight for a level 5 character alone, refuses as the launch does, and copies nothing', async () => {
    const { campaign_id } = createCampaign(db, { name: 'The Long Road', story_shape: 'sandbox', premise: 'A story of its own.' });
    const nell = createCharacter(db, {
      campaign_id,
      name: 'Nell',
      species: 'Dwarf',
      class: 'Fighter',
      background: 'Soldier',
      ability_method: 'standard_array',
      abilities: { str: 15, dex: 13, con: 14, int: 8, wis: 12, cha: 10 },
      ability_bonuses: { str: 2, con: 1 },
      skill_choices: ['athletics', 'perception'],
    }).character!.id;
    db.prepare('UPDATE character SET level = 5 WHERE id = ?').run(nell);
    // An Ogre (CR 2, 450 XP) and two Wolves (CR 1/4, 50 XP each): 550 XP. Level 5 alone: Low 500, Moderate 750.
    const foes = [
      { creature: 'Ogre', count: 1 },
      { creature: 'Wolf', count: 2 },
    ];
    const before = tableCounts();
    const own = await post('/api/skirmishes/difficulty', { scenario: 'tutorial', foes, party_from: { character_id: nell } });
    expect(own.status, JSON.stringify(own.body)).toBe(200);
    expect(own.body.difficulty).toBe('Moderate');
    // The stock tutorial party, Bram at level 1, has a High budget of 100.
    expect((await post('/api/skirmishes/difficulty', { scenario: 'tutorial', foes })).body.difficulty).toBe('Beyond High');

    const unknown = { scenario: 'tutorial', foes, party_from: { character_id: 99999 } };
    const refused = await post('/api/skirmishes/difficulty', unknown);
    expect(refused.status).toBe(400);
    expect(refused.body.error).toBe((await post('/api/skirmishes', unknown)).body.error);

    db.prepare("UPDATE character SET status = 'dead' WHERE id = ?").run(nell);
    const dead = { scenario: 'tutorial', foes, party_from: { character_id: nell } };
    const gone = await post('/api/skirmishes/difficulty', dead);
    expect(gone.status).toBe(400);
    expect(gone.body.error).toMatch(/Nell has died/);
    expect(gone.body.error).toBe((await post('/api/skirmishes', dead)).body.error);
    expect(tableCounts()).toEqual(before);
  });
});

// --- 8. the practice yard's armour -------------------------------------------------------------------

describe('the practice yard', () => {
  it('dresses every class at levels 1, 5, 11 and 20 in what it is trained in, so no listed action is refused for it', async () => {
    const problems: string[] = [];
    for (const cls of practiceClasses()) {
      for (const level of [1, 5, 11, 20]) {
        const f = await practiceFight(cls, level);
        const actor = actorOf(f);
        const sheet = combatSheet(db, actor.character_id!);
        if (sheet.armor_penalty.penalty) problems.push(`${cls} ${level}: ${sheet.armor_penalty.reason}`);
        const encounter = activeEncounter(db, f.campaignId)!;
        const combatants = listCombatants(db, encounter.id);
        for (const one of legalActions(actor, sheet, true, { db, encounter, combatants })) {
          if (one.id === 'no_spells') problems.push(`${cls} ${level}: ${one.hint}`);
          const why = one.needs?.unavailable ?? '';
          if (/proficien|armou?r|trained/i.test(why)) problems.push(`${cls} ${level} ${one.id}: ${why}`);
        }
      }
    }
    expect(problems).toEqual([]);
  }, 600_000);

  it('lets the practice Sorcerer cast in what it wears', async () => {
    const f = await practiceFight('Sorcerer', 5);
    const worn = combatSheet(db, actorOf(f).character_id!).inventory.filter((i) => i.equipped).map((i) => i.name);
    const bolt = playerList(f).find((a) => a.id.startsWith('cast:') && a.needs?.kind === 'use' && !a.needs.unavailable && a.needs.fields.some((x) => x.field === 'target_id'));
    expect(bolt, `wearing ${worn.join(', ')}`).toBeDefined();
    Math.random = () => 0.5;
    const cast = await act(f.campaignId, bodyFrom(bolt!.needs!, f.actor));
    expect(cast.status, JSON.stringify(cast.body)).toBe(200);
  });
});
