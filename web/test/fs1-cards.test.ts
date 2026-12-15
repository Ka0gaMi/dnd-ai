// FS1a package 11: the cards of a fight. The dock's order, the reaction card, a beat queue that survives a refetch,
// roll cards with no countdown, the closing card, going down and dying, the tutorial's tips and a stalled fight.
import { render } from 'svelte/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import RollPrompt from '../src/components/RollPrompt.svelte';
import { BEAT_MS, BeatQueue, snapshotNewer } from '../src/lib/beats';
import { closingChoices, closingWords, defeatSentence, endedWindowFight, skirmishOf } from '../src/lib/closing';
import { CombatStore } from '../src/lib/combat.svelte';
import { fightKey, type FightKeyPress } from '../src/lib/act';
import { deathCard, deathChoices, fallenLines, keepFoughtOn, pcDied, railState, STALL_MS, stalledFight } from '../src/lib/fallen';
import { ReactionStore, type ReactionCard } from '../src/lib/reactions.svelte';
import { rollLimit, rollTimer, RollPromptStore } from '../src/lib/rollprompt.svelte';
import type { FightRecord, SkirmishItem } from '../src/lib/skirmish';
import { GameStore } from '../src/lib/store.svelte';
import { arriveTips, dueTips, TIP_IDS, tipCard, tipFacts, type TipFacts, type TipId } from '../src/lib/tips';
import type { BattleState, Combatant, CombatEventPayload, CombatLogEntry, PendingRoll } from '../src/lib/types';
import { CARD_PRIORITY, DOCK_HOLDS_KEYS, dockTakesEnter, heldCard, orderCards, type DockCard } from '../src/shell/dock';
import { createPrefs, type PrefStorage } from '../src/shell/prefs';
import { strings } from '../src/shell/strings';

// --- fixtures ------------------------------------------------------------------------------------------------------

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

const borg = combatant({ id: 1, name: 'Borg', team: 'party', kind: 'pc', x: 2, y: 2 });
const elowen = combatant({ id: 2, name: 'Elowen', team: 'party', kind: 'companion', x: 1, y: 1 });
const ghoul = combatant({ id: 3, name: 'Ghoul', team: 'enemy', kind: 'monster', x: 3, y: 2 });
const rat = combatant({ id: 4, name: 'Giant Rat', team: 'enemy', kind: 'monster', x: 6, y: 6 });

const MAP = { w: 8, h: 8, rows: Array.from({ length: 8 }, () => '........'), features: [] };

function battle(
  o: { combatants?: Combatant[]; active?: number | null; driver?: 'chat' | 'window'; id?: number; status?: 'active' | 'ended'; log?: CombatLogEntry[]; outcome?: string | null } = {},
): BattleState {
  const combatants = o.combatants ?? [borg, elowen, ghoul, rat];
  const up = o.active === null ? null : (combatants.find((c) => c.id === (o.active ?? 1)) ?? null);
  return {
    encounter: { id: o.id ?? 5, status: o.status ?? 'active', round: 1, turn_index: 0, seed: 1, visibility: 'bars', outcome: o.outcome ?? null, driver: o.driver ?? 'window' },
    map: MAP,
    round: 1,
    turn_index: 0,
    combatants,
    active: up ? { id: up.id, name: up.name, team: up.team, kind: up.kind } : null,
    legal_actions: [],
    effects: [],
    log_tail: o.log ?? [],
  };
}

let nextLog = 500;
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

const reaction = (id: number, over: Partial<ReactionCard> = {}): ReactionCard => ({
  id,
  campaign_id: 7,
  encounter_id: 5,
  kind: 'opportunity_attack',
  reactor_id: 1,
  reactor_name: 'Borg',
  trigger_id: 3,
  trigger: 'Ghoul is leaving Borg’s reach.',
  options: [
    { id: 'attack:Greataxe', label: 'Attack with Greataxe', does: 'one attack on Ghoul before it gets away, using Borg’s reaction' },
    { id: 'pass', label: 'Let it go', does: 'Ghoul goes on its way and Borg keeps the reaction' },
  ],
  created_at: '2026-12-15T10:00:02.000Z',
  answered_at: null,
  choice: null,
  source: null,
  ...over,
});

const memory = (): PrefStorage & { map: Map<string, string> } => {
  const map = new Map<string, string>();
  return { map, getItem: (k) => map.get(k) ?? null, setItem: (k, v) => void map.set(k, v), removeItem: (k) => void map.delete(k) };
};

// --- the dock --------------------------------------------------------------------------------------------------------

