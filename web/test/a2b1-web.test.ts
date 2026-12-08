import { afterEach, describe, expect, it, vi } from 'vitest';
import { render } from 'svelte/server';
import CombatantCard from '../src/components/CombatantCard.svelte';
import {
  CombatStore,
  cardDistanceFt,
  mergeLog,
  tokenDistanceFt,
  type EncounterLogEntry,
} from '../src/lib/combat.svelte';
import { connectLive } from '../src/lib/connection';
import { GameStore } from '../src/lib/store.svelte';
import type { BattleState, Combatant, Snapshot } from '../src/lib/types';

const combatant = (over: Partial<Combatant> = {}): Combatant => ({
  id: 1,
  kind: 'monster',
  character_id: null,
  name: 'Goblin',
  team: 'enemy',
  initiative: 12,
  initiative_order: 1,
  x: 3,
  y: 1,
  size: 'S',
  hp_current: 7,
  hp_max: 7,
  temp_hp: 0,
  ac: 15,
  speed: 30,
  conditions: [],
  flags: {},
  concentration: null,
  death_saves: { successes: 0, failures: 0 },
  movement_left: 30,
  action_used: false,
  bonus_used: false,
  reaction_used: false,
  visible: true,
  alive: true,
  footprint: 1,
  armor_penalty: false,
  hp_fraction: 1,
  distance_ft: 10,
  marker: 'g',
  known: null,
  inspiration: null,
  exhaustion: null,
  portrait_path: null,
  ...over,
});

const entry = (over: Partial<EncounterLogEntry> = {}): EncounterLogEntry => ({
  id: 1,
  round: 1,
  actor_id: null,
  target_id: null,
  kind: 'move',
  payload: null,
  text: '',
  ts: '2026-09-11T10:00:00.000Z',
  ...over,
});

const battleState = (over: Partial<BattleState> = {}): BattleState => ({
  encounter: { id: 1, status: 'active', round: 1, turn_index: 0, seed: 7, visibility: 'bars', outcome: null },
  map: { w: 8, h: 8, rows: Array.from({ length: 8 }, () => '........'), features: [] },
  round: 1,
  turn_index: 0,
  combatants: [combatant()],
  active: { id: 1, name: 'Goblin', team: 'enemy', kind: 'monster' },
  legal_actions: [],
  effects: [],
  log_tail: [],
  ...over,
});

const snapshot = (encounter: BattleState | null): Snapshot => ({
  campaign: { id: 1, name: 'Ashfall', story_shape: 'sandbox', premise: null },
  session: { id: 1, number: 1, started_at: '2026-09-11T10:00:00.000Z' },
  last_recap: null,
  current_scene: null,
  previous_scene: null,
  pc: null,
  open_quests: [],
  canon_facts: [],
  recent_events: [],
  glossary_terms: [],
  events_since_checkpoint: 0,
  encounter,
});

/** Minimal WebSocket double so connectLive can be driven synchronously in tests. */
class FakeSocket {
  static latest: FakeSocket | null = null;
  private listeners = new Map<string, Array<(event: { data?: string }) => void>>();

  constructor(readonly url: string) {
    FakeSocket.latest = this;
  }

  addEventListener(type: string, fn: (event: { data?: string }) => void): void {
    const list = this.listeners.get(type) ?? [];
    list.push(fn);
    this.listeners.set(type, list);
  }

  send(_data: string): void {}
  close(): void {}

  emit(type: string, event: { data?: string } = {}): void {
    for (const fn of this.listeners.get(type) ?? []) fn(event);
  }
}

afterEach(() => {
  FakeSocket.latest = null;
  vi.unstubAllGlobals();
});

