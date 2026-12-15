// The secret-field registry checked end to end: every DM-only field carries a planted marker that no player
// GET route, mutating route reply, snapshot or live event may show, and no DM reply carries a player-only setting.
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Client, InMemoryTransport } from '@modelcontextprotocol/client';
import type { Express } from 'express';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import WebSocket from 'ws';
import type { DmOnlyFieldId, SecretField } from '../src/core/secret-fields.js';
import type { Db } from '../src/db/connection.js';

interface RealmCell {
  town?: { name: string };
  danger?: { name: string; link: string; seed: number };
}

interface Realm {
  features: Array<{ name: string; hexes: string[] }>;
  hexes: Record<string, RealmCell>;
  [key: string]: unknown;
}

const medium = JSON.parse(readFileSync(new URL('./fixtures/realm-medium.json', import.meta.url), 'utf8')) as Realm;
const cityMap = JSON.parse(readFileSync(new URL('./fixtures/map-city-redham.json', import.meta.url), 'utf8')) as unknown;

/** A marker no fixture or SRD text holds; the closing "q" keeps one marker from being part of another. */
const mark = (tag: string): string => `zqx${tag}q`;
/** The same marker as a capitalised word, for names. */
const markName = (tag: string): string => `Zqx${tag}q`;

/** Numeric secrets carry numbers no reply would hold by chance. */
const RESOURCES_MARKER = 7319046285;
const PLACE_SEED_MARKER = 9182736450;
/** The DCs a card waits on and two rolls were made against, while dc_disclosure stays at its default, hidden. */
const PENDING_DC_MARKER = 6150382947;
const ROLL_DC_MARKER = 5274910368;
const RECORDED_DC_MARKER = 4093817256;
/** The DC a foe's effect is shaken off against, which the player's battle state must not carry while hidden. */
const EFFECT_DC_MARKER = 3816290574;

/** What one DM-only field planted: text that must never reach the player, and keys that must never sit beside a carrier. */
interface Plant {
  markers: string[];
  keyed?: { carrier: string; keys: string[] };
}

interface Call {
  url: string;
  /** Statuses this call may answer with; 200 unless a miss is the expected answer. */
  ok?: number[];
}

interface Fetched {
  url: string;
  status: number;
  text: string;
  json: unknown;
}

interface World {
  campaignId: number;
  pcId: number;
  companionId: number;
  entityIds: number[];
  pcCombatant: number;
  foeCombatant: number;
  secretFactionId: number;
  /** The card still waiting on the player, previewed, with the DC marker on it. */
  pendingRollId: number;
  /** The planted map, secrets in it, for a route that uploads one. */
  realm: Realm;
  plants: Record<DmOnlyFieldId, Plant>;
}

/** Every GET /api route the server registers and how the player's window would call it. */
const CALLS: Record<string, (w: World) => Call[]> = {
  '/api/campaigns': () => [{ url: '/api/campaigns' }, { url: '/api/campaigns?include_deleted=1' }],
  '/api/campaigns/:id/glossary': (w) => [{ url: `/api/campaigns/${w.campaignId}/glossary` }],
  '/api/campaigns/:id/rolls': (w) => [{ url: `/api/campaigns/${w.campaignId}/rolls?limit=200` }],
  '/api/campaigns/:id/combat-log': (w) => [{ url: `/api/campaigns/${w.campaignId}/combat-log?encounter=current` }],
  '/api/campaigns/:id/world': (w) => [{ url: `/api/campaigns/${w.campaignId}/world` }],
  '/api/campaigns/:id/entities/:eid/timeline': (w) =>
    w.entityIds.map((eid) => ({ url: `/api/campaigns/${w.campaignId}/entities/${eid}/timeline` })),
  '/api/presets': () => [{ url: '/api/presets' }],
  '/api/srd/options': (w) => [
    { url: `/api/srd/options?campaign_id=${w.campaignId}` },
    { url: `/api/srd/options?campaign_id=${w.campaignId}&class=Fighter&species=Dwarf&background=Soldier` },
  ],
  '/api/campaigns/:id/tactics': (w) => [
    { url: `/api/campaigns/${w.campaignId}/tactics?from=${w.pcCombatant}&to=${w.foeCombatant}` },
  ],
  '/api/campaigns/:id/story': (w) => [{ url: `/api/campaigns/${w.campaignId}/story` }],
  '/api/campaigns/:id/rumours': (w) => [
    { url: `/api/campaigns/${w.campaignId}/rumours?limit=100` },
    ...['world', 'region', 'location'].map((scope) => ({ url: `/api/campaigns/${w.campaignId}/rumours?scope=${scope}` })),
  ],
  '/api/campaigns/:id/entities/:eid/town-map': (w) =>
    w.entityIds.map((eid) => ({ url: `/api/campaigns/${w.campaignId}/entities/${eid}/town-map`, ok: [200, 404] })),
  '/api/campaigns/:id/codex': (w) => [
    { url: `/api/campaigns/${w.campaignId}/codex` },
    { url: `/api/campaigns/${w.campaignId}/codex?kind=faction` },
    // A search for the marker prefix finds any codex row a secret was copied into.
    { url: `/api/campaigns/${w.campaignId}/codex?q=zqx` },
  ],
  '/api/campaigns/:id/entities/:eid': (w) =>
    w.entityIds.map((eid) => ({ url: `/api/campaigns/${w.campaignId}/entities/${eid}` })),
  '/api/campaigns/:id/entities/:eid/tree': (w) =>
    w.entityIds.map((eid) => ({ url: `/api/campaigns/${w.campaignId}/entities/${eid}/tree` })),
  '/api/campaigns/:id/journal': (w) => [{ url: `/api/campaigns/${w.campaignId}/journal?limit=200` }],
  '/api/characters/:id/sheet': (w) => [
    { url: `/api/characters/${w.pcId}/sheet` },
    { url: `/api/characters/${w.companionId}/sheet` },
  ],
  '/api/characters/:id/level-up': (w) => [{ url: `/api/characters/${w.pcId}/level-up` }],
  '/api/campaigns/:id/library': (w) => [{ url: `/api/campaigns/${w.campaignId}/library` }],
  '/api/campaigns/:id/play-profile': (w) => [
    { url: `/api/campaigns/${w.campaignId}/play-profile` },
    { url: `/api/campaigns/${w.campaignId}/play-profile?character_id=${w.pcId}` },
  ],
  '/api/campaigns/:id/region': (w) => [{ url: `/api/campaigns/${w.campaignId}/region` }],
  '/api/campaigns/:id/decisions': (w) => [{ url: `/api/campaigns/${w.campaignId}/decisions` }],
  '/api/srd/spells': (w) => [{ url: `/api/srd/spells?names=Fire%20Bolt,Magic%20Missile&campaign_id=${w.campaignId}` }],
  '/api/campaigns/:id/pending-rolls': (w) => [{ url: `/api/campaigns/${w.campaignId}/pending-rolls` }],
  '/api/campaigns/:id/settings': (w) => [{ url: `/api/campaigns/${w.campaignId}/settings` }],
  '/api/portraits/status': () => [{ url: '/api/portraits/status' }],
  '/api/portraits/creature/:name': (w) => [{ url: `/api/portraits/creature/Goblin%20Warrior?campaign_id=${w.campaignId}` }],
  '/api/campaigns/:id/region-map': (w) => [{ url: `/api/campaigns/${w.campaignId}/region-map` }],
  '/api/campaigns/:id/entities/:eid/buildings': (w) =>
    w.entityIds.map((eid) => ({ url: `/api/campaigns/${w.campaignId}/entities/${eid}/buildings` })),
  // The planted fight is the window's by the time these are read (handToWindow), so both previews answer for a real turn.
  '/api/campaigns/:id/combat/preview/move': (w) => {
    const at = db.prepare('SELECT x, y FROM combatant WHERE id = ?').get(w.pcCombatant) as { x: number; y: number };
    return [{ url: `/api/campaigns/${w.campaignId}/combat/preview/move?actor=${w.pcCombatant}&x=${at.x + 1}&y=${at.y}` }];
  },
  '/api/campaigns/:id/combat/preview/attack': (w) => [
    { url: `/api/campaigns/${w.campaignId}/combat/preview/attack?actor=${w.pcCombatant}&target=${w.foeCombatant}&action=Greatsword` },
  ],
  '/api/campaigns/:id/reactions': (w) => [{ url: `/api/campaigns/${w.campaignId}/reactions` }],
  '/api/skirmishes': () => [{ url: '/api/skirmishes' }],
  '/api/skirmishes/bestiary': () => [{ url: '/api/skirmishes/bestiary' }, { url: '/api/skirmishes/bestiary?q=goblin' }],
  '/api/skirmishes/characters': () => [{ url: '/api/skirmishes/characters' }],
};

