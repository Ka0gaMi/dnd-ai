// The Fighter features as engine mechanics; registry.ts files this array in FEATURES.
import type { FeatureHandler } from './types.js';
import { mod, epicBoon } from './shared.js';
import { hasFeature, fightingStylePassive } from './registry.js';

// --- Fighter ------------------------------------------------------------------

export const FIGHTER: FeatureHandler[] = [
  {
    index: 'fighter-fighting-style',
    name: 'Fighting Style',
    class: 'fighter',
    level: 1,
    passive: (sheet) => fightingStylePassive(sheet),
  },
  {
    index: 'fighter-second-wind',
    name: 'Second Wind',
    class: 'fighter',
    level: 1,
    action: (sheet) => ({
      id: 'second_wind',
      kind: 'bonus_action',
      name: 'Second Wind',
      hint: `Regain 1d10 + ${sheet.level} hit points.${
        hasFeature(sheet, 'fighter-tactical-shift')
          ? ' Tactical Shift comes with it: half your Speed without provoking Opportunity Attacks.'
          : ''
      }`,
      cost: { resource: 'second_wind', amount: 1 },
      targets: 'self',
    }),
    resolve: (ask) => ({
      economy: 'bonus_action',
      spend: { resource: 'second_wind', amount: 1 },
      heal_expr: `1d10+${ask.sheet.level}`,
      text: `${ask.actor.name} catches their second wind.`,
      ...(hasFeature(ask.sheet, 'fighter-tactical-shift')
        ? {
            movement_ft: Math.floor(ask.actor.speed / 2),
            movement_no_opportunity_attacks: true,
            notes: ['Tactical Shift: half your Speed without provoking Opportunity Attacks.'],
          }
        : {}),
    }),
  },
  {
    index: 'fighter-action-surge',
    name: 'Action Surge',
    class: 'fighter',
    level: 2,
    action: () => ({
      id: 'action_surge',
      kind: 'free',
      name: 'Action Surge',
      hint: 'One more action this turn, the Magic action excepted.',
      cost: { resource: 'action_surge', amount: 1 },
      targets: 'self',
    }),
    resolve: (ask) => {
      // From level 17 the Fighter has two uses, but the SRD allows only one of them on a turn; the
      // flag is cleared at the turn boundary, so the second use waits for the next turn.
      if (ask.actor.flags.action_surged) {
        throw new Error(
          `${ask.actor.name} has already used Action Surge this turn, and it may be used only once on a turn. The second use has to wait for the next turn.`,
        );
      }
      return {
        economy: 'free',
        spend: { resource: 'action_surge', amount: 1 },
        flags: { action_surged: true },
        text: `${ask.actor.name} surges: one more action this turn, though not the Magic action.`,
      };
    },
  },
  {
    index: 'fighter-tactical-mind',
    name: 'Tactical Mind',
    class: 'fighter',
    level: 2,
    // Outside a fight the roll tool's tactical_mind adds the die; in one it is declared as a stance.
    action: () => ({
      id: 'tactical_mind',
      kind: 'free',
      name: 'Tactical Mind',
      hint: 'Declare it and the next ability check you fail carries 1d10. The Second Wind use is spent only if the die turns the failure into a success, and no hit points come back.',
      cost: { resource: 'second_wind', amount: 1 },
      targets: 'self',
    }),
    resolve: (ask) => ({
      economy: 'free',
      d20_stance: {
        feature: 'Tactical Mind',
        mode: 'add',
        on: ['check'],
        dice: '1d10',
        spend: { resource: 'second_wind', amount: 1 },
        keep_on_failure: true,
      },
      text: `${ask.actor.name} reads the situation: 1d10 goes on their next failed ability check, and a use of Second Wind is spent only if it turns one (Tactical Mind).`,
    }),
  },
  {
    index: 'champion-improved-critical',
    name: 'Improved Critical',
    class: 'fighter',
    level: 3,
    critRange: () => 19,
  },
  {
    index: 'champion-remarkable-athlete',
    name: 'Remarkable Athlete',
    class: 'fighter',
    level: 3,
    // The move after a Critical Hit is paid into the budget that provokes no Opportunity Attacks.
    onHit: (ask) =>
      ask.critical
        ? [
            {
              kind: 'move',
              feature: 'Remarkable Athlete',
              ft: ask.actor.flags.steadied ? 0 : Math.floor(ask.actor.speed / 2),
              no_opportunity_attacks: true,
              note: 'Remarkable Athlete: a Critical Hit, so up to half your Speed without provoking Opportunity Attacks.',
            },
          ]
        : [],
    beforeCheck: (ask) =>
      ask.initiative === true || ask.skill === 'athletics' ? [{ advantage: 'advantage', note: 'Remarkable Athlete' }] : [],
  },
  {
    index: 'fighter-tactical-shift',
    name: 'Tactical Shift',
    class: 'fighter',
    level: 5,
    // Applied by Second Wind: the movement comes with the bonus action that spends it.
  },
  {
    index: 'champion-additional-fighting-style',
    name: 'Additional Fighting Style',
    class: 'fighter',
    level: 7,
    passive: (sheet) => fightingStylePassive(sheet),
  },
  {
    index: 'fighter-indomitable',
    name: 'Indomitable',
    class: 'fighter',
    level: 9,
    resource: {
      key: 'indomitable',
      label: 'Indomitable',
      per: 'long',
      max: (sheet) => (sheet.level >= 17 ? 3 : sheet.level >= 13 ? 2 : 1),
    },
    action: (sheet) => ({
      id: 'indomitable',
      kind: 'free',
      name: 'Indomitable',
      hint: `Declare it and the next saving throw you fail is rolled again with +${sheet.level}; you must use the new roll. The use is spent only when it fires.`,
      cost: { resource: 'indomitable', amount: 1 },
      targets: 'self',
    }),
    resolve: (ask) => ({
      economy: 'free',
      d20_stance: {
        feature: 'Indomitable',
        mode: 'reroll',
        on: ['save'],
        bonus: ask.sheet.level,
        spend: { resource: 'indomitable', amount: 1 },
      },
      text: `${ask.actor.name} sets their jaw: the next saving throw they fail is rerolled with +${ask.sheet.level} (Indomitable).`,
    }),
  },
  {
    index: 'fighter-tactical-master',
    name: 'Tactical Master',
    class: 'fighter',
    level: 9,
    // Applied in the attack: mastery_property swaps the weapon's own property for Push, Sap or Slow, and only
    // on a weapon whose own mastery property the Fighter can use (requireAttackOptions).
  },
  {
    index: 'champion-heroic-warrior',
    name: 'Heroic Warrior',
    class: 'fighter',
    level: 10,
    turnStart: (ask) => ({
      economy: 'free',
      grant_inspiration: true,
      text: `${ask.actor.name} is carried by the thrill of battle: Heroic Warrior gives them Heroic Inspiration.`,
    }),
  },
  {
    index: 'fighter-two-extra-attacks',
    name: 'Two Extra Attacks',
    class: 'fighter',
    level: 11,
    // Applied on the sheet: the level table's extra_attacks is what the Attack action counts.
    passive: () => ({ note: 'Two Extra Attacks: the Attack action swings three times.' }),
  },
  {
    index: 'fighter-studied-attacks',
    name: 'Studied Attacks',
    class: 'fighter',
    level: 13,
    onMiss: (ask) => [
      {
        kind: 'stance',
        feature: 'Studied Attacks',
        on: 'self',
        flags: { studied_target: { target_id: ask.target.id, rounds_left: 2 } },
        note: `Studied Attacks: ${ask.actor.name} learns from the miss and has Advantage on their next attack roll against ${ask.target.name}.`,
      },
    ],
    // The Advantage is spent on the attack roll it moved; the engine clears the flag there.
    beforeAttack: (ask) =>
      ask.actor.flags.studied_target?.target_id === ask.target.id
        ? [{ advantage: 'advantage', note: 'Studied Attacks: you missed this creature last' }]
        : [],
  },
  {
    index: 'champion-superior-critical',
    name: 'Superior Critical',
    class: 'fighter',
    level: 15,
    critRange: () => 18,
  },
  {
    index: 'champion-survivor',
    name: 'Survivor',
    class: 'fighter',
    level: 18,
    turnStart: (ask) => {
      const bloodied = ask.actor.hp_current > 0 && ask.actor.hp_current * 2 <= ask.actor.hp_max;
      if (!bloodied) return null;
      const back = Math.max(1, 5 + mod(ask.sheet, 'con'));
      return {
        economy: 'free',
        heal_amount: back,
        text: `${ask.actor.name} rallies: ${back} hit points back while Bloodied (Survivor).`,
      };
    },
    passive: (sheet) => ({
      note: `Survivor: Advantage on Death Saving Throws, an 18 or better on one counting as a 20, and 5 + ${mod(
        sheet,
        'con',
      )} hit points at the start of each of your turns while you are Bloodied and still standing.`,
    }),
  },
  epicBoon('fighter'),
  {
    index: 'fighter-three-extra-attacks',
    name: 'Three Extra Attacks',
    class: 'fighter',
    level: 20,
    // Applied on the sheet: the level table's extra_attacks is what the Attack action counts.
    passive: () => ({ note: 'Three Extra Attacks: the Attack action swings four times.' }),
  },
];
