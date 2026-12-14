// The registry of every class feature, and the hook points the engine asks it through.
import type { StatBlockAction } from '../../srd/data.js';
import { featureIndexesOf } from '../../srd/lookup.js';
import { distanceBetween } from '../grid.js';
import { compileHomebrew } from '../homebrew.js';
import type { CombatSheet, SheetFeature } from '../sheet.js';
import { SPECIES_TRAITS, speciesTraitsHeld } from '../species-traits.js';
import type { Combatant } from '../state.js';
import {
  type ResourcePeriod,
  type CunningStrikeOption,
  CUNNING_STRIKE_COST,
  DEVIOUS_STRIKES,
  type D20Stance,
  type FeatureAction,
  type AttackAsk,
  type HitAsk,
  type SaveAsk,
  type CheckAsk,
  type DamageTakenAsk,
  type DefenceAsk,
  type RollSource,
  type HitRider,
  type CastAsk,
  type CastModifier,
  type SpellDamageAsk,
  type HealAsk,
  type HealRider,
  type SaveSucceededAsk,
  type DamageMitigation,
  type KillAsk,
  type ReactionOffer,
  type FeatureOutcome,
  type FeaturePassive,
  type FeatureHandler,
  actionsOf,
} from './types.js';
import {
  resourceRow,
  resourceMax,
  type ResourceState,
  mod,
  featureDc,
  wearingArmor,
  sneakAttackWeapon,
  AURA_FT,
  INCAPACITATING,
  allyBeside,
  TEN_MINUTES_ROUNDS,
  isWildShaped,
  innateSorcery,
  isRaging,
  spentOf,
  heldBoon,
} from './shared.js';
import { BARBARIAN } from './barbarian.js';
import { FIGHTER } from './fighter.js';
import { ROGUE } from './rogue.js';
import { MONK } from './monk.js';
import { RESTORING_TOUCH, PALADIN } from './paladin.js';
import { RANGER } from './ranger.js';
import { BARD } from './bard.js';
import { CLERIC } from './cleric.js';
import { DRUID } from './druid.js';
import { SORCERER } from './sorcerer.js';
import { WARLOCK } from './warlock.js';
import { WIZARD } from './wizard.js';

/** Every class feature the engine knows, keyed by its SRD index. */
export const FEATURES: Record<string, FeatureHandler> = Object.fromEntries(
  [...BARBARIAN, ...FIGHTER, ...ROGUE, ...MONK, ...PALADIN, ...RANGER, ...BARD, ...CLERIC, ...DRUID, ...SORCERER, ...WARLOCK, ...WIZARD].map(
    (handler) => [handler.index, handler],
  ),
);

// --- the pieces several handlers share ----------------------------------------

export interface HeldFeature {
  handler: FeatureHandler;
  feature: SheetFeature;
}

/** The registry entries this character actually holds, matched by name inside its own class or species. */
export function heldFeatures(sheet: CombatSheet): HeldFeature[] {
  const out: HeldFeature[] = [];
  // A class may give the same feature twice - Improved Brutal Strike at 13 and at 17 - and the sheet
  // carries a row for each grant, so the second row is matched to the second SRD index of that name.
  const seen = new Map<string, number>();
  for (const feature of sheet.features) {
    // A row the DM wrote runs its own clauses below, never the SRD handler that happens to share its name.
    if (feature.mechanics?.homebrew_id !== undefined || feature.clauses?.length) continue;
    const indexes = featureIndexesOf(feature.name, sheet.class_index);
    if (indexes.length === 0) continue;
    const already = seen.get(feature.name.toLowerCase()) ?? 0;
    seen.set(feature.name.toLowerCase(), already + 1);
    const handler = FEATURES[indexes[Math.min(already, indexes.length - 1)]!];
    if (handler && !out.some((held) => held.handler.index === handler.index)) out.push({ handler, feature });
  }
  // Level 19 puts no feature row on the sheet, only the Epic Boon feat; the class handler is held through it.
  const boon = heldBoon(sheet);
  if (boon && sheet.class_index) {
    const handler = FEATURES[`${sheet.class_index}-epic-boon`];
    const row = sheet.features.find((f) => f.name === boon);
    if (handler && row && !out.some((held) => held.handler.index === handler.index)) out.push({ handler, feature: row });
  }
  // The SRD species traits, by name on a species row.
  for (const { handler, feature } of speciesTraitsHeld(sheet.features)) {
    if (!out.some((held) => held.handler.index === handler.index)) out.push({ handler, feature });
  }
  // Everything the DM invented: its clauses compiled into a handler the registry asks like any other.
  for (const feature of sheet.features) {
    if (!feature.clauses?.length) continue;
    const handler = compileHomebrew(feature, sheet);
    if (handler && !out.some((held) => held.handler.index === handler.index)) out.push({ handler, feature });
  }
  return out;
}