/** A launch plays the foes' first turns after it answers; they finish, any roll card answered at once, before the fight is used. */
async function skirmishSettled(campaignId: number): Promise<void> {
  const { sweepDone } = await import('../src/combat/act.js');
  const { resolvePendingRollsImmediately } = await import('./helpers.js');
  const stopClicking = resolvePendingRollsImmediately(db);
  try {
    await sweepDone(campaignId);
    // The lock comes free a few ticks after the drive settles; queueing behind it waits for that.
    const { withCombatLock } = await import('../src/combat/mutex.js');
    await withCombatLock(campaignId, () => undefined);
  } finally {
    stopClicking();
  }
}

/** Hands the planted fight to the window on the player character's turn, so the window's own routes answer for a real turn. */
async function handToWindow(w: World): Promise<void> {
  const { activeEncounter, listCombatants } = await import('../src/combat/state.js');
  const encounter = activeEncounter(db, w.campaignId)!;
  const index = listCombatants(db, encounter.id).findIndex((c) => c.id === w.pcCombatant);
  db.prepare("UPDATE encounter SET driver = 'window', turn_index = ? WHERE id = ?").run(index, encounter.id);
}

/** GET /api routes left uncalled, each with the reason. A route in neither list fails the test. */
const EXEMPT: Record<string, string> = {};

/** One player call to a POST, PATCH or DELETE route; a body is JSON unless the call uploads an image. */
interface Mutation {
  url: string;
  body?: unknown;
  image?: boolean;
  /** Statuses this call may answer with; 200 unless another is the expected answer. */
  ok?: number[];
}

/** What the mutating calls are made against: the planted world, a second one to destroy, and a fresh campaign. */
interface Worlds {
  main: World;
  spare: World;
  /** The campaign the wizard route makes, once it has made it. */
  fresh?: number;
}

/**
 * Every POST, PATCH and DELETE /api route the server registers, by "METHOD path", and how the player's
 * window would call it. They run in this order once every GET above has been read; the destructive ones
 * (rewind, delete) run last and on the second planted campaign, so the first keeps every secret it planted.
 */
const MUTATIONS: Record<string, (w: Worlds) => Mutation[] | Promise<Mutation[]>> = {
  // First, so the last combat action it takes back is still the Ready line and its dm_note.
  'POST /api/campaigns/:id/combat/undo': ({ main }) => [{ url: `/api/campaigns/${main.campaignId}/combat/undo` }],
  // The planted fight becomes the window's to run on the player character's turn, so the reply is a real turn's log and state.
  'POST /api/campaigns/:id/combat/act': async ({ main }) => {
    // The undo before this may have put the turn back, so the fight is handed over again.
    await handToWindow(main);
    return [{ url: `/api/campaigns/${main.campaignId}/combat/act`, body: { kind: 'end_turn', actor_id: main.pcCombatant } }];
  },
  'POST /api/campaigns/:id/journal': ({ main }) => [
    { url: `/api/campaigns/${main.campaignId}/journal`, body: { text: 'The bells rang at dusk.' }, ok: [201] },
  ],
  'PATCH /api/campaigns/:id/settings': ({ main }) => [{ url: `/api/campaigns/${main.campaignId}/settings`, body: { roll_timeout_s: 77 } }],
  'POST /api/characters/:id/overrides': ({ main }) => [{ url: `/api/characters/${main.pcId}/overrides`, body: { initiative_bonus: 4 } }],
  'POST /api/characters/:id/level-up': async ({ main }) => {
    const { awardXp } = await import('../src/core/character.js');
    awardXp(db, { campaign_id: main.campaignId, amount: 300 });
    return [{ url: `/api/characters/${main.pcId}/level-up`, body: {} }];
  },
  'POST /api/decisions/:id/resolve': async ({ main }) => {
    const { createDecision } = await import('../src/core/decisions.js');
    const { powerReport } = await import('../src/core/progression.js');
    const mechanics = { skill_proficiencies: ['stealth'] };
    const decision = createDecision(db, {
      campaign_id: main.campaignId,
      kind: 'homebrew_feature',
      payload: { name: 'Bell Step', text: 'You move with the toll.', mechanics, report: powerReport(mechanics), character_id: null },
    });
    return [{ url: `/api/decisions/${decision.id}/resolve`, body: { decision: 'accept' } }];
  },
  'POST /api/homebrew/:id/library': async ({ main }) => {
    const { powerReport, saveHomebrew } = await import('../src/core/progression.js');
    const mechanics = { skill_proficiencies: ['insight'] };
    const entry = saveHomebrew(db, {
      campaign_id: main.campaignId,
      kind: 'feature',
      name: 'Toll Sense',
      schema: { name: 'Toll Sense', text: 'You hear a lie in a bell.', mechanics },
      report: powerReport(mechanics),
    });
    return [{ url: `/api/homebrew/${entry.id}/library`, body: {} }];
  },
  'POST /api/characters/:id/portrait': ({ main }) => [{ url: `/api/characters/${main.pcId}/portrait`, image: true }],
  'POST /api/portraits/creature/:name': ({ main }) => [
    { url: `/api/portraits/creature/Goblin%20Warrior?campaign_id=${main.campaignId}`, image: true },
  ],
  'POST /api/rolls/:id/preview': ({ main }) => [{ url: `/api/rolls/${main.pendingRollId}/preview` }],
  // The card's dice are already on the table, so a boost is refused; the refusal is read all the same.
  'POST /api/rolls/:id/boost': ({ main }) => [{ url: `/api/rolls/${main.pendingRollId}/boost`, body: { boost_id: 'none' }, ok: [409] }],
  'POST /api/rolls/:id/resolve': ({ main }) => [{ url: `/api/rolls/${main.pendingRollId}/resolve`, body: {} }],
  'POST /api/rolls/:id/inspire': async ({ main }) => {
    const { grantInspiration } = await import('../src/core/character.js');
    const { createPendingRoll, previewPendingRoll } = await import('../src/core/rolls.js');
    grantInspiration(db, { campaign_id: main.campaignId });
    const second = createPendingRoll(db, {
      campaign_id: main.campaignId,
      expr: '1d20+2',
      purpose: 'Insight check',
      dc: PENDING_DC_MARKER,
      roll_type: 'check',
    });
    previewPendingRoll(db, second.id);
    return [{ url: `/api/rolls/${second.id}/inspire` }];
  },
  'POST /api/campaigns/:id/restore': ({ main }) => [{ url: `/api/campaigns/${main.campaignId}/restore`, ok: [204] }],
  'POST /api/campaigns': () => [{ url: '/api/campaigns', body: { name: 'A fresh tale' }, ok: [201] }],
  'POST /api/campaigns/:id/character': ({ fresh }) => [
    { url: `/api/campaigns/${fresh}/character`, body: { name: 'Wren', class: 'Rogue' }, ok: [201] },
  ],
  // Upload only: generating runs a browser. The planted campaign refuses a second map; the fresh one takes it.
  'POST /api/campaigns/:id/region': ({ main, fresh }) => [
    { url: `/api/campaigns/${main.campaignId}/region`, body: { mode: 'upload', realm: main.realm }, ok: [400] },
    { url: `/api/campaigns/${fresh}/region`, body: { mode: 'upload', realm: main.realm }, ok: [201] },
  ],
  // A reaction card raised for the player character in the planted fight, and let go as the window would.
  'POST /api/reactions/:id/answer': async ({ main }) => {
    const { createPendingReaction } = await import('../src/combat/reactions.js');
    const { activeEncounter, listCombatants } = await import('../src/combat/state.js');
    const encounter = activeEncounter(db, main.campaignId)!;
    const all = listCombatants(db, encounter.id);
    const pc = all.find((c) => c.id === main.pcCombatant)!;
    const foe = all.find((c) => c.team === 'enemy')!;
    const card = createPendingReaction(db, encounter, {
      kind: 'opportunity_attack',
      reactor: pc,
      trigger_id: foe.id,
      trigger: `${foe.name} is leaving ${pc.name}'s reach.`,
      options: [],
      pass: { id: 'pass', label: 'Let it go', does: 'nothing is spent' },
    });
    return [{ url: `/api/reactions/${card.id}/answer`, body: { choice: 'pass' } }];
  },
  // Skirmishes are saves of their own; each reply carries a saved skirmish as the list shows one.
  'POST /api/skirmishes/difficulty': () => [{ url: '/api/skirmishes/difficulty', body: { scenario: 'ambush' } }],
  'POST /api/skirmishes': () => [{ url: '/api/skirmishes', body: { scenario: 'tutorial' }, ok: [201] }],
  'POST /api/skirmishes/:id/abandon': async () => {
    const { launchSkirmish } = await import('../src/skirmish/launch.js');
    const made = await launchSkirmish(db, { scenario: 'tutorial' });
    await skirmishSettled(made.campaign_id);
    return [{ url: `/api/skirmishes/${made.skirmish_id}/abandon` }];
  },
  'POST /api/skirmishes/:id/rematch': async () => {
    const { abandon, launchSkirmish } = await import('../src/skirmish/launch.js');
    const made = await launchSkirmish(db, { scenario: 'tutorial' });
    await skirmishSettled(made.campaign_id);
    await abandon(db, made.skirmish_id);
    return [{ url: `/api/skirmishes/${made.skirmish_id}/rematch`, body: { seed: 'new' }, ok: [201] }];
  },
  // The fight is ended first: a rewind across a live fight with an undo history fails on combat_undo's foreign key.
  'POST /api/campaigns/:id/rewind': async ({ spare }) => {
    const { endEncounter } = await import('../src/combat/engine.js');
    endEncounter(db, { campaign_id: spare.campaignId, outcome: 'retreat' });
    return [{ url: `/api/campaigns/${spare.campaignId}/rewind`, body: {} }];
  },
  'DELETE /api/campaigns/:id': ({ spare }) => [{ url: `/api/campaigns/${spare.campaignId}` }],
};

