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
    dm_applied: 'Casting a spell as a Ritual is its own casting mode, which R8 brings with the long casting times.',
  },
  {
    index: 'wizard-arcane-recovery',
    name: 'Arcane Recovery',
    class: 'wizard',
    level: 1,
    passive: (sheet) => ({
      note: `Arcane Recovery: a short rest recovers slots adding up to ${Math.ceil(
        sheet.level / 2,
      )} levels, none of them level 6+, once per long rest - rest {kind: "short", arcane_recovery: true}.`,
    }),
  },
  {
    index: 'wizard-scholar',
    name: 'Scholar',
    class: 'wizard',
    level: 2,
    passive: (sheet) => ({
      note: `Scholar: Expertise in ${chosenOptions(sheet, 'Scholar').join(', ') || 'one field of study'}, already doubled on the sheet.`,
    }),
  },
  {
    index: 'wizard-memorize-spell',
    name: 'Memorize Spell',
    class: 'wizard',
    level: 5,
    passive: () => ({
      note: 'Memorize Spell: a short rest swaps one prepared level 1+ spell for another from the spellbook - rest {kind: "short", memorize_spell: {replace, with}}.',
    }),
  },
  {
    index: 'evoker-evocation-savant',
    name: 'Evocation Savant',
    class: 'wizard',
    level: 3,
    passive: () => ({
      note: 'Evocation Savant: the free Evocation spells go into the spellbook at level-up; copy them with learn_spell.',
    }),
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
    passive: (sheet) => ({
      note: `Spell Mastery: ${
        chosenOptions(sheet, 'Spell Mastery').join(' and ') || 'the level 1 and level 2 spell you chose'
      } are always prepared and cast at their lowest level for no slot - use_action {spell, free_cast: "spell_mastery"}.`,
    }),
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
    passive: (sheet) => ({
      note: `Signature Spells: ${
        chosenOptions(sheet, 'Signature Spells').join(' and ') || 'the two level 3 spells you chose'
      } are always prepared, and each is cast once at level 3 with no slot before a rest - use_action {spell, free_cast: "signature_spell"}.`,
    }),
  },
  {
    index: 'evoker-overchannel',
    name: 'Overchannel',
    class: 'wizard',
    level: 14,
    resource: { key: 'overchannel', label: 'Overchannel (uses since a long rest)', per: 'long', max: () => OVERCHANNEL_USES },
    passive: () => ({
      note: `Overchannel: use_action {spell, slot_level, overchannel: true} on a damaging Wizard spell of slot level 1 to 5 deals maximum damage. The first use each long rest is free; every one after it costs you 2d12 Necrotic damage per slot level, and a d12 more per level each time, which no Resistance or Immunity softens.`,
    }),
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
