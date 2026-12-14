import type { McpServer, CallToolResult } from '@modelcontextprotocol/server';
import { z } from 'zod';
import type { Db } from '../../db/connection.js';
import { pcRow } from '../../core/campaign.js';
import {
  assertKnowsLanguage,
  checkModifier,
  exhaustionPenalty,
  heldInspirationDie,
  passiveScore,
  spendFeatureResource,
  spendInspirationDie,
  toolRollProficiency,
  type CheckModifier,
} from '../../core/character.js';
import type { Advantage, RollType } from '../../core/dice.js';
import { netAdvantage, recordPassiveCheck, rollForTool, type ModifierPart } from '../../core/rolls.js';
import { getSettings } from '../../core/settings.js';
import { abilityMod, SKILL_KEYS, type Ability } from '../../core/rules.js';
import { autoFailSenseBy, type CheckSense } from '../../combat/conditions.js';
import {
  hasFeature,
  isRaging,
  primalKnowledgeNote,
  primalKnowledgeOffers,
  resourceSpec,
  strengthIsBetter,
  type ResourcePeriod,
} from '../../combat/features.js';
import { activeCombatantOf } from '../../combat/state.js';
import type { RollBoost } from '../../combat/homebrew.js';
import { combatSheet } from '../../combat/sheet.js';
import { ABILITY_NAMES } from '../../srd/glossary.js';
import { conditionNames, srdSearch } from '../../srd/lookup.js';
import { rollCues, withCues } from '../cues.js';
import { CAMPAIGN_ID, CHARACTER_ID } from './fields.js';
import { reply } from './result.js';

const PLAYER_ROLL_REMINDER =
  'Reminder: this looks like a roll for the player. Pass roller: "player" so they can roll it themselves (roll mode is set to player).';

const ABILITY_KEYS = ['str', 'dex', 'con', 'int', 'wis', 'cha'] as const;
const ABILITY = z.enum(ABILITY_KEYS);
const SENSE = z.enum(['sight', 'hearing']);

/** The DM left roller off a roll the player would have clicked: say so once, after the result. */
function playerRollReminder(
  db: Db,
  args: { campaign_id?: number; roller?: string; roll_type?: string },
): string | null {
  if (args.roller !== undefined || args.campaign_id === undefined || args.roll_type === 'damage') return null;
  if (getSettings(db, args.campaign_id).roll_mode !== 'player') return null;
  const pc = pcRow(db, args.campaign_id);
  return pc && pc.status === 'active' ? PLAYER_ROLL_REMINDER : null;
}

/** A roll the DM makes stays behind the screen unless they pass public; a group check defaults to the player rolling. */
function behindScreen(args: ToolArgs, roller = args.roller ?? 'dm'): boolean {
  return args.public !== true && roller === 'dm';
}

/** The skill the check is made with, named outright or read off the purpose ("Stealth check"). */
function skillOfRoll(purpose: string, skill?: string): string | null {
  const named = skill?.trim().toLowerCase().replace(/[\s-]+/g, '_');
  if (named && SKILL_KEYS.includes(named)) return named;
  const haystack = purpose.toLowerCase().replace(/[\s-]+/g, '_');
  return SKILL_KEYS.find((key) => haystack.includes(key)) ?? null;
}

/** One side of a contest, or one member of a group check, named by id, by creature or by a flat bonus. */
interface OpponentSpec {
  character_id?: number;
  creature?: string;
  bonus?: number;
  name?: string;
  skill?: string;
  ability?: Ability;
  sense?: CheckSense;
}

interface ToolArgs {
  expr?: string;
  purpose: string;
  dc?: number;
  campaign_id?: number;
  character_id?: number;
  advantage?: Advantage;
  roll_type?: RollType;
  roller?: 'player' | 'dm';
  public?: boolean;
  tool?: string;
  skill?: string;
  save?: Ability;
  /** The conditions a save is made to avoid or end, which Fey Ancestry, Brave and Dwarven Resilience read. */
  against?: string[];
  ability?: Ability;
  /** If the check relies on sight or hearing: Blinded auto-fails sight checks, Deafened auto-fails hearing checks. */
  sense?: CheckSense;
  passive?: boolean;
  contest?: { opponent: OpponentSpec; skill?: string; ability?: Ability; save?: Ability };
  group?: number[];
  language?: string;
  bardic_inspiration?: boolean;
  dark_ones_luck?: boolean;
  tactical_mind?: boolean;
  /** Homebrew clauses spent on this roll, by boost id; the reply lists what is on offer. */
  boosts?: string[];
}

/** What is left of Second Wind for Tactical Mind, refused before any die when the feature or a use is missing. */
function tacticalMindLeft(
  db: Db,
  args: ToolArgs,
): { character_id: number; label: string; max: number; per: ResourcePeriod } | null {
  if (!args.tactical_mind) return null;
  if (args.bardic_inspiration || args.dark_ones_luck) {
    throw new Error('Tactical Mind rides alone on a roll: pass tactical_mind without bardic_inspiration or dark_ones_luck.');
  }
  if (args.roll_type !== 'check') {
    throw new Error('Tactical Mind adds to an ability check, not to a save, an attack or damage. Pass tactical_mind only with skill, ability or roll_type "check".');
  }
  // Second Wind is spent only if the check then succeeds, which nothing but a DC can tell.
  if (args.dc === undefined) {
    throw new Error('Tactical Mind spends its Second Wind only if the check then succeeds, so it needs the DC to know: pass dc with tactical_mind. Nothing was rolled or spent.');
  }
  const campaignId = requireCampaign(args, "Tactical Mind's Second Wind");
  const id = requirePc(db, campaignId, args.character_id);
  const sheet = combatSheet(db, id);
  if (!hasFeature(sheet, 'fighter-tactical-mind')) {
    throw new Error(`${sheet.name} has no Tactical Mind; it is a Fighter feature taken at level 2. Leave tactical_mind out.`);
  }
  const spec = resourceSpec(sheet, 'second_wind');
  const used = sheet.features.find((f) => f.mechanics?.resource === 'second_wind')?.mechanics?.used ?? 0;
  if (!spec || spec.max - used <= 0) {
    throw new Error(`${sheet.name} has no Second Wind left for Tactical Mind; call rest to get it back, then roll without tactical_mind.`);
  }
  return { character_id: id, label: spec.label, max: spec.max, per: spec.per };
}