/** Mutating /api routes left uncalled, each with the reason. A route in neither list fails the test. */
const MUTATION_EXEMPT: Record<string, string> = {};

/** Leaks a later package fixes, by field and surface: kept out of that surface's check and pinned by their own it.fails. */
const KNOWN_LEAKS: Array<{ field: DmOnlyFieldId; surface: string; reason: string }> = [];

/** A world event's own visibility shares its key with the player's fog-of-war dial, but never its values. */
const WORLD_EVENT_VISIBILITY = new Set(['public', 'discreet', 'secret']);

let db: Db;
let base: string;
let wsUrl: string;
let stop: () => Promise<void>;
let app: Express;
let world: World;
let spare: World;
let dmOnly: readonly SecretField[];
let playerOnly: readonly SecretField[];
const fetched = new Map<string, Fetched[]>();
/** Each mutating route's replies, with the statuses each call was allowed to answer. */
const mutated = new Map<string, Array<{ ok: number[]; reply: Fetched }>>();
let snapshot: Fetched;
let undoReply: Fetched;
let dmReplies: Array<{ tool: string; text: string }>;
/** Every message the player's sockets were sent, from before each campaign was planted to the end of the run. */
let socketMessages: Fetched[];

const MUTATING_METHODS = ['post', 'patch', 'put', 'delete'];

/** Every /api route the server registers for these methods, in registration order. */
function apiRoutes(express: Express, methods: string[]): Array<{ method: string; path: string }> {
  const out: Array<{ method: string; path: string }> = [];
  for (const layer of express.router.stack) {
    // A mounted sub-router would hide its routes from this walk, so one is refused rather than skipped.
    if ((layer.handle as unknown as { stack?: unknown }).stack !== undefined) throw new Error('a sub-router is mounted');
    const route = layer.route as unknown as { path: unknown; methods: Record<string, boolean> } | undefined;
    if (!route || typeof route.path !== 'string' || !route.path.startsWith('/api/')) continue;
    for (const method of methods) if (route.methods[method]) out.push({ method, path: route.path });
  }
  return out;
}

/** Every route path registered for GET under /api, in registration order. */
const apiGetRoutes = (express: Express): string[] => apiRoutes(express, ['get']).map((route) => route.path);

/** Every POST, PATCH, PUT and DELETE route under /api, as "METHOD path". */
const apiMutatingRoutes = (express: Express): string[] =>
  apiRoutes(express, MUTATING_METHODS).map((route) => `${route.method.toUpperCase()} ${route.path}`);

/** Every plain object in a JSON value, depth first. */
function objectsIn(value: unknown, out: Array<Record<string, unknown>> = []): Array<Record<string, unknown>> {
  if (Array.isArray(value)) for (const item of value) objectsIn(item, out);
  else if (value && typeof value === 'object') {
    out.push(value as Record<string, unknown>);
    for (const item of Object.values(value)) objectsIn(item, out);
  }
  return out;
}

/** The objects with an own string value containing the carrier text. */
function carriersIn(json: unknown, carrier: string): Array<Record<string, unknown>> {
  const wanted = carrier.toLowerCase();
  return objectsIn(json).filter((object) =>
    Object.values(object).some((value) => typeof value === 'string' && value.toLowerCase().includes(wanted)),
  );
}

interface Leak {
  field: string;
  detail: string;
}

/** Both planted campaigns' markers under each field: the second campaign's replies are read against them too. */
function allPlants(): Record<string, Plant> {
  const out: Record<string, Plant> = {};
  for (const [field, plant] of Object.entries(world.plants)) {
    const other = spare?.plants[field as DmOnlyFieldId];
    out[field] = { ...plant, markers: [...new Set([...plant.markers, ...(other?.markers ?? [])])] };
  }
  return out;
}

/** Each DM-only field a payload gives away, with how. */
function leaksIn(payload: Fetched): Leak[] {
  const lower = payload.text.toLowerCase();
  const found: Leak[] = [];
  for (const [field, plant] of Object.entries(allPlants())) {
    for (const marker of plant.markers) {
      if (lower.includes(marker.toLowerCase())) found.push({ field, detail: `"${marker}" in ${payload.url}` });
    }
    if (!plant.keyed) continue;
    for (const object of carriersIn(payload.json, plant.keyed.carrier)) {
      for (const key of plant.keyed.keys) {
        if (key in object) found.push({ field, detail: `key "${key}" beside "${plant.keyed.carrier}" in ${payload.url}` });
      }
    }
  }
  return found;
}

/** The leaks on a surface that no KNOWN_LEAKS entry already pins. */
function unexpectedLeaks(surface: string, leaks: Leak[]): string[] {
  return leaks
    .filter((leak) => !KNOWN_LEAKS.some((known) => known.surface === surface && known.field === leak.field))
    .map((leak) => `${leak.field}: ${leak.detail}`);
}

/** Paths where a player-only setting key turns up in a DM reply. */
function playerKeysIn(value: unknown, keys: readonly string[], path = '$'): string[] {
  if (Array.isArray(value)) return value.flatMap((item, i) => playerKeysIn(item, keys, `${path}[${i}]`));
  if (!value || typeof value !== 'object') return [];
  const found: string[] = [];
  for (const [key, inner] of Object.entries(value)) {
    const eventVisibility = key === 'visibility' && typeof inner === 'string' && WORLD_EVENT_VISIBILITY.has(inner);
    if (keys.includes(key) && !eventVisibility) found.push(`${path}.${key}`);
    found.push(...playerKeysIn(inner, keys, `${path}.${key}`));
  }
  return found;
}

