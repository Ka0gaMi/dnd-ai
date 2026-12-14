// The Monk features as engine mechanics; registry.ts files this array in FEATURES.
import type { FeatureHandler } from './types.js';
import {
  resourceMax,
  mod,
  featureDc,
  wearingArmor,
  holdingShield,
  monkStance,
  isMonkWeapon,
  isUnarmedStrike,
  MINUTE_ROUNDS,
  spentOf,
  epicBoon,
} from './shared.js';
import { leftOf, hasFeature, turnDone } from './registry.js';

// --- Monk ---------------------------------------------------------------------

export const MONK: FeatureHandler[] = [
  {
    index: 'monk-martial-arts',
    name: 'Martial Arts',
    class: 'monk',
    level: 1,
    passive: (sheet) =>
      monkStance(sheet)
        ? {
            note: `Martial Arts: Unarmed Strikes and Monk weapons roll 1d${resourceMax(sheet, 'martial_arts_die')} and may use Dexterity, and one Unarmed Strike is a Bonus Action.`,
          }
        : { note: 'Martial Arts is off: it needs no armour, no Shield and only Monk weapons in hand.' },
  },
  {
    index: 'monk-unarmored-defense',
    name: 'Unarmored Defense',
    class: 'monk',
    level: 1,
    passive: (sheet) =>
      wearingArmor(sheet) || holdingShield(sheet)
        ? null
        : { note: `Unarmored Defense: 10 + DEX + WIS (+${mod(sheet, 'wis')} from WIS) with no armour and no Shield.` },
  },
  {
    index: 'monk-monks-focus',
    name: "Monk's Focus",
    class: 'monk',
    level: 2,
    action: (sheet) => [
      {
        id: 'flurry_of_blows',
        kind: 'bonus_action',
        name: 'Flurry of Blows',
        hint: `1 Focus Point for ${
          hasFeature(sheet, 'monk-heightened-focus') ? 'three' : 'two'
        } Unarmed Strikes as a Bonus Action; make each as part of the Flurry.`,
        cost: { resource: 'focus_points', amount: 1 },
        targets: 'self',
      },
      {
        id: 'patient_defense',
        kind: 'bonus_action',
        name: 'Patient Defense',
        hint: 'Disengage as a Bonus Action for nothing, or option "focus" (1 Focus Point) for Disengage and Dodge both.',
        targets: 'self',
      },
      {
        id: 'step_of_the_wind',
        kind: 'bonus_action',
        name: 'Step of the Wind',
        hint: 'Dash as a Bonus Action for nothing, or option "focus" (1 Focus Point) for Disengage and Dash both, with your jump distance doubled for the turn.',
        targets: 'self',
      },
    ],
    resolve: (ask) => {
      const paid = (ask.option ?? '').toLowerCase() === 'focus';
      const focus = paid ? { spend: { resource: 'focus_points', amount: 1 } } : {};
      if (ask.action_id === 'patient_defense') {
        return {
          economy: 'bonus_action',
          ...focus,
          standard: paid ? ['disengage', 'dodge'] : ['disengage'],
          // Heightened Focus pays only when a Focus Point is spent, never on the free half.
          ...(paid && hasFeature(ask.sheet, 'monk-heightened-focus')
            ? { temp_hp_expr: `2d${resourceMax(ask.sheet, 'martial_arts_die')}` }
            : {}),
          text: paid
            ? `${ask.actor.name} settles into Patient Defense: the Disengage and Dodge actions both, for 1 Focus Point.`
            : `${ask.actor.name} takes Patient Defense: the Disengage action as a Bonus Action.`,
        };
      }
      if (ask.action_id === 'step_of_the_wind') {
        return {
          economy: 'bonus_action',
          ...focus,
          standard: paid ? ['disengage', 'dash'] : ['dash'],
          text: paid
            ? `${ask.actor.name} steps with the wind: the Disengage and Dash actions both, for 1 Focus Point.`
            : `${ask.actor.name} steps with the wind: the Dash action as a Bonus Action.`,
          ...(paid ? { notes: ['Step of the Wind: your jump distance is doubled for the turn.'] } : {}),
        };
      }
      const strikes = hasFeature(ask.sheet, 'monk-heightened-focus') ? 3 : 2;
      return {
        economy: 'bonus_action',
        spend: { resource: 'focus_points', amount: 1 },
        flags: { flurry_strikes: strikes },
        text: `${ask.actor.name} unleashes a Flurry of Blows: ${strikes} Unarmed Strikes, each free of the Attack action.`,
        dm_note: 'Make each with attack {flurry: true}.',
      };
    },
  },
  {
    index: 'monk-unarmored-movement',
    name: 'Unarmored Movement',
    class: 'monk',
    level: 2,
    passive: (sheet) => {
      const bonus = resourceMax(sheet, 'unarmored_movement');
      if (bonus <= 0 || wearingArmor(sheet) || holdingShield(sheet)) return null;
      return { note: `Unarmored Movement: +${bonus} ft with no armour and no Shield.` };
    },
  },
  {
    index: 'monk-uncanny-metabolism',
    name: 'Uncanny Metabolism',
    class: 'monk',
    level: 2,
    resource: { key: 'uncanny_metabolism', label: 'Uncanny Metabolism', per: 'long', max: () => 1 },
    action: (sheet) => ({
      id: 'uncanny_metabolism',
      kind: 'free',
      name: 'Uncanny Metabolism',
      hint: `On the round initiative was rolled: every Focus Point back, and 1d${resourceMax(sheet, 'martial_arts_die')} + ${sheet.level} hit points. Once per long rest.`,
      cost: { resource: 'uncanny_metabolism', amount: 1 },
      targets: 'self',
    }),
    resolve: (ask) => {
      if (ask.round !== 1) {
        throw new Error(
          `Uncanny Metabolism fires when you roll Initiative, so it is taken in round 1; this is round ${ask.round}.`,
        );
      }
      return {
      economy: 'free',
      spend: { resource: 'uncanny_metabolism', amount: 1 },
      restore_focus: true,
      heal_expr: `1d${resourceMax(ask.sheet, 'martial_arts_die')}+${ask.sheet.level}`,
      text: `${ask.actor.name} draws on their uncanny metabolism: every Focus Point back, and wounds close.`,
      };
    },
  },
  {
    index: 'monk-deflect-attacks',
    name: 'Deflect Attacks',
    class: 'monk',
    level: 3,
    action: (sheet) => ({
      id: 'deflect_attacks',
      kind: 'reaction',
      name: 'Deflect Attacks',
      hint: `Take 1d10 + ${mod(sheet, 'dex')} + ${sheet.level} off a bludgeoning, piercing or slashing hit. Declare it and the next such hit is softened; the reaction is spent there. A hit taken to 0 offers 1 Focus Point to throw the force back.`,
      targets: 'self',
    }),
    resolve: (ask) => ({
      economy: 'reaction',
      flags: { deflect_ready: true },
      text: `${ask.actor.name} sets themselves to deflect: the next bludgeoning, piercing or slashing hit is cut by 1d10 + ${mod(ask.sheet, 'dex')} + ${ask.sheet.level} (Deflect Attacks).`,
    }),
    onDamageTaken: (ask) => {
      if (ask.actor.flags.deflect_ready || ask.actor.reaction_used) return null;
      const physical = ['bludgeoning', 'piercing', 'slashing'];
      // Deflect Energy, at level 13, takes the damage type out of it altogether.
      if (ask.damage_type && !physical.includes(ask.damage_type.toLowerCase()) && !hasFeature(ask.sheet, 'monk-deflect-energy')) {
        return null;
      }
      return {
        action: 'deflect_attacks',
        name: 'Deflect Attacks',
        hint: `${ask.actor.name} may spend its reaction to take 1d10 + ${mod(ask.sheet, 'dex')} + ${ask.sheet.level} off the next such hit: use_action {action_name: "deflect_attacks"} before that attack.`,
      };
    },
  },
  {
    index: 'open-hand-technique',
    name: 'Open Hand Technique',
    class: 'monk',
    level: 3,
    // Chosen with attack {flurry: true, open_hand}; refused before the roll without both (requireAttackOptions).
    onHit: (ask) => {
      const chosen = ask.options.open_hand;
      if (!ask.options.flurry) return [];
      if (!chosen) {
        return [
          {
            kind: 'note',
            feature: 'Open Hand Technique',
            note: 'Open Hand Technique: a Flurry hit may Addle, Push or Topple its target; none was named for this one.',
            dm_note: 'Name it on the swing: attack {flurry: true, open_hand: "addle" | "push" | "topple"}.',
          },
        ];
      }
      const dc = featureDc(ask.sheet, 'wis');
      if (chosen === 'addle') {
        return [
          {
            kind: 'stance',
            feature: 'Open Hand Technique',
            on: 'target',
            flags: {
              no_opportunity_attacks: { feature: 'Open Hand Technique (Addle)', until_start_of: ask.target.id },
              opportunity_against: undefined,
            },
            note: `Open Hand Technique (Addle): ${ask.target.name} can't make Opportunity Attacks until the start of its next turn.`,
          },
        ];
      }
      if (chosen === 'push') {
        return [
          {
            kind: 'save_push',
            feature: 'Open Hand Technique',
            ability: 'str',
            dc,
            ft: 15,
            note: `Open Hand Technique (Push): STR save DC ${dc} or pushed 15 ft away.`,
          },
        ];
      }
      return [
        {
          kind: 'save',
          feature: 'Open Hand Technique',
          ability: 'dex',
          dc,
          condition: 'prone',
          ends: 'manual',
          note: `Open Hand Technique (Topple): DEX save DC ${dc} or Prone.`,
        },
      ];
    },
  },
  {
    index: 'monk-slow-fall',
    name: 'Slow Fall',
    class: 'monk',
    level: 4,
    dm_applied: 'Falling damage arrives with R9; there is nothing yet for the reaction to reduce.',
  },
  {
    index: 'monk-stunning-strike',
    name: 'Stunning Strike',
    class: 'monk',
    level: 5,
    onHit: (ask) => {
      if (!ask.options.stunning_strike) return [];
      if (ask.actor.flags.stunning_strike_used) return [];
      if (!isUnarmedStrike(ask.action) && !isMonkWeapon(ask.weapon)) return [];
      return [
        {
          kind: 'save',
          feature: 'Stunning Strike',
          spend: { resource: 'focus_points', amount: 1 },
          ability: 'con',
          dc: featureDc(ask.sheet, 'wis'),
          condition: 'stunned',
          ends: 'start_of_your_next_turn',
          on_success:
            'its Speed is halved until the start of your next turn, and the next attack roll against it before then has Advantage',
          on_success_flags: { stunning_strike_saved: { by_id: ask.actor.id, advantage: true } },
          note: 'Stunning Strike: 1 Focus Point for a CON save against the Stunned condition.',
        },
        {
          kind: 'stance',
          feature: 'Stunning Strike',
          on: 'self',
          flags: { stunning_strike_used: true },
          note: 'Stunning Strike is spent for this turn.',
        },
      ];
    },
  },
  {
    index: 'monk-empowered-strikes',
    name: 'Empowered Strikes',
    class: 'monk',
    level: 6,
    // Applied in the attack: empowered_strike turns an Unarmed Strike's damage to Force.
  },
  {
    index: 'open-hand-wholeness-of-body',
    name: 'Wholeness of Body',
    class: 'monk',
    level: 6,
    resource: {
      key: 'wholeness_of_body',
      label: 'Wholeness of Body',
      per: 'long',
      max: (sheet) => Math.max(1, mod(sheet, 'wis')),
    },
    action: (sheet) => ({
      id: 'wholeness_of_body',
      kind: 'bonus_action',
      name: 'Wholeness of Body',
      hint: `Regain 1d${resourceMax(sheet, 'martial_arts_die')} + ${mod(sheet, 'wis')} hit points, at least 1.`,
      cost: { resource: 'wholeness_of_body', amount: 1 },
      targets: 'self',
    }),
    resolve: (ask) => ({
      economy: 'bonus_action',
      spend: { resource: 'wholeness_of_body', amount: 1 },
      heal_expr: `1d${resourceMax(ask.sheet, 'martial_arts_die')}${mod(ask.sheet, 'wis') >= 0 ? '+' : ''}${mod(ask.sheet, 'wis')}`,
      text: `${ask.actor.name} knits themselves back together (Wholeness of Body).`,
    }),
  },
  {
    index: 'monk-evasion',
    name: 'Evasion',
    class: 'monk',
    level: 7,
    // Applied where half-on-a-save damage is worked out.
  },
  {
    index: 'monk-acrobatic-movement',
    name: 'Acrobatic Movement',
    class: 'monk',
    level: 9,
    dm_applied: 'Running up walls and across water needs the movement modes R9 brings.',
  },
  {
    index: 'monk-heightened-focus',
    name: 'Heightened Focus',
    class: 'monk',
    level: 10,
    // Applied by Monk's Focus: Flurry of Blows throws a third strike.
  },
  {
    index: 'monk-self-restoration',
    name: 'Self-Restoration',
    class: 'monk',
    level: 10,
    turnEnd: (ask) => {
      const shed = ['charmed', 'frightened', 'poisoned'].find((c) => ask.actor.conditions.includes(c));
      if (!shed) return null;
      return {
        economy: 'free',
        remove_conditions: [shed],
        text: `${ask.actor.name} shrugs off ${shed} through sheer force of will (Self-Restoration).`,
      };
    },
  },
  {
    index: 'open-hand-fleet-step',
    name: 'Fleet Step',
    class: 'monk',
    level: 11,
    action: () => ({
      id: 'fleet_step',
      kind: 'free',
      name: 'Fleet Step',
      hint: 'Right after any Bonus Action other than Step of the Wind, take Step of the Wind as well: the Dash action, free of your Bonus Action, or option "focus" (1 Focus Point) for Disengage and Dash both, with your jump distance doubled for the turn.',
      targets: 'self',
    }),
    resolve: (ask) => {
      if (!ask.actor.bonus_used) {
        throw new Error(
          `Fleet Step follows a Bonus Action, and ${ask.actor.name} has not taken one this turn. Spend the Bonus Action first.`,
        );
      }
      // Fleet Step takes Step of the Wind, and Step of the Wind has both halves.
      const paid = (ask.option ?? '').toLowerCase() === 'focus';
      return {
        economy: 'free',
        ...(paid ? { spend: { resource: 'focus_points', amount: 1 } } : {}),
        standard: paid ? ['disengage', 'dash'] : ['dash'],
        text: paid
          ? `${ask.actor.name} steps with the wind on the heels of their Bonus Action: the Disengage and Dash actions both, for 1 Focus Point (Fleet Step).`
          : `${ask.actor.name} steps with the wind on the heels of their Bonus Action: the Dash action for nothing (Fleet Step).`,
        ...(paid ? { notes: ['Step of the Wind: your jump distance is doubled for the turn.'] } : {}),
      };
    },
  },
  {
    index: 'monk-deflect-energy',
    name: 'Deflect Energy',
    class: 'monk',
    level: 13,
    // Applied by Deflect Attacks: the damage type no longer has to be bludgeoning, piercing or slashing.
    passive: () => ({ note: 'Deflect Energy: Deflect Attacks works against damage of any type.' }),
  },
  {
    index: 'monk-disciplined-survivor',
    name: 'Disciplined Survivor',
    class: 'monk',
    level: 14,
    action: () => ({
      id: 'disciplined_survivor',
      kind: 'free',
      name: 'Disciplined Survivor',
      hint: 'Declare it and the next saving throw you fail is rolled again for 1 Focus Point; you must use the new roll. The point is spent only when it fires.',
      cost: { resource: 'focus_points', amount: 1 },
      targets: 'self',
    }),
    resolve: (ask) => ({
      economy: 'free',
      d20_stance: {
        feature: 'Disciplined Survivor',
        mode: 'reroll',
        on: ['save'],
        spend: { resource: 'focus_points', amount: 1 },
      },
      text: `${ask.actor.name} steadies themselves: the next saving throw they fail is rerolled for 1 Focus Point (Disciplined Survivor).`,
    }),
    passive: () => ({ note: 'Disciplined Survivor: proficiency in every saving throw, already on the sheet.' }),
  },
  {
    index: 'monk-perfect-focus',
    name: 'Perfect Focus',
    class: 'monk',
    level: 15,
    onInitiative: (ask) => {
      const left = leftOf(ask.sheet, 'focus_points');
      if (left > 3) return null;
      const back = Math.min(spentOf(ask.sheet, 'focus_points'), 4 - left);
      if (back <= 0) return null;
      return {
        economy: 'free',
        restore_resource: { key: 'focus_points', amount: back },
        text: `${ask.actor.name} rolls Initiative with ${left} Focus Points and comes back up to 4 (Perfect Focus).`,
      };
    },
  },
  {
    index: 'open-hand-quivering-palm',
    name: 'Quivering Palm',
    class: 'monk',
    level: 17,
    onHit: (ask) => {
      if (!ask.options.quivering_palm) return [];
      return [
        {
          kind: 'stance',
          feature: 'Quivering Palm',
          on: 'target',
          spend: { resource: 'focus_points', amount: 4 },
          flags: { quivering_palm: { monk_id: ask.actor.id } },
          note: `Quivering Palm: lethal vibrations settle into ${ask.target.name} for ${ask.sheet.level} days. End them when the time comes.`,
          dm_note: 'End them with use_action {action_name: "quivering_palm_end"}.',
        },
        {
          kind: 'stance',
          feature: 'Quivering Palm',
          on: 'self',
          flags: { quivering_palm_used: true },
          note: 'Quivering Palm is set for this turn.',
        },
      ];
    },
    action: (sheet) => ({
      id: 'quivering_palm',
      kind: 'action',
      name: 'Quivering Palm (end the vibrations)',
      hint: `The creature carrying your vibrations makes a CON save against DC ${featureDc(
        sheet,
        'wis',
      )} and takes 10d12 Force damage, half as much on a success. Set them with an Unarmed Strike, for 4 Focus Points.`,
      targets: 'creature',
    }),
    resolve: (ask) => {
      const carrying = ask.combatants.find((c) => c.flags.quivering_palm?.monk_id === ask.actor.id && c.alive);
      if (!carrying) {
        throw new Error(
          `Nobody in this fight carries ${ask.actor.name}'s Quivering Palm. Land an Unarmed Strike with attack {quivering_palm: true} first.`,
        );
      }
      if (ask.target && ask.target.id !== carrying.id) {
        throw new Error(`${carrying.name} is the one carrying your vibrations, not ${ask.target.name}.`);
      }
      if (!ask.target) {
        throw new Error(`Quivering Palm ends on the creature carrying it: pass target_id ${carrying.id} (${carrying.name}).`);
      }
      return {
        economy: 'action',
        save: {
          ability: 'con',
          dc: featureDc(ask.sheet, 'wis'),
          target_ids: [carrying.id],
          damage_expr: '10d12',
          damage_type: 'force',
          half_on_save: true,
        },
        target_flags: { quivering_palm: undefined },
        text: `${ask.actor.name} ends the vibrations in ${carrying.name} (Quivering Palm).`,
      };
    },
  },
  {
    index: 'monk-superior-defense',
    name: 'Superior Defense',
    class: 'monk',
    level: 18,
    action: () => ({
      id: 'superior_defense',
      kind: 'free',
      name: 'Superior Defense',
      hint: '3 Focus Points at the start of your turn: Resistance to every damage type but Force for 1 minute, or until you are Incapacitated.',
      cost: { resource: 'focus_points', amount: 3 },
      targets: 'self',
    }),
    resolve: (ask) => {
      // "At the start of your turn": on the Monk's own turn, before it has moved, acted or rolled to attack.
      if (ask.out_of_turn) {
        throw new Error(
          `Superior Defense is taken at the start of ${ask.actor.name}'s own turn, not out of turn. Call use_action {action_name: "superior_defense"} first thing on their next turn.`,
        );
      }
      const done = turnDone(ask.actor);
      const did = [
        ...(done.move ? ['moved'] : []),
        ...(done.action ? ['taken an action'] : []),
        ...(done.bonus ? ['taken a Bonus Action'] : []),
        ...(done.attack ? ['made an attack roll'] : []),
      ];
      if (did.length > 0) {
        throw new Error(
          `Superior Defense is taken at the start of ${ask.actor.name}'s turn, and they have already ${did.join(' and ')}. Call use_action {action_name: "superior_defense"} first thing on their next turn.`,
        );
      }
      return {
        economy: 'free',
        spend: { resource: 'focus_points', amount: 3 },
        flags: { superior_defense: { rounds_left: MINUTE_ROUNDS } },
        text: `${ask.actor.name} bolsters themselves: Resistance to all damage except Force for 1 minute (Superior Defense).`,
      };
    },
  },
  epicBoon('monk'),
  {
    index: 'monk-body-and-mind',
    name: 'Body and Mind',
    class: 'monk',
    level: 20,
    passive: (sheet) => ({
      note: `Body and Mind: Dexterity ${sheet.abilities.dex?.score ?? 10} and Wisdom ${
        sheet.abilities.wis?.score ?? 10
      }, each raised 4 by the feature itself when level 20 arrived.`,
    }),
  },
];