describe('the dock with a roll, a reaction, a decision and tips', () => {
  const roll = (at: number, working = false): DockCard => ({ kind: 'roll', key: 'roll:9', seq: 9, at, label: 'Time to roll', what: 'Attack', enter: true, working });
  const react = (at: number): DockCard => ({ kind: 'reaction', key: 'reaction:4', seq: 4, at, label: 'Reaction', what: 'Ghoul leaves', enter: false });
  const decision = (working = false): DockCard => ({ kind: 'decision', key: 'decision:2', seq: 2, label: 'Decision', what: 'A boon', enter: false, working });
  const tips = (): DockCard[] => [tipCard('turn'), tipCard('reach')];
  const order = (cards: DockCard[]): string[] => orderCards(cards, CARD_PRIORITY, heldCard(cards)).map((c) => c.key);

  const permutations = <T,>(items: T[]): T[][] =>
    items.length <= 1 ? [items] : items.flatMap((item, i) => permutations([...items.slice(0, i), ...items.slice(i + 1)]).map((rest) => [item, ...rest]));

  it('puts an open roll first, a reaction of a later moment next, then a decision, and tips last, whatever the arrival order', () => {
    for (const cards of permutations([roll(1000), react(2000), decision(), ...tips()])) {
      expect(order(cards)).toEqual(['roll:9', 'reaction:4', 'decision:2', 'tip:turn', 'tip:reach']);
    }
  });

  it('puts the reaction before a roll that belongs to a later step, and keeps an open roll of the same moment first', () => {
    for (const cards of permutations([roll(3000), react(2000), decision()])) expect(order(cards)[0]).toBe('reaction:4');
    for (const cards of permutations([roll(2000), react(2000), decision()])) expect(order(cards)[0]).toBe('roll:9');
  });

  it('keeps a card the player is working in at the front, whatever arrives', () => {
    for (const cards of permutations([roll(3000), react(1000), decision(true), ...tips()])) expect(order(cards)[0]).toBe('decision:2');
    for (const cards of permutations([roll(3000, true), react(1000), decision(), ...tips()])) expect(order(cards)[0]).toBe('roll:9');
  });

  it('never lets a reaction, a decision or a tip take Enter', () => {
    const press = { key: 'Enter', modified: false, composing: false, handled: false, source: null } as const;
    for (const card of [react(1), decision(), ...tips()]) expect(dockTakesEnter({ ...press, cardTakesEnter: card.enter }), card.key).toBe(false);
    expect(dockTakesEnter({ ...press, cardTakesEnter: roll(1).enter })).toBe(true);
  });

  it('marks a tip quiet, so the fight’s keys stay live while it leads', () => {
    expect(tipCard('turn').quiet).toBe(true);
    expect([roll(1), react(1), decision()].every((card) => !card.quiet)).toBe(true);
    expect(DOCK_HOLDS_KEYS).toBe('[data-dock-first]:not([data-dock-quiet])');
  });
});

// --- reaction cards --------------------------------------------------------------------------------------------------

describe('the reaction card', () => {
  const apply = (store: GameStore, kind: string, payload: unknown) =>
    store.apply({ type: 'event', event: { campaign_id: 7, event_id: null, kind, text: '', ts: '2026-12-15T10:00:00.000Z', payload } });

  it('is added from the event, quietly: no refetch and no line in the story feed', () => {
    const store = new GameStore();
    expect(apply(store, 'pending_reaction', reaction(4))).toBe('none');
    expect(store.reactions.queue.map((c) => c.id)).toEqual([4]);
  });

  it('is loaded from the list with the page, oldest first, skipping any already answered', async () => {
    const store = new GameStore();
    await store.loadReactions(7, () => Promise.resolve([reaction(6), reaction(4), reaction(5, { answered_at: '2026-12-15T10:00:03.000Z' })]));
    expect(store.reactions.queue.map((c) => c.id)).toEqual([4, 6]);
    // A failed list leaves the cards as they were.
    await store.loadReactions(7, () => Promise.reject(new Error('down')));
    expect(store.reactions.queue.map((c) => c.id)).toEqual([4, 6]);
  });

  it('is dropped on reaction_answered, whoever answered it', () => {
    const store = new GameStore();
    apply(store, 'pending_reaction', reaction(4));
    expect(apply(store, 'reaction_answered', reaction(4, { answered_at: 'now', choice: 'pass', source: 'auto' }))).toBe('none');
    expect(store.reactions.queue).toEqual([]);
  });

  it('is not duplicated when the event and the list both bring it, in either order', async () => {
    const first = new GameStore();
    apply(first, 'pending_reaction', reaction(4));
    await first.loadReactions(7, () => Promise.resolve([reaction(4)]));
    expect(first.reactions.queue.map((c) => c.id)).toEqual([4]);

    const second = new GameStore();
    await second.loadReactions(7, () => Promise.resolve([reaction(4)]));
    apply(second, 'pending_reaction', reaction(4));
    expect(second.reactions.queue.map((c) => c.id)).toEqual([4]);
  });

  it('does not come back from a list fetched before it was answered', async () => {
    const store = new GameStore();
    apply(store, 'pending_reaction', reaction(4));
    apply(store, 'reaction_answered', reaction(4, { answered_at: 'now', choice: 'pass' }));
    await store.loadReactions(7, () => Promise.resolve([reaction(4)]));
    expect(store.reactions.queue).toEqual([]);
  });

  it('sends the chosen option and leaves; a refusal stays on the card in the server’s words', async () => {
    const store = new ReactionStore();
    store.add(reaction(4));
    store.add(reaction(5));
    const send = vi.fn((id: number, choice: string) => Promise.resolve(reaction(id, { answered_at: 'now', choice })));
    await store.answer('attack:Greataxe', send);
    expect(send).toHaveBeenCalledWith(4, 'attack:Greataxe');
    expect(store.queue.map((c) => c.id)).toEqual([5]);

    const refused = 'That reaction has already been answered, so there is nothing left to choose. Wait for the next card.';
    await store.answer('pass', () => Promise.reject(new Error(refused)));
    expect(store.current?.id).toBe(5);
    expect(store.error).toBe(refused);
    expect(store.busy).toBe(false);
  });
});

