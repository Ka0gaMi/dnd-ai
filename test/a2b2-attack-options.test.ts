// A2b-2 Package 1: Reckless Attack, Brutal Strike, Tactical Master, Steady Aim and Supreme Sneak as the SRD words them.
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
import { advanceTurn, attack, moveToken, startEncounter, undoLastCombatAction, useAction } from '../src/combat/engine.js';
import { cunningStrikeOptions } from '../src/combat/features.js';
import type { BattleMap } from '../src/combat/map.js';
import { combatSheet } from '../src/combat/sheet.js';
import { getBattleState, listCombatants, saveCombatant, type Combatant } from '../src/combat/state.js';
import { XP_THRESHOLDS, type Ability } from '../src/core/rules.js';
import { classLevelRow, findClass, findSpecies, skillChoiceGroups, spellsForClass } from '../src/srd/lookup.js';
import { openDb, type Db } from '../src/db/connection.js';

let db: Db;
let campaignId: number;
const realRandom = Math.random;
const hit = { total: 30, natural: 12 };
const miss = { total: 2, natural: 2 };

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

function climbTo(characterId: number, level: number, subclass: string): void {
  const owed = XP_THRESHOLDS[level - 1]! - sheetOf(characterId).xp;
  if (owed > 0) awardXp(db, { campaign_id: campaignId, character_id: characterId, amount: owed });
  while (sheetOf(characterId).level < level) {
    const options = levelUpOptions(db, campaignId, characterId) as Options;
    const character = sheetOf(characterId);
    const choices: LevelUpChoices = { hp: 'average' };
    if (options.subclass_choice) choices.subclass = subclass;
    if (options.ability_score_improvement) {
      choices.ability_increases = spreadIncrease(character.abilities as Record<string, { score: number }>);
    }
    if (options.feature_choices) {
      choices.feature_options = Object.fromEntries(
        options.feature_choices.map((spec) => [spec.feature, spec.from.slice(0, spec.choose)]),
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

function hero(cls: string, level: number, options: { subclass?: string; abilities?: Partial<typeof ABILITIES>; gear?: string[] } = {}): number {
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
    name: cls,
  } as CreateCharacterInput).character!.id;
  if (level > 1) climbTo(id, level, options.subclass ?? '');
  arm(id, ...(options.gear ?? ['Longsword']));
  return id;
}

function grantHomebrew(characterId: number, name: string, clauses: ClauseInput[]): void {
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
}

// --- the battlefield ----------------------------------------------------------

const plainMap = (rows: string[]): BattleMap => ({ w: rows[0]!.length, h: rows.length, rows, features: [] });

function setMap(map: BattleMap): void {
  db.prepare('UPDATE encounter SET map_json = ? WHERE id = ?').run(JSON.stringify(map), getBattleState(db, campaignId)!.encounter.id);
}

async function ambush(extraParty: number[] = []): Promise<void> {
  await startEncounter(db, {
    campaign_id: campaignId,
    ...(extraParty.length ? { extra_party: extraParty } : {}),
    seed: 7,
    terrain: 'road',
    size: 'small',
    enemies: [{ creature: 'Goblin Warrior', count: 1 }],
  });
  setMap(plainMap(Array.from({ length: 14 }, () => '.'.repeat(30))));
  let x = 3;
  for (const c of listCombatants(db, getBattleState(db, campaignId)!.encounter.id)) {
    place(c.id, x, 5);
    x += 1;
  }
  db.prepare("UPDATE combatant SET hp_max = 200, hp_current = 200 WHERE team = 'enemy'").run();
}

const place = (id: number, x: number, y: number): void => {
  db.prepare('UPDATE combatant SET x = ?, y = ? WHERE id = ?').run(x, y, id);
};

const combatants = (): Combatant[] => listCombatants(db, getBattleState(db, campaignId)!.encounter.id);
const pc = (): Combatant => combatants().find((c) => c.kind === 'pc')!;
const foe = (): Combatant => combatants().find((c) => c.team === 'enemy')!;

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

/** An opportunity attack, out of turn. */
const reactSwing = (attacker: number, target: number, action: string, extra: Record<string, unknown> = {}) =>
  swing(attacker, target, action, { out_of_turn: true, reason: 'opportunity attack', ...extra });

const use = (actor: number, action: string, extra: Record<string, unknown> = {}) =>
  useAction(db, { campaign_id: campaignId, actor_id: actor, action_name: action, ...extra });

const freshAction = (id: number): void => {
  db.prepare('UPDATE combatant SET action_used = 0 WHERE id = ?').run(id);
};

const setConditions = (id: number, conditions: string[]): void => {
  const one = combatants().find((c) => c.id === id)!;
  one.conditions = conditions;
  saveCombatant(db, one);
};

const texts = (result: unknown): string => (result as { log: Array<{ text: string }> }).log.map((e) => e.text).join('\n');
const kinds = (result: unknown): string[] => (result as { log: Array<{ kind: string }> }).log.map((e) => e.kind);

beforeEach(() => {
  db = openDb(':memory:');
  campaignId = createCampaign(db, { name: 'A2b2', story_shape: 'sandbox', settings: { player_rolls: 'none' } }).campaign_id;
  Math.random = () => 0.5;
});

afterEach(() => {
  Math.random = realRandom;
});

// --- 1. Reckless Attack -------------------------------------------------------

describe('Reckless Attack', () => {
  it('is refused out of turn when it is not already running, and leaves no flag', async () => {
    hero('barbarian', 2, { subclass: 'Path of the Berserker', gear: ['Greataxe'] });
    await ambush();
    startTurn(foe().id);
    await expect(reactSwing(pc().id, foe().id, 'Greataxe', { reckless: true })).rejects.toThrow(/own turn/i);
    expect(pc().flags.reckless).toBeUndefined();
    expect(pc().reaction_used).toBe(false);
  });

  it('is refused after an earlier attack roll that turn, and leaves no flag', async () => {
    hero('barbarian', 2, { subclass: 'Path of the Berserker', gear: ['Greataxe'] });
    await ambush();
    startTurn(pc().id);
    await swing(pc().id, foe().id, 'Greataxe');
    expect(pc().flags.attack_rolled_this_turn).toBe(true);
    freshAction(pc().id);
    await expect(swing(pc().id, foe().id, 'Greataxe', { reckless: true })).rejects.toThrow(/already made an attack roll this turn/i);
    expect(pc().flags.reckless).toBeUndefined();
    expect(pc().action_used).toBe(false);
  });

  it('starts on the first attack roll of the turn and keeps its Advantage out of turn until the next turn', async () => {
    hero('barbarian', 2, { subclass: 'Path of the Berserker', gear: ['Greataxe'] });
    await ambush();
    startTurn(pc().id);
    const first = await swing(pc().id, foe().id, 'Greataxe', { reckless: true });
    expect(first.advantage).toBe('advantage');
    expect(pc().flags.reckless).toBe(true);
    // The goblin's turn: the record of the roll clears, the Reckless Attack does not.
    await turnOf(foe().id);
    expect(pc().flags.attack_rolled_this_turn).toBeUndefined();
    const late = await reactSwing(pc().id, foe().id, 'Greataxe');
    expect(late.advantage).toBe('advantage');
  });

  it('accepts reckless true as a no-op while it is already running, in turn or out of it', async () => {
    hero('barbarian', 5, { subclass: 'Path of the Berserker', gear: ['Greataxe'] });
    await ambush();
    startTurn(pc().id);
    await swing(pc().id, foe().id, 'Greataxe', { reckless: true });
    const again = await swing(pc().id, foe().id, 'Greataxe', { reckless: true });
    expect(again.advantage).toBe('advantage');
    await turnOf(foe().id);
    const out = await reactSwing(pc().id, foe().id, 'Greataxe', { reckless: true });
    expect(out.advantage).toBe('advantage');
  });
});

// --- 2. Brutal Strike ---------------------------------------------------------

describe('Brutal Strike', () => {
  it('is refused out of turn', async () => {
    hero('barbarian', 9, { subclass: 'Path of the Berserker', gear: ['Greataxe'] });
    await ambush();
    startTurn(pc().id);
    await swing(pc().id, foe().id, 'Greataxe', { reckless: true });
    await turnOf(foe().id);
    await expect(reactSwing(pc().id, foe().id, 'Greataxe', { brutal_strike: 'forceful' })).rejects.toThrow(/own turn/i);
    expect(pc().flags.brutal_strike_used).toBeUndefined();
  });

  it('is once a turn, spent on a hit', async () => {
    hero('barbarian', 9, { subclass: 'Path of the Berserker', gear: ['Greataxe'] });
    await ambush();
    startTurn(pc().id);
    await swing(pc().id, foe().id, 'Greataxe', { reckless: true, brutal_strike: 'hamstring' });
    expect(pc().flags.brutal_strike_used).toBe(true);
    await expect(swing(pc().id, foe().id, 'Greataxe', { brutal_strike: 'hamstring' })).rejects.toThrow(/once (a|per) turn/i);
  });

  it('is once a turn, spent on a miss too', async () => {
    hero('barbarian', 9, { subclass: 'Path of the Berserker', gear: ['Greataxe'] });
    await ambush();
    startTurn(pc().id);
    const missed = await swing(pc().id, foe().id, 'Greataxe', { reckless: true, brutal_strike: 'hamstring', roll: miss });
    expect(missed.hit).toBe(false);
    expect(pc().flags.brutal_strike_used).toBe(true);
    await expect(swing(pc().id, foe().id, 'Greataxe', { brutal_strike: 'hamstring' })).rejects.toThrow(/once (a|per) turn/i);
  });

  it('is refused on a swing that is not Strength-based', async () => {
    hero('barbarian', 9, { subclass: 'Path of the Berserker', gear: ['Greataxe', 'Shortbow', 'Arrows'] });
    await ambush();
    startTurn(pc().id);
    await swing(pc().id, foe().id, 'Greataxe', { reckless: true });
    await expect(swing(pc().id, foe().id, 'Shortbow', { brutal_strike: 'hamstring' })).rejects.toThrow(/Strength/);
    expect(pc().flags.brutal_strike_used).toBeUndefined();
  });

  it('is refused under Disadvantage, naming the source, and leaves nothing behind', async () => {
    hero('barbarian', 9, { subclass: 'Path of the Berserker', gear: ['Greataxe'] });
    await ambush();
    startTurn(pc().id);
    setConditions(pc().id, ['poisoned']);
    await expect(swing(pc().id, foe().id, 'Greataxe', { reckless: true, brutal_strike: 'hamstring' })).rejects.toThrow(
      /Disadvantage[^]*poisoned/,
    );
    expect(pc().flags.reckless).toBeUndefined();
    expect(pc().flags.brutal_strike_used).toBeUndefined();
    expect(pc().action_used).toBe(false);
  });

  it('forgoes every Advantage on the chosen roll and says which', async () => {
    hero('barbarian', 9, { subclass: 'Path of the Berserker', gear: ['Greataxe'] });
    await ambush();
    startTurn(pc().id);
    setConditions(foe().id, ['prone']);
    const brutal = await swing(pc().id, foe().id, 'Greataxe', { reckless: true, brutal_strike: 'hamstring' });
    expect(brutal.advantage).toBe('none');
    const notes = brutal.notes.join(' ');
    expect(notes).toMatch(/Brutal Strike/);
    expect(notes).toMatch(/Reckless Attack/);
    expect(notes).toMatch(/prone/);
    // The next swing of the turn has its Advantage back.
    const next = await swing(pc().id, foe().id, 'Greataxe');
    expect(next.advantage).toBe('advantage');
  });

  it('is usable again on the next turn', async () => {
    hero('barbarian', 9, { subclass: 'Path of the Berserker', gear: ['Greataxe'] });
    await ambush();
    startTurn(pc().id);
    await swing(pc().id, foe().id, 'Greataxe', { reckless: true, brutal_strike: 'hamstring' });
    await turnOf(foe().id);
    expect(pc().flags.brutal_strike_used).toBeUndefined();
    await turnOf(pc().id);
    const again = await swing(pc().id, foe().id, 'Greataxe', { reckless: true, brutal_strike: 'forceful' });
    expect(again.hit).toBe(true);
    expect(pc().flags.brutal_strike_used).toBe(true);
  });

  it('puts the once-a-turn flag back on undo', async () => {
    hero('barbarian', 9, { subclass: 'Path of the Berserker', gear: ['Greataxe'] });
    await ambush();
    startTurn(pc().id);
    await swing(pc().id, foe().id, 'Greataxe', { reckless: true, brutal_strike: 'hamstring' });
    await advanceTurn(db, campaignId);
    expect(pc().flags.brutal_strike_used).toBeUndefined();
    undoLastCombatAction(db, campaignId);
    expect(pc().flags.brutal_strike_used).toBe(true);
    undoLastCombatAction(db, campaignId);
    expect(pc().flags.brutal_strike_used).toBeUndefined();
  });

  it('against an Elusive target forgoes nothing Elusive already struck out, and still refuses under Disadvantage', async () => {
    const barbarian = hero('barbarian', 9, { subclass: 'Path of the Berserker', gear: ['Greataxe'] });
    const rogue = hero('rogue', 18, { subclass: 'Thief', gear: ['Rapier'] });
    await ambush([barbarian, rogue]);
    const all = combatants();
    const brute = all.find((c) => c.character_id === barbarian)!.id;
    const elusive = all.find((c) => c.character_id === rogue)!.id;
    place(elusive, all.find((c) => c.id === brute)!.x + 1, 5);
    startTurn(brute);
    const struck = await swing(brute, elusive, 'Greataxe', { reckless: true, brutal_strike: 'hamstring' });
    expect(struck.advantage).toBe('none');
    const notes = struck.notes.join(' ');
    expect(notes).toMatch(/Elusive/);
    expect(notes).toMatch(/Brutal Strike: Advantage forgone(?! \()/);
    // Elusive struck Reckless Attack out before Brutal Strike looked, so its note stays beside Elusive's.
    expect(notes).toMatch(/Reckless Attack[^]*Elusive/);

    await turnOf(brute);
    setConditions(brute, ['poisoned']);
    await expect(swing(brute, elusive, 'Greataxe', { reckless: true, brutal_strike: 'hamstring' })).rejects.toThrow(
      /this one has it \([^)]*poisoned\)/,
    );
    expect(combatants().find((c) => c.id === brute)!.flags.brutal_strike_used).toBeUndefined();
  });

  it('forgoes a homebrew Advantage and refuses under a homebrew Disadvantage', async () => {
    const id = hero('barbarian', 9, { subclass: 'Path of the Berserker', gear: ['Greataxe'] });
    grantHomebrew(id, 'Battle Fury', [{ when: 'roll', if: { kind: 'attack' }, do: [{ kind: 'advantage' }] }]);
    await ambush();
    startTurn(pc().id);
    const plain = await swing(pc().id, foe().id, 'Greataxe');
    expect(plain.advantage).toBe('advantage');
    expect(plain.notes.join(' ')).toMatch(/Battle Fury/);
    freshAction(pc().id);
    db.prepare('UPDATE combatant SET flags_json = ? WHERE id = ?').run(JSON.stringify({ reckless: true }), pc().id);
    const brutal = await swing(pc().id, foe().id, 'Greataxe', { brutal_strike: 'hamstring' });
    expect(brutal.advantage).toBe('none');
    expect(brutal.notes.join(' ')).toMatch(/Brutal Strike[^]*Battle Fury/);

    grantHomebrew(id, 'Grim Burden', [{ when: 'roll', if: { kind: 'attack' }, do: [{ kind: 'disadvantage' }] }]);
    await advanceTurn(db, campaignId);
    await turnOf(pc().id);
    await expect(swing(pc().id, foe().id, 'Greataxe', { reckless: true, brutal_strike: 'hamstring' })).rejects.toThrow(
      /Disadvantage[^]*Grim Burden/,
    );
    expect(pc().flags.brutal_strike_used).toBeUndefined();
  });
});

// --- 3. Tactical Master -------------------------------------------------------

describe('Tactical Master', () => {
  const SIMPLE = ['Club', 'Dagger', 'Handaxe', 'Light Hammer', 'Mace', 'Quarterstaff', 'Sickle', 'Spear', 'Greatclub'];

  it('swaps in Push, Sap or Slow only on a weapon the Fighter has mastery with', async () => {
    const id = hero('fighter', 9, { subclass: 'Champion' });
    const masters = combatSheet(db, id).mastery_weapons.map((name) => name.toLowerCase());
    const known = masters[0]!;
    const unknown = SIMPLE.find((name) => !masters.includes(name.toLowerCase()))!;
    const knownName = combatSheet(db, id).mastery_weapons[0]!;
    arm(id, knownName, unknown);
    await ambush();
    startTurn(pc().id);
    await expect(swing(pc().id, foe().id, unknown, { mastery_property: 'slow' })).rejects.toThrow(/mastery/i);
    expect(pc().action_used).toBe(false);
    const swapped = await swing(pc().id, foe().id, knownName, { mastery_property: 'slow' });
    expect(known).toBeTruthy();
    expect((swapped as { mastery?: { property?: string } }).mastery).toBeDefined();
    expect(JSON.stringify((swapped as { mastery?: unknown }).mastery)).toMatch(/slow/i);
  });
});

// --- 4. Steady Aim ------------------------------------------------------------

describe('Steady Aim', () => {
  const rogue = (level = 3) => hero('rogue', level, { subclass: 'Thief', gear: ['Rapier'], abilities: { str: 10, dex: 15 } });

  it('gives Advantage to the next attack roll only', async () => {
    rogue(5);
    await ambush();
    startTurn(pc().id);
    await use(pc().id, 'steady_aim');
    const aimed = await swing(pc().id, foe().id, 'Rapier');
    expect(aimed.advantage).toBe('advantage');
    expect(pc().flags.steady_aim).toBeUndefined();
    freshAction(pc().id);
    const second = await swing(pc().id, foe().id, 'Rapier');
    expect(second.advantage).toBe('none');
  });

  it('is gone at the end of the turn when unused, and never reaches an out-of-turn attack', async () => {
    rogue();
    await ambush();
    startTurn(pc().id);
    await use(pc().id, 'steady_aim');
    await turnOf(foe().id);
    expect(pc().flags.steady_aim).toBeUndefined();
    const reacted = await reactSwing(pc().id, foe().id, 'Rapier');
    expect(reacted.advantage).toBe('none');
  });

  it('holds the Rogue still for the rest of the turn, Dash or not, and lets it move next turn', async () => {
    rogue();
    await ambush();
    startTurn(pc().id);
    await use(pc().id, 'steady_aim');
    const dashed = await use(pc().id, 'dash');
    expect((dashed as { movement_left?: number }).movement_left).toBe(0);
    const here = pc();
    expect(() => moveToken(db, { campaign_id: campaignId, combatant_id: here.id, to: { x: here.x, y: here.y + 2 } })).toThrow(
      /Steady Aim/,
    );
    await turnOf(pc().id);
    const now = pc();
    const moved = moveToken(db, { campaign_id: campaignId, combatant_id: now.id, to: { x: now.x, y: now.y + 2 } });
    expect(moved.cost_ft).toBeGreaterThan(0);
  });
});

// --- 5. Supreme Sneak ---------------------------------------------------------

describe('Supreme Sneak', () => {
  const thief = (level = 9) => hero('rogue', level, { subclass: 'Thief', gear: ['Rapier'], abilities: { str: 10, dex: 15 } });

  /** The Rogue hides at (2,1) behind a wall from a goblin at the cell given, then the goblin steps beside it. */
  async function hiddenThief(rows: string[], hideFrom: { x: number; y: number }): Promise<void> {
    await ambush();
    setMap(plainMap(rows));
    place(pc().id, 2, 1);
    place(foe().id, hideFrom.x, hideFrom.y);
    startTurn(pc().id);
    Math.random = () => 0.95;
    const hid = (await use(pc().id, 'hide')) as unknown as { hidden: boolean };
    Math.random = () => 0.5;
    expect(hid.hidden).toBe(true);
    startTurn(pc().id);
    place(foe().id, 3, 1);
  }

  const QUARTER_WALL = ['..............', '..............', '..##..........', '..............', '..............', '..............'];
  const FULL_WALL = ['..............', '..............', '##############', '..............', '..............', '..............'];

  it('is offered only to a Rogue holding Supreme Sneak', () => {
    const five = thief(5);
    expect(cunningStrikeOptions(combatSheet(db, five))).not.toContain('stealth_attack');
    const nine = thief(9);
    expect(cunningStrikeOptions(combatSheet(db, nine))).toContain('stealth_attack');
  });

  it('is refused at no cost when the Rogue is not hidden', async () => {
    thief();
    await ambush();
    startTurn(pc().id);
    await expect(swing(pc().id, foe().id, 'Rapier', { cunning_strike: ['stealth_attack'] })).rejects.toThrow(/not hidden/i);
    expect(pc().action_used).toBe(false);
  });

  it('keeps the Rogue hidden behind three-quarters cover at the end of the turn', async () => {
    thief();
    await hiddenThief(QUARTER_WALL, { x: 5, y: 4 });
    const struck = await swing(pc().id, foe().id, 'Rapier', { cunning_strike: ['stealth_attack'] });
    expect(struck.hit).toBe(true);
    expect(kinds(struck)).not.toContain('hide_end');
    expect(pc().flags.hidden).toBe(true);
    expect(pc().conditions).toContain('invisible');
    place(foe().id, 5, 4);
    const ended = await advanceTurn(db, campaignId);
    expect(texts(ended)).toMatch(/Supreme Sneak/);
    expect(kinds(ended)).not.toContain('hide_end');
    expect(pc().flags.hidden).toBe(true);
    expect(pc().flags.supreme_sneak).toBeUndefined();
  });

  it('keeps the Rogue hidden behind total cover at the end of the turn', async () => {
    thief();
    await hiddenThief(FULL_WALL, { x: 2, y: 4 });
    await swing(pc().id, foe().id, 'Rapier', { cunning_strike: ['stealth_attack'] });
    place(foe().id, 2, 4);
    const ended = await advanceTurn(db, campaignId);
    expect(texts(ended)).toMatch(/Supreme Sneak/);
    expect(pc().flags.hidden).toBe(true);
  });

  it('reveals the Rogue at the end of a turn ended in the open', async () => {
    thief();
    await hiddenThief(QUARTER_WALL, { x: 5, y: 4 });
    await swing(pc().id, foe().id, 'Rapier', { cunning_strike: ['stealth_attack'] });
    expect(pc().flags.hidden).toBe(true);
    const ended = await advanceTurn(db, campaignId);
    expect(kinds(ended)).toContain('hide_end');
    expect(texts(ended)).toMatch(/Supreme Sneak/);
    expect(pc().flags.hidden).toBe(false);
    expect(pc().conditions).not.toContain('invisible');
  });

  it('reveals the Rogue at the attack when the hit carries no Sneak Attack', async () => {
    thief();
    await hiddenThief(QUARTER_WALL, { x: 5, y: 4 });
    const one = pc();
    one.flags = { ...one.flags, sneak_attack_used: true };
    saveCombatant(db, one);
    const struck = await swing(pc().id, foe().id, 'Rapier', { cunning_strike: ['stealth_attack'] });
    expect(struck.hit).toBe(true);
    expect(kinds(struck)).toContain('hide_end');
    expect(pc().flags.hidden).toBe(false);
    expect(pc().flags.supreme_sneak).toBeUndefined();
  });

  it('reveals on a miss as any attack does', async () => {
    thief();
    await hiddenThief(QUARTER_WALL, { x: 5, y: 4 });
    const missed = await swing(pc().id, foe().id, 'Rapier', { cunning_strike: ['stealth_attack'], roll: miss });
    expect(missed.hit).toBe(false);
    expect(kinds(missed)).toContain('hide_end');
    expect(pc().flags.hidden).toBe(false);
  });
});
