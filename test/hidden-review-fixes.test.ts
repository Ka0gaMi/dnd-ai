// Review fixes for hidden creatures: reaction cards, refusals, roll ACs, tactics, paused walks, turn indexes, id keys,
// lines rebuilt from their fields, unconfusable names, the marker preview, save DCs and nothing changed with nothing unseen.
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import WebSocket from 'ws';
import { act as windowAct, sweepDone } from '../src/combat/act.js';
import { logFor } from '../src/combat/log-view.js';
import { addCombatant } from '../src/combat/encounter.js';
import { advanceTurn, attack as engineAttack, startEncounter, useAction } from '../src/combat/engine.js';
import type { BattleMap } from '../src/combat/map.js';
import {
  partySight,
  playerBattleView,
  playerEvent,
  playerLines,
  playerPurpose,
  playerReaction,
  sightNow,
  unseenWords,
} from '../src/combat/player-view.js';
import {
  createPendingReaction,
  getPendingReaction,
  offerCards,
  openPendingReactions,
  type PendingReaction,
} from '../src/combat/reactions.js';
import {
  activeEncounter,
  battleState,
  combatLog,
  getBattleState,
  getCombatant,
  insertCombatant,
  listCombatants,
  logCombat,
  type BattleState,
  type Combatant,
  type CombatLogEntry,
  type EncounterRow,
} from '../src/combat/state.js';
import { bus, type GameEvent } from '../src/core/bus.js';
import { campaignSnapshot, createCampaign, getCharacterSheet } from '../src/core/campaign.js';
import {
  awardXp,
  createCharacter,
  createCompanion,
  grantFeature,
  levelUp,
  levelUpOptions,
  type CreateCharacterInput,
  type LevelUpChoices,
} from '../src/core/character.js';
import { clausesSchema } from '../src/core/mechanics.js';
import { saveHomebrew } from '../src/core/progression.js';
import { openPendingRolls, resolvePendingRoll, type PendingRollRow } from '../src/core/rolls.js';
import type { Ability } from '../src/core/rules.js';
import type { CampaignSettings } from '../src/core/settings.js';
import { openDb, type Db } from '../src/db/connection.js';
import { classLevelRow, findClass, findSpecies, skillChoiceGroups, spellsForClass } from '../src/srd/lookup.js';
import { HOST, startHttpServer } from '../src/transport/http.js';

process.env.DND_AI_PORTRAITS_DIR ??= mkdtempSync(join(tmpdir(), 'dnd-portraits-hidden-review-'));

const PLANTED = 'Zorvexquillian';
const NUMBERS = ['54321', '12345', '31337'];
const realRandom = Math.random;

let db: Db;
let base: string;
let wsUrl: string;
let stop: () => Promise<void>;

beforeAll(async () => {
  db = openDb(':memory:');
  db.prepare("INSERT INTO sqlite_sequence (name, seq) VALUES ('combatant', 70000)").run();
  const started = await startHttpServer(db, { port: 0, secret: 'hiddenreview0123456789abcdef012' });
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
  status?: number;
}

async function call(method: string, url: string, body?: unknown): Promise<Seen & { status: number; json: unknown }> {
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
  return { surface: `${method} ${url}`, status: res.status, text, json };
}

async function playerSocket(campaignId: number): Promise<{ seen: Seen[]; close: () => Promise<void> }> {
  const seen: Seen[] = [];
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
    seen.push({ surface: `ws ${message.type}${message.event ? ` ${message.event.kind}` : ''}`, text });
    if (message.type === 'snapshot') arrived();
  });
  await new Promise<void>((resolve, reject) => {
    socket.once('error', reject);
    socket.once('open', () => resolve());
  });
  await subscribe();
  return {
    seen,
    close: async () => {
      await subscribe();
      socket.close();
    },
  };
}

const openMap = (w = 20, h = 10): BattleMap => ({ w, h, rows: Array.from({ length: h }, () => '.'.repeat(w)), features: [] });

const resolvePending = (on: Db): (() => void) => {
  return bus.subscribe((event) => {
    if (event.kind !== 'pending_roll') return;
    const row = event.payload as PendingRollRow;
    try {
      resolvePendingRoll(on, row.id);
    } catch {
      // Already answered by the test.
    }
  });
};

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
  awardXp(db, { campaign_id: campaignId, character_id: characterId, amount: [0, 300, 900, 2700, 6500, 14000][level - 1]! });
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

interface Fight {
  campaignId: number;
  encounterId: number;
  pc: number;
  goblin: number;
  goblins: number[];
  companion: number;
}

async function openFight(
  opts: {
    pc?: (campaignId: number) => void;
    companion?: boolean;
    settings?: Partial<CampaignSettings>;
    enemies?: Array<{ creature: string; count?: number }>;
    autoRolls?: boolean;
    driver?: 'window' | 'chat';
    before?: (campaignId: number) => void;
  } = {},
): Promise<Fight> {
  const campaignId = createCampaign(db, {
    name: 'Hidden review fixes',
    story_shape: 'sandbox',
    settings: { player_rolls: 'none', ...opts.settings },
  }).campaign_id;
  (opts.pc ?? borg)(campaignId);
  if (opts.companion) {
    createCompanion(db, {
      campaign_id: campaignId,
      name: 'Sella',
      source: { class: 'Cleric', species: 'Human', background: 'Acolyte', cantrips: ['Sacred Flame', 'Guidance', 'Thaumaturgy'] },
    });
  }
  opts.before?.(campaignId);
  // Answer only the rolls made while the fight opens, never the fight's own later cards.
  const stopOpeningRolls = resolvePending(db);
  await startEncounter(db, {
    campaign_id: campaignId,
    seed: 5,
    terrain: 'road',
    size: 'small',
    enemies: opts.enemies ?? [{ creature: 'Goblin Warrior' }],
    driver: opts.driver ?? 'window',
  });
  stopOpeningRolls();
  const encounterId = activeEncounter(db, campaignId)!.id;
  db.prepare('UPDATE encounter SET map_json = ? WHERE id = ?').run(JSON.stringify(openMap()), encounterId);
  const all = listCombatants(db, encounterId);
  const goblins = all.filter((c) => c.team === 'enemy').map((c) => c.id);
  return {
    campaignId,
    encounterId,
    pc: all.find((c) => c.kind === 'pc')!.id,
    goblin: goblins[0]!,
    goblins,
    companion: all.find((c) => c.kind === 'companion')?.id ?? -1,
  };
}

const place = (id: number, x: number, y: number): void => {
  db.prepare('UPDATE combatant SET x = ?, y = ? WHERE id = ?').run(x, y, id);
};

const get = (f: Fight, id: number): Combatant => getCombatant(db, f.encounterId, id);

function order(f: Fight, ids: number[], start = 0): void {
  ids.forEach((id, i) => db.prepare('UPDATE combatant SET initiative_order = ? WHERE id = ?').run(i, id));
  db.prepare('UPDATE encounter SET turn_index = ? WHERE id = ?').run(start, f.encounterId);
  db.prepare('UPDATE combatant SET action_used = 0, bonus_used = 0, reaction_used = 0, movement_left = speed WHERE id = ?').run(ids[start]!);
}

function toughen(id: number, hp = 300): void {
  db.prepare('UPDATE combatant SET hp_max = ?, hp_current = ? WHERE id = ?').run(hp, hp, id);
  db.prepare('UPDATE character SET hp_max = ?, hp_current = ? WHERE id = (SELECT character_id FROM combatant WHERE id = ?)').run(hp, hp, id);
}

function plant(id: number): void {
  db.prepare('UPDATE combatant SET name = ?, hp_max = 54321, hp_current = 54321, ac = 12345, initiative = 31337 WHERE id = ?').run(PLANTED, id);
}

type Way = 'table' | 'hide' | 'invisible hidden' | 'invisible';

function unseen(id: number, how: Way): void {
  db.prepare(
    `UPDATE combatant SET visible = ?, flags_json = ${how === 'hide' || how === 'invisible hidden' ? `json_set(COALESCE(flags_json, '{}'), '$.hidden', json('true'))` : `json_remove(COALESCE(flags_json, '{}'), '$.hidden')`}, conditions_json = ? WHERE id = ?`,
  ).run(how === 'table' ? 0 : 1, how === 'invisible' || how === 'invisible hidden' ? '["invisible"]' : '[]', id);
}

function ambusher(f: Fight, how: Way, at: { x: number; y: number }): number {
  const block = get(f, f.goblin).stat_block!;
  db.prepare('UPDATE combatant SET alive = 0, hp_current = 0, x = 0, y = 0 WHERE id = ?').run(f.goblin);
  const id = insertCombatant(db, {
    encounter_id: f.encounterId,
    kind: 'monster',
    stat_block: block,
    name: PLANTED,
    team: 'enemy',
    initiative: 31337,
    x: at.x,
    y: at.y,
    size: 'S',
    hp_current: 54321,
    hp_max: 54321,
    ac: 12345,
    speed: 30,
    visible: false,
  });
  unseen(id, how);
  return id;
}

const encounterRow = (f: Fight): EncounterRow => db.prepare('SELECT * FROM encounter WHERE id = ?').get(f.encounterId) as EncounterRow;

const leaks = (text: string, id: number): string[] => {
  const found: string[] = [];
  if (text.includes(PLANTED)) found.push('name');
  for (const n of NUMBERS) if (text.includes(n)) found.push(n);
  if (new RegExp(`\\b${id}\\b`).test(text)) found.push('id');
  return found;
};

function dice(...values: number[]): void {
  let i = 0;
  Math.random = () => values[Math.min(i++, values.length - 1)]!;
}

const attackName = (f: Fight): string =>
  getBattleState(db, f.campaignId, true)!
    .legal_actions.find((a) => a.id.startsWith('attack:'))!
    .id.slice('attack:'.length);

function arm(campaignId: number, ...items: string[]): void {
  db.prepare('UPDATE character SET inventory_json = ? WHERE campaign_id = ? AND is_pc = 1').run(
    JSON.stringify(items.map((name) => ({ name, qty: 1, equipped: true }))),
    campaignId,
  );
}

function master(campaignId: number, ...weapons: string[]): void {
  const row = db.prepare('SELECT id, features_json FROM character WHERE campaign_id = ? AND is_pc = 1').get(campaignId) as {
    id: number;
    features_json: string;
  };
  const features = JSON.parse(row.features_json) as Array<{ name: string; mechanics?: Record<string, unknown> }>;
  const feature = features.find((f) => f.name === 'Weapon Mastery')!;
  feature.mechanics = { ...feature.mechanics, mastery_weapons: weapons };
  db.prepare('UPDATE character SET features_json = ? WHERE id = ?').run(JSON.stringify(features), row.id);
}