// --- the beat queue ------------------------------------------------------------------------------------------------

describe('the beat queue around a reaction and a refetch', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  const ghoulUp = battle({ active: 3 });
  const ghoulMoved = battle({ active: 3, combatants: [borg, elowen, { ...ghoul, x: 4 }, rat] });
  const ratUp = battle({ active: 4, combatants: [borg, elowen, { ...ghoul, x: 4 }, rat] });
  const borgBack = battle({ active: 1, combatants: [borg, elowen, { ...ghoul, x: 4 }, { ...rat, x: 5 }] });

  it('plays the steps that led to the reaction, holds the later ones while the card is open, and carries on after', () => {
    const store = new CombatStore(false);
    store.applySnapshot(ghoulUp);
    store.applyEvent(event(ghoulMoved, entry(3, 'The ghoul edges away.')));
    store.applyEvent(event(ghoulMoved, entry(3, 'The ghoul reaches the edge of Borg’s reach.')));
    // The card comes up: the step already waiting still shows, so the map reaches the moment asked about.
    store.holdBeatsForReaction(true, 'Borg');
    expect(store.reactor).toBe('Borg');
    store.applyEvent(event(ratUp, entry(3, 'The ghoul ends its turn.')));
    vi.advanceTimersByTime(BEAT_MS * 5);
    expect(store.log[0]?.text).toBe('The ghoul reaches the edge of Borg’s reach.');
    expect(store.beatsWaiting).toBe(1);
    store.holdBeatsForReaction(false);
    expect(store.reactor).toBeNull();
    expect(store.state?.active?.id).toBe(4);
    expect(store.beatsWaiting).toBe(0);
  });

  it('keeps a snapshot that arrives while steps wait from jumping the display ahead, and applies it at the end when newer', () => {
    const store = new CombatStore(false);
    store.applySnapshot(ghoulUp);
    const a = entry(3, 'a');
    const b = entry(3, 'b');
    const c = entry(4, 'c');
    store.applyEvent(event(ghoulMoved, a));
    store.applyEvent(event(ratUp, b));
    store.applyEvent(event(borgBack, c));
    expect(store.beatsWaiting).toBe(2);
    // Borg was hit: the window resubscribes, and the snapshot is the fight as it stands after the whole sweep and one step more.
    const d = entry(1, 'd');
    const now = { ...borgBack, combatants: borgBack.combatants.map((x) => (x.id === 1 ? { ...x, hp_current: 3 } : x)), log_tail: [a, b, c, d] };
    store.applySnapshot(now);
    expect(store.state?.active?.id).toBe(3);
    expect(store.beatsWaiting).toBe(2);
    vi.advanceTimersByTime(BEAT_MS);
    expect(store.state?.active?.id).toBe(4);
    vi.advanceTimersByTime(BEAT_MS);
    expect(store.state?.active?.id).toBe(1);
    expect(store.state?.combatants[0]?.hp_current).toBe(10);
    // The last step's pause ends, and the newer snapshot lands.
    vi.advanceTimersByTime(BEAT_MS);
    expect(store.state?.combatants[0]?.hp_current).toBe(3);
    expect(store.log.map((e) => e.text)).toEqual(['d', 'c', 'b', 'a']);
  });

  it('drops a snapshot that is no newer than the step the queue ended on', () => {
    const store = new CombatStore(false);
    store.applySnapshot(ghoulUp);
    const a = entry(3, 'a');
    const b = entry(3, 'b');
    store.applyEvent(event(ghoulMoved, a));
    store.applyEvent(event(borgBack, b));
    const stale = { ...ghoulUp, log_tail: [a] };
    store.applySnapshot(stale);
    vi.advanceTimersByTime(BEAT_MS * 3);
    expect(store.state?.active?.id).toBe(1);
    expect(store.beatsWaiting).toBe(0);
    expect(snapshotNewer(stale, b.id)).toBe(false);
    expect(snapshotNewer({ ...stale, log_tail: [a, b, entry(1, 'later')] }, b.id)).toBe(true);
    expect(snapshotNewer(null, b.id)).toBe(true);
  });

  it('weighs a waiting snapshot after Skip too', () => {
    const store = new CombatStore(false);
    store.applySnapshot(ghoulUp);
    const a = entry(3, 'a');
    const b = entry(3, 'b');
    store.applyEvent(event(ghoulMoved, a));
    store.applyEvent(event(ratUp, b));
    const later = entry(4, 'later');
    store.applySnapshot({ ...borgBack, log_tail: [a, b, later] });
    store.skipBeats();
    expect(store.state?.active?.id).toBe(1);
    expect(store.log[0]?.text).toBe('later');
  });

  it('applies the first snapshot of a page load at once', () => {
    const store = new CombatStore(false);
    store.applySnapshot(ratUp);
    expect(store.state?.active?.id).toBe(4);
  });

  it('applies another fight’s snapshot at once, showing what waited first', () => {
    const store = new CombatStore(false);
    store.applySnapshot(ghoulUp);
    store.applyEvent(event(ghoulMoved, entry(3, 'a')));
    store.applyEvent(event(ratUp, entry(3, 'b')));
    store.applySnapshot(battle({ id: 6, active: 1 }));
    expect(store.state?.encounter.id).toBe(6);
    expect(store.beatsWaiting).toBe(0);
  });

  it('applies a chat-run fight’s snapshot at once, as before', () => {
    const store = new CombatStore(false);
    const chat = battle({ driver: 'chat', active: 3 });
    store.applySnapshot(chat);
    store.applyEvent(event(battle({ driver: 'chat', active: 4 }), entry(3, 'a')));
    store.applySnapshot(battle({ driver: 'chat', active: 1 }));
    expect(store.state?.active?.id).toBe(1);
    expect(store.beatsWaiting).toBe(0);
  });

  it('lets an ended fight’s steps play out before an empty snapshot is weighed, so the closing card has its fight', () => {
    const store = new CombatStore(false);
    store.applySnapshot(ghoulUp);
    store.applyEvent(event(ghoulMoved, entry(3, 'a')));
    const over = { ...event(battle({ status: 'ended', active: null, outcome: 'defeat' }), { ...entry(3, 'The fight ends.'), kind: 'encounter_end', payload: { outcome: 'defeat' } }) };
    store.applyEvent(over);
    store.applySnapshot(null);
    expect(store.state?.encounter.status).toBe('active');
    vi.advanceTimersByTime(BEAT_MS * 3);
    expect(store.state?.encounter.status).toBe('ended');
    expect(store.lastEnd?.outcome).toBe('defeat');
    expect(endedWindowFight(store.state)).toBe(true);
  });

  it('holds only from the moment it is asked: a queue held with nothing waiting shows nothing until let go', () => {
    const shown: number[] = [];
    const queue = new BeatQueue<number>((n) => shown.push(n));
    queue.hold(true);
    queue.push(1);
    expect(queue.tick()).toBe(false);
    queue.hold(false);
    expect(queue.tick()).toBe(true);
    expect(shown).toEqual([1]);
  });
});

