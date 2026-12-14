// The Sorcerer features as engine mechanics; registry.ts files this array in FEATURES.
import { metamagicOptions } from '../../srd/data.js';
import { upcastAddsTarget } from '../../srd/lookup.js';
import type { CombatSheet } from '../sheet.js';
import type { Combatant } from '../state.js';
import type { CastModifier, FeatureHandler } from './types.js';
import {
  resourceRow,
  resourceMax,
  mod,
  MINUTE_ROUNDS,
  chosenOptions,
  heldMetamagic,
  innateSorcery,
  onClassList,
  epicBoon,
} from './shared.js';
import { hasFeature } from './registry.js';

// --- Sorcerer -----------------------------------------------------------------

/** Creating Spell Slots: what a slot of each level costs in sorcery points, and the level it needs. */
export const SLOT_COSTS: Record<number, { points: number; min_level: number }> = {
  1: { points: 2, min_level: 2 },
  2: { points: 3, min_level: 3 },
  3: { points: 5, min_level: 5 },
  4: { points: 6, min_level: 7 },
  5: { points: 7, min_level: 9 },
};

/** The Metamagic options that may ride on a casting another option is already on. */
export const STACKING_METAMAGIC = ['Empowered Spell', 'Seeking Spell'];

/** What one Metamagic option costs in sorcery points, off the SRD option list. */
export const metamagicCost = (name: string): number =>
  metamagicOptions().find((o) => o.name.toLowerCase() === name.trim().toLowerCase())?.cost ?? 0;

/** The damage types Transmuted Spell may swap between. */
export const TRANSMUTABLE = ['acid', 'cold', 'fire', 'lightning', 'poison', 'thunder'];