const rawPending = (campaignId: number): PendingRollRow[] =>
  db.prepare('SELECT * FROM pending_roll WHERE campaign_id = ? ORDER BY id').all(campaignId) as PendingRollRow[];

const openPending = (campaignId: number): PendingRollRow | undefined =>
  db.prepare('SELECT * FROM pending_roll WHERE campaign_id = ? AND resolved_at IS NULL ORDER BY id').get(campaignId) as PendingRollRow | undefined;

async function answerCardsUntil(
  acting: Promise<Seen & { status: number; json: unknown }>,
  campaignId: number,
): Promise<{ reply: Seen & { status: number; json: unknown }; pending: PendingRollRow[] }> {
  let done = false;
  let reply: Seen & { status: number; json: unknown } | undefined;
  void acting.then((one) => {
    done = true;
    reply = one;
  });
  const pending: PendingRollRow[] = [];
  for (let tries = 0; tries < 800 && !done; tries += 1) {
    const row = openPending(campaignId);
    if (row) {
      pending.push(row);
      const resolved = await call('POST', `/api/rolls/${row.id}/resolve`, {});
      expect(resolved.status).toBe(200);
    } else {
      await tick();
    }
  }
  const answered = await acting;
  await sweepDone(campaignId);
  await tick(20);
  return { reply: reply ?? answered, pending };
}

const eventMessages = (seen: Seen[]): Array<{ type: string; event?: { kind: string; text: string; payload: Record<string, unknown> } }> =>
  seen.map((one) => JSON.parse(one.text) as { type: string; event?: { kind: string; text: string; payload: Record<string, unknown> } }).filter((m) => m.type === 'event' && m.event !== undefined);

// --- Item 1: reaction cards name and identify an unseen attacker ------------------------------------------------

describe('item 1: a reaction card about an unseen attacker', () => {
  async function raise(how: 'marker' | 'table' | 'seen') {
    const f = await openFight({ pc: ROGUE });
    toughen(f.pc);
    place(f.pc, 5, 5);
    place(f.goblin, 6, 5);
    order(f, [f.pc, f.goblin]);
    plant(f.goblin);
    db.prepare('UPDATE combatant SET ac = 5 WHERE id = ?').run(f.goblin);
    if (how === 'marker') unseen(f.goblin, 'invisible');
    if (how === 'table') unseen(f.goblin, 'table');
    const encounter = encounterRow(f);
    const card = offerCards(db, encounter, {
      attacker_id: f.goblin,
      target_id: f.pc,
      hit: true,
      reactions_available: [{ action: 'uncanny_dodge', name: 'Uncanny Dodge', hint: '', holder_id: f.pc }],
    })[0]!;
    expect(card).toBeDefined();
    const socket = await playerSocket(f.campaignId);
    const stored = createPendingReaction(db, encounter, card);
    await tick(20);
    const listed = await call('GET', `/api/campaigns/${f.campaignId}/reactions`);
    const answered = await call('POST', `/api/reactions/${stored.id}/answer`, { choice: card.options[0]!.id });
    await tick(20);
    await socket.close();
    const engineRow = getPendingReaction(db, stored.id)!;
    const messages = eventMessages(socket.seen);
    return { f, card, stored, listed, answered, engineRow, messages, socket };
  }

  it('names no marker in the event, the list, the answer or the answered event, and keeps its id and the stored row', async () => {
    const { f, stored, listed, answered, engineRow, messages, socket } = await raise('marker');
    const pending = messages.find((m) => m.event?.kind === 'pending_reaction')!;
    const done = messages.find((m) => m.event?.kind === 'reaction_answered')!;
    expect(pending).toBeDefined();
    expect(done).toBeDefined();
    for (const surface of [pending.event!, done.event!, listed, answered, { text: JSON.stringify(socket.seen) }]) {
      const text = 'text' in surface ? String(surface.text) : JSON.stringify(surface);
      expect(text).not.toContain(PLANTED);
    }
    const card = (listed.json as PendingReaction[])[0]!;
    expect(card.trigger_id).toBe(f.goblin);
    expect((pending.event!.payload as unknown as PendingReaction).trigger_id).toBe(f.goblin);
    expect((done.event!.payload as unknown as PendingReaction).trigger_id).toBe(f.goblin);
    expect((answered.json as unknown as PendingReaction).trigger_id).toBe(f.goblin);
    expect(answered.status).toBe(200);
    // The stored row is whole and the answer settled in the engine.
    const row = db.prepare('SELECT trigger_id, trigger_text, answered_at, choice FROM pending_reaction WHERE id = ?').get(stored.id) as {
      trigger_id: number;
      trigger_text: string;
      answered_at: string | null;
      choice: string | null;
    };
    expect(row.trigger_id).toBe(f.goblin);
    expect(row.trigger_text).toContain(PLANTED);
    expect(row.answered_at).not.toBeNull();
    expect(row.choice).toBe('uncanny_dodge');
    expect(engineRow.answered_at).not.toBeNull();
  });

  it('turns trigger_id null for a hidden attacker and names it nowhere', async () => {
    const { f, listed, answered, messages } = await raise('table');
    const pending = messages.find((m) => m.event?.kind === 'pending_reaction')!;
    const done = messages.find((m) => m.event?.kind === 'reaction_answered')!;
    for (const text of [JSON.stringify(pending), JSON.stringify(done), listed.text, answered.text]) {
      expect(text).not.toContain(PLANTED);
    }
    expect((listed.json as unknown as PendingReaction[])[0]!.trigger_id).toBeNull();
    expect((pending.event!.payload as unknown as PendingReaction).trigger_id).toBeNull();
    expect((done.event!.payload as unknown as PendingReaction).trigger_id).toBeNull();
    expect((answered.json as unknown as PendingReaction).trigger_id).toBeNull();
    expect(f.goblin).toBeGreaterThan(0);
  });

  it('leaves a seen attacker`s card byte for byte as it was', async () => {
    const { f, stored, listed, answered, messages } = await raise('seen');
    expect(listed.json).toEqual([stored]);
    expect(messages.find((m) => m.event?.kind === 'pending_reaction')!.event!.payload).toEqual(stored);
    expect((answered.json as PendingReaction).trigger).toBe(stored.trigger);
    expect((answered.json as unknown as PendingReaction).trigger_id).toBe(f.goblin);
    expect((answered.json as PendingReaction).options).toEqual(stored.options);
    expect(playerReaction(db, stored)).toEqual(stored);
  });
});

// --- Item 2: the act route's refusal names a marker -------------------------------------------------------------

describe('item 2: refusals aimed at an unseen marker', () => {
  for (const how of ['marker', 'seen'] as const) {
    it(`${how}: attack and use refusal texts name the attacker only when the party sees it, and spend nothing`, async () => {
      const f = await openFight();
      toughen(f.pc);
      place(f.pc, 5, 5);
      place(f.goblin, 13, 5);
      order(f, [f.pc, f.goblin]);
      plant(f.goblin);
      if (how === 'marker') unseen(f.goblin, 'invisible');
      const swing = attackName(f);
      const before = db.prepare('SELECT action_used, bonus_used, reaction_used, movement_left FROM combatant WHERE id = ?').get(f.pc);
      const charBefore = db.prepare('SELECT * FROM character WHERE campaign_id = ? AND is_pc = 1').get(f.campaignId);
      const hit = await call('POST', `/api/campaigns/${f.campaignId}/combat/act`, {
        kind: 'attack',
        actor_id: f.pc,
        target_id: f.goblin,
        action_name: swing,
      });
      expect(hit.status).toBe(409);
      const error = (hit.json as { error: string }).error;
      if (how === 'marker') {
        expect(error).not.toContain(PLANTED);
        expect(error.startsWith('Something unseen is 40 ft away')).toBe(true);
      } else {
        expect(error).toBe(`${PLANTED} is 40 ft away, beyond the 5 ft reach of ${swing}.`);
      }
      const used = await call('POST', `/api/campaigns/${f.campaignId}/combat/act`, {
        kind: 'use',
        actor_id: f.pc,
        action_name: 'shove',
        target_id: f.goblin,
      });
      expect(used.status).toBe(409);
      const useError = (used.json as { error: string }).error;
      if (how === 'marker') {
        expect(useError).not.toContain(PLANTED);
        expect(useError.startsWith('Something unseen is 40 ft away')).toBe(true);
      } else {
        expect(useError).toContain(`${PLANTED} is 40 ft away`);
      }
      // Nothing was spent.
      expect(db.prepare('SELECT action_used, bonus_used, reaction_used, movement_left FROM combatant WHERE id = ?').get(f.pc)).toEqual(before);
      expect(db.prepare('SELECT * FROM character WHERE campaign_id = ? AND is_pc = 1').get(f.campaignId)).toEqual(charBefore);
      // The preview's refusal/why_not also masks the marker and names a seen foe as before.
      const preview = await call(
        'GET',
        `/api/campaigns/${f.campaignId}/combat/preview/attack?actor=${f.pc}&target=${f.goblin}&action=${encodeURIComponent(swing)}`,
      );
      expect(preview.status).toBe(200);
      const why = (preview.json as { why_not: string }).why_not;
      if (how === 'marker') {
        expect(preview.text).not.toContain(PLANTED);
        expect(why.startsWith('Something unseen is 40 ft away')).toBe(true);
      } else {
        expect(why).toBe(`${PLANTED} is 40 ft away, beyond the 5 ft reach of ${swing}. Move closer first.`);
      }
    });
  }
});

// --- Item 3: a marker's AC does not reach the roll card, roll row or reply ----------------------------------------