// --- the roll card's clock ---------------------------------------------------------------------------------------------

describe('the roll card’s time', () => {
  const asked = (over: Partial<PendingRoll> & { timeout_s?: number | null } = {}): PendingRoll =>
    ({
      id: 1,
      campaign_id: 7,
      expr: '1d20+5',
      purpose: 'Attack the ghoul with the greataxe',
      dc: null,
      roll_type: 'attack',
      advantage: 'none',
      created_at: new Date().toISOString(),
      resolved_at: null,
      ...over,
    }) as PendingRoll;

  it('reads the card’s own limit: none for null, the number for a number, the setting for an older server', () => {
    expect(rollLimit({ timeout_s: null }, 60)).toBeNull();
    expect(rollLimit({ timeout_s: 30 }, 60)).toBe(30);
    expect(rollLimit({}, 60)).toBe(60);
    const start = Date.parse('2026-12-15T10:00:00.000Z');
    expect(rollTimer({ created_at: '2026-12-15T10:00:00.000Z', timeout_s: null }, 60, start + 5000)).toBeNull();
    expect(rollTimer({ created_at: '2026-12-15T10:00:00.000Z', timeout_s: 30 }, 60, start + 5000)).toBe(25);
  });

  const head = (timeout: number | null): string => {
    const prompt = new RollPromptStore();
    prompt.add(asked({ timeout_s: timeout }));
    return render(RollPrompt, { props: { prompt, cheat: false, timeoutS: 60, onresolved: () => undefined } }).body;
  };

  it('draws no countdown and says nothing of time on a card with no limit', () => {
    const body = head(null);
    expect(body).toContain('Time to roll');
    expect(body).not.toContain('role="timer"');
    expect(body).not.toMatch(/seconds left|\b\d+s</);
  });

  it('counts down from the card’s own number', () => {
    const body = head(30);
    expect(body).toContain('role="timer"');
    expect(body).toMatch(/\b(29|30)s</);
  });
});

