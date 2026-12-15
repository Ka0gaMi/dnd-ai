// Skirmish scenarios: a seeded party built through the real creation and level-up paths, and the foes it meets.
import type { MapSize, Terrain } from '../combat/map.js';
import { armorPenalty, combatSheet } from '../combat/sheet.js';
import {
  awardXp,
  COMPANION_SPELL_PICKS,
  createCharacter,
  createCompanion,
  equipItem,
  grantFeature,
  levelUp,
  levelUpOptions,
  type LevelUpChoices,
} from '../core/character.js';
import { classifyClause, clausesSchema, describeClause, type Clause, type ClauseInput } from '../core/mechanics.js';
import { powerReport, saveHomebrew } from '../core/progression.js';
import { XP_THRESHOLDS } from '../core/rules.js';
import type { Db } from '../db/connection.js';
import type { StatBlockAction } from '../srd/data.js';
import * as srd from '../srd/data.js';
import { classLevelRow, findClass, findSpecies, findSpell, skillChoiceGroups, spellsForClass } from '../srd/lookup.js';

export const SCENARIO_IDS = ['tutorial', 'ambush', 'crypt', 'veterans', 'practice'] as const;
export type ScenarioId = (typeof SCENARIO_IDS)[number];

type Ability = 'str' | 'dex' | 'con' | 'int' | 'wis' | 'cha';

export interface SkirmishMember {
  name: string;
  class: string;
  level: number;
  /** The player's own character; everyone else joins as a companion the player also clicks for. */
  pc: boolean;
  species: string;
  background: string;
}

export interface SkirmishFoe {
  creature: string;
  count: number;
  name?: string;
  actions?: StatBlockAction[];
}

/** The practice scenario's choices; the others ignore them. */
export interface ScenarioOptions {
  class?: string;
  level?: number;
}

export interface Scenario {
  id: ScenarioId;
  title: string;
  description: string;
  terrain: Terrain;
  size: MapSize;
  seed: number;
  party: (options: ScenarioOptions) => SkirmishMember[];
  foes: (options: ScenarioOptions) => SkirmishFoe[];
  party_summary: (options: ScenarioOptions) => string;
  foes_summary: string;
  /** Anything the scenario adds to a member after the build, such as a homebrew boon. */
  extras?: (db: Db, campaignId: number, ids: Map<string, number>) => void;
}

export const PRACTICE_DEFAULT = { class: 'Fighter', level: 5 } as const;
export const MAX_LEVEL = 20;

/** How each class's player character is built: standard array in this order, and a background that raises its first two. */
const PC_BUILDS: Record<string, { order: Ability[]; background: string }> = {
  Barbarian: { order: ['str', 'con', 'dex', 'wis', 'cha', 'int'], background: 'Soldier' },
  Bard: { order: ['cha', 'dex', 'con', 'wis', 'int', 'str'], background: 'Acolyte' },
  Cleric: { order: ['wis', 'con', 'str', 'cha', 'dex', 'int'], background: 'Acolyte' },
  Druid: { order: ['wis', 'con', 'dex', 'int', 'cha', 'str'], background: 'Sage' },
  Fighter: { order: ['str', 'con', 'dex', 'wis', 'cha', 'int'], background: 'Soldier' },
  Monk: { order: ['dex', 'wis', 'con', 'str', 'int', 'cha'], background: 'Criminal' },
  Paladin: { order: ['str', 'cha', 'con', 'wis', 'dex', 'int'], background: 'Soldier' },
  Ranger: { order: ['dex', 'wis', 'con', 'str', 'int', 'cha'], background: 'Criminal' },
  Rogue: { order: ['dex', 'con', 'wis', 'int', 'cha', 'str'], background: 'Criminal' },
  Sorcerer: { order: ['cha', 'con', 'dex', 'wis', 'int', 'str'], background: 'Acolyte' },
  Warlock: { order: ['cha', 'con', 'dex', 'wis', 'int', 'str'], background: 'Acolyte' },
  Wizard: { order: ['int', 'con', 'dex', 'wis', 'cha', 'str'], background: 'Sage' },
};

const STANDARD_ARRAY = [15, 14, 13, 12, 10, 8];

/** The classes the practice scenario offers: every SRD class this module knows how to build. */
export function practiceClasses(): string[] {
  return srd.classes().map((c) => c.name).filter((name) => PC_BUILDS[name] !== undefined);
}

