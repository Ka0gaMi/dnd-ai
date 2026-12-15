// FS1a package 6: the window acts on the map. Request bodies, where each legal action goes, the nudge, the keys,
// the beat queue and the previews, all as plain functions and stores with no page.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  actionPlace,
  aimWords,
  attackBody,
  cellIntent,
  cycle,
  endTurnBody,
  fightKey,
  foeIntent,
  moveBody,
  moveWords,
  nudgeFor,
  nudgeText,
  orderTargets,
  postAct,
  previewAttack,
  previewMove,
  Previewer,
  provokeWarning,
  sortActions,
  useBody,
  type ActReply,
  type AttackPreview,
  type FightKeyPress,
  type FightKeyState,
  type MovePreview,
  type WindowAction,
} from '../src/lib/act';
import { BEAT_MS, BEAT_MS_REDUCED, BeatQueue, beatPauseMs, isBeat, playable, replyMayShow } from '../src/lib/beats';
import { CombatStore } from '../src/lib/combat.svelte';
import { TurnController, type TurnDeps } from '../src/lib/turn.svelte';
import type { BattleState, Combatant, CombatEventPayload, CombatLogEntry, LegalAction } from '../src/lib/types';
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
const warrior = combatant({ id: 3, name: 'Goblin Warrior', team: 'enemy', kind: 'monster', x: 3, y: 2 });
const wolf = combatant({ id: 4, name: 'Wolf', team: 'enemy', kind: 'monster', x: 6, y: 6 });

const LEGAL: LegalAction[] = [
  { id: 'move', label: 'Move (30 ft left)', hint: '' },
  { id: 'attack:Longsword', label: 'Attack: Longsword ×2', hint: '+5 to hit' },
  { id: 'attack:Javelin', label: 'Attack: Javelin', hint: '+5 to hit' },
  { id: 'dash', label: 'Dash', hint: '' },
  { id: 'dodge', label: 'Dodge', hint: '' },
  { id: 'disengage', label: 'Disengage', hint: '' },
  { id: 'stand', label: 'Stand up', hint: '' },
  { id: 'help', label: 'Help', hint: '' },
  { id: 'shove', label: 'Shove', hint: '' },
  { id: 'cast:Fire Bolt', label: 'Cast Fire Bolt', hint: '' },
  { id: 'feature:second_wind', label: 'Bonus action: Second Wind (1 left)', hint: '' },
  { id: 'reaction:Parry', label: 'Reaction: Parry', hint: '' },
];

const MAP = { w: 8, h: 8, rows: Array.from({ length: 8 }, () => '........'), features: [] };

function battle(over: Partial<BattleState> = {}, driver: 'chat' | 'window' | null = 'window', activeId = 1): BattleState {
  const combatants = over.combatants ?? [hero, friend, warrior, wolf];
  const up = combatants.find((c) => c.id === activeId) ?? null;
  return {
    encounter: { id: 5, status: 'active', round: 1, turn_index: 0, seed: 1, visibility: 'bars', outcome: null, ...(driver ? { driver } : {}) },
    map: MAP,
    round: 1,
    turn_index: 0,
    combatants,
    active: up ? { id: up.id, name: up.name, team: up.team, kind: up.kind } : null,
    legal_actions: LEGAL,
    effects: [],
    log_tail: [],
    ...over,
  };
}

let nextLog = 100;
const entry = (actor: number, text: string): CombatLogEntry => ({
  id: nextLog++,
  round: 1,
  actor_id: actor,
  target_id: null,
  kind: 'move',
  payload: {},
  text,
  ts: '2026-12-15T10:00:00.000Z',
});

const event = (state: BattleState, ...log: CombatLogEntry[]): CombatEventPayload => ({ tool: 'move_token', encounter_id: state.encounter.id, log, state });