// --- the closing card --------------------------------------------------------------------------------------------------

describe('the closing card', () => {
  const record: FightRecord = {
    outcome: 'victory',
    rounds: 3,
    combatants: [
      { id: 1, name: 'Borg', team: 'party', damage_dealt: 17, damage_taken: 4, healed: 0, alive: true },
      { id: 3, name: 'Ghoul', team: 'enemy', damage_dealt: 4, damage_taken: 9, healed: 0, alive: false },
      { id: 4, name: 'Giant Rat', team: 'enemy', damage_dealt: 0, damage_taken: 8, healed: 0, alive: false },
    ],
    biggest_hit: { by: 'Borg', on: 'Ghoul', amount: 9 },
    dropped: ['Ghoul', 'Giant Rat'],
  };

  it('sums up a victory in words and numbers from the record', () => {
    const said = closingWords({ outcome: 'victory', record });
    expect(said.heading).toBe('Victory');
    expect(said.lines).toEqual([
      '3 rounds',
      'Biggest hit: Borg on Ghoul, 9 damage',
      'Dropped: Ghoul, Giant Rat',
      'Your side dealt 17 damage and took 4.',
      'Foes dealt 4 damage and took 17.',
    ]);
    expect(said.reading).toBe(false);
  });

  it('waits for the record of a skirmish, and has none to wait for elsewhere', () => {
    expect(closingWords({ outcome: 'victory', record: null }).reading).toBe(true);
    expect(closingWords({ outcome: 'victory', record: null, recordComing: false }).reading).toBe(false);
  });

  it('says what these foes do with a beaten party, one sentence per kind naming the foe, and that nothing is lost', () => {
    const kinds = ['left_for_dead', 'robbed', 'captured', 'ransomed', 'killed', 'dragged_off', 'left'];
    const sentences = new Set<string>();
    for (const kind of kinds) {
      const said = closingWords({ outcome: 'defeat', detail: { defeat: kind, by: 'Bandit Captain' }, record: null });
      expect(said.heading).toBe('Defeat');
      expect(said.lines[0], kind).toContain('Bandit Captain');
      expect(said.lines.at(-1)).toBe(strings.fightCards.closing.nothingLost);
      sentences.add(said.lines[0]!);
    }
    expect(sentences.size).toBe(kinds.length);
    expect(defeatSentence({ defeat: 'robbed', by: 'Goblin Boss' })).toBe('Goblin Boss strips the fallen of their coin and gear, then leaves them where they lie.');
    expect(defeatSentence({ defeat: 'something new', by: 'Ogre' })).toBe('Ogre holds the field.');
    // Opened after the end, with no fight state left: no foe to name, and still nothing lost.
    expect(closingWords({ outcome: 'defeat', detail: null, record: null }).lines).toEqual([strings.fightCards.closing.nothingLost]);
  });

  it('says just that of a fight that was left', () => {
    expect(closingWords({ outcome: 'other', record: null })).toEqual({ heading: 'You left this fight', lines: ['You left this fight before it was decided.'], reading: false });
    expect(closingWords({ outcome: 'retreat', record: null }).lines).toEqual(['The party withdrew before the fight was decided.']);
  });

  it('offers another go, a rewind with a save point, and the way back, as the server allows', () => {
    expect(closingChoices({ skirmishId: 3, hasCheckpoint: true })).toEqual(['same', 'new', 'rewind', 'back']);
    expect(closingChoices({ skirmishId: 3, hasCheckpoint: false })).toEqual(['same', 'new', 'back']);
    expect(closingChoices({ skirmishId: null, hasCheckpoint: false })).toEqual(['back']);
  });

  it('finds the save’s skirmish in the listing, and shows only for an ended window-run fight', () => {
    const item = { id: 3, campaign_id: 7 } as SkirmishItem;
    expect(skirmishOf([item], 7)).toBe(item);
    expect(skirmishOf([item], 8)).toBeNull();
    expect(skirmishOf(null, 7)).toBeNull();
    expect(endedWindowFight(battle({ status: 'ended' }))).toBe(true);
    expect(endedWindowFight(battle({ status: 'ended', driver: 'chat' }))).toBe(false);
    expect(endedWindowFight(battle())).toBe(false);
  });
});

