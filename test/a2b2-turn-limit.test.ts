// A2b-2 Package 3: the turn limit (one of move, action or Bonus Action), Daze, Abjure Foes, Superior Defense,
// Mindless Rage on entering Rage, and Defensive Tactics.
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createCampaign, getCharacterSheet, type CharacterSummary } from '../src/core/campaign.js';
import {
  awardXp,
  createCharacter,
  grantFeature,
  levelUp,
  levelUpOptions,
  type CreateCharacterInput,
  type LevelUpChoices,
} from '../src/core/character.js';
import { clausesSchema, type ClauseInput } from '../src/core/mechanics.js';
import { saveHomebrew } from '../src/core/progression.js';
import {
  advanceTurn,
  applyEffect,
  attack,
  moveToken,
  setCombatCondition,
  startEncounter,
  undoLastCombatAction,
  useAction,
} from '../src/combat/engine.js';
import { CUNNING_STRIKE_DM_APPLIED, DEVIOUS_STRIKES, FEATURES } from '../src/combat/features.js';
import type { BattleMap } from '../src/combat/map.js';
import { pushToken } from '../src/combat/movement.js';
import { dropCondition } from '../src/combat/hp.js';
import { legalActions } from '../src/combat/actions.js';
import { combatSheet } from '../src/combat/sheet.js';
import { activeEncounter, getBattleState, listCombatants, listEffects, saveCombatant, type Combatant } from '../src/combat/state.js';
import { XP_THRESHOLDS, type Ability } from '../src/core/rules.js';
import { classLevelRow, findClass, findSpecies, skillChoiceGroups, spellsForClass } from '../src/srd/lookup.js';
import { openDb, type Db } from '../src/db/connection.js';

let db: Db;
let campaignId: number;
const realRandom = Math.random;
const hit = { total: 30, natural: 12 };
const miss = { total: 2, natural: 2 };
/** Stubs for the dice engine, which reads Math.random its own way: these roll a d20 of 20 and of 4. */
const HIGH = (): number => 0.2;
const LOW = (): number => 0.45;

// --- building a character -----------------------------------------------------

interface Options {
  subclass_choice?: unknown;
  ability_score_improvement?: unknown;
  feature_choices?: Array<{ feature: string; choose: number; from: string[] }>;
  spellcasting?: { cantrips_to_add: number; spells_to_add: number; cantrip_options: string[]; spell_options: Record<string, string[]> };
}

const sheetOf = (id: number): CharacterSummary => getCharacterSheet(db, campaignId, id)!;

function spreadIncrease(abilities: Record<string, { score: number }>): Partial<Record<Ability, number>> {
  const order = (Object.keys(abilities) as Ability[])
    .filter((a) => abilities[a]!.score < 20)
    .sort((a, b) => abilities[a]!.score - abilities[b]!.score);
  return { [order[0]!]: 1, [order[1]!]: 1 };
}

/** The feature choices each level offered on the way up, by level. */
const offered: Record<number, Options['feature_choices']> = {};

function climbTo(characterId: number, level: number, subclass: string, picks: Record<string, string[]> = {}): void {
  const owed = XP_THRESHOLDS[level - 1]! - sheetOf(characterId).xp;
  if (owed > 0) awardXp(db, { campaign_id: campaignId, character_id: characterId, amount: owed });
  while (sheetOf(characterId).level < level) {
    const options = levelUpOptions(db, campaignId, characterId) as Options;
    const character = sheetOf(characterId);
    offered[character.level + 1] = options.feature_choices;
    const choices: LevelUpChoices = { hp: 'average' };
    if (options.subclass_choice) choices.subclass = subclass;
    if (options.ability_score_improvement) {
      choices.ability_increases = spreadIncrease(character.abilities as Record<string, { score: number }>);
    }
    if (options.feature_choices) {
      choices.feature_options = Object.fromEntries(
        options.feature_choices.map((spec) => {
          const wanted = (picks[spec.feature] ?? []).filter((option) => spec.from.includes(option));
          const filled = [...wanted, ...spec.from.filter((option) => !wanted.includes(option))];
          return [spec.feature, filled.slice(0, spec.choose)];
        }),
      );
    }
    if (options.spellcasting) {
      const spells = character.spells as { cantrips: string[]; known: string[] };
      const pool = Object.values(options.spellcasting.spell_options).flat();
      choices.cantrips = options.spellcasting.cantrip_options
        .filter((name) => !spells.cantrips.includes(name))
        .slice(0, options.spellcasting.cantrips_to_add);
      choices.spells = pool.filter((name) => !spells.known.includes(name)).slice(0, options.spellcasting.spells_to_add);
    }
    levelUp(db, { campaign_id: campaignId, character_id: characterId, choices });
  }
}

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

const arm = (id: number, ...items: string[]): void => {
  db.prepare('UPDATE character SET inventory_json = ? WHERE id = ?').run(
    JSON.stringify(items.map((name) => ({ name, qty: 1, equipped: true }))),
    id,
  );
};

function hero(
  cls: string,
  level: number,
  options: { subclass?: string; abilities?: Partial<typeof ABILITIES>; gear?: string[]; picks?: Record<string, string[]>; name?: string } = {},
): number {
  const data = findClass(cls);
  const casting = data.spellcasting ? classLevelRow(data.index, 1).spellcasting : undefined;
  const id = createCharacter(db, {
    campaign_id: campaignId,
    species: 'Human',
    background: 'Soldier',
    ability_method: 'manual',
    abilities: { ...ABILITIES, ...options.abilities },
    ability_bonuses: { str: 2, con: 1 },
    skill_choices: skillPicks(cls),
    cantrips: spellsForClass(data.index, 0).slice(0, casting?.cantrips_known ?? 0),
    spells: spellsForClass(data.index, 1).slice(0, casting?.prepared_spells ?? 0),
    class: cls,
    name: options.name ?? cls,
  } as CreateCharacterInput).character!.id;
  if (level > 1) climbTo(id, level, options.subclass ?? '', options.picks);
  arm(id, ...(options.gear ?? ['Longsword']));
  return id;
}