/** Whether this sheet holds a feature, by its SRD index. */
export const hasFeature = (sheet: CombatSheet, index: string): boolean =>
  heldFeatures(sheet).some((held) => held.handler.index === index);

/** Whether the engine has a hook of its own here, however much of the feature its dm_applied note hands over. */
const hasEngineHook = (handler: FeatureHandler): boolean => Object.values(handler).some((value) => typeof value === 'function');

/** The held features the engine may act on: everything but the ones that are nothing but a note to the DM. */
export const liveFeatures = (sheet: CombatSheet): HeldFeature[] =>
  heldFeatures(sheet).filter((held) => !held.handler.dm_applied || hasEngineHook(held.handler));

/** The Fighting Style feat already carries its number on the sheet; this says so where it is read. */
export function fightingStylePassive(sheet: CombatSheet): FeaturePassive | null {
  const style = sheet.features.find((f) => f.mechanics?.fighting_style)?.mechanics;
  if (!style) return null;
  if (style.ac_bonus && wearingArmor(sheet)) {
    return { note: `Fighting Style (${style.fighting_style}): +${style.ac_bonus} AC while armoured.` };
  }
  if (style.ranged_attack_bonus) {
    return { note: `Fighting Style (${style.fighting_style}): +${style.ranged_attack_bonus} on ranged weapon attack rolls.` };
  }
  return { note: `Fighting Style: ${style.fighting_style}.` };
}

/** Sneak Attack: once a turn, on a Finesse or ranged hit, with Advantage or an ally crowding the target. */
export function sneakAttackRiders(ask: HitAsk): HitRider[] {
  if (ask.options.sneak_attack === false) return [];
  if (ask.actor.flags.sneak_attack_used) return [];
  if (!sneakAttackWeapon(ask.weapon)) return [];
  const dice = resourceMax(ask.sheet, 'sneak_attack_dice');
  if (dice <= 0) return [];
  const crowded = allyBeside(ask);
  const qualifies = ask.advantage === 'advantage' || (ask.advantage !== 'disadvantage' && crowded !== undefined);
  if (!qualifies) return [];
  const why = ask.advantage === 'advantage' ? 'with Advantage on the roll' : `with ${crowded!.name} crowding the target`;

  // Cunning Strike trades dice away before they are rolled, at the cost each effect lists.
  const chosen = hasFeature(ask.sheet, 'rogue-cunning-strike') ? (ask.options.cunning_strike ?? []) : [];
  const spent: CunningStrikeOption[] = [];
  let paid = 0;
  for (const effect of chosen.slice(0, cunningStrikeCount(ask.sheet))) {
    // Trip's prose holds to a Large or smaller target, so Huge and Gargantuan creatures never pay for it.
    if (effect === 'trip' && (ask.target.size === 'H' || ask.target.size === 'G')) continue;
    const cost = CUNNING_STRIKE_COST[effect];
    if (paid + cost > dice - 1) continue;
    spent.push(effect);
    paid += cost;
  }
  const left = dice - paid;
  const riders: HitRider[] = [
    {
      kind: 'damage',
      feature: 'Sneak Attack',
      dice: `${left}d6`,
      damage_type: ask.damage_type,
      note: `Sneak Attack ${why}: ${left}d6 extra${ask.damage_type ? ` ${ask.damage_type}` : ''} damage${
        paid ? `, ${paid}d6 traded for ${spent.join(' and ')}` : ''
      }.`,
    },
    {
      kind: 'stance',
      feature: 'Sneak Attack',
      on: 'self',
      flags: { sneak_attack_used: true },
      note: 'Sneak Attack is spent for this turn.',
    },
  ];
  const dc = featureDc(ask.sheet, 'dex');
  for (const effect of spent) {
    if (effect === 'poison') {
      riders.push({
        kind: 'save',
        feature: 'Cunning Strike',
        ability: 'con',
        dc,
        condition: 'poisoned',
        ends: 'minute',
        note: `Cunning Strike (Poison): CON save DC ${dc} or Poisoned for 1 minute. It needs a Poisoner's Kit on you.`,
      });
    }
    if (effect === 'trip') {
      riders.push({
        kind: 'save',
        feature: 'Cunning Strike',
        ability: 'dex',
        dc,
        condition: 'prone',
        ends: 'manual',
        note: `Cunning Strike (Trip): DEX save DC ${dc} or Prone; Large and smaller only.`,
      });
    }
    if (effect === 'withdraw') {
      // Steady Aim set the Speed to 0 for the rest of the turn, so half of it is nothing.
      riders.push({
        kind: 'move',
        feature: 'Cunning Strike',
        ft: ask.actor.flags.steadied ? 0 : Math.floor(ask.actor.speed / 2),
        no_opportunity_attacks: true,
        note: `Cunning Strike (Withdraw): half your Speed without provoking Opportunity Attacks${
          ask.actor.flags.steadied ? ', and Steady Aim has made that 0 this turn' : ''
        }.`,
      });
    }
    if (effect === 'stealth_attack') {
      riders.push({
        kind: 'stance',
        feature: 'Supreme Sneak',
        on: 'self',
        flags: { supreme_sneak: true },
        note: 'Supreme Sneak (Stealth Attack, 1d6): this attack does not end the Hide; ending the turn without Three-Quarters or Total Cover from every enemy does.',
      });
    }
    if (effect === 'daze') {
      riders.push({
        kind: 'save_turn_limit',
        feature: 'Devious Strikes',
        ability: 'con',
        dc,
        limit: 'Daze',
        note: `Devious Strikes (Daze, 2d6): CON save DC ${dc} or on its next turn it can only move, take an action or take a Bonus Action.`,
      });
    }
    if (effect === 'obscure') {
      riders.push({
        kind: 'save',
        feature: 'Devious Strikes',
        ability: 'dex',
        dc,
        condition: 'blinded',
        ends: 'end_of_its_next_turn',
        note: `Devious Strikes (Obscure, 3d6): DEX save DC ${dc} or Blinded until the end of its next turn.`,
      });
    }
    if (effect === 'knock_out') {
      riders.push({
        kind: 'save',
        feature: 'Devious Strikes',
        ability: 'con',
        dc,
        condition: 'unconscious',
        ends: 'minute',
        note: `Devious Strikes (Knock Out, 6d6): CON save DC ${dc} or Unconscious for a minute, repeating the save at the end of each of its turns. Any damage ends it too, which is yours to call.`,
      });
    }
  }
  return riders;
}

