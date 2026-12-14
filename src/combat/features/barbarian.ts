// The Barbarian features as engine mechanics; registry.ts files this array in FEATURES.
import type { Advantage } from '../../core/dice.js';
import type { Combatant } from '../state.js';
import type { CombatSheet } from '../sheet.js';
import type { HitRider, FeatureHandler } from './types.js';
import {
  resourceMax,
  mod,
  featureDc,
  wearingArmor,
  heavyArmor,
  FIVE_FT,
  INCAPACITATING,
  RAGE_ROUNDS,
  isRaging,
  brutalStrikeOptions,
  enemiesWithin,
  spentOf,
  epicBoon,
} from './shared.js';
import { leftOf, hasFeature } from './registry.js';

// --- Barbarian ----------------------------------------------------------------

export const BARBARIAN: FeatureHandler[] = [
  {
    index: 'barbarian-rage',
    name: 'Rage',
    class: 'barbarian',
    level: 1,
    action: (sheet) =>
      heavyArmor(sheet)
        ? null
        : {
            id: 'rage',
            kind: 'bonus_action',
            name: 'Rage',
            hint: `Resistance to bludgeoning, piercing and slashing, +${resourceMax(sheet, 'rage_damage')} damage on Strength attacks, Advantage on Strength checks and saves, and no spells or Concentration. It lasts until the end of your next turn and extends itself when, on your own turn, you attack an enemy, force an enemy to save or spend a bonus action on it.`,
            cost: { resource: 'rage', amount: 1 },
            targets: 'self',
          },
    resolve: (ask) => {
      const pounce = hasFeature(ask.sheet, 'barbarian-instinctive-pounce');
      // Mindless Rage: "If you're Charmed or Frightened when you enter your Rage, the condition ends on you."
      const shaken = hasFeature(ask.sheet, 'berserker-mindless-rage')
        ? ['charmed', 'frightened'].filter((c) => ask.actor.conditions.includes(c))
        : [];
      const notes = [
        ...(pounce ? ['Instinctive Pounce: half your Speed comes with the Rage.'] : []),
        ...(shaken.length ? [`Mindless Rage: the ${shaken.join(' and ')} condition ends as the Rage begins.`] : []),
      ];
      return {
        economy: 'bonus_action',
        spend: { resource: 'rage', amount: 1 },
        flags: { raging: { extended_round: ask.round, rounds_left: RAGE_ROUNDS } },
        text: `${ask.actor.name} rages: Resistance to bludgeoning, piercing and slashing damage, +${resourceMax(ask.sheet, 'rage_damage')} damage on Strength attacks, Advantage on Strength checks and saves, and no spellcasting or Concentration.`,
        // Instinctive Pounce, at level 7, rides on the very bonus action that starts the Rage.
        ...(pounce ? { movement_ft: Math.floor(ask.actor.speed / 2) } : {}),
        ...(shaken.length ? { remove_conditions: shaken } : {}),
        ...(notes.length ? { notes } : {}),
      };
    },
    passive: (sheet) => ({
      note: `Rage: Resistance to bludgeoning, piercing and slashing while it is running, and +${resourceMax(sheet, 'rage_damage')} damage on Strength attacks.`,
    }),
    beforeCheck: (ask) =>
      isRaging(ask.actor) && ask.ability === 'str' ? [{ advantage: 'advantage', note: `${ask.actor.name} is raging` }] : [],
    beforeSave: (ask) =>
      isRaging(ask.actor) && ask.ability === 'str' ? [{ advantage: 'advantage', note: `${ask.actor.name} is raging` }] : [],
    onHit: (ask) => {
      if (!isRaging(ask.actor) || ask.ability !== 'str') return [];
      const bonus = resourceMax(ask.sheet, 'rage_damage');
      if (bonus === 0) return [];
      return [
        {
          kind: 'damage',
          feature: 'Rage',
          dice: String(bonus),
          damage_type: ask.damage_type,
          note: `Rage Damage: +${bonus}${ask.damage_type ? ` ${ask.damage_type}` : ''} damage.`,
        },
      ];
    },
  },
  {
    index: 'barbarian-unarmored-defense',
    name: 'Unarmored Defense',
    class: 'barbarian',
    level: 1,
    passive: (sheet) =>
      wearingArmor(sheet)
        ? null
        : { note: `Unarmored Defense: 10 + DEX + CON (+${mod(sheet, 'con')} from CON) while you wear no armour.` },
  },
  {
    index: 'barbarian-danger-sense',
    name: 'Danger Sense',
    class: 'barbarian',
    level: 2,
    beforeSave: (ask) =>
      ask.ability === 'dex' && !INCAPACITATING.some((c) => ask.actor.conditions.includes(c))
        ? [{ advantage: 'advantage', note: 'Danger Sense' }]
        : [],
  },
  {
    index: 'barbarian-reckless-attack',
    name: 'Reckless Attack',
    class: 'barbarian',
    level: 2,
    beforeAttack: (ask) => {
      const reckless = ask.actor.flags.reckless === true || ask.options.reckless === true;
      if (!reckless || ask.ability !== 'str') return [];
      // A Brutal Strike swing forgoes this with every other Advantage; the attack takes them off and says so.
      return [{ advantage: 'advantage', note: 'Reckless Attack' }];
    },
    againstMe: (ask) =>
      ask.actor.flags.reckless ? [{ advantage: 'advantage', note: `${ask.actor.name} attacked recklessly` }] : [],
  },
  {
    index: 'barbarian-primal-knowledge',
    name: 'Primal Knowledge',
    class: 'barbarian',
    level: 3,
    // Applied where a check is rolled: rollCheck in a fight, and the roll tool while the Barbarian rages in one.
  },
  {
    index: 'berserker-frenzy',
    name: 'Frenzy',
    class: 'barbarian',
    level: 3,
    onHit: (ask) => {
      if (!isRaging(ask.actor) || !ask.actor.flags.reckless || ask.ability !== 'str') return [];
      if (ask.actor.flags.frenzy_used) return [];
      const dice = resourceMax(ask.sheet, 'rage_damage');
      if (dice <= 0) return [];
      return [
        {
          kind: 'damage',
          feature: 'Frenzy',
          dice: `${dice}d6`,
          damage_type: ask.damage_type,
          note: `Frenzy: ${dice}d6 extra${ask.damage_type ? ` ${ask.damage_type}` : ''} damage on the first target hit this turn.`,
        },
        { kind: 'stance', feature: 'Frenzy', on: 'self', flags: { frenzy_used: true }, note: 'Frenzy is spent for this turn.' },
      ];
    },
  },
  {
    index: 'barbarian-fast-movement',
    name: 'Fast Movement',
    class: 'barbarian',
    level: 5,
    passive: (sheet) => (heavyArmor(sheet) ? null : { note: 'Fast Movement: +10 ft out of heavy armour.' }),
  },
  {
    index: 'berserker-mindless-rage',
    name: 'Mindless Rage',
    class: 'barbarian',
    level: 6,
    passive: () => ({
      condition_immunities: ['charmed', 'frightened'],
      note: 'Mindless Rage: immune to Charmed and Frightened while the Rage is running.',
    }),
  },
  {
    index: 'barbarian-feral-instinct',
    name: 'Feral Instinct',
    class: 'barbarian',
    level: 7,
    beforeCheck: (ask) => (ask.initiative ? [{ advantage: 'advantage', note: 'Feral Instinct' }] : []),
  },
  {
    index: 'barbarian-instinctive-pounce',
    name: 'Instinctive Pounce',
    class: 'barbarian',
    level: 7,
    // Applied by Rage: the movement comes with the bonus action that starts it.
  },
  {
    index: 'barbarian-brutal-strike',
    name: 'Brutal Strike',
    class: 'barbarian',
    level: 9,
    // Refused before the roll out of turn, twice a turn, off Strength or under Disadvantage (requireAttackOptions, attack).
    onHit: (ask) => {
      const chosen = brutalStrikeOptions(ask.options.brutal_strike);
      if (chosen.length === 0 || ask.ability !== 'str') return [];
      // Improved Brutal Strike at 17 doubles the dice and lets two different effects ride on one swing.
      const dice = hasFeature(ask.sheet, 'barbarian-improved-brutal-strike-2') ? '2d10' : '1d10';
      const riders: HitRider[] = [
        {
          kind: 'damage',
          feature: 'Brutal Strike',
          dice,
          damage_type: ask.damage_type,
          note: `Brutal Strike: ${dice} extra${ask.damage_type ? ` ${ask.damage_type}` : ''} damage.`,
        },
      ];
      for (const option of chosen) {
        if (option === 'forceful') {
          riders.push({ kind: 'push', feature: 'Brutal Strike', ft: 15, note: 'Forceful Blow: driven 15 ft straight back.' });
          riders.push({
            kind: 'move',
            feature: 'Brutal Strike',
            ft: Math.floor(ask.actor.speed / 2),
            no_opportunity_attacks: true,
            note: 'Forceful Blow: you may follow it up to half your Speed without provoking Opportunity Attacks.',
          });
        }
        if (option === 'hamstring') {
          riders.push({
            kind: 'stance',
            feature: 'Brutal Strike',
            on: 'target',
            flags: { slowed_by: { attacker_id: ask.actor.id, ft: 15 } },
            note: 'Hamstring Blow: 15 ft off its Speed until the start of your next turn.',
          });
        }
        if (option === 'staggering') {
          riders.push({
            kind: 'stance',
            feature: 'Improved Brutal Strike',
            on: 'target',
            flags: {
              staggered: true,
              no_opportunity_attacks: { feature: 'Staggering Blow', until_start_of: ask.actor.id },
              opportunity_against: undefined,
            },
            note: "Staggering Blow: Disadvantage on its next saving throw, and it can't make Opportunity Attacks until the start of your next turn.",
          });
        }
        if (option === 'sundering') {
          riders.push({
            kind: 'stance',
            feature: 'Improved Brutal Strike',
            on: 'target',
            flags: { sundering_blow: { by_id: ask.actor.id, rounds_left: 1 } },
            note: 'Sundering Blow: the next attack roll another creature makes against it gains +5.',
          });
        }
      }
      return riders;
    },
  },
  {
    index: 'barbarian-relentless-rage',
    name: 'Relentless Rage',
    class: 'barbarian',
    level: 11,
    // Applied where the damage lands: dropping to 0 in a Rage buys a DC 10 CON save to stay up.
    passive: (sheet) => ({
      note: `Relentless Rage: dropping to 0 hit points while raging buys a Constitution save - DC 10, and 5 more for each attempt since the last short or long rest, a failed save among them - to stand back up on ${sheet.level * 2} hit points instead.`,
    }),
  },
  {
    index: 'barbarian-improved-brutal-strike-1',
    name: 'Improved Brutal Strike',
    class: 'barbarian',
    level: 13,
    // Applied by Brutal Strike: Staggering and Sundering join the effects attack {brutal_strike} takes.
    passive: () => ({
      note: 'Improved Brutal Strike: attack {brutal_strike: "staggering"} leaves the target with Disadvantage on its next save, and "sundering" puts +5 on the next attack roll another creature makes against it.',
    }),
  },
  {
    index: 'berserker-intimidating-presence',
    name: 'Intimidating Presence',
    class: 'barbarian',
    level: 14,
    resource: { key: 'intimidating_presence', label: 'Intimidating Presence', per: 'long', max: () => 1 },
    action: (sheet) => ({
      id: 'intimidating_presence',
      kind: 'bonus_action',
      name: 'Intimidating Presence',
      hint: `Every creature of your choice within 30 ft makes a WIS save against DC ${featureDc(
        sheet,
        'str',
      )} or is Frightened for 1 minute, repeating the save at the end of each of its turns. Once per long rest, or a use of Rage to buy it back.`,
      cost: { resource: 'intimidating_presence', amount: 1 },
      targets: 'self',
      fallback: { label: 'a use of Rage', affordable: leftOf(sheet, 'rage') > 0 },
    }),
    resolve: (ask) => {
      const frightened = enemiesWithin(ask, 30);
      if (frightened.length === 0) {
        throw new Error(`There is nobody within 30 ft of ${ask.actor.name} to terrify.`);
      }
      // "unless you expend a use of your Rage to restore your use of it": the Rage pays once the use is gone.
      const spent = leftOf(ask.sheet, 'intimidating_presence') <= 0;
      return {
        economy: 'bonus_action',
        spend: spent ? { resource: 'rage', amount: 1 } : { resource: 'intimidating_presence', amount: 1 },
        save: {
          ability: 'wis',
          dc: featureDc(ask.sheet, 'str'),
          target_ids: frightened.map((c) => c.id),
          conditions: ['frightened'],
          ends: 'minute',
          repeat_save: true,
        },
        text: `${ask.actor.name} turns their primal fury on ${frightened.map((c) => c.name).join(', ')}${
          spent ? ', paid for with a use of Rage' : ''
        }.`,
      };
    },
  },
  {
    index: 'barbarian-persistent-rage',
    name: 'Persistent Rage',
    class: 'barbarian',
    level: 15,
    resource: { key: 'persistent_rage', label: 'Persistent Rage', per: 'long', max: () => 1 },
    // The Rage that no longer needs extending is applied at the turn edge, where a Rage ends.
    // "you can regain all expended uses": never taken for the player, only offered when Initiative is rolled.
    action: (sheet) =>
      spentOf(sheet, 'rage') > 0
        ? {
            id: 'persistent_rage_regain',
            kind: 'free',
            name: 'Persistent Rage (regain your Rages)',
            hint: `Take back all ${spentOf(
              sheet,
              'rage',
            )} expended uses of Rage. It is offered when you roll Initiative and is gone once your first turn of the fight ends.`,
            cost: { resource: 'persistent_rage', amount: 1 },
            targets: 'self',
          }
        : null,
    resolve: (ask) => {
      if (!ask.actor.flags.persistent_rage_offered) {
        throw new Error(
          `Persistent Rage is offered when ${ask.actor.name} rolls Initiative and is gone once their first turn of the fight ends. Roll Initiative on a fresh encounter to take it.`,
        );
      }
      const spent = spentOf(ask.sheet, 'rage');
      if (spent <= 0) throw new Error(`${ask.actor.name} has spent no Rage to take back.`);
      return {
        economy: 'free',
        spend: { resource: 'persistent_rage', amount: 1 },
        restore_resource: { key: 'rage', amount: spent },
        text: `${ask.actor.name} takes Persistent Rage: every expended use of Rage comes back.`,
      };
    },
    passive: () => ({
      note: 'Persistent Rage: your Rage runs its full ten minutes without being extended and ends only if you fall Unconscious, and once per long rest you may take back every expended Rage - offered when you roll Initiative, with use_action {action_name: "persistent_rage_regain"}, until your first turn of the fight ends.',
    }),
  },
  {
    index: 'barbarian-improved-brutal-strike-2',
    name: 'Improved Brutal Strike',
    class: 'barbarian',
    level: 17,
    // Applied by Brutal Strike: 2d10, and two effects on one swing.
    passive: () => ({ note: 'Improved Brutal Strike: Brutal Strike deals 2d10 and carries two different effects at once.' }),
  },
  {
    index: 'barbarian-indomitable-might',
    name: 'Indomitable Might',
    class: 'barbarian',
    level: 18,
    // Applied where the d20 is read: a Strength total below the Strength score is raised to it.
    passive: (sheet) => ({
      note: `Indomitable Might: a Strength check or Strength save that totals less than ${
        sheet.abilities.str?.score ?? 10
      } counts as ${sheet.abilities.str?.score ?? 10} instead.`,
    }),
  },
  epicBoon('barbarian'),
  {
    index: 'barbarian-primal-champion',
    name: 'Primal Champion',
    class: 'barbarian',
    level: 20,
    passive: (sheet) => ({
      note: `Primal Champion: Strength ${sheet.abilities.str?.score ?? 10} and Constitution ${
        sheet.abilities.con?.score ?? 10
      }, each raised 4 by the feature itself when level 20 arrived.`,
    }),
  },
  {
    index: 'berserker-retaliation',
    name: 'Retaliation',
    class: 'barbarian',
    level: 10,
    onDamageTaken: (ask) =>
      ask.distance_ft <= FIVE_FT
        ? {
            action: 'retaliation',
            name: 'Retaliation',
            hint: `${ask.actor.name} may spend its reaction on one melee attack against ${ask.attacker.name}: attack {out_of_turn: true, reason: "Retaliation"}.`,
          }
        : null,
  },
];

