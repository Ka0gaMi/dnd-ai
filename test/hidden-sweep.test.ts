// The sweep: a planted creature with a five-digit id is driven through the window's routes in every role it can
// take while unseen, and everything the player can read is scanned for its name, its id and its numbers.
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import WebSocket from 'ws';
import { sweepDone } from '../src/combat/act.js';
import { statBlockFor } from '../src/combat/encounter.js';
import { attack, endEncounter, startEncounter, useAction } from '../src/combat/engine.js';
import type { BattleMap } from '../src/combat/map.js';
import { activeEncounter, combatLog, insertCombatant, listCombatants, type EncounterRow } from '../src/combat/state.js';
import { bus } from '../src/core/bus.js';
import { campaignSnapshot, createCampaign, getCharacterSheet } from '../src/core/campaign.js';
import {
  awardXp,
  createCharacter,
  createCompanion,
  levelUp,
  levelUpOptions,
  type CreateCharacterInput,
  type LevelUpChoices,
} from '../src/core/character.js';
import { resolvePendingRoll, type PendingRollRow } from '../src/core/rolls.js';
import type { Ability } from '../src/core/rules.js';
import { openDb, type Db } from '../src/db/connection.js';
import { fightRecord } from '../src/skirmish/record.js';
import { classLevelRow, findClass, findSpecies, skillChoiceGroups } from '../src/srd/lookup.js';
import { HOST, startHttpServer } from '../src/transport/http.js';

process.env.DND_AI_PORTRAITS_DIR ??= mkdtempSync(join(tmpdir(), 'dnd-portraits-hidden-sweep-'));

/** The planted creature: a Bandit by its stat block, under a name no reply could carry by chance. */
const PLANTED = 'Zorvexquillian';
/** Its partner, always seen: a Bandit Captain whose name holds the planted one's, as "Dire Wolf" holds "Wolf". */
const PARTNER = 'Zorvexquillian Captain';
/** Hit points, Armor Class, its action's save DC and its initiative: numbers nothing else in a reply can be. */
const HP = 54321;
const AC = 12345;
const DC = 13579;
const INITIATIVE = 31337;
const NUMBERS = [HP, AC, DC, INITIATIVE].map(String);
const realRandom = Math.random;

type Way = 'table' | 'invisible hidden' | 'invisible' | 'seen';
const WAYS: Way[] = ['table', 'invisible hidden', 'invisible', 'seen'];

let db: Db;
let base: string;
let wsUrl: string;
let stop: () => Promise<void>;

beforeAll(async () => {
  db = openDb(':memory:');
  // Every other combatant numbers from 100001, so a five-digit number in a reply is a planted creature's id and nothing else.
  db.prepare("INSERT INTO sqlite_sequence (name, seq) VALUES ('combatant', 100000)").run();
  const started = await startHttpServer(db, { port: 0, secret: 'hiddensweep0123456789abcdef01234' });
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

const tick = (ms = 5): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

interface Seen {
  surface: string;
  text: string;
  status: number;
  json?: unknown;
}

/** Pins every die: each call to Math.random hands out the next value, the last one repeating. */
function dice(...values: number[]): void {
  let i = 0;
  Math.random = () => values[Math.min(i++, values.length - 1)]!;
}
/** The dice library reads Math.random as a 32-bit draw and takes it modulo the die's size: 19 reads 20 on a d20, 0 reads 1. */
const NAT20 = 19.5 / 2 ** 32;
const NAT1 = 0.5 / 2 ** 32;

// --- the party --------------------------------------------------------------------------------------------------

const ABILITIES = { str: 15, dex: 14, con: 13, int: 12, wis: 12, cha: 10 };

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
  awardXp(db, { campaign_id: campaignId, character_id: characterId, amount: [0, 300, 900, 2700, 6500][level - 1]! });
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

/** A Human of this class at this level, armed as given; casters take the cantrips and spells named. */
function hero(cls: string, name: string, level: number, subclass: string, gear: string[], magic: { cantrips?: string[]; spells?: string[] } = {}) {
  return (campaignId: number): void => {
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
      ...(casting ? { cantrips: magic.cantrips ?? [], spells: magic.spells ?? [] } : {}),
    } as CreateCharacterInput).character!.id;
    climbTo(campaignId, id, level, subclass);
    db.prepare('UPDATE character SET inventory_json = ? WHERE id = ?').run(JSON.stringify(gear.map((item) => ({ name: item, qty: 1, equipped: true }))), id);
  };
}

const FIGHTER = hero('fighter', 'Borg', 1, '', ['Greataxe']);
const WIZARD = hero('wizard', 'Mira', 1, '', ['Quarterstaff'], { cantrips: ['Fire Bolt', 'Light', 'Mage Hand'], spells: ['Burning Hands', 'Magic Missile', 'Shield', 'Sleep'] });
const MONK = hero('monk', 'Kai', 3, 'Warrior of the Open Hand', []);
const ROGUE = hero('rogue', 'Rook', 5, 'Thief', ['Shortsword']);

// --- one fight ------------------------------------------------------------------------------------------------------

const openMap = (w = 20, h = 10): BattleMap => ({ w, h, rows: Array.from({ length: h }, () => '.'.repeat(w)), features: [] });