describe('item 3: a marker`s Armor Class stays off the roll surfaces', () => {
  it('hides AC 23456 for a marker with dc_disclosure shown, on the card, its event, the rolls route and the reply', async () => {
    dice(0.9);
    const f = await openFight({ settings: { player_rolls: 'all', dc_disclosure: 'shown' }, autoRolls: false, enemies: [{ creature: 'Goblin Warrior', count: 2 }] });
    toughen(f.pc);
    place(f.pc, 5, 5);
    place(f.goblin, 6, 5);
    order(f, [f.pc, f.goblin]);
    db.prepare('UPDATE combatant SET name = ?, ac = 23456, hp_max = 54321, hp_current = 54321 WHERE id = ?').run(PLANTED, f.goblin);
    unseen(f.goblin, 'invisible');
    const swing = attackName(f);
    const socket = await playerSocket(f.campaignId);
    const acting = call('POST', `/api/campaigns/${f.campaignId}/combat/act`, {
      kind: 'attack',
      actor_id: f.pc,
      target_id: f.goblin,
      action_name: swing,
    });
    const { reply, pending } = await answerCardsUntil(acting, f.campaignId);
    await tick(20);
    await socket.close();
    expect(reply.status).toBe(200);
    expect(reply.text).not.toContain('23456');
    expect(JSON.stringify(pending)).not.toContain('23456');
    expect(pending[0]!.dc).toBeNull();
    const pendingEvents = eventMessages(socket.seen).filter((m) => m.event?.kind === 'pending_roll');
    expect(pendingEvents.length).toBeGreaterThan(0);
    expect(JSON.stringify(pendingEvents)).not.toContain('23456');
    expect(JSON.stringify(socket.seen)).not.toContain('23456');
    const rolls = await call('GET', `/api/campaigns/${f.campaignId}/rolls?limit=200`);
    expect(rolls.text).not.toContain('23456');
    expect((rolls.json as Array<{ dc: number | null }>).every((row) => row.dc === null)).toBe(true);
  });

  it('shows a seen foe`s AC 23456 as before', async () => {
    dice(0.9);
    const f = await openFight({ settings: { player_rolls: 'all', dc_disclosure: 'shown' }, autoRolls: false });
    toughen(f.pc);
    place(f.pc, 5, 5);
    place(f.goblin, 6, 5);
    order(f, [f.pc, f.goblin]);
    db.prepare('UPDATE combatant SET name = ?, ac = 23456, hp_max = 54321, hp_current = 54321 WHERE id = ?').run(PLANTED, f.goblin);
    const swing = attackName(f);
    const socket = await playerSocket(f.campaignId);
    const acting = call('POST', `/api/campaigns/${f.campaignId}/combat/act`, {
      kind: 'attack',
      actor_id: f.pc,
      target_id: f.goblin,
      action_name: swing,
    });
    const { reply, pending } = await answerCardsUntil(acting, f.campaignId);
    await tick(20);
    await socket.close();
    expect(reply.status).toBe(200);
    expect(reply.text).toContain('23456');
    expect(pending[0]!.dc).toBe(23456);
    const pendingEvents = eventMessages(socket.seen).filter((m) => m.event?.kind === 'pending_roll');
    expect(JSON.stringify(pendingEvents)).toContain('23456');
    const rolls = await call('GET', `/api/campaigns/${f.campaignId}/rolls?limit=200`);
    expect(rolls.text).toContain('23456');
  });
});

// --- Item 4: a marker as the `from` side of tactics answers as nobody --------------------------------------------

describe('item 4: tactics from a marker', () => {
  it('answers 404 for from=<marker> as for an unknown id, and as today for to=<marker>', async () => {
    const f = await openFight();
    place(f.pc, 5, 5);
    place(f.goblin, 8, 5);
    order(f, [f.pc, f.goblin]);
    plant(f.goblin);
    unseen(f.goblin, 'invisible');
    const markerFrom = await call('GET', `/api/campaigns/${f.campaignId}/tactics?from=${f.goblin}&to=${f.pc}`);
    const nobody = await call('GET', `/api/campaigns/${f.campaignId}/tactics?from=99999&to=${f.pc}`);
    expect(markerFrom.status).toBe(404);
    expect([markerFrom.status, markerFrom.json]).toEqual([nobody.status, nobody.json]);
    const toMarker = await call('GET', `/api/campaigns/${f.campaignId}/tactics?from=${f.pc}&to=${f.goblin}`);
    expect(toMarker.status).toBe(200);
    expect((toMarker.json as { distance_ft: number }).distance_ft).toBe(15);
  });
});

// --- Item 5: a walk paused earlier says nothing about anything in the way ---------------------------------------

describe('item 5: a walk paused for a seen foe before an unseen one', () => {
  async function pausedWalk(hp: number) {
    dice(0.99, 0.99, 0.99, 0.99);
    const f = await openFight({ companion: true, enemies: [{ creature: 'Goblin Warrior', count: 2 }] });
    toughen(f.companion);
    place(f.companion, 18, 0);
    place(f.pc, 3, 5);
    place(f.goblin, 4, 5);
    const hidden = f.goblins[1]!;
    place(hidden, 3, 8);
    plant(hidden);
    unseen(hidden, 'table');
    order(f, [f.pc, f.goblin, hidden, f.companion]);
    db.prepare('UPDATE combatant SET hp_max = 300, hp_current = ?, ac = -100 WHERE id = ?').run(hp, f.pc);
    db.prepare('UPDATE character SET hp_max = 300, hp_current = ? WHERE id = (SELECT character_id FROM combatant WHERE id = ?)').run(hp, f.pc);
    const reply = await call('POST', `/api/campaigns/${f.campaignId}/combat/act`, { kind: 'move', actor_id: f.pc, to: { x: 3, y: 9 } });
    expect(reply.status).toBe(200);
    const body = reply.json as { log: Array<{ kind: string; text: string }>; move: { paused?: unknown; reached_target: boolean; position: { x: number; y: number } } };
    return { f, body };
  }

  it('a party member who survives the strike walks on to the last free cell, and only there is something in the way', async () => {
    const { f, body } = await pausedWalk(300);
    // The seen goblin's opportunity attack paused the walk and was made.
    expect(body.log.some((e) => e.kind === 'attack' && e.text.includes('opportunity attack'))).toBe(true);
    expect(body.move.paused).toBeUndefined();
    expect(body.move.position).toEqual({ x: 3, y: 7 });
    expect(body.move.reached_target).toBe(false);
    expect(body.log.filter((e) => e.kind === 'move_blocked').map((e) => e.text)).toEqual(['Something is in the way.']);
    expect(combatLog(db, f.encounterId).filter((e) => e.kind === 'move_blocked')).toHaveLength(1);
  });

  it('a party member the strike drops says nothing of anything in the way', async () => {
    const { f, body } = await pausedWalk(1);
    expect(getCombatant(db, f.encounterId, f.pc).hp_current).toBe(0);
    expect(body.move.paused).toBeDefined();
    expect(body.log.some((e) => e.kind === 'move_blocked')).toBe(false);
    expect(combatLog(db, f.encounterId).some((e) => e.kind === 'move_blocked')).toBe(false);
  });
});

// --- Item 6: a turn_start line carries no order turn_index while anything was unseen -----------------------------

describe('item 6: a turn_start line written while something was unseen', () => {
  it('has no turn_index disagreeing with the player`s state in the reply, the combat event and the combat-log route', async () => {
    const f = await openFight({ companion: true });
    toughen(f.pc);
    toughen(f.companion);
    place(f.pc, 5, 5);
    place(f.goblin, 12, 5);
    place(f.companion, 2, 2);
    plant(f.goblin);
    unseen(f.goblin, 'table');
    order(f, [f.goblin, f.pc, f.companion], 1);
    const socket = await playerSocket(f.campaignId);
    const reply = await call('POST', `/api/campaigns/${f.campaignId}/combat/act`, { kind: 'end_turn', actor_id: f.pc });
    expect(reply.status).toBe(200);
    await sweepDone(f.campaignId);
    await tick(20);
    await socket.close();
    const body = reply.json as { log: Array<{ kind: string; actor_id: number | null; payload: Record<string, unknown> }>; state: BattleState };
    const line = body.log.find((e) => e.kind === 'turn_start' && e.actor_id === f.companion)!;
    expect(line).toBeDefined();
    // The stored line keeps the engine's index, which counts the unseen goblin; no player copy carries it.
    const stored = combatLog(db, f.encounterId).filter((e) => e.kind === 'turn_start' && e.actor_id === f.companion).at(-1)!;
    expect((stored.payload as { turn_index?: number }).turn_index).toBe(2);
    expect(body.state.turn_index).toBe(1);
    expect(line.payload).not.toHaveProperty('turn_index');
    const event = eventMessages(socket.seen).find((m) => m.event?.kind === 'combat')!;
    expect(event).toBeDefined();
    const eventLine = (event.event!.payload.log as Array<{ kind: string; actor_id: number | null; payload: Record<string, unknown> }>).find(
      (e) => e.kind === 'turn_start' && e.actor_id === f.companion,
    )!;
    expect(eventLine).toBeDefined();
    expect(eventLine.payload).not.toHaveProperty('turn_index');
    const route = await call('GET', `/api/campaigns/${f.campaignId}/combat-log`);
    const routeLine = (route.json as Array<{ kind: string; actor_id: number | null; payload: Record<string, unknown> }>)
      .filter((e) => e.kind === 'turn_start' && e.actor_id === f.companion)
      .at(-1)!;
    expect(routeLine).toBeDefined();
    expect(routeLine.payload).not.toHaveProperty('turn_index');
  });
});

// --- Item 7: the masking of numbers and target state is one rule across kinds ------------------------------------