/**
 * The dice a class feature adds to a d20 test the player has declared it on: the Bardic Inspiration die
 * they are holding, Dark One's Own Luck and Tactical Mind. All are rolled only when the test would otherwise
 * fail, but a Bardic Inspiration die is expended when it is rolled unless the roller has Peerless Skill.
 */
async function addOnDie(
  db: Db,
  args: ToolArgs,
  result: { total: number },
): Promise<{ total: number; note: string; spent: boolean } | null> {
  const campaignId = args.campaign_id;
  if (campaignId === undefined || (!args.bardic_inspiration && !args.dark_ones_luck && !args.tactical_mind)) return null;
  // Tactical Mind was checked before the d20 was rolled; this is the Second Wind it would spend.
  const mind = tacticalMindLeft(db, args);
  // Dark One's Own Luck adds to an ability check or a saving throw, never to an attack or damage roll.
  if (args.dark_ones_luck && args.roll_type !== 'check' && args.roll_type !== 'save') {
    throw new Error("Dark One's Own Luck adds to an ability check or a saving throw, not to this roll. Pass dark_ones_luck only with roll_type check or save.");
  }
  const die = args.bardic_inspiration ? heldInspirationDie(db, campaignId, args.character_id) : 10;
  if (args.bardic_inspiration && die === null) {
    throw new Error(
      'Nobody has handed this character a Bardic Inspiration die. A Bard gives one out with use_action {action_name: "bardic_inspiration", target_id}.',
    );
  }
  const feature = args.bardic_inspiration ? 'Bardic Inspiration' : args.dark_ones_luck ? "Dark One's Own Luck" : 'Tactical Mind';
  // Dark One's Own Luck is spent off the sheet, so what is left is checked before the die is rolled.
  const luck = args.dark_ones_luck ? luckLeft(db, campaignId, args.character_id) : null;
  if (luck && luck.left <= 0) {
    throw new Error(`${luck.name} has no uses of Dark One's Own Luck left; they come back on a long rest.`);
  }
  // With no DC there is no failure to turn, so the die is added and spent outright.
  if (args.dc !== undefined && result.total >= args.dc) {
    return { total: result.total, note: `${feature} was not needed: the roll already beats DC ${args.dc}.`, spent: false };
  }
  const rolled = await rollForTool(db, {
    expr: `1d${die}`,
    purpose: `${feature} (added to ${args.purpose})`,
    campaign_id: campaignId,
    roll_type: 'other',
    roller: 'dm',
    hidden: behindScreen(args),
  });
  const total = result.total + rolled.total;
  if (args.dc !== undefined && total < args.dc) {
    // Peerless Skill is the one feature that gets the die back on a failure; otherwise it was rolled.
    const peerless =
      args.bardic_inspiration &&
      hasFeature(combatSheet(db, requirePc(db, campaignId, args.character_id)), 'lore-peerless-skill');
    if (args.bardic_inspiration && !peerless) {
      spendInspirationDie(db, campaignId, args.character_id);
      return {
        total,
        note: `${feature}: ${rolled.total} more is still ${total} against DC ${args.dc}; the die is spent, expended when it is rolled.`,
        spent: true,
      };
    }
    return {
      total,
      note: `${feature}: ${rolled.total} more is still ${total} against DC ${args.dc}, so the die is not spent.`,
      spent: false,
    };
  }
  if (args.bardic_inspiration) spendInspirationDie(db, campaignId, args.character_id);
  else if (mind) {
    // A use of Second Wind, and no hit points: the die stands in for the healing.
    spendFeatureResource(db, { campaign_id: campaignId, resource: 'second_wind', ...mind });
  } else {
    spendFeatureResource(db, {
      campaign_id: campaignId,
      character_id: luck!.character_id,
      resource: 'dark_ones_own_luck',
      label: luck!.label,
      max: luck!.max,
      per: 'long',
    });
  }
  return { total, note: `${feature}: +${rolled.total}, for ${total}${args.dc === undefined ? '' : ` against DC ${args.dc}`}.`, spent: true };
}

/**
 * The player's own card is where they choose their own boosts: the DM spends a companion's, never theirs.
 */
function refusePlayersOwnBoosts(db: Db, args: ToolArgs): void {
  if (!args.boosts?.length || args.campaign_id === undefined || args.roller !== 'player') return;
  if (getSettings(db, args.campaign_id).roll_mode !== 'player') return;
  const pc = pcRow(db, args.campaign_id);
  if (!pc || (args.character_id !== undefined && args.character_id !== pc.id)) return;
  throw new Error(
    `${pc.name} rolls this one themselves and chooses their own boosts in their window. Pass boosts for a companion's roll or one you make as the DM.`,
  );
}

/** The character whose sheet a feature is spent from: the one named, or the player character. */
function requirePc(db: Db, campaignId: number, characterId?: number): number {
  if (characterId !== undefined) return characterId;
  const pc = pcRow(db, campaignId);
  if (!pc) throw new Error('This campaign has no player character to spend a class feature from. Pass character_id, or call create_character first.');
  return pc.id as number;
}

/** What is left of Dark One's Own Luck, with the maximum the registry works out from the sheet. */
function luckLeft(
  db: Db,
  campaignId: number,
  characterId?: number,
): { character_id: number; name: string; label: string; max: number; left: number } {
  const id = requirePc(db, campaignId, characterId);
  const sheet = combatSheet(db, id);
  const spec = resourceSpec(sheet, 'dark_ones_own_luck');
  if (!spec) {
    throw new Error(`${sheet.name} has no Dark One's Own Luck; it is a Fiend patron feature taken at Warlock level 6.`);
  }
  const used = sheet.features.find((f) => f.mechanics?.resource === 'dark_ones_own_luck')?.mechanics?.used ?? 0;
  return { character_id: id, name: sheet.name, label: spec.label, max: spec.max, left: spec.max - used };
}