/** How many Cunning Strike effects may ride on one Sneak Attack: one, and two from level 11. */
export const cunningStrikeCount = (sheet: CombatSheet): number =>
  hasFeature(sheet, 'rogue-improved-cunning-strike') ? 2 : 1;

/** The Cunning Strike effects this Rogue may name, with what each costs in Sneak Attack dice. */
export function cunningStrikeOptions(sheet: CombatSheet): CunningStrikeOption[] {
  const base: CunningStrikeOption[] = ['poison', 'trip', 'withdraw'];
  if (hasFeature(sheet, 'thief-supreme-sneak')) base.push('stealth_attack');
  return hasFeature(sheet, 'rogue-devious-strikes') ? [...base, ...DEVIOUS_STRIKES] : base;
}

/**
 * What is left of a spendable resource, with the handler's own maximum when the table has no column.
 * A caller that names the resource reads that one: a feature counting several has no single `resource`
 * of its own, so falling back to the first action would read the second's uses off the first's key.
 */
export function resourceState(sheet: CombatSheet, handler: FeatureHandler, resource?: string): ResourceState | null {
  const key = resource ?? handler.resource?.key ?? actionsOf(handler, sheet)[0]?.cost?.resource;
  if (!key) return null;
  const row = resourceRow(sheet, key);
  const max = resource
    ? (resourceSpec(sheet, key)?.max ?? row?.mechanics?.max ?? 0)
    : handler.resource
      ? handler.resource.max(sheet)
      : (row?.mechanics?.max ?? 0);
  const used = row?.mechanics?.used ?? 0;
  return { resource: key, max, used, left: Math.max(0, max - used) };
}

/** Aura of Protection reaches 10 ft, and 30 once Aura Expansion has widened it. */
export const auraFt = (sheet: CombatSheet): number => (hasFeature(sheet, 'paladin-aura-expansion') ? 30 : AURA_FT);

/** What is left of a resource on this sheet, by its key - the handler's own maximum included. */
export const leftOf = (sheet: CombatSheet, key: string): number => {
  const row = resourceRow(sheet, key);
  const max = resourceSpec(sheet, key)?.max ?? row?.mechanics?.max ?? 0;
  return Math.max(0, max - (row?.mechanics?.used ?? 0));
};

// --- what the engine asks the registry ----------------------------------------

/** Every feature action this character has, with the uses it has left. */
export function featureActions(
  sheet: CombatSheet,
): Array<{ handler: FeatureHandler; action: FeatureAction; left: number | null }> {
  const out: Array<{ handler: FeatureHandler; action: FeatureAction; left: number | null }> = [];
  for (const { handler } of liveFeatures(sheet)) {
    for (const action of actionsOf(handler, sheet)) {
      const state = action.cost ? resourceState(sheet, handler, action.cost.resource) : null;
      out.push({ handler, action, left: state ? state.left : null });
    }
  }
  return out;
}

