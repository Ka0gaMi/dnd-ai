// FS1a package 7: the party's reactions as cards that wait for the player - opportunity attacks and the class
// reactions the engine offers - with watch mode, a restart and a chat-run fight, plus two owner rulings.
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Client, InMemoryTransport } from '@modelcontextprotocol/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import WebSocket from 'ws';
import { setWatch, sweepDone } from '../src/combat/act.js';
import { moveToken, startEncounter, damageCombatant, type EnemySpec } from '../src/combat/engine.js';
import { defeatKind } from '../src/combat/foe-nature.js';
import type { BattleMap } from '../src/combat/map.js';
import { combatLockBusy } from '../src/combat/mutex.js';
import {
  createPendingReaction,
  letOpenReactionsGo,
  offerCards,
  openPendingReactions,
  opportunityCard,
  type PendingReaction,
} from '../src/combat/reactions.js';
import { statBlockFor } from '../src/combat/encounter.js';
import { activeCombatant, activeEncounter, getBattleState, listCombatants, type Combatant, type EncounterRow } from '../src/combat/state.js';
import { bus, type GameEvent } from '../src/core/bus.js';
import { createCampaign, getCharacterSheet } from '../src/core/campaign.js';
import {
  addItem,
  awardXp,
  createCharacter,
  createCompanion,
  levelUp,
  levelUpOptions,
  type CreateCharacterInput,
  type LevelUpChoices,
} from '../src/core/character.js';
import { clausesSchema } from '../src/core/mechanics.js';
import { openPendingRolls, type PendingRollRow } from '../src/core/rolls.js';
import { XP_THRESHOLDS, type Ability } from '../src/core/rules.js';
import { updateSettings, type CampaignSettings } from '../src/core/settings.js';
import { openDb, type Db } from '../src/db/connection.js';
import { createGameServer } from '../src/mcp/server.js';
import { classLevelRow, findClass, findSpecies, skillChoiceGroups, spellsForClass } from '../src/srd/lookup.js';
import { startHttpServer } from '../src/transport/http.js';
import { resolvePendingRollsImmediately } from './helpers.js';
import { replyText } from './helpers/reply.js';

process.env.DND_AI_PORTRAITS_DIR ??= mkdtempSync(join(tmpdir(), 'dnd-portraits-fs1-reactions-'));

const SECRET = 'fs1reactsecret0123456789abcdef01';
const NAT_1 = 0;
const NAT_20 = 0.041;
const realRandom = Math.random;

let db: Db;
let base: string;
let port: number;
let stop: () => Promise<void>;
const opened: number[] = [];

beforeEach(async () => {
  db = openDb(':memory:');
  const started = await startHttpServer(db, { port: 0, secret: SECRET });
  base = `http://127.0.0.1:${started.port}`;
  port = started.port;
  stop = started.close;
});

const tick = (ms = 5): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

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
  vi.restoreAllMocks();
  await stop();
});

interface Fight {
  campaignId: number;
  encounterId: number;
  pc: number;
  /** Companions by name. */
  mate: (name: string) => number;
  foes: number[];
  foe: (name: string) => number;
}

const OPEN: BattleMap = { w: 20, h: 10, rows: Array.from({ length: 10 }, () => '.'.repeat(20)), features: [] };

type Mate = string | { name: string; creature: string };

/** Borg the Fighter, unless the test builds its own player character. */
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