/** What the DM named as the thing being rolled, if they named one at all. */
interface SheetTarget {
  skill?: string;
  ability?: Ability;
  save?: Ability;
}

const targetOf = (args: { skill?: string; ability?: Ability; save?: Ability }): SheetTarget => ({
  ...(args.skill ? { skill: args.skill } : {}),
  ...(args.ability ? { ability: args.ability } : {}),
  ...(args.save ? { save: args.save } : {}),
});

const namesATest = (target: SheetTarget): boolean => Boolean(target.skill || target.ability || target.save);

/** The SRD conditions a save is made against, refused before any die when there is no save or a name is not one. */
function savedAgainst(args: ToolArgs): string[] {
  if (!args.save && !args.contest?.save) {
    throw new Error('against names the conditions a saving throw avoids or ends: pass it with save, e.g. save "wis", against ["charmed"].');
  }
  const known = conditionNames();
  const names = (args.against ?? []).map((name) => name.trim().toLowerCase());
  const unknown = names.filter((name) => !known.includes(name));
  if (unknown.length) throw new Error(`against takes condition names, and ${unknown.join(', ')} is not one: pass one of ${known.join(', ')}.`);
  return names;
}

const signed = (value: number): string => (value < 0 ? String(value) : `+${value}`);

const d20With = (modifier: number): string => (modifier === 0 ? '1d20' : `1d20${signed(modifier)}`);

function requireCampaign(args: ToolArgs, what: string): number {
  if (args.campaign_id === undefined) {
    throw new Error(`${what} is read off a character sheet, so it needs campaign_id.`);
  }
  return args.campaign_id;
}

/** The flat modifier the DM wrote into expr; a sheet-resolved roll composes its own instead. */
function exprModifier(expr: string | undefined): number | null {
  const match = /([+-]\s*\d+)\s*$/.exec(expr ?? '');
  return match ? Number(match[1]!.replace(/\s+/g, '')) : null;
}

/** The breakdown the reply carries, so the DM can see where every point came from. */
const breakdown = (modifier: CheckModifier): Record<string, unknown> => ({
  character: modifier.name,
  character_id: modifier.character_id,
  ability: modifier.ability,
  skill: modifier.skill,
  ability_mod: modifier.ability_mod,
  proficiency: modifier.proficiency,
  expertise: modifier.expertise,
  exhaustion: modifier.exhaustion,
  ...(modifier.feature_bonus ? { feature_bonus: modifier.feature_bonus, feature: modifier.feature_note } : {}),
  total_modifier: modifier.total_modifier,
});

/** The modifier split behind the player's card: each part the sheet added, in order, with zero parts left out. */
function modifierParts(modifier: CheckModifier, chosen: RollBoost[]): ModifierPart[] {
  const parts: ModifierPart[] = [];
  if (modifier.ability_mod !== 0) {
    parts.push({ label: ABILITY_NAMES[modifier.ability]!, value: modifier.ability_mod });
  }
  if (modifier.proficiency !== 0) {
    parts.push({ label: modifier.expertise ? 'Expertise' : 'Proficiency', value: modifier.proficiency });
  }
  if (modifier.feature_bonus !== 0) {
    parts.push({ label: modifier.feature_note ?? 'Feature', value: modifier.feature_bonus });
  }
  if (modifier.exhaustion !== 0) {
    // The sheet keeps the penalty (2 a level), not the level itself; the card names the level.
    parts.push({ label: `Exhaustion ${modifier.exhaustion / 2}`, value: -modifier.exhaustion });
  }
  for (const boost of chosen) {
    if (boost.bonus !== 0) parts.push({ label: boost.name, value: boost.bonus });
  }
  return parts;
}

/**
 * The boosts the DM named for this roll, checked against what the sheet offers and applied to the dice.
 * They are spent after the roll stands, which is the order the player's own card keeps.
 */
function applyBoosts(
  args: ToolArgs,
  modifier: CheckModifier,
): { advantage: Advantage | undefined; bonus: number; chosen: RollBoost[]; note: string | null } {
  const offered = modifier.boosts_available ?? [];
  const chosen: RollBoost[] = [];
  for (const id of args.boosts ?? []) {
    const boost = offered.find((one) => one.id === id);
    if (!boost) {
      throw new Error(
        `${modifier.name} has no boost "${id}" for this roll. Available: ${offered.map((one) => one.id).join(', ') || 'none'}.`,
      );
    }
    chosen.push(boost);
  }
  if (chosen.length === 0) return { advantage: undefined, bonus: 0, chosen, note: null };
  // One source among several: the caller collects it and nets it against every other one on the roll.
  const advantage = chosen.some((one) => one.advantage) ? ('advantage' as Advantage) : undefined;
  const bonus = chosen.reduce((sum, one) => sum + one.bonus, 0);
  return { advantage, bonus, chosen, note: chosen.map((one) => `${one.name}: ${one.describe}`).join('; ') };
}

/** The uses a composed roll took: charged once the roll stands, never at the declaration. */
function spendComposed(db: Db, campaignId: number, characterId: number, spent: RollBoost[]): void {
  for (const boost of spent) {
    spendFeatureResource(db, {
      campaign_id: campaignId,
      character_id: characterId,
      resource: boost.id,
      label: boost.label,
      max: boost.max,
      per: boost.per,
    });
  }
}

interface SheetRoll {
  args: ToolArgs & { boosts_available?: RollBoost[]; modifier_parts?: ModifierPart[]; reroll_ones?: string };
  modifier: CheckModifier;
  /** Every source the sheet found, so the caller can net in the tool's own before the die is rolled. */
  advantageSources: Advantage[];
  /** The boosts the DM named and the automatic clauses that fired; spent once the roll stands. */
  spent: RollBoost[];
  /** Set when a condition makes this save fail outright: no die is rolled and nothing is spent. */
  autoFail: string | null;
  fields: Record<string, unknown>;
  notes: string[];
}

