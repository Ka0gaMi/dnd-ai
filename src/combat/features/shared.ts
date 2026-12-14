// The sheet-reading helpers several classes share, and the Epic Boon every class takes at level 19.
import type { Ability } from '../../core/rules.js';
import type { EquipmentData, StatBlockAction } from '../../srd/data.js';
import { itemEquipment } from '../../core/character.js';
import { distanceBetween } from '../grid.js';
import { sheetAbilityMod, type CombatSheet, type SheetFeature } from '../sheet.js';
import type { Combatant } from '../state.js';
import type {
  BrutalStrikeOption,
  FeatureAction,
  FeatureCtx,
  AttackAsk,
  SpellInfo,
  FeatureOutcome,
  ResolveAsk,
  FeaturePassive,
  FeatureHandler,
} from './types.js';

// --- reading the numbers off a sheet -----------------------------------------

/** The feature row carrying a class resource, by the key the level table gave it. */
export const resourceRow = (sheet: CombatSheet, key: string): SheetFeature | undefined =>
  sheet.features.find((f) => f.mechanics?.resource === key);

/** The number a class resource stands at: rage uses, sneak attack dice, the martial arts die size. */
export const resourceMax = (sheet: CombatSheet, key: string): number => resourceRow(sheet, key)?.mechanics?.max ?? 0;

export interface ResourceState {
  resource: string;
  max: number;
  used: number;
  left: number;
}

export const mod = (sheet: CombatSheet, ability: Ability): number => sheetAbilityMod(sheet, ability);

/** 8 + an ability modifier + the proficiency bonus: the DC a feature's save is rolled against. */
export const featureDc = (sheet: CombatSheet, ability: Ability): number => 8 + mod(sheet, ability) + sheet.proficiency_bonus;

export const wearingArmor = (sheet: CombatSheet): boolean =>
  sheet.inventory.some((item) => {
    if (!item.equipped) return false;
    const data = itemEquipment(item);
    return data?.armor_class !== undefined && data.index !== 'shield';
  });

export const heavyArmor = (sheet: CombatSheet): boolean =>
  sheet.inventory.some((item) => {
    if (!item.equipped) return false;
    return itemEquipment(item)?.equipment_categories.some((c) => c.index === 'heavy-armor') ?? false;
  });

export const holdingShield = (sheet: CombatSheet): boolean =>
  sheet.inventory.some((item) => item.equipped && itemEquipment(item)?.index === 'shield');

/** Martial Arts only works unarmoured, shieldless and with Monk weapons in hand. */
export const monkStance = (sheet: CombatSheet): boolean => !wearingArmor(sheet) && !holdingShield(sheet);

/** Monk weapons: Simple Melee weapons, and Martial Melee weapons with the Light property. */
export function isMonkWeapon(equipment: EquipmentData | undefined): boolean {
  // An Unarmed Strike has no equipment entry and always counts.
  if (!equipment) return true;
  const categories = equipment.equipment_categories.map((c) => c.index);
  if (categories.includes('ranged-weapons')) return false;
  if (categories.includes('simple-weapons')) return true;
  const light = equipment.properties?.some((p) => p.index === 'light') ?? false;
  return categories.includes('martial-weapons') && light;
}

export const isUnarmedStrike = (action: StatBlockAction): boolean => /unarmed strike/i.test(action.name);

/** Whether a swing may carry Sneak Attack: a Finesse weapon or a ranged one. */
export function sneakAttackWeapon(equipment: EquipmentData | undefined): boolean {
  if (!equipment) return false;
  const ranged = equipment.equipment_categories.some((c) => c.index === 'ranged-weapons');
  return ranged || (equipment.properties?.some((p) => p.index === 'finesse') ?? false);
}

export const FIVE_FT = 5;
export const AURA_FT = 10;
export const INCAPACITATING = ['incapacitated', 'paralyzed', 'petrified', 'stunned', 'unconscious'];

/** An ally of the attacker, not incapacitated, standing within 5 ft of the target. */
export function allyBeside(ask: AttackAsk): Combatant | undefined {
  return ask.combatants.find(
    (c) =>
      c.id !== ask.actor.id &&
      c.id !== ask.target.id &&
      c.alive &&
      c.hp_current > 0 &&
      c.team === ask.actor.team &&
      distanceBetween(c, ask.target) <= FIVE_FT &&
      !INCAPACITATING.some((condition) => c.conditions.includes(condition)),
  );
}

/** 10 minutes, the ceiling the 2024 text puts on one Rage. */
export const RAGE_ROUNDS = 100;

/** 10 minutes, in rounds: a Sacred Weapon's blessing and everything else the text gives that long. */
export const TEN_MINUTES_ROUNDS = 100;

/** 1 minute, in rounds: Innate Sorcery, and the conditions a save ends. */
export const MINUTE_ROUNDS = 10;

export const signed = (n: number): string => (n >= 0 ? `+${n}` : `${n}`);