describe('item 7: every line aimed at an unseen target hides its numbers and state', () => {
  async function masteryFight() {
    const f = await openFight({ enemies: [{ creature: 'Goblin Warrior', count: 2 }] });
    arm(f.campaignId, 'Greatsword');
    master(f.campaignId, 'Greatsword');
    toughen(f.pc);
    toughen(f.goblins[1]!);
    place(f.pc, 5, 5);
    place(f.goblin, 6, 5);
    place(f.goblins[1]!, 18, 0);
    order(f, [f.pc, f.goblin, f.goblins[1]!]);
    plant(f.goblin);
    return f;
  }

  it('a Graze on a marker has no number and no applied/dead/downed payload, while the engine stores them', async () => {
    dice(0.05);
    const f = await masteryFight();
    unseen(f.goblin, 'invisible');
    const swing = attackName(f);
    const reply = await call('POST', `/api/campaigns/${f.campaignId}/combat/act`, {
      kind: 'attack',
      actor_id: f.pc,
      target_id: f.goblin,
      action_name: swing,
    });
    expect(reply.status).toBe(200);
    const lines = (reply.json as { log: Array<{ kind: string; text: string; payload: Record<string, unknown> }> }).log;
    const graze = lines.find((e) => e.kind === 'mastery')!;
    expect(graze).toBeDefined();
    expect(graze.text).not.toMatch(/\d/);
    const payload = JSON.stringify(graze.payload);
    for (const key of ['applied', 'dead', 'downed']) expect(payload).not.toContain(key);
    const stored = combatLog(db, f.encounterId).find((e) => e.kind === 'mastery')!;
    expect(JSON.stringify(stored.payload)).toContain('applied');
    expect(JSON.stringify(stored.payload)).toContain('dead');
    expect(JSON.stringify(stored.payload)).toContain('downed');
  });

  it('a hit that kills a marker says nothing of death or a damage amount, and the marker is gone', async () => {
    dice(0.99);
    const f = await masteryFight();
    db.prepare('UPDATE combatant SET hp_current = 1, hp_max = 54321, ac = 5 WHERE id = ?').run(f.goblin);
    unseen(f.goblin, 'invisible');
    expect(getBattleState(db, f.campaignId, true)!.unseen?.map((m) => m.id)).toEqual([f.goblin]);
    const swing = attackName(f);
    const reply = await call('POST', `/api/campaigns/${f.campaignId}/combat/act`, {
      kind: 'attack',
      actor_id: f.pc,
      target_id: f.goblin,
      action_name: swing,
    });
    expect(reply.status).toBe(200);
    const lines = (reply.json as { log: Array<{ kind: string; text: string; payload: Record<string, unknown> }> }).log;
    const allText = lines.map((e) => e.text).join('\n');
    expect(allText).not.toMatch(/\b(?:dead|dies|died|drops?|dropped|down|downed|falls?|fell|kills?|killed|slain|slays?|unconscious|dying|stable|0 HP)\b/i);
    for (const line of lines) {
      const p = JSON.stringify(line.payload);
      for (const key of ['applied', 'dead', 'downed']) expect(p).not.toContain(key);
    }
    const state = getBattleState(db, f.campaignId, true)!;
    expect(state.unseen ?? []).toEqual([]);
    expect(state.combatants.map((c) => c.id)).not.toContain(f.goblin);
    const stored = combatLog(db, f.encounterId);
    expect(stored.some((e) => e.kind === 'damage' && JSON.stringify(e.payload).includes('applied'))).toBe(true);
    expect(stored.some((e) => e.kind === 'kill' || e.kind === 'downed')).toBe(true);
  });

  it('a prone marker`s preview says nothing of its condition or defences, while a seen prone foe reads as before', async () => {
    const markerFight = await openFight();
    toughen(markerFight.pc);
    place(markerFight.pc, 5, 5);
    place(markerFight.goblin, 6, 5);
    order(markerFight, [markerFight.pc, markerFight.goblin]);
    plant(markerFight.goblin);
    unseen(markerFight.goblin, 'invisible');
    db.prepare('UPDATE combatant SET conditions_json = ? WHERE id = ?').run(JSON.stringify(['invisible', 'prone']), markerFight.goblin);
    const marker = await call(
      'GET',
      `/api/campaigns/${markerFight.campaignId}/combat/preview/attack?actor=${markerFight.pc}&target=${markerFight.goblin}&action=${encodeURIComponent('Greatsword')}`,
    );
    expect(marker.status).toBe(200);
    expect(marker.text).not.toContain(PLANTED);
    expect(marker.text).not.toContain('23456');
    expect(marker.text.toLowerCase()).not.toContain('prone');
    const body = marker.json as { advantage: string; reasons: string[] };
    expect(body.advantage).toBe('disadvantage');
    expect(body.reasons.join(' ')).toContain('cannot be seen');

    const seenFight = await openFight();
    toughen(seenFight.pc);
    place(seenFight.pc, 5, 5);
    place(seenFight.goblin, 6, 5);
    order(seenFight, [seenFight.pc, seenFight.goblin]);
    plant(seenFight.goblin);
    db.prepare('UPDATE combatant SET conditions_json = ? WHERE id = ?').run(JSON.stringify(['prone']), seenFight.goblin);
    const seen = await call(
      'GET',
      `/api/campaigns/${seenFight.campaignId}/combat/preview/attack?actor=${seenFight.pc}&target=${seenFight.goblin}&action=${encodeURIComponent('Greatsword')}`,
    );
    expect(seen.status).toBe(200);
    const seenBody = seen.json as { advantage: string; reasons: string[] };
    expect(seenBody.advantage).toBe('advantage');
    expect(seenBody.reasons).toEqual([expect.stringMatching(/is prone$/)]);
  });

  it('a Graze and a killing blow on a seen foe read exactly as before', async () => {
    dice(0.05);
    const f = await masteryFight();
    const swing = attackName(f);
    const grazed = await call('POST', `/api/campaigns/${f.campaignId}/combat/act`, {
      kind: 'attack',
      actor_id: f.pc,
      target_id: f.goblin,
      action_name: swing,
    });
    const graze = (grazed.json as { log: Array<{ kind: string; text: string; payload: Record<string, unknown> }> }).log.find((e) => e.kind === 'mastery')!;
    expect(graze.text).toMatch(/for \d+ slashing damage/);
    expect(JSON.stringify(graze.payload)).toContain('applied');

    const killedFight = await masteryFight();
    dice(0.99);
    db.prepare('UPDATE combatant SET hp_current = 1, hp_max = 54321, ac = 5 WHERE id = ?').run(killedFight.goblin);
    const killSwing = attackName(killedFight);
    const killed = await call('POST', `/api/campaigns/${killedFight.campaignId}/combat/act`, {
      kind: 'attack',
      actor_id: killedFight.pc,
      target_id: killedFight.goblin,
      action_name: killSwing,
    });
    const lines = (killed.json as { log: Array<{ kind: string; text: string; payload: Record<string, unknown> }> }).log;
    expect(lines.some((e) => /damage/.test(e.text) && /\d/.test(e.text))).toBe(true);
    expect(lines.some((e) => /drops dead|drops to 0 HP/.test(e.text))).toBe(true);
  });
});

// --- Item 8: REF_KEY is an explicit list of combatant-id keys ----------------------------------------------------

describe('item 8: only combatant-id keys are treated as references', () => {
  it('keeps call_id, encounter_id and effect_id equal to an unseen id, and removes target_id', async () => {
    const f = await openFight();
    place(f.pc, 5, 5);
    place(f.goblin, 6, 5);
    order(f, [f.pc, f.goblin]);
    plant(f.goblin);
    unseen(f.goblin, 'table');
    const entry = logCombat(db, encounterRow(f), {
      actor_id: f.pc,
      target_id: f.goblin,
      kind: 'feature_note',
      text: 'Borg studies the field.',
      payload: {
        call_id: f.goblin,
        encounter_id: f.goblin,
        effect_id: f.goblin,
        target_id: f.goblin,
      },
    });
    const [masked] = playerLines(db, [entry]);
    expect(masked).toBeDefined();
    const payload = masked!.payload as Record<string, unknown>;
    expect(payload.call_id).toBe(f.goblin);
    expect(payload.encounter_id).toBe(f.goblin);
    expect(payload.effect_id).toBe(f.goblin);
    expect(payload).not.toHaveProperty('target_id');
    expect(masked!.target_id).toBeNull();
  });

  it('still drops a flag on a shown combatant that points at an unseen creature', async () => {
    const f = await openFight();
    place(f.pc, 5, 5);
    place(f.goblin, 6, 5);
    order(f, [f.pc, f.goblin]);
    plant(f.goblin);
    unseen(f.goblin, 'invisible');
    const pc = get(f, f.pc);
    db.prepare('UPDATE combatant SET flags_json = ? WHERE id = ?').run(
      JSON.stringify({
        ...pc.flags,
        grappled_by: f.goblin,
        grappling: [f.goblin],
        helped_by: { id: f.goblin, name: PLANTED },
        opportunity_against: [f.goblin],
        no_opportunity_attacks: { feature: 'Addle', until_start_of: f.goblin },
        sapped_by: { attacker_id: f.goblin },
      }),
      f.pc,
    );
    const state = getBattleState(db, f.campaignId, true)!;
    const shown = state.combatants.find((c) => c.id === f.pc)!;
    expect(JSON.stringify(shown.flags)).not.toContain(String(f.goblin));
    expect(JSON.stringify(shown.flags)).not.toContain(PLANTED);
    expect(shown.flags.grappled_by).toBeUndefined();
    expect(shown.flags.grappling).toBeUndefined();
    expect(shown.flags.helped_by).toBeUndefined();
    expect(shown.flags.opportunity_against).toBeUndefined();
    expect(shown.flags.no_opportunity_attacks).toBeUndefined();
    expect(shown.flags.sapped_by).toBeUndefined();
  });
});

// --- Item 9: nothing changes when nothing is unseen --------------------------------------------------------------