describe('#43 combat log encounter guard', () => {
  it('mergeLog keeps entries for the active encounter and drops entries tagged for another', () => {
    const current = [entry({ id: 20, encounter_id: 2 })];
    const incoming = [
      entry({ id: 5, encounter_id: 1 }),
      entry({ id: 19, encounter_id: 2 }),
      entry({ id: 18 }),
    ];
    expect(mergeLog(current, incoming, 2).map((e) => e.id)).toEqual([20, 19, 18]);
    expect(mergeLog(current, incoming, null).map((e) => e.id)).toEqual([20]);
  });

  it('seedHistory drops a stale encounter fetch that arrives after a new encounter starts', () => {
    const combat = new CombatStore();
    const enc1 = battleState({ encounter: { ...battleState().encounter, id: 1 }, log_tail: [entry({ id: 2 })] });
    const enc2 = battleState({ encounter: { ...battleState().encounter, id: 2 }, log_tail: [entry({ id: 50 })] });

    combat.applySnapshot(enc1);
    expect(combat.takeHistoryRequest()).toBe(true);

    combat.applyEvent({ tool: 'start_encounter', encounter_id: 2, log: [entry({ id: 50 })], state: enc2 });
    // Slow response from encounter #1 arrives after encounter #2 is active.
    combat.seedHistory([entry({ id: 1 }), entry({ id: 2 })], 1);
    expect(combat.log.map((e) => e.id)).toEqual([50]);

    // Matching history for encounter #2 is merged normally.
    combat.seedHistory([entry({ id: 49 }), entry({ id: 50 })], 2);
    expect(combat.log.map((e) => e.id)).toEqual([50, 49]);
  });

  it('seedHistory drops mismatched entry.encounter_id rows even without an encounterId argument', () => {
    const combat = new CombatStore();
    combat.applySnapshot(
      battleState({ encounter: { ...battleState().encounter, id: 2 }, log_tail: [entry({ id: 50, encounter_id: 2 })] }),
    );
    combat.seedHistory([entry({ id: 1, encounter_id: 1 }), entry({ id: 49, encounter_id: 2 })]);
    expect(combat.log.map((e) => e.id)).toEqual([50, 49]);
  });

  it('seedHistory ignores late responses once the encounter has been cleared', () => {
    const combat = new CombatStore();
    combat.applySnapshot(battleState({ encounter: { ...battleState().encounter, id: 1 } }));
    combat.clearEncounter();
    combat.seedHistory([entry({ id: 1 }), entry({ id: 2 })], 1);
    expect(combat.log).toEqual([]);
  });

  it('clearHistoryRequest for an older encounter does not reset a newer encounter mark', () => {
    const combat = new CombatStore();
    combat.applySnapshot(battleState({ encounter: { ...battleState().encounter, id: 1 } }));
    expect(combat.takeHistoryRequest()).toBe(true);

    combat.applySnapshot(battleState({ encounter: { ...battleState().encounter, id: 2 } }));
    expect(combat.takeHistoryRequest()).toBe(true);

    combat.clearHistoryRequest(1);
    expect(combat.takeHistoryRequest()).toBe(false);

    combat.clearHistoryRequest(2);
    expect(combat.takeHistoryRequest()).toBe(true);
  });

  it('connectLive drops a slow combat-log fetch from encounter #1 after encounter #2 starts', async () => {
    let resolveEnc1Log!: (rows: EncounterLogEntry[]) => void;
    const enc1LogPromise = new Promise<EncounterLogEntry[]>((resolve) => {
      resolveEnc1Log = resolve;
    });

    vi.stubGlobal('location', { protocol: 'http:', host: 'localhost:3000' });
    vi.stubGlobal('WebSocket', FakeSocket);
    vi.stubGlobal(
      'fetch',
      vi.fn((url: string) => {
        if (url.includes('/combat-log')) {
          return enc1LogPromise.then((rows) => ({ ok: true, status: 200, json: async () => rows }));
        }
        return Promise.resolve({ ok: true, status: 200, json: async () => [] });
      }),
    );

    const store = new GameStore();
    const seedSpy = vi.spyOn(store.combat, 'seedHistory');
    const dispose = connectLive(store, 1);
    const socket = FakeSocket.latest!;

    const enc1 = battleState({ encounter: { ...battleState().encounter, id: 1 }, log_tail: [entry({ id: 2 })] });
    socket.emit('message', { data: JSON.stringify({ type: 'snapshot', data: snapshot(enc1) }) });

    // Before encounter #1's combat-log response resolves, encounter #2 begins.
    const enc2 = battleState({ encounter: { ...battleState().encounter, id: 2 }, log_tail: [entry({ id: 40 })] });
    socket.emit('message', {
      data: JSON.stringify({
        type: 'event',
        event: {
          campaign_id: 1,
          event_id: 99,
          kind: 'combat',
          text: 'A new fight begins.',
          ts: '2026-09-11T10:05:00.000Z',
          payload: { tool: 'start_encounter', encounter_id: 2, log: [entry({ id: 40 })], state: enc2 },
        },
      }),
    });

    const staleRows = [entry({ id: 1 }), entry({ id: 2 })];
    resolveEnc1Log(staleRows);
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(seedSpy).toHaveBeenCalledWith(staleRows, 1);
    expect(store.combat.state?.encounter.id).toBe(2);
    expect(store.combat.log.map((e) => e.id)).toEqual([40]);
    dispose();
  });
});

