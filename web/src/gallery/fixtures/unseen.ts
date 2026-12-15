// The unseen states of the window: one Invisible foe known by its cell, and its masked turn.
import type { BattleState } from '../../lib/types';
import { windowAmbush } from './fight';

/** Bram's turn with one unseen marker on the road. */
export const markerFight: BattleState = {
  ...windowAmbush,
  unseen: [{ id: 90, x: 7, y: 3, team: 'enemy', unseen: true }],
};

/** The masked turn of a creature the party cannot perceive. */
export const unseenTurn: BattleState = {
  ...markerFight,
  active: { id: 0, name: 'Something unseen', team: 'neutral', kind: 'monster', unseen: true },
  turn_index: 1,
  legal_actions: [],
};