/**
 * Rage on a roll: Advantage on a Strength check or save, and Primal Knowledge's Strength for one of its five
 * skills when that is the better chance. Rage lives on a combatant, so only a running fight holds it.
 */
function applyRage(
  db: Db,
  campaignId: number,
  modifier: CheckModifier,
  sources: Advantage[],
  extra: number,
  dc: number | undefined,
): string[] {
  const actor = activeCombatantOf(db, campaignId, modifier.character_id);
  if (!actor || !isRaging(actor)) return [];
  if (modifier.kind === 'save') {
    if (modifier.ability !== 'str') return [];
    sources.push('advantage');
    return [`${modifier.name} is raging: Advantage on Strength saving throws.`];
  }
  const notes: string[] = [];
  if (modifier.skill && primalKnowledgeOffers(combatSheet(db, modifier.character_id), actor, modifier.skill, modifier.ability)) {
    const strMod = checkModifier(db, campaignId, modifier.character_id, { ability: 'str' }).ability_mod;
    const own = { bonus: modifier.total_modifier + extra, advantage: netAdvantage(sources) };
    const str = { bonus: own.bonus - modifier.ability_mod + strMod, advantage: netAdvantage([...sources, 'advantage']) };
    if (strengthIsBetter(own, str, dc)) {
      modifier.total_modifier += strMod - modifier.ability_mod;
      modifier.ability_mod = strMod;
      modifier.ability = 'str';
      notes.push(`${primalKnowledgeNote(modifier.skill)}.`);
    }
  }
  if (modifier.ability === 'str') {
    sources.push('advantage');
    notes.push(`${modifier.name} is raging: Advantage on Strength checks.`);
  }
  return notes;
}

/**
 * The 2024 rules on a check or a save: the ability modifier, the proficiency bonus when they are
 * proficient (doubled by Expertise) and the exhaustion penalty, all read off the sheet. Whatever
 * modifier the DM wrote into expr is ignored and named in the reply.
 */
function composeFromSheet(db: Db, args: ToolArgs, target: SheetTarget, characterId?: number): SheetRoll {
  const campaignId = requireCampaign(args, 'A check or a save composed from the sheet');
  const modifier = checkModifier(db, campaignId, characterId ?? args.character_id, {
    ...target,
    ...(target.save && args.against?.length ? { against: args.against } : {}),
    ...(!target.save && args.sense ? { sense: args.sense } : {}),
  });
  const notes: string[] = [];
  // Every source is collected here; the caller nets them once, so two Advantages and one Disadvantage cancel.
  const advantageSources: Advantage[] = [args.advantage ?? 'none'];
  if (modifier.stealth_disadvantage) {
    advantageSources.push('disadvantage');
    notes.push(`${modifier.name} wears armour the armour table marks as loud: Disadvantage on Stealth.`);
  }
  // The character's own conditions: the same table the combat engine reads, applied to the sheet's d20.
  for (const line of modifier.condition_disadvantage ?? []) {
    advantageSources.push('disadvantage');
    notes.push(line);
  }
  // A homebrew clause that gives this roll Advantage by itself, and the ones the DM chose to spend.
  for (const line of modifier.feature_advantage ?? []) {
    advantageSources.push('advantage');
    notes.push(line);
  }
  const boosts = applyBoosts(args, modifier);
  if (boosts.advantage) advantageSources.push(boosts.advantage);
  if (boosts.note) notes.push(boosts.note);
  notes.push(...applyRage(db, campaignId, modifier, advantageSources, boosts.bonus, args.dc));
  const advantage = netAdvantage(advantageSources);
  // Never silently dropped: a clause this roll cannot answer is handed back with the result.
  for (const one of modifier.reminders ?? []) notes.push(`${one.feature}: ${one.text} - ${one.reason}`);
  const ignored = exprModifier(args.expr);
  if (ignored !== null) {
    notes.push(
      `The modifier in expr was ignored: ${modifier.name}'s ${modifier.skill ?? modifier.ability.toUpperCase()} ${
        target.save ? 'save' : 'check'
      } is ${signed(modifier.total_modifier)} off the sheet.`,
    );
  }
  const parts = modifierParts(modifier, boosts.chosen);
  return {
    args: {
      ...args,
      expr: d20With(modifier.total_modifier + boosts.bonus),
      advantage,
      roll_type: args.roll_type ?? (target.save ? 'save' : 'check'),
      ...(modifier.reroll_ones ? { reroll_ones: modifier.reroll_ones } : {}),
      ...(modifier.boosts_available?.length ? { boosts_available: modifier.boosts_available } : {}),
      // The card's breakdown, which sums to the flat modifier in expr.
      ...(parts.length ? { modifier_parts: parts } : {}),
    },
    modifier,
    advantageSources,
    spent: [...boosts.chosen, ...(modifier.feature_spends ?? [])],
    autoFail: modifier.auto_fail_save ?? modifier.auto_fail_check ?? null,
    fields: {
      modifier_from_sheet: signed(modifier.total_modifier),
      modifier: breakdown(modifier),
      ...(modifier.boosts_available?.length ? { boosts_available: modifier.boosts_available } : {}),
      ...(modifier.reminders?.length ? { reminders: modifier.reminders } : {}),
      ...(boosts.chosen.length ? { boosts_spent: boosts.chosen.map((one) => one.id) } : {}),
      ...(ignored === null ? {} : { expr_modifier_ignored: signed(ignored) }),
    },
    notes,
  };
}

/**
 * The 2024 tool rules on a check: a proficient tool adds the proficiency bonus, and a proficient skill
 * beside it turns that into Advantage instead. The expression the DM sent is left alone otherwise.
 */