/** What the player picked for a feature that is itself a choice, off the sheet row of that name. */
export function chosenOptions(sheet: CombatSheet, feature: string): string[] {
  return sheet.features.filter((f) => f.name.toLowerCase() === feature.toLowerCase()).flatMap((f) => f.mechanics?.options ?? []);
}

/** Whether a choice feature was answered with this option. */
export const chose = (sheet: CombatSheet, feature: string, option: string): boolean =>
  chosenOptions(sheet, feature).some((picked) => picked.toLowerCase() === option.toLowerCase());

/** The Eldritch Invocations this warlock holds, by name. */
export const heldInvocations = (sheet: CombatSheet): string[] => chosenOptions(sheet, 'Eldritch Invocations');

export const hasInvocation = (sheet: CombatSheet, name: string): boolean =>
  heldInvocations(sheet).some((held) => held.toLowerCase() === name.toLowerCase());

/** The Metamagic options this sorcerer knows, by name. */
export const heldMetamagic = (sheet: CombatSheet): string[] => chosenOptions(sheet, 'Metamagic');

/** The spell save DC off the sheet, falling back to the class ability when the row carries none. */
export const spellDc = (sheet: CombatSheet, ability: Ability): number => sheet.spells.save_dc ?? featureDc(sheet, ability);

/** Half the proficiency bonus, rounded down: what Jack of All Trades adds. */
export const halfProficiency = (sheet: CombatSheet): number => Math.floor(sheet.proficiency_bonus / 2);

/** The Bardic Inspiration die the table gives this level, as its number of faces. */
export const bardicDie = (sheet: CombatSheet): number => resourceMax(sheet, 'bardic_inspiration_die') || 6;

/** Beast forms: what Wild Shape may turn into at this Druid level. */
export const beastFormLimits = (level: number): { max_cr: number; fly: boolean; known: number } =>
  level >= 8 ? { max_cr: 1, fly: true, known: 8 } : level >= 4 ? { max_cr: 0.5, fly: false, known: 6 } : { max_cr: 0.25, fly: false, known: 4 };

/** Wild Shape lasts half the Druid's level in hours; the flag counts that out in rounds. */
export const wildShapeRounds = (level: number): number => Math.max(1, Math.floor(level / 2)) * 600;

export const isWildShaped = (actor: Combatant): boolean => actor.flags.wild_shape !== undefined;

/** Innate Sorcery: running, and so lending its DC and its Advantage to Sorcerer spells. */
export const innateSorcery = (actor: Combatant): boolean => actor.flags.innate_sorcery !== undefined;

/** Whether a spell is on a class's own list, as the SRD entry spells it. */
export const onClassList = (spell: SpellInfo, classIndex: string): boolean =>
  spell.classes.some((entry) => entry.endsWith(`_${classIndex}`));

export const isCantrip = (spell: SpellInfo): boolean => spell.level === 0;

export const isRaging = (actor: Combatant): boolean => actor.flags.raging !== undefined;

/** A feat on the sheet, by name: the Epic Boons the engine applies are read off here. */
export const hasFeat = (sheet: CombatSheet, name: string): boolean =>
  sheet.features.some((f) => f.source === 'feat' && f.name.toLowerCase() === name.toLowerCase());

/** Brutal Strike's effects as a list, however the swing named them. */
export const brutalStrikeOptions = (chosen: BrutalStrikeOption | BrutalStrikeOption[] | undefined): BrutalStrikeOption[] =>
  chosen === undefined ? [] : Array.isArray(chosen) ? chosen : [chosen];

/** The creatures of the other side within this many feet of a point, alive and standing. */
export const enemiesWithin = (ask: ResolveAsk, ft: number): Combatant[] =>
  ask.combatants.filter(
    (c) => c.id !== ask.actor.id && c.alive && c.hp_current > 0 && c.team !== ask.actor.team && distanceBetween(ask.actor, c) <= ft,
  );

/** How many uses of a resource have been spent since the rest that gives them back. */
export const spentOf = (sheet: CombatSheet, key: string): number => resourceRow(sheet, key)?.mechanics?.used ?? 0;

/** Spell slots of that level still open, the ones a feature wove out of nothing included. */
export const openSlotsAt = (sheet: CombatSheet, level: number): number => {
  const slot = sheet.spell_slots?.[String(level)];
  return slot ? Math.max(0, slot.max + (slot.bonus ?? 0) - slot.used) : 0;
};

// --- the Epic Boon feats, which every class takes at level 19 ------------------