function grantHomebrew(characterId: number, name: string, clauses: ClauseInput[]): number {
  const parsed = clausesSchema.parse(clauses);
  const entry = saveHomebrew(db, { campaign_id: campaignId, kind: 'feature', name, schema: { name, text: name, clauses: parsed } });
  grantFeature(db, {
    campaign_id: campaignId,
    character_id: characterId,
    name,
    text: name,
    source: 'homebrew',
    mechanics: { homebrew_id: entry.id },
  });
  return entry.id;
}

// --- the battlefield ----------------------------------------------------------

const plainMap = (rows: string[]): BattleMap => ({ w: rows[0]!.length, h: rows.length, rows, features: [] });

function setMap(map: BattleMap): void {
  db.prepare('UPDATE encounter SET map_json = ? WHERE id = ?').run(JSON.stringify(map), getBattleState(db, campaignId)!.encounter.id);
}

/** The first PC at (3,5) with the goblins beside it from (4,5); anyone else along row 8. */
async function ambush(extraParty: number[] = [], goblins = 1, creature = 'Goblin Warrior'): Promise<void> {
  await startEncounter(db, {
    campaign_id: campaignId,
    ...(extraParty.length ? { extra_party: extraParty } : {}),
    seed: 7,
    terrain: 'road',
    size: 'small',
    enemies: [{ creature, count: goblins }],
  });
  setMap(plainMap(Array.from({ length: 14 }, () => '.'.repeat(30))));
  const first = pc().id;
  let x = 3;
  let y = 5;
  for (const c of combatants()) {
    if (c.id === first) place(c.id, 3, 5);
    else if (c.team === 'enemy') place(c.id, 4, y++);
    else place(c.id, x++, 8);
  }
  db.prepare("UPDATE combatant SET hp_max = 200, hp_current = 200 WHERE team = 'enemy'").run();
}

const place = (id: number, x: number, y: number): void => {
  db.prepare('UPDATE combatant SET x = ?, y = ? WHERE id = ?').run(x, y, id);
};

const combatants = (): Combatant[] => listCombatants(db, getBattleState(db, campaignId)!.encounter.id);
const pc = (): Combatant => combatants().find((c) => c.kind === 'pc')!;
const foes = (): Combatant[] => combatants().filter((c) => c.team === 'enemy');
const foe = (): Combatant => foes()[0]!;
const byId = (id: number): Combatant => combatants().find((c) => c.id === id)!;
const encounterRow = () => getBattleState(db, campaignId)!.encounter;

const startTurn = (id: number): void => {
  const state = getBattleState(db, campaignId)!;
  db.prepare('UPDATE combatant SET action_used = 0, bonus_used = 0, reaction_used = 0, movement_left = speed WHERE id = ?').run(id);
  db.prepare('UPDATE encounter SET turn_index = ? WHERE id = ?').run(
    state.combatants.findIndex((c) => c.id === id),
    state.encounter.id,
  );
};

/** Advances the real turn order until it is this combatant's turn, so every turn edge runs. */
async function turnOf(id: number): Promise<void> {
  await advanceTurn(db, campaignId);
  while (getBattleState(db, campaignId)!.active!.id !== id) await advanceTurn(db, campaignId);
}

const swing = (attacker: number, target: number, action: string, extra: Record<string, unknown> = {}) =>
  attack(db, { campaign_id: campaignId, attacker_id: attacker, target_id: target, action_name: action, roll: hit, ...extra });

const reactSwing = (attacker: number, target: number, action: string, extra: Record<string, unknown> = {}) =>
  swing(attacker, target, action, { out_of_turn: true, reason: 'opportunity attack', ...extra });

const use = (actor: number, action: string, extra: Record<string, unknown> = {}) =>
  useAction(db, { campaign_id: campaignId, actor_id: actor, action_name: action, ...extra });

const move = (id: number, to: { x: number; y: number }, extra: Record<string, unknown> = {}) =>
  moveToken(db, { campaign_id: campaignId, combatant_id: id, to, ...extra });

const setFlags = (id: number, flags: Record<string, unknown>): void => {
  const one = byId(id);
  one.flags = { ...one.flags, ...flags };
  saveCombatant(db, one);
};

const logCount = (): number =>
  (db.prepare('SELECT COUNT(*) AS n FROM combat_log WHERE encounter_id = ?').get(encounterRow().id) as { n: number }).n;

/** The class-resource counters on the character row, which a refused call must leave as they were. */
const counters = (characterId: number): string =>
  (db.prepare('SELECT features_json FROM character WHERE id = ?').get(characterId) as { features_json: string }).features_json;

type Logged = { log: Array<{ kind: string; text: string; payload: Record<string, unknown> }> };
const texts = (result: unknown): string => (result as Logged).log.map((e) => e.text).join('\n');

/** A Daze already armed for this creature's turn, the seam every limit shares. */
const dazed = (id: number): void => setFlags(id, { turn_limit: [{ feature: 'Daze', armed: true }] });

/** Nothing a refusal could have written: the log, the economy and the record are as they were. */
function untouched(id: number, before: { log: number; combatant: Combatant }): void {
  const now = byId(id);
  expect(logCount()).toBe(before.log);
  expect(now.action_used).toBe(before.combatant.action_used);
  expect(now.bonus_used).toBe(before.combatant.bonus_used);
  expect(now.movement_left).toBe(before.combatant.movement_left);
  expect(now.x).toBe(before.combatant.x);
  expect(now.flags.turn_done).toEqual(before.combatant.flags.turn_done);
}

const snap = (id: number) => ({ log: logCount(), combatant: byId(id) });

beforeEach(() => {
  db = openDb(':memory:');
  campaignId = createCampaign(db, { name: 'A2b2', story_shape: 'sandbox', settings: { player_rolls: 'none' } }).campaign_id;
  Math.random = () => 0.5;
});

afterEach(() => {
  Math.random = realRandom;
});

// --- the seam: a turn limit ---------------------------------------------------