export const SORCERER: FeatureHandler[] = [
  {
    index: 'sorcerer-innate-sorcery',
    name: 'Innate Sorcery',
    class: 'sorcerer',
    level: 1,
    resource: { key: 'innate_sorcery', label: 'Innate Sorcery', per: 'long', max: () => 2 },
    action: (sheet) => ({
      id: 'innate_sorcery',
      kind: 'bonus_action',
      name: 'Innate Sorcery',
      hint: `1 minute of simmering magic: +1 to the save DC of your Sorcerer spells and Advantage on their attack rolls.${
        hasFeature(sheet, 'sorcerer-sorcery-incarnate')
          ? ' Sorcery Incarnate: with no uses left it costs 2 Sorcery Points instead, and two Metamagic options may ride on each spell while it runs.'
          : ''
      }`,
      cost: { resource: 'innate_sorcery', amount: 1 },
      targets: 'self',
    }),
    resolve: (ask) => {
      const row = resourceRow(ask.sheet, 'innate_sorcery');
      const left = (row?.mechanics?.max ?? 0) - (row?.mechanics?.used ?? 0);
      // Sorcery Incarnate pays for it with Sorcery Points once the two uses a long rest are gone.
      const incarnate = left <= 0 && hasFeature(ask.sheet, 'sorcerer-sorcery-incarnate');
      return {
        economy: 'bonus_action',
        spend: incarnate ? { resource: 'sorcery_points', amount: 2 } : { resource: 'innate_sorcery', amount: 1 },
        flags: { innate_sorcery: { rounds_left: MINUTE_ROUNDS } },
        text: `${ask.actor.name} unleashes their innate sorcery for 1 minute: +1 to their Sorcerer spell save DC and Advantage on Sorcerer spell attack rolls${
          incarnate ? ', paid for with 2 Sorcery Points (Sorcery Incarnate)' : ''
        }.`,
      };
    },
    beforeCast: (ask) => {
      if (!innateSorcery(ask.actor) || !onClassList(ask.spell, 'sorcerer')) return [];
      const out: CastModifier[] = [
        { kind: 'save_dc', bonus: 1, feature: 'Innate Sorcery', note: 'Innate Sorcery: +1 to the spell save DC.' },
      ];
      if (ask.spell.attack_roll) {
        out.push({ kind: 'attack_advantage', feature: 'Innate Sorcery', note: 'Innate Sorcery: Advantage on the spell attack roll.' });
      }
      return out;
    },
  },
  {
    index: 'sorcerer-font-of-magic',
    name: 'Font of Magic',
    class: 'sorcerer',
    level: 2,
    action: (sheet) => [
      {
        id: 'font_of_magic_to_points',
        kind: 'free',
        name: 'Font of Magic: a slot into points',
        hint: 'Burn a spell slot for Sorcery Points equal to its level.',
        targets: 'self',
      },
      {
        id: 'font_of_magic_to_slot',
        kind: 'bonus_action',
        name: 'Font of Magic: points into a slot',
        hint: `Turn Sorcery Points into a spell slot, expended slots or none. ${Object.entries(SLOT_COSTS)
          .filter(([, cost]) => cost.min_level <= sheet.level)
          .map(([level, cost]) => `level ${level} costs ${cost.points}`)
          .join(', ')}. A created slot is spent before the ones the table gives you, and vanishes on a long rest.`,
        targets: 'self',
      },
    ],
    resolve: (ask) => {
      const slot = ask.slot_level ?? 0;
      if (!Number.isInteger(slot) || slot < 1) {
        throw new Error('Font of Magic needs the slot level to convert: pass slot_level.');
      }
      if (ask.action_id === 'font_of_magic_to_points') {
        const max = resourceMax(ask.sheet, 'sorcery_points');
        return {
          economy: 'free',
          spend_slot: slot,
          restore_resource: { key: 'sorcery_points', amount: slot },
          text: `${ask.actor.name} burns a level ${slot} slot for ${slot} Sorcery Points (never more than the ${max} the table allows).`,
        };
      }
      const cost = SLOT_COSTS[slot];
      if (!cost) {
        throw new Error(`Font of Magic creates slots of level 1 to 5; level ${slot} is not one of them.`);
      }
      if (ask.sheet.level < cost.min_level) {
        throw new Error(
          `A level ${slot} slot needs a level ${cost.min_level} Sorcerer, and ${ask.actor.name} is level ${ask.sheet.level}.`,
        );
      }
      return {
        economy: 'bonus_action',
        spend: { resource: 'sorcery_points', amount: cost.points },
        gain_slot: slot,
        text: `${ask.actor.name} weaves ${cost.points} Sorcery Points into a level ${slot} spell slot; it vanishes on a long rest.`,
      };
    },
  },
  {
    index: 'sorcerer-metamagic',
    name: 'Metamagic',
    class: 'sorcerer',
    level: 2,
    passive: (sheet) => ({
      note: `Metamagic: ${heldMetamagic(sheet)
        .map((name) => `${name} (${metamagicCost(name)})`)
        .join(', ')} - named on the cast with use_action {spell, metamagic: [...]}, one option a spell unless it says otherwise.`,
    }),
    beforeCast: (ask) => {
      const out: CastModifier[] = [];
      for (const name of ask.options.metamagic) {
        const spend = { resource: 'sorcery_points', amount: metamagicCost(name) };
        if (/careful/i.test(name)) {
          const most = Math.max(1, mod(ask.sheet, 'cha'));
          const ids = (ask.options.careful_targets ?? []).slice(0, most);
          if (ids.length === 0) {
            throw new Error(
              `Careful Spell needs the creatures it protects: pass careful_targets with up to ${most} combatant id(s).`,
            );
          }
          out.push({
            kind: 'auto_success',
            target_ids: ids,
            feature: 'Careful Spell',
            spend,
            note: `Careful Spell: ${ids.length} creature(s) succeed on the save and take no damage.`,
          });
        }
        if (/distant/i.test(name)) {
          out.push({
            kind: 'range',
            multiplier: 2,
            least_ft: 30,
            feature: 'Distant Spell',
            spend,
            note: "Distant Spell: double the spell's range, or 30 ft for a touch spell.",
          });
        }
        if (/empowered/i.test(name)) {
          out.push({
            kind: 'reroll_damage',
            dice: Math.max(1, mod(ask.sheet, 'cha')),
            feature: 'Empowered Spell',
            spend,
            note: `Empowered Spell: reroll up to ${Math.max(1, mod(ask.sheet, 'cha'))} damage dice and keep the new rolls.`,
          });
        }
        if (/extended/i.test(name)) {
          out.push({
            kind: 'duration',
            multiplier: 2,
            concentration_advantage: true,
            feature: 'Extended Spell',
            spend,
            note: 'Extended Spell: twice the duration, up to 24 hours, and Advantage on the saves that keep its Concentration.',
          });
        }
        if (/heightened/i.test(name)) {
          const id = ask.options.heighten_target ?? ask.targets[0]?.id;
          if (id !== undefined) {
            out.push({
              kind: 'save_disadvantage',
              target_id: id,
              feature: 'Heightened Spell',
              spend,
              note: 'Heightened Spell: that target saves with Disadvantage.',
            });
          }
        }
        if (/quickened/i.test(name)) {
          out.push({
            kind: 'economy',
            economy: 'bonus_action',
            feature: 'Quickened Spell',
            spend,
            note: 'Quickened Spell: the casting time becomes a Bonus Action.',
          });
        }
        if (/seeking/i.test(name)) {
          out.push({
            kind: 'reroll_attack',
            feature: 'Seeking Spell',
            spend,
            note: 'Seeking Spell: a missed spell attack roll is rerolled once, and the new roll stands.',
          });
        }
        if (/subtle/i.test(name)) {
          out.push({
            kind: 'note',
            feature: 'Subtle Spell',
            spend,
            note: 'Subtle Spell: cast with no Verbal, Somatic or costless Material components - nobody sees it happen.',
          });
        }
        if (/transmuted/i.test(name)) {
          const to = (ask.options.transmute_to ?? '').toLowerCase();
          if (!TRANSMUTABLE.includes(to)) {
            throw new Error(`Transmuted Spell swaps between ${TRANSMUTABLE.join(', ')}: pass transmute_to with one of them.`);
          }
          if (ask.spell.damage_type && !TRANSMUTABLE.includes(ask.spell.damage_type.toLowerCase())) {
            throw new Error(
              `${ask.spell.name} deals ${ask.spell.damage_type} damage, and Transmuted Spell only swaps ${TRANSMUTABLE.join(', ')}.`,
            );
          }
          out.push({
            kind: 'damage_type',
            to,
            feature: 'Transmuted Spell',
            spend,
            note: `Transmuted Spell: the damage is ${to} instead.`,
          });
        }
        if (/twinned/i.test(name)) {
          const id = ask.options.twin_target;
          if (id === undefined) throw new Error('Twinned Spell needs the second creature: pass twin_target with its combatant id.');
          // "a spell ... that can be cast with a higher-level spell slot to target an additional creature".
          if (!upcastAddsTarget(ask.spell.name)) {
            throw new Error(
              `Twinned Spell rides on a spell a higher-level slot lets you target an additional creature with, such as Charm Person; ${ask.spell.name} is not one of those.`,
            );
          }
          out.push({
            kind: 'extra_target',
            target_id: id,
            feature: 'Twinned Spell',
            spend,
            note: "Twinned Spell: the spell's effective level goes up by 1 and it reaches a second creature.",
          });
          out.push({ kind: 'slot_level', increase: 1, feature: 'Twinned Spell', note: 'Twinned Spell: cast a level higher.' });
        }
      }
      return out;
    },
  },
  {
    index: 'sorcerer-sorcerous-restoration',
    name: 'Sorcerous Restoration',
    class: 'sorcerer',
    level: 5,
    resource: { key: 'sorcerous_restoration', label: 'Sorcerous Restoration', per: 'long', max: () => 1 },
    passive: (sheet) => ({
      note: `Sorcerous Restoration: a short rest gives back up to ${Math.floor(
        sheet.level / 2,
      )} Sorcery Points, once per long rest - rest {kind: "short", sorcerous_restoration: true}.`,
    }),
  },
  {
    index: 'sorcerer-sorcery-incarnate',
    name: 'Sorcery Incarnate',
    class: 'sorcerer',
    level: 7,
    // Applied by Innate Sorcery (2 Sorcery Points once the uses are gone) and by the Metamagic count.
    passive: () => ({
      note: 'Sorcery Incarnate: Innate Sorcery may be bought for 2 Sorcery Points, and two Metamagic options ride on each spell while it runs.',
    }),
  },
  {
    index: 'draconic-sorcery-draconic-resilience',
    name: 'Draconic Resilience',
    class: 'sorcerer',
    level: 3,
    passive: (sheet) => ({
      note: `Draconic Resilience: +1 hit point per Sorcerer level, and out of armour your base Armor Class is 10 + DEX + CHA (+${mod(
        sheet,
        'cha',
      )} from CHA).`,
    }),
  },
  {
    index: 'draconic-sorcery-draconic-spells',
    name: 'Draconic Spells',
    class: 'sorcerer',
    level: 3,
    passive: () => ({ note: 'Draconic Spells: the listed spells are always prepared, and sit on the spell list already.' }),
  },
  {
    index: 'draconic-sorcery-elemental-affinity',
    name: 'Elemental Affinity',
    class: 'sorcerer',
    level: 6,
    passive: (sheet) => {
      const type = chosenOptions(sheet, 'Elemental Affinity')[0]?.toLowerCase();
      return {
        ...(type ? { resistances: [type] } : {}),
        note: type
          ? `Elemental Affinity: Resistance to ${type}, and +${mod(sheet, 'cha')} on one damage roll of a spell that deals it.`
          : 'Elemental Affinity: choose Acid, Cold, Fire, Lightning or Poison; the Resistance and the damage follow that choice.',
      };
    },
    onSpellDamage: (ask) => {
      const type = chosenOptions(ask.sheet, 'Elemental Affinity')[0]?.toLowerCase();
      if (!type || ask.damage_type?.toLowerCase() !== type) return [];
      const bonus = mod(ask.sheet, 'cha');
      if (bonus === 0) return [];
      return [
        {
          kind: 'damage',
          feature: 'Elemental Affinity',
          dice: String(bonus),
          damage_type: ask.damage_type,
          once_per_cast: true,
          note:
            bonus > 0
              ? `Elemental Affinity: +${bonus} ${type} damage on one damage roll of the spell.`
              : `Elemental Affinity: ${bonus} ${type} damage (CHA ${ask.sheet.abilities.cha?.score ?? 10})`,
        },
      ];
    },
  },
  {
    index: 'draconic-sorcery-dragon-wings',
    name: 'Dragon Wings',
    class: 'sorcerer',
    level: 14,
    dm_applied: 'A Fly Speed of 60 ft for an hour needs the movement modes R9 brings; nothing in the engine flies yet.',
  },
  {
    index: 'draconic-sorcery-dragon-companion',
    name: 'Dragon Companion',
    class: 'sorcerer',
    level: 18,
    dm_applied:
      'Summon Dragon puts a summoned creature on the field, and the engine has no summoning model beyond the familiar Find Familiar conjures.',
  },
  epicBoon('sorcerer'),
  {
    index: 'sorcerer-arcane-apotheosis',
    name: 'Arcane Apotheosis',
    class: 'sorcerer',
    level: 20,
    // Applied where a casting is planned: the first Metamagic option of the turn costs no Sorcery Points.
    passive: () => ({
      note: 'Arcane Apotheosis: while Innate Sorcery runs, one Metamagic option on each of your turns costs no Sorcery Points.',
    }),
  },
];

/** Arcane Apotheosis: whether this casting is the free Metamagic of the turn. */
export const arcaneApotheosisFree = (sheet: CombatSheet, actor: Combatant): boolean =>
  hasFeature(sheet, 'sorcerer-arcane-apotheosis') && innateSorcery(actor) && actor.flags.apotheosis_used !== true;
