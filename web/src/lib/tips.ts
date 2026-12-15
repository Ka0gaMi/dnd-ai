// The tutorial's tips: each arrives in the dock when its moment comes, once per player, behind any card the fight waits on.
import { strings } from '../shell/strings';
import { playable } from './beats';
import { tokenDistanceFt } from './combat.svelte';
import type { DockCard } from '../shell/dock';
import type { BattleState, Combatant } from './types';

/** The tips in the order they are listed and queued. */
export const TIP_IDS = ['turn', 'reach', 'roll', 'provoke', 'done', 'others', 'reaction', 'down'] as const;
export type TipId = (typeof TIP_IDS)[number];

/** What the window already knows that a tip's moment reads. */
export interface TipFacts {
  /** The save is the tutorial skirmish; no other shows tips. */
  tutorial: boolean;
  /** The player's character or companion can act now. */
  myTurn: boolean;
  /** A living foe the player can see stands within 5 ft of the one acting. */
  foeInReach: boolean;
  rollOpen: boolean;
  /** The move preview warns that the walk leaves a foe's reach. */
  provokeShown: boolean;
  /** The one acting has used its action this turn. */
  actionSpent: boolean;
  /** Steps of the other side's turns are being shown. */
  othersMoving: boolean;
  reactionOpen: boolean;
  /** The player's character is at 0 hit points and alive. */
  down: boolean;
}

const MOMENT: Record<TipId, (f: TipFacts) => boolean> = {
  turn: (f) => f.myTurn,
  reach: (f) => f.myTurn && f.foeInReach,
  roll: (f) => f.rollOpen,
  provoke: (f) => f.myTurn && f.provokeShown,
  done: (f) => f.myTurn && f.actionSpent,
  others: (f) => f.othersMoving,
  reaction: (f) => f.reactionOpen,
  down: (f) => f.down,
};

/** The tips whose moment has come and that this player has neither seen nor turned off, in list order. */
export function dueTips(facts: TipFacts, seen: readonly string[], off: boolean): TipId[] {
  if (off || !facts.tutorial) return [];
  return TIP_IDS.filter((id) => !seen.includes(id) && MOMENT[id](facts));
}

/** The facts from the fight on screen and the dock; `actor` is the party member the player may act for now, if any. */
export function tipFacts(o: {
  tutorial: boolean;
  battle: BattleState | null;
  actor: Combatant | null;
  beatsWaiting: number;
  rollOpen: boolean;
  reactionOpen: boolean;
  provokeShown: boolean;
}): TipFacts {
  const actor = o.actor && playable(o.actor) ? o.actor : null;
  const myTurn = actor !== null && o.beatsWaiting === 0;
  const foes = (o.battle?.combatants ?? []).filter((c) => c.team !== 'party' && c.alive && c.visible);
  const pc = o.battle?.combatants.find((c) => c.kind === 'pc') ?? null;
  return {
    tutorial: o.tutorial,
    myTurn,
    foeInReach: actor !== null && foes.some((foe) => tokenDistanceFt(actor, foe) <= 5),
    rollOpen: o.rollOpen,
    provokeShown: o.provokeShown,
    actionSpent: actor?.action_used ?? false,
    othersMoving: o.beatsWaiting > 0,
    reactionOpen: o.reactionOpen,
    down: pc !== null && pc.alive && pc.hp_current <= 0,
  };
}

/** The tips in the dock after a moment: the newly due ones join those still open, and every one that arrived is marked seen. */
export function arriveTips(open: readonly TipId[], seen: readonly string[], due: readonly TipId[]): { open: TipId[]; seen: string[] } {
  const fresh = due.filter((id) => !open.includes(id) && !seen.includes(id));
  return { open: [...open, ...fresh], seen: [...seen, ...fresh] };
}

/** A tip as a dock card: quiet, so the fight's keys stay live, never taking Enter, and behind every card the fight waits on. */
export function tipCard(id: TipId): DockCard {
  return {
    kind: 'tip',
    key: `tip:${id}`,
    seq: TIP_IDS.indexOf(id),
    label: strings.fightCards.tip.kind,
    what: strings.fightCards.tip.list[id].title,
    enter: false,
    quiet: true,
  };
}