describe('A turn limit: one of move, action or Bonus Action', () => {
  it('after a move, refuses the action and the Bonus Action, and allows a second stretch of movement', async () => {
    hero('fighter', 1);
    await ambush();
    startTurn(pc().id);
    dazed(pc().id);
    move(pc().id, { x: 2, y: 5 }, { waive_reactions: true });
    expect(pc().flags.turn_done).toEqual(['move']);
    move(pc().id, { x: 2, y: 4 });
    expect(pc().y).toBe(4);
    place(foe().id, 3, 4);
    const before = snap(pc().id);
    await expect(swing(pc().id, foe().id, 'Longsword')).rejects.toThrow(/only move, take an action or take a Bonus Action[^]*already moved[^]*advance_turn/);
    await expect(use(pc().id, 'dash')).rejects.toThrow(/already moved/);
    await expect(use(pc().id, 'second_wind')).rejects.toThrow(/already moved/);
    untouched(pc().id, before);
  });

  it('after an action, refuses movement and the Bonus Action', async () => {
    hero('fighter', 1);
    await ambush();
    startTurn(pc().id);
    dazed(pc().id);
    await swing(pc().id, foe().id, 'Longsword', { roll: miss });
    expect(pc().flags.turn_done).toEqual(['action']);
    const before = snap(pc().id);
    expect(() => move(pc().id, { x: 2, y: 5 })).toThrow(/already taken an action[^]*advance_turn/);
    await expect(use(pc().id, 'second_wind')).rejects.toThrow(/already taken an action/);
    untouched(pc().id, before);
  });

  it('after a Bonus Action, refuses movement and the action', async () => {
    hero('fighter', 1);
    await ambush();
    startTurn(pc().id);
    dazed(pc().id);
    await use(pc().id, 'second_wind');
    expect(pc().flags.turn_done).toEqual(['bonus']);
    const before = snap(pc().id);
    expect(() => move(pc().id, { x: 2, y: 5 })).toThrow(/already taken a Bonus Action/);
    await expect(swing(pc().id, foe().id, 'Longsword')).rejects.toThrow(/already taken a Bonus Action/);
    await expect(use(pc().id, 'dodge')).rejects.toThrow(/already taken a Bonus Action/);
    untouched(pc().id, before);
  });

  it('counts standing up from Prone as the move', async () => {
    hero('fighter', 1);
    await ambush();
    startTurn(pc().id);
    dazed(pc().id);
    await setCombatCondition(db, { campaign_id: campaignId, combatant_id: pc().id, condition: 'prone', active: true });
    await use(pc().id, 'stand');
    expect(pc().flags.turn_done).toEqual(['move']);
    await expect(swing(pc().id, foe().id, 'Longsword')).rejects.toThrow(/already moved/);
  });

  it('refuses standing up after an action', async () => {
    hero('fighter', 1);
    await ambush();
    startTurn(pc().id);
    dazed(pc().id);
    await swing(pc().id, foe().id, 'Longsword', { roll: miss });
    await setCombatCondition(db, { campaign_id: campaignId, combatant_id: pc().id, condition: 'prone', active: true });
    await expect(use(pc().id, 'stand')).rejects.toThrow(/already taken an action/);
    expect(pc().conditions).toContain('prone');
  });

  it('holds a monster to it the same way', async () => {
    hero('fighter', 1);
    await ambush();
    startTurn(foe().id);
    dazed(foe().id);
    await swing(foe().id, pc().id, 'Scimitar', { roll: miss });
    const before = snap(foe().id);
    expect(() => move(foe().id, { x: 5, y: 5 })).toThrow(/already taken an action/);
    untouched(foe().id, before);
  });

  it('leaves forced movement out of it: a creature pushed still has its one choice', async () => {
    hero('fighter', 1);
    await ambush();
    startTurn(pc().id);
    dazed(pc().id);
    pushToken(db, activeEncounter(db, campaignId)!, byId(foe().id), byId(pc().id), 5);
    expect(pc().x).toBe(2);
    expect(pc().flags.turn_done).toBeUndefined();
    place(pc().id, 3, 5);
    const struck = await swing(pc().id, foe().id, 'Longsword', { roll: miss });
    expect(struck.hit).toBe(false);
  });

  it('leaves a reaction on another creature’s turn alone', async () => {
    hero('fighter', 1);
    await ambush();
    await turnOf(pc().id);
    dazed(pc().id);
    move(pc().id, { x: 3, y: 4 });
    expect(pc().flags.turn_done).toEqual(['move']);
    // The limit ends with the turn; an Abjure Foes limit would still hold, so set one bound to a condition.
    setFlags(pc().id, { turn_limit: [{ feature: 'Abjure Foes', effect_id: 999, condition: 'frightened' }] });
    db.prepare("UPDATE combatant SET conditions_json = '[\"frightened\"]' WHERE id = ?").run(pc().id);
    await turnOf(foe().id);
    place(foe().id, 4, 4);
    const struck = await swing(pc().id, foe().id, 'Longsword', { out_of_turn: true, reason: 'readied attack', roll: miss });
    expect(struck.hit).toBe(false);
    expect(pc().reaction_used).toBe(true);
  });

  it('does nothing to a creature under no limit', async () => {
    hero('fighter', 1);
    await ambush();
    startTurn(pc().id);
    move(pc().id, { x: 3, y: 4 });
    place(foe().id, 4, 4);
    await swing(pc().id, foe().id, 'Longsword', { roll: miss });
    await use(pc().id, 'second_wind');
    expect(pc().flags.turn_done).toEqual(['move', 'action', 'bonus']);
  });

  it('is taken back with the record by undo', async () => {
    hero('fighter', 1);
    await ambush();
    startTurn(pc().id);
    dazed(pc().id);
    move(pc().id, { x: 3, y: 4 });
    expect(pc().flags.turn_done).toEqual(['move']);
    undoLastCombatAction(db, campaignId);
    expect(pc().flags.turn_done).toBeUndefined();
    expect(pc().x).toBe(3);
    expect(pc().y).toBe(5);
    const struck = await swing(pc().id, foe().id, 'Longsword', { roll: miss });
    expect(struck.hit).toBe(false);
  });
});