function applyToolProficiency(
  db: Db,
  args: ToolArgs,
): { args: ToolArgs; advantage?: Advantage; note: string | null } {
  if (!args.tool || args.campaign_id === undefined) return { args, note: null };
  if (args.roller !== 'player' || (args.roll_type !== undefined && args.roll_type !== 'check')) {
    return { args, note: 'A tool proficiency applies to a player check; nothing was added to this roll.' };
  }
  const checked: ToolArgs = args.roll_type === undefined ? { ...args, roll_type: 'check' } : args;
  const skill = skillOfRoll(checked.purpose, checked.skill);
  const result = toolRollProficiency(db, checked.campaign_id!, checked.character_id, { tool: checked.tool!, skill });
  if (result.advantage) {
    // One source among several: the caller nets it against every other one on the roll.
    return { args: checked, advantage: 'advantage', note: result.note };
  }
  if (result.bonus > 0) {
    // The bonus joins the card's breakdown when there is one, so the parts keep summing to the modifier in expr.
    const parts = (checked as { modifier_parts?: ModifierPart[] }).modifier_parts;
    return {
      args: {
        ...checked,
        expr: `${checked.expr}+${result.bonus}`,
        ...(parts?.length ? { modifier_parts: [...parts, { label: checked.tool!, value: result.bonus }] } : {}),
      },
      note: result.note,
    };
  }
  return { args: checked, note: result.note };
}

/** 2024 exhaustion: every level takes 2 off every d20 test the tired character makes, whoever rolls it. */
function applyExhaustion(db: Db, args: ToolArgs): { args: ToolArgs; note: string | null } {
  if (args.campaign_id === undefined || args.roll_type === 'damage') return { args, note: null };
  // No character named and the DM is rolling: a monster or a random determination, not the tired PC.
  if (args.character_id === undefined && args.roller !== 'player') return { args, note: null };
  if (!/d20/i.test(args.expr ?? '')) return { args, note: null };
  const penalty = exhaustionPenalty(db, args.campaign_id, args.character_id);
  if (penalty === 0) return { args, note: null };
  return {
    args: { ...args, expr: `${args.expr}-${penalty}` },
    note: `Exhaustion takes ${penalty} off this d20 test.`,
  };
}

/** 2024 passive check: 10 plus the modifier, +5 with Advantage, -5 with Disadvantage, no dice at all. */
function passiveCheck(db: Db, args: ToolArgs): CallToolResult {
  const campaignId = requireCampaign(args, 'A passive check');
  const target = targetOf(args);
  if (!namesATest(target)) {
    throw new Error(`A passive check needs skill (${SKILL_KEYS.join(', ')}) or ability (${ABILITY_KEYS.join(', ')}). Pass one of them.`);
  }
  const computed = passiveScore(
    db,
    campaignId,
    args.character_id,
    { ...target, ...(args.sense ? { sense: args.sense } : {}) },
    args.advantage ?? 'none',
  );
  const passive = computed.modifier;
  if (passive.auto_fail_check) {
    return reply(db, campaignId, {
      passive: true,
      purpose: `${args.purpose} (passive)`,
      total: null,
      dc: args.dc ?? null,
      outcome: 'failure',
      auto_fail: passive.auto_fail_check,
      rules_applied: [`${passive.auto_fail_check}: the check fails automatically.`],
    });
  }
  const { total, advantage } = computed;
  const row = recordPassiveCheck(db, {
    campaign_id: campaignId,
    purpose: args.purpose,
    character: passive.name,
    skill: passive.skill,
    ability: passive.ability,
    modifier: passive.total_modifier,
    advantage,
    total,
    dc: args.dc ?? null,
  });
  const conditions = passive.condition_disadvantage ?? [];
  const answer = reply(db, campaignId, {
    passive: true,
    purpose: row.purpose,
    total,
    dc: row.dc,
    outcome: row.outcome,
    advantage,
    modifier_from_sheet: signed(passive.total_modifier),
    modifier: breakdown(passive),
    ...(passive.feature_advantage?.length || conditions.length
      ? { rules_applied: [...(passive.feature_advantage ?? []), ...conditions] }
      : {}),
    ...(passive.reminders?.length ? { reminders: passive.reminders } : {}),
    event_id: row.event_id,
    note: 'A passive check is not rolled: it goes in the campaign events for you, not in the dice ledger, and nothing was pushed to the player.',
  });
  return withCues(answer, rollCues(db, campaignId, row.dc, true, row.outcome));
}

interface Side {
  name: string;
  bonus: number;
  from: string;
  advantage?: Advantage;
  autoFail?: string | null;
  reroll_ones?: string;
  notes?: string[];
  character_id?: number;
}

