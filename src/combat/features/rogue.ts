// The Rogue features as engine mechanics; registry.ts files this array in FEATURES.
import type { FeatureHandler } from './types.js';
import { featureDc, epicBoon } from './shared.js';
import { sneakAttackRiders } from './registry.js';

// --- Rogue --------------------------------------------------------------------

export const ROGUE: FeatureHandler[] = [
  {
    index: 'rogue-expertise',
    name: 'Expertise',
    class: 'rogue',
    level: 1,
    passive: () => ({ note: 'Expertise: the chosen skills already carry double the proficiency bonus on the sheet.' }),
  },
  {
    index: 'rogue-sneak-attack',
    name: 'Sneak Attack',
    class: 'rogue',
    level: 1,
    onHit: (ask) => sneakAttackRiders(ask),
  },
  {
    index: 'rogue-thieves-cant',
    name: "Thieves' Cant",
    class: 'rogue',
    level: 1,
    dm_applied: 'A secret language: narrated, never rolled.',
  },
  {
    index: 'rogue-cunning-action',
    name: 'Cunning Action',
    class: 'rogue',
    level: 2,
    action: () => ({
      id: 'cunning_action',
      kind: 'bonus_action',
      name: 'Cunning Action',
      hint: 'Dash, Disengage or Hide as a Bonus Action.',
      targets: 'self',
    }),
    resolve: (ask) => {
      const option = (ask.option ?? 'dash').toLowerCase();
      return {
        economy: 'bonus_action',
        standard: [option],
        text: `${ask.actor.name} takes the ${option[0]!.toUpperCase()}${option.slice(1)} action as a Bonus Action (Cunning Action).`,
      };
    },
  },
  {
    index: 'rogue-steady-aim',
    name: 'Steady Aim',
    class: 'rogue',
    level: 3,
    action: () => ({
      id: 'steady_aim',
      kind: 'bonus_action',
      name: 'Steady Aim',
      hint: 'Advantage on your next attack roll this turn; your Speed drops to 0 for the rest of it, and you must not have moved yet.',
      targets: 'self',
    }),
    resolve: (ask) => {
      if (ask.actor.flags.moved_this_turn) {
        throw new Error(
          `${ask.actor.name} has already moved this turn, and Steady Aim needs a Rogue who has not. Take it before moving.`,
        );
      }
      return {
        economy: 'bonus_action',
        flags: { steady_aim: true, steadied: true },
        text: `${ask.actor.name} steadies their aim: Advantage on their next attack roll this turn, and Speed 0 until the turn ends.`,
      };
    },
    // The attack roll it rides on spends it; the turn edge clears it unused, so it never reaches another turn.
    beforeAttack: (ask) =>
      ask.actor.flags.steady_aim && !ask.out_of_turn ? [{ advantage: 'advantage', note: 'Steady Aim' }] : [],
  },
  {
    index: 'thief-fast-hands',
    name: 'Fast Hands',
    class: 'rogue',
    level: 3,
    action: () => ({
      id: 'fast_hands',
      kind: 'bonus_action',
      name: 'Fast Hands',
      hint: 'Take the Utilize action as a Bonus Action; its Sleight of Hand half is an out-of-combat check.',
      targets: 'self',
    }),
    resolve: (ask) => ({
      economy: 'bonus_action',
      standard: ['utilize'],
      text: `${ask.actor.name} works an object as a Bonus Action (Fast Hands).`,
    }),
  },
  {
    index: 'thief-second-story-work',
    name: 'Second-Story Work',
    class: 'rogue',
    level: 3,
    dm_applied: 'A Climb Speed and jumping off Dexterity need the movement modes R9 brings.',
  },
  {
    index: 'rogue-cunning-strike',
    name: 'Cunning Strike',
    class: 'rogue',
    level: 5,
    // Applied by Sneak Attack: the dice are taken off its damage before they are rolled.
  },
  {
    index: 'rogue-uncanny-dodge',
    name: 'Uncanny Dodge',
    class: 'rogue',
    level: 5,
    action: () => ({
      id: 'uncanny_dodge',
      kind: 'reaction',
      name: 'Uncanny Dodge',
      hint: 'Halve the damage of an attack you can see coming. Declare it and the next hit this round costs half; the reaction is spent there.',
      targets: 'self',
    }),
    resolve: (ask) => ({
      economy: 'reaction',
      flags: { uncanny_dodge_ready: true },
      text: `${ask.actor.name} braces: the next attack they see coming deals half damage (Uncanny Dodge).`,
    }),
    onDamageTaken: (ask) =>
      ask.actor.flags.uncanny_dodge_ready || ask.actor.reaction_used
        ? null
        : {
            action: 'uncanny_dodge',
            name: 'Uncanny Dodge',
            hint: `${ask.actor.name} may halve the damage of the next attack it sees: use_action {action_name: "uncanny_dodge"} before that attack, which spends its reaction.`,
          },
  },
  {
    index: 'rogue-evasion',
    name: 'Evasion',
    class: 'rogue',
    level: 7,
    // Applied where half-on-a-save damage is worked out.
  },
  {
    index: 'rogue-reliable-talent',
    name: 'Reliable Talent',
    class: 'rogue',
    level: 7,
    // Applied to the checks the engine rolls itself; a check rolled elsewhere is the DM's to floor.
  },
  {
    index: 'thief-supreme-sneak',
    name: 'Supreme Sneak',
    class: 'rogue',
    level: 9,
    // Applied by Sneak Attack and at the turn edge: a Stealth Attack keeps the Hide until the turn's cover test.
    passive: () => ({
      note: 'Supreme Sneak: attack {cunning_strike: ["stealth_attack"]} costs 1d6 while you are hidden, and that hit does not end the Hide; you are seen at the end of the turn unless every enemy finds you behind Three-Quarters or Total Cover.',
    }),
  },
  {
    index: 'rogue-improved-cunning-strike',
    name: 'Improved Cunning Strike',
    class: 'rogue',
    level: 11,
    // Applied by Sneak Attack: two Cunning Strike effects may ride on the same hit.
    passive: () => ({ note: 'Improved Cunning Strike: two Cunning Strike effects on one Sneak Attack, each at its own die cost.' }),
  },
  {
    index: 'thief-use-magic-device',
    name: 'Use Magic Device',
    class: 'rogue',
    level: 13,
    passive: () => ({
      note: 'Use Magic Device: four attunement slots, which the sheet already counts. The 1d6 that saves an item\'s charges and the Spell Scrolls you can read off any level are yours: the engine has no charge roll or scroll casting of its own.',
    }),
  },
  {
    index: 'rogue-devious-strikes',
    name: 'Devious Strikes',
    class: 'rogue',
    level: 14,
    // Applied by Sneak Attack: Daze, Knock Out and Obscure join the Cunning Strike options.
    passive: (sheet) => ({
      note: `Devious Strikes: attack {cunning_strike: ["daze"]} costs 2d6 for a CON save or, on its next turn, only one of moving, taking an action or taking a Bonus Action; ["obscure"] costs 3d6 for a DEX save or Blinded until the end of its next turn, ["knock_out"] 6d6 for a CON save or Unconscious for a minute. DC ${featureDc(
        sheet,
        'dex',
      )}.`,
    }),
  },
  {
    index: 'rogue-slippery-mind',
    name: 'Slippery Mind',
    class: 'rogue',
    level: 15,
    // Applied on the sheet: the Wisdom and Charisma saving throw proficiencies are already on it.
    passive: () => ({ note: 'Slippery Mind: proficiency in Wisdom and Charisma saving throws, already on the sheet.' }),
  },
  {
    index: 'thief-thiefs-reflexes',
    name: "Thief's Reflexes",
    class: 'rogue',
    level: 17,
    dm_applied:
      'Two turns in the first round means one creature standing twice in the initiative order, and the turn order holds one slot per combatant. Take the second turn with out_of_turn calls at initiative minus 10.',
  },
  {
    index: 'rogue-elusive',
    name: 'Elusive',
    class: 'rogue',
    level: 18,
    // Applied where the attack roll is put together: no Advantage against you unless you are Incapacitated.
    passive: () => ({ note: 'Elusive: no attack roll against you has Advantage while you are not Incapacitated.' }),
  },
  epicBoon('rogue'),
  {
    index: 'rogue-stroke-of-luck',
    name: 'Stroke of Luck',
    class: 'rogue',
    level: 20,
    resource: { key: 'stroke_of_luck', label: 'Stroke of Luck', per: 'short', max: () => 1 },
    action: () => ({
      id: 'stroke_of_luck',
      kind: 'free',
      name: 'Stroke of Luck',
      hint: 'Declare it and the next D20 Test of yours that fails - an attack roll, an ability check or a saving throw - turns into a 20. Once per short rest, and the use is spent only when it fires.',
      cost: { resource: 'stroke_of_luck', amount: 1 },
      targets: 'self',
    }),
    resolve: (ask) => ({
      economy: 'free',
      d20_stance: {
        feature: 'Stroke of Luck',
        mode: 'set_20',
        on: ['attack', 'check', 'save'],
        spend: { resource: 'stroke_of_luck', amount: 1 },
      },
      text: `${ask.actor.name} waits on their luck: the next D20 Test they fail becomes a 20 (Stroke of Luck).`,
    }),
  },
];