const member = (name: string, cls: string, level: number, pc = false, species = 'Human'): SkirmishMember => ({
  name,
  class: cls,
  level,
  pc,
  species,
  background: PC_BUILDS[cls]!.background,
});

/** A party in words: "Bram, a level 3 Fighter (you), and Sister Elowen, a level 3 Cleric". */
export function describeParty(members: SkirmishMember[]): string {
  const parts = members.map((m) => `${m.name}, a level ${m.level} ${m.class}${m.pc ? ' (you)' : ''}`);
  return parts.length > 1 ? `${parts.slice(0, -1).join('; ')}; and ${parts.at(-1)}` : parts[0]!;
}

/** Throws unless the engine runs every clause, so a skirmish never hands out a mere reminder. */
function engineRun(name: string, input: ClauseInput[]): Clause[] {
  const clauses = clausesSchema.parse(input);
  for (const clause of clauses) {
    const { status } = classifyClause(clause);
    if (status !== 'runs') throw new Error(`${name}: "${describeClause(clause)}" is not run by the engine; pick a clause it runs.`);
  }
  return clauses;
}

const ROADWARDEN = {
  name: "Roadwarden's Resolve",
  text: 'As an action, you steady yourself and gain 1d8 + 2 Temporary Hit Points. Once per Short Rest.',
  clauses: [{ when: 'action', do: [{ kind: 'temp_hp', dice: '1d8+2' }], uses: { per: 'short', count: 1 } }] as ClauseInput[],
};

/** The practice target: animated armour whose two attacks are replaced by standing still, so it never makes one. */
const PRACTICE_TARGET: SkirmishFoe = {
  creature: 'Animated Armor',
  count: 1,
  name: 'Training Armor',
  actions: [
    { name: 'Multiattack', kind: 'action', text: 'The armor stands still and takes the blows.' },
    { name: 'Slam', kind: 'action', text: 'The armor stands still and takes the blows.' },
  ],
};

export const SCENARIOS: Record<ScenarioId, Scenario> = {
  tutorial: {
    id: 'tutorial',
    title: 'First Blood',
    description: 'A first fight: one fighter, two giant rats, open ground. Learn to move, attack and end your turn.',
    terrain: 'road',
    size: 'small',
    seed: 101,
    party: () => [member('Bram', 'Fighter', 1, true)],
    foes: () => [{ creature: 'Giant Rat', count: 2 }],
    party_summary: () => describeParty([member('Bram', 'Fighter', 1, true)]),
    foes_summary: 'Two giant rats.',
  },
  ambush: {
    id: 'ambush',
    title: 'Ambush on the Road',
    description: 'Goblins spring from the trees along a forest road. Hold together and cut them down.',
    terrain: 'road',
    size: 'medium',
    seed: 7,
    party: () => [member('Bram', 'Fighter', 3, true), member('Sister Elowen', 'Cleric', 3)],
    foes: () => [
      { creature: 'Goblin Warrior', count: 4 },
      { creature: 'Goblin Boss', count: 1 },
    ],
    party_summary: () =>
      `${describeParty([member('Bram', 'Fighter', 3, true), member('Sister Elowen', 'Cleric', 3)])}. Bram carries ${ROADWARDEN.name}, a homebrew boon.`,
    foes_summary: 'Four goblin warriors and a goblin boss.',
    extras: (db, campaignId, ids) => {
      const clauses = engineRun(ROADWARDEN.name, ROADWARDEN.clauses);
      const entry = saveHomebrew(db, {
        campaign_id: campaignId,
        kind: 'feature',
        name: ROADWARDEN.name,
        schema: { text: ROADWARDEN.text, mechanics: {}, clauses },
        report: powerReport({ clauses }),
        created_by: 'player',
      });
      grantFeature(db, {
        campaign_id: campaignId,
        character_id: ids.get('Bram')!,
        name: ROADWARDEN.name,
        text: ROADWARDEN.text,
        source: 'homebrew',
        mechanics: { homebrew_id: entry.id },
      });
    },
  },
  crypt: {
    id: 'crypt',
    title: 'The Crypt Door',
    description: 'The dead stir in a sealed crypt: bones that know no fear, and ghouls that hunger for the fallen.',
    terrain: 'interior',
    size: 'medium',
    seed: 31,
    party: () => [member('Bram', 'Fighter', 5, true), member('Sister Elowen', 'Cleric', 5), member('Tamsin', 'Wizard', 5)],
    foes: () => [
      { creature: 'Skeleton', count: 3 },
      { creature: 'Ogre Zombie', count: 1 },
      { creature: 'Ghoul', count: 2 },
      { creature: 'Wight', count: 1 },
    ],
    party_summary: () =>
      describeParty([member('Bram', 'Fighter', 5, true), member('Sister Elowen', 'Cleric', 5), member('Tamsin', 'Wizard', 5)]),
    foes_summary: 'Three skeletons, an ogre zombie, two ghouls and a wight.',
  },
  veterans: {
    id: 'veterans',
    title: 'Veterans of the Long War',
    description: 'Five seasoned heroes hold a ruined fort against giants and trolls. A hard fight, and a showcase of class features.',
    terrain: 'ruins',
    size: 'large',
    seed: 211,
    party: () => [
      member('Korga', 'Barbarian', 11, true),
      member('Ilsa', 'Monk', 11),
      member('Wren', 'Rogue', 11),
      member('Ser Aldric', 'Paladin', 11),
      member('Maeve', 'Warlock', 11),
    ],
    foes: () => [
      { creature: 'Fire Giant', count: 2 },
      { creature: 'Troll', count: 3 },
    ],
    party_summary: () =>
      describeParty([
        member('Korga', 'Barbarian', 11, true),
        member('Ilsa', 'Monk', 11),
        member('Wren', 'Rogue', 11),
        member('Ser Aldric', 'Paladin', 11),
        member('Maeve', 'Warlock', 11),
      ]),
    foes_summary: 'Two fire giants and three trolls.',
  },
  practice: {
    id: 'practice',
    title: 'Practice Yard',
    description: 'Try out any class at any level against a training dummy that never strikes back.',
    terrain: 'road',
    size: 'small',
    seed: 5,
    party: (options) => [practiceMember(options)],
    foes: () => [PRACTICE_TARGET],
    party_summary: (options) => describeParty([practiceMember(options)]),
    foes_summary: 'One suit of training armor that never attacks.',
  },
};