describe('item 9: a whole window fight with nothing unseen changes nothing', () => {
  it('keeps every player copy identical through rolls, reaction cards, previews and tactics', async () => {
    dice(0.99, 0.99, 0.99, 0.99, 0.99, 0.99);
    // Every event the fight publishes is returned by playerEvent as the very same object.
    const events: GameEvent[] = [];
    const changed: GameEvent[] = [];
    let unsubscribe = (): void => undefined;
    const f = await openFight({
      pc: ROGUE,
      settings: { player_rolls: 'all' },
      autoRolls: false,
      before: (campaignId) => {
        unsubscribe = bus.subscribe((event) => {
          if (event.campaign_id !== campaignId) return;
          if (playerEvent(db, event) !== event) changed.push(event);
          events.push(event);
        });
      },
    });
    toughen(f.pc);
    toughen(f.goblin);
    place(f.pc, 5, 5);
    place(f.goblin, 6, 5);
    order(f, [f.pc, f.goblin]);

    // Call both previews and tactics before anything else.
    const previewMove = await call('GET', `/api/campaigns/${f.campaignId}/combat/preview/move?actor=${f.pc}&x=5&y=4`);
    expect(previewMove.status).toBe(200);
    const swing = attackName(f);
    const previewAttack = await call(
      'GET',
      `/api/campaigns/${f.campaignId}/combat/preview/attack?actor=${f.pc}&target=${f.goblin}&action=${encodeURIComponent(swing)}`,
    );
    expect(previewAttack.status).toBe(200);
    const tactics = await call('GET', `/api/campaigns/${f.campaignId}/tactics?from=${f.pc}&to=${f.goblin}`);
    expect(tactics.status).toBe(200);

    const acting = call('POST', `/api/campaigns/${f.campaignId}/combat/act`, {
      kind: 'attack',
      actor_id: f.pc,
      target_id: f.goblin,
      action_name: swing,
    });
    const { reply, pending } = await answerCardsUntil(acting, f.campaignId);
    expect(reply.status).toBe(200);
    expect(pending.length).toBeGreaterThan(0);

    // Direct copies of what the engine produced are unchanged.
    const combatants = listCombatants(db, f.encounterId);
    const full = getBattleState(db, f.campaignId, false)!;
    const sight = partySight(combatants);
    expect(sight.unseen.size).toBe(0);
    expect(playerBattleView(full, combatants, sight)).toBe(full);
    const entries = combatLog(db, f.encounterId);
    expect(playerLines(db, entries)).toEqual(entries);
    expect(playerPurpose(db, f.campaignId, 'Attack: Shortsword')).toBe('Attack: Shortsword');

    // End the turn; the engine drives the goblin's turn, which raises an Uncanny Dodge card.
    db.prepare('UPDATE combatant SET ac = -100 WHERE id = ?').run(f.pc);
    const ended = await call('POST', `/api/campaigns/${f.campaignId}/combat/act`, { kind: 'end_turn', actor_id: f.pc });
    expect(ended.status).toBe(200);
    let card: PendingReaction | undefined;
    for (let tries = 0; tries < 800 && !card; tries += 1) {
      const open = (await call('GET', `/api/campaigns/${f.campaignId}/reactions`)).json as PendingReaction[];
      if (open.length > 0) card = open[0];
      else await tick();
    }
    expect(card).toBeDefined();
    expect(playerReaction(db, card!)).toEqual(card!);
    // The route's card is the stored card, field for field.
    const stored = getPendingReaction(db, card!.id);
    expect(stored).toBeDefined();
    expect(card).toEqual(JSON.parse(JSON.stringify(stored)));
    const answered = await call('POST', `/api/reactions/${card!.id}/answer`, { choice: card!.options[0]!.id });
    expect(answered.status).toBe(200);
    await sweepDone(f.campaignId);

    unsubscribe();
    expect(changed).toEqual([]);
    expect(events.length).toBeGreaterThan(0);
    expect(events.some((e) => e.kind === 'pending_roll')).toBe(true);
    expect(events.some((e) => e.kind === 'pending_reaction')).toBe(true);
    expect(events.some((e) => e.kind === 'combat')).toBe(true);

    // No stored combat_log payload was ever stamped with party_unseen.
    const rows = db.prepare('SELECT payload_json FROM combat_log WHERE encounter_id = ?').all(f.encounterId) as Array<{
      payload_json: string | null;
    }>;
    expect(rows.length).toBeGreaterThan(0);
    for (const row of rows) {
      if (row.payload_json === null) continue;
      const parsed = JSON.parse(row.payload_json) as Record<string, unknown>;
      expect(parsed).not.toHaveProperty('party_unseen');
    }
    // The snapshot also carries no unseen field and the fight is still the same shape.
    const snapshot = campaignSnapshot(db, f.campaignId, { forPlayer: true });
    expect(JSON.stringify(snapshot)).not.toContain('party_unseen');
  });
});

// --- B: a rerolled attack against a marker carries no target AC ------------------------------------------------

describe('item B: an attack reroll against a marker hides its AC', () => {
  async function rerollFight(how: 'marker' | 'seen') {
    dice(0.9);
    const f = await openFight({
      settings: { player_rolls: 'all', dc_disclosure: 'shown' },
      autoRolls: false,
      enemies: [{ creature: 'Goblin Warrior', count: 2 }],
      before: (campaignId) => {
        const clauses = clausesSchema.parse([
          { when: 'roll', if: { kind: 'attack' }, do: [{ kind: 'reroll', keep: 'new' }], uses: { per: 'long', count: 1 } },
        ]);
        const entry = saveHomebrew(db, {
          campaign_id: campaignId,
          kind: 'feature',
          name: 'Second Nature',
          schema: { name: 'Second Nature', text: 'Second Nature', clauses },
        });
        const row = db.prepare('SELECT id FROM character WHERE campaign_id = ? AND is_pc = 1').get(campaignId) as { id: number };
        grantFeature(db, {
          campaign_id: campaignId,
          character_id: row.id,
          name: 'Second Nature',
          text: 'Second Nature',
          source: 'homebrew',
          mechanics: { homebrew_id: entry.id },
        });
      },
    });
    toughen(f.pc);
    toughen(f.goblin);
    toughen(f.goblins[1]!);
    place(f.pc, 5, 5);
    place(f.goblin, 6, 5);
    place(f.goblins[1]!, 18, 0);
    order(f, [f.pc, f.goblin, f.goblins[1]!]);
    db.prepare('UPDATE combatant SET name = ?, ac = 23456, hp_max = 54321, hp_current = 54321 WHERE id = ?').run(PLANTED, f.goblin);
    if (how === 'marker') unseen(f.goblin, 'invisible');
    const swing = attackName(f);
    const socket = await playerSocket(f.campaignId);
    const acting = call('POST', `/api/campaigns/${f.campaignId}/combat/act`, {
      kind: 'attack',
      actor_id: f.pc,
      target_id: f.goblin,
      action_name: swing,
    });
    let first: PendingRollRow | undefined;
    for (let tries = 0; tries < 800 && !first; tries += 1) {
      first = openPending(f.campaignId);
      if (!first) await tick();
    }
    expect(first).toBeDefined();
    expect((await call('POST', `/api/rolls/${first!.id}/resolve`, {})).status).toBe(200);
    let reroll: PendingRollRow | undefined;
    for (let tries = 0; tries < 800 && !reroll; tries += 1) {
      reroll = openPending(f.campaignId);
      if (!reroll) await tick();
    }
    expect(reroll).toBeDefined();
    expect(reroll!.purpose).toContain('rerolled');
    const rowsAtReroll = rawPending(f.campaignId);
    expect((await call('POST', `/api/rolls/${reroll!.id}/resolve`, {})).status).toBe(200);
    const reply = await acting;
    await sweepDone(f.campaignId);
    await tick(20);
    await socket.close();
    const rolls = await call('GET', `/api/campaigns/${f.campaignId}/rolls?limit=200`);
    return { reply, first: first!, reroll: reroll!, rowsAtReroll, socketSeen: socket.seen, rolls };
  }

  it('marker: 23456 is on no pending row, event, rolls reply or act reply', async () => {
    const { reply, first, reroll, rowsAtReroll, socketSeen, rolls } = await rerollFight('marker');
    expect(reply.status).toBe(200);
    expect(first.dc).toBeNull();
    expect(reroll.dc).toBeNull();
    expect(JSON.stringify(rowsAtReroll)).not.toContain('23456');
    expect(JSON.stringify(socketSeen)).not.toContain('23456');
    expect(rolls.text).not.toContain('23456');
    expect(reply.text).not.toContain('23456');
    expect(reply.text).not.toContain(PLANTED);
    expect(eventMessages(socketSeen).filter((m) => m.event?.kind === 'pending_roll').length).toBeGreaterThanOrEqual(2);
  });

  it('seen: the reroll shows AC 23456 as before', async () => {
    const { reply, first, reroll, rowsAtReroll, socketSeen, rolls } = await rerollFight('seen');
    expect(reply.status).toBe(200);
    expect(first.dc).toBe(23456);
    expect(reroll.dc).toBe(23456);
    expect(JSON.stringify(rowsAtReroll)).toContain('23456');
    expect(JSON.stringify(socketSeen)).toContain('23456');
    expect(rolls.text).toContain('23456');
    expect(reply.text).toContain('23456');
  });
});

// --- The second round: the player's words built from the party's sight ------------------------------------------

/** The dice library reads Math.random as a 32-bit draw modulo the die's size: 19 reads 20 on a d20, 0 reads 1. */
const NAT20 = 19.5 / 2 ** 32;
const NAT1 = 0.5 / 2 ** 32;

const MONK = hero('monk', 'Kai', 3, 'Warrior of the Open Hand', []);

/** One stored line through the player's copy the routes make: its text, or null where the player reads nothing of it. */
const shownText = (f: Fight, entry: CombatLogEntry): string | null => logFor(db, f.campaignId, [entry])[0]?.text ?? null;

