// FS1 hidden H3: the window reads the player's view of unseen creatures as markers and a masked turn.
import { render } from 'svelte/server';
import { describe, expect, it } from 'vitest';
import ActionPicker from '../src/components/ActionPicker.svelte';
import FightLog from '../src/components/FightLog.svelte';
import TurnBar from '../src/components/TurnBar.svelte';
import { orderTargets, type ActReply, type AttackPreview, type FightKeyPress, type MovePreview, type WindowAction } from '../src/lib/act';
import { blockedLine, foeTargets, initiativeSlot, isUnseenTurn, markerAt, markersOf, targetName } from '../src/lib/unseen';
import { TurnController, type TurnDeps } from '../src/lib/turn.svelte';
import type { BattleState, Combatant, CombatLogEntry, LegalAction, UnseenMarker } from '../src/lib/types';
import { strings } from '../src/shell/strings';

const combatant = (over: Partial<Combatant> & Pick<Combatant, 'id' | 'name' | 'team' | 'kind'>): Combatant => ({
  character_id: null,
  initiative: 10,
  initiative_order: over.id,
  x: 0,
  y: 0,
  size: 'M',
  hp_current: 10,
  hp_max: 10,
  temp_hp: 0,
  ac: 12,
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
  distance_ft: null,
  marker: '',
  known: null,
  inspiration: null,
  exhaustion: null,
  portrait_path: null,
  ...over,
});

const hero = combatant({ id: 1, name: 'Bram', team: 'party', kind: 'pc', x: 2, y: 2 });
const friend = combatant({ id: 2, name: 'Elowen', team: 'party', kind: 'companion', x: 1, y: 1 });
const goblin = combatant({ id: 3, name: 'Goblin', team: 'enemy', kind: 'monster', x: 3, y: 2 });
const wolf = combatant({ id: 4, name: 'Wolf', team: 'enemy', kind: 'monster', x: 6, y: 6 });

const marker = (over: Partial<UnseenMarker> = {}): UnseenMarker => ({ id: 90, x: 4, y: 2, team: 'enemy', unseen: true, ...over });

const LEGAL: LegalAction[] = [
  { id: 'move', label: 'Move', hint: '' },
  { id: 'attack:Longsword', label: 'Attack: Longsword', hint: '+5 to hit' },
];

function battle(over: Partial<BattleState> = {}): BattleState {
  const combatants = over.combatants ?? [hero, friend, goblin, wolf];
  const active = over.active !== undefined ? over.active : { id: 1, name: 'Bram', team: 'party' as const, kind: 'pc' };
  return {
    encounter: { id: 5, status: 'active', round: 1, turn_index: 0, seed: 1, visibility: 'bars', outcome: null, driver: 'window' },
    map: { w: 8, h: 8, rows: Array.from({ length: 8 }, () => '........'), features: [] },
    round: 1,
    turn_index: 0,
    combatants,
    active,
    legal_actions: LEGAL,
    effects: [],
    log_tail: [],
    ...over,
  };
}

const maskedTurn = (id: number, team: 'party' | 'enemy' | 'neutral'): BattleState =>
  battle({
    active: { id, name: 'Something unseen', team, kind: 'monster', unseen: true },
    turn_index: 2,
    legal_actions: [],
    unseen: [marker()],
  });

const movePreview = (over: Partial<MovePreview> = {}): MovePreview => ({
  reachable: true,
  path: [{ x: 2, y: 2 }],
  cost_ft: 5,
  movement_left_after: 25,
  provokes: [],
  stops_at: null,
  why_not: null,
  ...over,
});

const aimPreview = (over: Partial<AttackPreview> = {}): AttackPreview => ({
  can_attack: true,
  why_not: null,
  distance_ft: 5,
  line_of_sight: true,
  cover: 'none',
  range: 'reach',
  advantage: 'none',
  reasons: [],
  ...over,
});

const logEntry = (over: Partial<CombatLogEntry> = {}): CombatLogEntry => ({
  id: 1,
  round: 1,
  actor_id: 1,
  target_id: null,
  kind: 'move',
  payload: {},
  text: 'Something is in the way.',
  ts: '2026-12-15T10:00:00.000Z',
  ...over,
});

const flush = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));

function deps(over: Partial<TurnDeps> = {}): TurnDeps {
  let off: number | null = null;
  return {
    send: async () => reply(battle()),
    previewMove: async () => movePreview(),
    previewAttack: async () => aimPreview(),
    nudgeOff: { read: () => off, write: (id) => (off = id) },
    ...over,
  };
}

function reply(state: BattleState, log: CombatLogEntry[] = [], move?: ActReply['move']): ActReply {
  return { action: 'move', log, state, ...(move ? { move } : {}) };
}

