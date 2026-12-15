// The window's view of creatures the party cannot perceive: markers, the masked turn, and their names on the map.
import { strings } from '../shell/strings';
import type { BattleState, Combatant, UnseenMarker } from './types';

export interface FoeTarget {
  id: number;
  x: number;
  y: number;
  name: string;
  unseen: boolean;
}

/** The unseen markers in a battle, or none on an older server. */
export function markersOf(battle: Pick<BattleState, 'unseen'> | null | undefined): UnseenMarker[] {
  return battle?.unseen ?? [];
}

/** Whether the turn being taken belongs to a creature the party cannot perceive. */
export function isUnseenTurn(battle: Pick<BattleState, 'active'> | null | undefined): boolean {
  return battle?.active?.unseen === true;
}

/** What the window calls a creature: its name, the unseen word for a marker, or its bare id. */
export function targetName(battle: Pick<BattleState, 'combatants' | 'unseen'>, id: number): string {
  const combatant = battle.combatants.find((c) => c.id === id);
  if (combatant) return combatant.name;
  if (markersOf(battle).some((m) => m.id === id)) return strings.battle.unseen.name;
  return `#${id}`;
}

/** What the player may aim at on the map: living visible foes first, then unseen markers by id. */
export function foeTargets(battle: BattleState): FoeTarget[] {
  const foes: FoeTarget[] = battle.combatants
    .filter((c) => c.team !== 'party' && c.alive && c.visible)
    .map((c: Combatant) => ({ id: c.id, x: c.x, y: c.y, name: c.name, unseen: false }));
  const markers = [...markersOf(battle)]
    .sort((a, b) => a.id - b.id)
    .map((m) => ({ id: m.id, x: m.x, y: m.y, name: strings.battle.unseen.name, unseen: true }));
  return [...foes, ...markers];
}

/** The marker standing on a cell, or null. */
export function markerAt(battle: Pick<BattleState, 'unseen'>, cell: { x: number; y: number }): UnseenMarker | null {
  return markersOf(battle).find((m) => m.x === cell.x && m.y === cell.y) ?? null;
}

/** Where the unseen entry sits in the initiative order, or null when the turn is a creature's on the board. */
export function initiativeSlot(battle: Pick<BattleState, 'active' | 'turn_index'>): number | null {
  return isUnseenTurn(battle) ? battle.turn_index : null;
}

/** The first blocked-walk sentence in a log, or null. */
export function blockedLine(log: readonly Pick<{ kind: string; text: string }, 'kind' | 'text'>[]): string | null {
  return log.find((entry) => entry.kind === 'move_blocked')?.text ?? null;
}