/** How a resource is labelled, capped and refilled, for the helper that spends it. */
export function resourceSpec(
  sheet: CombatSheet,
  key: string,
): { label: string; max: number; per: ResourcePeriod } | null {
  for (const { handler } of liveFeatures(sheet)) {
    if (handler.resource?.key === key) {
      return { label: handler.resource.label, max: handler.resource.max(sheet), per: handler.resource.per };
    }
    // A feature that counts several resources at once: one Mystic Arcanum of each spell level.
    const many = handler.resources?.(sheet).find((entry) => entry.key === key);
    if (many) return { label: many.label, max: many.max, per: many.per };
  }
  const row = resourceRow(sheet, key);
  if (!row?.mechanics) return null;
  return { label: row.name, max: row.mechanics.max ?? 0, per: row.mechanics.per ?? 'long' };
}

/** The options a feature action carries in its id, e.g. cunning_action_dash. */
const ACTION_OPTIONS: Record<string, string[]> = {
  cunning_action: ['dash', 'disengage', 'hide'],
  lay_on_hands: ['poison', ...RESTORING_TOUCH],
  patient_defense: ['focus'],
  step_of_the_wind: ['focus'],
  fleet_step: ['focus'],
  divine_spark: ['heal', 'radiant', 'necrotic'],
  breath_weapon: ['cone', 'line'],
};

/** The handler behind a use_action id, for the character that holds it. */
export function findFeatureAction(
  sheet: CombatSheet,
  id: string,
): { handler: FeatureHandler; action: FeatureAction; option?: string } | null {
  const wanted = id.trim().toLowerCase().replace(/[\s-]+/g, '_');
  for (const entry of featureActions(sheet)) {
    if (entry.action.id === wanted) return { handler: entry.handler, action: entry.action };
    if (!wanted.startsWith(`${entry.action.id}_`)) continue;
    const option = wanted.slice(entry.action.id.length + 1);
    if ((ACTION_OPTIONS[entry.action.id] ?? []).includes(option)) {
      return { handler: entry.handler, action: entry.action, option };
    }
  }
  return null;
}

/** Every feature action id this character could name, for an error that teaches. */
export const featureActionIds = (sheet: CombatSheet): string[] =>
  featureActions(sheet).flatMap((entry) => {
    const options = ACTION_OPTIONS[entry.action.id];
    return options ? [entry.action.id, ...options.map((option) => `${entry.action.id}_${option}`)] : [entry.action.id];
  });

/** A sheet with nothing on it, for asking every handler what its action is called. */
const BLANK_SHEET = {
  level: 1,
  features: [],
  inventory: [],
  abilities: {},
  skills: {},
  conditions: [],
  proficiency_bonus: 2,
  spells: { cantrips: [], known: [], prepared: [], save_dc: null },
} as unknown as CombatSheet;

/** Every action id the registry knows, for refusing one the character has no feature for. */
let knownActionIds: string[] | null = null;
export function allFeatureActionIds(): string[] {
  if (knownActionIds) return knownActionIds;
  knownActionIds = [
    ...new Set(
      [...Object.values(FEATURES), ...Object.values(SPECIES_TRAITS)].flatMap((handler) =>
        actionsOf(handler, BLANK_SHEET).flatMap(({ id }) => {
          const options = ACTION_OPTIONS[id];
          return options ? [id, ...options.map((option) => `${id}_${option}`)] : [id];
        }),
      ),
    ),
  ];
  return knownActionIds;
}

/** The lowest natural d20 that is a critical hit here: 20, or 19 with Improved Critical. */
export function critRangeOf(sheet: CombatSheet): number {
  let lowest = 20;
  for (const { handler } of liveFeatures(sheet)) {
    const range = handler.critRange?.(sheet);
    if (range !== undefined && range < lowest) lowest = range;
  }
  return lowest;
}

/** Sacred Weapon: what one use of Channel Divinity puts on the melee weapon it blesses, for 10 minutes. */
export const sacredWeaponBlessing = (
  sheet: CombatSheet,
  weapon: string,
): { weapon: string; bonus: number; rounds_left: number } => ({
  weapon,
  bonus: Math.max(1, mod(sheet, 'cha')),
  rounds_left: TEN_MINUTES_ROUNDS,
});

/** The flat bonus a feature puts on an attack roll: Sacred Weapon, and nothing else yet. */
export function attackBonusOf(sheet: CombatSheet, actor: Combatant, action: StatBlockAction, melee: boolean): number {
  const blessed = actor.flags.sacred_weapon;
  if (!blessed || !melee || !hasFeature(sheet, 'devotion-sacred-weapon')) return 0;
  if (blessed.weapon !== 'the weapon in hand' && !action.name.toLowerCase().includes(blessed.weapon.toLowerCase())) return 0;
  return blessed.bonus;
}

type Ask<T> = Omit<T, 'feature' | 'sheet'>;

