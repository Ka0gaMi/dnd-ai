// FS1a package 16: every legal action says what the window must send for it, read off the engine, and the engine takes it.
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { sweepDone } from '../src/combat/act.js';
import type { ActionNeeds, NeedField } from '../src/combat/action-needs.js';
import { legalActions, type LegalAction } from '../src/combat/actions.js';
import { startEncounter } from '../src/combat/engine.js';
import type { BattleMap } from '../src/combat/map.js';
import { combatSheet } from '../src/combat/sheet.js';
import { aoeTargets } from '../src/combat/grid.js';
import { activeEncounter, combatLog, getBattleState, listCombatants, renderBattle, renderTurn, type Combatant } from '../src/combat/state.js';
import { dropAllSnapshots, restoreSnapshot, snapshotCombat } from '../src/combat/undo.js';
import { createCampaign } from '../src/core/campaign.js';
import { createCompanion, grantFeature } from '../src/core/character.js';
import { clausesSchema, type ClauseInput } from '../src/core/mechanics.js';
import { saveHomebrew } from '../src/core/progression.js';
import { openDb, type Db } from '../src/db/connection.js';
import { buildParty, SCENARIOS } from '../src/skirmish/scenarios.js';
import { startHttpServer } from '../src/transport/http.js';

process.env.DND_AI_PORTRAITS_DIR ??= mkdtempSync(join(tmpdir(), 'dnd-portraits-fs1-needs-'));

const SECRET = 'fs1needssecret0123456789abcdef01';
const realRandom = Math.random;

let db: Db;
let base: string;
let stop: () => Promise<void>;

beforeEach(async () => {
  db = openDb(':memory:');
  const started = await startHttpServer(db, { port: 0, secret: SECRET });
  base = `http://127.0.0.1:${started.port}`;
  stop = started.close;
});

afterEach(async () => {
  Math.random = realRandom;
  await stop();
});

interface ActResult {
  status: number;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  body: any;
}

