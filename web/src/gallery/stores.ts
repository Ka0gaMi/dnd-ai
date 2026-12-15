// Fresh stores for the entries that read one: every entry gets its own, so answering a card in one leaves the rest.
import type { Unused } from '../lib/act';
import { CombatStore } from '../lib/combat.svelte';
import { DecisionStore, decisionTitle } from '../lib/decisions.svelte';
import type { Picks } from '../lib/needs';
import { LIVE_DEPS, TurnController, type Aim, type MovePlan } from '../lib/turn.svelte';
import type { BattleState } from '../lib/types';
import { bossStep, bossUp, windowAmbush } from './fixtures/fight';
import { ReactionStore, type ReactionCard } from '../lib/reactions.svelte';
import { RollPromptStore } from '../lib/rollprompt.svelte';
import type { DockCard } from '../shell/dock';
import { strings } from '../shell/strings';
import type { FixtureWorld } from './fixtures/types';

/** A dated card starts its timer now; an undated one (the stress set's cut-off case) stays at its full timeout. */
const startNow = (createdAt: string, now: string): string => (createdAt === '' ? '' : now);

export function rollStore(world: FixtureWorld, now: string): RollPromptStore {
  const store = new RollPromptStore();
  store.setOpen(world.pendingRolls.map((row) => ({ ...row, created_at: startNow(row.created_at, now) })));
  return store;
}

export function decisionStore(world: FixtureWorld, now: string): DecisionStore {
  const store = new DecisionStore();
  store.setOpen(world.decisions.map((row) => ({ ...row, created_at: startNow(row.created_at, now) })));
  return store;
}

/** The dock's queue, built from the two stores as the desk builds it. */
export function dockCards(rolls: RollPromptStore, decisions: DecisionStore): DockCard[] {
  return [
    ...rolls.queue.map((row) => ({ kind: 'roll', key: `roll:${row.id}`, seq: row.id, label: strings.roll.heading, what: row.purpose, enter: true })),
    ...decisions.queue.map((row) => ({ kind: 'decision', key: `decision:${row.id}`, seq: row.id, label: strings.decision.kind, what: decisionTitle(row), enter: false })),
  ];
}

/** What a demo's turn controls start out showing. */
export interface TurnSeed {
  plan?: MovePlan;
  aim?: Aim;
  armed?: string;
  targetId?: number;
  nudge?: Unused;
  note?: string;
  combat?: CombatStore;
  /** A picker open on this legal action, with these picks, the keyboard's ringed creature and the server's refusal. */
  picker?: { id: string; picks?: Picks; keyed?: number; error?: string };
}

/** A turn controller over the gallery's stand-in, already showing what the seed says; its nudge choice is kept in memory only. */
export function turnDemo(battle: BattleState, campaignId: number, seed: TurnSeed = {}): TurnController {
  let off: number | null = null;
  const turn = new TurnController(seed.combat ?? null, { ...LIVE_DEPS, nudgeOff: { read: () => off, write: (id) => (off = id) } });
  turn.sync(battle, campaignId);
  turn.armed = seed.armed ?? null;
  turn.targetId = seed.targetId ?? null;
  turn.movePlan = seed.plan ?? null;
  turn.aim = seed.aim ?? null;
  turn.nudge = seed.nudge ?? null;
  turn.note = seed.note ?? null;
  const action = seed.picker ? battle.legal_actions.find((one) => one.id === seed.picker!.id) : undefined;
  if (seed.picker && action?.needs) {
    turn.picker = {
      id: action.id,
      label: action.label.replace(/^(Cast|Bonus action:)\s+/, ''),
      needs: action.needs,
      picks: seed.picker.picks ?? {},
      quick: false,
      aimed: null,
      keyed: seed.picker.keyed ?? null,
      cursor: null,
      error: seed.picker.error ?? null,
    };
  }
  return turn;
}

/** A store mid-sweep: Bram has ended his turn, the boss is up and its next step waits behind a held queue. */
export function sweepStore(): CombatStore {
  const store = new CombatStore(false);
  store.applySnapshot(windowAmbush);
  store.applyEvent(bossUp);
  store.holdBeatsForReaction(true, 'Sister Elowen');
  store.applyEvent(bossStep);
  return store;
}

/** A reaction card open in the dock, with the answer route's refusal already on it where one is given. */
export function reactionStore(card: ReactionCard, error: string | null = null): ReactionStore {
  const store = new ReactionStore();
  store.add(card);
  store.error = error;
  return store;
}

export const noop = (): void => undefined;
export const noopAsync = (): Promise<void> => Promise.resolve();