/** Every JSON object or array a DM text body carries, whole or inside prose, so the key walk reaches each one. */
function jsonIn(text: string): unknown[] {
  const found: unknown[] = [];
  for (let start = 0; start < text.length; start += 1) {
    if (text[start] !== '{' && text[start] !== '[') continue;
    let depth = 0;
    let quoted = false;
    for (let i = start; i < text.length; i += 1) {
      const ch = text[i];
      if (quoted) {
        if (ch === '\\') i += 1;
        else if (ch === '"') quoted = false;
      } else if (ch === '"') quoted = true;
      else if (ch === '{' || ch === '[') depth += 1;
      else if ((ch === '}' || ch === ']') && --depth === 0) {
        try {
          found.push(JSON.parse(text.slice(start, i + 1)));
          start = i;
        } catch {
          // Brackets in prose: a JSON value inside them is found from its own opening bracket.
        }
        break;
      }
    }
  }
  return found;
}

/** Player-only setting names a DM text body spells out; the visibility dial only counts with one of its values. */
function playerKeysInText(text: string, keys: readonly string[]): string[] {
  return keys.filter((key) =>
    key === 'visibility' ? /visibility\W{0,4}(full|bars|hidden)\b/i.test(text) : text.includes(key),
  );
}

/** Every row of every table, as one lowercase string, to prove a marker was really written. */
function databaseText(): string {
  const tables = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all() as Array<{ name: string }>;
  return tables
    .map(({ name }) => JSON.stringify(db.prepare(`SELECT * FROM "${name}"`).all()))
    .join('\n')
    .toLowerCase();
}

async function getJson(url: string): Promise<Fetched> {
  const res = await fetch(`${base}${url}`);
  const text = await res.text();
  let json: unknown = null;
  try {
    json = JSON.parse(text);
  } catch {
    json = null;
  }
  return { url, status: res.status, text, json };
}

/** One mutating call made as the player's window makes it; an image upload sends a few raw PNG bytes. */
async function send(method: string, call: Mutation): Promise<Fetched> {
  const init: RequestInit = { method };
  if (call.image) {
    init.headers = { 'content-type': 'image/png' };
    init.body = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  } else if (call.body !== undefined) {
    init.headers = { 'content-type': 'application/json' };
    init.body = JSON.stringify(call.body);
  }
  const res = await fetch(`${base}${call.url}`, init);
  const text = await res.text();
  let json: unknown = null;
  try {
    json = JSON.parse(text);
  } catch {
    json = null;
  }
  return { url: `${method} ${call.url}`, status: res.status, text, json };
}

/**
 * The player's live feed for one campaign, through the real /ws path: every message it is sent is kept.
 * Closing it subscribes again and waits for the answer, so every event sent before has arrived.
 */
async function openPlayerSocket(campaignId: number): Promise<{ messages: Fetched[]; close: () => Promise<void> }> {
  const messages: Fetched[] = [];
  const socket = new WebSocket(wsUrl);
  let answered: () => void = () => undefined;
  socket.on('message', (raw) => {
    const message = JSON.parse(String(raw)) as { type: string; event?: { kind?: string }; data?: unknown };
    const json = message.type === 'event' ? message.event : (message.data ?? message);
    const kind = message.event?.kind ? ` ${message.event.kind}` : '';
    messages.push({ url: `ws ${message.type}${kind} (campaign ${campaignId})`, status: 200, text: JSON.stringify(json), json });
    // A deleted campaign answers a subscribe with an error rather than a snapshot; either one ends the wait.
    if (message.type === 'snapshot' || message.type === 'error') answered();
  });
  await new Promise<void>((resolve, reject) => {
    socket.once('error', reject);
    socket.once('open', () => resolve());
  });
  const subscribe = (): Promise<void> =>
    new Promise<void>((resolve) => {
      answered = resolve;
      socket.send(JSON.stringify({ type: 'subscribe', campaignId }));
    });
  await subscribe();
  return {
    messages,
    close: async () => {
      await subscribe();
      socket.close();
    },
  };
}

function playerSnapshot(campaignId: number): Promise<Fetched> {
  return new Promise((resolve, reject) => {
    const socket = new WebSocket(wsUrl);
    socket.once('error', reject);
    socket.once('open', () => socket.send(JSON.stringify({ type: 'subscribe', campaignId })));
    socket.on('message', (raw) => {
      const text = String(raw);
      const message = JSON.parse(text) as { type: string; data?: unknown };
      if (message.type !== 'snapshot') return;
      socket.close();
      resolve({ url: 'ws snapshot', status: 200, text: JSON.stringify(message.data), json: message.data });
    });
  });
}

/**
 * Builds the campaign the player and the DM read, with a marker planted in every DM-only field. onCreated
 * runs as soon as the campaign exists and before anything is planted in it: the player's socket opens there.
 */