describe('round 2, item 2: a line about an unseen target is rebuilt from its fields', () => {
  it('reads one fixed sentence per kind on real stored lines, and nothing of a consequence for the target', async () => {
    const f = await openFight({ companion: true, enemies: [{ creature: 'Goblin Warrior', count: 2 }] });
    toughen(f.pc);
    toughen(f.companion);
    const hidden = f.goblin;
    plant(hidden);
    toughen(f.goblins[1]!);
    place(f.goblins[1]!, 18, 0);
    const reset = (first = f.pc): void => {
      unseen(hidden, 'table');
      place(f.pc, 5, 5);
      place(hidden, 6, 5);
      place(f.companion, 6, 6);
      order(f, first === f.pc ? [f.pc, hidden, f.goblins[1]!, f.companion] : [f.companion, f.pc, hidden, f.goblins[1]!]);
    };
    for (const [weapon, roll] of [
      ['Greataxe', NAT20],
      ['Greatsword', NAT1],
      ['Warhammer', NAT20],
      ['Mace', NAT20],
      ['Club', NAT20],
      ['Quarterstaff', NAT20],
      ['Shortsword', NAT20],
    ] as const) {
      arm(f.campaignId, weapon);
      master(f.campaignId, weapon);
      reset();
      dice(roll);
      await engineAttack(db, { campaign_id: f.campaignId, attacker_id: f.pc, target_id: hidden, action_name: weapon });
    }
    // Shoves and grapples that land and one the target resists: the same sentence either way.
    for (const [action, extra, save] of [
      ['shove', {}, NAT1],
      ['shove', { shove_prone: true }, NAT1],
      ['grapple', {}, NAT1],
      ['grapple', {}, NAT20],
    ] as const) {
      reset();
      db.prepare('UPDATE effect SET active = 0 WHERE target_id = ?').run(hidden);
      db.prepare(`UPDATE combatant SET conditions_json = '[]', flags_json = json_remove(COALESCE(flags_json, '{}'), '$.grappled_by') WHERE id = ?`).run(hidden);
      dice(save);
      await useAction(db, { campaign_id: f.campaignId, actor_id: f.pc, action_name: action, target_id: hidden, ...extra });
    }
    // A save spell, failed and made.
    for (const save of [NAT1, NAT20]) {
      reset(f.companion);
      dice(save);
      await useAction(db, { campaign_id: f.campaignId, actor_id: f.companion, action_name: 'Sacred Flame', spell: 'Sacred Flame', target_id: hidden });
    }
    // The killing blow.
    reset();
    arm(f.campaignId, 'Greataxe');
    db.prepare('UPDATE combatant SET hp_current = 1 WHERE id = ?').run(hidden);
    dice(NAT20);
    await engineAttack(db, { campaign_id: f.campaignId, attacker_id: f.pc, target_id: hidden, action_name: 'Greataxe' });

    // The Monk's Open Hand Technique: a save made and failed for Topple and Push, and Addle with none.
    const m = await openFight({ pc: MONK });
    toughen(m.pc);
    plant(m.goblin);
    for (const option of ['topple', 'push', 'addle'] as const) {
      for (const save of [NAT1, NAT20]) {
        unseen(m.goblin, 'table');
        place(m.pc, 5, 5);
        place(m.goblin, 6, 5);
        order(m, [m.pc, m.goblin]);
        db.prepare(`UPDATE combatant SET flags_json = json_set(COALESCE(flags_json, '{}'), '$.flurry_strikes', 2), bonus_used = 1 WHERE id = ?`).run(m.pc);
        dice(NAT20, save);
        await engineAttack(db, { campaign_id: m.campaignId, attacker_id: m.pc, target_id: m.goblin, action_name: 'Unarmed Strike', flurry: true, open_hand: option });
      }
    }

    const lines = [
      ...combatLog(db, f.encounterId).filter((e) => e.target_id === hidden),
      ...combatLog(db, m.encounterId).filter((e) => e.target_id === m.goblin),
    ];
    const mastery = (e: CombatLogEntry): string => String((e.payload as { property?: string }).property);
    const expected = (e: CombatLogEntry): string | null => {
      const by = e.actor_id === f.companion ? 'Sella' : e.actor_id === m.pc ? 'Kai' : 'Borg';
      const payload = e.payload as { action?: string; hit?: boolean; critical?: boolean; type?: string };
      switch (e.kind) {
        case 'attack':
          return `${by} attacks something unseen with ${payload.action}: ${payload.critical ? 'critical hit' : payload.hit ? 'hit' : 'miss'}.`;
        case 'damage':
          return `Something unseen takes ${payload.type} damage.`;
        case 'mastery':
          return mastery(e) === 'Cleave'
            ? 'Borg may cleave on into Sella: one more swing that spends no further attack.'
            : `Borg uses ${mastery(e)} on something unseen.`;
        case 'shove':
          return 'Borg uses Shove on something unseen.';
        case 'grapple':
          return 'Borg uses Grapple on something unseen.';
        case 'save':
          return "Sella's Sacred Flame reaches something unseen.";
        case 'feature_save':
          return "Kai's Open Hand Technique reaches something unseen.";
        case 'feature_note':
          return 'Kai uses Open Hand Technique on something unseen.';
        case 'effect_start':
        case 'condition':
        case 'kill':
        case 'downed':
        case 'effect_end':
          return null;
        default:
          return `unexpected kind ${e.kind}`;
      }
    };
    const kinds = new Set(lines.map((e) => e.kind));
    for (const kind of ['attack', 'damage', 'mastery', 'shove', 'grapple', 'save', 'feature_save', 'feature_note', 'effect_start', 'kill']) {
      expect(kinds.has(kind)).toBe(true);
    }
    expect(new Set(lines.filter((e) => e.kind === 'mastery').map(mastery))).toEqual(new Set(['Cleave', 'Graze', 'Push', 'Sap', 'Slow', 'Topple', 'Vex']));
    // A made save and a failed one: the stored lines differ, the player's do not.
    expect(new Set(lines.filter((e) => e.kind === 'feature_save').map((e) => e.text)).size).toBe(4);
    expect(new Set(lines.filter((e) => e.kind === 'save').map((e) => e.text)).size).toBe(2);
    expect(new Set(lines.filter((e) => e.kind === 'grapple').map((e) => e.text)).size).toBe(2);
    const table = lines.map((e) => ({ kind: e.kind, player: shownText(e.actor_id === m.pc ? m : f, e) }));
    expect(table).toEqual(lines.map((e) => ({ kind: e.kind, player: expected(e) })));
    // Nothing the stored lines hold of the target survives in any copy of them.
    const copies = JSON.stringify(lines.map((e) => logFor(db, e.actor_id === m.pc ? m.campaignId : f.campaignId, [e])));
    // Without the copy the line carries for the player, the bare stored line still names nothing unseen.
    expect(JSON.stringify(playerLines(db, lines))).not.toContain(PLANTED);
    expect(copies).not.toContain(PLANTED);
    for (const n of NUMBERS) expect(copies).not.toContain(n);
    expect(copies).not.toMatch(/\b(?:prone|grappled|dead|drops|fails|shrugs|keeps its feet|resists|sapped|slowed|pushed|DC|ft)\b/i);
  });

  it('a seen target`s lines read exactly as the engine wrote them', async () => {
    const f = await openFight({ companion: true, enemies: [{ creature: 'Goblin Warrior', count: 2 }] });
    toughen(f.pc);
    toughen(f.goblin);
    place(f.pc, 5, 5);
    place(f.goblin, 6, 5);
    place(f.goblins[1]!, 18, 0);
    plant(f.goblins[1]!);
    unseen(f.goblins[1]!, 'table');
    order(f, [f.pc, f.goblin, f.goblins[1]!, f.companion]);
    arm(f.campaignId, 'Warhammer');
    master(f.campaignId, 'Warhammer');
    dice(NAT20);
    await engineAttack(db, { campaign_id: f.campaignId, attacker_id: f.pc, target_id: f.goblin, action_name: 'Warhammer' });
    const lines = combatLog(db, f.encounterId).filter((e) => e.target_id === f.goblin);
    expect(lines.map((e) => e.kind)).toEqual(['attack', 'damage', 'mastery']);
    expect(playerLines(db, lines).map((e) => e.text)).toEqual(lines.map((e) => e.text));
  });
});

describe('round 2, item 1: a rushed shot names no creature the party cannot perceive', () => {
  async function archer(how: 'table' | 'marker' | 'seen') {
    const f = await openFight({ enemies: [{ creature: 'Goblin Warrior', count: 2 }] });
    arm(f.campaignId, 'Shortbow');
    toughen(f.pc);
    toughen(f.goblins[1]!);
    place(f.pc, 5, 5);
    place(f.goblin, 5, 6);
    place(f.goblins[1]!, 12, 5);
    plant(f.goblin);
    if (how === 'table') unseen(f.goblin, 'table');
    if (how === 'marker') unseen(f.goblin, 'invisible');
    order(f, [f.pc, f.goblin, f.goblins[1]!]);
    const preview = await call('GET', `/api/campaigns/${f.campaignId}/combat/preview/attack?actor=${f.pc}&target=${f.goblins[1]}&action=Shortbow`);
    dice(NAT20);
    const shot = await call('POST', `/api/campaigns/${f.campaignId}/combat/act`, { kind: 'attack', actor_id: f.pc, target_id: f.goblins[1], action_name: 'Shortbow' });
    return { f, preview, shot };
  }

  for (const how of ['table', 'marker'] as const) {
    it(`${how}: the preview and the shot's reply say "Something unseen", the roll keeps its Disadvantage, the stored line its name`, async () => {
      const { f, preview, shot } = await archer(how);
      expect(preview.status).toBe(200);
      const body = preview.json as { advantage: string; reasons: string[] };
      expect(body.reasons).toEqual(['Something unseen is within 5 ft, so the shot is rushed']);
      expect(body.advantage).toBe('disadvantage');
      expect(preview.text).not.toContain(PLANTED);
      expect(shot.status).toBe(200);
      expect(shot.text).not.toContain(PLANTED);
      const line = (shot.json as { log: CombatLogEntry[] }).log.find((e) => e.kind === 'attack')!;
      expect(line.text).toContain('(Something unseen is within 5 ft, so the shot is rushed)');
      expect((line.payload as { notes: string[] }).notes).toEqual(['Something unseen is within 5 ft, so the shot is rushed']);
      expect((line.payload as { advantage: string }).advantage).toBe('disadvantage');
      const stored = combatLog(db, f.encounterId).find((e) => e.kind === 'attack' && e.actor_id === f.pc)!;
      expect(stored.text).toContain(`(${PLANTED} is within 5 ft, so the shot is rushed)`);
    });
  }

  it('seen: the reason names it as before', async () => {
    const { preview, shot } = await archer('seen');
    expect((preview.json as { reasons: string[] }).reasons).toEqual([`${PLANTED} is within 5 ft, so the shot is rushed`]);
    expect(shot.text).toContain(`(${PLANTED} is within 5 ft, so the shot is rushed)`);
  });
});

