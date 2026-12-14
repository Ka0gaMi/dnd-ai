// The Paladin features as engine mechanics; registry.ts files this array in FEATURES.
import { distanceBetween } from '../grid.js';
import type { CombatSheet } from '../sheet.js';
import type { FeatureHandler } from './types.js';
import { mod, featureDc, INCAPACITATING, TEN_MINUTES_ROUNDS, openSlotsAt, epicBoon } from './shared.js';
import { auraFt, leftOf, hasFeature, fightingStylePassive } from './registry.js';

// --- Paladin ------------------------------------------------------------------

/** Restoring Touch: the conditions 5 points of Lay On Hands lift, on top of the Poisoned it always could. */
export const RESTORING_TOUCH = ['blinded', 'charmed', 'deafened', 'frightened', 'paralyzed', 'stunned'];

/** Abjure Foes: how far it reaches, how many it may target and the DC they save against. */
const ABJURE_FT = 60;
const abjureCount = (sheet: CombatSheet): number => Math.max(1, mod(sheet, 'cha'));
const abjureDc = (sheet: CombatSheet): number => sheet.spells.save_dc ?? featureDc(sheet, 'cha');

export const PALADIN: FeatureHandler[] = [
  {
    index: 'paladin-lay-on-hands',
    name: 'Lay On Hands',
    class: 'paladin',
    level: 1,
    resource: { key: 'lay_on_hands', label: 'Lay On Hands', per: 'long', max: (sheet) => sheet.level * 5 },
    action: (sheet) => ({
      id: 'lay_on_hands',
      kind: 'bonus_action',
      name: 'Lay On Hands',
      hint: `A pool of ${sheet.level * 5} hit points a long rest: pass amount to pour that many into a creature you touch, or option "poison" to spend 5 and end the Poisoned condition.`,
      targets: 'creature',
    }),
    resolve: (ask) => {
      const who = (ask.target ?? ask.actor).name;
      const option = (ask.option ?? '').toLowerCase();
      if (option === 'poison') {
        return {
          economy: 'bonus_action',
          spend: { resource: 'lay_on_hands', amount: 5 },
          remove_conditions: ['poisoned'],
          text: `${ask.actor.name} draws the poison out of ${who} (5 points of Lay On Hands).`,
        };
      }
      // Restoring Touch, at level 14: 5 points of the pool lift one of the conditions it names.
      if (RESTORING_TOUCH.includes(option)) {
        if (!hasFeature(ask.sheet, 'paladin-restoring-touch')) {
          throw new Error(
            `Lay On Hands lifts ${option} only with Restoring Touch, a Paladin feature taken at level 14. It may still end the Poisoned condition with option "poison".`,
          );
        }
        return {
          economy: 'bonus_action',
          spend: { resource: 'lay_on_hands', amount: 5 },
          remove_conditions: [option],
          text: `${ask.actor.name} lays hands on ${who} and the ${option} condition lifts (Restoring Touch, 5 points of the pool).`,
        };
      }
      const amount = Math.max(1, ask.amount ?? 1);
      return {
        economy: 'bonus_action',
        spend: { resource: 'lay_on_hands', amount },
        heal_amount: amount,
        text: `${ask.actor.name} lays on hands: ${amount} hit points to ${who}.`,
      };
    },
  },
  {
    index: 'paladin-fighting-style',
    name: 'Fighting Style',
    class: 'paladin',
    level: 2,
    passive: (sheet) => fightingStylePassive(sheet),
  },
  {
    index: 'paladin-paladins-smite',
    name: "Paladin's Smite",
    class: 'paladin',
    level: 2,
    resource: { key: 'paladins_smite', label: "Paladin's Smite", per: 'long', max: () => 1 },
    onHit: (ask) => {
      if (!ask.melee) return [];
      return [
        {
          kind: 'stance',
          feature: "Paladin's Smite",
          on: 'self',
          flags: { smite_ready: { target_id: ask.target.id, action: ask.action.name } },
          note: `Divine Smite is ready on ${ask.target.name}: this turn it burns a slot for the radiant damage, or uses the one free casting a long rest.`,
          dm_note: `Cast it with use_action {spell: "Divine Smite", target_id: ${ask.target.id}, slot_level}; leave slot_level out for the free casting.`,
        },
      ];
    },
  },
  {
    index: 'paladin-channel-divinity',
    name: 'Channel Divinity',
    class: 'paladin',
    level: 3,
    action: () => ({
      id: 'divine_sense',
      kind: 'bonus_action',
      name: 'Divine Sense',
      hint: 'Spend a Channel Divinity to know every Celestial, Fiend and Undead within 60 ft; the result lists the ones in the fight.',
      cost: { resource: 'channel_divinity', amount: 1 },
      targets: 'self',
    }),
    resolve: (ask) => {
      const seen = ask.combatants.filter(
        (c) =>
          c.id !== ask.actor.id &&
          c.alive &&
          distanceBetween(c, ask.actor) <= 60 &&
          /celestial|fiend|undead/i.test(c.stat_block?.type ?? ''),
      );
      return {
        economy: 'bonus_action',
        spend: { resource: 'channel_divinity', amount: 1 },
        text: seen.length
          ? `${ask.actor.name} opens their awareness: ${seen.map((c) => `${c.name} (${c.stat_block?.type ?? 'unknown type'})`).join(', ')} within 60 ft.`
          : `${ask.actor.name} opens their awareness and senses no Celestial, Fiend or Undead within 60 ft.`,
        notes: ['Consecrated or desecrated ground inside the same radius is yours to narrate.'],
      };
    },
  },
  {
    index: 'devotion-oath-of-devotion-spells',
    name: 'Oath of Devotion Spells',
    class: 'paladin',
    level: 3,
    passive: () => ({ note: 'Oath of Devotion Spells: the oath spells are always prepared, and sit on the spell list already.' }),
  },
  {
    index: 'devotion-sacred-weapon',
    name: 'Sacred Weapon',
    class: 'paladin',
    level: 3,
    // Taken on an attack of the Attack action with attack {sacred_weapon: true}; sacred_radiant turns a hit with it Radiant.
    dm_applied:
      "Sacred Weapon's +CHA and its Radiant damage are applied; the light is yours: Bright Light in a 20 ft radius and Dim Light 20 ft beyond. The blessing also ends if the Paladin stops carrying the weapon, which the engine does not notice.",
    passive: (sheet) => ({
      note: `Sacred Weapon: attack {sacred_weapon: true} on an attack of your Attack action spends a Channel Divinity and adds +${Math.max(
        1,
        mod(sheet, 'cha'),
      )} to attack rolls with that melee weapon for 10 minutes; attack {sacred_radiant: true} makes a hit with it deal Radiant damage, and it sheds bright light in a 20 ft radius.`,
    }),
    beforeAttack: (ask) => {
      const blessed = ask.actor.flags.sacred_weapon;
      if (!blessed || !ask.melee) return [];
      if (blessed.weapon !== 'the weapon in hand' && !ask.action.name.toLowerCase().includes(blessed.weapon.toLowerCase())) {
        return [];
      }
      return [{ advantage: 'none', note: `Sacred Weapon: +${blessed.bonus} to this attack roll` }];
    },
  },
  {
    index: 'paladin-faithful-steed',
    name: 'Faithful Steed',
    class: 'paladin',
    level: 5,
    dm_applied: 'Find Steed summons a creature, and summoning a combatant out of a spell waits for its own package.',
  },
  {
    index: 'paladin-aura-of-protection',
    name: 'Aura of Protection',
    class: 'paladin',
    level: 6,
    passive: (sheet) => ({
      note: `Aura of Protection: you and every ally within ${auraFt(sheet)} ft add +${Math.max(1, mod(sheet, 'cha'))} to their saving throws.`,
    }),
  },
  {
    index: 'devotion-aura-of-devotion',
    name: 'Aura of Devotion',
    class: 'paladin',
    level: 7,
    // "The aura is inactive while you have the Incapacitated condition", so the immunity it carries is too.
    passive: (sheet) =>
      INCAPACITATING.some((c) => sheet.conditions.includes(c))
        ? null
        : {
            condition_immunities: ['charmed'],
            note: 'Aura of Devotion: immune to Charmed inside your Aura of Protection.',
          },
  },
  {
    index: 'paladin-abjure-foes',
    name: 'Abjure Foes',
    class: 'paladin',
    level: 9,
    action: (sheet) => ({
      id: 'abjure_foes',
      kind: 'action',
      name: 'Abjure Foes',
      hint: `Spend a Channel Divinity on up to ${abjureCount(sheet)} creatures you can see within ${ABJURE_FT} ft, named with target_ids: each makes a WIS save against DC ${abjureDc(
        sheet,
      )} or is Frightened for 1 minute or until it takes damage, and can only move, take an action or take a Bonus Action on its turns.`,
      cost: { resource: 'channel_divinity', amount: 1 },
      targets: 'creature',
    }),
    resolve: (ask) => {
      const most = abjureCount(ask.sheet);
      const ids = ask.target_ids ?? (ask.target ? [ask.target.id] : []);
      if (ids.length === 0) {
        throw new Error(
          `Abjure Foes needs its targets: name up to ${most} creature${most === 1 ? '' : 's'} ${ask.actor.name} can see within ${ABJURE_FT} ft with target_ids.`,
        );
      }
      if (ids.length > most) {
        throw new Error(
          `Abjure Foes reaches as many creatures as ${ask.actor.name}'s Charisma modifier (minimum one): ${most}, and ${ids.length} were named. Pass at most ${most} in target_ids.`,
        );
      }
      for (const id of ids) {
        const one = ask.combatants.find((c) => c.id === id);
        if (!one) throw new Error(`No combatant ${id} in this encounter. Call get_battle_state for the ids, then pass them in target_ids.`);
        if (one.id === ask.actor.id) throw new Error(`Abjure Foes overwhelms other creatures, not ${ask.actor.name}: leave their own id out of target_ids.`);
        if (!one.alive) throw new Error(`${one.name} is already dead: leave them out of target_ids.`);
        const away = distanceBetween(ask.actor, one);
        if (away > ABJURE_FT) {
          throw new Error(`${one.name} is ${away} ft away, and Abjure Foes reaches ${ABJURE_FT} ft. Leave them out of target_ids, or move_token closer first.`);
        }
        if (ask.sees && !ask.sees(one)) {
          throw new Error(`${ask.actor.name} cannot see ${one.name}, and Abjure Foes targets creatures you can see. Leave them out of target_ids.`);
        }
      }
      return {
        economy: 'action',
        spend: { resource: 'channel_divinity', amount: 1 },
        save: {
          ability: 'wis',
          dc: abjureDc(ask.sheet),
          target_ids: ids,
          conditions: ['frightened'],
          ends: 'minute',
          ends_on_damage: true,
          turn_limit: true,
        },
        text: `${ask.actor.name} presents their holy symbol and overwhelms their foes with awe (Abjure Foes).`,
      };
    },
  },
  {
    index: 'paladin-aura-of-courage',
    name: 'Aura of Courage',
    class: 'paladin',
    level: 10,
    // "The aura is inactive while you have the Incapacitated condition", so the immunity it carries is too.
    passive: (sheet) =>
      INCAPACITATING.some((c) => sheet.conditions.includes(c))
        ? null
        : {
            condition_immunities: ['frightened'],
            note: 'Aura of Courage: immune to Frightened inside your Aura of Protection.',
          },
  },
  {
    index: 'paladin-radiant-strikes',
    name: 'Radiant Strikes',
    class: 'paladin',
    level: 11,
    onHit: (ask) => {
      if (!ask.melee) return [];
      return [
        {
          kind: 'damage',
          feature: 'Radiant Strikes',
          dice: '1d8',
          damage_type: 'radiant',
          note: 'Radiant Strikes: 1d8 extra Radiant damage.',
        },
      ];
    },
  },
  {
    index: 'paladin-restoring-touch',
    name: 'Restoring Touch',
    class: 'paladin',
    level: 14,
    // Applied by Lay On Hands: option "blinded", "charmed", "deafened", "frightened", "paralyzed" or "stunned".
    passive: () => ({
      note: `Restoring Touch: 5 points of the Lay On Hands pool lift one of ${RESTORING_TOUCH.join(', ')} - use_action {action_name: "lay_on_hands_frightened", target_id} and its like.`,
    }),
  },
  {
    index: 'devotion-smite-of-protection',
    name: 'Smite of Protection',
    class: 'paladin',
    level: 15,
    // Applied where Divine Smite is cast: the aura gives Half Cover until the start of your next turn.
    passive: (sheet) => ({
      note: `Smite of Protection: casting Divine Smite gives you and your allies Half Cover inside your ${auraFt(
        sheet,
      )} ft aura until the start of your next turn.`,
    }),
  },
  {
    index: 'paladin-aura-expansion',
    name: 'Aura Expansion',
    class: 'paladin',
    level: 18,
    // Applied by the aura helpers: every aura of this Paladin's reaches 30 ft instead of 10.
    passive: () => ({ note: 'Aura Expansion: your Aura of Protection, and everything riding on it, is a 30 ft Emanation.' }),
  },
  epicBoon('paladin'),
  {
    index: 'devotion-holy-nimbus',
    name: 'Holy Nimbus',
    class: 'paladin',
    level: 20,
    resource: { key: 'holy_nimbus', label: 'Holy Nimbus', per: 'long', max: () => 1 },
    action: (sheet) => ({
      id: 'holy_nimbus',
      kind: 'bonus_action',
      name: 'Holy Nimbus',
      hint: `Ten minutes of holy power in your aura: every enemy that starts its turn inside takes ${
        Math.max(0, mod(sheet, 'cha')) + sheet.proficiency_bonus
      } Radiant damage, the aura fills with sunlight, and you have Advantage on saves a Fiend or an Undead forces on you. Once per long rest, or a level 5 spell slot to buy it back.`,
      cost: { resource: 'holy_nimbus', amount: 1 },
      targets: 'self',
      fallback: { label: 'a level 5 spell slot', affordable: openSlotsAt(sheet, 5) > 0 },
    }),
    resolve: (ask) => {
      // "You can also restore your use of it by expending a level 5 spell slot": the slot pays once the use is gone.
      const spent = leftOf(ask.sheet, 'holy_nimbus') <= 0;
      return {
        economy: 'bonus_action',
        ...(spent ? { spend_slot: 5 } : { spend: { resource: 'holy_nimbus', amount: 1 } }),
        flags: { holy_nimbus: { rounds_left: TEN_MINUTES_ROUNDS } },
        text: `${ask.actor.name}'s aura blazes with holy light for ten minutes${spent ? ', paid for with a level 5 spell slot' : ''} (Holy Nimbus).`,
        notes: [
          `Every enemy that starts its turn in the aura takes ${Math.max(0, mod(ask.sheet, 'cha')) + ask.sheet.proficiency_bonus} Radiant damage.`,
          'The saves a Fiend or an Undead forces on you have Advantage; the engine does not know which creature forced a save, so pass advantage yourself.',
        ],
      };
    },
  },
];
