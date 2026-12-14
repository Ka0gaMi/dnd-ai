// A2b-2 Package 4: Tactical Mind, Primal Knowledge, Magical Cunning with Eldritch Master, and Lessons of
// the First Ones, the class features that live mostly outside a fight.
import { Client, InMemoryTransport } from '@modelcontextprotocol/client';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createCampaign, getCharacterSheet, type CharacterSummary } from '../src/core/campaign.js';
import {
  awardXp,
  checkModifier,
  createCharacter,
  createCompanion,
  levelUp,
  levelUpOptions,
  rest,
  spendFeatureResource,
  type CreateCharacterInput,
  type LevelUpChoices,
} from '../src/core/character.js';
import { saveHomebrew, validateBackground } from '../src/core/progression.js';
import { advanceTurn, startEncounter, useAction } from '../src/combat/engine.js';
import { legalActions } from '../src/combat/actions.js';
import { rollCheck } from '../src/combat/d20.js';
import { FEATURES, resourceState } from '../src/combat/features.js';
import type { BattleMap } from '../src/combat/map.js';
import { combatSheet } from '../src/combat/sheet.js';
import { activeEncounter, getBattleState, listCombatants, type Combatant } from '../src/combat/state.js';
import { useFeatureOutsideCombat } from '../src/combat/use-action.js';
import { XP_THRESHOLDS, type Ability } from '../src/core/rules.js';
import { openDb, type Db } from '../src/db/connection.js';
import { createGameServer } from '../src/mcp/server.js';
import { classLevelRow, findClass, findSpecies, skillChoiceGroups, spellsForClass } from '../src/srd/lookup.js';
import { resolvePendingRollsImmediately } from './helpers.js';
import { replyData } from './helpers/reply.js';

let db: Db;
let campaignId: number;
const realRandom = Math.random;

beforeEach(() => {
  db = openDb(':memory:');
  campaignId = createCampaign(db, { name: 'Outside', story_shape: 'sandbox', settings: { player_rolls: 'none' } }).campaign_id;
  Math.random = () => 0.5;
});

afterEach(() => {
  Math.random = realRandom;
});

/** The next dice the engine rolls, in order; anything after them rolls as 0.5. A 0 is a d20 of 1. */
function queueRolls(values: number[]): void {
  let index = 0;
  Math.random = () => values[index++] ?? 0.5;
}

// --- building a character -----------------------------------------------------

interface Options {
  subclass_choice?: unknown;
  ability_score_improvement?: unknown;
  feature_choices?: Array<{ feature: string; choose: number; from: string[] }>;
  spellcasting?: { cantrips_to_add: number; spells_to_add: number; cantrip_options: string[]; spell_options: Record<string, string[]> };
}

const sheetOf = (id: number): CharacterSummary => getCharacterSheet(db, campaignId, id)!;
type Row = { name: string; source: string; mechanics?: Record<string, unknown> };
const rowsOf = (id: number): Row[] => sheetOf(id).features as Row[];
const rowOf = (id: number, name: string): Row | undefined => rowsOf(id).find((f) => f.name === name);