interface Fight {
  campaignId: number;
  encounterId: number;
  pc: number;
  companion: number;
  partner: number;
  planted: number;
  how: Way;
  seen: Seen[];
  close: () => Promise<void>;
}

/** The player's socket from the subscription on; closing it resubscribes and waits, so every event sent has arrived. */
async function playerSocket(campaignId: number, seen: Seen[]): Promise<() => Promise<void>> {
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
    seen.push({ surface: `ws ${message.type}${message.event ? ` ${message.event.kind}` : ''}`, text, status: 0 });
    if (message.type === 'snapshot') arrived();
  });
  await new Promise<void>((resolve, reject) => {
    socket.once('error', reject);
    socket.once('open', () => resolve());
  });
  await subscribe();
  return async () => {
    await subscribe();
    socket.close();
  };
}

async function call(f: Fight, method: string, url: string, body?: unknown): Promise<Seen> {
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
  const one = { surface: `${method} ${url} ${body === undefined ? '' : JSON.stringify(body)}`, status: res.status, text, json };
  f.seen.push(one);
  return one;
}

const openPending = (campaignId: number): PendingRollRow | undefined =>
  db.prepare('SELECT * FROM pending_roll WHERE campaign_id = ? AND resolved_at IS NULL ORDER BY id').get(campaignId) as PendingRollRow | undefined;

/** Answers every roll card through the window's routes while the promise runs, as a player clicking at once. */
async function answering<T>(f: Fight, running: Promise<T>): Promise<T> {
  let done = false;
  let failed: unknown;
  const settled = running.then(
    (value) => {
      done = true;
      return value;
    },
    (err: unknown) => {
      done = true;
      failed = err;
      return undefined;
    },
  );
  for (let tries = 0; tries < 2000 && !done; tries += 1) {
    const row = openPending(f.campaignId);
    if (row) {
      await call(f, 'GET', `/api/campaigns/${f.campaignId}/pending-rolls`);
      await call(f, 'POST', `/api/rolls/${row.id}/resolve`, {});
    } else await tick(2);
  }
  const value = await settled;
  await sweepDone(f.campaignId);
  if (failed) throw failed;
  return value as T;
}

/** One window action, its roll cards answered through the routes. */
const act = (f: Fight, body: Record<string, unknown>): Promise<Seen> =>
  answering(f, call(f, 'POST', `/api/campaigns/${f.campaignId}/combat/act`, body));

/** An engine call the DM's side makes (a foe's own action), its party cards answered through the routes. */
const engine = <T>(f: Fight, running: () => Promise<T>): Promise<T | null> => answering(f, running().catch(() => null));

const place = (id: number, x: number, y: number): void => {
  db.prepare('UPDATE combatant SET x = ?, y = ? WHERE id = ?').run(x, y, id);
};

/** The initiative order exactly as listed, the turn handed fresh to the one at `start`. */
function order(f: Fight, ids: number[], start = 0): void {
  ids.forEach((id, i) => db.prepare('UPDATE combatant SET initiative_order = ? WHERE id = ?').run(i, id));
  db.prepare('UPDATE encounter SET turn_index = ? WHERE id = ?').run(start, f.encounterId);
  db.prepare(
    "UPDATE combatant SET action_used = 0, bonus_used = 0, reaction_used = 0, movement_left = speed, flags_json = json_remove(json_remove(json_remove(COALESCE(flags_json, '{}'), '$.attacks_used'), '$.turn_done'), '$.cleaved') WHERE id = ?",
  ).run(ids[start]!);
}

function toughen(id: number, hp = 300): void {
  db.prepare('UPDATE combatant SET hp_max = ?, hp_current = ? WHERE id = ?').run(hp, hp, id);
  db.prepare('UPDATE character SET hp_max = ?, hp_current = ? WHERE id = (SELECT character_id FROM combatant WHERE id = ?)').run(hp, hp, id);
}

/** How the planted creature is unseen, put back after anything that may have changed it. */
function hide(f: Fight): void {
  const how = f.how;
  db.prepare(
    `UPDATE combatant SET visible = ?, alive = 1, flags_json = ${how === 'invisible hidden' ? `json_set(COALESCE(flags_json, '{}'), '$.hidden', json('true'))` : `json_remove(COALESCE(flags_json, '{}'), '$.hidden')`}, conditions_json = ? WHERE id = ?`,
  ).run(how === 'table' ? 0 : 1, how === 'invisible' || how === 'invisible hidden' ? '["invisible"]' : '[]', f.planted);
  db.prepare('UPDATE effect SET active = 0 WHERE target_id = ?').run(f.planted);
}

