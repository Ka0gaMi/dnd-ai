// The Warlock features as engine mechanics; registry.ts files this array in FEATURES.
import { displayItemName, itemEquipment } from '../../core/character.js';
import type { CombatSheet } from '../sheet.js';
import type { AttackAsk, HitRider, SpellInfo, FeatureHandler } from './types.js';
import { mod, chosenOptions, hasInvocation, spellDc, onClassList, epicBoon } from './shared.js';
import { leftOf, hasFeature } from './registry.js';

// --- Warlock ------------------------------------------------------------------

const DARK_ONES_BLESSING_FT = 10;
const REPELLING_BLAST_FT = 10;

/** The Pact Magic slot level a Warlock casts at: every slot they have is of the same level. */
export function pactSlotLevel(sheet: CombatSheet): number {
  const levels = Object.entries(sheet.spell_slots)
    .filter(([, slot]) => slot.max > 0)
    .map(([level]) => Number(level));
  return levels.length ? Math.max(...levels) : 0;
}

/** The Simple and Martial Melee weapons this Warlock carries, by the name the sheet shows: the ones a pact may bond. */
function meleeWeapons(sheet: CombatSheet): Array<{ value: string; label: string }> {
  const out: Array<{ value: string; label: string }> = [];
  for (const item of sheet.inventory) {
    const categories = itemEquipment(item)?.equipment_categories.map((c) => c.index) ?? [];
    if (categories.includes('ranged-weapons') || !categories.some((c) => c === 'simple-weapons' || c === 'martial-weapons')) continue;
    const name = displayItemName(item);
    if (!out.some((one) => one.value === name)) out.push({ value: name, label: name });
  }
  return out;
}

/** A pact weapon swing: Pact of the Blade bonds a Simple or Martial Melee weapon, and this is one. */
const pactWeaponSwing = (ask: AttackAsk): boolean =>
  hasInvocation(ask.sheet, 'Pact of the Blade') && ask.melee && ask.weapon !== undefined;

/**
 * A damaging Warlock cantrip: what Agonizing Blast, Repelling Blast and Eldritch Spear are chosen from. The sheet does
 * not record which cantrip each invocation was taken for, so every one that deals damage counts.
 */
const warlockCantrip = (spell: SpellInfo): boolean => spell.level === 0 && onClassList(spell, 'warlock') && spell.damage_type !== null;

/** The character's levels in Warlock: the engine has no multiclassing, so all of them on a Warlock's sheet and none on another's. */
const warlockLevels = (sheet: CombatSheet): number => (sheet.class_index === 'warlock' ? sheet.level : 0);