const movePreview = (over: Partial<MovePreview> = {}): MovePreview => ({
  reachable: true,
  path: [{ x: 1, y: 2 }],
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

describe('the request bodies', () => {
  it('builds a move, an attack, a no-target action and end turn exactly as the act route takes them', () => {
    expect(moveBody(1, { x: 3, y: 4 })).toEqual({ kind: 'move', actor_id: 1, to: { x: 3, y: 4 } });
    expect(attackBody(1, 3, 'Longsword')).toEqual({ kind: 'attack', actor_id: 1, target_id: 3, action_name: 'Longsword' });
    expect(useBody(2, 'dodge')).toEqual({ kind: 'use', actor_id: 2, action_name: 'dodge' });
    expect(endTurnBody(1)).toEqual({ kind: 'end_turn', actor_id: 1 });
  });

  describe('on the wire', () => {
    const real = globalThis.fetch;
    afterEach(() => {
      globalThis.fetch = real;
    });

    it('posts the body to the act route and surfaces a refusal as the server wrote it', async () => {
      const calls: Array<{ url: string; init?: RequestInit }> = [];
      globalThis.fetch = vi.fn(async (url: RequestInfo | URL, init?: RequestInit) => {
        calls.push({ url: String(url), init });
        return new Response(JSON.stringify({ error: 'It is Wolf’s turn, not Bram’s. Wait for Bram’s turn.' }), { status: 409 });
      }) as typeof fetch;
      await expect(postAct(7, endTurnBody(1))).rejects.toThrow('It is Wolf’s turn, not Bram’s. Wait for Bram’s turn.');
      expect(calls[0]!.url).toBe('/api/campaigns/7/combat/act');
      expect(calls[0]!.init?.method).toBe('POST');
      expect(JSON.parse(String(calls[0]!.init?.body))).toEqual({ kind: 'end_turn', actor_id: 1 });
    });

    it('asks the two previews at their addresses, the attack name encoded', async () => {
      const urls: string[] = [];
      globalThis.fetch = vi.fn(async (url: RequestInfo | URL) => {
        urls.push(String(url));
        return new Response('{}', { status: 200 });
      }) as typeof fetch;
      await previewMove(7, 1, { x: 3, y: 4 });
      await previewAttack(7, 1, 3, 'Heavy Crossbow');
      expect(urls).toEqual([
        '/api/campaigns/7/combat/preview/move?actor=1&x=3&y=4',
        '/api/campaigns/7/combat/preview/attack?actor=1&target=3&action=Heavy%20Crossbow',
      ]);
    });
  });
});

describe('where each legal action goes', () => {
  it('makes attack buttons of the attack ids, no-target buttons of the plain standard actions, and lists the rest', () => {
    const sorted = sortActions(LEGAL);
    expect(sorted.attacks.map((a) => [a.name, a.text])).toEqual([
      ['Longsword', 'Longsword ×2'],
      ['Javelin', 'Javelin'],
    ]);
    expect(sorted.uses.map((u) => u.name)).toEqual(['dash', 'dodge', 'disengage', 'stand']);
    expect(sorted.listed.map((l) => l.id)).toEqual(['help', 'shove', 'cast:Fire Bolt', 'feature:second_wind', 'reaction:Parry']);
  });

  it('leaves moving to the map, so Move is neither a button nor listed', () => {
    expect(actionPlace({ id: 'move', label: 'Move (30 ft left)', hint: '' })).toBe('map');
    expect(actionPlace({ id: 'escape_grapple', label: 'Escape the grapple', hint: '' })).toBe('use');
    expect(actionPlace({ id: 'ready', label: 'Ready', hint: '' })).toBe('listed');
  });
});

describe('the end-turn nudge', () => {
  it('asks when the Action or the Bonus Action is unused and something legal would use it', () => {
    expect(nudgeFor(hero, LEGAL, 5, null)).toEqual({ action: true, bonus: true });
    expect(nudgeFor({ action_used: true, bonus_used: false }, LEGAL, 5, null)).toEqual({ action: false, bonus: true });
    expect(nudgeText({ action: true, bonus: true })).toBe('Action and Bonus Action still unused.');
  });

  it('does not ask when nothing legal is left to use them', () => {
    const left: LegalAction[] = [
      { id: 'move', label: 'Move (5 ft left)', hint: '' },
      { id: 'reaction:Parry', label: 'Reaction: Parry', hint: '' },
      { id: 'feature:action_surge', label: 'Action Surge (no action) (1 left)', hint: '' },
    ];
    expect(nudgeFor(hero, left, 5, null)).toBeNull();
    expect(nudgeFor({ action_used: true, bonus_used: true }, LEGAL, 5, null)).toBeNull();
  });

  it('does not ask again in a fight it was turned off for, but does in the next one', () => {
    expect(nudgeFor(hero, LEGAL, 5, 5)).toBeNull();
    expect(nudgeFor(hero, LEGAL, 6, 5)).not.toBeNull();
  });

  it('asks once in place, then ends the turn and remembers "don’t ask again" for this fight', async () => {
    const sent: WindowAction[] = [];
    let off: number | null = null;
    const turn = new TurnController(null, deps({ send: async (_, body) => (sent.push(body), reply(battle())), nudgeOff: { read: () => off, write: (id) => (off = id) } }));
    turn.sync(battle(), 7);
    await turn.endTurn();
    expect(turn.nudge).toEqual({ action: true, bonus: true });
    expect(sent).toEqual([]);
    turn.dontAsk = true;
    await turn.endAnyway();
    expect(sent).toEqual([{ kind: 'end_turn', actor_id: 1 }]);
    expect(off).toBe(5);
    expect(turn.nudge).toBeNull();
    await turn.endTurn();
    expect(sent).toHaveLength(2);
  });
});

describe('the fight keys', () => {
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
  const idle: FightKeyState = { windowRun: true, myTurn: true, moveMode: false, armed: false, nudgeOpen: false };
  const moving: FightKeyState = { ...idle, moveMode: true };
  const armed: FightKeyState = { ...idle, armed: true };

  it('M enters move mode, the arrows move the cursor, and M or Space moves there', () => {
    expect(fightKey(press('m'), idle)).toEqual({ kind: 'move-mode' });
    expect(fightKey(press('M'), idle)).toEqual({ kind: 'move-mode' });
    expect(fightKey(press('ArrowLeft'), moving)).toEqual({ kind: 'cursor', dx: -1, dy: 0 });
    expect(fightKey(press('ArrowDown'), moving)).toEqual({ kind: 'cursor', dx: 0, dy: 1 });
    expect(fightKey(press('m'), moving)).toEqual({ kind: 'confirm-move' });
    expect(fightKey(press(' '), moving)).toEqual({ kind: 'confirm-move' });
    expect(fightKey(press('ArrowLeft'), idle)).toEqual({ kind: 'none' });
  });

  it('A arms and cycles the attacks, Tab and Shift+Tab walk the foes only while armed, Space attacks', () => {
    expect(fightKey(press('a'), idle)).toEqual({ kind: 'arm-next' });
    expect(fightKey(press('A'), armed)).toEqual({ kind: 'arm-next' });
    expect(fightKey(press('Tab'), armed)).toEqual({ kind: 'target', step: 1 });
    expect(fightKey(press('Tab', { shift: true }), armed)).toEqual({ kind: 'target', step: -1 });
    expect(fightKey(press('Tab'), idle)).toEqual({ kind: 'none' });
    expect(fightKey(press(' '), armed)).toEqual({ kind: 'attack' });
    expect(fightKey(press(' '), idle)).toEqual({ kind: 'none' });
  });

  it('E ends the turn, and Escape cancels only when there is something to cancel', () => {
    expect(fightKey(press('e'), idle)).toEqual({ kind: 'end-turn' });
    expect(fightKey(press('Escape'), armed)).toEqual({ kind: 'cancel' });
    expect(fightKey(press('Escape'), moving)).toEqual({ kind: 'cancel' });
    expect(fightKey(press('Escape'), { ...idle, nudgeOpen: true })).toEqual({ kind: 'cancel' });
    expect(fightKey(press('Escape'), idle)).toEqual({ kind: 'none' });
  });

  it('never binds Enter, nor the stage tabs 1 to 3', () => {
    for (const state of [idle, moving, armed]) {
      for (const key of ['Enter', '1', '2', '3']) expect(fightKey(press(key), state)).toEqual({ kind: 'none' });
    }
  });

  it('does nothing in editable text, on repeat, with a dialog open, with a dock card waiting, or with a modifier', () => {
    for (const over of [
      { source: 'text' as const },
      { source: 'select' as const },
      { repeat: true },
      { modalOpen: true },
      { dockWaiting: true },
      { modified: true },
    ]) {
      for (const key of ['m', 'a', 'e', 'Tab', ' ', 'Escape', 'ArrowUp']) {
        expect(fightKey(press(key, over), armed), `${key} ${JSON.stringify(over)}`).toEqual({ kind: 'none' });
      }
    }
  });

  it('leaves Space to a focused button', () => {
    expect(fightKey(press(' ', { source: 'button' }), armed)).toEqual({ kind: 'none' });
    expect(fightKey(press('a', { source: 'button' }), idle)).toEqual({ kind: 'arm-next' });
  });

  it('does nothing on another combatant’s turn or in a chat-run fight', () => {
    for (const key of ['m', 'a', 'e', 'Tab', ' ', 'Escape']) {
      expect(fightKey(press(key), { ...armed, myTurn: false })).toEqual({ kind: 'none' });
      expect(fightKey(press(key), { ...armed, windowRun: false })).toEqual({ kind: 'none' });
    }
  });

  it('drives the controller: M, an arrow and Space send a move to the cursor', async () => {
    const sent: WindowAction[] = [];
    const turn = new TurnController(null, deps({ send: async (_, body) => (sent.push(body), reply(battle())) }));
    turn.sync(battle(), 7);
    expect(turn.onKey(press('m'))).toBe(true);
    expect(turn.cursor).toEqual({ x: 2, y: 2 });
    turn.onKey(press('ArrowLeft'));
    turn.onKey(press('ArrowUp'));
    expect(turn.cursor).toEqual({ x: 1, y: 1 });
    turn.onKey(press('ArrowRight'));
    turn.onKey(press(' '));
    await flush();
    expect(sent).toEqual([{ kind: 'move', actor_id: 1, to: { x: 2, y: 1 } }]);
    expect(turn.moveMode).toBe(false);
    expect(turn.onKey(press('Enter'))).toBe(false);
  });

  it('drives the controller: A arms the first attack on the nearest foe, Tab moves on, Space attacks', async () => {
    const sent: WindowAction[] = [];
    const turn = new TurnController(null, deps({ send: async (_, body) => (sent.push(body), reply(battle())) }));
    turn.sync(battle(), 7);
    turn.onKey(press('a'));
    expect(turn.armed).toBe('Longsword');
    expect(turn.targetId).toBe(3);
    turn.onKey(press('a'));
    expect(turn.armed).toBe('Javelin');
    turn.onKey(press('Tab'));
    expect(turn.targetId).toBe(4);
    turn.onKey(press(' '));
    await flush();
    expect(sent).toEqual([{ kind: 'attack', actor_id: 1, target_id: 4, action_name: 'Javelin' }]);
    turn.onKey(press('Escape'));
    expect(turn.armed).toBeNull();
  });
});

describe('the beat queue', () => {
  it('shows its steps in order, one per tick, and Skip shows the rest at once', () => {
    const shown: number[] = [];
    const queue = new BeatQueue<number>((n) => shown.push(n));
    for (const n of [1, 2, 3, 4]) queue.push(n);
    expect(queue.tick()).toBe(true);
    expect(shown).toEqual([1]);
    queue.tick();
    expect(shown).toEqual([1, 2]);
    expect(queue.skip()).toBe(2);
    expect(shown).toEqual([1, 2, 3, 4]);
    expect(queue.tick()).toBe(false);
  });

  it('holds while a reaction would be asked, and carries on when let go', () => {
    const shown: number[] = [];
    const queue = new BeatQueue<number>((n) => shown.push(n));
    queue.push(1);
    queue.hold(true);
    // The step already waiting led up to the moment asked about, so it still shows; a later one waits.
    queue.push(2);
    expect(queue.tick()).toBe(true);
    expect(queue.tick()).toBe(false);
    expect(queue.held).toBe(true);
    queue.hold(false);
    expect(queue.tick()).toBe(true);
    expect(shown).toEqual([1, 2]);
  });

  it('waits only for a turn the player does not play, in a window-run fight', () => {
    const mine = battle();
    const theirs = battle({}, 'window', 3);
    expect(isBeat(mine, event(theirs), 0)).toBe(false);
    expect(isBeat(theirs, event(theirs), 0)).toBe(true);
    expect(isBeat(mine, event(mine), 2)).toBe(true);
    expect(isBeat(battle({}, 'chat', 3), event(battle({}, 'chat', 3)), 0)).toBe(false);
    // An older server sends no driver at all: that fight is the chat's.
    expect(isBeat(battle({}, null, 3), event(battle({}, null, 3)), 0)).toBe(false);
    expect(playable({ team: 'party', kind: 'companion' })).toBe(true);
    expect(playable({ team: 'party', kind: 'monster' })).toBe(false);
  });

  it('pauses about 600 ms between steps, much less under reduced motion', () => {
    expect(beatPauseMs(false)).toBe(BEAT_MS);
    expect(BEAT_MS).toBe(600);
    expect(beatPauseMs(true)).toBe(BEAT_MS_REDUCED);
    expect(BEAT_MS_REDUCED).toBeLessThan(BEAT_MS / 3);
  });

  describe('in the combat store', () => {
    beforeEach(() => {
      vi.useFakeTimers();
    });
    afterEach(() => {
      vi.useRealTimers();
    });

    const gobUp = battle({}, 'window', 3);
    const gobMoved = battle({ combatants: [hero, friend, { ...warrior, x: 4 }, wolf] }, 'window', 3);
    const wolfUp = battle({}, 'window', 4);
    const heroBack = battle({}, 'window', 1);

    it('applies the player’s own step at once, then shows the other side’s one per pause, in order', () => {
      const store = new CombatStore(false);
      store.applySnapshot(battle());
      store.applyEvent(event(gobUp, entry(1, 'Bram ends his turn.')));
      expect(store.state?.active?.id).toBe(3);
      expect(store.beatsWaiting).toBe(0);
      store.applyEvent(event(gobMoved, entry(3, 'The goblin steps up.')));
      store.applyEvent(event(wolfUp, entry(3, 'The goblin ends its turn.')));
      store.applyEvent(event(heroBack, entry(4, 'The wolf ends its turn.')));
      // The first step shows at once; the next two wait a pause each.
      expect(store.state?.combatants.find((c) => c.id === 3)?.x).toBe(4);
      expect(store.beatsWaiting).toBe(2);
      vi.advanceTimersByTime(BEAT_MS);
      expect(store.state?.active?.id).toBe(4);
      expect(store.beatsWaiting).toBe(1);
      vi.advanceTimersByTime(BEAT_MS);
      expect(store.state?.active?.id).toBe(1);
      expect(store.beatsWaiting).toBe(0);
      expect(store.log.map((e) => e.text)).toEqual(['The wolf ends its turn.', 'The goblin ends its turn.', 'The goblin steps up.', 'Bram ends his turn.']);
    });

    it('Skip shows every waiting step at once', () => {
      const store = new CombatStore(false);
      store.applySnapshot(gobUp);
      store.applyEvent(event(gobMoved, entry(3, 'a')));
      store.applyEvent(event(wolfUp, entry(3, 'b')));
      store.applyEvent(event(heroBack, entry(4, 'c')));
      expect(store.beatsWaiting).toBe(2);
      store.skipBeats();
      expect(store.beatsWaiting).toBe(0);
      expect(store.state?.active?.id).toBe(1);
    });

    it('never lets the reply to end turn overtake a waiting step', () => {
      const store = new CombatStore(false);
      store.applySnapshot(battle());
      const ended = entry(1, 'Bram ends his turn.');
      store.applyEvent(event(gobUp, ended));
      store.applyEvent(event(gobMoved, entry(3, 'a')));
      store.applyEvent(event(wolfUp, entry(3, 'b')));
      expect(store.beatsWaiting).toBe(1);
      store.applyReply({ log: [ended], state: gobUp });
      expect(store.state?.combatants.find((c) => c.id === 3)?.x).toBe(4);
      expect(store.beatsWaiting).toBe(1);
      expect(replyMayShow({ log: [ended], state: gobUp }, 1, 0)).toBe(false);
      // Nor an older reply once the queue is empty.
      store.skipBeats();
      store.applyReply({ log: [ended], state: gobUp });
      expect(store.state?.active?.id).toBe(4);
    });

    it('shows the reply to the player’s own action at once when nothing waits', () => {
      const store = new CombatStore(false);
      store.applySnapshot(battle());
      const moved = battle({ combatants: [{ ...hero, x: 1 }, friend, warrior, wolf] });
      store.applyReply({ log: [entry(1, 'Bram steps back.')], state: moved });
      expect(store.state?.combatants[0]?.x).toBe(1);
    });

    it('never queues in a chat-run fight', () => {
      const store = new CombatStore(false);
      const chat = battle({}, 'chat', 3);
      store.applySnapshot(chat);
      store.applyEvent(event(battle({ combatants: [hero, friend, { ...warrior, x: 4 }, wolf] }, 'chat', 3), entry(3, 'a')));
      store.applyEvent(event(battle({}, 'chat', 4), entry(3, 'b')));
      expect(store.beatsWaiting).toBe(0);
      expect(store.state?.active?.id).toBe(4);
    });

    it('stops at the reaction hook until it is let go', () => {
      const store = new CombatStore(false);
      store.applySnapshot(gobUp);
      store.holdBeatsForReaction(true);
      store.applyEvent(event(gobMoved, entry(3, 'a')));
      vi.advanceTimersByTime(BEAT_MS * 3);
      expect(store.beatsWaiting).toBe(1);
      store.holdBeatsForReaction(false);
      expect(store.beatsWaiting).toBe(0);
      expect(store.state?.combatants.find((c) => c.id === 3)?.x).toBe(4);
    });

    it('turns the controls off while steps wait, and names whose turn is shown', () => {
      const store = new CombatStore(false);
      store.applySnapshot(gobUp);
      store.applyEvent(event(gobMoved, entry(3, 'a')));
      store.applyEvent(event(heroBack, entry(3, 'b')));
      const turn = new TurnController(store, deps());
      turn.sync(store.state!, 7);
      expect(turn.canAct).toBe(false);
      expect(strings.battle.turn.showing(store.state!.active!.name)).toBe('Showing Goblin Warrior’s turn');
      store.skipBeats();
      turn.sync(store.state!, 7);
      expect(turn.canAct).toBe(true);
    });
  });
});

describe('the previews', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('drops a stale answer: only the newest question is answered', async () => {
    const answers: string[] = [];
    const previewer = new Previewer<string>(100);
    let first!: (value: string) => void;
    previewer.request(() => new Promise((resolve) => (first = resolve)), (a) => answers.push(a ?? 'null'));
    vi.advanceTimersByTime(100);
    previewer.request(() => Promise.resolve('second'), (a) => answers.push(a ?? 'null'));
    vi.advanceTimersByTime(100);
    await vi.runAllTimersAsync();
    first('first');
    await vi.runAllTimersAsync();
    expect(answers).toEqual(['second']);
  });

  it('waits for the pointer to rest before asking', async () => {
    const ask = vi.fn(() => Promise.resolve('x'));
    const previewer = new Previewer<string>(100);
    previewer.request(ask, () => undefined);
    previewer.request(ask, () => undefined);
    previewer.request(ask, () => undefined);
    expect(ask).not.toHaveBeenCalled();
    vi.advanceTimersByTime(100);
    expect(ask).toHaveBeenCalledTimes(1);
  });

  it('answers a failed preview with null, and the click still moves to a lit cell', async () => {
    const answers: unknown[] = [];
    const previewer = new Previewer<MovePreview>(10);
    previewer.request(() => Promise.reject(new Error('404')), (a) => answers.push(a));
    await vi.runAllTimersAsync();
    expect(answers).toEqual([null]);
    expect(cellIntent({ cell: { x: 1, y: 2 }, occupant: null, reachable: new Set(['1,2']), preview: null })).toEqual({ kind: 'move', to: { x: 1, y: 2 } });

    const sent: WindowAction[] = [];
    const turn = new TurnController(
      null,
      deps({ send: async (_, body) => (sent.push(body), reply(battle())), previewMove: () => Promise.reject(new Error('404')) }),
    );
    turn.sync(battle(), 7);
    turn.hoverCell({ x: 1, y: 2 });
    await vi.runAllTimersAsync();
    expect(turn.movePlan).toBeNull();
    turn.clickCell({ x: 1, y: 2 });
    await vi.runAllTimersAsync();
    expect(sent).toEqual([{ kind: 'move', actor_id: 1, to: { x: 1, y: 2 } }]);
  });

  it('shows why an unreachable cell cannot be reached, and sends nothing', async () => {
    const sent: WindowAction[] = [];
    const turn = new TurnController(
      null,
      deps({ send: async (_, body) => (sent.push(body), reply(battle())), previewMove: async () => movePreview({ reachable: false, why_not: 'A wall is in the way.' }) }),
    );
    turn.sync(battle(), 7);
    turn.hoverCell({ x: 7, y: 7 });
    await vi.runAllTimersAsync();
    turn.clickCell({ x: 7, y: 7 });
    expect(turn.note).toBe('A wall is in the way.');
    expect(sent).toEqual([]);
    expect(cellIntent({ cell: { x: 7, y: 7 }, occupant: null, reachable: new Set(), preview: null })).toEqual({ kind: 'why', text: strings.battle.move.unreachable });
  });

  it('names every foe a walk lets strike', () => {
    expect(provokeWarning([{ name: 'Goblin Warrior' }])).toBe('Leaves Goblin Warrior’s reach: it may attack');
    expect(provokeWarning([{ name: 'Goblin Warrior' }, { name: 'Wolf' }, { name: 'Ogre' }])).toBe('Leaves the reach of Goblin Warrior, Wolf and Ogre: each may attack');
    expect(provokeWarning([])).toBeNull();
    const lines = moveWords(movePreview({ cost_ft: 15, movement_left_after: 15, provokes: [{ id: 3, name: 'Goblin Warrior' }, { id: 4, name: 'Wolf' }] }));
    expect(lines).toEqual(['15 ft there, 15 ft left after', 'Leaves the reach of Goblin Warrior and Wolf: each may attack']);
  });

  it('puts the aim in plain words: range, cover, Disadvantage and its reasons, or why not', () => {
    expect(aimWords(aimPreview({ range: 'long', cover: 'half', advantage: 'disadvantage', reasons: ['long range'], distance_ft: 60 }), 'Wolf')).toEqual([
      'Wolf, 60 ft away',
      'Long range · Half cover',
      'Disadvantage: long range',
    ]);
    expect(aimWords(aimPreview({ can_attack: false, why_not: 'Wolf is out of reach.', range: 'out' }), 'Wolf')).toEqual(['Wolf, 5 ft away', 'Wolf is out of reach.']);
  });
});

describe('a click on a foe', () => {
  it('attacks with the armed attack, unless the server said it cannot be made', () => {
    expect(foeIntent('Longsword', ['Longsword'], aimPreview())).toEqual({ kind: 'attack', action: 'Longsword' });
    expect(foeIntent('Longsword', ['Longsword'], null)).toEqual({ kind: 'attack', action: 'Longsword' });
    expect(foeIntent('Longsword', ['Longsword'], aimPreview({ can_attack: false, why_not: 'Too far.' }))).toEqual({ kind: 'why', text: 'Too far.' });
  });

  it('with nothing armed arms the only attack, or asks which one', () => {
    expect(foeIntent(null, ['Longsword'], null)).toEqual({ kind: 'arm', action: 'Longsword' });
    expect(foeIntent(null, ['Longsword', 'Javelin'], null)).toEqual({ kind: 'pick' });
    expect(foeIntent(null, [], null)).toEqual({ kind: 'why', text: strings.battle.turn.noAttack });
  });

  it('orders the foes Tab walks: the ones the server says can be hit first, nearest first', () => {
    const order = orderTargets([hero, friend, warrior, wolf, { ...wolf, id: 9, alive: false }], hero, (id) => (id === 4 ? true : id === 3 ? false : undefined));
    expect(order).toEqual([4, 3]);
    expect(orderTargets([hero, warrior, wolf], hero, () => undefined)).toEqual([3, 4]);
    expect(cycle([3, 4], null, 1)).toBe(3);
    expect(cycle([3, 4], 4, 1)).toBe(3);
    expect(cycle([3, 4], 3, -1)).toBe(4);
  });
});

const flush = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));

/** Stand-in calls for a controller: nothing reaches a network. */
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

function reply(state: BattleState): ActReply {
  return { action: 'move', log: [], state };
}
