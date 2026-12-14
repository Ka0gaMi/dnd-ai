// The Cleric features as engine mechanics; registry.ts files this array in FEATURES.
import { distanceBetween } from '../grid.js';
import type { Combatant } from '../state.js';
import type { FeatureCost, ResolveAsk, FeatureHandler } from './types.js';
import { mod, signed, chose, spellDc, onClassList, isCantrip, epicBoon } from './shared.js';
import { hasFeature } from './registry.js';

// --- Cleric -------------------------------------------------------------------

const CHANNEL_FT = 30;

/** Divine Spark's dice: 1d8, and one more at levels 7, 13 and 18. */
const divineSparkDice = (level: number): number => (level >= 18 ? 4 : level >= 13 ? 3 : level >= 7 ? 2 : 1);

const undeadWithin = (ask: ResolveAsk, ft: number): Combatant[] =>
  ask.combatants.filter(
    (c) =>
      c.id !== ask.actor.id &&
      c.alive &&
      c.hp_current > 0 &&
      distanceBetween(ask.actor, c) <= ft &&
      /undead/i.test(c.stat_block?.type ?? ''),
  );

export const CLERIC: FeatureHandler[] = [
  {
    index: 'cleric-divine-order',
    name: 'Divine Order',
    class: 'cleric',
    level: 1,
    checkBonus: (ask) => {
      if (!chose(ask.sheet, 'Divine Order', 'Thaumaturge')) return null;
      if (ask.skill !== 'arcana' && ask.skill !== 'religion') return null;
      const bonus = Math.max(1, mod(ask.sheet, 'wis'));
      return { bonus, note: `Divine Order (Thaumaturge): +${bonus}` };
    },
    passive: (sheet) =>
      chose(sheet, 'Divine Order', 'Protector')
        ? { note: 'Divine Order (Protector): Martial weapons and Heavy armour training, both already on the sheet.' }
        : {
            note: `Divine Order (Thaumaturge): +${Math.max(
              1,
              mod(sheet, 'wis'),
            )} on Intelligence (Arcana) and Intelligence (Religion) checks. The extra Cleric cantrip has no column in the level table, so it is yours to hand over.`,
          },
  },
  {
    index: 'cleric-channel-divinity',
    name: 'Channel Divinity',
    class: 'cleric',
    level: 2,
    action: (sheet) => [
      {
        id: 'divine_spark',
        kind: 'action',
        name: 'Divine Spark',
        hint: `A creature within ${CHANNEL_FT} ft: roll ${divineSparkDice(sheet.level)}d8 + ${mod(
          sheet,
          'wis',
        )} and either heal it (option "heal") or force a CON save for Radiant (option "radiant") or Necrotic (option "necrotic") damage, half on a success.`,
        cost: { resource: 'channel_divinity', amount: 1 },
        targets: 'creature',
      },
      {
        id: 'turn_undead',
        kind: 'action',
        name: 'Turn Undead',
        hint: `Every Undead within ${CHANNEL_FT} ft makes a WIS save against DC ${spellDc(
          sheet,
          'wis',
        )} or is Frightened and Incapacitated for 1 minute, until it takes damage.${
          hasFeature(sheet, 'cleric-sear-undead')
            ? ` Sear Undead burns each one that fails for ${Math.max(1, mod(sheet, 'wis'))}d8 Radiant damage.`
            : ''
        }`,
        cost: { resource: 'channel_divinity', amount: 1 },
        targets: 'self',
      },
    ],
    resolve: (ask) => {
      const cost: FeatureCost = { resource: 'channel_divinity', amount: 1 };
      if (ask.action_id === 'turn_undead') {
        const undead = undeadWithin(ask, CHANNEL_FT);
        if (undead.length === 0) {
          throw new Error(
            `There is no Undead within ${CHANNEL_FT} ft of ${ask.actor.name}, so Turn Undead has nothing to censure.`,
          );
        }
        const searing = hasFeature(ask.sheet, 'cleric-sear-undead');
        return {
          economy: 'action',
          spend: cost,
          save: {
            ability: 'wis',
            dc: spellDc(ask.sheet, 'wis'),
            target_ids: undead.map((c) => c.id),
            conditions: ['frightened', 'incapacitated'],
            ends: 'minute',
            ends_on_damage: true,
            ...(searing
              ? {
                  extra_expr: `${Math.max(1, mod(ask.sheet, 'wis'))}d8`,
                  extra_type: 'radiant',
                  extra_note: 'Sear Undead',
                }
              : {}),
          },
          text: `${ask.actor.name} presents their Holy Symbol and censures the Undead: ${undead
            .map((c) => c.name)
            .join(', ')} within ${CHANNEL_FT} ft.`,
          notes: [
            'A turned creature flees as far from you as it can for the whole minute; no repeat save ends it, but any damage does.',
          ],
        };
      }
      const target = ask.target;
      if (!target || target.id === ask.actor.id) {
        throw new Error('Divine Spark points at another creature you can see: name it with target_id.');
      }
      const away = distanceBetween(ask.actor, target);
      if (away > CHANNEL_FT) throw new Error(`${target.name} is ${away} ft away, and Divine Spark reaches ${CHANNEL_FT} ft.`);
      const expr = `${divineSparkDice(ask.sheet.level)}d8${signed(mod(ask.sheet, 'wis'))}`;
      const option = (ask.option ?? 'heal').toLowerCase();
      if (option === 'heal') {
        return {
          economy: 'action',
          spend: cost,
          heals: [{ target_id: target.id, expr }],
          text: `${ask.actor.name} focuses divine energy into ${target.name} (Divine Spark).`,
        };
      }
      const type = option === 'necrotic' ? 'necrotic' : 'radiant';
      return {
        economy: 'action',
        spend: cost,
        save: {
          ability: 'con',
          dc: spellDc(ask.sheet, 'wis'),
          target_ids: [target.id],
          damage_expr: expr,
          damage_type: type,
          half_on_save: true,
        },
        text: `${ask.actor.name} sears ${target.name} with divine energy (Divine Spark, ${type}).`,
      };
    },
  },
  {
    index: 'cleric-sear-undead',
    name: 'Sear Undead',
    class: 'cleric',
    level: 5,
    // Applied by Turn Undead: the Radiant damage rides on the save the Channel Divinity forces.
  },
  {
    index: 'cleric-blessed-strikes',
    name: 'Blessed Strikes',
    class: 'cleric',
    level: 7,
    onHit: (ask) => {
      if (!chose(ask.sheet, 'Blessed Strikes', 'Divine Strike')) return [];
      if (!ask.weapon || ask.actor.flags.divine_strike_used) return [];
      const type = ask.feature.mechanics?.options?.includes('Necrotic') ? 'necrotic' : 'radiant';
      const dice = hasFeature(ask.sheet, 'cleric-improved-blessed-strikes') ? '2d8' : '1d8';
      return [
        {
          kind: 'damage',
          feature: 'Divine Strike',
          dice,
          damage_type: type,
          note: `Divine Strike: ${dice} extra ${type} damage, once on each of your turns.`,
        },
        {
          kind: 'stance',
          feature: 'Divine Strike',
          on: 'self',
          flags: { divine_strike_used: true },
          note: 'Divine Strike is spent for this turn.',
        },
      ];
    },
    onSpellDamage: (ask) => {
      if (!chose(ask.sheet, 'Blessed Strikes', 'Potent Spellcasting')) return [];
      if (!isCantrip(ask.spell) || !onClassList(ask.spell, 'cleric')) return [];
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
    passive: (sheet) => ({
      note: chose(sheet, 'Blessed Strikes', 'Potent Spellcasting')
        ? `Blessed Strikes (Potent Spellcasting): +${mod(sheet, 'wis')} damage on every Cleric cantrip.`
        : 'Blessed Strikes (Divine Strike): 1d8 extra Radiant damage on one weapon hit each turn.',
    }),
  },
  {
    index: 'cleric-divine-intervention',
    name: 'Divine Intervention',
    class: 'cleric',
    level: 10,
    resource: { key: 'divine_intervention', label: 'Divine Intervention', per: 'long', max: () => 1 },
    passive: () => ({
      note: 'Divine Intervention: once per long rest, cast any Cleric spell of level 5 or lower with no slot and no Material components - use_action {spell, free_cast: "divine_intervention"}.',
    }),
  },
  {
    index: 'cleric-improved-blessed-strikes',
    name: 'Improved Blessed Strikes',
    class: 'cleric',
    level: 14,
    // Divine Strike's own dice are read off this feature by Blessed Strikes; the vitality is here.
    onSpellDamage: (ask) => {
      if (!chose(ask.sheet, 'Blessed Strikes', 'Potent Spellcasting')) return [];
      if (!isCantrip(ask.spell) || !onClassList(ask.spell, 'cleric')) return [];
      const temp = Math.max(0, mod(ask.sheet, 'wis') * 2);
      if (temp <= 0) return [];
      return [
        {
          kind: 'temp_hp',
          feature: 'Improved Blessed Strikes',
          amount: temp,
          on: 'self',
          once_per_cast: true,
          note: `Improved Blessed Strikes: ${temp} temporary hit points. The SRD lets them go to any creature within 60 ft; these land on the caster unless you move them.`,
        },
      ];
    },
    passive: (sheet) =>
      chose(sheet, 'Blessed Strikes', 'Potent Spellcasting')
        ? { note: `Improved Blessed Strikes: a Cleric cantrip that deals damage also grants ${Math.max(0, mod(sheet, 'wis') * 2)} temporary hit points.` }
        : { note: 'Improved Blessed Strikes: Divine Strike deals 2d8.' },
  },
  epicBoon('cleric'),
  {
    index: 'cleric-greater-divine-intervention',
    name: 'Greater Divine Intervention',
    class: 'cleric',
    level: 20,
    passive: () => ({
      note: 'Greater Divine Intervention: Divine Intervention may call for Wish - use_action {spell: "Wish", free_cast: "divine_intervention"}. It then takes 2d4 long rests to come back, which is yours to count.',
    }),
  },
  {
    index: 'life-domain-spells',
    name: 'Life Domain Spells',
    class: 'cleric',
    level: 3,
    passive: () => ({ note: 'Life Domain Spells: the domain spells are always prepared, and sit on the spell list already.' }),
  },
  {
    index: 'life-disciple-of-life',
    name: 'Disciple of Life',
    class: 'cleric',
    level: 3,
    onHeal: (ask) => {
      if (ask.spell.slot_level === null) return [];
      const bonus = 2 + ask.spell.slot_level;
      return [{ feature: 'Disciple of Life', bonus, note: `Disciple of Life: +${bonus} hit points.` }];
    },
  },
  {
    index: 'life-preserve-life',
    name: 'Preserve Life',
    class: 'cleric',
    level: 3,
    action: (sheet) => ({
      id: 'preserve_life',
      kind: 'action',
      name: 'Preserve Life',
      hint: `Spend a Channel Divinity for ${sheet.level * 5} hit points, divided among the Bloodied creatures within ${CHANNEL_FT} ft (yourself and any other creature included) and never above half their hit point maximum. Name one to pour it all into them.`,
      cost: { resource: 'channel_divinity', amount: 1 },
      targets: 'creature',
    }),
    resolve: (ask) => {
      const pool = ask.sheet.level * 5;
      const room = (c: Combatant): number => Math.max(0, Math.floor(c.hp_max / 2) - c.hp_current);
      // "Choose Bloodied creatures within 30 feet of yourself (which can include you)": any of them, not just allies.
      const bloodied = (ask.target ? [ask.target] : ask.combatants).filter(
        (c) =>
          c.alive &&
          distanceBetween(ask.actor, c) <= CHANNEL_FT &&
          c.hp_current * 2 <= c.hp_max &&
          room(c) > 0,
      );
      if (bloodied.length === 0) {
        throw new Error(
          `Preserve Life heals Bloodied creatures within ${CHANNEL_FT} ft up to half their hit points, and there is none to heal.`,
        );
      }
      let left = pool;
      const heals: Array<{ target_id: number; amount: number }> = [];
      for (const c of [...bloodied].sort((a, b) => room(b) - room(a))) {
        const amount = Math.min(left, room(c));
        if (amount <= 0) continue;
        heals.push({ target_id: c.id, amount });
        left -= amount;
      }
      return {
        economy: 'action',
        spend: { resource: 'channel_divinity', amount: 1 },
        heals,
        text: `${ask.actor.name} pours out healing energy (Preserve Life): ${pool - left} of ${pool} hit points spent.`,
      };
    },
  },
  {
    index: 'life-supreme-healing',
    name: 'Supreme Healing',
    class: 'cleric',
    level: 17,
    // Applied where the healing dice are rolled: each die comes up at its highest face instead.
    passive: () => ({
      note: 'Supreme Healing: the dice of your healing spells and of your Channel Divinity are not rolled - each counts as its highest number.',
    }),
  },
  {
    index: 'life-blessed-healer',
    name: 'Blessed Healer',
    class: 'cleric',
    level: 6,
    onHeal: (ask) => {
      if (ask.spell.slot_level === null || ask.target.id === ask.actor.id) return [];
      const back = 2 + ask.spell.slot_level;
      return [{ feature: 'Blessed Healer', self_heal: back, note: `Blessed Healer: ${back} hit points back to the caster.` }];
    },
  },
];