/** Advantage and disadvantage the holder's own features put on one attack roll. */
export function attackSources(sheet: CombatSheet, ask: Ask<AttackAsk>): RollSource[] {
  const out: RollSource[] = [];
  for (const { handler, feature } of liveFeatures(sheet)) {
    for (const source of handler.beforeAttack?.({ ...ask, sheet, feature }) ?? []) {
      // A source that moves no d20 still names itself in the fight log: Sacred Weapon's flat bonus does.
      if (source.advantage !== 'none' || source.note) out.push(source);
    }
  }
  return out;
}

/** What the target's own features do to an attack roll made against it, by that attacker. */
export function defenceSources(sheet: CombatSheet, actor: Combatant, against: Omit<Ask<DefenceAsk>, 'actor'> = {}): RollSource[] {
  const out: RollSource[] = [];
  for (const { handler, feature } of liveFeatures(sheet)) {
    out.push(...(handler.againstMe?.({ ...against, sheet, actor, feature }) ?? []));
  }
  return out;
}

/** Defensive Tactics: the option this Hunter chose, Escape the Horde when none was stored, or null without the feature. */
export function defensiveTactic(sheet: CombatSheet): 'Escape the Horde' | 'Multiattack Defense' | null {
  const held = heldFeatures(sheet).find((one) => one.handler.index === 'hunter-defensive-tactics');
  if (!held) return null;
  return /multiattack/i.test((held.feature.mechanics?.options ?? [])[0] ?? '') ? 'Multiattack Defense' : 'Escape the Horde';
}

/** What a creature has done itself on its own turn so far: the facts a turn limit and Superior Defense read. */
export function turnDone(actor: Combatant): { move: boolean; action: boolean; bonus: boolean; attack: boolean } {
  const done = actor.flags.turn_done ?? [];
  return {
    move: done.includes('move') || actor.flags.moved_this_turn === true,
    action: done.includes('action') || actor.action_used,
    bonus: done.includes('bonus') || actor.bonus_used,
    attack: actor.flags.attack_rolled_this_turn === true,
  };
}

export function saveSources(sheet: CombatSheet, ask: Ask<SaveAsk>): RollSource[] {
  const out: RollSource[] = [];
  for (const { handler, feature } of liveFeatures(sheet)) {
    out.push(...(handler.beforeSave?.({ ...ask, sheet, feature }) ?? []));
  }
  return out;
}

export function checkSources(sheet: CombatSheet, ask: Ask<CheckAsk>): RollSource[] {
  const out: RollSource[] = [];
  for (const { handler, feature } of liveFeatures(sheet)) {
    out.push(...(handler.beforeCheck?.({ ...ask, sheet, feature }) ?? []));
  }
  return out;
}

/** A stance no one declared: the reroll a homebrew clause arms on every roll it fits. */
export function autoD20Stance(sheet: CombatSheet, kind: 'attack' | 'check' | 'save'): D20Stance | null {
  for (const { handler } of liveFeatures(sheet)) {
    const stance = handler.autoStance?.(sheet, kind);
    if (stance) return stance;
  }
  return null;
}

/** The trait that rerolls a natural 1 on this D20 Test, by the name the log gives it: Halfling Luck. */
export function naturalOneReroll(sheet: CombatSheet, kind: 'attack' | 'check' | 'save'): string | null {
  for (const { handler } of liveFeatures(sheet)) {
    const label = handler.naturalOne?.(sheet, kind);
    if (label) return label;
  }
  return null;
}

/** The flat bonuses a feature puts on one ability check: Jack of All Trades, Thaumaturge, Magician. */
export function checkBonuses(sheet: CombatSheet, ask: Ask<CheckAsk>): Array<{ bonus: number; note: string }> {
  const out: Array<{ bonus: number; note: string }> = [];
  for (const { handler, feature } of liveFeatures(sheet)) {
    const bonus = handler.checkBonus?.({ ...ask, sheet, feature });
    if (bonus && bonus.bonus !== 0) out.push(bonus);
  }
  return out;
}

/** Everything the caster's features do to a casting before it happens. */
export function castModifiers(sheet: CombatSheet, ask: Ask<CastAsk>): CastModifier[] {
  const out: CastModifier[] = [];
  for (const { handler, feature } of liveFeatures(sheet)) {
    out.push(...(handler.beforeCast?.({ ...ask, sheet, feature }) ?? []));
  }
  return out;
}

/** What the caster's features add to the damage of one spell, per target. */
export function spellDamageRiders(sheet: CombatSheet, ask: Ask<SpellDamageAsk>): HitRider[] {
  const out: HitRider[] = [];
  for (const { handler, feature } of liveFeatures(sheet)) {
    out.push(...(handler.onSpellDamage?.({ ...ask, sheet, feature }) ?? []));
  }
  return out;
}

/** What the caster's features add to the hit points one spell restores. */
export function healRiders(sheet: CombatSheet, ask: Ask<HealAsk>): HealRider[] {
  const out: HealRider[] = [];
  for (const { handler, feature } of liveFeatures(sheet)) {
    out.push(...(handler.onHeal?.({ ...ask, sheet, feature }) ?? []));
  }
  return out;
}