async function plantWorld(onCreated: (campaignId: number) => Promise<void>): Promise<World> {
  const { createCampaign, saveCheckpoint, addGlossaryEntry, rollAndRecord } = await import('../src/core/campaign.js');
  const { createPendingRoll, previewPendingRoll, rollForTool } = await import('../src/core/rolls.js');
  const { updateSettings } = await import('../src/core/settings.js');
  const { addItem, createCharacter, createCompanion } = await import('../src/core/character.js');
  const { importRegion, findPlace } = await import('../src/core/region.js');
  const { revealPlace } = await import('../src/core/region-reveal.js');
  const { ensureWorld } = await import('../src/core/world-seed.js');
  const { currentGameDay, insertAgenda, insertEvent, insertFaction, listAgendas, listFactions, updateAgenda } =
    await import('../src/core/world-store.js');
  const { insertFaith } = await import('../src/core/world-faith-store.js');
  const { setPlaceState } = await import('../src/core/world-place-state.js');
  const { addAttitude } = await import('../src/core/world-memory.js');
  const { emitPacket } = await import('../src/core/world-news.js');
  const { ensureFactionEntity } = await import('../src/core/world-codex.js');
  const { linkEntities, upsertEntity } = await import('../src/core/codex.js');
  const { addJournalEntry, addPlotThread, addRumour, openChapter, plantClue, setStoryOutline, tagSceneChapter } =
    await import('../src/core/story.js');
  const { captureCheckpoint } = await import('../src/core/rewind.js');
  const { savePlaceMap } = await import('../src/core/place-map.js');
  const { applyEffect, attack, startEncounter, useAction } = await import('../src/combat/engine.js');
  const { activeEncounter, getBattleState, listCombatants } = await import('../src/combat/state.js');

  const campaignId = createCampaign(db, { name: 'The Bell Tithe', story_shape: 'structured' }).campaign_id;
  await onCreated(campaignId);
  // The campaign makes its own salt; the marker is that salt, read back off the secret table.
  const keySalt = (db.prepare('SELECT key_salt FROM campaign_secret WHERE campaign_id = ?').get(campaignId) as { key_salt: string })
    .key_salt;
  // The player's dials leave their defaults so a DM reply could only carry them by leaking; the spoiler toggle stays off.
  updateSettings(db, campaignId, {
    cheat_mode: true,
    luck_bias: 2,
    roll_mode: 'auto',
    player_rolls: 'd20_only',
    roll_timeout_s: 77,
    visibility: 'full',
    show_secrets: false,
    auto_portraits: false,
  });

  const pcId = createCharacter(db, {
    campaign_id: campaignId,
    name: 'Borg',
    species: 'Dwarf',
    class: 'Fighter',
    background: 'Soldier',
    ability_method: 'standard_array',
    abilities: { str: 15, dex: 10, con: 14, int: 8, wis: 12, cha: 13 },
    ability_bonuses: { str: 2, con: 1 },
    skill_choices: ['athletics', 'perception'],
  }).character!.id;
  const companionId = createCompanion(db, { campaign_id: campaignId, name: 'Rook', source: { creature: 'Mastiff' } })
    .companion!.id;
  addItem(db, {
    campaign_id: campaignId,
    name: markName('itemname'),
    magic: { rarity: 'uncommon', base: 'Longsword', bonus: 1 },
    unidentified: true,
    equipped: true,
  });
  addItem(db, {
    campaign_id: campaignId,
    character_id: companionId,
    name: markName('itemcompanion'),
    magic: { rarity: 'rare' },
    unidentified: true,
  });

  // The map is imported with its secrets already in it, so every name derived from it carries them too.
  const realm = structuredClone(medium);
  realm.zqx_dm_note = mark('rawjson');
  const dangerMarkers: string[] = [];
  for (const cell of Object.values(realm.hexes)) {
    if (!cell.danger) continue;
    const tag = `danger${'abc'[dangerMarkers.length]}`;
    // The first danger is named a lair, so a brood faction is named after it.
    const renamed = dangerMarkers.length === 0 ? `${markName(tag)} Nest` : `${markName(tag)} Keep`;
    realm.features.find((feature) => feature.name === cell.danger!.name)!.name = renamed;
    cell.danger.name = renamed;
    dangerMarkers.push(mark(tag));
  }
  realm.features.push({ name: `${markName('area')} Wood`, hexes: ['q25_r16', 'q26_r16', 'q25_r17'] });
  importRegion(db, campaignId, realm, { source: 'generated' });
  ensureWorld(db, campaignId);
  const today = currentGameDay(db, campaignId);

  db.prepare(
    "UPDATE world_place SET link = 'https://example.invalid/' || ? || '/' || id, seed = ? WHERE campaign_id = ?",
  ).run(mark('placelink'), PLACE_SEED_MARKER, campaignId);
  const goldcaster = findPlace(db, campaignId, 'Goldcaster')!;
  const kaz = findPlace(db, campaignId, 'Kaz')!;
  const countyMarkers: string[] = [];
  const counties = db
    .prepare('SELECT id FROM world_county WHERE campaign_id = ? AND seat_place_id <> ? ORDER BY id')
    .all(campaignId, goldcaster.id) as Array<{ id: number }>;
  for (const county of counties) {
    const tag = `county${'abcdefghijklmnoprstuvwxyz'[countyMarkers.length]}`;
    db.prepare('UPDATE world_county SET name = ? WHERE id = ?').run(`County of ${markName(tag)}`, county.id);
    countyMarkers.push(mark(tag));
  }
  revealPlace(db, campaignId, goldcaster.id);

  openChapter(db, { campaign_id: campaignId, title: 'The Gilded Road' });
  setStoryOutline(db, {
    campaign_id: campaignId,
    premise: 'A city of bells.',
    ending: `The bells fall silent once ${mark('ending')} is rung.`,
    secret_notes: `The abbot is ${mark('outline')} in disguise.`,
  });
  const visibleThread = addPlotThread(db, { campaign_id: campaignId, title: 'Find the missing bell' });
  const hiddenThread = addPlotThread(db, {
    campaign_id: campaignId,
    title: `The ${markName('threadtitle')} conspiracy`,
    summary: `${markName('threadsummary')} melts the bells.`,
    hidden: true,
  });
  plantClue(db, { campaign_id: campaignId, text: 'A torn ledger page.', thread_id: visibleThread.id });
  plantClue(db, {
    campaign_id: campaignId,
    text: `${markName('clue')} wax under the altar.`,
    thread_id: hiddenThread.id,
    hidden: true,
  });
  const rumourCarrier = 'Bell-founder Oskar drinks with smugglers.';
  const rumour = addRumour(db, { campaign_id: campaignId, text: rumourCarrier, truth: 'twisted', scope: 'location' });
  db.prepare('UPDATE rumour SET heard_at = ? WHERE id = ?').run(new Date().toISOString(), rumour.id);

  const realmEntity = db
    .prepare("SELECT id FROM entity WHERE campaign_id = ? AND kind = 'faction' ORDER BY id LIMIT 1")
    .get(campaignId) as { id: number };
  const abbot = upsertEntity(db, {
    campaign_id: campaignId,
    kind: 'npc',
    name: 'Abbot Hollis',
    summary: 'Keeper of the bells.',
    hidden_notes: `${markName('hiddennotes')} is his true name.`,
  }).entity;
  linkEntities(db, { campaign_id: campaignId, from: abbot.id, to: realmEntity.id, type: 'serves' });

  const factions = listFactions(db, campaignId);
  const guild = factions.find((faction) => faction.name === "Goldcaster Merchants' Guild")!;
  const crown = factions.find((faction) => faction.type === 'realm' && faction.place_id === goldcaster.id)!;
  const brood = factions.find((faction) => faction.type === 'monsters')!;
  const guildEntity = ensureFactionEntity(db, campaignId, guild)!;
  linkEntities(db, { campaign_id: campaignId, from: abbot.id, to: guildEntity, type: 'member_of' });
  // The brood's codex entry is named for its surroundings; its lair's name must stay out of it.
  ensureFactionEntity(db, campaignId, brood);
  const secretName = `The ${markName('secretfaction')} Circle`;
  const secret = insertFaction(db, campaignId, {
    name: secretName,
    type: 'gang',
    realm_id: crown.realm_id,
    county_id: null,
    place_id: goldcaster.id,
    secrecy: 'secret',
    resources: 1,
    capacities: {},
    created_day: today,
  });
  const endedName = `The ${markName('endedfaction')} Hand`;
  const ended = insertFaction(db, campaignId, {
    name: endedName,
    type: 'gang',
    realm_id: crown.realm_id,
    county_id: null,
    place_id: goldcaster.id,
    secrecy: 'secret',
    resources: 1,
    capacities: {},
    created_day: today - 30,
    ended_day: today - 1,
  });
  const portent = (text: string, heard: boolean) => ({ text, fired_day: today, heard });
  const agenda = (input: Parameters<typeof insertAgenda>[2]) => insertAgenda(db, campaignId, input);
  agenda({
    faction_id: secret.id,
    template: 'raid',
    target_kind: 'settlement',
    target_id: goldcaster.id,
    target_name: goldcaster.name,
    clock_size: 4,
    clock_filled: 1,
    portents: [portent(`Riders of ${secretName} watch the gates.`, true)],
    status: 'active',
    known_to_party: true,
    started_day: today,
  });
  agenda({
    faction_id: guild.id,
    template: 'feud',
    target_kind: 'rival_faction',
    target_id: secret.id,
    target_name: secretName,
    clock_size: 6,
    clock_filled: 2,
    portents: [
      portent('The guild hires sellswords.', true),
      portent(`${markName('unheardportent')} knives are sharpened.`, false),
    ],
    status: 'active',
    known_to_party: true,
    started_day: today,
  });
  agenda({
    faction_id: crown.id,
    template: 'feud',
    target_kind: 'rival_faction',
    target_id: ended.id,
    target_name: endedName,
    clock_size: 6,
    clock_filled: 1,
    portents: [portent('Heralds read a writ of outlawry.', true)],
    status: 'active',
    known_to_party: true,
    started_day: today,
  });
  agenda({
    faction_id: guild.id,
    template: 'feud',
    target_kind: 'rival_faction',
    target_id: null,
    target_name: `${markName('hiddenagenda')} Syndicate`,
    clock_size: 6,
    clock_filled: 3,
    portents: [portent(`${markName('hiddenportent')} ledgers are burned.`, false)],
    status: 'active',
    known_to_party: false,
    started_day: today,
  });
  const broodAgenda = listAgendas(db, campaignId).find((entry) => entry.faction_id === brood.id);
  if (broodAgenda) {
    updateAgenda(db, campaignId, broodAgenda.id, {
      known_to_party: true,
      portents: broodAgenda.portents.map((entry, i) => ({ ...entry, heard: i === 0 })),
    });
  }
  for (const [faction, value, reason] of [
    [guild, 2, 'Recovered their ledgers'],
    [secret, 3, 'Kept a masked stranger safe'],
    [ended, -2, 'Crossed a masked stranger'],
    [brood, 1, 'Left an offering'],
  ] as const) {
    addAttitude(db, campaignId, { kind: 'faction', id: faction.id }, { value, reason, day: today });
  }
  db.prepare('UPDATE world_faction SET resources = ?, capacities_json = json_object(?, 2) WHERE campaign_id = ?').run(
    RESOURCES_MARKER,
    mark('capacity'),
    campaignId,
  );

  const event = (text: string, visibility: 'public' | 'secret', placeId: number) =>
    insertEvent(db, campaignId, {
      day: today,
      kind: 'plot',
      text,
      severity: 2,
      place_id: placeId,
      faction_id: guild.id,
      agenda_id: null,
      causes: [],
      effects: {},
      visibility,
    });
  const secretEvent = event(`${markName('secretevent')} meets the abbot by night.`, 'secret', goldcaster.id);
  // A heard packet for a secret event is one the engine never emits; it proves the timeline filters on the event too.
  const secretPacket = Number(
    db
      .prepare("INSERT INTO world_packet (campaign_id, event_id, origin_place_id, truth, text) VALUES (?, ?, ?, 'true', ?)")
      .run(campaignId, secretEvent.id, goldcaster.id, `${markName('secretpacket')} was seen at the gate.`).lastInsertRowid,
  );
  db.prepare('INSERT INTO world_packet_arrival (packet_id, place_id, day, heard) VALUES (?, ?, ?, 1)').run(
    secretPacket,
    goldcaster.id,
    today,
  );
  const packetCarrier = 'Word spreads that the guild melts down temple bells.';
  emitPacket(db, campaignId, event('The guild buys every bell in the city.', 'public', goldcaster.id), {
    truth: 'twisted',
    text: packetCarrier,
  });

  const faith = insertFaith(db, campaignId, {
    name: `Church of the ${markName('statefaith')}`,
    aspect: 'storms',
    symbol: 'a cracked bell',
    head_place_id: null,
    fervor: 50,
    heresy_of: null,
    last_heresy_day: null,
    created_day: today,
  });
  const cause = event(`${markName('statecause')} rings Kaz with siege lines.`, 'public', kaz.id);
  setPlaceState(db, campaignId, kaz.id, today, { state: 'besieged', faith_id: faith.id, cause_event_id: cause.id });

  savePlaceMap(db, campaignId, goldcaster.id, { kind: 'city', url: 'https://example.invalid/city', raw: cityMap });
  db.prepare('INSERT INTO creature_portrait (creature, campaign_id, path, created_at) VALUES (?, ?, ?, ?)').run(
    'Goblin Warrior',
    campaignId,
    `/portraits/${campaignId}/goblin-warrior.png`,
    new Date().toISOString(),
  );
  addJournalEntry(db, { campaign_id: campaignId, text: 'The bells rang thirteen times.' });
  addGlossaryEntry(db, { campaign_id: campaignId, term: 'Bell-tithe', definition: 'The tax every parish pays in bronze.' });

  // The party walks into Goldcaster, which hears the news waiting there and saves the checkpoint a rewind restores.
  const saved = saveCheckpoint(db, {
    campaign_id: campaignId,
    scene_title: 'Under the bells',
    scene_location: 'Goldcaster',
    scene_summary: 'The party rode into Goldcaster as the bells rang.',
  });
  tagSceneChapter(db, campaignId, saved.scene.id);
  captureCheckpoint(db, campaignId, saved.scene.id);
  db.prepare("UPDATE checkpoint SET snapshot_json = json_set(snapshot_json, '$.zqx_dm_note', ?) WHERE campaign_id = ?").run(
    mark('snapshot'),
    campaignId,
  );

  await startEncounter(db, {
    campaign_id: campaignId,
    seed: 7,
    terrain: 'road',
    size: 'small',
    enemies: [{ creature: 'Goblin Warrior' }],
  });
  const encounterId = activeEncounter(db, campaignId)!.id;
  const combatants = listCombatants(db, encounterId);
  const pcCombatant = combatants.find((combatant) => combatant.kind === 'pc')!.id;
  // A save-ended effect on the foe, so the battle state's effect list carries a DC.
  applyEffect(db, {
    campaign_id: campaignId,
    target_id: combatants.find((combatant) => combatant.team === 'enemy')!.id,
    name: 'Tolling daze',
    kind: 'buff',
    save_ability: 'wis',
    save_dc: EFFECT_DC_MARKER,
    ends: 'save',
  });
  // The goblin, hidden from the party, looses an arrow: the engine keeps its roll row but marks it hidden,
  // and the marker planted in that row's purpose must reach no player surface.
  const foeId = combatants.find((combatant) => combatant.team === 'enemy')!.id;
  db.prepare("UPDATE combatant SET flags_json = json_set(COALESCE(flags_json, '{}'), '$.hidden', json('true')) WHERE id = ?").run(foeId);
  const foeTurn = getBattleState(db, campaignId)!.combatants.findIndex((combatant) => combatant.id === foeId);
  db.prepare('UPDATE encounter SET turn_index = ? WHERE id = ?').run(foeTurn, encounterId);
  await attack(db, { campaign_id: campaignId, attacker_id: foeId, target_id: pcCombatant, action_name: 'Shortbow' });
  db.prepare("UPDATE roll SET purpose = ? || ' ' || purpose WHERE campaign_id = ? AND hidden = 1").run(mark('hiddenengineroll'), campaignId);
  // On the PC's turn the snapshot lists its weapon attacks, where an unidentified blade must keep its kind.
  const pcTurn = getBattleState(db, campaignId)!.combatants.findIndex((combatant) => combatant.id === pcCombatant);
  db.prepare('UPDATE encounter SET turn_index = ? WHERE id = ?').run(pcTurn, encounterId);
  // A Ready action writes a fight-log line whose payload carries a dm_note; undoing it writes a second one.
  await useAction(db, {
    campaign_id: campaignId,
    actor_id: pcCombatant,
    action_name: 'ready',
    trigger: 'the goblin raises its blade',
    readied_action: 'Longsword',
  });

  // A card still waiting on the player, previewed under cheat mode so its stored dice hold the DC too, and
  // two rolls already made: one through the roll tool's writer, one through the sheet's.
  const card = createPendingRoll(db, {
    campaign_id: campaignId,
    expr: '1d20+3',
    purpose: 'Perception check',
    dc: PENDING_DC_MARKER,
    roll_type: 'check',
  });
  previewPendingRoll(db, card.id);
  await rollForTool(db, {
    campaign_id: campaignId,
    expr: '1d20+3',
    purpose: 'Insight check',
    dc: ROLL_DC_MARKER,
    roll_type: 'check',
    roller: 'dm',
  });
  // Its purpose names the DC as a DM might write it, which the player's copy of the roll must cut.
  rollAndRecord(db, { campaign_id: campaignId, expr: '1d20+1', purpose: `Athletics check (DC ${RECORDED_DC_MARKER})`, dc: RECORDED_DC_MARKER });

  // The DM stores a rumour to hand out later, mid-scene, so the party has not heard it yet.
  addRumour(db, { campaign_id: campaignId, text: `${markName('unheardrumour')} says the duke is dead.`, truth: 'false' });

  const entityIds = (
    db.prepare('SELECT id FROM entity WHERE campaign_id = ? ORDER BY id').all(campaignId) as Array<{ id: number }>
  ).map((row) => row.id);

  return {
    campaignId,
    pcId,
    companionId,
    entityIds,
    pcCombatant,
    foeCombatant: combatants.find((combatant) => combatant.team === 'enemy')!.id,
    secretFactionId: secret.id,
    pendingRollId: card.id,
    realm,
    plants: {
      rumour_truth: { markers: [], keyed: { carrier: rumourCarrier, keys: ['truth'] } },
      unheard_rumour: { markers: [mark('unheardrumour')] },
      packet_truth: { markers: [], keyed: { carrier: packetCarrier, keys: ['truth'] } },
      outline_secret_notes: { markers: [mark('outline')] },
      outline_ending: { markers: [mark('ending')] },
      hidden_thread: { markers: [mark('threadtitle'), mark('threadsummary')] },
      hidden_clue: { markers: [mark('clue')] },
      codex_hidden_notes: { markers: [mark('hiddennotes')] },
      unidentified_item_name: { markers: [mark('itemname'), mark('itemcompanion')] },
      secret_faction: { markers: [mark('secretfaction')] },
      ended_secret_faction: { markers: [mark('endedfaction')] },
      hidden_agenda: { markers: [mark('hiddenagenda'), mark('hiddenportent')] },
      unheard_portent: { markers: [mark('unheardportent')] },
      faction_resources: { markers: [String(RESOURCES_MARKER)] },
      faction_capacities: { markers: [mark('capacity')] },
      secret_event: { markers: [mark('secretevent'), mark('secretpacket')] },
      unknown_danger_name: { markers: dangerMarkers },
      unknown_area_name: { markers: [mark('area')] },
      unknown_county_name: { markers: countyMarkers },
      unknown_place_state: {
        markers: [mark('statefaith'), mark('statecause')],
        keyed: { carrier: kaz.name, keys: ['state', 'until_day'] },
      },
      region_raw_json: { markers: [mark('rawjson')] },
      place_seed: { markers: [String(PLACE_SEED_MARKER)] },
      place_link: { markers: [mark('placelink')] },
      checkpoint_snapshot: { markers: [mark('snapshot')] },
      pending_roll_dc: { markers: [String(PENDING_DC_MARKER)] },
      roll_dc: { markers: [String(ROLL_DC_MARKER), String(RECORDED_DC_MARKER)] },
      // Rolled below through the DM's roll tool, with neither roller nor public: behind the screen by default.
      // A hidden engine roll (an unseen foe's attack) is behind the same screen as the DM's secret roll.
      secret_roll: { markers: [mark('secretroll'), mark('hiddenengineroll')] },
      effect_save_dc: { markers: [String(EFFECT_DC_MARKER)] },
      // The Ready line's note and the undo line's note, which the player's undo button answer must not carry.
      dm_note: { markers: ['Release it with attack', 'That took back'] },
      campaign_key_salt: { markers: [keySalt] },
    },
  };
}

