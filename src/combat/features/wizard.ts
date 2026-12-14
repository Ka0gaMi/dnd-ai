// The Wizard features as engine mechanics; registry.ts files this array in FEATURES.
import type { FeatureHandler } from './types.js';
import { mod, chosenOptions, onClassList, isCantrip, epicBoon } from './shared.js';

// --- Wizard -------------------------------------------------------------------

/** Overchannel counts its uses since the long rest that resets them; nobody survives ten of them. */
const OVERCHANNEL_USES = 10;

/** Signature Spells: the resource key one chosen spell's free casting is counted under. */
export const signatureKey = (spell: string): string => `signature_${spell.trim().toLowerCase().replace(/[^a-z0-9]+/g, '_')}`;

export const WIZARD: FeatureHandler[] = [
  {
    index: 'wizard-ritual-adept',
    name: 'Ritual Adept',
    class: 'wizard',
    level: 1,
    dm_applied: 'Casting a spell as a Ritual is its own casting mode, which the spell path (A8b) brings with the long casting times.',
  },
  {
    index: 'wizard-arcane-recovery',
    name: 'Arcane Recovery',
    class: 'wizard',
    level: 1,
  },
  {
    index: 'wizard-scholar',
    name: 'Scholar',
    class: 'wizard',
    level: 2,
  },
  {
    index: 'wizard-memorize-spell',
    name: 'Memorize Spell',
    class: 'wizard',
    level: 5,
  },
  {
    index: 'evoker-evocation-savant',
    name: 'Evocation Savant',
    class: 'wizard',
    level: 3,
  },
  {
    index: 'evoker-potent-cantrip',
    name: 'Potent Cantrip',
    class: 'wizard',
    level: 3,
    onSaveSucceeded: (ask) =>
      isCantrip(ask.spell)
        ? {
            feature: 'Potent Cantrip',
            take: 'half',
            note: `Potent Cantrip: ${ask.target.name} ${
              ask.missed ? 'was missed' : 'saved'
            } and still takes half the cantrip's damage.`,
          }
        : null,
  },
  {
    index: 'evoker-sculpt-spells',
    name: 'Sculpt Spells',
    class: 'wizard',
    level: 6,
    beforeCast: (ask) => {
      const chosen = ask.options.sculpt ?? [];
      if (chosen.length === 0) return [];
      if (!/evocation/i.test(ask.spell.school)) {
        throw new Error(`Sculpt Spells carves creatures out of an Evocation spell, and ${ask.spell.name} is ${ask.spell.school}.`);
      }
      const allowed = 1 + (ask.spell.slot_level ?? ask.spell.level);
      if (chosen.length > allowed) {
        throw new Error(
          `Sculpt Spells protects 1 + the spell's level creatures: ${allowed} at this level, and ${chosen.length} were named.`,
        );
      }
      return [
        {
          kind: 'auto_success',
          target_ids: chosen,
          feature: 'Sculpt Spells',
          note: `Sculpt Spells: ${chosen.length} creature(s) succeed on the save and take no damage.`,
        },
      ];
    },
  },
  {
    index: 'wizard-spell-mastery',
    name: 'Spell Mastery',
    class: 'wizard',
    level: 18,
  },
  epicBoon('wizard'),
  {
    index: 'wizard-signature-spells',
    name: 'Signature Spells',
    class: 'wizard',
    level: 20,
    resources: (sheet) =>
      chosenOptions(sheet, 'Signature Spells').map((name) => ({
        key: signatureKey(name),
        label: `Signature Spell (${name})`,
        per: 'short' as const,
        max: 1,
      })),
  },
  {
    index: 'evoker-overchannel',
    name: 'Overchannel',
    class: 'wizard',
    level: 14,
    resource: { key: 'overchannel', label: 'Overchannel (uses since a long rest)', per: 'long', max: () => OVERCHANNEL_USES },
  },
  {
    index: 'evoker-empowered-evocation',
    name: 'Empowered Evocation',
    class: 'wizard',
    level: 10,
    onSpellDamage: (ask) => {
      if (!/evocation/i.test(ask.spell.school) || !onClassList(ask.spell, 'wizard')) return [];
      const bonus = mod(ask.sheet, 'int');
      if (bonus === 0) return [];
      return [
        {
          kind: 'damage',
          feature: 'Empowered Evocation',
          dice: String(bonus),
          damage_type: ask.damage_type,
          once_per_cast: true,
          note:
            bonus > 0
              ? `Empowered Evocation: +${bonus} damage from your Intelligence on one damage roll of the spell.`
              : `Empowered Evocation: ${bonus} damage (INT ${ask.sheet.abilities.int?.score ?? 10})`,
        },
      ];
    },
  },
];