// --- 1. Daze ------------------------------------------------------------------

describe('Daze (Devious Strikes)', () => {
  const rogue = () => hero('rogue', 14, { subclass: 'Thief', gear: ['Shortsword'] });

  async function dazeTheGoblin(random: () => number) {
    rogue();
    await ambush();
    await turnOf(pc().id);
    Math.random = random;
    const struck = await swing(pc().id, foe().id, 'Shortsword', { advantage: 'advantage', cunning_strike: ['daze'] });
    Math.random = () => 0.5;
    return struck;
  }

  it('limits the target’s next turn on a failed CON save, and only that turn', async () => {
    const struck = await dazeTheGoblin(LOW);
    expect(texts(struck)).toMatch(/fails[^]*on its next turn can only move, take an action or take a Bonus Action/);
    expect(foe().flags.turn_limit).toEqual([{ feature: 'Daze' }]);
    // Not on the Rogue's turn: the limit waits for the goblin's own.
    await turnOf(foe().id);
    expect(foe().flags.turn_limit).toEqual([{ feature: 'Daze', armed: true }]);
    move(foe().id, { x: 5, y: 5 }, { waive_reactions: true });
    await expect(swing(foe().id, pc().id, 'Scimitar', { roll: miss })).rejects.toThrow(/only move[^]*\(Daze\)[^]*already moved/);
    await advanceTurn(db, campaignId);
    expect(foe().flags.turn_limit).toBeUndefined();
    await turnOf(foe().id);
    move(foe().id, { x: 4, y: 5 });
    const free = await swing(foe().id, pc().id, 'Scimitar', { roll: miss });
    expect(free.hit).toBe(false);
  });

  it('limits nothing on a successful save', async () => {
    const struck = await dazeTheGoblin(HIGH);
    expect(texts(struck)).toMatch(/shakes off Daze/);
    expect(foe().flags.turn_limit).toBeUndefined();
    await turnOf(foe().id);
    move(foe().id, { x: 4, y: 4 });
    const free = await swing(foe().id, pc().id, 'Scimitar', { roll: miss });
    expect(free.hit).toBe(false);
  });

  it('is no longer a DM-applied Cunning Strike effect', () => {
    expect(CUNNING_STRIKE_DM_APPLIED).toEqual({});
    expect(FEATURES['rogue-devious-strikes']!.dm_applied).toBeUndefined();
    expect(DEVIOUS_STRIKES).toEqual(['daze', 'knock_out', 'obscure']);
  });
});

// --- 2. Abjure Foes -----------------------------------------------------------

describe('Abjure Foes', () => {
  const paladin = (cha = 10) => hero('paladin', 9, { subclass: 'Oath of Devotion', abilities: { cha } });

  async function ready(cha = 10, goblins = 1): Promise<number> {
    const id = paladin(cha);
    await ambush([], goblins);
    await turnOf(pc().id);
    return id;
  }

  async function refused(id: number, extra: Record<string, unknown>, pattern: RegExp): Promise<void> {
    const before = { log: logCount(), counters: counters(id), action: pc().action_used };
    await expect(use(pc().id, 'abjure_foes', extra)).rejects.toThrow(pattern);
    expect(logCount()).toBe(before.log);
    expect(counters(id)).toBe(before.counters);
    expect(pc().action_used).toBe(before.action);
    expect(foe().conditions).not.toContain('frightened');
  }

  it('is refused with no target, before the Channel Divinity is spent', async () => {
    const id = await ready();
    await refused(id, {}, /target_ids/);
  });

  it('is refused with more targets than the Charisma modifier allows (minimum one)', async () => {
    const id = await ready(10, 2);
    await refused(id, { target_ids: foes().map((c) => c.id) }, /at most 1 in target_ids/);
  });

  it('is refused for a creature beyond 60 ft', async () => {
    const id = await ready();
    place(foe().id, 16, 5);
    await refused(id, { target_ids: [foe().id] }, /65 ft away[^]*60 ft/);
  });

  it('is refused for a creature the Paladin cannot see', async () => {
    const id = await ready();
    db.prepare("UPDATE combatant SET conditions_json = '[\"invisible\"]' WHERE id = ?").run(foe().id);
    await refused(id, { target_ids: [foe().id] }, /cannot see/);
    db.prepare("UPDATE combatant SET conditions_json = '[]' WHERE id = ?").run(foe().id);
    setMap(plainMap(Array.from({ length: 14 }, () => '...........#..................')));
    place(foe().id, 14, 5);
    await refused(id, { target_ids: [foe().id] }, /cannot see/);
  });

  it('frightens on a failed WIS save, with the turn limit on each of its turns', async () => {
    await ready(14, 2);
    Math.random = LOW;
    const done = await use(pc().id, 'abjure_foes', { target_ids: foes().map((c) => c.id) });
    Math.random = () => 0.5;
    expect(texts(done)).toMatch(/can only move, take an action or take a Bonus Action/);
    const goblin = foe().id;
    expect(byId(goblin).conditions).toContain('frightened');
    expect(byId(goblin).flags.turn_limit).toHaveLength(1);
    for (let turn = 0; turn < 2; turn += 1) {
      await turnOf(goblin);
      move(goblin, { x: byId(goblin).x + 1, y: byId(goblin).y }, { waive_reactions: true });
      await expect(swing(goblin, pc().id, 'Scimitar', { roll: miss })).rejects.toThrow(/\(Abjure Foes\)[^]*already moved/);
    }
  });

  it('ends both the Frightened and the limit when the creature takes damage', async () => {
    await ready();
    Math.random = LOW;
    await use(pc().id, 'abjure_foes', { target_ids: [foe().id] });
    Math.random = () => 0.5;
    await turnOf(pc().id);
    const struck = await swing(pc().id, foe().id, 'Longsword');
    expect(texts(struck)).toMatch(/no longer frightened: Abjure Foes/);
    expect(foe().conditions).not.toContain('frightened');
    expect(foe().flags.turn_limit).toBeUndefined();
    await turnOf(foe().id);
    move(foe().id, { x: 4, y: 4 });
    const free = await swing(foe().id, pc().id, 'Scimitar', { roll: miss });
    expect(free.hit).toBe(false);
  });

  it('ends both when the minute is up', async () => {
    await ready();
    Math.random = LOW;
    await use(pc().id, 'abjure_foes', { target_ids: [foe().id] });
    Math.random = () => 0.5;
    for (let round = 0; round < 10; round += 1) await turnOf(foe().id);
    expect(foe().conditions).toContain('frightened');
    await advanceTurn(db, campaignId);
    expect(foe().conditions).not.toContain('frightened');
    expect(foe().flags.turn_limit).toBeUndefined();
    expect(listEffects(db, encounterRow().id).some((e) => e.name === 'frightened')).toBe(false);
  });

  it('leaves a creature that saves free', async () => {
    await ready();
    Math.random = HIGH;
    await use(pc().id, 'abjure_foes', { target_ids: [foe().id] });
    Math.random = () => 0.5;
    expect(foe().conditions).not.toContain('frightened');
    expect(foe().flags.turn_limit).toBeUndefined();
  });
});

