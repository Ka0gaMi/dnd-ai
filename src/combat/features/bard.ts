// The Bard features as engine mechanics; registry.ts files this array in FEATURES.
import { distanceBetween } from '../grid.js';
import type { FeatureHandler } from './types.js';
import { resourceRow, chosenOptions, halfProficiency, bardicDie, spentOf, epicBoon } from './shared.js';
import { leftOf } from './registry.js';

// --- Bard ---------------------------------------------------------------------

const INSPIRATION_FT = 60;

/** The two spells Words of Creation keeps prepared, and may send at a second creature. */
export const WORDS_OF_CREATION = ['Power Word Heal', 'Power Word Kill'];

/** How far the second creature Words of Creation catches may stand from the first. */
export const WORDS_OF_CREATION_FT = 10;

export const BARD: FeatureHandler[] = [
  {
    index: 'bard-bardic-inspiration',
    name: 'Bardic Inspiration',
    class: 'bard',
    level: 1,
    action: (sheet) => ({
      id: 'bardic_inspiration',
      kind: 'bonus_action',
      name: 'Bardic Inspiration',
      hint: `A creature within ${INSPIRATION_FT} ft that can see or hear you holds one d${bardicDie(
        sheet,
      )} for an hour and adds it to a failed D20 Test. They spend it on a failed attack roll, save or check.`,
      cost: { resource: 'bardic_inspiration', amount: 1 },
      targets: 'ally',
    }),
    resolve: (ask) => {
      const target = ask.target;
      if (!target || target.id === ask.actor.id) {
        throw new Error('Bardic Inspiration goes to another creature: name it with target_id.');
      }
      if (target.character_id === null) {
        throw new Error(
          `A Bardic Inspiration die is held on a character sheet, and ${target.name} has none. Inspire a party member.`,
        );
      }
      const away = distanceBetween(ask.actor, target);
      if (away > INSPIRATION_FT) {
        throw new Error(`${target.name} is ${away} ft away, and Bardic Inspiration reaches ${INSPIRATION_FT} ft.`);
      }
      const die = bardicDie(ask.sheet);
      return {
        economy: 'bonus_action',
        spend: { resource: 'bardic_inspiration', amount: 1 },
        inspire: { target_id: target.id, die },
        text: `${ask.actor.name} inspires ${target.name}: a d${die} to add to one failed D20 Test within the hour.`,
      };
    },
  },
  {
    index: 'bard-expertise',
    name: 'Expertise',
    class: 'bard',
    level: 2,
    passive: () => ({ note: 'Expertise: the chosen skills already carry double the proficiency bonus on the sheet.' }),
  },
  {
    index: 'bard-jack-of-all-trades',
    name: 'Jack of All Trades',
    class: 'bard',
    level: 2,
    checkBonus: (ask) =>
      ask.proficient
        ? null
        : { bonus: halfProficiency(ask.sheet), note: `Jack of All Trades: +${halfProficiency(ask.sheet)}` },
    passive: (sheet) => ({
      note: `Jack of All Trades: +${halfProficiency(
        sheet,
      )} on every ability check that carries no proficiency bonus, Initiative included.`,
    }),
  },
  {
    index: 'bard-font-of-inspiration',
    name: 'Font of Inspiration',
    class: 'bard',
    level: 5,
    action: () => ({
      id: 'font_of_inspiration',
      kind: 'free',
      name: 'Font of Inspiration',
      hint: 'Burn a spell slot to get one use of Bardic Inspiration back. Every use also comes back on a short rest from here on.',
      targets: 'self',
    }),
    resolve: (ask) => {
      const row = resourceRow(ask.sheet, 'bardic_inspiration');
      if ((row?.mechanics?.used ?? 0) <= 0) {
        throw new Error(`${ask.actor.name} has spent no Bardic Inspiration, so there is nothing to buy back.`);
      }
      const slot = ask.slot_level ?? 0;
      if (!Number.isInteger(slot) || slot < 1) {
        throw new Error('Font of Inspiration burns a spell slot: pass slot_level with the level to spend.');
      }
      return {
        economy: 'free',
        spend_slot: slot,
        restore_resource: { key: 'bardic_inspiration', amount: 1 },
        text: `${ask.actor.name} burns a level ${slot} slot for one use of Bardic Inspiration.`,
      };
    },
  },
  {
    index: 'bard-countercharm',
    name: 'Countercharm',
    class: 'bard',
    level: 7,
    dm_applied:
      'It rerolls a saving throw the engine has already resolved, and there is no reroll seam on a finished save - the same reason Indomitable is left to the DM.',
  },
  {
    index: 'bard-magical-secrets',
    name: 'Magical Secrets',
    class: 'bard',
    level: 10,
    passive: () => ({
      note: 'Magical Secrets: new prepared spells may be taken from the Cleric, Druid and Wizard lists as well, which level_up offers.',
    }),
  },
  {
    index: 'lore-bonus-proficiencies',
    name: 'Bonus Proficiencies',
    class: 'bard',
    level: 3,
    passive: (sheet) => ({
      note: `Bonus Proficiencies: ${
        chosenOptions(sheet, 'Bonus Proficiencies').join(', ') || 'three skills'
      } are already proficient on the sheet.`,
    }),
  },
  {
    index: 'lore-cutting-words',
    name: 'Cutting Words',
    class: 'bard',
    level: 3,
    action: (sheet) => ({
      id: 'cutting_words',
      kind: 'reaction',
      name: 'Cutting Words',
      hint: `Spend a use of Bardic Inspiration: the next attack roll by a creature you can see within ${INSPIRATION_FT} ft is cut by a d${bardicDie(
        sheet,
      )}. Declare it out of turn; a damage roll or an ability check within that range is yours to subtract from instead.`,
      cost: { resource: 'bardic_inspiration', amount: 1 },
      targets: 'self',
    }),
    resolve: (ask) => ({
      economy: 'reaction',
      spend: { resource: 'bardic_inspiration', amount: 1 },
      flags: { cutting_words_ready: { die: bardicDie(ask.sheet) } },
      text: `${ask.actor.name} cuts in: the next attack roll within ${INSPIRATION_FT} ft is reduced by a d${bardicDie(
        ask.sheet,
      )} (Cutting Words).`,
    }),
  },
  {
    index: 'lore-peerless-skill',
    name: 'Peerless Skill',
    class: 'bard',
    level: 14,
    action: (sheet) => ({
      id: 'peerless_skill',
      kind: 'free',
      name: 'Peerless Skill',
      hint: `Declare it and the next ability check or attack roll of yours that fails carries a d${bardicDie(
        sheet,
      )}. The use is spent only if the die turns the failure into a success.`,
      cost: { resource: 'bardic_inspiration', amount: 1 },
      targets: 'self',
    }),
    resolve: (ask) => ({
      economy: 'free',
      d20_stance: {
        feature: 'Peerless Skill',
        mode: 'add',
        on: ['attack', 'check'],
        dice: `1d${bardicDie(ask.sheet)}`,
        spend: { resource: 'bardic_inspiration', amount: 1 },
        keep_on_failure: true,
      },
      text: `${ask.actor.name} readies a flourish: a d${bardicDie(
        ask.sheet,
      )} goes on their next failed ability check or attack roll, and is spent only if it turns one (Peerless Skill).`,
    }),
  },
  {
    index: 'bard-superior-inspiration',
    name: 'Superior Inspiration',
    class: 'bard',
    level: 18,
    onInitiative: (ask) => {
      const left = leftOf(ask.sheet, 'bardic_inspiration');
      if (left >= 2) return null;
      const back = Math.min(spentOf(ask.sheet, 'bardic_inspiration'), 2 - left);
      if (back <= 0) return null;
      return {
        economy: 'free',
        restore_resource: { key: 'bardic_inspiration', amount: back },
        text: `${ask.actor.name} rolls Initiative and comes back up to two uses of Bardic Inspiration (Superior Inspiration).`,
      };
    },
  },
  epicBoon('bard'),
  {
    index: 'bard-words-of-creation',
    name: 'Words of Creation',
    class: 'bard',
    level: 20,
    beforeCast: (ask) => {
      if (!WORDS_OF_CREATION.some((name) => name.toLowerCase() === ask.spell.name.toLowerCase())) return [];
      const second = ask.options.twin_target;
      if (second === undefined) {
        return [
          {
            kind: 'note',
            feature: 'Words of Creation',
            note: `Words of Creation: a second creature within 10 ft of the first may be caught by ${ask.spell.name} - name it with twin_target.`,
          },
        ];
      }
      return [
        {
          kind: 'extra_target',
          target_id: second,
          within_ft: WORDS_OF_CREATION_FT,
          feature: 'Words of Creation',
          note: `Words of Creation: ${ask.spell.name} reaches a second creature within 10 ft of the first.`,
        },
      ];
    },
    passive: () => ({
      note: `Words of Creation: ${WORDS_OF_CREATION.join(' and ')} are always prepared, and either may take a second creature within 10 ft of the first (twin_target).`,
    }),
  },
  {
    index: 'lore-magical-discoveries',
    name: 'Magical Discoveries',
    class: 'bard',
    level: 6,
    passive: (sheet) => ({
      note: `Magical Discoveries: ${
        chosenOptions(sheet, 'Magical Discoveries').join(' and ') || 'two spells from the Cleric, Druid or Wizard list'
      } are always prepared.`,
    }),
  },
];