export const WARLOCK: FeatureHandler[] = [
  {
    index: 'warlock-pact-magic',
    name: 'Pact Magic',
    class: 'warlock',
    level: 1,
  },
  {
    index: 'warlock-eldritch-invocations',
    name: 'Eldritch Invocations',
    class: 'warlock',
    level: 1,
    // The one invocation whose free casting the text counts: Gift of the Depths, once per long rest.
    resource: {
      key: 'gift_of_the_depths',
      label: 'Gift of the Depths (Water Breathing)',
      per: 'long',
      max: (sheet) => (hasInvocation(sheet, 'Gift of the Depths') ? 1 : 0),
    },
    action: (sheet) =>
      hasInvocation(sheet, 'Pact of the Blade')
        ? {
            id: 'pact_weapon',
            kind: 'bonus_action',
            name: 'Pact of the Blade',
            hint: 'Conjure or bond a Simple or Martial Melee weapon: you are proficient with it, swing it with Charisma, and may have it deal Necrotic, Psychic or Radiant damage. Pass option with the weapon.',
            targets: 'self',
            takes: { option: { label: 'Weapon to bond', required: false, options: meleeWeapons(sheet) } },
          }
        : null,
    resolve: (ask) => {
      const weapon = (ask.option ?? '').trim() || 'the weapon in hand';
      return {
        economy: 'bonus_action',
        flags: { pact_weapon: { weapon } },
        text: `${ask.actor.name} conjures a pact weapon (${weapon}): proficient with it, swung with Charisma, and its damage may be Necrotic, Psychic or Radiant.`,
      };
    },
    beforeSave: (ask) =>
      ask.concentration && hasInvocation(ask.sheet, 'Eldritch Mind')
        ? [{ advantage: 'advantage', note: 'Eldritch Mind' }]
        : [],
    beforeCast: (ask) => {
      // SRD 5.2.1, Eldritch Spear: "Choose one of your known Warlock cantrips that deals damage and has a range of 10+
      // feet. When you cast that spell, its range increases by a number of feet equal to 30 times your Warlock level."
      if (!hasInvocation(ask.sheet, 'Eldritch Spear') || !warlockCantrip(ask.spell)) return [];
      if (ask.spell.range_ft === null || ask.spell.range_ft < 10) return [];
      const levels = warlockLevels(ask.sheet);
      if (levels === 0) return [];
      return [
        {
          kind: 'range',
          least_ft: ask.spell.range_ft + 30 * levels,
          feature: 'Eldritch Spear',
          note: `Eldritch Spear: the cantrip reaches ${ask.spell.range_ft + 30 * levels} ft.`,
        },
      ];
    },
    onSpellDamage: (ask) => {
      const out: HitRider[] = [];
      const bonus = mod(ask.sheet, 'cha');
      if (hasInvocation(ask.sheet, 'Agonizing Blast') && warlockCantrip(ask.spell) && bonus !== 0) {
        out.push({
          kind: 'damage',
          feature: 'Agonizing Blast',
          dice: String(bonus),
          damage_type: ask.damage_type,
          note:
            bonus > 0
              ? `Agonizing Blast: +${bonus} damage from your Charisma. The SRD ties it to one chosen cantrip; this is the one you cast.`
              : `Agonizing Blast: ${bonus} damage (CHA ${ask.sheet.abilities.cha?.score ?? 10})`,
        });
      }
      if (hasInvocation(ask.sheet, 'Repelling Blast') && warlockCantrip(ask.spell) && ask.spell.attack_roll && ask.target.size !== 'H' && ask.target.size !== 'G') {
        out.push({
          kind: 'push',
          feature: 'Repelling Blast',
          ft: REPELLING_BLAST_FT,
          note: `Repelling Blast: ${ask.target.name} is driven ${REPELLING_BLAST_FT} ft straight back.`,
        });
      }
      return out;
    },
    onHit: (ask) => {
      const out: HitRider[] = [];
      if (!pactWeaponSwing(ask)) return out;
      if (ask.options.eldritch_smite && !ask.actor.flags.eldritch_smite_used) {
        const slot = pactSlotLevel(ask.sheet);
        out.push({
          kind: 'damage',
          feature: 'Eldritch Smite',
          dice: `${1 + slot}d8`,
          damage_type: 'force',
          spend_slot: slot,
          note: `Eldritch Smite: a level ${slot} Pact Magic slot for ${1 + slot}d8 Force damage.`,
        });
        if (ask.target.size !== 'G') {
          out.push({
            kind: 'condition',
            feature: 'Eldritch Smite',
            condition: 'prone',
            ends: 'manual',
            note: `Eldritch Smite: ${ask.target.name} is knocked Prone.`,
          });
        }
        out.push({
          kind: 'stance',
          feature: 'Eldritch Smite',
          on: 'self',
          flags: { eldritch_smite_used: true },
          note: 'Eldritch Smite is spent for this turn.',
        });
      }
      if (hasInvocation(ask.sheet, 'Lifedrinker') && !ask.actor.flags.lifedrinker_used) {
        const type = ask.options.lifedrinker?.type ?? 'necrotic';
        out.push({
          kind: 'damage',
          feature: 'Lifedrinker',
          dice: '1d6',
          damage_type: type,
          note: `Lifedrinker: 1d6 extra ${type[0]!.toUpperCase()}${type.slice(1)} damage.`,
        });
        // The heal is the player's to ask for, never automatic; requireAttackOptions refused it with no Hit Point Die left.
        if (ask.options.lifedrinker?.heal) {
          out.push({ kind: 'hit_die_heal', feature: 'Lifedrinker', note: 'Lifedrinker: a Hit Point Die spent and rolled.' });
        }
        out.push({
          kind: 'stance',
          feature: 'Lifedrinker',
          on: 'self',
          flags: { lifedrinker_used: true },
          note: 'Lifedrinker is spent for this turn.',
        });
      }
      return out;
    },
  },
  {
    index: 'warlock-magical-cunning',
    name: 'Magical Cunning',
    class: 'warlock',
    level: 2,
    resource: { key: 'magical_cunning', label: 'Magical Cunning', per: 'long', max: () => 1 },
    // A one-minute rite: use_action takes it only with no fight running, which useFeatureOutsideCombat is.
    action: (sheet) => ({
      id: 'magical_cunning',
      kind: 'action',
      name: 'Magical Cunning',
      hint: `A 1-minute rite outside a fight: ${
        hasFeature(sheet, 'warlock-eldritch-master') ? 'every' : 'half your'
      } expended Pact Magic slots come back${hasFeature(sheet, 'warlock-eldritch-master') ? '' : ', rounded up'}. Once per Long Rest.`,
      cost: { resource: 'magical_cunning', amount: 1 },
      targets: 'self',
      outside_combat: true,
    }),
    resolve: (ask) => ({
      economy: 'action',
      spend: { resource: 'magical_cunning', amount: 1 },
      pact_slots: hasFeature(ask.sheet, 'warlock-eldritch-master') ? 'all' : 'half',
      text: `${ask.actor.name} performs an esoteric rite, and Pact Magic answers (Magical Cunning${
        hasFeature(ask.sheet, 'warlock-eldritch-master') ? ', Eldritch Master' : ''
      }).`,
    }),
  },
  {
    index: 'warlock-contact-patron',
    name: 'Contact Patron',
    class: 'warlock',
    level: 9,
    dm_applied:
      'Contact Other Plane takes 1 minute to cast, which the spell path (A8b) and spells in the world (SP1) cover; the free casting and the automatic save are yours to narrate until then.',
  },
  {
    index: 'fiend-patron-fiend-spells',
    name: 'Fiend Spells',
    class: 'warlock',
    level: 3,
  },
  {
    index: 'fiend-patron-dark-ones-blessing',
    name: "Dark One's Blessing",
    class: 'warlock',
    level: 3,
    onKill: (ask) => {
      if (!ask.by_me && ask.distance_ft > DARK_ONES_BLESSING_FT) return null;
      if (ask.victim.team === ask.actor.team) return null;
      const amount = Math.max(1, mod(ask.sheet, 'cha') + ask.sheet.level);
      return {
        economy: 'free',
        temp_hp_amount: amount,
        text: `${ask.victim.name} drops and ${ask.actor.name} draws on it: ${amount} temporary hit points (Dark One's Blessing).`,
      };
    },
  },
  {
    index: 'fiend-patron-dark-ones-own-luck',
    name: "Dark One's Own Luck",
    class: 'warlock',
    level: 6,
    resource: {
      key: 'dark_ones_own_luck',
      label: "Dark One's Own Luck",
      per: 'long',
      max: (sheet) => Math.max(1, mod(sheet, 'cha')),
    },
    action: () => ({
      id: 'dark_ones_own_luck',
      kind: 'free',
      name: "Dark One's Own Luck",
      hint: 'Add 1d10 to your next ability check or saving throw; out of a fight, add it to a roll.',
      cost: { resource: 'dark_ones_own_luck', amount: 1 },
      targets: 'self',
    }),
    resolve: (ask) => ({
      economy: 'free',
      spend: { resource: 'dark_ones_own_luck', amount: 1 },
      flags: { dark_ones_luck_ready: true },
      text: `${ask.actor.name} calls on their patron: 1d10 rides on their next ability check or saving throw.`,
    }),
  },
  {
    index: 'fiend-patron-hurl-through-hell',
    name: 'Hurl Through Hell',
    class: 'warlock',
    level: 14,
    resource: { key: 'hurl_through_hell', label: 'Hurl Through Hell', per: 'long', max: () => 1 },
    onHit: (ask) => {
      if (!ask.options.hurl_through_hell || ask.actor.flags.hurl_through_hell_used) return [];
      // The Pact Magic slot pays for it once the use a long rest is gone.
      const spent = leftOf(ask.sheet, 'hurl_through_hell') <= 0;
      const slot = pactSlotLevel(ask.sheet);
      return [
        {
          kind: 'save',
          feature: 'Hurl Through Hell',
          ability: 'cha',
          dc: spellDc(ask.sheet, 'cha'),
          condition: 'incapacitated',
          ends: 'end_of_your_next_turn',
          ...(spent ? { spend_slot: slot } : { spend: { resource: 'hurl_through_hell', amount: 1 } }),
          damage: { expr: '8d10', type: 'psychic', unless_type: 'fiend' },
          note: `Hurl Through Hell: ${ask.target.name} is torn through the Lower Planes${
            spent ? ', paid for with a Pact Magic slot' : ''
          } - 8d10 Psychic damage unless it is a Fiend, and Incapacitated until the end of your next turn, when it reappears.`,
          on_success: 'it stays exactly where it is',
        },
        {
          kind: 'stance',
          feature: 'Hurl Through Hell',
          on: 'self',
          flags: { hurl_through_hell_used: true },
          note: 'Hurl Through Hell is spent for this turn.',
        },
      ];
    },
  },
  {
    index: 'fiend-patron-fiendish-resilience',
    name: 'Fiendish Resilience',
    class: 'warlock',
    level: 10,
    passive: (sheet) => {
      const type = chosenOptions(sheet, 'Fiendish Resilience')[0]?.toLowerCase();
      return {
        ...(type ? { resistances: [type] } : {}),
      };
    },
  },
  {
    index: 'warlock-mystic-arcanum',
    name: 'Mystic Arcanum',
    class: 'warlock',
    level: 11,
    resources: (sheet) =>
      mysticArcanumLevels(sheet.level).map((level) => ({
        key: `mystic_arcanum_${level}`,
        label: `Mystic Arcanum (level ${level})`,
        per: 'long' as const,
        max: 1,
      })),
  },
  epicBoon('warlock'),
  {
    index: 'warlock-eldritch-master',
    name: 'Eldritch Master',
    class: 'warlock',
    level: 20,
    // Applied by Magical Cunning: the rite gives back every expended Pact Magic slot.
  },
];

/** Mystic Arcanum: the spell levels a Warlock of this level holds an arcanum of. */
export const mysticArcanumLevels = (level: number): number[] =>
  [6, 7, 8, 9].filter((spellLevel) => level >= 11 + (spellLevel - 6) * 2);