// --- 3. Superior Defense ------------------------------------------------------

describe('Superior Defense', () => {
  async function monk(): Promise<number> {
    const id = hero('monk', 18, { subclass: 'Warrior of the Open Hand', gear: [] });
    await ambush();
    await turnOf(pc().id);
    return id;
  }

  async function refusedAfter(id: number, pattern: RegExp): Promise<void> {
    const before = { log: logCount(), counters: counters(id) };
    await expect(use(pc().id, 'superior_defense')).rejects.toThrow(pattern);
    expect(logCount()).toBe(before.log);
    expect(counters(id)).toBe(before.counters);
    expect(pc().flags.superior_defense).toBeUndefined();
  }

  it('is taken first thing on the Monk’s turn', async () => {
    const id = await monk();
    const before = counters(id);
    await use(pc().id, 'superior_defense');
    expect(pc().flags.superior_defense).toBeDefined();
    expect(counters(id)).not.toBe(before);
  });

  it('is refused after moving', async () => {
    const id = await monk();
    move(pc().id, { x: 3, y: 4 });
    await refusedAfter(id, /already moved[^]*superior_defense/);
  });

  it('is refused after an action', async () => {
    const id = await monk();
    await use(pc().id, 'dodge');
    await refusedAfter(id, /already taken an action/);
  });

  it('is refused after a Bonus Action', async () => {
    const id = await monk();
    await use(pc().id, 'patient_defense');
    await refusedAfter(id, /already taken a Bonus Action/);
  });

  it('is refused after an attack roll', async () => {
    const id = await monk();
    await swing(pc().id, foe().id, 'Unarmed Strike', { roll: miss });
    await refusedAfter(id, /made an attack roll/);
  });

  it('is refused out of turn', async () => {
    const id = await monk();
    await turnOf(foe().id);
    const before = { log: logCount(), counters: counters(id) };
    await expect(use(pc().id, 'superior_defense', { out_of_turn: true, reason: 'bracing' })).rejects.toThrow(/own turn/);
    expect(logCount()).toBe(before.log);
    expect(counters(id)).toBe(before.counters);
    expect(pc().reaction_used).toBe(false);
  });
});

// --- 4. Mindless Rage ---------------------------------------------------------

describe('Mindless Rage on entering Rage', () => {
  async function shaken(level: number, subclass = ''): Promise<void> {
    hero('barbarian', level, { subclass, gear: ['Greataxe'] });
    await ambush();
    await turnOf(pc().id);
    await applyEffect(db, {
      campaign_id: campaignId,
      target_id: pc().id,
      source_id: foe().id,
      name: 'frightened',
      kind: 'condition',
      ends: 'manual',
    });
    await applyEffect(db, {
      campaign_id: campaignId,
      target_id: pc().id,
      source_id: foe().id,
      name: 'charmed',
      kind: 'condition',
      ends: 'manual',
    });
    expect(pc().conditions).toEqual(expect.arrayContaining(['frightened', 'charmed']));
  }

  it('ends Charmed and Frightened, and the effects carrying them', async () => {
    await shaken(6, 'Path of the Berserker');
    const raged = await use(pc().id, 'rage');
    expect(pc().conditions).not.toContain('frightened');
    expect(pc().conditions).not.toContain('charmed');
    expect(listEffects(db, encounterRow().id).filter((e) => e.target_id === pc().id)).toEqual([]);
    expect(texts(raged)).toMatch(/Mindless Rage/);
  });

  it('changes and refuses nothing with neither condition', async () => {
    hero('barbarian', 6, { subclass: 'Path of the Berserker', gear: ['Greataxe'] });
    await ambush();
    await turnOf(pc().id);
    const raged = await use(pc().id, 'rage');
    expect(pc().flags.raging).toBeDefined();
    expect(texts(raged)).not.toMatch(/Mindless Rage/);
  });

  it('leaves both on a Barbarian without the feature', async () => {
    await shaken(2);
    await use(pc().id, 'rage');
    expect(pc().conditions).toEqual(expect.arrayContaining(['frightened', 'charmed']));
  });
});

// --- 5. Defensive Tactics -----------------------------------------------------