describe('round 2, item 3: names are never confused', () => {
  it('unseenWords leaves a seen name that holds an unseen one whole', () => {
    expect(unseenWords('Wolf and Dire Wolf circle.', ['Wolf'], ['Dire Wolf'])).toBe('Something unseen and Dire Wolf circle.');
    expect(unseenWords('Bandit Captain orders Bandit forward.', ['Bandit'], ['Bandit Captain'])).toBe('Bandit Captain orders something unseen forward.');
    expect(unseenWords('Zorv pushes Borg 10 ft back.', ['Zorv'], ['Borg'])).toBe('Something unseen pushes Borg 10 ft back.');
  });

  it('numbers creatures of one name across entries and creatures added later, and renames nobody unique', async () => {
    const one = await openFight({ enemies: [{ creature: 'Goblin Warrior' }, { creature: 'Goblin Warrior', count: 2 }, { creature: 'Wolf' }] });
    expect(listCombatants(db, one.encounterId).filter((c) => c.team === 'enemy').map((c) => c.name).sort()).toEqual(
      ['Goblin Warrior 1', 'Goblin Warrior 2', 'Goblin Warrior 3', 'Wolf'].sort(),
    );
    await addCombatant(db, { campaign_id: one.campaignId, creature: 'Wolf' });
    await addCombatant(db, { campaign_id: one.campaignId, creature: 'Goblin Warrior' });
    await addCombatant(db, { campaign_id: one.campaignId, creature: 'Dire Wolf' });
    expect(listCombatants(db, one.encounterId).filter((c) => c.team === 'enemy').map((c) => c.name).sort()).toEqual(
      ['Dire Wolf', 'Goblin Warrior 1', 'Goblin Warrior 2', 'Goblin Warrior 3', 'Goblin Warrior 4', 'Wolf', 'Wolf 2'].sort(),
    );
    const single = await openFight({ enemies: [{ creature: 'Goblin Warrior', count: 2 }, { creature: 'Bandit' }] });
    expect(listCombatants(db, single.encounterId).filter((c) => c.team === 'enemy').map((c) => c.name).sort()).toEqual(
      ['Bandit', 'Goblin Warrior 1', 'Goblin Warrior 2'].sort(),
    );
  });

  it('a seen creature of the same kind as an unseen one acts under its own name and id', async () => {
    const f = await openFight({ enemies: [{ creature: 'Goblin Warrior' }, { creature: 'Goblin Warrior' }] });
    toughen(f.pc);
    const hiddenOne = listCombatants(db, f.encounterId).find((c) => c.name === 'Goblin Warrior 1')!.id;
    const seenOne = listCombatants(db, f.encounterId).find((c) => c.name === 'Goblin Warrior 2')!.id;
    unseen(hiddenOne, 'table');
    place(f.pc, 5, 5);
    place(seenOne, 6, 5);
    db.prepare('UPDATE combatant SET ac = 1 WHERE id = ?').run(f.pc);
    order(f, [seenOne, f.pc, hiddenOne]);
    dice(NAT20);
    await engineAttack(db, { campaign_id: f.campaignId, attacker_id: seenOne, target_id: f.pc, action_name: 'Scimitar' });
    const stored = combatLog(db, f.encounterId).find((e) => e.kind === 'attack' && e.actor_id === seenOne)!;
    const [shown] = playerLines(db, [stored]);
    expect(shown!.actor_id).toBe(seenOne);
    expect(shown!.text).toBe(stored.text);
    expect(shown!.text.startsWith('Goblin Warrior 2 attacks Borg')).toBe(true);
  });

  for (const [hiddenKind, seenKind] of [
    ['Wolf', 'Dire Wolf'],
    ['Bandit', 'Bandit Captain'],
  ] as const) {
    it(`${hiddenKind} unseen, ${seenKind} seen: a log line, an event text, a refusal, a reaction card and a preview reason keep ${seenKind}`, async () => {
      const f = await openFight({ pc: ROGUE, enemies: [{ creature: hiddenKind }, { creature: seenKind }] });
      toughen(f.pc);
      const hiddenOne = listCombatants(db, f.encounterId).find((c) => c.name === hiddenKind)!.id;
      const seenOne = listCombatants(db, f.encounterId).find((c) => c.name === seenKind)!.id;
      toughen(seenOne);
      unseen(hiddenOne, 'table');
      place(f.pc, 5, 5);
      place(seenOne, 6, 5);
      place(hiddenOne, 15, 8);
      const socket = await playerSocket(f.campaignId);
      // A log line and its event: the seen one strikes Rook.
      db.prepare('UPDATE combatant SET ac = 1 WHERE id = ?').run(f.pc);
      order(f, [seenOne, f.pc, hiddenOne]);
      dice(NAT20);
      const melee = get(f, seenOne).stat_block!.actions.find((a) => a.kind === 'melee_weapon_attack')!.name;
      const strike = await engineAttack(db, { campaign_id: f.campaignId, attacker_id: seenOne, target_id: f.pc, action_name: melee });
      const route = await call('GET', `/api/campaigns/${f.campaignId}/combat-log`);
      const line = (route.json as CombatLogEntry[]).find((e) => e.kind === 'attack' && e.actor_id === seenOne)!;
      expect(line.text.startsWith(`${seenKind} attacks Rook`)).toBe(true);
      // A reaction card raised by its hit.
      const card = offerCards(db, encounterRow(f), {
        attacker_id: seenOne,
        target_id: f.pc,
        hit: true,
        reactions_available: [{ action: 'uncanny_dodge', name: 'Uncanny Dodge', hint: '', holder_id: f.pc }],
      })[0]!;
      expect(strike).toBeDefined();
      const stored = createPendingReaction(db, encounterRow(f), card);
      const cards = (await call('GET', `/api/campaigns/${f.campaignId}/reactions`)).json as PendingReaction[];
      expect(cards[0]!.trigger).toBe(stored.trigger);
      expect(cards[0]!.trigger.startsWith(`${seenKind} has just`)).toBe(true);
      await call('POST', `/api/reactions/${stored.id}/answer`, { choice: card.pass.id });
      // A refusal: Rook's turn, the seen one out of reach.
      place(seenOne, 15, 2);
      order(f, [f.pc, seenOne, hiddenOne]);
      const refused = await call('POST', `/api/campaigns/${f.campaignId}/combat/act`, { kind: 'attack', actor_id: f.pc, target_id: seenOne, action_name: 'Shortsword' });
      expect(refused.status).toBe(409);
      expect((refused.json as { error: string }).error.startsWith(`${seenKind} is `)).toBe(true);
      // A preview reason: the seen one beside Rook's shot at itself, while the unseen one stands far off.
      arm(f.campaignId, 'Shortbow');
      place(seenOne, 5, 6);
      const aimed = await call('GET', `/api/campaigns/${f.campaignId}/combat/preview/attack?actor=${f.pc}&target=${seenOne}&action=Shortbow`);
      expect((aimed.json as { reasons: string[] }).reasons).toContain(`${seenKind} is within 5 ft, so the shot is rushed`);
      await socket.close();
      // An event text naming the seen one.
      const texts = eventMessages(socket.seen).map((m) => m.event!.text);
      expect(texts.some((text) => text.includes(seenKind))).toBe(true);
      const everything = [route.text, JSON.stringify(cards), refused.text, aimed.text, JSON.stringify(socket.seen)].join('\n');
      expect(everything).not.toMatch(/[Ss]omething unseen (?:Captain|Wolf)|Dire something unseen/);
    });
  }
});

describe('round 2, item 4: the id lists', () => {
  it('an unseen actor`s line keeps no id of it at any depth, nor an object naming it', async () => {
    const f = await openFight();
    place(f.pc, 5, 5);
    place(f.goblin, 6, 5);
    order(f, [f.goblin, f.pc]);
    plant(f.goblin);
    unseen(f.goblin, 'table');
    const entry = logCombat(db, encounterRow(f), {
      actor_id: f.goblin,
      target_id: f.pc,
      kind: 'feature_note',
      text: `${PLANTED} hampers Borg.`,
      payload: {
        sapped_by: f.goblin,
        slowed_by: f.goblin,
        vex_against: f.goblin,
        cleave_targets: [f.goblin, f.pc],
        nested: { deeper: { attacker_id: f.goblin, grappled_by: f.goblin }, dragged: [{ id: f.goblin, name: PLANTED, x: 6, y: 5 }] },
        helped_by: { id: f.pc, name: 'Borg', against_id: f.goblin },
        effect_id: f.goblin,
      },
    });
    const [shown] = playerLines(db, [entry]);
    expect(shown).toBeDefined();
    expect(shown!.actor_id).toBeNull();
    expect(shown!.text).toBe('Something unseen hampers Borg.');
    expect(shown!.payload).toEqual({ cleave_targets: [f.pc], nested: { deeper: {}, dragged: [] }, effect_id: f.goblin });
  });

  it('a drag of a creature left out of the copy goes without its object, and the Drags clause goes with it', async () => {
    const opened = await openFight();
    toughen(opened.pc);
    place(opened.pc, 5, 5);
    // Unseen from the moment it joined, so no line about it was ever written in plain view.
    const f = { ...opened, goblin: ambusher(opened, 'table', { x: 6, y: 5 }) };
    order(f, [f.pc, f.goblin]);
    db.prepare(`UPDATE combatant SET flags_json = json_set(COALESCE(flags_json, '{}'), '$.grappling', json(?)) WHERE id = ?`).run(JSON.stringify([f.goblin]), f.pc);
    db.prepare(`UPDATE combatant SET flags_json = json_set(COALESCE(flags_json, '{}'), '$.grappled_by', ?) WHERE id = ?`).run(f.pc, f.goblin);
    const moved = await call('POST', `/api/campaigns/${f.campaignId}/combat/act`, { kind: 'move', actor_id: f.pc, to: { x: 3, y: 5 } });
    expect(moved.status).toBe(200);
    const line = (moved.json as { log: CombatLogEntry[] }).log.find((e) => e.kind === 'move')!;
    expect(line.text).toBe('Borg moves to (3,5) for 10 ft, 20 ft left.');
    expect((line.payload as { dragged?: unknown[] }).dragged ?? []).toEqual([]);
    expect(moved.text).not.toMatch(new RegExp(`\\b${f.goblin}\\b`));
    expect(moved.text).not.toContain(PLANTED);
    const stored = combatLog(db, f.encounterId).find((e) => e.kind === 'move')!;
    expect(JSON.stringify(stored.payload)).toContain(`"dragged":[{"id":${f.goblin}`);
  });

  it('the Cleave offers no creature left out and names a marker only as something unseen', async () => {
    const offer = async (how: 'table' | 'invisible') => {
      const f = await openFight({ enemies: [{ creature: 'Goblin Warrior', count: 2 }] });
      arm(f.campaignId, 'Greataxe');
      master(f.campaignId, 'Greataxe');
      toughen(f.pc);
      toughen(f.goblin);
      const beside = f.goblins[1]!;
      toughen(beside);
      place(f.pc, 5, 5);
      place(f.goblin, 6, 5);
      place(beside, 6, 6);
      plant(beside);
      unseen(beside, how);
      order(f, [f.pc, f.goblin, beside]);
      dice(NAT20);
      const swing = await call('POST', `/api/campaigns/${f.campaignId}/combat/act`, { kind: 'attack', actor_id: f.pc, target_id: f.goblin, action_name: 'Greataxe' });
      return { swing, stored: combatLog(db, f.encounterId).filter((e) => e.kind === 'mastery') };
    };
    const left = await offer('table');
    expect(left.stored).toEqual([]);
    expect(left.swing.text).not.toMatch(/cleave on/i);
    const heard = await offer('invisible');
    expect(heard.stored.map((e) => e.text)).toEqual([`Borg may cleave on into ${PLANTED}: one more swing that spends no further attack.`]);
    const line = (heard.swing.json as { log: CombatLogEntry[] }).log.find((e) => e.kind === 'mastery')!;
    expect(line.text).toBe('Borg may cleave on into something unseen: one more swing that spends no further attack.');
    expect(heard.swing.text).not.toContain(PLANTED);
  });
});