/** The bonus and roll conditions the other side of a contest rolls with: their sheet, their stat block, or what you passed. */
function opponentSide(db: Db, args: ToolArgs, opponent: OpponentSpec, fallback: SheetTarget): Side {
  const target = namesATest(targetOf(opponent)) ? targetOf(opponent) : fallback;
  if (opponent.character_id !== undefined) {
    const modifier = checkModifier(
      db,
      requireCampaign(args, "A contest against a character's sheet"),
      opponent.character_id,
      { ...target, ...(!target.save && opponent.sense ? { sense: opponent.sense } : {}) },
    );
    const notes: string[] = [];
    const advantageSources: Advantage[] = [];
    if (modifier.stealth_disadvantage) {
      advantageSources.push('disadvantage');
      notes.push(`${modifier.name} wears armour the armour table marks as loud: Disadvantage on Stealth.`);
    }
    for (const line of modifier.condition_disadvantage ?? []) {
      advantageSources.push('disadvantage');
      notes.push(line);
    }
    for (const line of modifier.feature_advantage ?? []) {
      advantageSources.push('advantage');
      notes.push(line);
    }
    return {
      name: modifier.name,
      bonus: modifier.total_modifier,
      from: 'their sheet',
      advantage: netAdvantage(advantageSources),
      autoFail: modifier.auto_fail_save ?? modifier.auto_fail_check ?? null,
      ...(modifier.reroll_ones ? { reroll_ones: modifier.reroll_ones } : {}),
      ...(notes.length ? { notes } : {}),
      character_id: opponent.character_id,
    };
  }
  if (opponent.creature) {
    const found = srdSearch('creature', opponent.creature, 1, true).results[0] as
      | { name: string; skills?: Record<string, number>; abilities?: Record<string, number> }
      | undefined;
    if (!found) {
      throw new Error(
        `No SRD creature called "${opponent.creature}". Find the exact name with srd_lookup kind "creature", or pass opponent.bonus instead.`,
      );
    }
    const skillBonus = target.skill ? found.skills?.[target.skill] : undefined;
    if (skillBonus !== undefined) return { name: found.name, bonus: skillBonus, from: 'its stat block' };
    const ability = target.ability ?? target.save;
    const score = ability ? found.abilities?.[ability] : undefined;
    if (score !== undefined) return { name: found.name, bonus: abilityMod(score), from: 'its stat block' };
    throw new Error(
      `${found.name} has no bonus for that check in its stat block. Pass opponent.skill or opponent.ability it should use, or opponent.bonus outright.`,
    );
  }
  if (opponent.bonus !== undefined) {
    return { name: opponent.name ?? 'the opposition', bonus: opponent.bonus, from: 'the bonus you passed' };
  }
  throw new Error('A contest needs an opponent: pass opponent.character_id, opponent.creature or opponent.bonus.');
}

const TIE_STANDS =
  'A tie means the situation stays as it was: nothing moves, nobody is grabbed and whatever was hidden stays hidden.';

/** 2024 contest: both sides roll the check, the higher total wins and a tie changes nothing. */
async function contestRoll(db: Db, args: ToolArgs): Promise<CallToolResult> {
  const campaignId = requireCampaign(args, 'A contest');
  const contest = args.contest!;
  const target = namesATest(targetOf(contest)) ? targetOf(contest) : targetOf(args);
  if (!namesATest(target)) {
    throw new Error(`A contest needs skill (${SKILL_KEYS.join(', ')}), ability or save for the character's side. Pass one of them.`);
  }
  const mine = composeFromSheet(db, { ...args, ...target, dc: undefined }, target);
  const other = opponentSide(db, args, contest.opponent, target);

  // A condition that makes either side fail outright skips its die.
  const ours = mine.autoFail
    ? null
    : await rollForTool(db, {
        expr: mine.args.expr!,
        purpose: `${args.purpose} (contest)`,
        campaign_id: campaignId,
        character_id: args.character_id,
        advantage: mine.args.advantage,
        roll_type: mine.args.roll_type,
        roller: args.roller,
        hidden: behindScreen(args),
        ...(mine.args.reroll_ones ? { reroll_ones: mine.args.reroll_ones } : {}),
      });
  const theirs = other.autoFail
    ? null
    : await rollForTool(db, {
        expr: d20With(other.bonus),
        purpose: `${other.name}: ${args.purpose} (contest)`,
        campaign_id: campaignId,
        ...(other.character_id !== undefined ? { character_id: other.character_id } : {}),
        ...(other.advantage && other.advantage !== 'none' ? { advantage: other.advantage } : {}),
        roll_type: mine.args.roll_type,
        roller: 'dm',
        hidden: behindScreen(args),
        ...(other.reroll_ones ? { reroll_ones: other.reroll_ones } : {}),
      });

  // The character's side of a contest pays for what it rolled with, exactly as a plain check does.
  if (ours && mine.spent.length) {
    spendComposed(db, campaignId, requirePc(db, campaignId, args.character_id), mine.spent);
  }

  const winner =
    mine.autoFail && other.autoFail
      ? 'tie'
      : mine.autoFail
        ? 'opponent'
        : other.autoFail
          ? 'character'
          : ours!.total === theirs!.total
            ? 'tie'
            : ours!.total > theirs!.total
              ? 'character'
              : 'opponent';
  const rulesApplied = [
    ...mine.notes,
    ...(other.notes ?? []),
    ...(theirs?.rerolled
      ? [`${other.name} (${theirs.rerolled.trait}): natural 1 rerolled to ${theirs.rerolled.to}, for ${theirs.total}.`]
      : []),
  ];
  return reply(db, campaignId, {
    contest: {
      character: { name: mine.modifier.name, total: ours?.total ?? null, roll: ours?.output ?? `auto-fail: ${mine.autoFail}` },
      opponent: {
        name: other.name,
        bonus: other.bonus,
        from: other.from,
        total: theirs?.total ?? null,
        roll: theirs?.output ?? `auto-fail: ${other.autoFail}`,
        ...(other.advantage && other.advantage !== 'none' ? { advantage: other.advantage } : {}),
      },
      winner,
      ...(mine.autoFail ? { auto_fail: mine.autoFail } : {}),
      ...(other.autoFail ? { opponent_auto_fail: other.autoFail } : {}),
      ...(winner === 'tie' ? { tie: TIE_STANDS } : {}),
    },
    ...mine.fields,
    ...(rulesApplied.length ? { rules_applied: rulesApplied } : {}),
  });
}