/** A fight on an open map, every token parked along the bottom row until a test places it. */
async function openFight(
  enemies: EnemySpec[],
  opts: {
    pc?: (campaignId: number) => void;
    mates?: Mate[];
    settings?: Partial<CampaignSettings>;
    driver?: 'chat' | 'window';
    map?: BattleMap;
  } = {},
): Promise<Fight> {
  const campaignId = createCampaign(db, { name: 'Reactions', story_shape: 'sandbox', settings: opts.settings ?? { player_rolls: 'none' } })
    .campaign_id;
  opened.push(campaignId);
  (opts.pc ?? borg)(campaignId);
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
    foes: all.filter((c) => c.team === 'enemy').map((c) => c.id),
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

function down(f: Fight, id: number): void {
  const target = get(f, id);
  damageCombatant(db, activeEncounter(db, f.campaignId)!, target, { amount: target.hp_current });
}

const activeId = (f: Fight): number | undefined => {
  const encounter = activeEncounter(db, f.campaignId);
  return encounter ? activeCombatant(listCombatants(db, f.encounterId), encounter.turn_index)?.id : undefined;
};

const encounterRow = (f: Fight): EncounterRow => db.prepare('SELECT * FROM encounter WHERE id = ?').get(f.encounterId) as EncounterRow;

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

const cardsIn = (campaignId: number): PendingReaction[] =>
  (db.prepare('SELECT id FROM pending_reaction WHERE campaign_id = ? ORDER BY id').all(campaignId) as Array<{ id: number }>).map(
    ({ id }) => db.prepare('SELECT * FROM pending_reaction WHERE id = ?').get(id) as PendingReaction,
  );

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

const act = (f: Fight, body: unknown): Promise<Reply> => post(`/api/campaigns/${f.campaignId}/combat/act`, body);
const answer = (card: PendingReaction, choice: string): Promise<Reply> => post(`/api/reactions/${card.id}/answer`, { choice });

/** The next open card, as the window loads it over HTTP. */
async function nextCard(f: Fight, after = 0): Promise<PendingReaction> {
  for (let tries = 0; tries < 600; tries += 1) {
    const open = (await getJson(`/api/campaigns/${f.campaignId}/reactions`)).body as PendingReaction[];
    const fresh = open.filter((c) => c.id > after);
    if (fresh.length > 0) return fresh[0]!;
    await tick();
  }
  throw new Error('No reaction card was raised.');
}

async function nextAsk(campaignId: number): Promise<PendingRollRow> {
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

/** A party around a Ghoul that feeds on the fallen: it walks from beside Borg to the downed Tam. */
async function ghoulFight(opts: { settings?: Partial<CampaignSettings>; mates?: Mate[]; extra?: EnemySpec[] } = {}) {
  const f = await openFight([{ creature: 'Ghoul' }, ...(opts.extra ?? [])], { mates: opts.mates ?? ['Sella', 'Tam'], settings: opts.settings });
  const ghoul = f.foe('Ghoul');
  const [sella, tam] = [f.mate('Sella'), f.mate('Tam')];
  toughen(f.pc);
  toughen(sella);
  toughen(ghoul);
  place(f.pc, 5, 5);
  place(ghoul, 6, 5);
  place(sella, 1, 1);
  place(tam, 10, 5);
  down(f, tam);
  return { f, ghoul, sella, tam };
}

describe('an opportunity attack by the party', () => {
  it('raises one card as a foe walks out of Borg`s reach, waits on it, and takes the attack chosen', async () => {
    Math.random = () => NAT_1;
    const { f, ghoul, sella, tam } = await ghoulFight({ settings: { roll_mode: 'player', player_rolls: 'd20_only', roll_timeout_s: 60 } });
    order(f, [f.pc, ghoul, sella, tam]);
    const from = lastLogId(f);

    const ended = await act(f, { kind: 'end_turn', actor_id: f.pc });
    expect(ended.status).toBe(200);
    const card = await nextCard(f);
    expect(card).toMatchObject({
      kind: 'opportunity_attack',
      reactor_id: f.pc,
      reactor_name: 'Borg',
      trigger_id: ghoul,
      trigger: "Ghoul is leaving Borg's reach.",
      answered_at: null,
    });
    expect(card.options[0]).toMatchObject({ id: 'attack:Greatsword', label: 'Attack with Greatsword' });
    expect(card.options.at(-1)).toMatchObject({ id: 'pass', label: 'Let it go' });
    expect(openPendingReactions(db, f.campaignId)).toHaveLength(1);
    // The sweep holds the fight at the edge of Borg's reach while the card waits.
    expect(get(f, ghoul)).toMatchObject({ x: 6, y: 5 });
    expect(combatLockBusy(f.campaignId)).toBe(true);
    const busy = await act(f, { kind: 'end_turn', actor_id: f.pc });
    expect(busy.status).toBe(409);
    expect(busy.body.error).toMatch(/still being resolved/);

    const answered = await answer(card, 'attack:Greatsword');
    expect(answered.status).toBe(200);
    expect(answered.body).toMatchObject({ id: card.id, choice: 'attack:Greatsword', source: 'player' });
    // Borg's own die for the swing reaches the window as a roll card.
    const ask = await nextAsk(f.campaignId);
    expect(JSON.parse(ask.context_json!)).toMatchObject({ actor_id: f.pc });
    expect((await post(`/api/rolls/${ask.id}/resolve`)).status).toBe(200);
    await settles(f);

    expect(opportunityBy(f, from, f.pc).map((e) => e.target_id)).toEqual([ghoul]);
    expect(get(f, f.pc).reaction_used).toBe(true);
    // The Ghoul's move went on to the one it feeds on.
    expect(get(f, ghoul).x).toBeGreaterThanOrEqual(9);
    expect(activeId(f)).toBe(sella);
    const twice = await answer(card, 'pass');
    expect(twice.status).toBe(409);
    expect(twice.body.error).toMatch(/already been answered/);
    await tick();
    expect(combatLockBusy(f.campaignId)).toBe(false);
  });

  it('spends nothing on "let it go", lets the move go on, and refuses a stranger card or choice', async () => {
    Math.random = () => NAT_1;
    const { f, ghoul, sella, tam } = await ghoulFight();
    order(f, [f.pc, ghoul, sella, tam]);
    const from = lastLogId(f);
    expect((await act(f, { kind: 'end_turn', actor_id: f.pc })).status).toBe(200);
    const card = await nextCard(f);

    const wrong = await answer(card, 'attack:Moonblade');
    expect(wrong.status).toBe(409);
    expect(wrong.body.error).toMatch(/not one of the choices/);
    const unknown = await post('/api/reactions/99999/answer', { choice: 'pass' });
    expect(unknown.status).toBe(404);
    expect(unknown.body.error).toMatch(/no reaction waiting/i);
    expect((await post(`/api/reactions/${card.id}/answer`, {})).status).toBe(400);

    expect((await answer(card, 'pass')).status).toBe(200);
    await settles(f);
    expect(opportunityBy(f, from, f.pc)).toEqual([]);
    expect(get(f, f.pc).reaction_used).toBe(false);
    expect(get(f, ghoul).x).toBeGreaterThanOrEqual(9);
    expect(cardsIn(f.campaignId)).toHaveLength(1);
    expect((await answer(card, 'pass')).status).toBe(409);
  });

  it('asks a companion on its own card, and two members left at once one card each in the engine`s order', async () => {
    Math.random = () => NAT_1;
    const { f, ghoul, sella, tam } = await ghoulFight();
    place(sella, 5, 4);
    order(f, [f.pc, ghoul, sella, tam]);
    const from = lastLogId(f);
    expect((await act(f, { kind: 'end_turn', actor_id: f.pc })).status).toBe(200);

    const first = await nextCard(f);
    const paused = listCombatants(db, f.encounterId)
      .filter((c) => c.id === f.pc || c.id === sella)
      .map((c) => c.id);
    expect(first.reactor_id).toBe(paused[0]);
    expect(openPendingReactions(db, f.campaignId)).toHaveLength(1);
    expect((await answer(first, 'pass')).status).toBe(200);
    const second = await nextCard(f, first.id);
    expect(second.reactor_id).toBe(paused[1]);
    expect(second).toMatchObject({ kind: 'opportunity_attack', trigger: `Ghoul is leaving ${second.reactor_name}'s reach.` });
    // The companion swings with its own weapon, the engine rolling its dice.
    const weapon = second.options[0]!;
    expect(weapon.id).toMatch(/^attack:/);
    expect((await answer(second, weapon.id)).status).toBe(200);
    await settles(f);
    expect(opportunityBy(f, from, second.reactor_id)).toHaveLength(1);
    expect(opportunityBy(f, from, first.reactor_id)).toEqual([]);
    expect(get(f, ghoul).x).toBeGreaterThanOrEqual(9);
  });

  it('raises nothing for a spent reaction, an incapacitated member, one with no melee attack, or a foe leaving a foe', async () => {
    Math.random = () => NAT_1;
    const { f, ghoul, sella, tam } = await ghoulFight({ mates: ['Sella', 'Tam', { name: 'Shelly', creature: 'Seahorse' }], extra: [{ creature: 'Goblin Warrior' }] });
    const [shelly, goblin] = [f.mate('Shelly'), f.foe('Goblin Warrior')];
    toughen(goblin);
    place(sella, 5, 4);
    place(shelly, 6, 4);
    place(goblin, 6, 6);
    order(f, [f.pc, ghoul, goblin, sella, tam, shelly]);
    db.prepare('UPDATE combatant SET reaction_used = 1 WHERE id = ?').run(f.pc);
    db.prepare('UPDATE combatant SET conditions_json = ? WHERE id = ?').run(JSON.stringify(['incapacitated']), sella);
    // A Seahorse companion has no melee attack at all.
    expect(opportunityCard(db, get(f, shelly), get(f, ghoul))).toBeNull();

    expect((await act(f, { kind: 'end_turn', actor_id: f.pc })).status).toBe(200);
    await settles(f);
    expect(cardsIn(f.campaignId)).toEqual([]);
    expect(get(f, ghoul).x).toBeGreaterThanOrEqual(9);
    expect(activeId(f)).toBe(shelly);
  });
});

// --- class reactions --------------------------------------------------------------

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

/** Levels a character up, taking the first legal answer to everything each level asks. */
function climbTo(campaignId: number, characterId: number, level: number, subclass: string): void {
  const sheet = () => getCharacterSheet(db, campaignId, characterId)!;
  awardXp(db, { campaign_id: campaignId, character_id: characterId, amount: XP_THRESHOLDS[level - 1]! });
  while ((sheet().level as number) < level) {
    const options = levelUpOptions(db, campaignId, characterId) as {
      subclass_choice?: unknown;
      ability_score_improvement?: unknown;
      feature_choices?: Array<{ feature: string; choose: number; from: string[] }>;
    };
    const choices: LevelUpChoices = { hp: 'average' };
    if (options.subclass_choice) choices.subclass = subclass;
    if (options.ability_score_improvement) {
      const abilities = sheet().abilities as Record<Ability, { score: number }>;
      const low = (Object.keys(abilities) as Ability[]).filter((a) => abilities[a].score < 20).sort((a, b) => abilities[a].score - abilities[b].score);
      choices.ability_increases = { [low[0]!]: 1, [low[1]!]: 1 };
    }
    if (options.feature_choices) {
      choices.feature_options = Object.fromEntries(options.feature_choices.map((spec) => [spec.feature, spec.from.slice(0, spec.choose)]));
    }
    levelUp(db, { campaign_id: campaignId, character_id: characterId, choices });
  }
}

/** A player character of this class at this level, carrying exactly the gear named. */
const hero =
  (cls: string, name: string, level: number, subclass: string, gear: string[]) =>
  (campaignId: number): void => {
    const data = findClass(cls);
    const casting = data.spellcasting ? classLevelRow(data.index, 1).spellcasting : undefined;
    const id = createCharacter(db, {
      campaign_id: campaignId,
      name,
      class: cls,
      species: 'Human',
      background: 'Soldier',
      ability_method: 'manual',
      abilities: ABILITIES,
      ability_bonuses: { str: 2, con: 1 },
      skill_choices: skillPicks(cls),
      cantrips: spellsForClass(data.index, 0).slice(0, casting?.cantrips_known ?? 0),
      spells: spellsForClass(data.index, 1).slice(0, casting?.prepared_spells ?? 0),
    } as CreateCharacterInput).character!.id;
    climbTo(campaignId, id, level, subclass);
    db.prepare('UPDATE character SET inventory_json = ? WHERE id = ?').run(
      JSON.stringify(gear.map((item) => ({ name: item, qty: 1, equipped: true }))),
      id,
    );
  };

const ROGUE = hero('rogue', 'Rook', 5, 'Thief', ['Shortsword']);
const MONK = hero('monk', 'Mira', 3, 'Warrior of the Open Hand', []);

/** A wall down column 3, so a companion behind it is out of every foe's sight and reach. */
const WALLED: BattleMap = { w: 20, h: 10, rows: Array.from({ length: 10 }, () => '...#' + '.'.repeat(16)), features: [] };

/** A Goblin Warrior beside the player character, its turn next; the companion Sella, walled off, is where the drive stops. */
async function goblinFight(pc: (campaignId: number) => void) {
  const f = await openFight([{ creature: 'Goblin Warrior' }], { pc, mates: ['Sella'], map: WALLED });
  const goblin = f.foe('Goblin Warrior');
  const sella = f.mate('Sella');
  toughen(f.pc);
  toughen(goblin);
  place(f.pc, 5, 5);
  place(goblin, 6, 5);
  place(sella, 1, 1);
  order(f, [f.pc, goblin, sella]);
  return { f, goblin, sella };
}

describe('class reactions the engine offers', () => {
  it("raises Uncanny Dodge on a foe's hit and takes it", async () => {
    Math.random = () => NAT_20;
    const { f, goblin, sella } = await goblinFight(ROGUE);
    expect((await act(f, { kind: 'end_turn', actor_id: f.pc })).status).toBe(200);
    const card = await nextCard(f);
    expect(card).toMatchObject({ kind: 'class_reaction', reactor_id: f.pc, trigger_id: goblin, trigger: 'Goblin Warrior has just hit Rook.' });
    expect(card.options.map((o) => o.id)).toEqual(['uncanny_dodge', 'pass']);
    expect(card.options[0]!.label).toBe('Use Uncanny Dodge');
    expect((await answer(card, 'uncanny_dodge')).status).toBe(200);
    await settles(f);
    expect(get(f, f.pc).flags.uncanny_dodge_ready).toBe(true);
    expect(get(f, f.pc).reaction_used).toBe(true);
    expect(activeId(f)).toBe(sella);
  });

  it("raises Deflect Attacks on a foe's hit and takes it", async () => {
    Math.random = () => NAT_20;
    const { f } = await goblinFight(MONK);
    expect((await act(f, { kind: 'end_turn', actor_id: f.pc })).status).toBe(200);
    const card = await nextCard(f);
    expect(card.reactor_id).toBe(f.pc);
    expect(card.options.map((o) => o.id)).toEqual(['deflect_attacks', 'pass']);
    expect((await answer(card, 'deflect_attacks')).status).toBe(200);
    await settles(f);
    expect(get(f, f.pc).flags.deflect_ready).toBe(true);
    expect(get(f, f.pc).reaction_used).toBe(true);
  });

  it('lets Uncanny Dodge go and spends nothing', async () => {
    Math.random = () => NAT_20;
    const { f } = await goblinFight(ROGUE);
    expect((await act(f, { kind: 'end_turn', actor_id: f.pc })).status).toBe(200);
    const card = await nextCard(f);
    expect((await answer(card, 'pass')).status).toBe(200);
    await settles(f);
    expect(get(f, f.pc).flags.uncanny_dodge_ready).toBeUndefined();
    expect(get(f, f.pc).reaction_used).toBe(false);
  });

  it("asks on a card during the player's own move, before the window's reply", async () => {
    Math.random = () => NAT_20;
    const { f, goblin } = await goblinFight(ROGUE);
    // Rook walks away from the goblin, whose opportunity attack hits: Uncanny Dodge is offered mid-move.
    const moving = act(f, { kind: 'move', actor_id: f.pc, to: { x: 4, y: 5 } });
    const card = await nextCard(f);
    expect(card).toMatchObject({ reactor_id: f.pc, trigger_id: goblin });
    expect(card.options.map((o) => o.id)).toEqual(['uncanny_dodge', 'pass']);
    expect((await answer(card, 'uncanny_dodge')).status).toBe(200);
    const moved = await moving;
    expect(moved.status).toBe(200);
    expect(moved.body.move).toMatchObject({ position: { x: 4, y: 5 }, opportunity_attacks: [{ id: goblin }] });
    expect(moved.body.log.some((e: { kind: string; actor_id: number }) => e.actor_id === f.pc && /Uncanny Dodge|braces/.test(JSON.stringify(e)))).toBe(true);
    expect(get(f, f.pc).flags.uncanny_dodge_ready).toBe(true);
  });

  it('leaves out every offer that is not a reaction a follow-up call can take', async () => {
    const { f, goblin } = await goblinFight(ROGUE);
    const encounter = encounterRow(f);
    const cards = offerCards(db, encounter, {
      attacker_id: goblin,
      target_id: f.pc,
      hit: true,
      reactions_available: [{ action: 'uncanny_dodge', name: 'Uncanny Dodge', hint: 'Rook may halve it: use_action {action_name: "uncanny_dodge"}.', holder_id: f.pc }],
      ...({
        bardic_inspiration_available: { die: 6, hint: 'pass inspiration true on the next attack' },
        persistent_rage_available: [{ hint: 'use_action rage' }],
        boosts_available: [{ id: 'b1', name: 'Lucky', describe: '+1', uses_left: 1 }],
        flurry_strikes_left: 1,
        cleave_available: { targets: [goblin] },
      } as object),
    });
    expect(cards).toHaveLength(1);
    expect(cards[0]!.options.map((o) => o.id)).toEqual(['uncanny_dodge']);
    expect(JSON.stringify(cards[0]!.options)).not.toMatch(/inspiration|rage|boost|flurry|cleave/i);
    // A foe holding an offer gets no card: only party members the player clicks for are asked.
    expect(offerCards(db, encounter, { attacker_id: f.pc, target_id: goblin, hit: true, reactions_available: [{ action: 'uncanny_dodge', name: 'Uncanny Dodge', hint: '', holder_id: goblin }] })).toEqual([]);
  });
});

describe('what a card and its event carry', () => {
  it('names no AC, DC, foe hit points or DM wording', async () => {
    Math.random = () => NAT_20;
    const events: GameEvent[] = [];
    const unsubscribe = bus.subscribe((event) => {
      if (event.kind === 'pending_reaction' || event.kind === 'reaction_answered') events.push(event);
    });
    const { f, goblin } = await goblinFight(ROGUE);
    // Distinctive numbers that must not reach the card: the foe's AC and hit points.
    db.prepare('UPDATE combatant SET ac = 48271, hp_max = 739461, hp_current = 618352 WHERE id = ?').run(goblin);
    expect((await act(f, { kind: 'end_turn', actor_id: f.pc })).status).toBe(200);
    const card = await nextCard(f);
    const loaded = (await getJson(`/api/campaigns/${f.campaignId}/reactions`)).body;
    await answer(card, 'pass');
    await settles(f);
    unsubscribe();

    const ghostly = await ghoulFight();
    db.prepare('UPDATE combatant SET ac = 48271, hp_max = 739461, hp_current = 618352 WHERE id = ?').run(ghostly.ghoul);
    order(ghostly.f, [ghostly.f.pc, ghostly.ghoul, ghostly.sella, ghostly.tam]);
    const seen: GameEvent[] = [];
    const listening = bus.subscribe((event) => {
      if (event.kind === 'pending_reaction') seen.push(event);
    });
    expect((await act(ghostly.f, { kind: 'end_turn', actor_id: ghostly.f.pc })).status).toBe(200);
    const opportunity = await nextCard(ghostly.f);
    await answer(opportunity, 'pass');
    await settles(ghostly.f);
    listening();

    const surfaces = [card, loaded, opportunity, ...events.map((e) => ({ text: e.text, payload: e.payload })), ...seen.map((e) => ({ text: e.text, payload: e.payload }))];
    expect(events.map((e) => e.kind)).toEqual(['pending_reaction', 'reaction_answered']);
    for (const surface of surfaces) {
      // Timestamps aside, which may hold any digits.
      const json = JSON.stringify(surface, (key, value: unknown) => (/_at$|^ts$/.test(key) ? undefined : value));
      expect(json).not.toMatch(/48271|739461|618352/);
      expect(json).not.toMatch(/\bAC\b|\bDC\b|hit points|\bHP\b/);
    }
    // The words the player reads: no tool, parameter, call or DM.
    for (const shown of [card, opportunity]) {
      const words = [shown.trigger, ...shown.options.flatMap((o) => [o.label, o.does])];
      for (const text of words) expect(text, text).not.toMatch(/\b[a-z]+_[a-z0-9_]+\b|\{|\b(?:re-?call|call|pass)\b|\bDM\b|out of turn/i);
    }
  });
});

describe('watching', () => {
  it('raises no card and takes the party`s opportunity attack with its first melee attack', async () => {
    Math.random = () => NAT_1;
    const { f, ghoul, sella, tam } = await ghoulFight();
    order(f, [f.pc, ghoul, sella, tam]);
    const from = lastLogId(f);
    // Watching stops once the Ghoul's turn is over, so the drive hands Sella back to the player.
    const unsubscribe = bus.subscribe((event) => {
      if (event.kind !== 'combat' || event.campaign_id !== f.campaignId) return;
      const payload = event.payload as { tool?: string; state?: { active?: { id: number } } };
      if (payload.tool === 'advance_turn' && payload.state?.active?.id === sella) setWatch(db, f.campaignId, false);
    });
    expect((await act(f, { kind: 'watch', on: true })).status).toBe(200);
    await settles(f);
    unsubscribe();
    expect(cardsIn(f.campaignId)).toEqual([]);
    const swings = opportunityBy(f, from, f.pc);
    expect(swings.map((e) => e.target_id)).toEqual([ghoul]);
    expect(swings[0]!.text).toContain('Greatsword');
  });

  it('lets an open card go the moment watching is switched on', async () => {
    Math.random = () => NAT_1;
    const { f, ghoul, sella, tam } = await ghoulFight();
    order(f, [f.pc, ghoul, sella, tam]);
    const from = lastLogId(f);
    expect((await act(f, { kind: 'end_turn', actor_id: f.pc })).status).toBe(200);
    const card = await nextCard(f);
    // Turned on and straight off again: the switch answers the card, and the drive hands the next party turn back.
    expect((await act(f, { kind: 'watch', on: true })).status).toBe(200);
    expect((await act(f, { kind: 'watch', on: false })).status).toBe(200);
    expect(cardsIn(f.campaignId)[0]).toMatchObject({ id: card.id, choice: 'pass', source: 'auto' });
    await settles(f);
    expect(opportunityBy(f, from, f.pc)).toEqual([]);
    expect(get(f, ghoul).x).toBeGreaterThanOrEqual(9);
  });
});

describe('a restart', () => {
  it('lets an open card go, says so in the fight log, and drives the fight on', async () => {
    Math.random = () => NAT_1;
    const { f, ghoul, sella, tam } = await ghoulFight();
    order(f, [ghoul, sella, f.pc, tam]);
    // What a process that died mid-card leaves behind: the Ghoul's move paused at Borg's reach, and the card.
    const paused = moveToken(db, { campaign_id: f.campaignId, combatant_id: ghoul, to: { x: 9, y: 5 } });
    expect(paused.paused_for_reactions?.map((p) => p.id)).toEqual([f.pc]);
    const orphan = createPendingReaction(db, encounterRow(f), opportunityCard(db, get(f, f.pc), get(f, ghoul))!);
    const from = lastLogId(f);

    const restarted = await startHttpServer(db, { port: 0, secret: SECRET });
    await settles(f);
    await restarted.close();
    expect(cardsIn(f.campaignId)).toEqual([expect.objectContaining({ id: orphan.id, choice: 'pass', source: 'auto' })]);
    const after = logSince(f, from);
    const line = after.find((e) => e.kind === 'note' && e.actor_id === f.pc);
    expect(line?.text).toBe("Borg let the moment pass (Ghoul is leaving Borg's reach): the game restarted while that reaction waited.");
    expect(after.findIndex((e) => e === line)).toBe(0);
    // Driven on: the Ghoul went on to Tam without a second card, and the turn came round to Sella.
    expect(get(f, ghoul).x).toBeGreaterThanOrEqual(9);
    expect(get(f, f.pc).reaction_used).toBe(false);
    expect(activeId(f)).toBe(sella);
  });
});

describe('a chat-run fight', () => {
  it('raises no card, and the DM`s replies still carry the offers as before', async () => {
    const f = await openFight([{ creature: 'Goblin Warrior' }], { pc: ROGUE, driver: 'chat' });
    const goblin = f.foe('Goblin Warrior');
    toughen(f.pc);
    place(f.pc, 5, 5);
    place(goblin, 6, 5);
    order(f, [goblin, f.pc]);
    const events: string[] = [];
    const unsubscribe = bus.subscribe((event) => events.push(event.kind));
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    const client = new Client({ name: 'test', version: '0.0.0' });
    await Promise.all([createGameServer(db).connect(serverTransport), client.connect(clientTransport)]);
    const call = async (name: string, args: Record<string, unknown>): Promise<string> =>
      replyText(await client.callTool({ name, arguments: { campaign_id: f.campaignId, ...args } }));

    const moved = await call('move_token', { combatant_id: goblin, to: { x: 10, y: 5 } });
    expect(moved).toContain(`- Move paused for reactions from #${f.pc} Rook; remaining target (10,5).`);
    expect(moved).toContain(
      '- Rook may take an opportunity attack against Goblin Warrior as they leave its reach; resolve it with attack {out_of_turn: true, reason: ...} or pass waive_reactions to move_token to let it go, then call move_token again to continue.',
    );
    const hit = await call('attack', { attacker_id: goblin, target_id: f.pc, action_name: 'Scimitar', roll: { total: 30, natural: 12 } });
    expect(hit).toContain(
      '- Uncanny Dodge: Rook may halve the damage of the next attack it sees: use_action {action_name: "uncanny_dodge"} before that attack, which spends its reaction.',
    );
    await client.close();
    unsubscribe();
    expect(cardsIn(f.campaignId)).toEqual([]);
    expect(events).not.toContain('pending_reaction');
  });
});

describe('owner rulings', () => {
  it('has goblins and hobgoblins rob a beaten party and gnolls kill it', () => {
    expect(defeatKind(statBlockFor('Goblin Warrior'))).toBe('robbed');
    expect(defeatKind(statBlockFor('Goblin Boss'))).toBe('robbed');
    expect(defeatKind(statBlockFor('Hobgoblin Warrior'))).toBe('robbed');
    expect(defeatKind(statBlockFor('Hobgoblin Captain'))).toBe('robbed');
    expect(defeatKind(statBlockFor('Gnoll Warrior'))).toBe('killed');
    // The mindless and swarm rules still come first.
    expect(defeatKind(statBlockFor('Zombie'))).toBe('killed');
    expect(defeatKind(statBlockFor('Swarm of Bats'))).toBe('left');
  });

  it("hides a foe's AC from the player's state, the act reply and the snapshot while numbers are hidden", async () => {
    const { f, goblin } = await goblinFight(ROGUE);
    db.prepare('UPDATE combatant SET ac = 37 WHERE id = ?').run(goblin);
    const pcAc = get(f, f.pc).ac;
    const acOf = (state: { combatants: Array<{ id: number; ac: number | null }> }, id: number): number | null =>
      state.combatants.find((c) => c.id === id)!.ac;

    const snapshot = async (): Promise<{ combatants: Array<{ id: number; ac: number | null }> }> => {
      const socket = new WebSocket(`ws://127.0.0.1:${port}/ws`);
      await new Promise<void>((resolve) => socket.once('open', () => resolve()));
      const message = new Promise<{ data: { encounter: { combatants: Array<{ id: number; ac: number | null }> } } }>((resolve) =>
        socket.on('message', (raw) => {
          const parsed = JSON.parse(String(raw)) as { type: string };
          if (parsed.type === 'snapshot') resolve(parsed as never);
        }),
      );
      socket.send(JSON.stringify({ type: 'subscribe', campaignId: f.campaignId }));
      const got = await message;
      socket.close();
      return got.data.encounter;
    };

    for (const mode of ['hidden', 'shown'] as const) {
      updateSettings(db, f.campaignId, { dc_disclosure: mode });
      const foeAc = mode === 'hidden' ? null : 37;
      const player = getBattleState(db, f.campaignId, true)!;
      const reply = (await act(f, { kind: 'resume' })).body.state;
      const pushed = await snapshot();
      for (const state of [player, reply, pushed]) {
        expect(acOf(state, goblin)).toBe(foeAc);
        expect(acOf(state, f.pc)).toBe(pcAc);
      }
      if (mode === 'hidden') expect(JSON.stringify(player)).not.toMatch(/"ac":37\b/);
      const dm = getBattleState(db, f.campaignId, false)!;
      expect(acOf(dm, goblin)).toBe(37);
      expect(acOf(dm, f.pc)).toBe(pcAc);
    }
  });
});

describe('homebrew', () => {
  it('lets a party member make the opportunity attack with a homebrew weapon', async () => {
    Math.random = () => NAT_1;
    const { f, ghoul, sella, tam } = await ghoulFight();
    const character = get(f, f.pc).character_id!;
    db.prepare('UPDATE character SET inventory_json = ? WHERE id = ?').run('[]', character);
    addItem(db, {
      campaign_id: f.campaignId,
      character_id: character,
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
    order(f, [f.pc, ghoul, sella, tam]);
    const from = lastLogId(f);
    expect((await act(f, { kind: 'end_turn', actor_id: f.pc })).status).toBe(200);
    const card = await nextCard(f);
    expect(card.options.map((o) => o.label)).toContain('Attack with Cinderbrand');
    expect((await answer(card, 'attack:Cinderbrand')).status).toBe(200);
    await settles(f);
    const swings = opportunityBy(f, from, f.pc);
    expect(swings).toHaveLength(1);
    expect(swings[0]!.text).toContain('Cinderbrand');
    expect(get(f, f.pc).reaction_used).toBe(true);
  });
});