describe('Defensive Tactics', () => {
  const ranger = (option?: string) =>
    hero('ranger', 7, { subclass: 'Hunter', ...(option ? { picks: { 'Defensive Tactics': [option] } } : {}) });
  const tactic = (id: number) =>
    ((sheetOf(id).features as Array<{ name: string; mechanics?: { options?: string[] } }>).find((f) => f.name === 'Defensive Tactics')
      ?.mechanics?.options ?? []);

  it('is offered at Hunter level 7 and stored like Hunter’s Prey', () => {
    const id = ranger('Multiattack Defense');
    expect(offered[7]?.find((spec) => spec.feature === 'Defensive Tactics')).toMatchObject({
      choose: 1,
      from: ['Escape the Horde', 'Multiattack Defense'],
    });
    expect(offered[6]?.some((spec) => spec.feature === 'Defensive Tactics') ?? false).toBe(false);
    expect(tactic(id)).toEqual(['Multiattack Defense']);
    expect(FEATURES['hunter-defensive-tactics']!.dm_applied).toBeUndefined();
  });

  it('Escape the Horde: Disadvantage on a recognised opportunity attack and on no other attack', async () => {
    const id = ranger('Escape the Horde');
    expect(tactic(id)).toEqual(['Escape the Horde']);
    await ambush();
    startTurn(pc().id);
    const plainReaction = await reactSwing(foe().id, pc().id, 'Scimitar');
    expect(plainReaction.advantage).toBe('none');
    db.prepare('UPDATE combatant SET reaction_used = 0').run();
    move(pc().id, { x: 0, y: 5 });
    const opportunity = await reactSwing(foe().id, pc().id, 'Scimitar');
    expect(opportunity.advantage).toBe('disadvantage');
    expect(opportunity.notes.join(' ')).toMatch(/Escape the Horde/);
    startTurn(foe().id);
    place(foe().id, pc().x + 1, pc().y);
    const ordinary = await swing(foe().id, pc().id, 'Scimitar');
    expect(ordinary.advantage).toBe('none');
  });

  it('falls back to Escape the Horde when no option is stored', async () => {
    const id = ranger();
    const features = (sheetOf(id).features as Array<{ name: string; mechanics?: Record<string, unknown> }>).map((f) =>
      f.name === 'Defensive Tactics' ? { ...f, mechanics: {} } : f,
    );
    db.prepare('UPDATE character SET features_json = ? WHERE id = ?').run(JSON.stringify(features), id);
    await ambush();
    startTurn(pc().id);
    move(pc().id, { x: 0, y: 5 });
    const opportunity = await reactSwing(foe().id, pc().id, 'Scimitar');
    expect(opportunity.advantage).toBe('disadvantage');
  });

  it('Multiattack Defense: the attacker that hit has Disadvantage on its later rolls this turn only', async () => {
    ranger('Multiattack Defense');
    await ambush([], 2);
    const [first, second] = foes();
    await turnOf(first!.id);
    const opener = await swing(first!.id, pc().id, 'Scimitar');
    expect(opener.advantage).toBe('none');
    expect(pc().flags.multiattack_defense_from).toEqual([first!.id]);
    db.prepare('UPDATE combatant SET action_used = 0 WHERE id = ?').run(first!.id);
    const again = await swing(first!.id, pc().id, 'Scimitar', { roll: miss });
    expect(again.advantage).toBe('disadvantage');
    expect(again.notes.join(' ')).toMatch(/Multiattack Defense/);
    // Another attacker is untouched by the first one's hit.
    const other = await reactSwing(second!.id, pc().id, 'Scimitar', { reason: 'readied attack', roll: miss });
    expect(other.advantage).toBe('none');
    await advanceTurn(db, campaignId);
    expect(pc().flags.multiattack_defense_from).toBeUndefined();
    await turnOf(first!.id);
    const nextTurn = await swing(first!.id, pc().id, 'Scimitar', { roll: miss });
    expect(nextTurn.advantage).toBe('none');
  });

  it('Multiattack Defense: a miss records nothing, and undo takes a hit’s record back', async () => {
    ranger('Multiattack Defense');
    await ambush();
    await turnOf(foe().id);
    await swing(foe().id, pc().id, 'Scimitar', { roll: miss });
    expect(pc().flags.multiattack_defense_from).toBeUndefined();
    db.prepare('UPDATE combatant SET action_used = 0 WHERE id = ?').run(foe().id);
    await swing(foe().id, pc().id, 'Scimitar');
    expect(pc().flags.multiattack_defense_from).toEqual([foe().id]);
    undoLastCombatAction(db, campaignId);
    expect(pc().flags.multiattack_defense_from).toBeUndefined();
  });

  it('Escape the Horde is never on a Multiattack Defense Hunter', async () => {
    ranger('Multiattack Defense');
    await ambush();
    startTurn(pc().id);
    move(pc().id, { x: 0, y: 5 });
    const opportunity = await reactSwing(foe().id, pc().id, 'Scimitar');
    expect(opportunity.advantage).toBe('none');
  });

  it('a paused mover that attacks instead of moving on provoked nothing: a readied swing is no opportunity attack', async () => {
    ranger('Escape the Horde');
    await ambush();
    startTurn(pc().id);
    move(pc().id, { x: 0, y: 5 });
    expect(foe().flags.opportunity_against).toEqual([pc().id]);
    await swing(pc().id, foe().id, 'Longsword', { roll: miss });
    expect(foe().flags.opportunity_against).toBeUndefined();
    const readied = await swing(foe().id, pc().id, 'Scimitar', { out_of_turn: true, reason: 'readied action: when the ranger swings' });
    expect(readied.advantage).toBe('none');
    expect((readied as unknown as Logged).log.find((e) => e.kind === 'attack')!.payload.opportunity_attack).toBeUndefined();
  });

  it('a paused mover that takes a use_action instead of moving on leaves no record either', async () => {
    ranger('Escape the Horde');
    await ambush();
    startTurn(pc().id);
    move(pc().id, { x: 0, y: 5 });
    expect(foe().flags.opportunity_against).toEqual([pc().id]);
    await use(pc().id, 'dash');
    expect(foe().flags.opportunity_against).toBeUndefined();
  });

  it('a refused action keeps the record', async () => {
    ranger('Escape the Horde');
    await ambush();
    startTurn(pc().id);
    move(pc().id, { x: 0, y: 5 });
    await expect(use(pc().id, 'no_such_thing')).rejects.toThrow();
    expect(foe().flags.opportunity_against).toEqual([pc().id]);
  });
});

// --- homebrew -----------------------------------------------------------------