async function act(campaignId: number, body: unknown): Promise<ActResult> {
  const res = await fetch(`${base}/api/campaigns/${campaignId}/combat/act`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
  const out = { status: res.status, body: await res.json() };
  await sweepDone(campaignId);
  return out;
}

const OPEN_MAP: BattleMap = { w: 30, h: 20, rows: Array.from({ length: 20 }, () => '.'.repeat(30)), features: [] };

interface Fight {
  campaignId: number;
  encounterId: number;
  /** The party members under test, by name. */
  members: Map<string, number>;
  foes: number[];
  near: number;
  fallen: number;
}

const place = (id: number, x: number, y: number): void => {
  db.prepare('UPDATE combatant SET x = ?, y = ? WHERE id = ?').run(x, y, id);
};

/** A window-run fight on an open map: the party under test, an ally to stand near and an ally to lie down, and foes that last. */
async function openFight(name: string, build: (campaignId: number) => Map<string, number>, foes: Array<{ creature: string; count: number }>): Promise<Fight> {
  const campaignId = createCampaign(db, { name, story_shape: 'sandbox', settings: { player_rolls: 'none' } }).campaign_id;
  const built = build(campaignId);
  createCompanion(db, { campaign_id: campaignId, name: 'Brannoc', source: { class: 'Fighter', species: 'Human', background: 'Soldier', level: 5 } });
  createCompanion(db, { campaign_id: campaignId, name: 'Fallen Odo', source: { class: 'Fighter', species: 'Human', background: 'Soldier', level: 5 } });
  await startEncounter(db, { campaign_id: campaignId, seed: 211, terrain: 'road', size: 'large', enemies: foes, driver: 'window' });
  const encounter = activeEncounter(db, campaignId)!;
  db.prepare('UPDATE encounter SET map_json = ? WHERE id = ?').run(JSON.stringify(OPEN_MAP), encounter.id);
  const all = listCombatants(db, encounter.id);
  const byCharacter = (characterId: number): Combatant => all.find((c) => c.character_id === characterId)!;
  const members = new Map([...built].map(([who, characterId]) => [who, byCharacter(characterId).id]));
  const near = all.find((c) => c.name === 'Brannoc')!.id;
  const fallen = all.find((c) => c.name === 'Fallen Odo')!.id;
  // By id, not by the initiative just rolled, so the foe in reach is the same creature every run.
  const enemies = all.filter((c) => c.team === 'enemy').map((c) => c.id).sort((a, b) => a - b);
  db.prepare("UPDATE combatant SET hp_max = 500, hp_current = 500 WHERE team = 'enemy' AND encounter_id = ?").run(encounter.id);
  return { campaignId, encounterId: encounter.id, members, foes: enemies, near, fallen };
}

/** Sets the field for this member's turn: a foe in reach, a foe at range, an ally beside it, an ally down beside it. */
function stage(f: Fight, actor: number): void {
  let parked = 0;
  for (const id of f.members.values()) if (id !== actor) place(id, 1 + 2 * parked++, 18);
  place(actor, 10, 10);
  place(f.near, 9, 10);
  place(f.fallen, 10, 11);
  db.prepare("UPDATE combatant SET hp_current = 0, conditions_json = '[\"unconscious\"]' WHERE id = ?").run(f.fallen);
  db.prepare("UPDATE character SET hp_current = 0, conditions_json = '[\"unconscious\"]' WHERE name = 'Fallen Odo'").run();
  const [inReach, atRange, ...rest] = f.foes;
  place(inReach!, 11, 10);
  place(atRange!, 18, 10);
  rest.forEach((id, i) => place(id, 26, 2 + 5 * i));
  turnTo(f, actor);
}

function turnTo(f: Fight, actor: number): void {
  const index = listCombatants(db, f.encounterId).findIndex((c) => c.id === actor);
  db.prepare('UPDATE encounter SET turn_index = ? WHERE id = ?').run(index, f.encounterId);
  db.prepare("UPDATE combatant SET action_used = 0, bonus_used = 0, reaction_used = 0, movement_left = speed, flags_json = '{}' WHERE id = ?").run(actor);
  dropAllSnapshots(db, f.encounterId);
}

/** The active member's legal actions as the player's battle state carries them, each with its needs. */
function playerActions(f: Fight): LegalAction[] {
  const encounter = activeEncounter(db, f.campaignId)!;
  const combatants = listCombatants(db, encounter.id);
  const state = getBattleState(db, f.campaignId, true)!;
  const active = combatants.find((c) => c.id === state.active!.id)!;
  return legalActions(active, active.character_id ? combatSheet(db, active.character_id) : null, true, { db, encounter, combatants });
}

function unequipArmor(combatantId: number): void {
  const characterId = listCombatants(db, activeEncounterId()).find((c) => c.id === combatantId)!.character_id!;
  const row = db.prepare('SELECT inventory_json FROM character WHERE id = ?').get(characterId) as { inventory_json: string };
  const items = (JSON.parse(row.inventory_json) as Array<{ name: string; equipped?: boolean }>).map((item) =>
    /armor/i.test(item.name) ? { ...item, equipped: false } : item,
  );
  db.prepare('UPDATE character SET inventory_json = ? WHERE id = ?').run(JSON.stringify(items), characterId);
}

const activeEncounterId = (): number => (db.prepare("SELECT id FROM encounter WHERE status = 'active' ORDER BY id DESC LIMIT 1").get() as { id: number }).id;

const firstCandidates = (needs: ActionNeeds, field: NeedField): number[] => {
  if (field.kind !== 'creature' && field.kind !== 'creatures') return [];
  const option = needs.fields.find((one) => one.kind === 'choice' && one.required && one.options[0]?.candidates);
  return option?.kind === 'choice' ? (option.options[0]!.candidates ?? field.candidates) : field.candidates;
};

/** The act body `needs` alone builds: the first candidate or option for every required field, nothing optional. */
function bodyFrom(needs: ActionNeeds, actorId: number, combatants: Combatant[]): Record<string, unknown> {
  const body: Record<string, unknown> = { kind: needs.kind, actor_id: actorId, ...needs.fixed };
  for (const field of needs.fields) {
    if (!field.required || field.with) continue;
    switch (field.kind) {
      case 'creature':
        body[field.field] = firstCandidates(needs, field)[0];
        break;
      case 'creatures':
        body[field.field] = firstCandidates(needs, field).slice(0, 1);
        break;
      case 'point': {
        const at = combatants.find((c) => c.id === field.in_range[0]);
        if (at) body[field.field] = { x: at.x, y: at.y };
        break;
      }
      case 'choice': {
        const value = field.options[0]!.value;
        if (value !== null) body[field.field] = field.multiple ? [value] : value;
        break;
      }
      case 'number':
        body[field.field] = field.min;
        break;
      case 'toggle':
        body[field.field] = field.value;
        break;
      case 'text':
        body[field.field] = field.placeholder;
        break;
    }
    Object.assign(body, field.sets ?? {});
  }
  return body;
}

interface Tally {
  member: string;
  listed: number;
  sent: number;
  accepted: number;
  /** Optional fields sent filled, one at a time. */
  options: number;
  /** Listed with what the engine would refuse it for; each was sent anyway and refused. */
  unavailable: string[];
  gaps: string[];
  /** State lines the window shows and never sends: no move, a death save. */
  shown: number;
  refused: string[];
}

/**
 * Refusals `needs` cannot know ahead, by member and action id, with the reason. Every other listed action
 * built from its needs alone must be taken by the engine.
 */
const MAY_REFUSE: Record<string, string> = {};

/** Every legal action of this member's turn, built from its needs alone and sent through the act route, the fight put back after each. */
async function roundTrip(f: Fight, member: string, actorId: number): Promise<Tally> {
  const tally: Tally = { member, listed: 0, sent: 0, accepted: 0, options: 0, unavailable: [], gaps: [], shown: 0, refused: [] };
  stage(f, actorId);
  const list = playerActions(f);
  tally.listed = list.length;
  for (const action of list) {
    const needs = action.needs!;
    expect(needs, action.id).toBeDefined();
    // The catch-all for a slip in reading the engine is never what an action carries.
    expect(needs.gap ?? '', `${member} ${action.id}`).not.toMatch(/cannot read/);
    if (needs.gap) {
      tally.gaps.push(`${action.id}: ${needs.gap}`);
      continue;
    }
    if (needs.kind === 'none') {
      tally.shown += 1;
      continue;
    }
    stage(f, actorId);
    const combatants = listCombatants(db, f.encounterId);
    const mark = snapshotCombat(db, activeEncounter(db, f.campaignId)!, 'needs_round_trip');
    // A move is a click on the map: the cell north of the actor is free on this field.
    const body = needs.kind === 'move' ? { kind: 'move', actor_id: actorId, to: { x: 10, y: 9 } } : bodyFrom(needs, actorId, combatants);
    const res = await act(f.campaignId, body);
    restoreSnapshot(db, f.encounterId, mark.snapshot);
    dropAllSnapshots(db, f.encounterId);
    tally.sent += 1;
    const said = `${member} ${action.id}: ${res.status} ${res.body.error ?? ''} ${JSON.stringify(body)}`;
    if (needs.unavailable) {
      // What the needs say the engine refuses, the engine does refuse.
      expect(res.status, said).not.toBe(200);
      tally.unavailable.push(`${action.id}: ${needs.unavailable}`);
      continue;
    }
    if (res.status === 200) tally.accepted += 1;
    else if (MAY_REFUSE[`${member} ${action.id}`]) tally.refused.push(`${action.id}: ${MAY_REFUSE[`${member} ${action.id}`]}`);
    else tally.refused.push(`UNEXPECTED ${said}`);
    // Each optional field the needs offer, filled with its first value, is taken too.
    for (const extra of needs.kind === 'move' ? [] : optionalBodies(needs, actorId, combatants)) {
      stage(f, actorId);
      const again = snapshotCombat(db, activeEncounter(db, f.campaignId)!, 'needs_round_trip');
      const optional = await act(f.campaignId, extra.body);
      restoreSnapshot(db, f.encounterId, again.snapshot);
      dropAllSnapshots(db, f.encounterId);
      tally.options += 1;
      const key = `${member} ${action.id} ${extra.field}`;
      if (optional.status === 200) continue;
      tally.refused.push(MAY_REFUSE[key] ? `${action.id} ${extra.field}: ${MAY_REFUSE[key]}` : `UNEXPECTED ${key}: ${optional.status} ${optional.body.error ?? ''} ${JSON.stringify(extra.body)}`);
    }
  }
  return tally;
}

const report = (tally: Tally): string =>
  `[action-needs] ${tally.member}: ${tally.listed} listed, ${tally.sent} sent, ${tally.accepted} taken, ${tally.options} optional fields sent, ${tally.unavailable.length} refused as the needs said, ${tally.shown} state lines, ${tally.gaps.length} gaps${
    tally.gaps.length ? ` (${tally.gaps.join('; ')})` : ''
  }`;

const unexpected = (tallies: Tally[]): string[] => tallies.flatMap((t) => t.refused.filter((r) => r.startsWith('UNEXPECTED')));

const VETERAN_FOES = [
  { creature: 'Troll', count: 2 },
  { creature: 'Fire Giant', count: 1 },
];

const LEVEL_5 = ['Wizard', 'Cleric', 'Bard', 'Druid', 'Sorcerer', 'Ranger', 'Fighter'];

/** One body per optional field, the field filled with its first value on top of the required ones. */
function optionalBodies(needs: ActionNeeds, actorId: number, combatants: Combatant[]): Array<{ field: string; body: Record<string, unknown> }> {
  const out: Array<{ field: string; body: Record<string, unknown> }> = [];
  for (const one of needs.fields) {
    if (one.required) continue;
    const body = bodyFrom(needs, actorId, combatants);
    const partner = one.with ? needs.fields.find((f) => f.field === one.with!.field) : undefined;
    if (one.with) body[one.with.field] = partner?.kind === 'choice' && partner.multiple ? [one.with.value] : one.with.value;
    switch (one.kind) {
      case 'creature':
        if (one.candidates[0] === undefined) continue;
        body[one.field] = one.candidates[0];
        break;
      case 'creatures':
        if (one.candidates[0] === undefined) continue;
        body[one.field] = [one.candidates[0]];
        break;
      case 'choice': {
        const value = one.options[0]!.value;
        if (value === null) continue;
        body[one.field] = one.multiple ? [value] : value;
        break;
      }
      case 'number':
        body[one.field] = one.max;
        break;
      case 'toggle':
        body[one.field] = one.value;
        break;
      default:
        continue;
    }
    Object.assign(body, one.sets ?? {});
    // A pick that opens a required field of its own fills that one too: Careful Spell and who it spares.
    for (const other of needs.fields) {
      if (!other.required || !other.with || other.with.field !== one.field || body[one.field] === undefined) continue;
      const picked = body[one.field];
      if (!(Array.isArray(picked) ? picked.includes(other.with.value) : picked === other.with.value)) continue;
      if (other.kind === 'creature') body[other.field] = other.candidates[0];
      if (other.kind === 'creatures') body[other.field] = other.candidates.slice(0, 1);
      if (other.kind === 'choice') body[other.field] = other.options[0]!.value;
    }
    out.push({ field: one.field, body });
  }
  return out;
}

describe('every legal action round-trips from its needs alone', () => {
  it('for the level 11 veterans: Barbarian, Monk, Rogue, Paladin and Warlock', async () => {
    const f = await openFight('Veterans', (c) => buildParty(db, c, SCENARIOS.veterans, {}), VETERAN_FOES);
    const tallies: Tally[] = [];
    for (const [who, id] of f.members) tallies.push(await roundTrip(f, who, id));
    for (const tally of tallies) console.log(report(tally));
    if (process.env.NEEDS_DUMP) writeFileSync(process.env.NEEDS_DUMP, JSON.stringify(tallies, null, 1));
    expect(unexpected(tallies)).toEqual([]);
    expect(tallies.map((t) => t.accepted).every((n) => n > 5)).toBe(true);
  }, 180_000);

  it.each(LEVEL_5)('for a level 5 %s built through the real creation path', async (cls) => {
    const f = await openFight(`Practice ${cls}`, (c) => buildParty(db, c, SCENARIOS.practice, { class: cls, level: 5 }), [
      { creature: 'Goblin Warrior', count: 3 },
    ]);
    const [[who, id]] = [...f.members];
    // The practice Sorcerer is built in Leather Armor it is not trained in, which bars every spell; it fights without it here.
    if (cls === 'Sorcerer') unequipArmor(id!);
    const tally = await roundTrip(f, `${cls} ${who}`, id!);
    console.log(report(tally));
    if (process.env.NEEDS_DUMP) writeFileSync(`${process.env.NEEDS_DUMP}.${cls}`, JSON.stringify({ ...tally, list: (stage(f, id!), playerActions(f)) }, null, 1));
    expect(unexpected([tally])).toEqual([]);
    expect(tally.accepted).toBeGreaterThan(5);
  }, 120_000);
});

// --- the engine is the judge of who may be chosen ----------------------------------------

const needsOf = (list: LegalAction[], id: string): ActionNeeds => {
  const found = list.find((a) => a.id === id);
  expect(found, `${id} in ${list.map((a) => a.id).join(', ')}`).toBeDefined();
  return found!.needs!;
};

const field = (needs: ActionNeeds, name: string): NeedField | undefined => needs.fields.find((f) => f.field === name);

const candidatesOf = (needs: ActionNeeds, name = 'target_id'): number[] => {
  const found = field(needs, name);
  return found && (found.kind === 'creature' || found.kind === 'creatures') ? found.candidates : [];
};

async function veterans(foes = VETERAN_FOES): Promise<Fight & { member: (name: string) => number }> {
  const f = await openFight('Veterans', (c) => buildParty(db, c, SCENARIOS.veterans, {}), foes);
  return { ...f, member: (name: string) => f.members.get(name)! };
}

describe('candidates are the engine’s', () => {
  it('reach, range, total cover, a hidden foe, a downed ally, and a move that changes them', async () => {
    const f = await veterans();
    const korga = f.member('Korga');
    const [inReach, atRange] = f.foes as [number, number];
    stage(f, korga);
    let list = playerActions(f);
    expect(candidatesOf(needsOf(list, 'attack:Greataxe'))).toEqual([inReach]);
    expect(candidatesOf(needsOf(list, 'attack:Shortbow'))).toEqual(expect.arrayContaining([inReach, atRange]));

    // A wall between Korga and the foe at range is total cover: not a candidate, and the engine refuses the shot.
    const walled: BattleMap = { ...OPEN_MAP, rows: OPEN_MAP.rows.map((row, y) => (y >= 6 && y <= 14 ? `${row.slice(0, 14)}#${row.slice(15)}` : row)) };
    db.prepare('UPDATE encounter SET map_json = ? WHERE id = ?').run(JSON.stringify(walled), f.encounterId);
    list = playerActions(f);
    expect(candidatesOf(needsOf(list, 'attack:Shortbow'))).not.toContain(atRange);
    expect((await act(f.campaignId, { kind: 'attack', actor_id: korga, target_id: atRange, action_name: 'Shortbow' })).status).toBe(409);
    db.prepare('UPDATE encounter SET map_json = ? WHERE id = ?').run(JSON.stringify(OPEN_MAP), f.encounterId);

    // A hidden foe is never a candidate, for anything.
    db.prepare(`UPDATE combatant SET flags_json = '{"hidden":true}', conditions_json = '["invisible"]' WHERE id = ?`).run(inReach);
    list = playerActions(f);
    for (const action of list) {
      for (const one of action.needs!.fields) {
        if (one.kind === 'creature' || one.kind === 'creatures') expect(one.candidates, `${action.id} ${one.field}`).not.toContain(inReach);
        if (one.kind === 'point') expect(one.in_range, `${action.id} ${one.field}`).not.toContain(inReach);
      }
    }
    db.prepare(`UPDATE combatant SET flags_json = '{}', conditions_json = '[]' WHERE id = ?`).run(inReach);

    // A downed ally is a candidate for a healing spell and for first aid.
    const aldric = f.member('Ser Aldric');
    stage(f, aldric);
    list = playerActions(f);
    expect(candidatesOf(needsOf(list, 'cast:Cure Wounds'))).toContain(f.fallen);
    expect(candidatesOf(needsOf(list, 'stabilize'))).toEqual([f.fallen]);
    expect(candidatesOf(needsOf(list, 'cast:Command'), 'target_ids')).not.toContain(f.fallen);

    // A move away from the foe in reach takes it off the melee list and leaves the shot.
    stage(f, korga);
    expect((await act(f.campaignId, { kind: 'move', actor_id: korga, to: { x: 6, y: 4 } })).status).toBe(200);
    list = playerActions(f);
    const greataxe = needsOf(list, 'attack:Greataxe');
    expect(candidatesOf(greataxe)).toEqual([]);
    expect(greataxe.unavailable).toMatch(/nobody/i);
    expect(candidatesOf(needsOf(list, 'attack:Shortbow'))).toEqual(expect.arrayContaining([inReach, atRange]));
  }, 120_000);
});

describe('choices are the character’s', () => {
  it('lists exactly the slot levels with a slot left, and drops one once its last slot is spent', async () => {
    const f = await veterans();
    const aldric = f.member('Ser Aldric');
    stage(f, aldric);
    const characterId = listCombatants(db, f.encounterId).find((c) => c.id === aldric)!.character_id!;
    const slots = () =>
      JSON.parse((db.prepare('SELECT spell_slots_json FROM character WHERE id = ?').get(characterId) as { spell_slots_json: string }).spell_slots_json) as Record<
        string,
        { max: number; used: number; bonus?: number }
      >;
    const offered = (): number[] => {
      const slot = field(needsOf(playerActions(f), 'cast:Cure Wounds'), 'slot_level');
      return slot?.kind === 'choice' ? slot.options.map((o) => o.value as number) : [];
    };
    const open = (): number[] =>
      Object.entries(slots())
        .filter(([, one]) => one.max - one.used + (one.bonus ?? 0) > 0)
        .map(([level]) => Number(level));
    expect(offered()).toEqual(open());
    // Leave one level 1 slot, then spend it through the act route.
    const now = slots();
    now['1']!.used = now['1']!.max - 1;
    db.prepare('UPDATE character SET spell_slots_json = ? WHERE id = ?').run(JSON.stringify(now), characterId);
    expect(offered()).toContain(1);
    const cast = await act(f.campaignId, { kind: 'use', actor_id: aldric, action_name: 'Cure Wounds', spell: 'Cure Wounds', slot_level: 1, target_id: f.near });
    expect(cast.status).toBe(200);
    turnTo(f, aldric);
    expect(offered()).not.toContain(1);
    expect(offered()).toEqual(open());
  }, 120_000);

  it('offers Reckless Attack on the first swing only, a versatile grip and a Flurry strike, each as the engine takes it', async () => {
    const f = await veterans();
    const korga = f.member('Korga');
    const [inReach] = f.foes as [number];
    stage(f, korga);
    let greataxe = needsOf(playerActions(f), 'attack:Greataxe');
    expect(field(greataxe, 'reckless')).toMatchObject({ kind: 'toggle', value: true });
    expect(field(needsOf(playerActions(f), 'attack:Spear'), 'grip')).toMatchObject({
      kind: 'choice',
      options: [{ value: 'two_hands' }, { value: 'one_hand' }],
    });
    // The grip it offers is one the engine takes.
    expect((await act(f.campaignId, { kind: 'attack', actor_id: korga, target_id: inReach, action_name: 'Spear', grip: 'one_hand' })).status).toBe(200);
    greataxe = needsOf(playerActions(f), 'attack:Greataxe');
    expect(field(greataxe, 'reckless')).toBeUndefined();
    const late = await act(f.campaignId, { kind: 'attack', actor_id: korga, target_id: inReach, action_name: 'Greataxe', reckless: true });
    expect(late.status).toBe(409);
    expect(late.body.error).toMatch(/first/i);

    // A Flurry strike is offered once the Flurry of Blows is bought, and the engine takes it.
    const ilsa = f.member('Ilsa');
    stage(f, ilsa);
    expect(field(needsOf(playerActions(f), 'attack:Unarmed Strike'), 'flurry')).toBeUndefined();
    expect((await act(f.campaignId, { kind: 'use', actor_id: ilsa, action_name: 'flurry_of_blows' })).status).toBe(200);
    const strike = needsOf(playerActions(f), 'attack:Unarmed Strike');
    expect(field(strike, 'flurry')).toMatchObject({ kind: 'toggle', value: true });
    const flurry = await act(f.campaignId, { ...bodyFrom(strike, ilsa, listCombatants(db, f.encounterId)), flurry: true });
    expect(flurry.status, JSON.stringify(flurry.body)).toBe(200);
    expect(listCombatants(db, f.encounterId).find((c) => c.id === ilsa)!.action_used).toBe(false);
  }, 120_000);
});

describe('areas', () => {
  it('carries the shape and size the engine casts with, and the engine catches who aoeTargets gives', async () => {
    const f = await openFight('Practice Wizard', (c) => buildParty(db, c, SCENARIOS.practice, { class: 'Wizard', level: 5 }), [
      { creature: 'Goblin Warrior', count: 3 },
    ]);
    const wizard = [...f.members.values()][0]!;
    stage(f, wizard);
    // Two more foes around the one at range, so the ball catches several.
    const [, atRange, third] = f.foes as [number, number, number];
    place(third, 19, 11);
    const fireball = needsOf(playerActions(f), 'cast:Fireball');
    const point = field(fireball, 'point');
    expect(point).toMatchObject({ kind: 'point', required: true, range_ft: 150, area: { shape: 'sphere', size_ft: 20, origin: 'point' } });
    const before = listCombatants(db, f.encounterId);
    const centre = before.find((c) => c.id === atRange)!;
    const expected = aoeTargets(before, { x: 10, y: 10 }, { x: centre.x, y: centre.y }, { kind: 'sphere', size_ft: 20 }).map((t) => t.id);
    expect(expected).toEqual(expect.arrayContaining([atRange, third]));
    const cast = await act(f.campaignId, {
      kind: 'use',
      actor_id: wizard,
      action_name: 'Fireball',
      spell: 'Fireball',
      slot_level: 3,
      point: { x: centre.x, y: centre.y },
    });
    expect(cast.status).toBe(200);
    const line = (cast.body.log as Array<{ kind: string; payload: { targets?: number[] } | null }>).find((e) => e.kind === 'action');
    expect([...line!.payload!.targets!].sort()).toEqual([...expected].sort());
  }, 120_000);
});

// --- the player's eyes only -------------------------------------------------------------------------

const DM_SPEAK = [/\b[a-z]+_[a-z0-9_]+\b/, /\{/, /\b(?:re-?call|call|pass)\b/i, /\bDM\b/];

/** Every sentence `needs` puts in front of the player. */
function wordsOf(needs: ActionNeeds): string[] {
  const out = [needs.unavailable, needs.gap];
  for (const one of needs.fields) {
    out.push(one.label);
    if (one.kind === 'text') out.push(one.placeholder);
    if (one.kind === 'choice') for (const option of one.options) out.push(option.label, option.detail);
  }
  return out.filter((text): text is string => typeof text === 'string');
}

describe('player-safe', () => {
  it('names no AC, DC or hit points of a foe and no DM wording, while the numbers are hidden', async () => {
    const f = await veterans();
    db.prepare("UPDATE combatant SET ac = 4183, hp_max = 9127, hp_current = 8761 WHERE team = 'enemy' AND encounter_id = ?").run(f.encounterId);
    for (const id of f.foes) {
      const row = db.prepare('SELECT stat_block_json FROM combatant WHERE id = ?').get(id) as { stat_block_json: string };
      const block = JSON.parse(row.stat_block_json) as { actions: Array<{ text: string }> };
      block.actions = block.actions.map((a) => ({ ...a, text: `${a.text} DC 4277 Constitution save.` }));
      db.prepare('UPDATE combatant SET stat_block_json = ? WHERE id = ?').run(JSON.stringify(block), id);
    }
    // An unidentified +3 longsword in Korga's hand: the player knows its kind and nothing else.
    const korgaCharacter = listCombatants(db, f.encounterId).find((c) => c.id === f.member('Korga'))!.character_id!;
    const pack = JSON.parse((db.prepare('SELECT inventory_json FROM character WHERE id = ?').get(korgaCharacter) as { inventory_json: string }).inventory_json) as unknown[];
    pack.push({ name: 'Frostbrand Vowkeeper', qty: 1, equipped: true, magic: { rarity: 'rare', attunement: false, bonus: 3, base: 'Longsword', identified: false } });
    db.prepare('UPDATE character SET inventory_json = ? WHERE id = ?').run(JSON.stringify(pack), korgaCharacter);
    for (const [who, id] of f.members) {
      stage(f, id);
      const list = playerActions(f);
      if (who === 'Korga') {
        const blade = list.find((a) => a.id.startsWith('attack:Unidentified'));
        expect(blade?.needs?.fixed.action_name).toBe('Unidentified longsword');
        // The masked name is one the engine takes.
        const swing = await act(f.campaignId, bodyFrom(blade!.needs!, id, listCombatants(db, f.encounterId)));
        expect(swing.status, JSON.stringify(swing.body)).toBe(200);
        stage(f, id);
      }
      for (const action of list) {
        const json = JSON.stringify(action.needs);
        for (const planted of ['4183', '9127', '8761', '4277', 'Frostbrand', 'Vowkeeper', '+3']) expect(json, `${who} ${action.id}`).not.toContain(planted);
        for (const text of wordsOf(action.needs!)) {
          for (const pattern of DM_SPEAK) expect(text, `${who} ${action.id}`).not.toMatch(pattern);
        }
      }
    }
  }, 180_000);
});

describe('unchanged for the DM', () => {
  it('renders the same battle text and turn reply with needs on the actions, and draws no random number building them', async () => {
    const f = await veterans();
    for (const [, id] of f.members) {
      stage(f, id);
      const state = getBattleState(db, f.campaignId, false)!;
      const encounter = activeEncounter(db, f.campaignId)!;
      const combatants = listCombatants(db, encounter.id);
      const active = combatants.find((c) => c.id === id)!;
      Math.random = () => {
        throw new Error('needs drew a random number');
      };
      const withNeedsList = legalActions(active, combatSheet(db, active.character_id!), false, { db, encounter, combatants });
      const playerList = playerActions(f);
      Math.random = realRandom;
      expect(withNeedsList.every((a) => a.needs !== undefined) && playerList.every((a) => a.needs !== undefined)).toBe(true);
      // A random draw would have surfaced here as the catch-all's gap.
      for (const one of [...withNeedsList, ...playerList]) expect(one.needs!.gap ?? '', one.id).not.toMatch(/cannot read/);
      const dressed = { ...state, legal_actions: withNeedsList };
      const log = combatLog(db, encounter.id).slice(-5);
      expect(renderBattle(dressed)).toBe(renderBattle(state));
      expect(renderTurn(dressed, log)).toBe(renderTurn(state, log));
      expect(withNeedsList.map(({ id: one, label, hint }) => ({ id: one, label, hint }))).toEqual(state.legal_actions);
    }
  }, 180_000);
});

describe('timing', () => {
  it('builds the player battle state with needs for the veterans fight on the Warlock’s turn quickly', async () => {
    const f = await veterans(SCENARIOS.veterans.foes({}));
    stage(f, f.member('Maeve'));
    const encounter = activeEncounter(db, f.campaignId)!;
    const median = (run: () => void): number => {
      const times: number[] = [];
      for (let i = 0; i < 200; i += 1) {
        const start = performance.now();
        run();
        times.push(performance.now() - start);
      }
      return times.sort((a, b) => a - b)[100]!;
    };
    const plain = median(() => getBattleState(db, f.campaignId, true));
    const dressed = median(() => {
      const state = getBattleState(db, f.campaignId, true)!;
      const combatants = listCombatants(db, encounter.id);
      const active = combatants.find((c) => c.id === state.active!.id)!;
      state.legal_actions = legalActions(active, combatSheet(db, active.character_id!), true, { db, encounter, combatants });
    });
    console.log(`[action-needs] veterans, Warlock's turn, median of 200: battle state ${plain.toFixed(2)} ms, with needs ${dressed.toFixed(2)} ms`);
    expect(dressed).toBeLessThan(100);
  }, 180_000);
});

describe('homebrew', () => {
  it('a clause action that needs a target and one that needs nothing both carry the right needs and round-trip', async () => {
    const f = await openFight('Homebrew', (c) => {
      const built = buildParty(db, c, SCENARIOS.practice, { class: 'Fighter', level: 5 });
      const characterId = [...built.values()][0]!;
      const grant = (name: string, clauses: ClauseInput[]): void => {
        const entry = saveHomebrew(db, { campaign_id: c, kind: 'feature', name, schema: { name, text: name, clauses: clausesSchema.parse(clauses) } });
        grantFeature(db, { campaign_id: c, character_id: characterId, name, text: name, source: 'homebrew', mechanics: { homebrew_id: entry.id } });
      };
      grant('Ember Lash', [{ when: 'action', do: [{ kind: 'effect', economy: 'action', effect: { kind: 'auto', damage: { dice: '1d6', type: 'fire' } } }] }]);
      grant('Iron Breath', [{ when: 'action', do: [{ kind: 'temp_hp', amount: 5 }] }]);
      return built;
    }, [{ creature: 'Goblin Warrior', count: 2 }]);
    const fighter = [...f.members.values()][0]!;
    stage(f, fighter);
    const list = playerActions(f);
    const lash = list.find((a) => a.label.includes('Ember Lash'))!;
    const breath = list.find((a) => a.label.includes('Iron Breath'))!;
    expect(lash.needs).toMatchObject({ kind: 'use', fixed: { action_name: lash.id.slice('feature:'.length) } });
    expect(candidatesOf(lash.needs!)).toEqual(expect.arrayContaining(f.foes));
    expect(field(lash.needs!, 'target_id')).toMatchObject({ required: true });
    expect(breath.needs).toMatchObject({ kind: 'use', fixed: { action_name: breath.id.slice('feature:'.length) }, fields: [] });
    const tally = await roundTrip(f, 'Homebrew Fighter', fighter);
    console.log(report(tally));
    expect(unexpected([tally])).toEqual([]);
    for (const action of [lash, breath]) {
      stage(f, fighter);
      const res = await act(f.campaignId, bodyFrom(action.needs!, fighter, listCombatants(db, f.encounterId)));
      expect(res.status, JSON.stringify(res.body)).toBe(200);
    }
  }, 120_000);
});
