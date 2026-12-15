// FS1a package 5: skirmishes, seeded window-run fights the player launches, replays, leaves and reads the record of.
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { attack, endEncounter } from '../src/combat/engine.js';
import type { BattleMap } from '../src/combat/map.js';
import { activeEncounter, getBattleState, listCombatants, type Combatant } from '../src/combat/state.js';
import { createCampaign } from '../src/core/campaign.js';
import { createCharacter } from '../src/core/character.js';
import { openPendingRolls, resolvePendingRoll } from '../src/core/rolls.js';
import { levelForXp } from '../src/core/rules.js';
import { getSettings, updateSettings } from '../src/core/settings.js';
import { openDb, type Db } from '../src/db/connection.js';
import { SCENARIOS, type ScenarioId } from '../src/skirmish/scenarios.js';
import { startHttpServer } from '../src/transport/http.js';

process.env.DND_AI_PORTRAITS_DIR ??= mkdtempSync(join(tmpdir(), 'dnd-portraits-fs1-skirmish-'));

const SECRET = 'fs1skirmishsecret0123456789abcdef';
/** Pins every d20 to a natural 20. */
const NAT_20 = 0.041;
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

interface Reply {
  status: number;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  body: any;
  text: string;
}

async function call(method: string, path: string, body?: unknown): Promise<Reply> {
  const res = await fetch(`${base}${path}`, {
    method,
    headers: body === undefined ? {} : { 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  return { status: res.status, body: text ? JSON.parse(text) : null, text };
}

const launch = (body: unknown): Promise<Reply> => call('POST', '/api/skirmishes', body);

const count = (table: string): number => (db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number }).n;

/** Every row a launch writes, counted, so a refused launch can be shown to leave nothing behind. */
const rowCounts = () =>
  Object.fromEntries(['campaign', 'character', 'skirmish', 'encounter', 'combatant', 'homebrew', 'session'].map((t) => [t, count(t)]));

/** Every row of one campaign in every table that scopes rows by campaign, plus the campaign row itself. */
function fingerprint(campaignId: number): unknown {
  const tables = (db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name").all() as Array<{ name: string }>)
    .map((t) => t.name)
    .filter((name) => db.prepare('SELECT 1 FROM pragma_table_info(?) WHERE name = ?').get(name, 'campaign_id'));
  return {
    campaign: db.prepare('SELECT * FROM campaign WHERE id = ?').get(campaignId),
    ...Object.fromEntries(tables.map((t) => [t, db.prepare(`SELECT * FROM "${t}" WHERE campaign_id = ? ORDER BY rowid`).all(campaignId)])),
    encounters: db
      .prepare('SELECT c.* FROM combatant c JOIN encounter e ON e.id = c.encounter_id WHERE e.campaign_id = ? ORDER BY c.id')
      .all(campaignId),
  };
}

function storyCampaign(): number {
  const { campaign_id } = createCampaign(db, { name: 'The Long Road', story_shape: 'sandbox', premise: 'A story of its own.' });
  createCharacter(db, {
    campaign_id,
    name: 'Nell',
    species: 'Human',
    class: 'Fighter',
    background: 'Soldier',
    ability_method: 'standard_array',
    abilities: { str: 15, dex: 13, con: 14, int: 8, wis: 12, cha: 10 },
    ability_bonuses: { str: 2, con: 1 },
    skill_choices: ['athletics', 'perception', 'insight'],
  });
  return campaign_id;
}

/** Hands the turn to this combatant with a fresh action economy, as a new turn would. */
function turnTo(encounterId: number, combatantId: number): void {
  const index = listCombatants(db, encounterId).findIndex((c) => c.id === combatantId);
  db.prepare('UPDATE encounter SET turn_index = ? WHERE id = ?').run(index, encounterId);
  db.prepare('UPDATE combatant SET action_used = 0, bonus_used = 0, reaction_used = 0, movement_left = speed WHERE id = ?').run(combatantId);
}

/** The player's legal actions for this party member on their own turn. */
function legalOnTurn(campaignId: number, combatant: Combatant): Array<{ id: string; label: string }> {
  turnTo(activeEncounter(db, campaignId)!.id, combatant.id);
  return getBattleState(db, campaignId, true)!.legal_actions;
}

const positions = (campaignId: number, encounterId?: number) =>
  listCombatants(db, encounterId ?? activeEncounter(db, campaignId)!.id)
    .map((c) => ({ name: c.name, x: c.x, y: c.y }))
    .sort((a, b) => a.name.localeCompare(b.name));

describe('every scenario launches', () => {
  for (const id of ['tutorial', 'ambush', 'crypt', 'veterans', 'practice'] as ScenarioId[]) {
    it(`${id}: the stated party at its levels, a recipe row, and a window-run fight with the stated foes and seed`, async () => {
      const reply = await launch({ scenario: id });
      expect(reply.status, reply.text).toBe(201);
      const campaignId = reply.body.campaign_id as number;
      expect(reply.body.campaign.id).toBe(campaignId);
      expect(reply.body.skirmish).toMatchObject({ scenario: id, state: 'running', record: null, campaign_id: campaignId });
      const scenario = SCENARIOS[id];

      const party = scenario.party({});
      const sheets = db
        .prepare('SELECT id, name, class, level, xp, is_pc, subclass FROM character WHERE campaign_id = ? ORDER BY id')
        .all(campaignId) as Array<{ id: number; name: string; class: string; level: number; xp: number; is_pc: number; subclass: string | null }>;
      expect(sheets.map((s) => ({ name: s.name, class: s.class, level: s.level, pc: s.is_pc === 1 }))).toEqual(
        party.map((m) => ({ name: m.name, class: m.class, level: m.level, pc: m.pc })),
      );
      // No level-up owed: the XP matches the level exactly.
      for (const s of sheets) expect(levelForXp(s.xp), s.name).toBe(s.level);

      const row = db.prepare('SELECT * FROM skirmish WHERE campaign_id = ?').get(campaignId) as { scenario: string; recipe_json: string };
      const recipe = JSON.parse(row.recipe_json);
      expect(row.scenario).toBe(id);
      expect(recipe).toMatchObject({ scenario: id, seed: scenario.seed, terrain: scenario.terrain, size: scenario.size, custom_foes: false });
      expect(recipe.foes).toEqual(JSON.parse(JSON.stringify(scenario.foes({}))));

      const encounter = activeEncounter(db, campaignId)!;
      expect(encounter).toMatchObject({ driver: 'window', seed: scenario.seed, status: 'active' });
      const combatants = listCombatants(db, encounter.id);
      const foes = combatants.filter((c) => c.team === 'enemy');
      const byCreature = new Map<string, number>();
      for (const f of foes) byCreature.set(f.stat_block!.name, (byCreature.get(f.stat_block!.name) ?? 0) + 1);
      expect(Object.fromEntries(byCreature)).toEqual(Object.fromEntries(scenario.foes({}).map((f) => [f.creature, f.count])));

      // The player clicks their own dice once the fight stands.
      expect(getSettings(db, campaignId)).toMatchObject({ roll_mode: 'player', player_rolls: 'all' });

      for (const member of combatants.filter((c) => c.team === 'party')) {
        expect(legalOnTurn(campaignId, member).length, member.name).toBeGreaterThan(0);
      }
    });
  }

  it('veterans: every class has the feature it exists to exercise, with its SRD subclass', async () => {
    const reply = await launch({ scenario: 'veterans' });
    const campaignId = reply.body.campaign_id as number;
    const combatants = listCombatants(db, activeEncounter(db, campaignId)!.id);
    const member = (name: string) => combatants.find((c) => c.name === name)!;
    const ids = (name: string) => legalOnTurn(campaignId, member(name)).map((a) => a.id);
    expect(member('Korga').kind).toBe('pc');
    expect(ids('Korga')).toContain('feature:rage');
    expect(ids('Ilsa')).toContain('feature:flurry_of_blows');
    expect(ids('Wren')).toContain('feature:cunning_action');
    expect(ids('Ser Aldric')).toContain('feature:lay_on_hands');
    expect(ids('Maeve')).toContain('cast:Eldritch Blast');
    const subclasses = Object.fromEntries(
      (db.prepare('SELECT name, subclass FROM character WHERE campaign_id = ?').all(campaignId) as Array<{ name: string; subclass: string }>).map((r) => [
        r.name,
        r.subclass,
      ]),
    );
    expect(subclasses).toEqual({
      Korga: 'Path of the Berserker',
      Ilsa: 'Warrior of the Open Hand',
      Wren: 'Thief',
      'Ser Aldric': 'Oath of Devotion',
      Maeve: 'Fiend Patron',
    });
    // Sneak Attack and Extra Attack are on the sheets the engine runs from.
    const features = (name: string) =>
      (JSON.parse((db.prepare('SELECT features_json FROM character WHERE campaign_id = ? AND name = ?').get(campaignId, name) as { features_json: string }).features_json) as Array<{ name: string }>).map((f) => f.name);
    expect(features('Wren')).toContain('Sneak Attack');
    expect(features('Korga')).toContain('Extra Attack');
  });

  it('practice: the chosen class and level, against a target that never has an attack to make', async () => {
    const reply = await launch({ scenario: 'practice', options: { class: 'wizard', level: 3 } });
    expect(reply.status, reply.text).toBe(201);
    const campaignId = reply.body.campaign_id as number;
    const pc = db.prepare('SELECT class, level FROM character WHERE campaign_id = ?').get(campaignId);
    expect(pc).toEqual({ class: 'Wizard', level: 3 });
    const target = listCombatants(db, activeEncounter(db, campaignId)!.id).find((c) => c.team === 'enemy')!;
    expect(target.name).toBe('Training Armor');
    const block = target.stat_block!;
    for (const action of [...block.actions, ...block.bonus_actions, ...block.reactions, ...block.legendary_actions]) {
      expect(action.kind).not.toMatch(/attack/);
      expect(action.attack_bonus).toBeUndefined();
      expect(action.damage ?? []).toEqual([]);
    }
    const bad = await launch({ scenario: 'practice', options: { class: 'Necromancer' } });
    expect(bad.status).toBe(400);
    expect(bad.body.error).toMatch(/Pick one of: .*Fighter/);
  });

  it('homebrew: the ambush fighter carries a homebrew boon the engine runs, listed among his actions', async () => {
    const reply = await launch({ scenario: 'ambush' });
    const campaignId = reply.body.campaign_id as number;
    const bram = listCombatants(db, activeEncounter(db, campaignId)!.id).find((c) => c.name === 'Bram')!;
    const listed = legalOnTurn(campaignId, bram).find((a) => a.label.includes("Roadwarden's Resolve"));
    expect(listed).toBeDefined();
    const feature = (
      JSON.parse((db.prepare('SELECT features_json FROM character WHERE id = ?').get(bram.character_id) as { features_json: string }).features_json) as Array<{
        name: string;
        source: string;
        mechanics?: { homebrew_id?: number };
      }>
    ).find((f) => f.name === "Roadwarden's Resolve")!;
    expect(feature.source).toBe('homebrew');
    expect(db.prepare('SELECT kind, campaign_id FROM homebrew WHERE id = ?').get(feature.mechanics!.homebrew_id)).toEqual({ kind: 'feature', campaign_id: campaignId });

    // Using it through the window's act route grants the temporary hit points its clause names.
    updateSettings(db, campaignId, { player_rolls: 'none' });
    turnTo(activeEncounter(db, campaignId)!.id, bram.id);
    const used = await call('POST', `/api/campaigns/${campaignId}/combat/act`, { kind: 'use', actor_id: bram.id, action_name: listed!.id.replace(/^feature:/, '') });
    expect(used.status, used.text).toBe(200);
    expect(listCombatants(db, activeEncounter(db, campaignId)!.id).find((c) => c.id === bram.id)!.temp_hp).toBeGreaterThanOrEqual(3);
  });
});

describe('a refused launch leaves nothing behind', () => {
  it('refuses an unknown scenario, an unknown creature, a count over the limit and foes that do not fit, with no rows left', async () => {
    const before = rowCounts();
    const cases: Array<[unknown, RegExp]> = [
      [{ scenario: 'dragon-hunt' }, /no skirmish called "dragon-hunt"\. Pick one of: tutorial/],
      [{ scenario: 'ambush', foes: [{ creature: 'Snarglebeast', count: 1 }] }, /no creature called "Snarglebeast".*Search the bestiary/],
      [{ scenario: 'ambush', foes: [{ creature: 'Wolf', count: 9 }] }, /between 1 and 8 of Wolf/],
      [{ scenario: 'ambush', foes: [{ creature: 'Wolf', count: 8 }, { creature: 'Bandit', count: 5 }] }, /at most 12 foes.*lower the counts/],
      [{ scenario: 'ambush', foes: [] }, /at least one creature/],
      [{ scenario: 'ambush', size: 'small', foes: [{ creature: 'Tarrasque', count: 8 }, { creature: 'Kraken', count: 4 }] }, /do not fit on the map\. Pick a larger map/],
    ];
    for (const [body, message] of cases) {
      const reply = await launch(body);
      expect(reply.status, JSON.stringify(body)).toBe(400);
      expect(reply.body.error).toMatch(message);
      expect(reply.body.error).not.toMatch(/\bDM\b|_tool|start_encounter|FS1/);
    }
    expect(rowCounts()).toEqual(before);
    const malformed = await launch({ scenario: 'ambush', foes: [{ creature: 'Wolf', count: 'many' }] });
    expect(malformed.status).toBe(400);
    expect(rowCounts()).toEqual(before);
  });
});

describe('picking the foes', () => {
  it('lists the bestiary and filters it by name, with nothing but name, rating, type and size', async () => {
    const all = await call('GET', '/api/skirmishes/bestiary');
    expect(all.status).toBe(200);
    expect(all.body.creatures.length).toBeGreaterThan(300);
    const trolls = await call('GET', '/api/skirmishes/bestiary?q=TROLL');
    expect(trolls.body.creatures.map((c: { name: string }) => c.name)).toContain('Troll');
    for (const c of trolls.body.creatures) {
      expect(c.name.toLowerCase()).toContain('troll');
      expect(Object.keys(c).sort()).toEqual(['cr', 'name', 'size', 'type']);
    }
    expect(trolls.body.creatures.find((c: { name: string }) => c.name === 'Troll')).toEqual({ name: 'Troll', cr: 5, type: 'giant', size: 'large' });
  });

  it('launches a custom foe list on a chosen map size', async () => {
    const reply = await launch({ scenario: 'ambush', size: 'small', foes: [{ creature: 'wolf', count: 3 }] });
    expect(reply.status, reply.text).toBe(201);
    const campaignId = reply.body.campaign_id as number;
    const foes = listCombatants(db, activeEncounter(db, campaignId)!.id).filter((c) => c.team === 'enemy');
    expect(foes.map((f) => f.stat_block!.name)).toEqual(['Wolf', 'Wolf', 'Wolf']);
    expect(reply.body.skirmish).toMatchObject({ custom_foes: true, foes: 'Wolf (3)' });
    const recipe = JSON.parse((db.prepare('SELECT recipe_json FROM skirmish WHERE campaign_id = ?').get(campaignId) as { recipe_json: string }).recipe_json);
    expect(recipe).toMatchObject({ size: 'small', custom_foes: true, foes: [{ creature: 'Wolf', count: 3 }] });
  });

  it("names the SRD's difficulty for hand-checked Low, Moderate, High and beyond-High fights", async () => {
    // One level 1 character: budgets of 50 (Low), 75 (Moderate) and 100 (High) XP. A Giant Rat is CR 1/8 (25 XP),
    // a Goblin Warrior CR 1/4 (50 XP), a Goblin Boss CR 1 (200 XP).
    const word = async (foes: Array<{ creature: string; count: number }>) =>
      (await call('POST', '/api/skirmishes/difficulty', { scenario: 'tutorial', foes })).body.difficulty;
    expect(await word([{ creature: 'Giant Rat', count: 2 }])).toBe('Low');
    expect(await word([{ creature: 'Giant Rat', count: 3 }])).toBe('Moderate');
    expect(await word([{ creature: 'Goblin Warrior', count: 1 }, { creature: 'Giant Rat', count: 2 }])).toBe('High');
    expect(await word([{ creature: 'Goblin Boss', count: 1 }])).toBe('Beyond High');
    // Five level 11 characters: 14,500 Moderate and 20,500 High; two Fire Giants (5,000) and three Trolls (1,800) make 15,400.
    expect((await call('POST', '/api/skirmishes/difficulty', { scenario: 'veterans' })).body.difficulty).toBe('High');
    const unknown = await call('POST', '/api/skirmishes/difficulty', { scenario: 'tutorial', foes: [{ creature: 'Nobody', count: 1 }] });
    expect(unknown.status).toBe(400);
  });
});

interface Ended {
  campaignId: number;
  skirmishId: number;
  /** The rat the fighter fells, and the one that bites him. */
  felled: string;
  bitten: string;
  summary: ReturnType<typeof endEncounter>;
}

/** Drives a short tutorial fight through engine calls: the fighter fells one rat, the other bites him, and it ends. */
async function shortFight(): Promise<Ended> {
  const reply = await launch({ scenario: 'tutorial' });
  const campaignId = reply.body.campaign_id as number;
  updateSettings(db, campaignId, { player_rolls: 'none' });
  const encounter = activeEncounter(db, campaignId)!;
  const map: BattleMap = { w: 14, h: 10, rows: Array.from({ length: 10 }, () => '.'.repeat(14)), features: [] };
  db.prepare('UPDATE encounter SET map_json = ? WHERE id = ?').run(JSON.stringify(map), encounter.id);
  const all = listCombatants(db, encounter.id);
  const pc = all.find((c) => c.kind === 'pc')!;
  const [rat1, rat2] = all.filter((c) => c.team === 'enemy');
  db.prepare('UPDATE combatant SET x = 3, y = 5 WHERE id = ?').run(pc.id);
  db.prepare('UPDATE combatant SET x = 4, y = 5 WHERE id = ?').run(rat1!.id);
  // A sentinel hit point total no damage number in this fight can equal.
  db.prepare('UPDATE combatant SET x = 3, y = 4, hp_max = 777, hp_current = 777 WHERE id = ?').run(rat2!.id);

  Math.random = () => NAT_20;
  turnTo(encounter.id, pc.id);
  await attack(db, { campaign_id: campaignId, attacker_id: pc.id, target_id: rat1!.id, action_name: 'Greatsword' });
  turnTo(encounter.id, rat2!.id);
  await attack(db, { campaign_id: campaignId, attacker_id: rat2!.id, target_id: pc.id, action_name: 'Bite' });
  Math.random = realRandom;
  db.prepare('UPDATE encounter SET round = 2 WHERE id = ?').run(encounter.id);
  const summary = endEncounter(db, { campaign_id: campaignId, outcome: 'victory' });
  return { campaignId, skirmishId: reply.body.skirmish.id as number, summary, felled: rat1!.name, bitten: rat2!.name };
}

describe('the fight record', () => {
  it('reads outcome, rounds, the totals the engine reported, the biggest hit and who dropped; no foe hit points', async () => {
    const { campaignId, skirmishId, summary, felled, bitten } = await shortFight();
    const list = await call('GET', '/api/skirmishes');
    expect(list.status).toBe(200);
    const item = list.body.skirmishes.find((s: { id: number }) => s.id === skirmishId);
    expect(item).toMatchObject({ campaign_id: campaignId, state: 'ended' });
    const record = item.record;
    expect(record.outcome).toBe('victory');
    expect(record.rounds).toBe(summary.rounds);
    expect(record.combatants).toEqual(summary.combatants);
    const dealt = summary.combatants.find((c) => c.name === 'Bram')!.damage_dealt;
    expect(dealt).toBeGreaterThan(0);
    expect(summary.combatants.find((c) => c.name === 'Bram')!.damage_taken).toBeGreaterThan(0);
    const biggest = Math.max(dealt, summary.combatants.find((c) => c.name === bitten)!.damage_dealt);
    expect(record.biggest_hit.amount).toBe(biggest);
    expect(['Bram', bitten]).toContain(record.biggest_hit.by);
    expect(record.dropped).toEqual([felled]);

    expect(list.text).not.toContain('777');
    expect(list.text).not.toMatch(/"hp_current"|"hp_max"|"ac"|"dm_note"|"secret/);
  });
});

describe('abandon', () => {
  it('ends a running fight as other, and is refused as busy while a roll waits', async () => {
    const reply = await launch({ scenario: 'ambush' });
    const campaignId = reply.body.campaign_id as number;
    const skirmishId = reply.body.skirmish.id as number;
    const encounter = activeEncounter(db, campaignId)!;
    const all = listCombatants(db, encounter.id);
    const bram = all.find((c) => c.name === 'Bram')!;
    const goblin = all.find((c) => c.team === 'enemy')!;
    const map: BattleMap = { w: 20, h: 14, rows: Array.from({ length: 14 }, () => '.'.repeat(20)), features: [] };
    db.prepare('UPDATE encounter SET map_json = ? WHERE id = ?').run(JSON.stringify(map), encounter.id);
    db.prepare('UPDATE combatant SET x = 3, y = 5 WHERE id = ?').run(bram.id);
    db.prepare('UPDATE combatant SET x = 4, y = 5 WHERE id = ?').run(goblin.id);
    turnTo(encounter.id, bram.id);

    // The player's attack waits on their own click.
    const swing = call('POST', `/api/campaigns/${campaignId}/combat/act`, { kind: 'attack', actor_id: bram.id, target_id: goblin.id, action_name: 'Greatsword' });
    let settled = false;
    void swing.then(() => (settled = true));
    for (let i = 0; i < 200 && openPendingRolls(db, campaignId).length === 0; i += 1) await new Promise((r) => setTimeout(r, 10));
    expect(openPendingRolls(db, campaignId).length).toBe(1);
    const busy = await call('POST', `/api/skirmishes/${skirmishId}/abandon`);
    expect(busy.status).toBe(409);
    expect(busy.body.error).toMatch(/still being resolved/);
    expect(activeEncounter(db, campaignId)).not.toBeNull();

    for (let i = 0; i < 400 && !settled; i += 1) {
      for (const roll of openPendingRolls(db, campaignId)) resolvePendingRoll(db, roll.id);
      await new Promise((r) => setTimeout(r, 10));
    }
    expect((await swing).status).toBe(200);

    const left = await call('POST', `/api/skirmishes/${skirmishId}/abandon`);
    expect(left.status, left.text).toBe(200);
    expect(left.body.skirmish).toMatchObject({ state: 'ended', record: { outcome: 'other' } });
    expect(activeEncounter(db, campaignId)).toBeNull();
    const again = await call('POST', `/api/skirmishes/${skirmishId}/abandon`);
    expect(again.status).toBe(409);
    expect((await call('POST', '/api/skirmishes/9999/abandon')).status).toBe(404);
  });
});

describe('play it again', () => {
  it('same seed gives the same battlefield, a new seed another; the old save stays and both list', async () => {
    const first = await launch({ scenario: 'crypt' });
    const oldCampaign = first.body.campaign_id as number;
    const skirmishId = first.body.skirmish.id as number;
    const oldEncounter = activeEncounter(db, oldCampaign)!;
    const oldMap = oldEncounter.map_json;
    const oldPositions = positions(oldCampaign);

    const running = await call('POST', `/api/skirmishes/${skirmishId}/rematch`, { seed: 'same' });
    expect(running.status).toBe(409);
    expect(running.body.error).toMatch(/still running.*Finish it or leave it/);

    expect((await call('POST', `/api/skirmishes/${skirmishId}/abandon`)).status).toBe(200);
    const oldPrint = fingerprint(oldCampaign);

    const same = await call('POST', `/api/skirmishes/${skirmishId}/rematch`, { seed: 'same' });
    expect(same.status, same.text).toBe(201);
    const sameCampaign = same.body.campaign_id as number;
    expect(sameCampaign).not.toBe(oldCampaign);
    const sameEncounter = activeEncounter(db, sameCampaign)!;
    expect(sameEncounter.seed).toBe(oldEncounter.seed);
    expect(sameEncounter.map_json).toBe(oldMap);
    expect(positions(sameCampaign)).toEqual(oldPositions);

    const fresh = await call('POST', `/api/skirmishes/${skirmishId}/rematch`, { seed: 'new' });
    expect(fresh.status, fresh.text).toBe(201);
    const freshEncounter = activeEncounter(db, fresh.body.campaign_id as number)!;
    expect(freshEncounter.seed).not.toBe(oldEncounter.seed);
    expect(freshEncounter.map_json).not.toBe(oldMap);

    expect(fingerprint(oldCampaign)).toEqual(oldPrint);
    const list = await call('GET', '/api/skirmishes');
    const listed = list.body.skirmishes.map((s: { campaign_id: number }) => s.campaign_id);
    expect(listed).toEqual(expect.arrayContaining([oldCampaign, sameCampaign, fresh.body.campaign_id]));
    expect(list.body.scenarios.map((s: { id: string }) => s.id)).toEqual(['tutorial', 'ambush', 'crypt', 'veterans', 'practice']);
    expect(list.body.scenarios.find((s: { id: string }) => s.id === 'crypt').difficulty).toBe('Moderate');
    expect(list.text).not.toMatch(/\bDM\b|start_encounter|FS1|identical dice/i);
    expect((await call('POST', '/api/skirmishes/9999/rematch', { seed: 'same' })).status).toBe(404);
    expect((await call('POST', `/api/skirmishes/${skirmishId}/rematch`, { seed: 'other' })).status).toBe(400);
  });
});

describe('a story campaign is untouched', () => {
  it('nothing a skirmish does changes an ordinary campaign, and deleting a skirmish save removes its record', async () => {
    const story = storyCampaign();
    const before = fingerprint(story);
    const reply = await launch({ scenario: 'tutorial' });
    const skirmishId = reply.body.skirmish.id as number;
    await call('POST', `/api/skirmishes/${skirmishId}/abandon`);
    await call('POST', `/api/skirmishes/${skirmishId}/rematch`, { seed: 'new' });
    await launch({ scenario: 'ambush', foes: [{ creature: 'Snarglebeast', count: 1 }] });
    const deleted = await call('DELETE', `/api/campaigns/${reply.body.campaign_id}`);
    expect(deleted.status).toBe(200);
    expect(db.prepare('SELECT COUNT(*) AS n FROM skirmish WHERE id = ?').get(skirmishId)).toEqual({ n: 0 });
    expect(fingerprint(story)).toEqual(before);
    const list = await call('GET', '/api/skirmishes');
    expect(list.body.skirmishes.map((s: { id: number }) => s.id)).not.toContain(skirmishId);
    expect(list.body.skirmishes.some((s: { campaign_id: number }) => s.campaign_id === story)).toBe(false);
  });
});