describe('#44 card distance stays measured from the PC', () => {
  it('computes 5e 5-ft grid Chebyshev distance including multi-cell footprints', () => {
    const pc = combatant({ id: 1, kind: 'pc', team: 'party', x: 1, y: 1, footprint: 1 });
    const goblin = combatant({ id: 2, x: 4, y: 2, footprint: 1 });
    const ogre = combatant({ id: 3, x: 2, y: 1, size: 'L', footprint: 2 });
    const farOgre = combatant({ id: 4, x: 5, y: 5, size: 'L', footprint: 2 });

    expect(tokenDistanceFt(pc, goblin)).toBe(15);
    expect(tokenDistanceFt(pc, ogre)).toBe(5);
    expect(tokenDistanceFt(pc, farOgre)).toBe(20);
  });

  it('keeps every card measured from the PC during an enemy turn', () => {
    // On Goblin A's turn, server distance_ft is relative to Goblin A (3,1) rather than the PC (0,0).
    const pc = combatant({ id: 1, kind: 'pc', team: 'party', name: 'Rowan', x: 0, y: 0, distance_ft: 15 });
    const ally = combatant({ id: 2, kind: 'companion', team: 'party', name: 'Rook', x: 2, y: 0, distance_ft: 5 });
    const goblinA = combatant({ id: 3, kind: 'monster', team: 'enemy', name: 'Goblin A', x: 3, y: 1, distance_ft: null });
    const goblinB = combatant({ id: 4, kind: 'monster', team: 'enemy', name: 'Goblin B', x: 6, y: 2, distance_ft: 15 });

    expect(cardDistanceFt(pc, pc)).toBeNull();
    expect(cardDistanceFt(ally, pc)).toBe(10);
    expect(cardDistanceFt(goblinA, pc)).toBe(15);
    expect(cardDistanceFt(goblinB, pc)).toBe(30);
  });

  it('falls back to combatant.distance_ft when no PC token is placed', () => {
    const goblin = combatant({ id: 3, x: 3, y: 1, distance_ft: 25 });
    expect(cardDistanceFt(goblin, null)).toBe(25);
  });

  it('renders PC-relative distance on enemy cards and hides distance on the PC card', () => {
    const activeGoblin = combatant({ id: 3, name: 'Goblin A', x: 3, y: 1, distance_ft: null });
    const goblinBody = render(CombatantCard, {
      props: { combatant: activeGoblin, visibility: 'full', campaignId: 1, distanceFt: 15 },
    }).body;
    expect(goblinBody).toContain('Distance');
    expect(goblinBody).toContain('15 ft');

    const pcDuringEnemyTurn = combatant({ id: 1, kind: 'pc', team: 'party', name: 'Rowan', x: 0, y: 0, distance_ft: 15 });
    const pcBody = render(CombatantCard, {
      props: { combatant: pcDuringEnemyTurn, visibility: 'full', campaignId: 1, distanceFt: null },
    }).body;
    expect(pcBody).not.toContain('Distance');

    const fallbackBody = render(CombatantCard, {
      props: { combatant: combatant({ distance_ft: 25 }), visibility: 'full', campaignId: 1 },
    }).body;
    expect(fallbackBody).toContain('Distance');
    expect(fallbackBody).toContain('25 ft');
  });
});