/** What a creature that saved against this caster's spell takes anyway: Potent Cantrip. */
export function saveMitigation(sheet: CombatSheet, ask: Ask<SaveSucceededAsk>): DamageMitigation | null {
  for (const { handler, feature } of liveFeatures(sheet)) {
    const taken = handler.onSaveSucceeded?.({ ...ask, sheet, feature });
    if (taken) return taken;
  }
  return null;
}

export function saveSucceededOutcomes(sheet: CombatSheet, ask: Ask<SaveSucceededAsk>): FeatureOutcome[] {
  const out: FeatureOutcome[] = [];
  for (const { handler, feature } of liveFeatures(sheet)) {
    const outcome = handler.onSaveSucceededOutcome?.({ ...ask, sheet, feature });
    if (outcome) out.push({ feature: handler.name, ...outcome });
  }
  return out;
}

/** What dropping a creature to 0 hit points hands the features of whoever is standing nearby. */
export function killOutcomes(sheet: CombatSheet, ask: Ask<KillAsk>): FeatureOutcome[] {
  const out: FeatureOutcome[] = [];
  for (const { handler, feature } of liveFeatures(sheet)) {
    const outcome = handler.onKill?.({ ...ask, sheet, feature });
    if (outcome) out.push({ feature: handler.name, ...outcome });
  }
  return out;
}

/** The damage types a running feature resists, off the passive hook: Elemental Affinity and its like. */
export function featureResistances(sheet: CombatSheet): string[] {
  const out: string[] = [];
  for (const { handler } of liveFeatures(sheet)) {
    for (const type of handler.passive?.(sheet)?.resistances ?? []) {
      if (!out.includes(type)) out.push(type);
    }
  }
  return out;
}

/** The conditions a feature keeps off its holder, off the passive hook: Nature's Ward and its like. */
export function featureConditionImmunities(sheet: CombatSheet): string[] {
  const out: string[] = [];
  for (const { handler } of liveFeatures(sheet)) {
    // A Rage's immunities only exist while it runs, and ragingConditionImmunities owns those.
    if (handler.index === 'berserker-mindless-rage') continue;
    for (const condition of handler.passive?.(sheet)?.condition_immunities ?? []) {
      if (!out.includes(condition)) out.push(condition);
    }
  }
  return out;
}

/** Everything the holder's features add to a hit, in registry order. */
export function hitRiders(sheet: CombatSheet, ask: Ask<HitAsk>): HitRider[] {
  const out: HitRider[] = [];
  for (const { handler, feature } of liveFeatures(sheet)) {
    out.push(...(handler.onHit?.({ ...ask, sheet, feature }) ?? []));
  }
  return out;
}

/** What a miss still leaves behind; nothing martial uses it yet, and R4b will. */
export function missRiders(sheet: CombatSheet, ask: Ask<HitAsk>): HitRider[] {
  const out: HitRider[] = [];
  for (const { handler, feature } of liveFeatures(sheet)) {
    out.push(...(handler.onMiss?.({ ...ask, sheet, feature }) ?? []));
  }
  return out;
}

/** The reactions a hit on this character offers, for reactions_available in the attack result. */
export function reactionOffers(sheet: CombatSheet, ask: Ask<DamageTakenAsk>): ReactionOffer[] {
  const out: ReactionOffer[] = [];
  for (const { handler, feature } of liveFeatures(sheet)) {
    const offer = handler.onDamageTaken?.({ ...ask, sheet, feature });
    if (offer) out.push(offer);
  }
  return out;
}

export function damageTakenOutcomes(sheet: CombatSheet, ask: Ask<DamageTakenAsk>): FeatureOutcome[] {
  const out: FeatureOutcome[] = [];
  for (const { handler, feature } of liveFeatures(sheet)) {
    const outcome = handler.onDamageTakenOutcome?.({ ...ask, sheet, feature });
    if (outcome) out.push({ feature: handler.name, ...outcome });
  }
  return out;
}

/** What rolling Initiative hands this character back: Perfect Focus, Superior Inspiration, Archdruid. */
export function initiativeOutcomes(sheet: CombatSheet, actor: Combatant): FeatureOutcome[] {
  const out: FeatureOutcome[] = [];
  for (const { handler, feature } of liveFeatures(sheet)) {
    const outcome = handler.onInitiative?.({ sheet, actor, feature });
    if (outcome) out.push({ feature: handler.name, ...outcome });
  }
  return out;
}

/** Elusive: no attack roll against this character has Advantage while it is not Incapacitated. */
export const deniesAdvantage = (sheet: CombatSheet, actor: Combatant): boolean =>
  hasFeature(sheet, 'rogue-elusive') && !INCAPACITATING.some((c) => actor.conditions.includes(c));