beforeAll(async () => {
  // Route modules load through a fresh module graph, as the other route tests do under isolate: false.
  vi.resetModules();
  const registry = await import('../src/core/secret-fields.js');
  dmOnly = registry.DM_ONLY_FIELDS;
  playerOnly = registry.playerOnlyFields();
  const { openDb } = await import('../src/db/connection.js');
  const { HOST, startHttpServer } = await import('../src/transport/http.js');
  const { createGameServer } = await import('../src/mcp/server.js');
  db = openDb(':memory:');
  const started = await startHttpServer(db, { port: 0, secret: 'secretfields0123456789abcdef012' });
  base = `http://${HOST}:${started.port}`;
  wsUrl = `ws://${HOST}:${started.port}/ws`;
  stop = started.close;
  app = started.server.listeners('request')[0] as Express;

  const sockets: Array<Awaited<ReturnType<typeof openPlayerSocket>>> = [];
  const watch = async (campaignId: number): Promise<void> => {
    sockets.push(await openPlayerSocket(campaignId));
  };
  const realRandom = Math.random;
  let step = 0;
  // A golden-ratio walk: spread out like random draws, but the same world every run.
  Math.random = () => (++step * 0.6180339887498949) % 1;
  try {
    world = await plantWorld(watch);
    // A second planted campaign for the calls that destroy what they touch: rewind and delete.
    spare = await plantWorld(watch);
  } finally {
    Math.random = realRandom;
  }

  // The DM's deed against the secret faction is real work: run it before the player reads, so any backlash
  // reason it writes sits on the surfaces the checks below scan. Its rival must not learn the secret's name.
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: 'secret-fields', version: '0.0.0' });
  await Promise.all([createGameServer(db).connect(serverTransport), client.connect(clientTransport)]);
  dmReplies = [];
  for (const [tool, args] of [
    ['load_campaign', { campaign_id: world.campaignId }],
    [
      'world',
      {
        campaign_id: world.campaignId,
        op: 'deed',
        target: world.secretFactionId,
        value: -3,
        reason: 'Routed a ring of smugglers',
      },
    ],
    ['world', { campaign_id: world.campaignId, op: 'get' }],
    ['roll', { campaign_id: world.campaignId, expr: '1d4', purpose: `${markName('secretroll')} target: 1 = Borg` }],
  ] as const) {
    const result = await client.callTool({ name: tool, arguments: args });
    const text = (result.content as Array<{ type: string; text?: string }>).find((c) => c.type === 'text')?.text ?? '';
    if (result.isError) throw new Error(`${tool} failed: ${text}`);
    dmReplies.push({ tool, text });
  }
  await client.close();

  await handToWindow(world);
  for (const route of Object.keys(CALLS)) {
    const results: Fetched[] = [];
    for (const call of CALLS[route]!(world)) results.push(await getJson(call.url));
    fetched.set(route, results);
  }
  snapshot = await playerSnapshot(world.campaignId);

  // Every mutating route, as the player's buttons call it, with the player's sockets still open.
  const portraits = mkdtempSync(join(tmpdir(), 'dnd-secret-fields-portraits-'));
  const portraitsBefore = process.env.DND_AI_PORTRAITS_DIR;
  process.env.DND_AI_PORTRAITS_DIR = portraits;
  try {
    const worlds: Worlds = { main: world, spare };
    for (const [route, plan] of Object.entries(MUTATIONS)) {
      const method = route.slice(0, route.indexOf(' '));
      const replies: Array<{ ok: number[]; reply: Fetched }> = [];
      for (const call of await plan(worlds)) replies.push({ ok: call.ok ?? [200], reply: await send(method, call) });
      mutated.set(route, replies);
      // A window action lets the foes play on after its reply; their events are read too, so they finish first.
      if (route === 'POST /api/campaigns/:id/combat/act') {
        const { sweepDone } = await import('../src/combat/act.js');
        const { resolvePendingRollsImmediately } = await import('./helpers.js');
        // Any roll card the sweep raises is answered at once, so it cannot stall the walk.
        const stopClicking = resolvePendingRollsImmediately(db);
        try {
          await sweepDone(worlds.main.campaignId);
        } finally {
          stopClicking();
        }
      }
      // The fresh campaign is watched from the moment it exists, before a map is uploaded into it.
      if (route === 'POST /api/campaigns' && replies[0]!.reply.status === 201) {
        worlds.fresh = (replies[0]!.reply.json as { id: number }).id;
        await watch(worlds.fresh);
      }
    }
  } finally {
    if (portraitsBefore === undefined) delete process.env.DND_AI_PORTRAITS_DIR;
    else process.env.DND_AI_PORTRAITS_DIR = portraitsBefore;
    rmSync(portraits, { recursive: true, force: true });
  }
  undoReply = mutated.get('POST /api/campaigns/:id/combat/undo')![0]!.reply;
  for (const socket of sockets) await socket.close();
  socketMessages = sockets.flatMap((socket) => socket.messages);
}, 120_000);

