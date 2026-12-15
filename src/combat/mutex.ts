// One mutating combat call at a time per campaign, taken at the doors (MCP tools, window routes), never inside the engine.

/** A window call that found the fight busy: it is refused rather than queued, so a stray click never fires later. */
export class CombatBusyError extends Error {
  constructor() {
    super('Something in this fight is still being resolved, such as a roll waiting on you. Finish it, then try again.');
    this.name = 'CombatBusyError';
  }
}

interface Lane {
  /** Settles when the last call queued on this campaign has settled. */
  tail: Promise<void>;
  /** The calls holding or waiting for the lock. */
  pending: number;
}

const lanes = new Map<number, Lane>();

function start<T>(body: () => T | Promise<T>): Promise<T> {
  try {
    return Promise.resolve(body());
  } catch (err) {
    return Promise.reject(err);
  }
}

/** Runs body once every earlier call on this campaign has finished, first in first out; a throw releases the lock. */
export function withCombatLock<T>(campaignId: number, body: () => T | Promise<T>): Promise<T> {
  let lane = lanes.get(campaignId);
  if (!lane) {
    lane = { tail: Promise.resolve(), pending: 0 };
    lanes.set(campaignId, lane);
  }
  const free = lane.pending === 0;
  lane.pending += 1;
  // A free lock runs the body straight away, so a lone call behaves as it did before the lock existed.
  const run = free ? start(body) : lane.tail.then(() => start(body));
  const mine = lane;
  lane.tail = run.then(
    () => undefined,
    () => undefined,
  ).then(() => {
    mine.pending -= 1;
    if (mine.pending === 0 && lanes.get(campaignId) === mine) lanes.delete(campaignId);
  });
  return run;
}

/** Whether a call holds or waits for this campaign's lock. */
export function combatLockBusy(campaignId: number): boolean {
  return (lanes.get(campaignId)?.pending ?? 0) > 0;
}

/** The window's door: runs body under the lock if nobody holds it, and refuses with CombatBusyError otherwise. */
export function tryCombatLock<T>(campaignId: number, body: () => T | Promise<T>): Promise<T> {
  if (combatLockBusy(campaignId)) return Promise.reject(new CombatBusyError());
  return withCombatLock(campaignId, body);
}
