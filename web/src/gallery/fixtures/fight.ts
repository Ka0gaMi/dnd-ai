// The fights the window runs, on fixture data: the Mill Road on Bram's turn, the long fight on its hero's, and what the previews answer.
import type { AttackPreview, MovePreview } from '../../lib/act';
import type { BattleState, CombatEventPayload, CombatLogEntry, LegalAction } from '../../lib/types';
import { LONG_NAME, LONG_SENTENCE, stress } from './stress';
import { ambush } from './westmarch';

const windowLegal: LegalAction[] = [
  { id: 'move', label: 'Move (20 ft left)', hint: 'Walk to a square or toward a creature; difficult terrain costs double.' },
  { id: 'attack:Longsword', label: 'Attack: Longsword', hint: '+5 to hit, 1d8+3 slashing, reach 5 ft. Versatile: swung two-handed here, or one-handed for 1d8.' },
  { id: 'attack:Javelin', label: 'Attack: Javelin', hint: '+5 to hit, 1d6+3 piercing, range 30/120 ft.' },
  { id: 'dash', label: 'Dash', hint: 'Adds 30 ft to the movement left this turn.' },
  { id: 'disengage', label: 'Disengage', hint: 'Leaving reach draws no opportunity attack for the rest of your turn.' },
  { id: 'dodge', label: 'Dodge', hint: 'Attacks against you have disadvantage and your DEX saves advantage until your next turn.' },
  { id: 'help', label: 'Help', hint: 'An ally gets advantage on their next attack against an enemy within 5 ft of you, or on their next check.' },
  { id: 'shove', label: 'Shove', hint: 'Unarmed Strike option: a creature within reach saves or is pushed 5 ft or knocked Prone, your choice.' },
  { id: 'feature:second_wind', label: 'Bonus action: Second Wind (2 left)', hint: 'Regain 1d10 + 3 HP.' },
];

/** The Mill Road, run by the window, on Bram's turn: Wolf 1 stands at his shoulder. */
export const windowAmbush: BattleState = {
  ...ambush,
  encounter: { ...ambush.encounter, driver: 'window' },
  combatants: ambush.combatants.map((c) => (c.name === 'Wolf 1' ? { ...c, x: 5, y: 4, distance_ft: 5 } : c)),
  legal_actions: windowLegal,
};

/** Bram's walk back toward the cleric, out of the wolf's reach. */
export const retreatPreview: MovePreview = {
  reachable: true,
  path: [
    { x: 3, y: 4 },
    { x: 2, y: 3 },
  ],
  cost_ft: 10,
  movement_left_after: 10,
  provokes: [{ id: 6, name: 'Wolf 1' }],
  stops_at: null,
  why_not: null,
};

/** A javelin at the prone goblin, 10 ft off. */
export const javelinAim: AttackPreview = {
  can_attack: true,
  why_not: null,
  distance_ft: 10,
  line_of_sight: true,
  cover: 'half',
  range: 'normal',
  advantage: 'disadvantage',
  reasons: ['Goblin 2 is Prone and more than 5 ft away'],
};

/** What the stand-in answers for any other cell: a step away, nothing provoked. */
export const stepPreview: MovePreview = {
  reachable: true,
  path: [],
  cost_ft: 5,
  movement_left_after: 15,
  provokes: [],
  stops_at: null,
  why_not: null,
};

const longAttacks: LegalAction[] = [
  'Longsword of the Drowned Abbey', 'Javelin', 'Handaxe', 'Heavy Crossbow of Saint Wendreth', 'Unarmed Strike', 'Dagger', 'Warhammer', 'Light Hammer',
].map((name) => ({ id: `attack:${name}`, label: `Attack: ${name} ×3`, hint: LONG_SENTENCE }));

/** The long fight, run by the window, on its hero's turn: eight attacks, every no-target action, a long list. */
export const windowStress: BattleState = {
  ...stress.battle,
  encounter: { ...stress.battle.encounter, driver: 'window' },
  legal_actions: [
    ...longAttacks,
    ...['dash', 'disengage', 'dodge', 'hide', 'stand', 'escape_grapple'].map((id) => ({ id, label: id === 'escape_grapple' ? 'Escape the grapple' : id === 'stand' ? 'Stand up' : id[0]!.toUpperCase() + id.slice(1), hint: LONG_SENTENCE })),
    { id: 'feature:action_surge', label: 'Action Surge (no action) (1 left)', hint: LONG_SENTENCE },
  ],
};

export const longRefusal = `${LONG_NAME} cannot do that now: ${LONG_SENTENCE}`;

/** The step after Bram ends his turn: the Goblin Boss is up. */
export const bossUp: CombatEventPayload = {
  tool: 'advance_turn',
  encounter_id: windowAmbush.encounter.id,
  log: [{ id: 10, round: 2, actor_id: 1, target_id: null, kind: 'turn_end', payload: {}, text: 'Bram ends his turn.', ts: '2026-12-12T19:15:00.000Z' }],
  state: { ...windowAmbush, active: { id: 3, name: 'Goblin Boss', team: 'enemy', kind: 'monster' }, turn_index: 1, legal_actions: [] },
};

const bossMoves: CombatLogEntry = {
  id: 11, round: 2, actor_id: 3, target_id: null, kind: 'move', payload: { cost_ft: 15, movement_left: 15 }, text: 'The Goblin Boss darts behind the burned cart.', ts: '2026-12-12T19:15:01.000Z',
};

/** The boss's first step, waiting to be shown. */
export const bossStep: CombatEventPayload = {
  tool: 'move_token',
  encounter_id: windowAmbush.encounter.id,
  log: [bossMoves],
  state: { ...bossUp.state, combatants: bossUp.state.combatants.map((c) => (c.id === 3 ? { ...c, x: 8, y: 3 } : c)) },
};