afterAll(async () => {
  await stop();
});

describe('the secret-field registry', () => {
  it('plants every DM-only field, and nothing the registry does not name', () => {
    const ids = dmOnly.map((field) => field.id).sort();
    expect(Object.keys(world.plants).sort()).toEqual(ids);
    for (const [id, plant] of Object.entries(world.plants)) {
      expect(plant.markers.length > 0 || plant.keyed !== undefined, `${id} plants nothing`).toBe(true);
    }
  });

  it('really writes every marker into the database', () => {
    const stored = databaseText();
    const missing = Object.entries(world.plants).flatMap(([id, plant]) =>
      plant.markers.filter((marker) => !stored.includes(marker.toLowerCase())).map((marker) => `${id}: ${marker}`),
    );
    expect(missing).toEqual([]);
  });

  it('names exactly the player-only settings as player-only', async () => {
    const { PLAYER_ONLY_SETTINGS } = await import('../src/core/settings.js');
    expect(playerOnly.map((field) => field.id)).toEqual([...PLAYER_ONLY_SETTINGS]);
  });
});

describe('every GET /api route is read as the player', () => {
  it('calls or exempts every GET /api route the server registers', () => {
    const registered = apiGetRoutes(app);
    expect(registered.length).toBeGreaterThan(20);
    const planned = [...Object.keys(CALLS), ...Object.keys(EXEMPT)];
    expect(registered.filter((route) => !planned.includes(route)), 'routes neither called nor exempted').toEqual([]);
    expect(planned.filter((route) => !registered.includes(route)), 'planned routes the server no longer has').toEqual([]);
    for (const [route, reason] of Object.entries(EXEMPT)) expect(reason.trim(), route).not.toBe('');
  });

  for (const route of Object.keys(CALLS)) {
    it(`${route} answers without a DM-only secret`, () => {
      const results = fetched.get(route)!;
      const calls = CALLS[route]!(world);
      results.forEach((result, i) => {
        expect(calls[i]!.ok ?? [200], `${result.url} answered ${result.status}: ${result.text.slice(0, 200)}`).toContain(
          result.status,
        );
      });
      // A route whose calls may miss still has to answer one of them for real.
      expect(results.some((result) => result.status === 200), `${route} never answered 200`).toBe(true);
      expect(unexpectedLeaks(route, results.flatMap(leaksIn))).toEqual([]);
    });
  }

  it('keeps every DM-only secret out of the WebSocket snapshot', () => {
    expect(snapshot.json).toBeTruthy();
    expect(unexpectedLeaks('ws snapshot', leaksIn(snapshot))).toEqual([]);
  });

  it('keeps every DM-only secret out of the reply to the undo button', () => {
    expect(undoReply.status, undoReply.text).toBe(200);
    expect(leaksIn(undoReply)).toEqual([]);
    expect((undoReply.json as { undone: string }).undone).toBe('the last action');
  });

  it('keeps a secret faction out of the rival backlash the player reads', () => {
    // The deed against the secret faction wrote backlash on its open rival, whose reasons the player sees.
    const backlash = db
      .prepare('SELECT reason FROM world_attitude WHERE campaign_id = ? AND rival_of = ?')
      .get(world.campaignId, world.secretFactionId) as { reason: string } | undefined;
    expect(backlash?.reason).toBe('Routed a ring of smugglers (rival of a hidden rival)');
    const worldPayload = fetched.get('/api/campaigns/:id/world')![0]!;
    expect(leaksIn(worldPayload).filter((leak) => leak.field === 'secret_faction')).toEqual([]);
    expect(leaksIn(snapshot).filter((leak) => leak.field === 'secret_faction')).toEqual([]);
  });

  it('pins each known leak to a registry field and a surface this test reads', () => {
    const surfaces = [...Object.keys(CALLS), 'ws snapshot', ...Object.keys(MUTATIONS), 'ws events'];
    for (const known of KNOWN_LEAKS) {
      expect(dmOnly.map((field) => field.id), known.reason).toContain(known.field);
      expect(surfaces, known.reason).toContain(known.surface);
    }
  });

  for (const known of KNOWN_LEAKS) {
    // Fails while the leak stands; once it is fixed it.fails reports the pass and the entry above can go.
    it.fails(`${known.surface} keeps ${known.field} out (known leak: ${known.reason})`, () => {
      const payloads =
        known.surface === 'ws snapshot'
          ? [snapshot]
          : known.surface === 'ws events'
            ? socketMessages
            : (fetched.get(known.surface) ?? mutated.get(known.surface)!.map((one) => one.reply));
      expect(payloads.flatMap(leaksIn).filter((leak) => leak.field === known.field)).toEqual([]);
    });
  }

  it('shows every keyed carrier to the player somewhere, so each key check bites', () => {
    const payloads = [...[...fetched.values()].flat(), snapshot];
    for (const [id, plant] of Object.entries(world.plants)) {
      if (!plant.keyed) continue;
      const seen = payloads.some((payload) => carriersIn(payload.json, plant.keyed!.carrier).length > 0);
      expect(seen, `${id}: "${plant.keyed.carrier}" never reached the player`).toBe(true);
    }
  });
});