describe('round 2, item 5: the marker preview keeps the attacker`s own side', () => {
  /** Borg against a marker with sources of his own set; the preview's Advantage and the real roll's. */
  async function both(setup: (f: Fight, marker: number) => void) {
    const f = await openFight({ companion: true });
    toughen(f.pc);
    toughen(f.goblin);
    place(f.pc, 5, 5);
    place(f.goblin, 6, 5);
    place(f.companion, 4, 5);
    plant(f.goblin);
    unseen(f.goblin, 'invisible');
    order(f, [f.pc, f.goblin, f.companion]);
    setup(f, f.goblin);
    const swing = attackName(f);
    const preview = await call('GET', `/api/campaigns/${f.campaignId}/combat/preview/attack?actor=${f.pc}&target=${f.goblin}&action=${encodeURIComponent(swing)}`);
    dice(NAT20);
    const done = await call('POST', `/api/campaigns/${f.campaignId}/combat/act`, { kind: 'attack', actor_id: f.pc, target_id: f.goblin, action_name: swing });
    expect(done.status).toBe(200);
    const stored = combatLog(db, f.encounterId).find((e) => e.kind === 'attack' && e.actor_id === f.pc)!;
    return { preview: preview.json as { advantage: string; reasons: string[] }, previewText: preview.text, rolled: (stored.payload as { advantage: string }).advantage };
  }
  const flags = (id: number, set: Record<string, unknown>): void => {
    for (const [key, value] of Object.entries(set)) {
      db.prepare(`UPDATE combatant SET flags_json = json_set(COALESCE(flags_json, '{}'), ?, json(?)) WHERE id = ?`).run(`$.${key}`, JSON.stringify(value), id);
    }
  };
  const cases: Array<[string, (f: Fight, marker: number) => void, string]> = [
    ['Help against it', (f, marker) => flags(f.pc, { helped_by: { id: f.companion, name: 'Sella', against_id: marker } }), 'none'],
    ['Vex on it', (f, marker) => flags(f.pc, { vex_against: { target_id: marker, round: 1 } }), 'none'],
    ['Help and Vex', (f, marker) => flags(f.pc, { helped_by: { id: f.companion, name: 'Sella', against_id: marker }, vex_against: { target_id: marker, round: 1 } }), 'none'],
    ['sapped', (f) => flags(f.pc, { sapped_by: { attacker_id: f.goblin } }), 'disadvantage'],
    ['nothing of his own', () => undefined, 'disadvantage'],
  ];
  for (const [name, setup, want] of cases) {
    it(`${name}: the preview's Advantage is the real roll's (${want})`, async () => {
      const { preview, previewText, rolled } = await both(setup);
      expect(rolled).toBe(want);
      expect(preview.advantage).toBe(rolled);
      expect(previewText).not.toContain(PLANTED);
    });
  }

  it('the preview names no condition or defence of the marker', async () => {
    const { preview, previewText } = await both((f, marker) => {
      db.prepare('UPDATE combatant SET conditions_json = ? WHERE id = ?').run(JSON.stringify(['invisible', 'restrained']), marker);
      flags(marker, { dodging: true, stunning_strike_saved: { by_id: f.pc, advantage: true } });
    });
    expect(preview.advantage).toBe('disadvantage');
    expect(previewText).not.toMatch(/restrained|dodging|Stunning Strike|Elusive|invisible/i);
    expect(preview.reasons).toEqual(['the target cannot be seen']);
  });
});

describe('round 2, item 6: the notes and the DC', () => {
  it('the party`s own attack on a marker carries no note of its state, while the stored line keeps them', async () => {
    const f = await openFight();
    toughen(f.pc);
    toughen(f.goblin);
    place(f.pc, 5, 5);
    place(f.goblin, 6, 5);
    plant(f.goblin);
    unseen(f.goblin, 'invisible');
    db.prepare('UPDATE combatant SET conditions_json = ? WHERE id = ?').run(JSON.stringify(['invisible', 'prone']), f.goblin);
    db.prepare(`UPDATE combatant SET flags_json = json_set(COALESCE(flags_json, '{}'), '$.dodging', json('true')) WHERE id = ?`).run(f.goblin);
    order(f, [f.pc, f.goblin]);
    dice(NAT20);
    const swing = attackName(f);
    const done = await call('POST', `/api/campaigns/${f.campaignId}/combat/act`, { kind: 'attack', actor_id: f.pc, target_id: f.goblin, action_name: swing });
    const line = (done.json as { log: CombatLogEntry[] }).log.find((e) => e.kind === 'attack')!;
    expect(line.text).toBe(`Borg attacks something unseen with ${swing}: critical hit.`);
    expect((line.payload as { notes: string[] }).notes).toEqual(['the target cannot be seen']);
    expect(done.text).not.toMatch(/prone|dodging|invisible/i);
    const stored = combatLog(db, f.encounterId).find((e) => e.kind === 'attack')!;
    expect((stored.payload as { notes: string[] }).notes).toEqual(expect.arrayContaining([`${PLANTED} is prone`, `${PLANTED} is dodging`]));
  });

  for (const how of ['table', 'marker', 'seen'] as const) {
    it(`${how}: a save Borg makes against its action shows ${how === 'seen' ? 'the DC' : 'no DC'} on the card, the row and every copy`, async () => {
      const f = await openFight({ settings: { player_rolls: 'all', dc_disclosure: 'shown' } });
      toughen(f.pc);
      place(f.pc, 5, 5);
      place(f.goblin, 6, 5);
      plant(f.goblin);
      if (how === 'table') unseen(f.goblin, 'table');
      if (how === 'marker') unseen(f.goblin, 'invisible');
      order(f, [f.goblin, f.pc]);
      const socket = await playerSocket(f.campaignId);
      const forcing = useAction(db, {
        campaign_id: f.campaignId,
        actor_id: f.goblin,
        action_name: 'Venom Spit',
        target_id: f.pc,
        save_ability: 'con',
        save_dc: 13579,
        damage_expr: '1d4',
        damage_type: 'poison',
      }).then(() => ({ surface: 'engine', status: 200, json: null, text: '' }));
      const { pending } = await answerCardsUntil(forcing, f.campaignId);
      await socket.close();
      expect(pending.length).toBe(1);
      const rolls = await call('GET', `/api/campaigns/${f.campaignId}/rolls?limit=200`);
      const log = await call('GET', `/api/campaigns/${f.campaignId}/combat-log`);
      const seenText = [JSON.stringify(pending), JSON.stringify(socket.seen), rolls.text, log.text].join('\n');
      const row = db.prepare("SELECT dc FROM roll WHERE campaign_id = ? AND purpose LIKE 'Saving throw%' ORDER BY id DESC").get(f.campaignId) as { dc: number | null } | undefined;
      if (how === 'seen') {
        expect(pending[0]!.dc).toBe(13579);
        expect(seenText).toContain('13579');
      } else {
        expect(pending[0]!.dc).toBeNull();
        expect(seenText).not.toContain('13579');
        expect(seenText).not.toContain(PLANTED);
        expect(row!.dc).toBeNull();
      }
      // The stored line keeps the DC whatever the party saw.
      expect(combatLog(db, f.encounterId).some((e) => e.kind === 'save' && e.text.includes('13579'))).toBe(true);
    });
  }
});

describe('round 2, item 6: an escape from an unseen grappler names no DC', () => {
  /** Strength 20000 makes the grappler's escape DC 8 + 9995 + 2: a number nothing else in a reply can be. */
  const ESCAPE_DC = '10005';

  for (const how of ['table', 'invisible hidden', 'seen'] as const) {
    it(`${how}: the escape's card, its event, the rolls route and the act reply ${how === 'seen' ? 'show' : 'carry no'} DC`, async () => {
      const f = await openFight({ settings: { player_rolls: 'all', dc_disclosure: 'shown' } });
      toughen(f.pc);
      place(f.pc, 5, 5);
      place(f.goblin, 6, 5);
      plant(f.goblin);
      const block = get(f, f.goblin).stat_block!;
      db.prepare('UPDATE combatant SET stat_block_json = ? WHERE id = ?').run(JSON.stringify({ ...block, abilities: { ...block.abilities, str: 20000 } }), f.goblin);
      if (how !== 'seen') unseen(f.goblin, how);
      db.prepare(`UPDATE combatant SET flags_json = json_set(COALESCE(flags_json, '{}'), '$.grappled_by', ?), conditions_json = '["grappled"]' WHERE id = ?`).run(f.goblin, f.pc);
      order(f, [f.pc, f.goblin]);
      const socket = await playerSocket(f.campaignId);
      const acting = call('POST', `/api/campaigns/${f.campaignId}/combat/act`, { kind: 'use', actor_id: f.pc, action_name: 'escape_grapple' });
      const { reply, pending } = await answerCardsUntil(acting, f.campaignId);
      await socket.close();
      expect(reply.status).toBe(200);
      expect(pending).toHaveLength(1);
      const events = eventMessages(socket.seen).filter((m) => m.event?.kind === 'pending_roll');
      expect(events.length).toBeGreaterThan(0);
      const rolls = await call('GET', `/api/campaigns/${f.campaignId}/rolls?limit=200`);
      const row = (rolls.json as Array<{ purpose: string; dc: number | null }>).find((one) => one.purpose.startsWith('Escape'))!;
      expect(row).toBeDefined();
      const copies = [JSON.stringify(pending), JSON.stringify(events), rolls.text, reply.text, JSON.stringify(socket.seen)];
      if (how === 'seen') {
        expect(pending[0]!.dc).toBe(Number(ESCAPE_DC));
        expect(row.dc).toBe(Number(ESCAPE_DC));
        expect(reply.text).toContain(ESCAPE_DC);
      } else {
        expect(pending[0]!.dc).toBeNull();
        expect(row.dc).toBeNull();
        for (const text of copies) {
          expect(text).not.toMatch(new RegExp(`\\b${ESCAPE_DC}\\b`));
          expect(text).not.toContain(PLANTED);
        }
      }
      // The check was still made against the real DC: Borg stays held.
      expect(get(f, f.pc).flags.grappled_by).toBe(f.goblin);
    });
  }
});