// --- going down -------------------------------------------------------------------------------------------------------

describe('going down and dying', () => {
  it('says in words who is down, the player character first, and who has died', () => {
    const down = { ...borg, hp_current: 0, hp_fraction: 0 };
    const companionDown = { ...elowen, hp_current: 0 };
    expect(fallenLines([companionDown, down, ghoul])).toEqual([
      'Borg is down at 0 hit points and makes a death saving throw at the start of each turn.',
      'Elowen is down at 0 hit points and makes a death saving throw at the start of each turn.',
    ]);
    expect(fallenLines([{ ...borg, hp_current: 0, alive: false }, elowen])).toEqual(['Borg has died.']);
    // A foe at 0 is no one's concern here.
    expect(fallenLines([{ ...ghoul, hp_current: 0, alive: false }])).toEqual([]);
  });

  it('puts the same on the party rail, beside the bar', () => {
    expect(railState({ hp: 0, status: 'alive' })).toBe('down');
    expect(railState({ hp: 0, status: 'dead' })).toBe('dead');
    expect(railState({ hp: 7, status: null })).toBeNull();
    expect(railState({ hp: null })).toBeNull();
  });

  it('brings the death card when the player character has died, with only the choices the server honours now', () => {
    expect(pcDied(battle({ combatants: [{ ...borg, alive: false, hp_current: 0 }, elowen, ghoul] }))).toBe(true);
    expect(pcDied(battle({ combatants: [{ ...borg, hp_current: 0 }, elowen, ghoul] }))).toBe(false);
    expect(pcDied(null)).toBe(false);
    // While the rest fight on, another go is refused by the server, so it is not offered; fighting on with them is.
    expect(deathChoices({ fightOver: false, skirmishId: 3, hasCheckpoint: true })).toEqual(['fight-on', 'rewind', 'back']);
    expect(deathChoices({ fightOver: true, skirmishId: 3, hasCheckpoint: true })).toEqual(['rewind', 'again', 'back']);
    expect(deathChoices({ fightOver: true, skirmishId: null, hasCheckpoint: false })).toEqual(['back']);
    expect(strings.fightCards.death.what('Borg')).toBe('Borg has died.');
  });
});

