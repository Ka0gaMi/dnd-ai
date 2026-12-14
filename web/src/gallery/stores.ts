// Fresh stores for the entries that read one: every entry gets its own, so answering a card in one leaves the rest.
import { DecisionStore, decisionTitle } from '../lib/decisions.svelte';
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

export const noop = (): void => undefined;
export const noopAsync = (): Promise<void> => Promise.resolve();