/** Primal Knowledge's five skills, which a raging holder may make as a Strength check. */
export const PRIMAL_KNOWLEDGE_SKILLS = ['acrobatics', 'intimidation', 'perception', 'stealth', 'survival'];

/** Whether Primal Knowledge offers this check as a Strength check: a raging holder, one of the five skills. */
export const primalKnowledgeOffers = (sheet: CombatSheet, actor: Combatant, skill: string | undefined, ability: string): boolean =>
  ability !== 'str' &&
  skill !== undefined &&
  PRIMAL_KNOWLEDGE_SKILLS.includes(skill) &&
  isRaging(actor) &&
  hasFeature(sheet, 'barbarian-primal-knowledge');

/** One way to make a check: its flat bonus, its Advantage state, and a total it cannot fall below (Indomitable Might). */
export interface CheckOdds {
  bonus: number;
  advantage: Advantage;
  floor?: number;
}

/** The exact chance a check meets the DC, or its expected total when there is no DC. */
function checkWorth(odds: CheckOdds, dc: number | undefined): number {
  let worth = 0;
  for (let face = 1; face <= 20; face += 1) {
    const weight =
      odds.advantage === 'advantage' ? (2 * face - 1) / 400 : odds.advantage === 'disadvantage' ? (41 - 2 * face) / 400 : 1 / 20;
    const total = Math.max(face + odds.bonus, odds.floor ?? -Infinity);
    worth += weight * (dc === undefined ? total : total >= dc ? 1 : 0);
  }
  return worth;
}

/** Primal Knowledge's pick: Strength only when it is strictly the better chance; a tie keeps the skill's own ability. */
export const strengthIsBetter = (own: CheckOdds, str: CheckOdds, dc: number | undefined): boolean =>
  checkWorth(str, dc) > checkWorth(own, dc) + 1e-9;

/** The line the log carries when Primal Knowledge switched the check: "Primal Knowledge: Stealth as a Strength check". */
export const primalKnowledgeNote = (skill: string): string =>
  `Primal Knowledge: ${skill.charAt(0).toUpperCase()}${skill.slice(1)} as a Strength check`;