/** The SRD damage types, for the features that resist all but one of them. */
const ALL_DAMAGE_TYPES = [
  'acid', 'bludgeoning', 'cold', 'fire', 'force', 'lightning', 'necrotic',
  'piercing', 'poison', 'psychic', 'radiant', 'slashing', 'thunder',
];

/** What a running feature makes this creature resist right now: Superior Defense, Hunter's Defense. */
export function flagResistances(sheet: CombatSheet, actor: Combatant): string[] {
  const out: string[] = [];
  if (actor.flags.superior_defense && hasFeature(sheet, 'monk-superior-defense')) {
    out.push(...ALL_DAMAGE_TYPES.filter((type) => type !== 'force'));
  }
  const resisting = actor.flags.resisting;
  if (resisting && hasFeature(sheet, 'hunter-superior-hunters-defense') && !out.includes(resisting.type)) {
    out.push(resisting.type);
  }
  return out;
}

/** Hunter's Mark: a d6, and a d10 once Foe Slayer has had its say. */
export const huntersMarkDie = (sheet: CombatSheet): number => (hasFeature(sheet, 'ranger-foe-slayer') ? 10 : 6);

/**
 * Persistent Rage: the expended Rages on offer when this Barbarian rolls Initiative, or 0 when there is
 * nothing to give back or the use a long rest is gone. The offer is never taken for them.
 */
export function persistentRageOffer(sheet: CombatSheet): number {
  if (!hasFeature(sheet, 'barbarian-persistent-rage') || leftOf(sheet, 'persistent_rage') <= 0) return 0;
  return spentOf(sheet, 'rage');
}

/** The resource row that tallies Relentless Rage's uses; the count resets on a short or a long rest. */
export const RELENTLESS_RAGE_USES = { resource: 'relentless_rage', label: 'Relentless Rage', per: 'short' as const };

/**
 * Relentless Rage: the DC of the save that keeps a raging Barbarian on their feet, 5 higher for each use
 * since the last rest - which is why the count lives on the sheet rather than on the fight.
 */
export const relentlessRageDc = (sheet: CombatSheet): number =>
  10 + 5 * (resourceRow(sheet, RELENTLESS_RAGE_USES.resource)?.mechanics?.used ?? 0);

/** Supreme Healing: every healing die counts as its highest face instead of being rolled. */
export const maximisesHealing = (sheet: CombatSheet): boolean => hasFeature(sheet, 'life-supreme-healing');

/** The turn-boundary upkeep of every feature this character holds. */
export function turnOutcomes(sheet: CombatSheet, actor: Combatant, when: 'start' | 'end'): FeatureOutcome[] {
  const out: FeatureOutcome[] = [];
  for (const { handler, feature } of liveFeatures(sheet)) {
    const outcome =
      when === 'start' ? handler.turnStart?.({ sheet, actor, feature }) : handler.turnEnd?.({ sheet, actor, feature });
    if (outcome) out.push({ feature: handler.name, ...outcome });
  }
  return out;
}

/** Rage's damage resistances, which only exist while the Rage is running. */
export function ragingResistances(sheet: CombatSheet, actor: Combatant): string[] {
  if (!isRaging(actor) || !hasFeature(sheet, 'barbarian-rage')) return [];
  return ['bludgeoning', 'piercing', 'slashing'];
}

/** The conditions a running Rage keeps off a Berserker. */
export function ragingConditionImmunities(sheet: CombatSheet, actor: Combatant): string[] {
  if (!isRaging(actor) || !hasFeature(sheet, 'berserker-mindless-rage')) return [];
  return ['charmed', 'frightened'];
}

/** One paladin's aura, as the engine hands it to the helpers below. */
export interface AuraSource {
  actor: Combatant;
  sheet: CombatSheet;
}

/** Aura of Protection: the best bonus a paladin within 10 ft lends to this creature's saving throws. */
export function auraSaveBonus(roller: Combatant, auras: AuraSource[]): { bonus: number; note: string } | null {
  let best: { bonus: number; note: string } | null = null;
  for (const aura of auras) {
    if (!hasFeature(aura.sheet, 'paladin-aura-of-protection')) continue;
    if (aura.actor.team !== roller.team) continue;
    if (INCAPACITATING.some((c) => aura.actor.conditions.includes(c))) continue;
    if (distanceBetween(aura.actor, roller) > auraFt(aura.sheet)) continue;
    const bonus = Math.max(1, mod(aura.sheet, 'cha'));
    if (!best || bonus > best.bonus) {
      best = { bonus, note: `Aura of Protection from ${aura.actor.name}: +${bonus}` };
    }
  }
  return best;
}