describe('the death card while the rest of the party fights on', () => {
  const dead = { ...borg, alive: false, hp_current: 0 };
  /** Elowen's turn, with the player character dead. */
  const running = battle({ combatants: [dead, elowen, ghoul], active: 2 });
  const ended = battle({ combatants: [dead, elowen, { ...ghoul, alive: false }], active: null, status: 'ended', outcome: 'victory' });
  const roll: DockCard = { kind: 'roll', key: 'roll:9', seq: 9, at: 1000, label: '', what: '', enter: true };
  const react: DockCard = { kind: 'reaction', key: 'reaction:4', seq: 4, at: 1000, label: '', what: '', enter: false };
  /** The dock's front card, and whether it holds the fight's keys as `DOCK_HOLDS_KEYS` reads the page. */
  const front = (cards: DockCard[]): DockCard | undefined => orderCards(cards, CARD_PRIORITY, heldCard(cards))[0];
  const holds = (cards: DockCard[]): boolean => front(cards) !== undefined && front(cards)!.quiet !== true;
  const key = (k: string, dockWaiting: boolean): FightKeyPress => ({ key: k, shift: false, modified: false, repeat: false, source: null, modalOpen: false, dockWaiting });
  const companionTurn = { windowRun: true, myTurn: true, moveMode: false, armed: false, nudgeOpen: false };
  const moving = { ...companionTurn, moveMode: true };

  it('leaves the fight’s keys to a companion’s turn: M, the arrows and M again', () => {
    const card = deathCard(running, null)!;
    expect(card).toMatchObject({ kind: 'death', key: 'death', enter: false, quiet: true, what: 'Borg has died.' });
    expect(holds([card])).toBe(false);
    expect(fightKey(key('m', holds([card])), companionTurn)).toEqual({ kind: 'move-mode' });
    expect(fightKey(key('ArrowRight', holds([card])), moving)).toEqual({ kind: 'cursor', dx: 1, dy: 0 });
    expect(fightKey(key('m', holds([card])), moving)).toEqual({ kind: 'confirm-move' });
    // Behind it a tip still waits, and the death card still leads it.
    expect(front([tipCard('turn'), card])?.kind).toBe('death');
  });

  it('offers fighting on with the others; once taken it is gone for that fight, and a new snapshot does not bring it back', () => {
    expect(deathChoices({ fightOver: false, skirmishId: 3, hasCheckpoint: true })).toEqual(['fight-on', 'rewind', 'back']);
    expect(strings.fightCards.death['fight-on']).toBe('Fight on with the others');
    expect(deathCard(running, running.encounter.id)).toBeNull();
    const next = battle({ combatants: [dead, { ...elowen, x: 2 }, ghoul], active: 3 });
    expect(keepFoughtOn(next, 5)).toBe(5);
    expect(deathCard(next, keepFoughtOn(next, 5))).toBeNull();
    // A moment with no fight state (a reconnect) keeps it; another fight, or a rewind that brings Borg back, lets it go.
    expect(keepFoughtOn(null, 5)).toBe(5);
    expect(keepFoughtOn(battle({ id: 6, combatants: [dead, elowen, ghoul] }), 5)).toBeNull();
    expect(keepFoughtOn(battle({ combatants: [borg, elowen, ghoul] }), 5)).toBeNull();
    expect(strings.fightCards.death.foughtOn('Borg')).toContain('Borg');
  });

  it('lets a roll or a reaction that arrives meanwhile take the front, and the fight’s keys with it', () => {
    const card = deathCard(running, null)!;
    for (const cards of [[card, react], [roll, card], [card, react, roll]]) {
      expect(front(cards)?.kind).not.toBe('death');
      expect(holds(cards)).toBe(true);
      expect(fightKey(key('m', holds(cards)), companionTurn)).toEqual({ kind: 'none' });
    }
  });

  it('stands as today once the fight is over: the closing card heads the scene, and the death card has its choices', () => {
    expect(endedWindowFight(ended)).toBe(true);
    expect(closingChoices({ skirmishId: 3, hasCheckpoint: true })).toEqual(['same', 'new', 'rewind', 'back']);
    for (const foughtOn of [null, 5]) {
      expect(deathCard(ended, foughtOn)).toMatchObject({ kind: 'death', quiet: false });
    }
    expect(deathChoices({ fightOver: true, skirmishId: 3, hasCheckpoint: true })).toEqual(['rewind', 'again', 'back']);
    expect(deathCard(battle({ combatants: [dead, elowen, ghoul], driver: 'chat' }), null)).toBeNull();
  });
});

// --- the tutorial's tips -------------------------------------------------------------------------------------------------

