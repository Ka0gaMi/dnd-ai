// The Ranger features as engine mechanics; registry.ts files this array in FEATURES.
import type { FeatureHandler } from './types.js';
import { resourceMax, mod, heavyArmor, signed, epicBoon } from './shared.js';
import { fightingStylePassive, defensiveTactic } from './registry.js';

// --- Ranger -------------------------------------------------------------------

export const RANGER: FeatureHandler[] = [
  {
    index: 'ranger-favored-enemy',
    name: 'Favored Enemy',
    class: 'ranger',
    level: 1,
    resource: {
      key: 'favored_enemies',
      label: 'Favored Enemy',
      per: 'long',
      max: (sheet) => resourceMax(sheet, 'favored_enemies'),
    },
    passive: (sheet) => ({
      note: `Favored Enemy: Hunter's Mark is always prepared, and ${resourceMax(
        sheet,
        'favored_enemies',
      )} castings a long rest cost no slot - cast it with use_action {spell: "Hunter's Mark", target_id}.`,
    }),
  },
  {
    index: 'ranger-fighting-style',
    name: 'Fighting Style',
    class: 'ranger',
    level: 2,
    passive: (sheet) => fightingStylePassive(sheet),
  },
  {
    index: 'ranger-deft-explorer',
    name: 'Deft Explorer',
    class: 'ranger',
    level: 2,
    passive: () => ({ note: 'Deft Explorer: the chosen skill already carries Expertise on the sheet.' }),
  },
  {
    index: 'hunter-hunters-lore',
    name: "Hunter's Lore",
    class: 'ranger',
    level: 3,
    action: () => ({
      id: 'hunters_lore',
      kind: 'free',
      name: "Hunter's Lore",
      hint: "Name the creature your Hunter's Mark is on and learn its Immunities, Resistances and Vulnerabilities; it costs nothing.",
      targets: 'creature',
    }),
    resolve: (ask) => ({
      economy: 'free',
      read_traits: true,
      text: `${ask.actor.name} reads the strengths and weaknesses of ${(ask.target ?? ask.actor).name}.`,
    }),
  },
  {
    index: 'hunter-hunters-prey',
    name: "Hunter's Prey",
    class: 'ranger',
    level: 3,
    onHit: (ask) => {
      // Horde Breaker is the other option; a second attack against a second creature is the DM's to call.
      const option = (ask.feature.mechanics?.options ?? [])[0] ?? 'Colossus Slayer';
      if (!/colossus/i.test(option)) {
        return [
          {
            kind: 'note',
            feature: "Hunter's Prey",
            note: `Horde Breaker: once this turn ${ask.actor.name} may attack a different creature within 5 ft of ${ask.target.name} with the same weapon. Resolve it with another attack call.`,
          },
        ];
      }
      if (ask.actor.flags.colossus_slayer_used) return [];
      if (!ask.weapon || ask.target_hp_before >= ask.target.hp_max) return [];
      return [
        {
          kind: 'damage',
          feature: 'Colossus Slayer',
          dice: '1d8',
          damage_type: ask.damage_type,
          note: `Colossus Slayer: 1d8 extra${ask.damage_type ? ` ${ask.damage_type}` : ''} damage to a wounded target, once a turn.`,
        },
        {
          kind: 'stance',
          feature: 'Colossus Slayer',
          on: 'self',
          flags: { colossus_slayer_used: true },
          note: 'Colossus Slayer is spent for this turn.',
        },
      ];
    },
  },
  {
    index: 'ranger-roving',
    name: 'Roving',
    class: 'ranger',
    level: 6,
    passive: (sheet) =>
      heavyArmor(sheet)
        ? null
        : {
            note: 'Roving: +10 ft out of heavy armour, and a Climb Speed and a Swim Speed equal to your Speed; those movement modes arrive with R9.',
          },
  },
  {
    index: 'hunter-defensive-tactics',
    name: 'Defensive Tactics',
    class: 'ranger',
    level: 7,
    passive: (sheet) => ({
      note:
        defensiveTactic(sheet) === 'Multiattack Defense'
          ? 'Defensive Tactics (Multiattack Defense): when a creature hits you with an attack roll, it has Disadvantage on all other attack rolls against you this turn.'
          : 'Defensive Tactics (Escape the Horde): Opportunity Attacks have Disadvantage against you.',
    }),
    againstMe: (ask) => {
      if (defensiveTactic(ask.sheet) === 'Multiattack Defense') {
        return ask.attacker && (ask.actor.flags.multiattack_defense_from ?? []).includes(ask.attacker.id)
          ? [{ advantage: 'disadvantage', note: `Multiattack Defense: ${ask.attacker.name} already hit ${ask.actor.name} this turn` }]
          : [];
      }
      return ask.opportunity_attack
        ? [{ advantage: 'disadvantage', note: `Escape the Horde: an Opportunity Attack against ${ask.actor.name}` }]
        : [];
    },
  },
  {
    index: 'ranger-expertise',
    name: 'Expertise',
    class: 'ranger',
    level: 9,
    passive: () => ({ note: 'Expertise: the chosen skills already carry double the proficiency bonus on the sheet.' }),
  },
  {
    index: 'ranger-tireless',
    name: 'Tireless',
    class: 'ranger',
    level: 10,
    resource: { key: 'tireless', label: 'Tireless', per: 'long', max: (sheet) => Math.max(1, mod(sheet, 'wis')) },
    action: (sheet) => ({
      id: 'tireless',
      kind: 'action',
      name: 'Tireless',
      hint: `A Magic action for 1d8 ${signed(mod(sheet, 'wis'))} temporary hit points (minimum 1). A short rest also takes a level of Exhaustion off you.`,
      cost: { resource: 'tireless', amount: 1 },
      targets: 'self',
    }),
    resolve: (ask) => ({
      economy: 'action',
      spend: { resource: 'tireless', amount: 1 },
      // The SRD's "(minimum of 1)" floors the total, not the Wisdom modifier feeding it.
      temp_hp_expr: `max(1d8${signed(mod(ask.sheet, 'wis'))}, 1)`,
      text: `${ask.actor.name} draws on primal forces (Tireless).`,
      notes: ['Tireless also takes one level of Exhaustion off on every short rest; apply that at the rest.'],
    }),
  },
  {
    index: 'hunter-superior-hunters-prey',
    name: "Superior Hunter's Prey",
    class: 'ranger',
    level: 11,
    // Applied where Hunter's Mark rides on the hit: attack {prey_target_id} names the second creature.
    passive: () => ({
      note: "Superior Hunter's Prey: once on each of your turns, the extra damage of your Hunter's Mark also lands on a second creature within 30 ft of the marked one - name it with attack {prey_target_id}.",
    }),
  },
  {
    index: 'ranger-relentless-hunter',
    name: 'Relentless Hunter',
    class: 'ranger',
    level: 13,
    // Applied at the concentration check: damage never breaks your hold on Hunter's Mark.
    passive: () => ({ note: "Relentless Hunter: taking damage cannot break your Concentration on Hunter's Mark." }),
  },
  {
    index: 'ranger-natures-veil',
    name: "Nature's Veil",
    class: 'ranger',
    level: 14,
    resource: { key: 'natures_veil', label: "Nature's Veil", per: 'long', max: (sheet) => Math.max(1, mod(sheet, 'wis')) },
    action: () => ({
      id: 'natures_veil',
      kind: 'bonus_action',
      name: "Nature's Veil",
      hint: 'Spirits of nature hide you: the Invisible condition until the end of your next turn.',
      cost: { resource: 'natures_veil', amount: 1 },
      targets: 'self',
    }),
    resolve: (ask) => ({
      economy: 'bonus_action',
      spend: { resource: 'natures_veil', amount: 1 },
      self_condition: { name: 'invisible', rounds: 2 },
      text: `${ask.actor.name} pulls the spirits of nature around themselves and vanishes until the end of their next turn (Nature's Veil).`,
    }),
  },
  {
    index: 'hunter-superior-hunters-defense',
    name: "Superior Hunter's Defense",
    class: 'ranger',
    level: 15,
    action: () => ({
      id: 'superior_hunters_defense',
      kind: 'reaction',
      name: "Superior Hunter's Defense",
      hint: 'Declare it and the next damage you take is halved, with Resistance to that damage type for the rest of the turn. The reaction is spent here.',
      targets: 'self',
    }),
    resolve: (ask) => ({
      economy: 'reaction',
      flags: { hunters_defense_ready: true },
      text: `${ask.actor.name} braces against the next blow: Resistance to its damage type for the rest of the turn (Superior Hunter's Defense).`,
    }),
    onDamageTaken: (ask) =>
      ask.actor.flags.hunters_defense_ready || ask.actor.reaction_used
        ? null
        : {
            action: 'superior_hunters_defense',
            name: "Superior Hunter's Defense",
            hint: `${ask.actor.name} may spend its reaction for Resistance to the next damage it takes and to that type for the rest of the turn: use_action {action_name: "superior_hunters_defense"} before that blow.`,
          },
  },
  {
    index: 'ranger-precise-hunter',
    name: 'Precise Hunter',
    class: 'ranger',
    level: 17,
    beforeAttack: (ask) =>
      ask.effects.some(
        (e) => e.active && e.target_id === ask.target.id && e.source_id === ask.actor.id && /hunter.s mark/i.test(e.name),
      )
        ? [{ advantage: 'advantage', note: "Precise Hunter: your Hunter's Mark is on it" }]
        : [],
  },
  {
    index: 'ranger-feral-senses',
    name: 'Feral Senses',
    class: 'ranger',
    level: 18,
    dm_applied: 'Blindsight is a sense, and what a creature can see or not see arrives with the vision rules of R7.',
  },
  epicBoon('ranger'),
  {
    index: 'ranger-foe-slayer',
    name: 'Foe Slayer',
    class: 'ranger',
    level: 20,
    // Applied where Hunter's Mark rides on the hit: its die is a d10.
    passive: () => ({ note: "Foe Slayer: the extra damage of your Hunter's Mark is a d10." }),
  },
];
