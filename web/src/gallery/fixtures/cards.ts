// The cards of a fight on fixture data: reaction cards as the server raises them, and the ends a closing card reads.
import type { OutcomeDetail } from '../../lib/closing';
import type { ReactionCard } from '../../lib/reactions.svelte';
import { LONG_NAME, LONG_SENTENCE, STRESS_ID } from './stress';
import { WESTMARCH_ID } from './westmarch';

/** A goblin slipping past Bram: one attack to take, or let it go. */
export const leavingReach: ReactionCard = {
  id: 301,
  campaign_id: WESTMARCH_ID,
  encounter_id: 77,
  kind: 'opportunity_attack',
  reactor_id: 1,
  reactor_name: 'Bram',
  trigger_id: 4,
  trigger: 'Goblin 2 is leaving Bram’s reach.',
  options: [
    { id: 'attack:Longsword', label: 'Attack with Longsword', does: 'one attack on Goblin 2 before it gets away, using Bram’s reaction' },
    { id: 'pass', label: 'Let it go', does: 'Goblin 2 goes on its way and Bram keeps the reaction' },
  ],
  created_at: '2026-12-12T19:16:00.000Z',
  answered_at: null,
  choice: null,
  source: null,
};

const longWeapons = ['Longsword of the Drowned Abbey', 'Warhammer of Saint Wendreth the Unbowed', 'Handaxe', 'Dagger of the Salt Factors', 'Unarmed Strike'];

/** Six options with long names: five weapons that reach, and letting it go. */
export const sixOptions: ReactionCard = {
  ...leavingReach,
  id: 302,
  campaign_id: STRESS_ID,
  reactor_name: LONG_NAME,
  trigger: `The Bone-Collector of the Drowned Abbey is leaving ${LONG_NAME}’s reach.`,
  options: [
    ...longWeapons.map((name) => ({
      id: `attack:${name}`,
      label: `Attack with ${name}`,
      does: `one attack on the Bone-Collector of the Drowned Abbey before it gets away, using ${LONG_NAME}’s reaction`,
    })),
    { id: 'pass', label: 'Let it go', does: `the Bone-Collector goes on its way and ${LONG_NAME} keeps the reaction. ${LONG_SENTENCE}` },
  ],
};

/** Every kind of defeat the server names, with the foe on the board that decided it. */
export const DEFEATS: OutcomeDetail[] = [
  { defeat: 'left_for_dead', by: 'Orc Warchief' },
  { defeat: 'robbed', by: 'Bandit Captain' },
  { defeat: 'captured', by: 'Cult Fanatic' },
  { defeat: 'ransomed', by: 'Knight' },
  { defeat: 'killed', by: 'Ogre Zombie' },
  { defeat: 'dragged_off', by: 'Giant Crocodile' },
  { defeat: 'left', by: `Swarm of Rats of ${LONG_NAME}` },
];