describe('the tutorial’s tips', () => {
  const none: TipFacts = {
    tutorial: true,
    myTurn: false,
    foeInReach: false,
    rollOpen: false,
    provokeShown: false,
    actionSpent: false,
    othersMoving: false,
    reactionOpen: false,
    down: false,
  };

  const MOMENTS: Array<[TipId, Partial<TipFacts>]> = [
    ['turn', { myTurn: true }],
    ['reach', { myTurn: true, foeInReach: true }],
    ['roll', { rollOpen: true }],
    ['provoke', { myTurn: true, provokeShown: true }],
    ['done', { myTurn: true, actionSpent: true }],
    ['others', { othersMoving: true }],
    ['reaction', { reactionOpen: true }],
    ['down', { down: true }],
  ];

  it('has eight tips, each two short sentences at most, from the strings table', () => {
    expect(TIP_IDS).toHaveLength(8);
    for (const id of TIP_IDS) {
      const tip = strings.fightCards.tip.list[id];
      expect(tip.text.split(/(?<=[.!?])\s+/).length, id).toBeLessThanOrEqual(2);
      expect(tipCard(id).what).toBe(tip.title);
    }
  });

  it('brings each tip at its own moment', () => {
    expect(dueTips(none, [], false)).toEqual([]);
    for (const [id, moment] of MOMENTS) {
      // The turn tip comes with every moment on the player's turn, so the others are read without it.
      expect(dueTips({ ...none, ...moment }, ['turn'], false).includes(id) || id === 'turn', id).toBe(true);
      expect(dueTips({ ...none, ...moment }, TIP_IDS.filter((t) => t !== id), false), id).toEqual([id]);
    }
  });

  it('shows each once: an arrived tip is seen, and stays in the dock until dismissed', () => {
    const first = arriveTips([], [], dueTips({ ...none, myTurn: true, foeInReach: true }, [], false));
    expect(first).toEqual({ open: ['turn', 'reach'], seen: ['turn', 'reach'] });
    expect(dueTips({ ...none, myTurn: true, foeInReach: true }, first.seen, false)).toEqual([]);
    expect(arriveTips(first.open, first.seen, ['turn'])).toEqual(first);
    const prefs = createPrefs(memory);
    const stored = memory();
    const kept = createPrefs(() => stored);
    kept.write('tipsSeen', first.seen);
    expect(kept.read('tipsSeen')).toEqual(['turn', 'reach']);
    expect(prefs.read('tipsSeen')).toEqual([]);
  });

  it('sits behind every card the fight waits on', () => {
    const roll: DockCard = { kind: 'roll', key: 'roll:1', seq: 1, label: '', what: '', enter: true };
    const react: DockCard = { kind: 'reaction', key: 'reaction:1', seq: 1, label: '', what: '', enter: false };
    const death: DockCard = { kind: 'death', key: 'death', seq: 1, label: '', what: '', enter: false };
    expect(orderCards([tipCard('roll'), death, react, roll]).map((c) => c.kind)).toEqual(['roll', 'reaction', 'death', 'tip']);
  });

  it('is all off after “No more tips”, and never shows outside the tutorial', () => {
    const everything: TipFacts = { ...none, myTurn: true, foeInReach: true, rollOpen: true, provokeShown: true, actionSpent: true, othersMoving: true, reactionOpen: true, down: true };
    expect(dueTips(everything, [], false)).toEqual([...TIP_IDS]);
    expect(dueTips(everything, [], true)).toEqual([]);
    expect(dueTips({ ...everything, tutorial: false }, [], false)).toEqual([]);
    const stored = memory();
    const prefs = createPrefs(() => stored);
    expect(prefs.read('tipsOff')).toBe(false);
    prefs.write('tipsOff', true);
    expect(prefs.read('tipsOff')).toBe(true);
  });

  it('reads its facts from the fight on screen', () => {
    const facts = tipFacts({ tutorial: true, battle: battle(), actor: borg, beatsWaiting: 0, rollOpen: false, reactionOpen: false, provokeShown: false });
    expect(facts).toMatchObject({ myTurn: true, foeInReach: true, actionSpent: false, othersMoving: false, down: false });
    const far = tipFacts({ tutorial: true, battle: battle({ combatants: [borg, rat] }), actor: borg, beatsWaiting: 0, rollOpen: false, reactionOpen: false, provokeShown: false });
    expect(far.foeInReach).toBe(false);
    const theirs = tipFacts({ tutorial: true, battle: battle({ active: 3 }), actor: null, beatsWaiting: 2, rollOpen: false, reactionOpen: false, provokeShown: false });
    expect(theirs).toMatchObject({ myTurn: false, othersMoving: true });
    const down = tipFacts({ tutorial: true, battle: battle({ combatants: [{ ...borg, hp_current: 0 }, ghoul] }), actor: null, beatsWaiting: 0, rollOpen: true, reactionOpen: false, provokeShown: false });
    expect(down).toMatchObject({ down: true, rollOpen: true });
  });
});

// --- a stalled fight -------------------------------------------------------------------------------------------------------

describe('a stalled fight', () => {
  const quiet = { beatsWaiting: 0, beatShowing: false, cardsOpen: 0, busy: false };

  it('offers Continue only on a turn the player does not play, with nothing waiting, showing or open', () => {
    expect(stalledFight({ ...quiet, battle: battle({ active: 3 }) })).toBe(true);
    expect(stalledFight({ ...quiet, battle: battle({ active: 3 }), beatsWaiting: 1 })).toBe(false);
    expect(stalledFight({ ...quiet, battle: battle({ active: 3 }), beatShowing: true })).toBe(false);
    expect(stalledFight({ ...quiet, battle: battle({ active: 3 }), cardsOpen: 1 })).toBe(false);
    expect(stalledFight({ ...quiet, battle: battle({ active: 3 }), busy: true })).toBe(false);
  });

  it('counts a fallen party member’s turn as one the player does not play, and never a chat-run or ended fight', () => {
    expect(stalledFight({ ...quiet, battle: battle({ active: 1 }) })).toBe(false);
    expect(stalledFight({ ...quiet, battle: battle({ active: 1, combatants: [{ ...borg, hp_current: 0 }, ghoul] }) })).toBe(true);
    expect(stalledFight({ ...quiet, battle: battle({ active: 3, driver: 'chat' }) })).toBe(false);
    expect(stalledFight({ ...quiet, battle: battle({ active: 3, status: 'ended' }) })).toBe(false);
    expect(stalledFight({ ...quiet, battle: null })).toBe(false);
    expect(STALL_MS).toBeGreaterThan(BEAT_MS * 2);
  });
});