describe('every mutating /api route answers the player, and the live feed stays clean', () => {
  it('calls or exempts every POST, PATCH and DELETE /api route the server registers', () => {
    const registered = apiMutatingRoutes(app);
    expect(registered.length).toBeGreaterThan(15);
    const planned = [...Object.keys(MUTATIONS), ...Object.keys(MUTATION_EXEMPT)];
    expect(registered.filter((route) => !planned.includes(route)), 'routes neither called nor exempted').toEqual([]);
    expect(planned.filter((route) => !registered.includes(route)), 'planned routes the server no longer has').toEqual([]);
    for (const [route, reason] of Object.entries(MUTATION_EXEMPT)) expect(reason.trim(), route).not.toBe('');
  });

  for (const route of Object.keys(MUTATIONS)) {
    it(`${route} answers without a DM-only secret`, () => {
      const replies = mutated.get(route)!;
      expect(replies.length).toBeGreaterThan(0);
      for (const { ok, reply } of replies) {
        expect(ok, `${reply.url} answered ${reply.status}: ${reply.text.slice(0, 300)}`).toContain(reply.status);
      }
      expect(unexpectedLeaks(route, replies.flatMap(({ reply }) => leaksIn(reply)))).toEqual([]);
    });
  }

  it('ran the destructive calls on the second planted campaign and left the first in place', () => {
    expect(db.prepare('SELECT id FROM campaign WHERE id = ?').get(spare.campaignId)).toBeUndefined();
    expect(db.prepare('SELECT id FROM campaign WHERE id = ?').get(world.campaignId)).toBeDefined();
  });

  it('keeps every DM-only secret out of every message the player sockets were sent', () => {
    const events = socketMessages.filter((message) => message.url.startsWith('ws event'));
    // Planting and the calls above push events; a feed that carried none would check nothing.
    expect(events.length).toBeGreaterThan(20);
    expect(events.some((message) => message.url.includes('pending_roll'))).toBe(true);
    expect(unexpectedLeaks('ws events', socketMessages.flatMap(leaksIn))).toEqual([]);
  });
});

describe('seeded bandit bands never carry a hidden place name', () => {
  it('names every bandit band after a settlement, never the area or danger it camps at', () => {
    const settlements = (
      db
        .prepare("SELECT name FROM world_place WHERE campaign_id = ? AND kind = 'settlement'")
        .all(world.campaignId) as Array<{ name: string }>
    ).map((row) => row.name);
    const hidden = db
      .prepare("SELECT name FROM world_place WHERE campaign_id = ? AND kind IN ('area', 'danger')")
      .all(world.campaignId) as Array<{ name: string }>;
    const bands = db
      .prepare("SELECT name FROM world_faction WHERE campaign_id = ? AND type = 'bandits'")
      .all(world.campaignId) as Array<{ name: string }>;
    expect(bands.length).toBeGreaterThan(0);
    for (const band of bands) {
      for (const place of hidden) expect(band.name, place.name).not.toContain(place.name);
      expect(settlements.some((name) => band.name.includes(name)), band.name).toBe(true);
    }
  });
});

describe('DM replies carry no player-only setting', () => {
  it('the player window really holds every player-only setting', () => {
    const settings = fetched.get('/api/campaigns/:id/settings')![0]!.json as Record<string, unknown>;
    for (const field of playerOnly) expect(settings, field.id).toHaveProperty(field.id);
  });

  it.each(['load_campaign', 'world'])('%s carries no player-only key in its text or any JSON in it', (tool) => {
    const reply = dmReplies.find((entry) => entry.tool === tool)!;
    const keys = playerOnly.map((field) => field.id);
    expect(reply.text.trim()).not.toBe('');
    expect(playerKeysIn(jsonIn(reply.text), keys)).toEqual([]);
    expect(playerKeysInText(reply.text, keys)).toEqual([]);
  });
});