/** The choices one level-up needs, the first legal pick of each, with `picks` and `extra` laid over them. */
function choicesFor(characterId: number, subclass: string, picks: Record<string, string[]> = {}): LevelUpChoices {
  const options = levelUpOptions(db, campaignId, characterId) as Options;
  const character = sheetOf(characterId);
  const choices: LevelUpChoices = { hp: 'average' };
  if (options.subclass_choice) choices.subclass = subclass;
  if (options.ability_score_improvement) {
    const abilities = character.abilities as Record<string, { score: number }>;
    const order = (Object.keys(abilities) as Ability[]).filter((a) => abilities[a]!.score < 20).sort((a, b) => abilities[a]!.score - abilities[b]!.score);
    choices.ability_increases = { [order[0]!]: 1, [order[1]!]: 1 };
  }
  if (options.feature_choices) {
    choices.feature_options = Object.fromEntries(
      options.feature_choices.map((spec) => {
        const wanted = (picks[spec.feature] ?? []).filter((option) => spec.from.includes(option));
        // Lessons of the First Ones is only ever taken on purpose, so the filler never picks it.
        const filled = [...wanted, ...spec.from.filter((option) => !wanted.includes(option) && option !== 'Lessons of the First Ones')];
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
  return choices;
}

function climbTo(characterId: number, level: number, subclass: string): void {
  const owed = XP_THRESHOLDS[level - 1]! - sheetOf(characterId).xp;
  if (owed > 0) awardXp(db, { campaign_id: campaignId, character_id: characterId, amount: owed });
  while (sheetOf(characterId).level < level) {
    levelUp(db, { campaign_id: campaignId, character_id: characterId, choices: choicesFor(characterId, subclass) });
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

function hero(
  cls: string,
  level: number,
  options: { subclass?: string; abilities?: Partial<typeof ABILITIES>; background?: string; skills?: string[]; versatile?: string } = {},
): number {
  const data = findClass(cls);
  const casting = data.spellcasting ? classLevelRow(data.index, 1).spellcasting : undefined;
  const id = createCharacter(db, {
    campaign_id: campaignId,
    species: 'Human',
    background: options.background ?? 'Soldier',
    ability_method: 'manual',
    abilities: { ...ABILITIES, ...options.abilities },
    ability_bonuses: { str: 2, con: 1 },
    skill_choices: options.skills ?? skillPicks(cls),
    ...(options.versatile ? { versatile_feat: options.versatile } : {}),
    cantrips: spellsForClass(data.index, 0).slice(0, casting?.cantrips_known ?? 0),
    spells: spellsForClass(data.index, 1).slice(0, casting?.prepared_spells ?? 0),
    class: cls,
    name: cls,
  } as CreateCharacterInput).character!.id;
  if (level > 1) climbTo(id, level, options.subclass ?? '');
  db.prepare('UPDATE character SET inventory_json = ? WHERE id = ?').run(JSON.stringify([{ name: 'Longsword', qty: 1, equipped: true }]), id);
  return id;
}

// --- the battlefield ----------------------------------------------------------

const plainMap = (rows: string[]): BattleMap => ({ w: rows[0]!.length, h: rows.length, rows, features: [] });

async function ambush(): Promise<void> {
  await startEncounter(db, { campaign_id: campaignId, seed: 7, terrain: 'road', size: 'small', enemies: [{ creature: 'Goblin Warrior', count: 1 }] });
  db.prepare('UPDATE encounter SET map_json = ? WHERE id = ?').run(
    JSON.stringify(plainMap(Array.from({ length: 14 }, () => '.'.repeat(30)))),
    getBattleState(db, campaignId)!.encounter.id,
  );
  db.prepare("UPDATE combatant SET x = 3, y = 5 WHERE kind = 'pc'").run();
  db.prepare("UPDATE combatant SET x = 4, y = 5, hp_max = 200, hp_current = 200 WHERE team = 'enemy'").run();
}

const combatants = (): Combatant[] => listCombatants(db, getBattleState(db, campaignId)!.encounter.id);
const pc = (): Combatant => combatants().find((c) => c.kind === 'pc')!;
const encounterRow = () => activeEncounter(db, campaignId)!;

async function turnOf(id: number): Promise<void> {
  await advanceTurn(db, campaignId);
  while (getBattleState(db, campaignId)!.active!.id !== id) await advanceTurn(db, campaignId);
}

const use = (actor: number, action: string, extra: Record<string, unknown> = {}) =>
  useAction(db, { campaign_id: campaignId, actor_id: actor, action_name: action, ...extra });

const check = (skill: string, ability: Ability, dc: number, roll?: { total: number; natural: number }) =>
  rollCheck(db, encounterRow(), pc(), { ability, skill, dc, purpose: `${skill} check`, tool: 'use_action', ...(roll ? { roll } : {}) });

// --- the MCP tools ------------------------------------------------------------

async function connect(): Promise<{ client: Client; done: () => void }> {
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: 'test', version: '0.0.0' });
  await Promise.all([createGameServer(db).connect(serverTransport), client.connect(clientTransport)]);
  const unsubscribe = resolvePendingRollsImmediately(db);
  return {
    client,
    done: () => {
      unsubscribe();
      void client.close();
    },
  };
}

interface RollReply {
  total: number | null;
  outcome?: string;
  advantage?: string;
  rules_applied?: string[];
  feature_die?: { spent: boolean; note: string };
  modifier?: { ability: string; total_modifier: number };
}

async function call<T>(name: string, args: Record<string, unknown>): Promise<T> {
  const { client, done } = await connect();
  try {
    const result = (await client.callTool({ name, arguments: { campaign_id: campaignId, ...args } })) as {
      isError?: boolean;
      content: Array<{ text: string }>;
    };
    if (result.isError) throw new Error(result.content[0]!.text);
    return replyData<T>(result);
  } finally {
    done();
  }
}

const roll = (args: Record<string, unknown>) => call<RollReply>('roll', { purpose: 'A test roll', roller: 'dm', ...args });

const count = (table: string): number => (db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number }).n;
const secondWindLeft = (id: number): number => resourceState(combatSheet(db, id), FEATURES['fighter-second-wind']!)!.left;
const hpOf = (id: number): number => sheetOf(id).hp_current as number;

// --- 1. Tactical Mind ---------------------------------------------------------

describe('Tactical Mind through the roll tool', () => {
  it('is refused on a save, on an attack, without the feature and with no Second Wind left, before a die', async () => {
    const fighter = hero('fighter', 2);
    const rolls = count('roll');
    await expect(roll({ character_id: fighter, save: 'str', dc: 30, tactical_mind: true })).rejects.toThrow(/ability check, not to a save/);
    await expect(
      roll({ character_id: fighter, expr: '1d20+5', roll_type: 'attack', dc: 14, tactical_mind: true }),
    ).rejects.toThrow(/ability check, not to a save, an attack/);
    const novice = hero('fighter', 1);
    await expect(roll({ character_id: novice, skill: 'athletics', dc: 30, tactical_mind: true })).rejects.toThrow(
      /has no Tactical Mind.*Leave tactical_mind out/,
    );
    spendFeatureResource(db, { campaign_id: campaignId, character_id: fighter, resource: 'second_wind', amount: secondWindLeft(fighter) });
    await expect(roll({ character_id: fighter, skill: 'athletics', dc: 30, tactical_mind: true })).rejects.toThrow(
      /no Second Wind left for Tactical Mind/,
    );
    expect(count('roll')).toBe(rolls);
  });

  it('is refused with no dc, before any die and with Second Wind kept', async () => {
    const fighter = hero('fighter', 2);
    const before = secondWindLeft(fighter);
    const rolls = count('roll');
    await expect(roll({ character_id: fighter, skill: 'athletics', tactical_mind: true })).rejects.toThrow(
      /only if the check then succeeds[^]*pass dc with tactical_mind/,
    );
    expect(count('roll')).toBe(rolls);
    expect(secondWindLeft(fighter)).toBe(before);
  });

  it('rolls no die when the check already succeeds', async () => {
    const fighter = hero('fighter', 2);
    const before = secondWindLeft(fighter);
    const rolls = count('roll');
    const made = await roll({ character_id: fighter, skill: 'athletics', dc: 1, tactical_mind: true });
    expect(made.feature_die).toEqual({ spent: false, note: expect.stringMatching(/Tactical Mind was not needed/) });
    expect(count('roll')).toBe(rolls + 1);
    expect(secondWindLeft(fighter)).toBe(before);
  });

  it('adds 1d10 to a failed check and spends Second Wind only when it turns it, with no hit points back', async () => {
    const fighter = hero('fighter', 2);
    db.prepare('UPDATE character SET hp_current = 3 WHERE id = ?').run(fighter);
    const bonus = checkModifier(db, campaignId, fighter, { skill: 'athletics' }).total_modifier;
    const before = secondWindLeft(fighter);
    // A d20 of 1 misses DC bonus+2 by one; any d10 turns it.
    queueRolls([0]);
    const turned = await roll({ character_id: fighter, skill: 'athletics', dc: bonus + 2, tactical_mind: true });
    expect(turned.outcome).toBe('success');
    expect(turned.feature_die?.spent).toBe(true);
    expect(turned.feature_die?.note).toMatch(/^Tactical Mind: \+\d+, for \d+ against DC/);
    expect(secondWindLeft(fighter)).toBe(before - 1);
    expect(hpOf(fighter)).toBe(3);
    // No d10 reaches DC bonus+12 from a 1: the use is kept.
    queueRolls([0]);
    const kept = await roll({ character_id: fighter, skill: 'athletics', dc: bonus + 12, tactical_mind: true });
    expect(kept.outcome).toBe('failure');
    expect(kept.feature_die).toEqual({ spent: false, note: expect.stringMatching(/so the die is not spent/) });
    expect(secondWindLeft(fighter)).toBe(before - 1);
    expect(hpOf(fighter)).toBe(3);
  });

  it("keeps a hidden check's die behind the screen", async () => {
    const fighter = hero('fighter', 2);
    const secretDie = () =>
      db.prepare("SELECT kind FROM event WHERE text LIKE 'Tactical Mind%' ORDER BY id DESC LIMIT 1").get() as { kind: string } | undefined;
    queueRolls([0]);
    await roll({ character_id: fighter, skill: 'athletics', dc: 40, tactical_mind: true });
    expect(secretDie()?.kind).toBe('secret_roll');
    queueRolls([0]);
    await roll({ character_id: fighter, skill: 'athletics', dc: 40, tactical_mind: true, public: true });
    expect(secretDie()?.kind).toBe('roll');
  });
});

describe('Tactical Mind in a fight', () => {
  it('rides on the next failed check, spends on success and is kept on failure', async () => {
    const fighter = hero('fighter', 2);
    await ambush();
    await turnOf(pc().id);
    const before = secondWindLeft(fighter);
    await use(pc().id, 'tactical_mind');
    expect(pc().flags.d20_stance).toMatchObject({ feature: 'Tactical Mind', mode: 'add', dice: '1d10', on: ['check'] });
    expect(secondWindLeft(fighter)).toBe(before);
    // Nothing a d10 adds reaches 30 from 2: the stance stays armed and Second Wind is untouched.
    const failed = await check('athletics', 'str', 30, { total: 2, natural: 1 });
    expect(failed.success).toBe(false);
    expect(failed.notes.join(' ')).toMatch(/Tactical Mind: the roll still fails, so the use is not spent/);
    expect(pc().flags.d20_stance?.feature).toBe('Tactical Mind');
    expect(secondWindLeft(fighter)).toBe(before);
    // One short of the DC: any d10 turns it, and the use goes.
    const turned = await check('athletics', 'str', 15, { total: 14, natural: 10 });
    expect(turned.success).toBe(true);
    expect(turned.notes.join(' ')).toMatch(/Tactical Mind: \+\d+ on the roll/);
    expect(pc().flags.d20_stance).toBeUndefined();
    expect(secondWindLeft(fighter)).toBe(before - 1);
  });
});

// --- 2. Primal Knowledge ------------------------------------------------------

describe('Primal Knowledge', () => {
  const berserker = (abilities: Partial<typeof ABILITIES>, level = 3): number =>
    hero('barbarian', level, { subclass: 'Path of the Berserker', abilities });

  async function raging(): Promise<void> {
    await ambush();
    await turnOf(pc().id);
    await use(pc().id, 'rage');
    expect(pc().flags.raging).toBeDefined();
  }

  it('makes a raging Stealth check with Strength in a fight when that is the better chance, and says so', async () => {
    // STR 17 (+3) against DEX 8 (-1).
    berserker({ str: 15, dex: 8 });
    await raging();
    const made = await check('stealth', 'dex', 15);
    expect(made.notes).toContain('Primal Knowledge: Stealth as a Strength check');
    expect(made.bonus).toBe(3);
    expect(made.advantage).toBe('advantage');
  });

  it('keeps Dexterity when that is the better chance', async () => {
    // DEX 17 (+3) against STR 8 (-1): only Dexterity can reach DC 20.
    berserker({ str: 6, dex: 17 });
    await raging();
    const made = await check('stealth', 'dex', 20);
    expect(made.notes.join(' ')).not.toMatch(/Primal Knowledge/);
    expect(made.bonus).toBe(3);
  });

  it('changes nothing when not raging, without the feature, or on a skill outside the five', async () => {
    berserker({ str: 15, dex: 8 });
    await ambush();
    const calm = await check('stealth', 'dex', 15);
    expect(calm.notes.join(' ')).not.toMatch(/Primal Knowledge/);
    expect(calm.bonus).toBe(-1);
    await turnOf(pc().id);
    await use(pc().id, 'rage');
    const outside = await check('sleight_of_hand', 'dex', 15);
    expect(outside.notes.join(' ')).not.toMatch(/Primal Knowledge/);
    expect(outside.bonus).toBe(-1);
  });

  it('changes nothing for a raging Barbarian without the feature', async () => {
    berserker({ str: 15, dex: 8 }, 2);
    await raging();
    const made = await check('stealth', 'dex', 15);
    expect(made.notes.join(' ')).not.toMatch(/Primal Knowledge/);
    expect(made.bonus).toBe(-1);
  });

  it('makes the same choice through the roll tool while raging in the active encounter', async () => {
    const id = berserker({ str: 15, dex: 8 });
    await ambush();
    const calm = await roll({ character_id: id, skill: 'stealth', dc: 15 });
    expect(calm.modifier?.ability).toBe('dex');
    await turnOf(pc().id);
    await use(pc().id, 'rage');
    const made = await roll({ character_id: id, skill: 'stealth', dc: 15 });
    expect(made.modifier?.ability).toBe('str');
    expect(made.modifier?.total_modifier).toBe(3);
    expect(made.advantage).toBe('advantage');
    expect(made.rules_applied).toContain('Primal Knowledge: Stealth as a Strength check.');
    const outside = await roll({ character_id: id, skill: 'sleight_of_hand', dc: 15 });
    expect(outside.modifier?.ability).toBe('dex');
  });

  it("gives a raging character's plain Strength check through roll Rage's Advantage", async () => {
    const id = berserker({ str: 15, dex: 8 }, 2);
    await ambush();
    expect((await roll({ character_id: id, ability: 'str', dc: 10 })).advantage).toBe('none');
    await turnOf(pc().id);
    await use(pc().id, 'rage');
    const strong = await roll({ character_id: id, ability: 'str', dc: 10 });
    expect(strong.advantage).toBe('advantage');
    expect(strong.rules_applied?.join(' ')).toMatch(/is raging: Advantage on Strength checks/);
    // Without Primal Knowledge, Stealth stays a Dexterity check.
    expect((await roll({ character_id: id, skill: 'stealth', dc: 15 })).modifier?.ability).toBe('dex');
  });
});

// --- 3. Magical Cunning and Eldritch Master -----------------------------------

describe('Magical Cunning', () => {
  const setSlots = (id: number, max: number, used: number): void => {
    db.prepare('UPDATE character SET spell_slots_json = ? WHERE id = ?').run(JSON.stringify({ '1': { max, used } }), id);
  };
  const usedSlots = (id: number): number => (sheetOf(id).spell_slots as Record<string, { used: number }>)['1']!.used;
  const cunningUsed = (id: number): number => (rowOf(id, 'Magical Cunning')?.mechanics?.used as number | undefined) ?? 0;
  const cunning = (id: number) => useFeatureOutsideCombat(db, { campaign_id: campaignId, actor_id: id, action_name: 'magical_cunning' });

  it('gives back half the maximum, rounded up', () => {
    const id = hero('warlock', 2);
    setSlots(id, 3, 3);
    const rite = cunning(id) as { slots_regained: number };
    expect(rite.slots_regained).toBe(2);
    expect(usedSlots(id)).toBe(1);
    expect(cunningUsed(id)).toBe(1);
  });

  it('never gives back more than were expended', () => {
    const id = hero('warlock', 2);
    setSlots(id, 4, 1);
    expect((cunning(id) as { slots_regained: number }).slots_regained).toBe(1);
    expect(usedSlots(id)).toBe(0);
  });

  it('gives back every slot with Eldritch Master', () => {
    const id = hero('warlock', 2);
    const row = db.prepare('SELECT features_json FROM character WHERE id = ?').get(id) as { features_json: string };
    const features = [...(JSON.parse(row.features_json) as Row[]), { name: 'Eldritch Master', source: 'class', text: 'Eldritch Master.' }];
    db.prepare('UPDATE character SET features_json = ? WHERE id = ?').run(JSON.stringify(features), id);
    setSlots(id, 4, 4);
    expect((cunning(id) as { slots_regained: number }).slots_regained).toBe(4);
    expect(usedSlots(id)).toBe(0);
  });

  it('is once per Long Rest, and back after one', () => {
    const id = hero('warlock', 2);
    setSlots(id, 2, 2);
    cunning(id);
    expect(() => cunning(id)).toThrow(/0 of 1 Magical Cunning left/);
    expect(usedSlots(id)).toBe(1);
    rest(db, { campaign_id: campaignId, character_id: id, kind: 'long' });
    expect(cunningUsed(id)).toBe(0);
    setSlots(id, 2, 2);
    cunning(id);
    expect(usedSlots(id)).toBe(1);
  });

  it('is refused with nothing expended, and the use stays', () => {
    const id = hero('warlock', 2);
    setSlots(id, 2, 0);
    const events = count('event');
    expect(() => cunning(id)).toThrow(/no expended Pact Magic slot.*magical_cunning/);
    expect(cunningUsed(id)).toBe(0);
    expect(count('event')).toBe(events);
  });

  it('is refused during an encounter, and the use stays', async () => {
    const id = hero('warlock', 2);
    setSlots(id, 2, 2);
    await ambush();
    await turnOf(pc().id);
    await expect(use(pc().id, 'magical_cunning')).rejects.toThrow(/1-minute rite.*cannot be performed in a fight.*end_encounter/);
    expect(cunningUsed(id)).toBe(0);
    expect(usedSlots(id)).toBe(2);
  });
});

// --- 4. Lessons of the First Ones ---------------------------------------------

describe('Lessons of the First Ones', () => {
  const LESSONS = 'Lessons of the First Ones';

  /** A level 1 Warlock taken to level 2 with Lessons of the First Ones and these extra choices. */
  function lessons(extra: Partial<LevelUpChoices>, id = hero('warlock', 1)): ReturnType<typeof levelUp> {
    awardXp(db, { campaign_id: campaignId, character_id: id, amount: XP_THRESHOLDS[1]! });
    const choices = choicesFor(id, '', { 'Eldritch Invocations': [LESSONS] });
    return levelUp(db, { campaign_id: campaignId, character_id: id, choices: { ...choices, ...extra } });
  }

  it('applies the named Origin feat', () => {
    const id = hero('warlock', 1);
    const up = lessons({ invocation_feat: 'Alert' }, id);
    expect(up.features_gained.join(' ')).toMatch(/Alert \(Lessons of the First Ones/);
    expect(rowOf(id, 'Alert')).toMatchObject({ source: 'feat', mechanics: { initiative_proficiency: true } });
  });

  it("applies the feat's own choices", () => {
    const id = hero('warlock', 1);
    lessons({ invocation_feat: 'Skilled', invocation_feat_choices: { skills: ['medicine', 'survival', 'performance'] } }, id);
    const skills = sheetOf(id).skills as Record<string, { proficient: boolean }>;
    expect([skills.medicine!.proficient, skills.survival!.proficient, skills.performance!.proficient]).toEqual([true, true, true]);
  });

  it('applies Skilled when none is named', () => {
    const id = hero('warlock', 1);
    lessons({}, id);
    expect(rowOf(id, 'Skilled')).toMatchObject({ source: 'feat' });
  });

  it('refuses a feat that is not an Origin feat, and one already held, at no cost', () => {
    const id = hero('warlock', 1);
    awardXp(db, { campaign_id: campaignId, character_id: id, amount: XP_THRESHOLDS[1]! });
    const choices = choicesFor(id, '', { 'Eldritch Invocations': [LESSONS] });
    const up = (invocation_feat: string) => () =>
      levelUp(db, { campaign_id: campaignId, character_id: id, choices: { ...choices, invocation_feat } });
    const events = count('event');
    expect(up('Grappler')).toThrow(/grants an Origin feat, which Grappler is not\. Options:/);
    // The Soldier background gave Savage Attacker already.
    expect(up('Savage Attacker')).toThrow(/already has Savage Attacker/);
    expect(sheetOf(id).level).toBe(1);
    expect(count('event')).toBe(events);
  });

  it('refuses invocation_feat on a level that does not take the invocation', () => {
    const id = hero('warlock', 1);
    awardXp(db, { campaign_id: campaignId, character_id: id, amount: XP_THRESHOLDS[1]! });
    expect(() =>
      levelUp(db, { campaign_id: campaignId, character_id: id, choices: { ...choicesFor(id, ''), invocation_feat: 'Alert' } }),
    ).toThrow(/does not take that invocation/);
  });

  it('takes the feat through the level_up tool', async () => {
    const id = hero('warlock', 1);
    awardXp(db, { campaign_id: campaignId, character_id: id, amount: XP_THRESHOLDS[1]! });
    const choices = choicesFor(id, '', { 'Eldritch Invocations': [LESSONS] });
    await call('level_up', { character_id: id, choices: { ...choices, invocation_feat: 'Alert' } });
    expect(rowOf(id, 'Alert')).toMatchObject({ source: 'feat' });
  });

  it('takes a homebrew origin feat written into a custom background, its clauses running', () => {
    const entry = saveHomebrew(db, {
      campaign_id: campaignId,
      kind: 'background',
      name: 'Hedge Witch',
      schema: validateBackground({
        name: 'Hedge Witch',
        abilities: ['str', 'dex', 'con'],
        origin_feat: {
          name: 'Hedge Lore',
          text: 'The wild tells you where things hide.',
          mechanics: {},
          clauses: [{ when: 'always', do: [{ kind: 'proficiency', skill: 'survival' }] }],
        },
        skills: ['nature', 'medicine'],
        tool: 'Herbalism Kit',
        equipment: { items: [], gold: 5 },
        text: 'You grew up at the edge of the wood.',
      }) as unknown as Record<string, unknown>,
    });
    const id = hero('warlock', 1);
    expect(checkModifier(db, campaignId, id, { skill: 'survival' }).proficiency).toBe(0);
    expect(() => lessons({ invocation_feat: 'Hedge Lore', invocation_feat_choices: { skills: ['arcana'] } }, id)).toThrow(
      /homebrew and its own clauses/,
    );
    lessons({ invocation_feat: 'hedge lore' }, id);
    expect(rowOf(id, 'Hedge Lore')).toMatchObject({ source: 'feat', mechanics: { homebrew_id: entry.id } });
    expect(checkModifier(db, campaignId, id, { skill: 'survival' }).proficiency).toBeGreaterThan(0);
  });
});

// --- fix round 1 ----------------------------------------------------------------

describe('a fight offers no action that needs no fight running', () => {
  const ids = (): string[] => legalActions(pc(), combatSheet(db, pc().character_id!)).map((a) => a.id);

  it("leaves Magical Cunning off a Warlock's list in a fight", async () => {
    hero('warlock', 2);
    await ambush();
    await turnOf(pc().id);
    expect(ids()).not.toContain('feature:magical_cunning');
  });

  it("keeps Second Wind and the Fighter's other feature actions on the list", async () => {
    hero('fighter', 2);
    await ambush();
    await turnOf(pc().id);
    expect(ids()).toEqual(expect.arrayContaining(['feature:second_wind', 'feature:action_surge', 'feature:tactical_mind']));
  });
});

describe("Rage on a Strength saving throw through roll", () => {
  it('gives a raging Strength save Advantage, and neither a Dexterity save nor a save while not raging', async () => {
    const id = hero('barbarian', 2);
    await ambush();
    expect((await roll({ character_id: id, save: 'str', dc: 10 })).advantage).toBe('none');
    await turnOf(pc().id);
    await use(pc().id, 'rage');
    const strong = await roll({ character_id: id, save: 'str', dc: 10 });
    expect(strong.advantage).toBe('advantage');
    expect(strong.rules_applied?.join(' ')).toMatch(/is raging: Advantage on Strength saving throws/);
    expect((await roll({ character_id: id, save: 'dex', dc: 10 })).advantage).toBe('none');
  });
});

describe("Primal Knowledge's skill pick", () => {
  const BARBARIAN_SKILLS = ['animal_handling', 'athletics', 'intimidation', 'nature', 'perception', 'survival'];
  const skillsOf = (id: number) => sheetOf(id).skills as Record<string, { proficient: boolean }>;

  /** A level 2 Barbarian with XP for level 3, and what level 3 offers for Primal Knowledge. */
  function atTwo(): { id: number; from: string[] } {
    // Soldier gives Athletics and Intimidation, and Alert no skill, so Perception and Survival are what the list has left.
    const id = hero('barbarian', 2, { skills: ['animal_handling', 'nature', 'stealth'], versatile: 'Alert' });
    awardXp(db, { campaign_id: campaignId, character_id: id, amount: XP_THRESHOLDS[2]! });
    const spec = (levelUpOptions(db, campaignId, id) as Options).feature_choices?.find((one) => one.feature === 'Primal Knowledge');
    return { id, from: spec?.from ?? [] };
  }

  it('offers one unheld Barbarian skill at level 3 and makes it proficient', () => {
    const { id, from } = atTwo();
    expect(from).toEqual(['perception', 'survival']);
    for (const key of from) {
      expect(BARBARIAN_SKILLS).toContain(key);
      expect(skillsOf(id)[key]!.proficient).toBe(false);
    }
    const choices = choicesFor(id, 'Path of the Berserker', { 'Primal Knowledge': [from.at(-1)!] });
    levelUp(db, { campaign_id: campaignId, character_id: id, choices });
    expect(skillsOf(id)[from.at(-1)!]!.proficient).toBe(true);
    expect(rowOf(id, 'Primal Knowledge')?.mechanics?.options).toEqual([from.at(-1)]);
  });

  it('refuses a skill outside the list and one already held, at no cost', () => {
    const { id } = atTwo();
    const held = BARBARIAN_SKILLS.find((key) => skillsOf(id)[key]!.proficient)!;
    const base = choicesFor(id, 'Path of the Berserker');
    for (const pick of ['arcana', held]) {
      expect(() =>
        levelUp(db, {
          campaign_id: campaignId,
          character_id: id,
          choices: { ...base, feature_options: { ...base.feature_options, 'Primal Knowledge': [pick] } },
        }),
      ).toThrow(/is not an option for Primal Knowledge/);
    }
    expect(sheetOf(id).level).toBe(2);
    expect(skillsOf(id).perception!.proficient).toBe(false);
    expect(skillsOf(id).survival!.proficient).toBe(false);
  });

  it('picks one for a companion built past level 3', () => {
    const { companion } = createCompanion(db, {
      campaign_id: campaignId,
      name: 'Grim',
      // A Dwarf has no Versatile, whose default Skilled would take the rest of the Barbarian list.
      source: { class: 'Barbarian', species: 'Dwarf', background: 'Soldier', level: 4 },
    });
    const id = companion!.id as number;
    const picked = rowOf(id, 'Primal Knowledge')?.mechanics?.options as string[];
    expect(picked).toHaveLength(1);
    expect(BARBARIAN_SKILLS).toContain(picked[0]);
    expect(skillsOf(id)[picked[0]!]!.proficient).toBe(true);
  });
});
