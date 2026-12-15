// FS1a package 8: bringing the player's own story character, and chosen companions, into a skirmish as a rested copy.
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { sweepDone } from '../src/combat/act.js';
import { withCombatLock } from '../src/combat/mutex.js';
import { activeEncounter, getBattleState, listCombatants } from '../src/combat/state.js';
import { createCampaign } from '../src/core/campaign.js';
import { addItem, applyDamage, createCompanion, grantFeature, useSpellSlot } from '../src/core/character.js';
import { classifyClause, clausesSchema, type ClauseInput } from '../src/core/mechanics.js';
import { powerReport, saveHomebrew } from '../src/core/progression.js';
import { updateSettings } from '../src/core/settings.js';
import { openDb, type Db } from '../src/db/connection.js';
import { buildParty, SCENARIOS } from '../src/skirmish/scenarios.js';
import { startHttpServer } from '../src/transport/http.js';

process.env.DND_AI_PORTRAITS_DIR ??= mkdtempSync(join(tmpdir(), 'dnd-portraits-fs1-own-'));

const SECRET = 'fs1owncharactersecret0123456789ab';
const realRandom = Math.random;

let db: Db;
let base: string;
let stop: () => Promise<void>;

beforeEach(async () => {
  db = openDb(':memory:');
  const started = await startHttpServer(db, { port: 0, secret: SECRET });
  base = `http://127.0.0.1:${started.port}`;
  stop = started.close;
  // Every die at its lowest, so no foe lands a blow while a test reads the fight.
  Math.random = () => 0;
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

async function settled(campaignId: number): Promise<void> {
  await sweepDone(campaignId);
  await withCombatLock(campaignId, () => undefined);
}

async function launch(body: unknown): Promise<Reply> {
  const reply = await call('POST', '/api/skirmishes', body);
  if (reply.status === 201) await settled(reply.body.campaign_id as number);
  return reply;
}

const count = (table: string): number => (db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number }).n;

const rowCounts = () =>
  Object.fromEntries(['campaign', 'character', 'skirmish', 'encounter', 'combatant', 'homebrew', 'session', 'checkpoint', 'event'].map((t) => [t, count(t)]));

/** Every row of one campaign in every table that scopes rows by campaign, plus the campaign row itself. */
function fingerprint(campaignId: number): unknown {
  const tables = (db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name").all() as Array<{ name: string }>)
    .map((t) => t.name)
    .filter((name) => db.prepare('SELECT 1 FROM pragma_table_info(?) WHERE name = ?').get(name, 'campaign_id'));
  return {
    campaign: db.prepare('SELECT * FROM campaign WHERE id = ?').get(campaignId),
    ...Object.fromEntries(tables.map((t) => [t, db.prepare(`SELECT * FROM "${t}" WHERE campaign_id = ? ORDER BY rowid`).all(campaignId)])),
  };
}

const GRIT = {
  name: "Wayfarer's Grit",
  text: 'As an action, you grit your teeth and gain 1d8 + 2 Temporary Hit Points. Once per Short Rest.',
  clauses: [{ when: 'action', do: [{ kind: 'temp_hp', dice: '1d8+2' }], uses: { per: 'short', count: 1 } }] as ClauseInput[],
};

interface Story {
  campaignId: number;
  pcId: number;
  companionId: number;
  retiredId: number;
  homebrewId: number;
}

/** A story campaign with a level 5 cleric who has taken damage and spent resources, a companion, two magic items and a homebrew boon. */
function storyWithCleric(name = 'The Long Road'): Story {
  const { campaign_id } = createCampaign(db, { name, story_shape: 'sandbox', premise: 'A story of its own.' });
  const ids = buildParty(db, campaign_id, SCENARIOS.practice, { class: 'Cleric', level: 5 });
  const pcId = ids.get('Rook')!;
  const companionId = createCompanion(db, {
    campaign_id,
    name: 'Tamsin',
    source: { class: 'Wizard', species: 'Human', background: 'Sage', level: 5 },
  }).companion!.id;
  const retiredId = createCompanion(db, {
    campaign_id,
    name: 'Old Gil',
    source: { class: 'Fighter', species: 'Human', background: 'Soldier', level: 2 },
  }).companion!.id;
  db.prepare("UPDATE character SET status = 'retired' WHERE id = ?").run(retiredId);

  const clauses = clausesSchema.parse(GRIT.clauses);
  for (const clause of clauses) expect(classifyClause(clause).status).toBe('runs');
  const entry = saveHomebrew(db, {
    campaign_id,
    kind: 'feature',
    name: GRIT.name,
    schema: { text: GRIT.text, mechanics: {}, clauses },
    report: powerReport({ clauses }),
    created_by: 'player',
  });
  grantFeature(db, { campaign_id, character_id: pcId, name: GRIT.name, text: GRIT.text, source: 'homebrew', mechanics: { homebrew_id: entry.id } });

  addItem(db, { campaign_id, character_id: pcId, name: 'Cloak of Protection' });
  addItem(db, { campaign_id, character_id: pcId, name: 'Ring of Protection', unidentified: true });
  useSpellSlot(db, { campaign_id, character_id: pcId, level: 1 });
  useSpellSlot(db, { campaign_id, character_id: pcId, level: 2 });
  applyDamage(db, { campaign_id, character_id: pcId, amount: 9, type: 'slashing' });
  applyDamage(db, { campaign_id, character_id: companionId, amount: 5, type: 'slashing' });
  // Every counted feature use spent, and two Hit Point Dice gone.
  for (const id of [pcId, companionId]) {
    const row = db.prepare('SELECT features_json, hit_dice_json FROM character WHERE id = ?').get(id) as { features_json: string; hit_dice_json: string };
    const features = (JSON.parse(row.features_json) as Array<{ mechanics?: { max?: number; used?: number } }>).map((f) =>
      f.mechanics?.max ? { ...f, mechanics: { ...f.mechanics, used: f.mechanics.max } } : f,
    );
    db.prepare('UPDATE character SET features_json = ?, hit_dice_json = ? WHERE id = ?').run(
      JSON.stringify(features),
      JSON.stringify({ ...JSON.parse(row.hit_dice_json), used: 2 }),
      id,
    );
  }
  return { campaignId: campaign_id, pcId, companionId, retiredId, homebrewId: entry.id };
}

type Row = Record<string, unknown>;

/** A sheet without what a copy or a long rest changes: ids, times, hit points, slots used, dice used, uses spent. */
function sheetShape(row: Row, homebrew: Map<number, number> = new Map()): Row {
  const parse = (column: string) => JSON.parse(row[column] as string);
  const features = (parse('features_json') as Array<{ mechanics?: Record<string, unknown> }>).map((f) => {
    if (!f.mechanics) return f;
    const { used: _used, ...mechanics } = f.mechanics;
    void _used;
    if (typeof mechanics.homebrew_id === 'number') {
      const moved = homebrew.get(mechanics.homebrew_id);
      if (moved !== undefined && typeof mechanics.resource === 'string') {
        mechanics.resource = mechanics.resource.replace(`homebrew:${mechanics.homebrew_id}:`, `homebrew:${moved}:`);
      }
      mechanics.homebrew_id = moved ?? mechanics.homebrew_id;
    }
    return { ...f, mechanics };
  });
  const slots = Object.fromEntries(Object.entries(parse('spell_slots_json') as Record<string, { max: number }>).map(([k, v]) => [k, v.max]));
  const dice = parse('hit_dice_json') as { die: string; max: number };
  const {
    id: _id,
    campaign_id: _c,
    created_at: _ca,
    updated_at: _ua,
    hp_current: _hp,
    temp_hp: _thp,
    inspiration: _insp,
    last_long_rest_at: _llr,
    death_saves_json: _ds,
    concentration_json: _conc,
    ...rest
  } = row;
  void [_id, _c, _ca, _ua, _hp, _thp, _insp, _llr, _ds, _conc];
  return { ...rest, features_json: features, spell_slots_json: slots, hit_dice_json: { die: dice.die, max: dice.max } };
}

describe('bring my own character', () => {
  it('copies a level 5 cleric and a companion as they stand, rested, with the homebrew they use, and the original never changes', async () => {
    const story = storyWithCleric();
    const before = fingerprint(story.campaignId);
    const original = db.prepare('SELECT * FROM character WHERE id = ?').get(story.pcId) as Row;
    const originalCompanion = db.prepare('SELECT * FROM character WHERE id = ?').get(story.companionId) as Row;
    expect(original.hp_current).toBeLessThan(original.hp_max as number);

    const reply = await launch({ scenario: 'ambush', party_from: { character_id: story.pcId, companion_ids: [story.companionId] } });
    expect(reply.status, reply.text).toBe(201);
    const campaignId = reply.body.campaign_id as number;
    expect(reply.body.skirmish.party).toBe('Rook, a level 5 Cleric (you); and Tamsin, a level 5 Wizard');
    expect(fingerprint(story.campaignId)).toEqual(before);

    const copies = db.prepare('SELECT * FROM character WHERE campaign_id = ? ORDER BY id').all(campaignId) as Row[];
    expect(copies.map((c) => c.name)).toEqual(['Rook', 'Tamsin']);
    const [copy, companion] = copies as [Row, Row];
    expect(copy).toMatchObject({ is_pc: 1, role: 'pc', status: 'active', level: 5 });
    expect(companion).toMatchObject({ is_pc: 0, role: 'companion', status: 'active', level: 5 });

    // The homebrew boon came along as the save's own row, unchanged, and the copy's feature points at it.
    const copiedFeature = (JSON.parse(copy.features_json as string) as Array<{ name: string; mechanics?: { homebrew_id?: number } }>).find(
      (f) => f.name === GRIT.name,
    )!;
    const copiedHomebrewId = copiedFeature.mechanics!.homebrew_id!;
    expect(copiedHomebrewId).not.toBe(story.homebrewId);
    const pick = (id: number) => db.prepare('SELECT campaign_id, scope, kind, name, schema_json, power_report_json, power_label, created_by FROM homebrew WHERE id = ?').get(id) as Row;
    expect(pick(copiedHomebrewId)).toEqual({ ...pick(story.homebrewId), campaign_id: campaignId });
    const homebrew = new Map([[story.homebrewId, copiedHomebrewId]]);

    // The sheet is the original's apart from hit points and resources, which are full.
    expect(sheetShape(copy)).toEqual(sheetShape(original, homebrew));
    expect(sheetShape(companion)).toEqual(sheetShape(originalCompanion));
    for (const row of copies) {
      expect(row.hp_current).toBe(row.hp_max);
      for (const slot of Object.values(JSON.parse(row.spell_slots_json as string) as Record<string, { used: number }>)) expect(slot.used).toBe(0);
      expect(JSON.parse(row.hit_dice_json as string).used).toBe(0);
      for (const f of JSON.parse(row.features_json as string) as Array<{ name: string; mechanics?: { used?: number } }>) {
        expect(f.mechanics?.used ?? 0, f.name).toBe(0);
      }
    }
    expect(JSON.parse(copy.spells_json as string).prepared).toEqual(JSON.parse(original.spells_json as string).prepared);
    expect(JSON.parse(copy.inventory_json as string)).toEqual(JSON.parse(original.inventory_json as string));

    // The unidentified ring is still a mystery on the player's sheet of the copy; the cloak is named.
    const sheet = await call('GET', `/api/characters/${copy.id}/sheet`);
    expect(sheet.status, sheet.text).toBe(200);
    expect(sheet.text).toContain('Cloak of Protection');
    expect(sheet.text).not.toContain('Ring of Protection');

    // The boon is among the copy's legal actions and grants what its clause says when used through the window.
    updateSettings(db, campaignId, { player_rolls: 'none' });
    const encounter = activeEncounter(db, campaignId)!;
    const rook = listCombatants(db, encounter.id).find((c) => c.name === 'Rook')!;
    const index = listCombatants(db, encounter.id).findIndex((c) => c.id === rook.id);
    db.prepare('UPDATE encounter SET turn_index = ? WHERE id = ?').run(index, encounter.id);
    db.prepare('UPDATE combatant SET action_used = 0, bonus_used = 0, movement_left = speed WHERE id = ?').run(rook.id);
    const listed = getBattleState(db, campaignId, true)!.legal_actions.find((a) => a.label.includes(GRIT.name));
    expect(listed).toBeDefined();
    const used = await call('POST', `/api/campaigns/${campaignId}/combat/act`, { kind: 'use', actor_id: rook.id, action_name: listed!.id.replace(/^feature:/, '') });
    expect(used.status, used.text).toBe(200);
    expect(listCombatants(db, encounter.id).find((c) => c.id === rook.id)!.temp_hp).toBeGreaterThanOrEqual(3);

    // A fight in the skirmish, then leaving it, changes nothing in the story campaign.
    await call('POST', `/api/campaigns/${campaignId}/combat/act`, { kind: 'end_turn', actor_id: rook.id });
    await settled(campaignId);
    expect((await call('POST', `/api/skirmishes/${reply.body.skirmish.id}/abandon`)).status).toBe(200);
    expect(fingerprint(story.campaignId)).toEqual(before);
  });

  it('plays it again from the original as it stands then, and refuses once the original is gone', async () => {
    const story = storyWithCleric();
    const reply = await launch({ scenario: 'tutorial', party_from: { character_id: story.pcId } });
    expect(reply.status, reply.text).toBe(201);
    const skirmishId = reply.body.skirmish.id as number;
    const recipe = JSON.parse((db.prepare('SELECT recipe_json FROM skirmish WHERE id = ?').get(skirmishId) as { recipe_json: string }).recipe_json);
    expect(recipe.party_from).toEqual({ character_id: story.pcId, companion_ids: [] });
    expect((await call('POST', `/api/skirmishes/${skirmishId}/abandon`)).status).toBe(200);

    // The original goes up a level's worth of hit points in the story; the rematch copies it as it stands now.
    db.prepare('UPDATE character SET hp_max = hp_max + 7 WHERE id = ?').run(story.pcId);
    const again = await launch({ scenario: 'tutorial', party_from: { character_id: story.pcId } });
    expect(again.status).toBe(201);
    await call('POST', `/api/skirmishes/${again.body.skirmish.id}/abandon`);
    const rematched = await call('POST', `/api/skirmishes/${skirmishId}/rematch`, { seed: 'same' });
    expect(rematched.status, rematched.text).toBe(201);
    await settled(rematched.body.campaign_id);
    const hpMax = (id: number) => (db.prepare('SELECT hp_max FROM character WHERE campaign_id = ? AND is_pc = 1').get(id) as { hp_max: number }).hp_max;
    expect(hpMax(rematched.body.campaign_id)).toBe(hpMax(story.campaignId));
    await call('POST', `/api/skirmishes/${rematched.body.skirmish.id}/abandon`);

    expect((await call('DELETE', `/api/campaigns/${story.campaignId}`)).status).toBe(200);
    const counts = rowCounts();
    const refused = await call('POST', `/api/skirmishes/${skirmishId}/rematch`, { seed: 'new' });
    expect(refused.status).toBe(409);
    expect(refused.body.error).toMatch(/copied is gone.*Pick a character/);
    expect(rowCounts()).toEqual(counts);
  });

  it('refuses an unknown character, a companion that is not theirs and a dead character in the player\'s words, leaving nothing behind', async () => {
    const story = storyWithCleric();
    const other = storyWithCleric('Another Road');
    const { campaign_id: emptyStory } = createCampaign(db, { name: 'Empty', story_shape: 'sandbox', premise: 'Nobody yet.' });
    void emptyStory;
    db.prepare("UPDATE character SET status = 'dead' WHERE id = ?").run(other.pcId);
    const skirmish = await launch({ scenario: 'tutorial' });
    const skirmishPc = (db.prepare('SELECT id FROM character WHERE campaign_id = ? AND is_pc = 1').get(skirmish.body.campaign_id) as { id: number }).id;
    const before = rowCounts();
    const storyPrint = fingerprint(story.campaignId);
    const cases: Array<[unknown, RegExp]> = [
      [{ character_id: 99999 }, /no character 99999 to bring\. Pick one/],
      [{ character_id: skirmishPc }, /no character \d+ to bring\. Pick one/],
      [{ character_id: story.pcId, companion_ids: [other.companionId] }, /Companion \d+ does not travel with Rook\. Pick from Rook's companions/],
      [{ character_id: story.pcId, companion_ids: [story.retiredId] }, /does not travel with Rook/],
      [{ character_id: story.pcId, companion_ids: [story.pcId] }, /does not travel with Rook/],
      [{ character_id: other.pcId }, /Rook has died, so they cannot fight here\. Pick a living character/],
    ];
    for (const [party_from, message] of cases) {
      const reply = await launch({ scenario: 'tutorial', party_from });
      expect(reply.status, JSON.stringify(party_from)).toBe(400);
      expect(reply.body.error).toMatch(message);
      expect(reply.body.error).not.toMatch(/\bDM\b|_id|party_from|character_id/);
    }
    expect(rowCounts()).toEqual(before);
    expect(fingerprint(story.campaignId)).toEqual(storyPrint);
    expect((await launch({ scenario: 'tutorial', party_from: { character_id: 'Rook' } })).status).toBe(400);
  });
});

describe('the character list', () => {
  it("lists story campaigns' living player characters with their active companions, never a skirmish's or a deleted campaign's", async () => {
    const story = storyWithCleric();
    const gone = storyWithCleric('Deleted Road');
    db.prepare("UPDATE campaign SET deleted_at = '2026-12-01T00:00:00.000Z' WHERE id = ?").run(gone.campaignId);
    const fallen = storyWithCleric('Fallen Road');
    db.prepare("UPDATE character SET status = 'dead' WHERE id = ?").run(fallen.pcId);
    const own = await launch({ scenario: 'tutorial', party_from: { character_id: story.pcId, companion_ids: [story.companionId] } });
    await launch({ scenario: 'crypt' });
    expect(own.status).toBe(201);

    const list = await call('GET', '/api/skirmishes/characters');
    expect(list.status).toBe(200);
    expect(list.body).toEqual({
      characters: [
        {
          character_id: story.pcId,
          campaign_id: story.campaignId,
          campaign_name: 'The Long Road',
          name: 'Rook',
          level: 5,
          class: 'Cleric',
          companions: [{ character_id: story.companionId, name: 'Tamsin', level: 5, class: 'Wizard' }],
        },
      ],
    });
    expect(list.text).not.toMatch(/hp_|"ac"|dm_note|secret|Ring of Protection/);
  });
});