function practiceMember(options: ScenarioOptions): SkirmishMember {
  const cls = options.class ?? PRACTICE_DEFAULT.class;
  return member('Rook', cls, options.level ?? PRACTICE_DEFAULT.level, true);
}

/** The engine's own order for spell picks: the highest spell level first, each level in the companion list's order. */
function rankedSpells(pool: string[], count: number): string[] {
  const ranked = [...new Set(pool)].map((name) => {
    const level = findSpell(name)?.level ?? 0;
    const at = (COMPANION_SPELL_PICKS[level] ?? []).indexOf(name);
    return { name, level, at: at < 0 ? Number.MAX_SAFE_INTEGER : at };
  });
  return ranked
    .sort((a, b) => b.level - a.level || a.at - b.at)
    .slice(0, Math.max(0, count))
    .map((entry) => entry.name);
}

interface LevelOptions {
  supported?: boolean;
  message?: string;
  subclass_choice?: Array<{ name: string; homebrew?: boolean }>;
  ability_score_improvement?: unknown;
  epic_boon?: { feat_options: Array<{ name: string; choices: { ability?: string[] } | null }> };
  spellcasting?: {
    cantrips_to_add: number;
    spells_to_add: number;
    cantrip_options: string[];
    spell_options: Record<string, string[]>;
    spellbook?: { to_add: number; held: string[]; options: Record<string, string[]> };
  };
}

/** One level's choices for a player character: the SRD subclass, the main ability raised, combat spells first. */
function levelChoices(db: Db, campaignId: number, characterId: number, order: Ability[]): LevelUpChoices {
  const options = levelUpOptions(db, campaignId, characterId) as LevelOptions;
  if (options.supported === false) throw new Error(`${options.message ?? 'This character cannot level up.'} Pick a lower level.`);
  const choices: LevelUpChoices = { hp: 'average' };
  if (options.subclass_choice) choices.subclass = options.subclass_choice.find((s) => !s.homebrew)!.name;
  if (options.ability_score_improvement) {
    const row = db.prepare('SELECT abilities_json FROM character WHERE id = ?').get(characterId) as { abilities_json: string };
    const scores = JSON.parse(row.abilities_json) as Record<Ability, { score: number }>;
    const increases: Partial<Record<Ability, number>> = {};
    let left = 2;
    for (const ability of order) {
      const give = Math.min(left, Math.max(0, 20 - scores[ability].score));
      if (give === 0) continue;
      increases[ability] = give;
      left -= give;
      if (left === 0) break;
    }
    choices.ability_increases = increases;
  }
  if (options.epic_boon) {
    const feat = options.epic_boon.feat_options.find((f) => f.name === 'Boon of Combat Prowess') ?? options.epic_boon.feat_options[0]!;
    choices.feat = feat.name;
    const allowed = feat.choices?.ability;
    if (allowed) choices.feat_choices = { ability: order.find((a) => allowed.includes(a))! };
  }
  const cast = options.spellcasting;
  if (cast?.cantrips_to_add) choices.cantrips = rankedSpells(cast.cantrip_options, cast.cantrips_to_add);
  if (cast?.spellbook) choices.spellbook = rankedSpells(Object.values(cast.spellbook.options).flat(), cast.spellbook.to_add);
  if (cast?.spells_to_add) {
    const known = new Set(
      (JSON.parse((db.prepare('SELECT spells_json FROM character WHERE id = ?').get(characterId) as { spells_json: string }).spells_json) as {
        known?: string[];
      }).known ?? [],
    );
    const pool = cast.spellbook
      ? [...cast.spellbook.held, ...(choices.spellbook ?? [])].filter((name) => !known.has(name))
      : Object.values(cast.spell_options).flat();
    choices.spells = rankedSpells(pool, cast.spells_to_add);
  }
  return choices;
}