/** 2024 group check: everyone rolls, and the group succeeds when at least half of them do. */
async function groupCheck(db: Db, args: ToolArgs): Promise<CallToolResult> {
  const campaignId = requireCampaign(args, 'A group check');
  const ids = args.group!;
  const target = targetOf(args);
  if (!namesATest(target)) {
    throw new Error(`A group check needs skill (${SKILL_KEYS.join(', ')}) or ability (${ABILITY_KEYS.join(', ')}). Pass one of them.`);
  }
  if (args.dc === undefined) throw new Error('A group check needs the dc every member rolls against. Pass dc.');

  const members: Array<Record<string, unknown>> = [];
  for (const id of ids) {
    const composed = composeFromSheet(db, args, target, id);
    // A condition that makes the save fail outright: the member is counted down without a die.
    if (composed.autoFail) {
      members.push({
        character_id: id,
        name: composed.modifier.name,
        total: null,
        outcome: 'failure',
        auto_fail: composed.autoFail,
        modifier_from_sheet: signed(composed.modifier.total_modifier),
        modifier: breakdown(composed.modifier),
      });
      continue;
    }
    const row = db.prepare('SELECT is_pc FROM character WHERE id = ? AND campaign_id = ?').get(id, campaignId) as
      | { is_pc: number }
      | undefined;
    // Only the player character's own die is theirs to click; the server rolls the rest of the party.
    const roller = row?.is_pc === 1 ? (args.roller ?? 'player') : 'dm';
    const rolled = await rollForTool(db, {
      expr: composed.args.expr!,
      purpose: `${args.purpose} (${composed.modifier.name})`,
      campaign_id: campaignId,
      character_id: id,
      advantage: composed.args.advantage,
      roll_type: composed.args.roll_type,
      dc: args.dc,
      roller,
      hidden: behindScreen(args, args.roller ?? 'player'),
      ...(composed.args.reroll_ones ? { reroll_ones: composed.args.reroll_ones } : {}),
    });
    if (composed.spent.length) spendComposed(db, campaignId, id, composed.spent);
    members.push({
      character_id: id,
      name: composed.modifier.name,
      total: rolled.total,
      outcome: rolled.outcome,
      modifier_from_sheet: signed(composed.modifier.total_modifier),
      modifier: breakdown(composed.modifier),
    });
  }

  const successes = members.filter((m) => m.outcome === 'success').length;
  const needed = Math.ceil(members.length / 2);
  const answer = reply(db, campaignId, {
    group_check: {
      dc: args.dc,
      members,
      successes,
      needed,
      succeeded: successes >= needed,
      rule: 'A group check succeeds when at least half the group succeeds.',
    },
  });
  return withCues(answer, rollCues(db, campaignId, args.dc, true, successes >= needed ? 'success' : 'failure'));
}

