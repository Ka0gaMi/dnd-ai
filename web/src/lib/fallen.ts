// Going down and dying in a fight the window runs, and a fight that has stopped: the words and the choices, from state the window has.
import { strings } from '../shell/strings';
import { playable } from './beats';
import type { BattleState, Combatant } from './types';

/** A party member the player clicks for: the player character or a companion. */
const member = (c: Pick<Combatant, 'team' | 'kind'>): boolean => c.team === 'party' && c.kind !== 'monster';

/** Down: at 0 hit points and still alive, so death saving throws come with each turn. */
export const isDown = (c: Pick<Combatant, 'alive' | 'hp_current'>): boolean => c.alive && c.hp_current <= 0;

/** The player character's combatant, if it is in the fight. */
export const pcOf = (battle: BattleState | null | undefined): Combatant | null => battle?.combatants.find((c) => c.kind === 'pc') ?? null;

/** The player character has died in this fight: the death card comes to the dock. */
export const pcDied = (battle: BattleState | null | undefined): boolean => {
  const pc = pcOf(battle);
  return pc !== null && !pc.alive;
};

/** One line per party member who is down or has died, the player character first, in the fight's own words. */
export function fallenLines(combatants: readonly Combatant[]): string[] {
  const words = strings.battle.turn;
  const party = combatants.filter(member).sort((a, b) => Number(b.kind === 'pc') - Number(a.kind === 'pc'));
  return party.flatMap((c) => (isDown(c) ? [words.down(c.name)] : c.alive ? [] : [words.dead(c.name)]));
}

/** What the party rail says of a member beside the bar: down at 0 hit points, dead, or nothing. */
export function railState(member: { hp: number | null; status?: string | null }): 'down' | 'dead' | null {
  if (member.status === 'dead') return 'dead';
  return member.hp !== null && member.hp <= 0 ? 'down' : null;
}

export type DeathChoice = 'rewind' | 'again' | 'back';

/** What the death card offers now: a rewind when there is a save point, another go once the fight is over (the server refuses one sooner), and the way back. */
export function deathChoices(o: { fightOver: boolean; skirmishId: number | null; hasCheckpoint: boolean }): DeathChoice[] {
  const choices: DeathChoice[] = [];
  if (o.hasCheckpoint) choices.push('rewind');
  if (o.fightOver && o.skirmishId !== null) choices.push('again');
  choices.push('back');
  return choices;
}

/** The facts the stalled rule weighs. */
export interface StallFacts {
  battle: BattleState | null;
  beatsWaiting: number;
  beatShowing: boolean;
  /** Cards open in the dock that the fight waits on: rolls, reactions and decisions, not tips. */
  cardsOpen: number;
  busy: boolean;
}

/** How long the rule must hold before Continue is offered, so the pause between two steps of a sweep never flashes it. */
export const STALL_MS = 1500;

/**
 * Stalled: a window-run fight sits on a turn the player does not play (a foe's, a fallen member's, or any while the
 * engine plays the party), and no step is waiting or showing, and no card is open.
 */
export function stalledFight(f: StallFacts): boolean {
  const battle = f.battle;
  if (!battle || battle.encounter.driver !== 'window' || battle.encounter.status !== 'active' || !battle.active) return false;
  if (f.beatsWaiting > 0 || f.beatShowing || f.cardsOpen > 0 || f.busy) return false;
  const active = battle.combatants.find((c) => c.id === battle.active?.id) ?? null;
  const watching = (battle.encounter as { auto_party?: boolean }).auto_party === true;
  return watching || !playable(battle.active) || (active !== null && (!active.alive || isDown(active)));
}