describe('Homebrew meets Defensive Tactics', () => {
  it("a homebrew attack-Advantage clause cancels Escape the Horde's Disadvantage on an opportunity attack", async () => {
    const hunter = ranger();
    const duelist = hero('fighter', 1, { name: 'Duelist' });
    grantHomebrew(duelist, 'Keen Eye', [{ when: 'roll', if: { kind: 'attack' }, do: [{ kind: 'advantage' }] }]);
    await ambush([hunter, duelist]);
    const rival = combatants().find((c) => c.character_id === duelist)!;
    const me = combatants().find((c) => c.character_id === hunter)!;
    db.prepare("UPDATE combatant SET team = 'enemy' WHERE id = ?").run(rival.id);
    place(foe().id, 20, 12);
    place(me.id, 3, 5);
    place(rival.id, 4, 5);
    startTurn(me.id);
    const held = move(me.id, { x: 0, y: 5 });
    expect(held.paused_for_reactions?.map((p) => p.id)).toEqual([rival.id]);
    const struck = await reactSwing(rival.id, me.id, 'Longsword');
    expect(struck.advantage).toBe('none');
    expect(struck.notes.join(' ')).toMatch(/Escape the Horde/);
    expect(struck.notes.join(' ')).toMatch(/Keen Eye/);
  });

  function ranger(): number {
    return hero('ranger', 7, { subclass: 'Hunter', picks: { 'Defensive Tactics': ['Escape the Horde'] } });
  }
});

// --- fix round 1 --------------------------------------------------------------

describe('legal_actions under a turn limit', () => {
  const ids = (): string[] => legalActions(pc(), combatSheet(db, pc().character_id!)).map((a) => a.id);

  async function fighter(limited: boolean): Promise<void> {
    hero('fighter', 1);
    await ambush();
    startTurn(pc().id);
    if (limited) dazed(pc().id);
  }

  it('offers everything before the first of the three', async () => {
    await fighter(true);
    const limited = ids();
    setFlags(pc().id, { turn_limit: undefined });
    expect(limited).toEqual(ids());
    expect(limited).toEqual(expect.arrayContaining(['move', 'attack:Longsword', 'dash', 'feature:second_wind']));
  });

  it('after a move, offers movement only', async () => {
    await fighter(true);
    move(pc().id, { x: 3, y: 4 });
    const list = ids();
    expect(list).toContain('move');
    expect(list).not.toContain('attack:Longsword');
    expect(list).not.toContain('dash');
    expect(list).not.toContain('feature:second_wind');
  });

  it('after an action, offers neither movement nor a Bonus Action', async () => {
    await fighter(true);
    await swing(pc().id, foe().id, 'Longsword', { roll: miss });
    const list = ids();
    expect(list).not.toContain('move');
    expect(list).not.toContain('feature:second_wind');
  });

  it('after a Bonus Action, offers neither movement nor an action', async () => {
    await fighter(true);
    await use(pc().id, 'second_wind');
    const list = ids();
    expect(list).not.toContain('move');
    expect(list).not.toContain('attack:Longsword');
    expect(list).not.toContain('dash');
  });

  it('leaves an unlimited creature’s list as it was', async () => {
    await fighter(false);
    move(pc().id, { x: 3, y: 4 });
    place(foe().id, 4, 4);
    expect(ids()).toEqual(expect.arrayContaining(['move', 'attack:Longsword', 'dash', 'feature:second_wind']));
  });
});

// --- review fixes, 2026-12-14 -------------------------------------------------

describe('A turn limit allows one action only (owner ruling 2026-12-14)', () => {
  async function dazedFighter(level: number): Promise<number> {
    const id = hero('fighter', level, { subclass: 'Champion' });
    await ambush();
    startTurn(pc().id);
    dazed(pc().id);
    return id;
  }

  it('refuses Action Surge after the action, at no cost, and the second attack it would have bought', async () => {
    const id = await dazedFighter(2);
    await swing(pc().id, foe().id, 'Longsword', { roll: miss });
    const before = snap(pc().id);
    const uses = counters(id);
    await expect(use(pc().id, 'action_surge')).rejects.toThrow(/only move, take an action or take a Bonus Action[^]*\(Daze\)[^]*nothing was spent[^]*advance_turn/);
    untouched(pc().id, before);
    expect(counters(id)).toBe(uses);
    expect(pc().flags.action_surged).toBeUndefined();
    await expect(swing(pc().id, foe().id, 'Longsword', { roll: miss })).rejects.toThrow(/already taken their Action|second one/);
    untouched(pc().id, before);
  });

  it('refuses Action Surge declared before the action, at no cost', async () => {
    const id = await dazedFighter(2);
    const before = snap(pc().id);
    const uses = counters(id);
    await expect(use(pc().id, 'action_surge')).rejects.toThrow(/\(Daze\)[^]*nothing was spent/);
    untouched(pc().id, before);
    expect(counters(id)).toBe(uses);
    expect(pc().flags.surge_action_banked).toBeUndefined();
  });

  it('refuses a second action however it was bought', async () => {
    await dazedFighter(2);
    await swing(pc().id, foe().id, 'Longsword', { roll: miss });
    // A surge banked before the limit went live: the limit still allows one action.
    setFlags(pc().id, { surge_action_banked: true });
    const before = snap(pc().id);
    await expect(swing(pc().id, foe().id, 'Longsword', { roll: miss })).rejects.toThrow(/already taken an action, so Longsword would be a second one[^]*advance_turn/);
    await expect(use(pc().id, 'dash')).rejects.toThrow(/would be a second one/);
    untouched(pc().id, before);
    // And one handed back outright, as the extra_action clause does.
    db.prepare('UPDATE combatant SET action_used = 0 WHERE id = ?').run(pc().id);
    await expect(swing(pc().id, foe().id, 'Longsword', { roll: miss })).rejects.toThrow(/would be a second one/);
  });

  it("keeps Extra Attack's swings inside the one Attack action", async () => {
    await dazedFighter(5);
    await swing(pc().id, foe().id, 'Longsword', { roll: miss });
    const second = await swing(pc().id, foe().id, 'Longsword', { roll: miss });
    expect(second.hit).toBe(false);
    await expect(swing(pc().id, foe().id, 'Longsword', { roll: miss })).rejects.toThrow(/all 2 attacks|second one/);
  });

  it('keeps a second stretch of movement', async () => {
    await dazedFighter(2);
    move(pc().id, { x: 2, y: 5 }, { waive_reactions: true });
    move(pc().id, { x: 2, y: 4 });
    expect(pc().y).toBe(4);
  });

  it('takes Action Surge off legal_actions, and leaves it on without the limit', async () => {
    await dazedFighter(2);
    const offered = () => legalActions(pc(), combatSheet(db, pc().character_id!)).map((a) => a.id);
    expect(offered()).not.toContain('feature:action_surge');
    await swing(pc().id, foe().id, 'Longsword', { roll: miss });
    expect(offered()).not.toContain('feature:action_surge');
    expect(offered()).not.toContain('attack:Longsword');
    setFlags(pc().id, { turn_limit: undefined });
    expect(offered()).toContain('feature:action_surge');
  });
});