/** Aura of Devotion and Aura of Courage: the conditions an aura keeps off a creature standing inside it. */
export function auraConditionImmunities(target: Combatant, auras: AuraSource[]): string[] {
  const out: string[] = [];
  for (const aura of auras) {
    if (aura.actor.team !== target.team) continue;
    if (INCAPACITATING.some((c) => aura.actor.conditions.includes(c))) continue;
    if (distanceBetween(aura.actor, target) > auraFt(aura.sheet)) continue;
    if (hasFeature(aura.sheet, 'devotion-aura-of-devotion') && !out.includes('charmed')) out.push('charmed');
    if (hasFeature(aura.sheet, 'paladin-aura-of-courage') && !out.includes('frightened')) out.push('frightened');
  }
  return out;
}

/** Smite of Protection: the Half Cover a paladin's aura lends whoever stands in it after a Divine Smite. */
export function auraHalfCover(target: Combatant, auras: AuraSource[]): string | null {
  for (const aura of auras) {
    if (!aura.actor.flags.smite_protection || aura.actor.team !== target.team) continue;
    if (!hasFeature(aura.sheet, 'devotion-smite-of-protection')) continue;
    if (distanceBetween(aura.actor, target) > auraFt(aura.sheet)) continue;
    return `Smite of Protection: Half Cover inside ${aura.actor.name}'s aura`;
  }
  return null;
}

/** Holy Nimbus: the Radiant damage an enemy takes for starting its turn in the aura, and who deals it. */
export function holyNimbusDamage(target: Combatant, auras: AuraSource[]): { from: Combatant; amount: number } | null {
  for (const aura of auras) {
    if (!aura.actor.flags.holy_nimbus || aura.actor.team === target.team) continue;
    if (!hasFeature(aura.sheet, 'devotion-holy-nimbus')) continue;
    if (distanceBetween(aura.actor, target) > auraFt(aura.sheet)) continue;
    return { from: aura.actor, amount: Math.max(0, mod(aura.sheet, 'cha')) + aura.sheet.proficiency_bonus };
  }
  return null;
}

/** Evasion: a successful DEX save for half takes no damage at all, and a failed one takes half. */
export const hasEvasion = (sheet: CombatSheet): boolean =>
  (hasFeature(sheet, 'rogue-evasion') || hasFeature(sheet, 'monk-evasion')) &&
  !INCAPACITATING.some((c) => sheet.conditions.includes(c));

/** Reliable Talent: a d20 of 9 or lower counts as a 10 on a check the character is proficient in. */
export const hasReliableTalent = (sheet: CombatSheet): boolean => hasFeature(sheet, 'rogue-reliable-talent');

/** What the window shows beside the sheet: every class feature, its uses left and whether it is running. */
export interface ClassFeatureView {
  index: string;
  name: string;
  uses_left?: number;
  uses_max?: number;
  /** One line per limited clause when a feature counts several: label, what is left, its max and its rest. */
  clause_uses?: Array<{ label: string; left: number; max: number; per: string }>;
  active?: boolean;
  /** The stance this feature has armed and not yet spent, which outlives the turn it was declared on. */
  stance_mode?: D20Stance['mode'];
  dm_applied?: string;
}

export function classFeatures(sheet: CombatSheet, actor?: Combatant): ClassFeatureView[] {
  const stance = actor?.flags.d20_stance;
  // Species traits are not class features, so this view keeps showing only the class's own.
  return heldFeatures(sheet).filter(({ handler }) => !handler.species).map(({ handler }) => {
    const state = resourceState(sheet, handler);
    // A feature counting several resources reads one line for each; a single one keeps its own number.
    const resources = handler.resources?.(sheet) ?? [];
    const clause_uses =
      resources.length >= 2
        ? resources.map((entry) => {
            const entryState = resourceState(sheet, handler, entry.key);
            return { label: entry.label, left: entryState?.left ?? entry.max, max: entry.max, per: entry.per };
          })
        : undefined;
    // A declared Indomitable or Boon of Fate waits for the roll it was bought for, however many turns away.
    const armed =
      stance !== undefined &&
      (stance.feature.toLowerCase() === handler.name.toLowerCase() ||
        actionsOf(handler, sheet).some((action) => action.name.toLowerCase() === stance.feature.toLowerCase()));
    const active = armed
      ? true
      : handler.index === 'barbarian-rage' && actor
        ? isRaging(actor)
        : handler.index === 'devotion-sacred-weapon' && actor
          ? actor.flags.sacred_weapon !== undefined
          : handler.index === 'druid-wild-shape' && actor
            ? isWildShaped(actor)
            : handler.index === 'sorcerer-innate-sorcery' && actor
              ? innateSorcery(actor)
              : undefined;
    return {
      index: handler.index,
      name: handler.name,
      ...(clause_uses
        ? { clause_uses }
        : state && state.max > 0
          ? { uses_left: state.left, uses_max: state.max }
          : {}),
      ...(active === undefined ? {} : { active }),
      ...(armed ? { stance_mode: stance.mode } : {}),
      ...(handler.dm_applied ? { dm_applied: handler.dm_applied } : {}),
    };
  });
}
