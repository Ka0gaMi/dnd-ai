// The Druid features as engine mechanics; registry.ts files this array in FEATURES.
import { distanceToPoint } from '../grid.js';
import type { FeatureHandler } from './types.js';
import {
  resourceRow,
  mod,
  chosenOptions,
  chose,
  spellDc,
  beastFormLimits,
  isWildShaped,
  onClassList,
  isCantrip,
  spentOf,
  epicBoon,
} from './shared.js';
import { leftOf, hasFeature } from './registry.js';

// --- Druid --------------------------------------------------------------------

const LANDS_AID_FT = 60;
const LANDS_AID_RADIUS = 10;

/** Nature's Ward: the damage type each land lends its Druid. */
const LAND_RESISTANCE: Record<string, string> = { arid: 'fire', polar: 'cold', temperate: 'lightning', tropical: 'poison' };

export const DRUID: FeatureHandler[] = [
  {
    index: 'druid-druidic',
    name: 'Druidic',
    class: 'druid',
    level: 1,
    dm_applied:
      'A secret language and its hidden messages are narrated; Speak with Animals is on the spell list already, and casting it is the spell path.',
  },
  {
    index: 'druid-primal-order',
    name: 'Primal Order',
    class: 'druid',
    level: 1,
    checkBonus: (ask) => {
      if (!chose(ask.sheet, 'Primal Order', 'Magician')) return null;
      if (ask.skill !== 'arcana' && ask.skill !== 'nature') return null;
      const bonus = Math.max(1, mod(ask.sheet, 'wis'));
      return { bonus, note: `Primal Order (Magician): +${bonus}` };
    },
    passive: (sheet) =>
      chose(sheet, 'Primal Order', 'Warden')
        ? { note: 'Primal Order (Warden): Martial weapons and Medium armour training, both already on the sheet.' }
        : {
            note: `Primal Order (Magician): +${Math.max(
              1,
              mod(sheet, 'wis'),
            )} on Intelligence (Arcana) and Intelligence (Nature) checks. The extra Druid cantrip has no column in the level table, so it is yours to hand over.`,
          },
  },
  {
    index: 'druid-wild-shape',
    name: 'Wild Shape',
    class: 'druid',
    level: 2,
    action: (sheet) => {
      const limits = beastFormLimits(sheet.level);
      return [
        {
          id: 'wild_shape',
          kind: 'bonus_action',
          name: 'Wild Shape',
          hint: `Take a Beast's game statistics for ${Math.max(1, Math.floor(sheet.level / 2))} hours: pass option with the creature, e.g. option "Wolf". Beasts of CR ${
            limits.max_cr
          } or lower${limits.fly ? '' : ' with no Fly Speed'}; you gain ${sheet.level} temporary hit points and cast no spells while shifted.`,
          cost: { resource: 'wild_shape', amount: 1 },
          targets: 'self',
        },
        {
          id: 'wild_shape_revert',
          kind: 'bonus_action',
          name: 'Revert from Wild Shape',
          hint: 'Drop back into your own form; it costs no use.',
          targets: 'self',
        },
      ];
    },
    resolve: (ask) => {
      if (ask.action_id === 'wild_shape_revert') {
        if (!isWildShaped(ask.actor)) throw new Error(`${ask.actor.name} is not in a Wild Shape form.`);
        return {
          economy: 'bonus_action',
          shape: { revert: true },
          text: `${ask.actor.name} drops back into their own shape.`,
        };
      }
      const form = (ask.option ?? '').trim();
      if (!form) {
        throw new Error('Wild Shape needs the Beast to take: pass option with its SRD name, e.g. option "Wolf".');
      }
      const limits = beastFormLimits(ask.sheet.level);
      return {
        economy: 'bonus_action',
        spend: { resource: 'wild_shape', amount: 1 },
        shape: { form, max_cr: limits.max_cr, fly: limits.fly },
        temp_hp_amount: ask.sheet.level,
        text: `${ask.actor.name} shifts into the shape of a ${form}.`,
        notes: [
          `${ask.sheet.level} temporary hit points, the Beast's own Armor Class, Speed and attacks, and no spellcasting until you drop the form.`,
        ],
      };
    },
    passive: (sheet) => {
      const limits = beastFormLimits(sheet.level);
      return {
        note: `Wild Shape: ${limits.known} known Beast forms of CR ${limits.max_cr} or lower${
          limits.fly ? ', a Fly Speed allowed' : ', none with a Fly Speed'
        }; the form lasts ${Math.max(1, Math.floor(sheet.level / 2))} hours or until you drop it.`,
      };
    },
  },
  {
    index: 'druid-wild-companion',
    name: 'Wild Companion',
    class: 'druid',
    level: 2,
    passive: () => ({
      note: 'Wild Companion: as a Magic action, cast Find Familiar without Material components for a use of Wild Shape - use_action {spell: "Find Familiar", free_cast: "wild_companion", option: "Owl"}.',
    }),
  },
  {
    index: 'druid-wild-resurgence',
    name: 'Wild Resurgence',
    class: 'druid',
    level: 5,
    resource: { key: 'wild_resurgence_slot', label: 'Wild Resurgence (spell slot)', per: 'long', max: () => 1 },
    action: () => [
      {
        id: 'wild_resurgence_shape',
        kind: 'free',
        name: 'Wild Resurgence (a use back)',
        hint: 'With no Wild Shape left, burn a spell slot for one use of it. Once on each of your turns.',
        targets: 'self',
      },
      {
        id: 'wild_resurgence_slot',
        kind: 'free',
        name: 'Wild Resurgence (a slot back)',
        hint: 'Spend a use of Wild Shape for a level 1 spell slot, once per long rest.',
        cost: { resource: 'wild_resurgence_slot', amount: 1 },
        targets: 'self',
      },
    ],
    resolve: (ask) => {
      if (ask.action_id === 'wild_resurgence_slot') {
        return {
          economy: 'free',
          spend: [
            { resource: 'wild_shape', amount: 1 },
            { resource: 'wild_resurgence_slot', amount: 1 },
          ],
          gain_slot: 1,
          text: `${ask.actor.name} spends a use of Wild Shape for a level 1 spell slot (Wild Resurgence).`,
        };
      }
      if (ask.actor.flags.wild_resurgence_used) {
        throw new Error(`${ask.actor.name} has already turned a slot into Wild Shape this turn; it is once on each of your turns.`);
      }
      const row = resourceRow(ask.sheet, 'wild_shape');
      const left = (row?.mechanics?.max ?? 0) - (row?.mechanics?.used ?? 0);
      if (left > 0) {
        throw new Error(
          `Wild Resurgence buys a use of Wild Shape back only when none is left, and ${ask.actor.name} has ${left}.`,
        );
      }
      const slot = ask.slot_level ?? 0;
      if (!Number.isInteger(slot) || slot < 1) {
        throw new Error('Wild Resurgence burns a spell slot: pass slot_level with the level to spend.');
      }
      return {
        economy: 'free',
        spend_slot: slot,
        restore_resource: { key: 'wild_shape', amount: 1 },
        flags: { wild_resurgence_used: true },
        text: `${ask.actor.name} burns a level ${slot} slot for one use of Wild Shape (Wild Resurgence).`,
      };
    },
  },
  {
    index: 'druid-elemental-fury',
    name: 'Elemental Fury',
    class: 'druid',
    level: 7,
    onHit: (ask) => {
      if (!chose(ask.sheet, 'Elemental Fury', 'Primal Strike')) return [];
      if (ask.actor.flags.primal_strike_used) return [];
      if (!ask.weapon && !isWildShaped(ask.actor)) return [];
      const dice = hasFeature(ask.sheet, 'druid-improved-elemental-fury') ? '2d8' : '1d8';
      return [
        {
          kind: 'damage',
          feature: 'Primal Strike',
          dice,
          damage_type: 'thunder',
          note: `Primal Strike: ${dice} extra Cold, Fire, Lightning or Thunder damage, once on each of your turns - Thunder here unless you rule otherwise.`,
        },
        {
          kind: 'stance',
          feature: 'Primal Strike',
          on: 'self',
          flags: { primal_strike_used: true },
          note: 'Primal Strike is spent for this turn.',
        },
      ];
    },
    onSpellDamage: (ask) => {
      if (!chose(ask.sheet, 'Elemental Fury', 'Potent Spellcasting')) return [];
      if (!isCantrip(ask.spell) || !onClassList(ask.spell, 'druid')) return [];
      const bonus = mod(ask.sheet, 'wis');
      if (bonus === 0) return [];
      return [
        {
          kind: 'damage',
          feature: 'Potent Spellcasting',
          dice: String(bonus),
          damage_type: ask.damage_type,
          note:
            bonus > 0
              ? `Potent Spellcasting: +${bonus} damage from your Wisdom.`
              : `Potent Spellcasting: ${bonus} damage (WIS ${ask.sheet.abilities.wis?.score ?? 10})`,
        },
      ];
    },
  },
  {
    index: 'land-circle-of-the-land-spells',
    name: 'Circle of the Land Spells',
    class: 'druid',
    level: 3,
    passive: (sheet) => ({
      note: `Circle of the Land Spells: the spells of the land chosen at the last long rest${
        chosenOptions(sheet, 'Circle of the Land Spells').length
          ? ` (${chosenOptions(sheet, 'Circle of the Land Spells').join(', ')})`
          : ''
      } are always prepared.`,
    }),
  },
  {
    index: 'land-lands-aid',
    name: "Land's Aid",
    class: 'druid',
    level: 3,
    action: (sheet) => ({
      id: 'lands_aid',
      kind: 'action',
      name: "Land's Aid",
      hint: `Spend a use of Wild Shape: a ${LANDS_AID_RADIUS} ft radius Sphere at a point within ${LANDS_AID_FT} ft (pass point). Creatures of your choice in it make a CON save against DC ${spellDc(
        sheet,
        'wis',
      )} for ${landsAidDice(sheet.level)}d6 Necrotic damage, half on a success, and one creature of your choice there regains ${landsAidDice(
        sheet.level,
      )}d6 hit points.`,
      cost: { resource: 'wild_shape', amount: 1 },
      targets: 'creature',
    }),
    resolve: (ask) => {
      const point = ask.point ?? (ask.target ? { x: ask.target.x, y: ask.target.y } : null);
      if (!point) throw new Error("Land's Aid is centred on a point: pass point {x, y}, or target_id to centre it on a creature.");
      const away = distanceToPoint(ask.actor, point);
      if (away > LANDS_AID_FT) {
        throw new Error(`That point is ${away} ft away, and Land's Aid reaches ${LANDS_AID_FT} ft.`);
      }
      const inside = ask.combatants.filter(
        (c) => c.alive && c.hp_current > 0 && distanceToPoint(c, point) <= LANDS_AID_RADIUS,
      );
      const hurt = inside.filter((c) => c.team !== ask.actor.team);
      const healed = ask.target ?? inside.find((c) => c.team === ask.actor.team && c.hp_current < c.hp_max);
      const dice = `${landsAidDice(ask.sheet.level)}d6`;
      return {
        economy: 'action',
        spend: { resource: 'wild_shape', amount: 1 },
        ...(hurt.length
          ? {
              save: {
                ability: 'con' as const,
                dc: spellDc(ask.sheet, 'wis'),
                target_ids: hurt.map((c) => c.id),
                damage_expr: dice,
                damage_type: 'necrotic',
                half_on_save: true,
              },
            }
          : {}),
        ...(healed ? { heals: [{ target_id: healed.id, expr: dice }] } : {}),
        text: `Flowers and thorns bloom in a ${LANDS_AID_RADIUS} ft sphere at (${point.x},${point.y}) (Land's Aid).`,
      };
    },
  },
  {
    index: 'land-natural-recovery',
    name: 'Natural Recovery',
    class: 'druid',
    level: 6,
    resource: { key: 'natural_recovery', label: 'Natural Recovery', per: 'long', max: () => 1 },
    passive: (sheet) => ({
      note: `Natural Recovery: once per long rest, cast one prepared Circle spell of level 1+ with no slot - use_action {spell, free_cast: "natural_recovery"} - and a short rest recovers slots adding up to ${Math.ceil(
        sheet.level / 2,
      )} levels, none of them level 6+, with rest {natural_recovery: true}.`,
    }),
  },
  {
    index: 'druid-improved-elemental-fury',
    name: 'Improved Elemental Fury',
    class: 'druid',
    level: 15,
    beforeCast: (ask) => {
      if (!chose(ask.sheet, 'Elemental Fury', 'Potent Spellcasting')) return [];
      if (!isCantrip(ask.spell) || !onClassList(ask.spell, 'druid')) return [];
      if (ask.spell.range_ft === null || ask.spell.range_ft < 10) return [];
      return [
        {
          kind: 'range',
          least_ft: ask.spell.range_ft + 300,
          feature: 'Improved Elemental Fury',
          note: `Improved Elemental Fury: the cantrip reaches ${ask.spell.range_ft + 300} ft.`,
        },
      ];
    },
    passive: (sheet) =>
      chose(sheet, 'Elemental Fury', 'Potent Spellcasting')
        ? { note: 'Improved Elemental Fury: your Druid cantrips of 10 ft range or more reach 300 ft further.' }
        : { note: 'Improved Elemental Fury: Primal Strike deals 2d8.' },
  },
  {
    index: 'druid-beast-spells',
    name: 'Beast Spells',
    class: 'druid',
    level: 18,
    // Applied where a Beast form refuses a casting: it no longer does.
    passive: () => ({
      note: 'Beast Spells: you cast spells in a Wild Shape form, except any whose Material component has a cost or is consumed.',
    }),
  },
  epicBoon('druid'),
  {
    index: 'druid-archdruid',
    name: 'Archdruid',
    class: 'druid',
    level: 20,
    resource: { key: 'natures_magician', label: 'Archdruid (Nature Magician)', per: 'long', max: () => 1 },
    onInitiative: (ask) => {
      // Evergreen Wild Shape: a Druid who rolls Initiative with nothing left gets one use back.
      if (leftOf(ask.sheet, 'wild_shape') > 0 || spentOf(ask.sheet, 'wild_shape') <= 0) return null;
      return {
        economy: 'free',
        restore_resource: { key: 'wild_shape', amount: 1 },
        text: `${ask.actor.name} rolls Initiative with no Wild Shape left and one use blooms back (Archdruid).`,
      };
    },
    action: () => ({
      id: 'natures_magician',
      kind: 'free',
      name: 'Archdruid: Nature Magician',
      hint: 'Turn unexpended uses of Wild Shape into one spell slot, each use worth 2 spell levels: pass amount with the number of uses. Once per long rest.',
      cost: { resource: 'natures_magician', amount: 1 },
      targets: 'self',
    }),
    resolve: (ask) => {
      const uses = Math.max(1, ask.amount ?? 1);
      const left = leftOf(ask.sheet, 'wild_shape');
      if (uses > left) {
        throw new Error(`${ask.actor.name} has ${left} uses of Wild Shape left, and Nature Magician was asked for ${uses}.`);
      }
      const slot = uses * 2;
      if (slot > 9) {
        throw new Error(`${uses} uses of Wild Shape would make a level ${slot} slot, and spells stop at level 9.`);
      }
      return {
        economy: 'free',
        spend: [
          { resource: 'wild_shape', amount: uses },
          { resource: 'natures_magician', amount: 1 },
        ],
        gain_slot: slot,
        text: `${ask.actor.name} turns ${uses} use(s) of Wild Shape into a level ${slot} spell slot (Archdruid).`,
        notes: ['Longevity - one year of ageing for every ten that pass - is narrative, and yours.'],
      };
    },
  },
  {
    index: 'land-natures-ward',
    name: "Nature's Ward",
    class: 'druid',
    level: 10,
    passive: (sheet) => {
      const land = chosenOptions(sheet, 'Circle of the Land Spells')[0]?.toLowerCase();
      const resistance = land ? LAND_RESISTANCE[land] : undefined;
      return {
        condition_immunities: ['poisoned'],
        ...(resistance ? { resistances: [resistance] } : {}),
        note: `Nature's Ward: immune to the Poisoned condition${
          resistance
            ? `, and Resistance to ${resistance} from your ${land} land`
            : '; the Resistance follows the land chosen at the last long rest, which is yours to apply until one is recorded'
        }.`,
      };
    },
  },
  {
    index: 'land-natures-sanctuary',
    name: "Nature's Sanctuary",
    class: 'druid',
    level: 14,
    action: (sheet) => ({
      id: 'natures_sanctuary',
      kind: 'action',
      name: "Nature's Sanctuary",
      hint: `Spend a use of Wild Shape: spectral trees fill a 15 ft Cube on the ground within 120 ft for 1 minute (pass point). You and your allies have Half Cover in it, and your allies share your Nature's Ward Resistance${
        chosenOptions(sheet, 'Circle of the Land Spells')[0] ? '' : ' once a land is chosen'
      }.`,
      cost: { resource: 'wild_shape', amount: 1 },
      targets: 'self',
    }),
    resolve: (ask) => {
      const point = ask.point ?? (ask.target ? { x: ask.target.x, y: ask.target.y } : null);
      if (!point) {
        throw new Error("Nature's Sanctuary is centred on a point: pass point {x, y}, or target_id to centre it on a creature.");
      }
      const away = distanceToPoint(ask.actor, point);
      if (away > 120) throw new Error(`That point is ${away} ft away, and Nature's Sanctuary reaches 120 ft.`);
      return {
        economy: 'action',
        spend: { resource: 'wild_shape', amount: 1 },
        text: `Spectral trees and vines fill a 15 ft cube at (${point.x},${point.y}) for 1 minute (Nature's Sanctuary).`,
        notes: [
          'The engine has no standing zone on the map: the Half Cover it gives you and your allies, and the Resistance your allies borrow, are yours to apply while they stand in it.',
          'Moving the cube up to 60 ft is a Bonus Action of yours.',
        ],
      };
    },
  },
];

/** Land's Aid: 2d6, and one die more at Druid levels 10 and 14. */
function landsAidDice(level: number): number {
  return level >= 14 ? 4 : level >= 10 ? 3 : 2;
}