describe('Abjure Foes: the limit goes with its condition, however the condition ends', () => {
  async function abjured(): Promise<number> {
    hero('paladin', 9, { subclass: 'Oath of Devotion' });
    await ambush();
    await turnOf(pc().id);
    Math.random = LOW;
    await use(pc().id, 'abjure_foes', { target_ids: [foe().id] });
    Math.random = () => 0.5;
    expect(foe().flags.turn_limit).toHaveLength(1);
    expect(foe().flags.turned).toBeDefined();
    return foe().id;
  }

  async function unlimitedTurn(goblin: number): Promise<void> {
    await turnOf(goblin);
    move(goblin, { x: 4, y: 4 });
    const free = await swing(goblin, pc().id, 'Scimitar', { roll: miss });
    expect(free.hit).toBe(false);
  }

  it('ends with Frightened turned off by the condition tool, and does not come back with a new Frightened', async () => {
    const goblin = await abjured();
    await setCombatCondition(db, { campaign_id: campaignId, combatant_id: goblin, condition: 'frightened', active: false });
    expect(byId(goblin).flags.turn_limit).toBeUndefined();
    expect(byId(goblin).flags.turned).toBeUndefined();
    await setCombatCondition(db, { campaign_id: campaignId, combatant_id: goblin, condition: 'frightened', active: true });
    await unlimitedTurn(goblin);
  });

  it('ends with Frightened dropped by the engine', async () => {
    const goblin = await abjured();
    dropCondition(db, activeEncounter(db, campaignId)!, byId(goblin), 'frightened');
    expect(byId(goblin).flags.turn_limit).toBeUndefined();
    expect(byId(goblin).flags.turned).toBeUndefined();
    db.prepare("UPDATE combatant SET conditions_json = '[\"frightened\"]' WHERE id = ?").run(goblin);
    await unlimitedTurn(goblin);
  });
});

describe('Ends on damage, once the effects are over', () => {
  /** A Cleric and a Paladin against one Zombie, the Cleric first in the turn order. */
  async function undeadFight(): Promise<{ cleric: number; paladin: number; zombie: number }> {
    const clericId = hero('cleric', 5, { subclass: 'Life Domain', name: 'Cleric' });
    const paladinId = hero('paladin', 9, { subclass: 'Oath of Devotion', name: 'Paladin' });
    await ambush([clericId, paladinId], 1, 'Zombie');
    const cleric = combatants().find((c) => c.character_id === clericId)!.id;
    const paladin = combatants().find((c) => c.character_id === paladinId)!.id;
    place(cleric, 3, 5);
    place(paladin, 3, 6);
    place(foe().id, 4, 5);
    return { cleric, paladin, zombie: foe().id };
  }

  it('a Turn Undead whose minute ran out logs nothing on later damage', async () => {
    const { cleric, paladin, zombie } = await undeadFight();
    await turnOf(cleric);
    Math.random = LOW;
    await use(cleric, 'turn_undead');
    Math.random = () => 0.5;
    expect(byId(zombie).flags.turned).toBeDefined();
    for (let round = 0; round < 10; round += 1) await turnOf(zombie);
    await advanceTurn(db, campaignId);
    expect(byId(zombie).conditions).not.toContain('frightened');
    expect(byId(zombie).flags.turned).toBeUndefined();
    await turnOf(paladin);
    const struck = await swing(paladin, zombie, 'Longsword');
    expect(texts(struck)).not.toMatch(/no longer (turned|frightened)/);
  });

  it('an Abjure Foes whose minute ran out logs nothing on later damage', async () => {
    const { paladin, zombie } = await undeadFight();
    await turnOf(paladin);
    Math.random = LOW;
    await use(paladin, 'abjure_foes', { target_ids: [zombie] });
    Math.random = () => 0.5;
    for (let round = 0; round < 10; round += 1) await turnOf(zombie);
    await advanceTurn(db, campaignId);
    expect(byId(zombie).flags.turned).toBeUndefined();
    await turnOf(paladin);
    const struck = await swing(paladin, zombie, 'Longsword');
    expect(texts(struck)).not.toMatch(/no longer (turned|frightened)/);
  });

  it('a creature both turned and abjured loses both on one hit', async () => {
    const { cleric, paladin, zombie } = await undeadFight();
    await turnOf(cleric);
    Math.random = LOW;
    await use(cleric, 'turn_undead');
    await turnOf(paladin);
    await use(paladin, 'abjure_foes', { target_ids: [zombie] });
    Math.random = () => 0.5;
    expect(byId(zombie).flags.turned?.effect_ids).toHaveLength(3);
    expect(byId(zombie).flags.turned?.feature).toBe('Turn Undead and Abjure Foes');
    db.prepare('UPDATE combatant SET action_used = 0 WHERE id = ?').run(paladin);
    const struck = await swing(paladin, zombie, 'Longsword');
    expect(texts(struck)).toMatch(/no longer turned or frightened: Turn Undead and Abjure Foes/);
    expect(byId(zombie).conditions).not.toContain('frightened');
    expect(byId(zombie).conditions).not.toContain('incapacitated');
    expect(byId(zombie).flags.turned).toBeUndefined();
    expect(byId(zombie).flags.turn_limit).toBeUndefined();
    expect(listEffects(db, encounterRow().id).filter((e) => e.target_id === zombie)).toEqual([]);
  });
});