const press = (key: string, over: Partial<FightKeyPress> = {}): FightKeyPress => ({
  key,
  shift: false,
  modified: false,
  repeat: false,
  source: null,
  modalOpen: false,
  dockWaiting: false,
  ...over,
});

describe('the unseen helpers', () => {
  it('reads markers, unseen turns, cells and the initiative slot, old server included', () => {
    const old = battle();
    expect(markersOf(old)).toEqual([]);
    expect(isUnseenTurn(old)).toBe(false);
    expect(markerAt(old, { x: 4, y: 2 })).toBeNull();
    expect(initiativeSlot(old)).toBeNull();

    const marked = battle({ unseen: [marker()] });
    expect(markersOf(marked)).toEqual([marker()]);
    expect(isUnseenTurn(marked)).toBe(false);
    expect(markerAt(marked, { x: 4, y: 2 })).toEqual(marker());
    expect(markerAt(marked, { x: 5, y: 2 })).toBeNull();
    expect(initiativeSlot(marked)).toBeNull();

    for (const state of [maskedTurn(0, 'neutral'), maskedTurn(90, 'enemy')]) {
      expect(isUnseenTurn(state)).toBe(true);
      expect(initiativeSlot(state)).toBe(2);
      expect(markersOf(state)).toEqual([marker()]);
    }
  });

  it('names a combatant, a marker and an unknown id', () => {
    const state = battle({ unseen: [marker()] });
    expect(targetName(state, 3)).toBe('Goblin');
    expect(targetName(state, 90)).toBe(strings.battle.unseen.name);
    expect(targetName(state, 7)).toBe('#7');
  });

  it('lists foes in their order, then markers by id, leaving out the party and the dead', () => {
    const dead = combatant({ id: 5, name: 'Dead Goblin', team: 'enemy', kind: 'monster', alive: false });
    const state = battle({
      combatants: [hero, friend, goblin, wolf, dead],
      unseen: [marker({ id: 90, x: 4, y: 2 }), marker({ id: 80, x: 5, y: 2 })],
    });
    expect(foeTargets(state)).toEqual([
      { id: 3, x: 3, y: 2, name: 'Goblin', unseen: false },
      { id: 4, x: 6, y: 6, name: 'Wolf', unseen: false },
      { id: 80, x: 5, y: 2, name: strings.battle.unseen.name, unseen: true },
      { id: 90, x: 4, y: 2, name: strings.battle.unseen.name, unseen: true },
    ]);

    const plain = battle();
    expect(foeTargets(plain).map((foe) => foe.id)).toEqual(
      orderTargets(plain.combatants, hero, () => undefined),
    );
  });

  it('behaves exactly as before on a state from an older server', () => {
    const old = battle();
    expect(targetName(old, 3)).toBe('Goblin');
    expect(targetName(old, 99)).toBe('#99');
    expect(foeTargets(old).every((foe) => !foe.unseen)).toBe(true);
    expect(markerAt(old, { x: 3, y: 2 })).toBeNull();
    expect(initiativeSlot(old)).toBeNull();
    expect(blockedLine(old.log_tail)).toBeNull();
  });

  it('reads the blocked line from a reply log', () => {
    expect(blockedLine([logEntry({ kind: 'move' })])).toBeNull();
    expect(blockedLine([logEntry({ kind: 'move' }), logEntry({ id: 2, kind: 'move_blocked', text: 'Something is in the way.' })])).toBe(
      'Something is in the way.',
    );
  });
});

describe('the turn bar on an unseen turn', () => {
  it('uses both sets of words, with no name for the unseen turn', () => {
    const words = strings.battle.turn;
    expect(words.waiting('Goblin')).toBe('Waiting for Goblin…');
    expect(words.showing('Goblin')).toBe('Showing Goblin’s turn');
    expect(words.watchingShown('Goblin')).toBe('The engine is playing both sides: showing Goblin’s turn');
    expect(words.stalled('Goblin')).toBe('The fight has stopped on Goblin’s turn.');

    for (const line of [words.waitingUnseen, words.showingUnseen, words.watchingUnseen, words.stalledUnseen]) {
      expect(line).not.toContain('Something unseen’s');
      expect(line).not.toContain('undefined');
      expect(line.toLowerCase()).toContain('unseen');
    }

    const turn = new TurnController(null, deps());
    turn.sync(maskedTurn(0, 'neutral'), 7);
    const waiting = render(TurnBar, { props: { turn, keyless: true } }).body;
    expect(waiting).toContain(words.waitingUnseen);
    expect(waiting).not.toContain('Waiting for Something unseen');

    const watched = new TurnController(null, deps());
    const seen = maskedTurn(0, 'neutral');
    seen.encounter = { ...seen.encounter, auto_party: true };
    watched.sync(seen, 7);
    const watchingBody = render(TurnBar, { props: { turn: watched, keyless: true } }).body;
    expect(watchingBody).toContain(words.watchingUnseen);
    expect(watchingBody).not.toContain('Something unseen’s');
  });
});