/** What each Epic Boon of the bundled data does here, and what is left to the DM until its package. */
const EPIC_BOONS: Record<string, { applied: string } | { dm_applied: string }> = {
  'Boon of Combat Prowess': {
    applied:
      'Peerless Aim: a miss becomes a hit instead - ask for it on the swing with attack {peerless_aim: true}, once until the start of your next turn.',
  },
  'Boon of Dimensional Travel': {
    dm_applied: 'Blink Steps teleports you 30 ft after an Attack or Magic action, and teleportation arrives with the movement modes of R9.',
  },
  'Boon of Fate': {
    applied:
      'Improve Fate: 2d4 on one of your own D20 Tests - declare it with use_action {action_name: "boon_of_fate"} and the engine adds it to the next roll that would fail. Two halves are left to you: lending it to another creature within 60 ft, which needs a reaction offered to a third party, and subtracting the 2d4 from a successful D20 Test an enemy made, which the engine has no seam to reach into.',
  },
  'Boon of Irresistible Offense': {
    applied:
      'Overcome Defenses: your bludgeoning, piercing and slashing damage ignores Resistance. Overwhelming Strike: a natural 20 deals extra damage equal to the score this boon raised.',
  },
  'Boon of Spell Recall': { applied: 'Free Casting: a level 1-4 slot is rolled for and sometimes not expended at all.' },
  'Boon of the Night Spirit': {
    dm_applied: 'Merging with the shadows and resisting damage in them both turn on light levels, which R7 brings.',
  },
  'Boon of Truesight': { dm_applied: 'Truesight is a sense, and the vision rules arrive with R7.' },
};

/** The Epic Boon this character took, if the SRD knows it. */
export const heldBoon = (sheet: CombatSheet): string | null =>
  Object.keys(EPIC_BOONS).find((name) => hasFeat(sheet, name)) ?? null;

export const hasBoon = (sheet: CombatSheet, name: string): boolean => hasFeat(sheet, name);

/** Boon of Irresistible Offense: the score it raised, which a natural 20 adds to the damage. */
export function irresistibleOffense(sheet: CombatSheet): { ability: Ability; score: number } | null {
  if (!hasFeat(sheet, 'Boon of Irresistible Offense')) return null;
  const picked = (chosenOptions(sheet, 'Boon of Irresistible Offense')[0] ?? 'str').toLowerCase() as Ability;
  return { ability: picked, score: sheet.abilities[picked]?.score ?? 10 };
}

/** What the Epic Boon row says on the sheet: what it took, and what the engine does with it. */
function epicBoonPassive(sheet: CombatSheet): FeaturePassive {
  const boon = heldBoon(sheet);
  if (!boon) {
    return { note: 'Epic Boon: the feat taken at level 19 is on the sheet; a boon outside the bundled SRD data is yours to apply.' };
  }
  const entry = EPIC_BOONS[boon]!;
  return { note: `${boon}: ${'applied' in entry ? entry.applied : `left to you - ${entry.dm_applied}`}` };
}

/** The actions an Epic Boon puts in front of the DM: Boon of Fate's 2d4, and nothing else. */
function boonActions(sheet: CombatSheet): FeatureAction[] {
  if (!hasFeat(sheet, 'Boon of Fate')) return [];
  return [
    {
      id: 'boon_of_fate',
      kind: 'free',
      name: 'Boon of Fate',
      hint: 'Declare it and the next D20 Test of yours that would fail carries 2d4. It comes back when you roll Initiative or finish a rest.',
      cost: { resource: 'boon_of_fate', amount: 1 },
      targets: 'self',
    },
  ];
}

/** One Epic Boon resolve, shared by all twelve classes: only Boon of Fate has an action of its own. */
function boonResolve(ask: ResolveAsk): FeatureOutcome {
  return {
    economy: 'free',
    d20_stance: {
      feature: 'Boon of Fate',
      mode: 'add',
      on: ['attack', 'check', 'save'],
      dice: '2d4',
      spend: { resource: 'boon_of_fate', amount: 1 },
    },
    text: `${ask.actor.name} leans on fate: 2d4 rides on their next D20 Test that would otherwise fail (Boon of Fate).`,
  };
}

/** Boon of Fate comes back when its holder rolls Initiative, as well as on a rest. */
function boonInitiative(ask: FeatureCtx): FeatureOutcome | null {
  if (!hasFeat(ask.sheet, 'Boon of Fate')) return null;
  const spent = spentOf(ask.sheet, 'boon_of_fate');
  if (spent <= 0) return null;
  return {
    economy: 'free',
    restore_resource: { key: 'boon_of_fate', amount: spent },
    text: `${ask.actor.name} rolls Initiative and Boon of Fate is theirs again.`,
  };
}

/** The Epic Boon handler every class files at level 19; the boon itself is the feat on the sheet. */
export const epicBoon = (classIndex: string): FeatureHandler => ({
  index: `${classIndex}-epic-boon`,
  name: 'Epic Boon',
  class: classIndex,
  level: 19,
  resource: { key: 'boon_of_fate', label: 'Boon of Fate', per: 'short', max: (sheet) => (hasFeat(sheet, 'Boon of Fate') ? 1 : 0) },
  action: (sheet) => boonActions(sheet),
  resolve: (ask) => boonResolve(ask),
  onInitiative: (ask) => boonInitiative(ask),
  passive: (sheet) => epicBoonPassive(sheet),
});