/** A fight against the partner, with the planted creature inserted under its five-digit id. */
async function openFight(how: Way, plantedId: number, pc: (campaignId: number) => void, companion = false): Promise<Fight> {
  const campaignId = createCampaign(db, {
    name: 'Hidden sweep',
    story_shape: 'sandbox',
    settings: { player_rolls: 'none', dc_disclosure: 'shown' },
  }).campaign_id;
  pc(campaignId);
  if (companion) {
    createCompanion(db, {
      campaign_id: campaignId,
      name: 'Sella',
      source: { class: 'Cleric', species: 'Human', background: 'Acolyte', cantrips: ['Sacred Flame', 'Guidance', 'Thaumaturgy'] },
    });
  }
  const opening = bus.subscribe((event) => {
    if (event.kind !== 'pending_roll') return;
    try {
      resolvePendingRoll(db, (event.payload as PendingRollRow).id);
    } catch {
      // Answered already.
    }
  });
  await startEncounter(db, {
    campaign_id: campaignId,
    seed: 5,
    terrain: 'road',
    size: 'small',
    enemies: [{ creature: 'Bandit Captain', name: PARTNER }],
    driver: 'window',
  });
  opening();
  const encounterId = activeEncounter(db, campaignId)!.id;
  db.prepare('UPDATE encounter SET map_json = ? WHERE id = ?').run(JSON.stringify(openMap()), encounterId);
  const inserted = insertCombatant(db, {
    encounter_id: encounterId,
    kind: 'monster',
    stat_block: statBlockFor('Bandit'),
    name: PLANTED,
    team: 'enemy',
    initiative: INITIATIVE,
    x: 15,
    y: 8,
    size: 'M',
    hp_current: HP,
    hp_max: HP,
    ac: AC,
    speed: 30,
    visible: true,
  });
  // Moved to its five-digit id at once, before anything refers to it: every later row numbers above the highest of these.
  db.prepare('UPDATE combatant SET id = ? WHERE id = ?').run(plantedId, inserted);
  const planted = plantedId;
  expect(listCombatants(db, encounterId).some((c) => c.id === planted)).toBe(true);
  const all = listCombatants(db, encounterId);
  const f: Fight = {
    campaignId,
    encounterId,
    pc: all.find((c) => c.kind === 'pc')!.id,
    companion: all.find((c) => c.kind === 'companion')?.id ?? -1,
    partner: all.find((c) => c.name === PARTNER)!.id,
    planted,
    how,
    seen: [],
    close: async () => undefined,
  };
  toughen(f.pc);
  toughen(f.partner);
  if (f.companion > 0) toughen(f.companion);
  if (how !== 'seen') hide(f);
  f.close = await playerSocket(campaignId, f.seen);
  return f;
}

/** The player's roll cards on or off: off, the pinned dice decide; on, the cards go out and are answered through the routes. */
function cards(f: Fight, on: boolean): void {
  db.prepare("UPDATE campaign SET settings_json = json_set(settings_json, '$.player_rolls', ?) WHERE id = ?").run(on ? 'all' : 'none', f.campaignId);
}

/** Whether the window may name the planted creature as a target: the marker and the seen one, never one left out. */
const aimable = (f: Fight): boolean => f.how === 'invisible' || f.how === 'seen';

/** Everything the player can read at the end of a fight: the routes' replies and the closing socket's events. */
async function collect(f: Fight): Promise<Seen[]> {
  await call(f, 'GET', `/api/campaigns/${f.campaignId}/combat-log`);
  await call(f, 'GET', `/api/campaigns/${f.campaignId}/combat-log?encounter=${f.encounterId}`);
  await call(f, 'GET', `/api/campaigns/${f.campaignId}/rolls?limit=200&include_undone=1`);
  await call(f, 'GET', `/api/campaigns/${f.campaignId}/pending-rolls`);
  await call(f, 'GET', `/api/campaigns/${f.campaignId}/reactions`);
  await call(f, 'GET', '/api/skirmishes');
  f.seen.push({ surface: 'campaign snapshot', text: JSON.stringify(campaignSnapshot(db, f.campaignId, { forPlayer: true })), status: 0 });
  await f.close();
  return f.seen;
}

/** A combatant's own record of the fight, as the skirmish screen reads it. */
function record(f: Fight): Seen {
  const encounter = db.prepare('SELECT * FROM encounter WHERE id = ?').get(f.encounterId) as EncounterRow;
  return { surface: 'fight record', text: JSON.stringify(fightRecord(db, encounter)), status: 0 };
}

// --- the scan -------------------------------------------------------------------------------------------------------

/**
 * The places a marker's id may stand: its entry, the attack candidates, its masked turn, the party's own attack on it
 * (the log line, the roll card's context, the Cleave field), and the reaction card its hit raised.
 */
function withoutMarkerPlaces(text: string, id: number): string {
  return text
    .replace(new RegExp(`\\{"id":${id},"x":-?\\d+,"y":-?\\d+,"team":"enemy","unseen":true\\}`, 'g'), '{marker}')
    .replace(new RegExp(`\\\\?"candidates\\\\?":\\[[\\d,]*\\]`, 'g'), '"candidates":[]')
    .replace(new RegExp(`\\\\?"active\\\\?":\\{\\\\?"id\\\\?":${id},`, 'g'), '"active":{')
    .replace(new RegExp(`\\\\?"target_id\\\\?":${id},\\\\?"kind\\\\?":\\\\?"attack\\\\?"`, 'g'), '"kind":"attack"')
    // The party's own roll card on it names it as the roll's target in the card's context.
    .replace(new RegExp(`(\\\\?"step\\\\?":\\\\?"(?:attack|damage)\\\\?",\\\\?"actor_id\\\\?":\\d+,)\\\\?"target_id\\\\?":${id}`, 'g'), '$1')
    .replace(new RegExp(`\\\\?"trigger_id\\\\?":${id}(?=[,}])`, 'g'), '"trigger_id":0')
    .replace(new RegExp(`(\\\\?"field\\\\?":\\\\?"cleave_from\\\\?"[^}]*\\\\?"value\\\\?":)${id}`, 'g'), '$10');
}