describe('targeting an unseen marker', () => {
  it('cycles foe, marker, foe and clicks a marker cell as a foe', async () => {
    const state = battle({ combatants: [hero, friend, goblin], unseen: [marker()] });
    const turn = new TurnController(null, deps());
    turn.sync(state, 7);
    turn.armNext();
    expect(turn.targetId).toBe(3);
    turn.cycleTarget(1);
    expect(turn.targetId).toBe(90);
    turn.cycleTarget(1);
    expect(turn.targetId).toBe(3);
    turn.cycleTarget(-1);
    expect(turn.targetId).toBe(90);

    const clicked = new TurnController(null, deps());
    clicked.sync(state, 7);
    clicked.clickCell({ x: marker().x, y: marker().y });
    expect(clicked.targetId).toBe(90);
    expect(clicked.armed).toBe('Longsword');
  });

  it('sends an armed attack with the marker’s id when its cell is clicked', async () => {
    const state = battle({ unseen: [marker()] });
    const sent: WindowAction[] = [];
    const turn = new TurnController(
      null,
      deps({
        send: async (_, body) => (sent.push(body), reply(state)),
      }),
    );
    turn.sync(state, 7);
    turn.arm('Longsword');
    turn.clickCell({ x: marker().x, y: marker().y });
    await flush();
    expect(sent).toEqual([{ kind: 'attack', actor_id: 1, target_id: 90, action_name: 'Longsword' }]);
  });

  it('names a marker in a picker and picks it on its cell', async () => {
    const needs = {
      kind: 'use' as const,
      fixed: { action_name: 'shove' },
      fields: [{ kind: 'creature' as const, field: 'target_id', label: 'Target', required: true, candidates: [3, 90] }],
    };
    const state = battle({
      legal_actions: [{ id: 'shove', label: 'Shove', hint: '', needs }],
      unseen: [marker()],
    });
    const turn = new TurnController(null, deps());
    turn.sync(state, 7);
    await turn.choose({ id: 'shove', name: 'shove', text: 'Shove', hint: '', needs });
    turn.clickCell({ x: marker().x, y: marker().y });
    expect(turn.picker?.picks).toEqual({ target_id: { kind: 'creature', id: 90 } });
    const { body } = render(ActionPicker, { props: { turn } });
    expect(body).toContain(strings.battle.unseen.name);
    expect(body).not.toContain('#90');
  });
});

describe('a stopped walk', () => {
  it('puts the blocked line on the turn bar note after a move that did not reach its target', async () => {
    const state = battle();
    const blocked = logEntry({ id: 2, kind: 'move_blocked', text: 'Something is in the way.' });
    const turn = new TurnController(
      null,
      deps({
        send: async () =>
          reply(state, [blocked], { position: { x: 2, y: 2 }, movement_left: 30, reached_target: false }),
      }),
    );
    turn.sync(state, 7);
    turn.onKey(press('m'));
    turn.onKey(press('ArrowLeft'));
    turn.onKey(press(' '));
    await flush();
    expect(turn.note).toBe('Something is in the way.');
  });

  it('keeps the pause note when the reply carries both a pause and a blocked line', async () => {
    const state = battle();
    const blocked = logEntry({ id: 2, kind: 'move_blocked', text: 'Something is in the way.' });
    const turn = new TurnController(
      null,
      deps({
        send: async () =>
          reply(state, [blocked], {
            position: { x: 2, y: 2 },
            movement_left: 30,
            reached_target: false,
            paused: { remaining_target: { x: 6, y: 2 }, reactors: [{ id: 3, name: 'Goblin' }] },
          }),
      }),
    );
    turn.sync(state, 7);
    turn.onKey(press('m'));
    turn.onKey(press('ArrowLeft'));
    turn.onKey(press(' '));
    await flush();
    expect(turn.note).toBe(strings.battle.move.paused('Goblin'));
  });
});

describe('the fight log with unseen entries', () => {
  it('renders a null actor and a blocked move as plain text', () => {
    const log = [
      logEntry({ id: 2, kind: 'move_blocked', text: 'Something is in the way.' }),
      logEntry({ id: 1, actor_id: null, kind: 'turn_start', text: 'Something unseen takes its turn.' }),
    ];
    const { body } = render(FightLog, { props: { log, combatants: [hero, friend, goblin, wolf], totals: new Map() } });
    expect(body).toContain('Something is in the way.');
    expect(body).toContain('Something unseen takes its turn.');
    expect(body).not.toContain('undefined');
  });
});