export function registerDiceTools(server: McpServer, db: Db): void {
  server.registerTool(
    'roll',
    {
      title: 'Roll dice',
      description:
        'The only legitimate source of a die result: never invent, guess or adjust a number, or narrate one you did not get here. Pass roller "player" for every check, attack and save by the player character or a companion, so the player rolls their own; keep "dm" for monsters and random determinations, behind your screen unless you pass public: true. Pass the DC you set; the server returns the outcome word. For a check or save, name skill, ability or save and the server composes the modifier from the sheet, ignoring any in expr. An attack roll takes roll_type "attack" with the target AC as dc; damage takes roll_type "damage" with its dice in expr. Pass campaign_id whenever a campaign is loaded, so it is logged.',
      inputSchema: z.object({
        expr: z
          .string()
          .min(1)
          .optional()
          .describe(
            'Dice, e.g. "1d20+5", "4d6kh3"; not needed when skill, ability or save is named.',
          ),
        purpose: z.string().min(1).describe('E.g. "Stealth check"; never the DC or number needed.'),
        dc: z.number().int().optional().describe('Omit for damage and free rolls.'),
        campaign_id: CAMPAIGN_ID.optional(),
        advantage: z.enum(['none', 'advantage', 'disadvantage']).optional(),
        roll_type: z
          .enum(['attack', 'check', 'save', 'damage', 'other'])
          .optional()
          .describe('Only "attack" crits on 20 / misses on 1. Inferred from skill/ability/save.'),
        roller: z
          .enum(['player', 'dm'])
          .optional()
          .describe('"player" waits for their click (or times out); default "dm".'),
        public: z.boolean().optional(),
        character_id: CHARACTER_ID,
        skill: z.string().optional().describe('Skill name, e.g. "sleight_of_hand".'),
        save: ABILITY.optional().describe('Saving throw ability, e.g. "dex".'),
        against: z.array(z.string()).optional().describe('With save: conditions avoided/ended, e.g. charmed.'),
        ability: ABILITY.optional().describe('Raw ability check, e.g. "str".'),
        sense: SENSE.optional().describe('Sense used: Blinded auto-fails sight; Deafened auto-fails hearing.'),
        passive: z
          .boolean()
          .optional()
          .describe('Passive check (10 + mod, +/-5 Adv/Disadv); needs skill or ability, no roll.'),
        contest: z
          .object({
            opponent: z
              .object({
                character_id: z.number().int().optional().describe('Character id; sheet is read.'),
                creature: z.string().optional().describe('SRD creature name.'),
                bonus: z.number().int().optional().describe('Flat bonus.'),
                name: z.string().optional().describe('Name with bonus.'),
                skill: z.string().optional().describe('Opponent skill if different.'),
                ability: ABILITY.optional().describe('Opponent ability if different.'),
                sense: SENSE.optional().describe('Opponent sense (sight/hearing).'),
              })
              .describe('One of character_id, creature or bonus.'),
            skill: z.string().optional().describe("Character's skill; default top-level."),
            ability: ABILITY.optional().describe("Character's ability."),
            save: ABILITY.optional().describe("Character's save."),
          })
          .optional()
          .describe('Opposed roll; higher wins, tie changes nothing.'),
        group: z
          .array(z.number().int())
          .min(2)
          .optional()
          .describe('Character ids for group check; needs skill/ability and dc; half+ pass.'),
        tool: z
          .string()
          .optional()
          .describe('Tool, e.g. "Thieves\' Tools": adds prof or Advantage with proficient skill.'),
        language: z
          .string()
          .optional()
          .describe('Required language; unknown means no roll.'),
        bardic_inspiration: z
          .boolean()
          .optional()
          .describe('Spend held Bardic Inspiration die (needs dc; Peerless Skill refunds miss).'),
        dark_ones_luck: z
          .boolean()
          .optional()
          .describe("Dark One's Own Luck: +1d10 to check/save on failure (needs dc)."),
        tactical_mind: z.boolean().optional().describe('Tactical Mind: +1d10 to a failed check; needs dc; Second Wind spent only on success.'),
        boosts: z
          .array(z.string())
          .optional()
          .describe('Homebrew boost ids from boosts_available (companions/DM; players click in UI).'),
      }),
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    },
    async (args) => {
      if (args.language && args.campaign_id !== undefined) {
        assertKnowsLanguage(db, args.campaign_id, args.character_id, args.language);
      }
      if (args.against?.length) args.against = savedAgainst(args as ToolArgs);
      if (args.group) return groupCheck(db, args as ToolArgs);
      if (args.contest) return contestRoll(db, args as ToolArgs);
      if (args.passive) return passiveCheck(db, args as ToolArgs);

      const target = targetOf(args as ToolArgs);
      refusePlayersOwnBoosts(db, args as ToolArgs);
      // A named skill, ability or save is the server's to resolve; the exhaustion penalty is in it already.
      const composed = namesATest(target) ? composeFromSheet(db, args as ToolArgs, target) : null;
      // Tactical Mind is refused before any die: the wrong roll, no feature, or no Second Wind left.
      tacticalMindLeft(db, composed?.args ?? (args as ToolArgs));
      // A condition that makes the save or check fail outright: no die is rolled, exactly as the combat path does.
      if (composed?.autoFail) {
        const testWord = composed.args.roll_type === 'save' ? 'save' : 'check';
        return reply(db, args.campaign_id ?? null, {
          purpose: args.purpose,
          roll_type: composed.args.roll_type,
          total: null,
          outcome: 'failure',
          auto_fail: composed.autoFail,
          // No die is rolled and nothing is spent, so the reply must not claim a boost or a rationed
          // clause was used: those notes describe a roll that never happened.
          rules_applied: [`${composed.autoFail}: the ${testWord} fails automatically.`],
        });
      }
      // Raw-expression ability check with a required sense: Blinded auto-fails sight, Deafened auto-fails hearing.
      if (
        !composed &&
        args.sense &&
        args.campaign_id !== undefined &&
        (args.character_id !== undefined || args.roller === 'player') &&
        args.roll_type !== 'save' &&
        args.roll_type !== 'attack' &&
        args.roll_type !== 'damage'
      ) {
        const charId = args.character_id ?? (pcRow(db, args.campaign_id)?.id as number | undefined);
        if (charId !== undefined) {
          const row = db
            .prepare('SELECT name, conditions_json FROM character WHERE id = ? AND campaign_id = ?')
            .get(charId, args.campaign_id) as { name: string; conditions_json: string | null } | undefined;
          const conds = row?.conditions_json ? (JSON.parse(row.conditions_json) as string[]) : [];
          const failed = autoFailSenseBy(conds, args.sense);
          if (row && failed) {
            const reason = `${row.name} is ${failed} (check requires ${args.sense})`;
            return reply(db, args.campaign_id, {
              purpose: args.purpose,
              roll_type: args.roll_type ?? 'check',
              total: null,
              outcome: 'failure',
              auto_fail: reason,
              rules_applied: [`${reason}: the check fails automatically.`],
            });
          }
        }
      }
      const base = composed?.args ?? (args as ToolArgs);
      if (!base.expr) {
        throw new Error('Pass expr with the dice to roll, or name the skill, ability or save for the server to compose.');
      }
      const withTool = applyToolProficiency(db, base);
      // One net for the whole roll: the sheet's sources and the tool's own cancel each other as the rules say.
      const advantageSources = [
        ...(composed?.advantageSources ?? [base.advantage ?? 'none']),
        ...(withTool.advantage ? [withTool.advantage] : []),
      ];
      const advantage = netAdvantage(advantageSources);
      const netted = { ...withTool.args, advantage };
      const tired = composed ? { args: netted, note: null } : applyExhaustion(db, netted);
      const rules = [...(composed?.notes ?? []), withTool.note, tired.note].filter((line): line is string =>
        Boolean(line),
      );
      // The whole source list rides along, so a card boost re-nets it rather than folding into one enum.
      const result = await rollForTool(db, {
        ...tired.args,
        expr: tired.args.expr!,
        advantage_sources: advantageSources,
        hidden: behindScreen(tired.args),
      });
      if (result.rerolled) {
        rules.push(`${result.rerolled.trait}: the natural 1 is rerolled and the d20 now reads ${result.rerolled.to}, for ${result.total}.`);
      }
      // The use is spent once the roll stands, never at the declaration.
      if (composed?.spent.length) {
        spendComposed(db, args.campaign_id!, requirePc(db, args.campaign_id!, args.character_id), composed.spent);
      }
      // A Bardic Inspiration die, Dark One's Own Luck or Tactical Mind declared on this test, added after it is seen.
      const addOn = await addOnDie(db, tired.args, result);
      if (addOn) rules.push(addOn.note);
      const outcome = addOn && args.dc !== undefined ? (addOn.total >= args.dc ? 'success' : 'failure') : result.outcome;
      const answer = reply(db, args.campaign_id ?? null, {
        ...(result as unknown as Record<string, unknown>),
        ...(addOn
          ? {
              total: addOn.total,
              ...(args.dc === undefined ? {} : { outcome }),
              feature_die: { spent: addOn.spent, note: addOn.note },
            }
          : {}),
        ...(composed?.fields ?? {}),
        ...(rules.length ? { rules_applied: rules } : {}),
      });
      // Spending inspiration is a rule, not a dial: the DM is told about it.
      const note = result.inspired
        ? `Heroic Inspiration spent (rerolled ${result.inspired.from} → ${result.inspired.to}).`
        : (rules.join(' ') || playerRollReminder(db, args));
      if (note) {
        const body = answer.content[0] as { type: 'text'; text: string };
        body.text = `${body.text}\n\n${note}`;
      }
      return withCues(answer, rollCues(db, args.campaign_id, args.dc, tired.args.roll_type === 'check', outcome));
    },
  );
}