/** Where a pattern stands in a text, with a little of what is around it. */
function around(text: string, pattern: RegExp | string): string {
  const at = typeof pattern === 'string' ? text.indexOf(pattern) : text.search(pattern);
  return text.slice(Math.max(0, at - 120), at + 60);
}

/** What one copy gives away: the planted name outside the partner's, its id, its numbers, or the partner renamed. */
function leaks(f: Fight, surfaces: Seen[]): string[] {
  const found: string[] = [];
  for (const one of surfaces) {
    const own = one.text.split(PARTNER).join('<partner>');
    // An Invisible hider that strikes gives itself away and is a marker from then on, so it is judged as one.
    const text = f.how === 'invisible' || f.how === 'invisible hidden' ? withoutMarkerPlaces(own, f.planted) : own;
    if (text.includes(PLANTED)) found.push(`${one.surface}: name in ${around(text, PLANTED)}`);
    for (const n of NUMBERS) {
      const re = new RegExp(`\\b${n}\\b`);
      if (re.test(text)) found.push(`${one.surface}: ${n} in ${around(text, re)}`);
    }
    const id = new RegExp(`\\b${f.planted}\\b`);
    if (id.test(text)) found.push(`${one.surface}: id in ${around(text, id)}`);
    if (/[Ss]omething unseen Captain|[Ss]omething unseen's Captain/.test(one.text)) found.push(`${one.surface}: partner renamed`);
  }
  return found;
}

/** The planted creature seen: its name, id and numbers are told as any foe's are, so the scan above can fail. */
function told(f: Fight, surfaces: Seen[]): { name: boolean; id: boolean; numbers: string[] } {
  const all = surfaces.map((one) => one.text.split(PARTNER).join('<partner>')).join('\n');
  return {
    name: all.includes(PLANTED),
    id: new RegExp(`\\b${f.planted}\\b`).test(all),
    numbers: NUMBERS.filter((n) => new RegExp(`\\b${n}\\b`).test(all)),
  };
}

function judge(f: Fight, surfaces: Seen[], expected: { numbers: string[] }): void {
  if (f.how === 'seen') {
    const shown = told(f, surfaces);
    expect(shown.name).toBe(true);
    expect(shown.id).toBe(true);
    for (const n of expected.numbers) expect(shown.numbers).toContain(n);
    return;
  }
  expect(leaks(f, surfaces)).toEqual([]);
}

// --- the fights -----------------------------------------------------------------------------------------------------

const MASTERIES: Array<[string, string]> = [
  ['Greataxe', 'Cleave'],
  ['Greatsword', 'Graze'],
  ['Scimitar', 'Nick'],
  ['Warhammer', 'Push'],
  ['Mace', 'Sap'],
  ['Club', 'Slow'],
  ['Quarterstaff', 'Topple'],
  ['Shortsword', 'Vex'],
];

function wield(f: Fight, weapon: string): void {
  db.prepare('UPDATE character SET inventory_json = ? WHERE campaign_id = ? AND is_pc = 1').run(
    JSON.stringify([{ name: weapon, qty: 1, equipped: true }]),
    f.campaignId,
  );
  const row = db.prepare('SELECT id, features_json FROM character WHERE campaign_id = ? AND is_pc = 1').get(f.campaignId) as { id: number; features_json: string };
  const features = JSON.parse(row.features_json) as Array<{ name: string; mechanics?: Record<string, unknown> }>;
  const feature = features.find((one) => one.name === 'Weapon Mastery');
  if (feature) feature.mechanics = { ...feature.mechanics, mastery_weapons: [weapon] };
  db.prepare('UPDATE character SET features_json = ? WHERE id = ?').run(JSON.stringify(features), row.id);
}

/** The Fighter's fight: every weapon mastery, an archer's rushed shot, a shove, a grapple and a drag, a Help, a save spell. */
async function fighterFight(how: Way, id: number): Promise<{ f: Fight; seen: Seen[] }> {
  const f = await openFight(how, id, FIGHTER, true);
  const target = aimable(f) ? f.planted : f.partner;
  for (const [weapon] of MASTERIES) {
    for (const roll of [NAT20, NAT1]) {
      wield(f, weapon);
      if (how !== 'seen') hide(f);
      place(f.pc, 5, 5);
      place(f.partner, 6, 5);
      place(f.planted, 6, 6);
      place(f.companion, 1, 1);
      order(f, [f.pc, f.partner, f.planted, f.companion]);
      await call(f, 'GET', `/api/campaigns/${f.campaignId}/combat/preview/attack?actor=${f.pc}&target=${target}&action=${encodeURIComponent(weapon)}`);
      dice(roll);
      const swing = await act(f, { kind: 'attack', actor_id: f.pc, target_id: target, action_name: weapon });
      expect(swing.status).toBe(200);
      if (weapon === 'Greataxe' && roll === NAT20) {
        // The Cleave on into the creature beside the first: the marker or the seen one is offered, the one left out is not.
        const other = target === f.planted ? f.partner : f.planted;
        dice(NAT20);
        const cleave = await act(f, { kind: 'attack', actor_id: f.pc, target_id: other, action_name: weapon, cleave_from: target });
        expect(cleave.status, cleave.text).toBe(aimable(f) || other === f.partner ? 200 : 409);
        const undo = await call(f, 'POST', `/api/campaigns/${f.campaignId}/combat/undo`);
        expect([200, 409]).toContain(undo.status);
      }
    }
  }
  // The archer: the planted creature stands 5 ft away while the shot goes at the partner.
  wield(f, 'Longbow');
  if (how !== 'seen') hide(f);
  place(f.pc, 5, 5);
  place(f.planted, 5, 6);
  place(f.partner, 12, 5);
  order(f, [f.pc, f.partner, f.planted, f.companion]);
  const preview = await call(f, 'GET', `/api/campaigns/${f.campaignId}/combat/preview/attack?actor=${f.pc}&target=${f.partner}&action=Longbow`);
  expect(preview.status).toBe(200);
  expect((preview.json as { reasons: string[] }).reasons).toContain(
    `${how === 'seen' ? PLANTED : 'Something unseen'} is within 5 ft, so the shot is rushed`,
  );
  dice(NAT20);
  expect((await act(f, { kind: 'attack', actor_id: f.pc, target_id: f.partner, action_name: 'Longbow' })).status).toBe(200);

  // Shove (pushed and prone) and grapple, aimed at it; refused as nobody when it is left out.
  wield(f, 'Greataxe');
  for (const body of [
    { kind: 'use', action_name: 'shove', target_id: f.planted },
    { kind: 'use', action_name: 'shove', target_id: f.planted, shove_prone: true },
    { kind: 'use', action_name: 'grapple', target_id: f.planted },
  ]) {
    if (how !== 'seen') hide(f);
    place(f.pc, 5, 5);
    place(f.planted, 6, 5);
    order(f, [f.pc, f.partner, f.planted, f.companion]);
    dice(0.5, NAT1);
    const done = await act(f, { ...body, actor_id: f.pc });
    expect(done.status).toBe(aimable(f) ? 200 : 409);
  }
  // A drag: Borg holds it (grappled before it was lost to sight) and walks off with it.
  if (how !== 'seen') hide(f);
  place(f.pc, 5, 5);
  place(f.planted, 6, 5);
  place(f.partner, 15, 2);
  order(f, [f.pc, f.partner, f.planted, f.companion]);
  db.prepare(`UPDATE combatant SET flags_json = json_set(COALESCE(flags_json, '{}'), '$.grappling', json(?)) WHERE id = ?`).run(JSON.stringify([f.planted]), f.pc);
  db.prepare(`UPDATE combatant SET flags_json = json_set(COALESCE(flags_json, '{}'), '$.grappled_by', ?) WHERE id = ?`).run(f.pc, f.planted);
  await call(f, 'GET', `/api/campaigns/${f.campaignId}/combat/preview/move?actor=${f.pc}&x=3&y=5`);
  expect((await act(f, { kind: 'move', actor_id: f.pc, to: { x: 3, y: 5 } })).status).toBe(200);
  db.prepare(`UPDATE combatant SET flags_json = json_remove(COALESCE(flags_json, '{}'), '$.grappling') WHERE id = ?`).run(f.pc);
  db.prepare(`UPDATE combatant SET flags_json = json_remove(COALESCE(flags_json, '{}'), '$.grappled_by') WHERE id = ?`).run(f.planted);

  // Sella helps Borg against it, then lays Sacred Flame (a save spell) on it.
  if (how !== 'seen') hide(f);
  place(f.pc, 5, 5);
  place(f.companion, 5, 4);
  place(f.planted, 6, 4);
  order(f, [f.companion, f.pc, f.partner, f.planted], 0);
  const help = await act(f, { kind: 'use', actor_id: f.companion, action_name: 'help', target_id: f.pc, ally_target_id: f.planted });
  expect(help.status).toBe(aimable(f) ? 200 : 409);
  order(f, [f.companion, f.pc, f.partner, f.planted], 0);
  dice(NAT1);
  const flame = await act(f, { kind: 'use', actor_id: f.companion, action_name: 'Sacred Flame', spell: 'Sacred Flame', target_id: f.planted });
  expect(flame.status).toBe(aimable(f) ? 200 : 409);

  // Its own turn and its blows on Borg: a hit, a miss and a critical hit, then a grapple and a forced save.
  if (how !== 'seen') hide(f);
  place(f.pc, 5, 5);
  place(f.planted, 6, 5);
  place(f.companion, 1, 1);
  db.prepare('UPDATE combatant SET ac = 1 WHERE id = ?').run(f.pc);
  for (const roll of [0.5, NAT1, NAT20]) {
    order(f, [f.planted, f.pc, f.partner, f.companion], 0);
    dice(roll);
    await engine(f, () => attack(db, { campaign_id: f.campaignId, attacker_id: f.planted, target_id: f.pc, action_name: 'Scimitar' }));
  }
  order(f, [f.planted, f.pc, f.partner, f.companion], 0);
  dice(NAT1);
  await engine(f, () => useAction(db, { campaign_id: f.campaignId, actor_id: f.planted, action_name: 'grapple', target_id: f.pc }));
  cards(f, true);
  order(f, [f.planted, f.pc, f.partner, f.companion], 0);
  dice(0.3);
  await engine(f, () =>
    useAction(db, {
      campaign_id: f.campaignId,
      actor_id: f.planted,
      action_name: 'Venom Spit',
      target_id: f.pc,
      save_ability: 'con',
      save_dc: DC,
      damage_expr: '1d4',
      damage_type: 'poison',
    }),
  );
  // Borg's turn: he tries to break the grapple.
  order(f, [f.planted, f.pc, f.partner, f.companion], 1);
  dice(0.5);
  await act(f, { kind: 'use', actor_id: f.pc, action_name: 'escape_grapple' });
  // The escape's DC is the planted creature's: its card and its roll row carry it only where the party sees it.
  const escapeCards = db.prepare("SELECT dc FROM pending_roll WHERE campaign_id = ? AND purpose LIKE 'Escape%'").all(f.campaignId) as Array<{ dc: number | null }>;
  const escapeRows = db.prepare("SELECT dc FROM roll WHERE campaign_id = ? AND purpose LIKE 'Escape%'").all(f.campaignId) as Array<{ dc: number | null }>;
  expect(escapeCards.length).toBeGreaterThan(0);
  expect(escapeRows.length).toBeGreaterThan(0);
  for (const one of [...escapeCards, ...escapeRows]) {
    if (how === 'seen') expect(typeof one.dc).toBe('number');
    else expect(one.dc).toBeNull();
  }
  // One of Borg's own swings at it with the cards on: the card, its row and the reply name no AC of an unseen one.
  if (aimable(f)) {
    if (how !== 'seen') hide(f);
    wield(f, 'Greataxe');
    order(f, [f.planted, f.pc, f.partner, f.companion], 1);
    expect((await act(f, { kind: 'attack', actor_id: f.pc, target_id: f.planted, action_name: 'Greataxe' })).status).toBe(200);
  }
  cards(f, false);
  db.prepare(`UPDATE combatant SET flags_json = json_remove(COALESCE(flags_json, '{}'), '$.grappled_by') WHERE id = ?`).run(f.pc);
  db.prepare('UPDATE effect SET active = 0 WHERE target_id = ?').run(f.pc);
  db.prepare("UPDATE combatant SET conditions_json = '[]' WHERE id = ?").run(f.pc);

  // An opportunity attack as Borg walks out of its reach, then its own turn played by the engine.
  if (how !== 'seen') hide(f);
  place(f.pc, 5, 5);
  place(f.planted, 6, 5);
  place(f.partner, 15, 2);
  order(f, [f.pc, f.planted, f.partner, f.companion], 0);
  db.prepare('UPDATE combatant SET reaction_used = 0 WHERE id = ?').run(f.planted);
  dice(0.5);
  await call(f, 'GET', `/api/campaigns/${f.campaignId}/combat/preview/move?actor=${f.pc}&x=2&y=5`);
  expect((await act(f, { kind: 'move', actor_id: f.pc, to: { x: 2, y: 5 } })).status).toBe(200);
  await call(f, 'GET', `/api/campaigns/${f.campaignId}/tactics?from=${f.pc}&to=${f.planted}`);
  await call(f, 'GET', `/api/campaigns/${f.campaignId}/tactics?from=${f.planted}&to=${f.pc}`);
  dice(0.5);
  expect((await act(f, { kind: 'end_turn', actor_id: f.pc })).status).toBe(200);

  // Dropped to 0 by Borg where the window may aim at it; then the fight ends with it the only foe standing.
  if (aimable(f)) {
    if (how !== 'seen') hide(f);
    wield(f, 'Greataxe');
    place(f.pc, 5, 5);
    place(f.planted, 6, 5);
    order(f, [f.pc, f.planted, f.partner, f.companion]);
    db.prepare('UPDATE combatant SET hp_current = 1 WHERE id = ?').run(f.planted);
    dice(NAT20);
    expect((await act(f, { kind: 'attack', actor_id: f.pc, target_id: f.planted, action_name: 'Greataxe' })).status).toBe(200);
    expect(listCombatants(db, f.encounterId).find((c) => c.id === f.planted)!.hp_current).toBe(0);
    db.prepare('UPDATE combatant SET hp_current = ?, alive = 1 WHERE id = ?').run(HP, f.planted);
    if (how !== 'seen') hide(f);
  }
  db.prepare('UPDATE combatant SET alive = 0, hp_current = 0 WHERE id = ?').run(f.partner);
  endEncounter(db, { campaign_id: f.campaignId, outcome: 'victory' });
  await tick(20);
  // Every role the fight was to put it in happened: the stored log says so.
  const P = f.planted;
  const lines = combatLog(db, f.encounterId);
  const has = (kind: string, test: (e: (typeof lines)[number]) => boolean = () => true): boolean => lines.some((e) => e.kind === kind && test(e));
  expect(has('attack', (e) => e.actor_id === f.pc && e.target_id !== P && /within 5 ft/.test(e.text))).toBe(true);
  expect(has('move', (e) => JSON.stringify(e.payload).includes(`"dragged":[{"id":${P}`))).toBe(true);
  const blow = (e: (typeof lines)[number]): { hit?: boolean; critical?: boolean } => e.payload as { hit?: boolean; critical?: boolean };
  for (const [hit, critical] of [[true, false], [false, false], [true, true]] as const) {
    expect(has('attack', (e) => e.actor_id === P && e.target_id === f.pc && blow(e).hit === hit && blow(e).critical === critical)).toBe(true);
  }
  expect(has('attack', (e) => e.actor_id === P && (e.payload as { opportunity_attack?: boolean }).opportunity_attack === true)).toBe(true);
  expect(has('grapple', (e) => e.actor_id === P && e.target_id === f.pc && (e.payload as { applied?: boolean }).applied === true)).toBe(true);
  expect(has('action', (e) => e.actor_id === f.pc && (e.payload as { action?: string }).action === 'escape_grapple')).toBe(true);
  expect(has('save', (e) => e.actor_id === P && e.target_id === f.pc && e.text.includes(String(DC)))).toBe(true);
  expect(has('turn_start', (e) => e.actor_id === P)).toBe(true);
  expect(has('encounter_end')).toBe(true);
  if (aimable(f)) {
    for (const property of ['Cleave', 'Graze', 'Push', 'Sap', 'Slow', 'Topple', 'Vex']) {
      expect(has('mastery', (e) => e.target_id === P && (e.payload as { property?: string }).property === property)).toBe(true);
    }
    for (const kind of ['shove', 'grapple']) expect(has(kind, (e) => e.actor_id === f.pc && e.target_id === P)).toBe(true);
    expect(has('action', (e) => e.actor_id === f.companion && (e.payload as { against_id?: number }).against_id === P)).toBe(true);
    expect(has('save', (e) => e.actor_id === f.companion && e.target_id === P)).toBe(true);
    expect(has('kill', (e) => e.target_id === P)).toBe(true);
  } else {
    // A creature left out is never offered for the Cleave.
    expect(has('mastery', (e) => (e.payload as { property?: string }).property === 'Cleave' && JSON.stringify(e.payload).includes(String(P)))).toBe(false);
  }
  const seen = await collect(f);
  return { f, seen: [...seen, record(f)] };
}

/** The Wizard's fight: a spell attack, hit and miss, and an area spell that drops it. */
async function wizardFight(how: Way, id: number): Promise<{ f: Fight; seen: Seen[] }> {
  const f = await openFight(how, id, WIZARD);
  if (aimable(f)) {
    for (const roll of [NAT20, NAT1]) {
      if (how !== 'seen') hide(f);
      place(f.pc, 5, 5);
      place(f.planted, 9, 5);
      place(f.partner, 15, 2);
      order(f, [f.pc, f.partner, f.planted]);
      dice(roll);
      const bolt = await act(f, { kind: 'use', actor_id: f.pc, action_name: 'Fire Bolt', spell: 'Fire Bolt', target_id: f.planted });
      expect(bolt.status).toBe(200);
    }
  }
  // Burning Hands catches it and the partner beside it, and drops it.
  if (how !== 'seen') hide(f);
  place(f.pc, 5, 5);
  place(f.planted, 6, 5);
  place(f.partner, 7, 5);
  order(f, [f.pc, f.partner, f.planted]);
  db.prepare('UPDATE combatant SET hp_current = 1 WHERE id = ?').run(f.planted);
  dice(NAT1, 0.9);
  const hands = await act(f, { kind: 'use', actor_id: f.pc, action_name: 'Burning Hands', spell: 'Burning Hands', point: { x: 7, y: 5 } });
  expect(hands.status).toBe(200);
  expect(listCombatants(db, f.encounterId).find((c) => c.id === f.planted)!.hp_current).toBe(0);
  const lines = combatLog(db, f.encounterId);
  if (aimable(f)) {
    for (const hit of [true, false]) {
      expect(lines.some((e) => e.kind === 'attack' && e.target_id === f.planted && (e.payload as { spell?: string; hit?: boolean }).spell === 'Fire Bolt' && (e.payload as { hit?: boolean }).hit === hit)).toBe(true);
    }
  }
  expect(lines.some((e) => e.kind === 'save' && e.actor_id === f.pc && e.target_id === f.planted)).toBe(true);
  expect(lines.some((e) => e.kind === 'save' && e.actor_id === f.pc && e.target_id === f.partner)).toBe(true);
  expect(lines.some((e) => (e.kind === 'kill' || e.kind === 'downed') && e.target_id === f.planted)).toBe(true);
  const seen = await collect(f);
  return { f, seen: [...seen, record(f)] };
}

/** The Monk's fight: a Flurry with each Open Hand option, at it or at the partner beside it. */
async function monkFight(how: Way, id: number): Promise<{ f: Fight; seen: Seen[] }> {
  const f = await openFight(how, id, MONK);
  const target = aimable(f) ? f.planted : f.partner;
  for (const option of ['topple', 'push', 'addle']) {
    for (const save of [NAT1, NAT20]) {
      if (how !== 'seen') hide(f);
      place(f.pc, 5, 5);
      place(f.planted, 6, 5);
      place(f.partner, 5, 6);
      order(f, [f.pc, f.partner, f.planted]);
      db.prepare(`UPDATE combatant SET flags_json = json_set(COALESCE(flags_json, '{}'), '$.flurry_strikes', 2) WHERE id = ?`).run(f.pc);
      db.prepare('UPDATE combatant SET bonus_used = 1 WHERE id = ?').run(f.pc);
      dice(NAT20, save);
      const strike = await act(f, { kind: 'attack', actor_id: f.pc, target_id: target, action_name: 'Unarmed Strike', flurry: true, open_hand: option });
      expect(strike.status).toBe(200);
    }
  }
  const opened = combatLog(db, f.encounterId).filter(
    (e) => e.target_id === target && /Open Hand/.test(String((e.payload as { feature?: string }).feature ?? '')),
  );
  expect(opened.length).toBeGreaterThanOrEqual(3);
  expect(opened.some((e) => e.kind === 'feature_save')).toBe(true);
  const seen = await collect(f);
  return { f, seen };
}

/**
 * The Rogue's fight: Rook ends the turn and the engine plays the planted creature's, whose hit raises an Uncanny
 * Dodge card the window answers. Uncanny Dodge needs an attacker Rook can see, so an unseen one raises none.
 */
async function rogueFight(how: Way, id: number): Promise<{ f: Fight; seen: Seen[]; cards: number }> {
  const f = await openFight(how, id, ROGUE);
  if (how !== 'seen') hide(f);
  place(f.pc, 5, 5);
  place(f.planted, 6, 5);
  place(f.partner, 19, 9);
  db.prepare('UPDATE combatant SET ac = 1, speed = 0 WHERE id = ?').run(f.pc);
  db.prepare('UPDATE combatant SET speed = 0 WHERE id = ?').run(f.partner);
  order(f, [f.pc, f.planted, f.partner], 0);
  dice(0.5);
  const ended = await call(f, 'POST', `/api/campaigns/${f.campaignId}/combat/act`, { kind: 'end_turn', actor_id: f.pc });
  expect(ended.status).toBe(200);
  let cards = 0;
  const driving = sweepDone(f.campaignId).then(() => 'done' as const);
  let done = false;
  void driving.then(() => {
    done = true;
  });
  for (let tries = 0; tries < 3000 && !done; tries += 1) {
    const open = (await call(f, 'GET', `/api/campaigns/${f.campaignId}/reactions`)).json as Array<{ id: number; options: Array<{ id: string }> }>;
    if (open.length > 0) {
      cards += 1;
      const answer = await call(f, 'POST', `/api/reactions/${open[0]!.id}/answer`, { choice: open[0]!.options[0]!.id });
      expect(answer.status).toBe(200);
      continue;
    }
    const row = openPending(f.campaignId);
    if (row) await call(f, 'POST', `/api/rolls/${row.id}/resolve`, {});
    else await tick(2);
  }
  await driving;
  const seen = await collect(f);
  return { f, seen, cards };
}

// --- the sweep --------------------------------------------------------------------------------------------------

describe('the sweep: a planted creature in every role through the window', () => {
  for (const [index, how] of WAYS.entries()) {
    const ids = (n: number): number => 86400 + index * 10 + n;

    it(`${how}: the Fighter's fight (masteries, rushed shot, shove, grapple, drag, Help, save spell, its blows, OA, forced save, kill, end)`, async () => {
      const { f, seen } = await fighterFight(how, ids(1));
      judge(f, seen, { numbers: [String(AC), String(DC)] });
      // The engine's own copies keep the real name everywhere.
      expect(JSON.stringify(combatLog(db, f.encounterId))).toContain(PLANTED);
    }, 120_000);

    it(`${how}: the Wizard's fight (spell attack, area spell that drops it)`, async () => {
      const { f, seen } = await wizardFight(how, ids(2));
      judge(f, seen, { numbers: [] });
    }, 60_000);

    it(`${how}: the Monk's fight (Open Hand Technique with a save)`, async () => {
      const { f, seen } = await monkFight(how, ids(3));
      judge(f, seen, { numbers: [] });
    }, 60_000);

    it(`${how}: the Rogue's fight (a reaction card raised by its hit)`, async () => {
      const { f, seen, cards } = await rogueFight(how, ids(4));
      // The engine offers Uncanny Dodge against an attacker the party cannot perceive as well, so every way raises the card.
      expect(cards).toBe(1);
      expect(combatLog(db, f.encounterId).some((e) => e.kind === 'attack' && e.actor_id === f.planted && e.target_id === f.pc)).toBe(true);
      judge(f, seen, { numbers: [] });
    }, 60_000);
  }
});