/** The player's character at level 1 through character creation, then raised level by level through XP and level-up. */
function buildPc(db: Db, campaignId: number, m: SkirmishMember): number {
  const build = PC_BUILDS[m.class];
  if (!build) throw new Error(`No build for a ${m.class}; choose one of: ${Object.keys(PC_BUILDS).join(', ')}.`);
  const cls = findClass(m.class);
  const species = findSpecies(m.species);
  const background = srd.backgrounds().find((b) => b.name === build.background)!;
  const abilities = Object.fromEntries(build.order.map((a, i) => [a, STANDARD_ARRAY[i]!])) as Record<Ability, number>;
  const raised = background.ability_scores.map((r) => r.index as Ability).sort((a, b) => build.order.indexOf(a) - build.order.indexOf(b));
  const skills: string[] = [];
  for (const group of [...skillChoiceGroups(cls, species)].sort((a, b) => a.from.length - b.from.length)) {
    skills.push(...group.from.filter((s) => !skills.includes(s)).slice(0, group.choose));
  }
  const casting = classLevelRow(cls.index, 1).spellcasting;
  const created = createCharacter(db, {
    campaign_id: campaignId,
    name: m.name,
    species: species.name,
    class: cls.name,
    background: background.name,
    ability_method: 'standard_array',
    abilities,
    ability_bonuses: { [raised[0]!]: 2, [raised[1]!]: 1 },
    skill_choices: skills,
    ...(cls.spellcasting
      ? {
          cantrips: rankedSpells(spellsForClass(cls.index, 0), casting?.cantrips_known ?? 0),
          spells: rankedSpells(spellsForClass(cls.index, 1), casting?.prepared_spells ?? 0),
        }
      : {}),
  });
  const id = created.character!.id;
  if (m.level > 1) awardXp(db, { campaign_id: campaignId, character_id: id, amount: XP_THRESHOLDS[m.level - 1]! });
  for (let at = 2; at <= m.level; at += 1) {
    levelUp(db, { campaign_id: campaignId, character_id: id, choices: levelChoices(db, campaignId, id, build.order) });
  }
  dressForClass(db, campaignId, id);
  return id;
}

/** Takes off what starting gear put on that the class is not trained in: such armour bars spellcasting and costs Disadvantage. */
function dressForClass(db: Db, campaignId: number, id: number): void {
  const sheet = combatSheet(db, id);
  if (!sheet.armor_penalty.penalty) return;
  for (const item of sheet.inventory) {
    if (item.equipped && armorPenalty([item], sheet.proficiencies).penalty) {
      equipItem(db, { campaign_id: campaignId, character_id: id, name: item.name, equipped: false });
    }
  }
}

/** Builds a scenario's whole party in the campaign and returns each member's character id by name. */
export function buildParty(db: Db, campaignId: number, scenario: Scenario, options: ScenarioOptions): Map<string, number> {
  const ids = new Map<string, number>();
  for (const m of scenario.party(options)) {
    if (m.pc) {
      ids.set(m.name, buildPc(db, campaignId, m));
      continue;
    }
    const { companion } = createCompanion(db, {
      campaign_id: campaignId,
      name: m.name,
      source: { class: m.class, species: m.species, background: m.background, level: m.level },
    });
    ids.set(m.name, companion!.id);
  }
  scenario.extras?.(db, campaignId, ids);
  return ids;
}
