// The dock and the card frame: the queue's order, who Enter belongs to, the frame's fixed slots and the bell.
import { createRawSnippet, type Snippet } from 'svelte';
import { render } from 'svelte/server';
import { describe, expect, it } from 'vitest';
import type { Snapshot } from '../src/lib/types';
import CardFrame from '../src/shell/CardFrame.svelte';
import Dock from '../src/shell/Dock.svelte';
import {
  CARD_PRIORITY,
  capActions,
  dockTakesEnter,
  keySource,
  MAX_ACTIONS,
  orderCards,
  type DockCard,
  type EnterPress,
  type KeyTarget,
} from '../src/shell/dock';
import { NEVER_FOLD } from '../src/shell/fold';
import TopBar from '../src/shell/TopBar.svelte';

const card = (kind: string, seq: number): DockCard => ({ kind, key: `${kind}:${seq}`, seq, label: kind, what: `${kind} ${seq}`, enter: kind === 'roll' });

describe('the dock order', () => {
  it('puts a roll before a decision, and the oldest first within a kind', () => {
    const ordered = orderCards([card('decision', 2), card('roll', 9), card('decision', 1), card('roll', 4)]);
    expect(ordered.map((c) => c.key)).toEqual(['roll:4', 'roll:9', 'decision:1', 'decision:2']);
  });

  it('slots a made-up third kind in by its priority alone', () => {
    const cards = [card('decision', 1), card('ruling', 7), card('roll', 3), card('ruling', 2)];
    const between = orderCards(cards, { ...CARD_PRIORITY, ruling: 15 });
    expect(between.map((c) => c.key)).toEqual(['roll:3', 'ruling:2', 'ruling:7', 'decision:1']);
    const first = orderCards(cards, { ...CARD_PRIORITY, ruling: 1 });
    expect(first.map((c) => c.key)).toEqual(['ruling:2', 'ruling:7', 'roll:3', 'decision:1']);
  });

  it('puts a kind it has no priority for last, and leaves its input alone', () => {
    const cards = [card('mystery', 1), card('decision', 5)];
    expect(orderCards(cards).map((c) => c.key)).toEqual(['decision:5', 'mystery:1']);
    expect(cards.map((c) => c.key)).toEqual(['mystery:1', 'decision:5']);
  });
});

/** A stand-in for the element that had the keyboard. */
const el = (tagName: string, extra: { type?: string; editable?: boolean; href?: boolean; role?: string } = {}): KeyTarget => ({
  tagName,
  type: extra.type,
  isContentEditable: extra.editable ?? false,
  hasAttribute: (name) => name === 'href' && Boolean(extra.href),
  getAttribute: (name) => (name === 'role' ? (extra.role ?? null) : null),
});

const press = (target: KeyTarget | null, extra: Partial<EnterPress> = {}): boolean =>
  dockTakesEnter({ key: 'Enter', modified: false, composing: false, handled: false, source: keySource(target), cardTakesEnter: true, ...extra });

describe('Enter belongs to the dock', () => {
  it('goes to the first card from the page body and from a plain spot inside the dock', () => {
    expect(press(el('BODY'))).toBe(true);
    expect(press(null)).toBe(true);
    // The bell's errand can leave the keyboard on the card itself.
    expect(press(el('ARTICLE'))).toBe(true);
    expect(press(el('P'))).toBe(true);
  });

  it('is ignored from a text box, a select, a button or a link', () => {
    expect(press(el('INPUT'))).toBe(false);
    expect(press(el('INPUT', { type: 'number' }))).toBe(false);
    expect(press(el('INPUT', { type: 'search' }))).toBe(false);
    expect(press(el('TEXTAREA'))).toBe(false);
    expect(press(el('DIV', { editable: true }))).toBe(false);
    expect(press(el('SELECT'))).toBe(false);
    expect(press(el('BUTTON'))).toBe(false);
    expect(press(el('INPUT', { type: 'submit' }))).toBe(false);
    expect(press(el('A', { href: true }))).toBe(false);
    expect(press(el('SUMMARY'))).toBe(false);
    expect(press(el('DIV', { role: 'tab' }))).toBe(false);
    expect(press(el('INPUT', { type: 'checkbox' }))).toBe(false);
  });

  it('answers only a card that takes Enter: a roll first rolls, a decision first does nothing', () => {
    const firstOf = (cards: DockCard[]): DockCard => orderCards(cards)[0]!;
    const rollFirst = firstOf([card('decision', 1), card('roll', 5)]);
    expect(rollFirst.kind).toBe('roll');
    expect(press(el('BODY'), { cardTakesEnter: rollFirst.enter })).toBe(true);
    const decisionFirst = firstOf([card('decision', 1)]);
    expect(press(el('BODY'), { cardTakesEnter: decisionFirst.enter })).toBe(false);
    expect(press(el('ARTICLE'), { cardTakesEnter: false })).toBe(false);
  });

  it('sorts what had the keyboard', () => {
    expect(keySource(el('input', { type: 'text' }))).toBe('text');
    expect(keySource(el('INPUT', { type: 'button' }))).toBe('button');
    expect(keySource(el('A'))).toBeNull();
    expect(keySource(el('SPAN', { role: 'note' }))).toBeNull();
  });

  it('leaves other keys, held modifiers, a composing input and a key already taken alone', () => {
    expect(press(el('BODY'), { key: 'a' })).toBe(false);
    expect(press(el('BODY'), { key: ' ' })).toBe(false);
    expect(press(el('BODY'), { modified: true })).toBe(false);
    expect(press(el('BODY'), { composing: true })).toBe(false);
    expect(press(el('BODY'), { handled: true })).toBe(false);
  });
});

const raw = (html: string): Snippet => createRawSnippet(() => ({ render: () => html }));

describe('the card frame', () => {
  const frame = (props: Record<string, unknown>): string =>
    render(CardFrame, { props: { kind: 'Ruling', what: 'Listen to the wardens.', ...props } as never }).body;

  it('renders every slot in the fixed order', () => {
    const body = frame({
      asker: 'The table',
      seconds: 42,
      odds: raw('<span>ODDS</span>'),
      stakes: raw('<span>STAKES</span>'),
      notices: raw('<span>NOTICES</span>'),
      irreversible: true,
      enter: true,
      actions: raw('<div><button>One</button></div>'),
      why: raw('<p>WHY</p>'),
    });
    const order = ['head', 'what', 'odds', 'stakes', 'notices', 'badge', 'actions', 'why'].map((slot) => body.indexOf(`data-slot="${slot}"`));
    expect(order.every((at) => at >= 0)).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
    expect(body).toContain('The table');
    expect(body).toContain('42s');
    expect(body).toContain('Irreversible');
    expect(body).toContain('Enter');
  });

  it('shows the Enter hint only on a card that takes Enter', () => {
    const actions = raw('<div><button>One</button></div>');
    expect(frame({ actions, enter: true })).toContain('cf-enter');
    expect(frame({ actions })).not.toContain('cf-enter');
  });

  it('leaves no element behind for a slot that does not apply', () => {
    const body = frame({});
    expect(body).toContain('data-slot="head"');
    expect(body).toContain('data-slot="what"');
    for (const slot of ['odds', 'stakes', 'notices', 'badge', 'actions', 'why']) expect(body, slot).not.toContain(`data-slot="${slot}"`);
    expect(body).not.toContain('<dl');
    expect(body).not.toContain('<details');
    expect(body).not.toContain('role="timer"');
    expect(body).not.toContain('cf-more');
  });

  it('keeps the other slots where they are when one is left out', () => {
    const body = frame({ odds: raw('<span>ODDS</span>'), why: raw('<p>WHY</p>') });
    expect(body.indexOf('data-slot="what"')).toBeLessThan(body.indexOf('data-slot="odds"'));
    expect(body.indexOf('data-slot="odds"')).toBeLessThan(body.indexOf('data-slot="why"'));
  });

  it('offers at most three actions, hiding any past the third', () => {
    expect(MAX_ACTIONS).toBe(3);
    const four = [{ hidden: false }, { hidden: false }, { hidden: false }, { hidden: false }];
    expect(capActions(four)).toBe(1);
    expect(four.map((a) => a.hidden)).toEqual([false, false, false, true]);
    const three = [{ hidden: false }, { hidden: false }, { hidden: false }];
    expect(capActions(three)).toBe(0);
    expect(three.every((a) => !a.hidden)).toBe(true);
  });

  it('shows only the head and the sentence as a compact line', () => {
    const body = frame({ compact: true, odds: raw('<span>ODDS</span>'), actions: raw('<div><button>One</button></div>') });
    expect(body).toContain('Ruling');
    expect(body).toContain('Listen to the wardens.');
    expect(body).not.toContain('ODDS');
    expect(body).not.toContain('<button');
  });
});

describe('the dock', () => {
  const first = createRawSnippet((shown: () => DockCard) => ({
    render: () => `<div class="cf-acts" data-slot="actions"><button>Answer ${shown().key}</button></div>`,
  }));
  const dock = (cards: DockCard[]): string => render(Dock, { props: { cards, card: first } }).body;

  it('draws nothing when no card waits', () => {
    expect(dock([])).not.toContain('data-dock-first');
  });

  it('draws the most urgent card in full and the rest as one line each, with no actions a key could reach', () => {
    const body = dock([
      { kind: 'decision', key: 'decision:1', seq: 1, label: 'Decision', what: 'Proposed for you: Trapwright', enter: false },
      { kind: 'roll', key: 'roll:4', seq: 4, label: 'Time to roll', what: 'Stealth check', enter: true },
      { kind: 'roll', key: 'roll:6', seq: 6, label: 'Time to roll', what: 'Perception check', enter: true },
    ]);
    expect(body).toContain('Answer roll:4');
    expect(body).not.toContain('Answer roll:6');
    expect(body).not.toContain('Answer decision:1');
    const behind = body.slice(body.indexOf('<ol'));
    expect(behind).toContain('Perception check');
    expect(behind).toContain('Proposed for you: Trapwright');
    expect(behind.indexOf('Perception check')).toBeLessThan(behind.indexOf('Trapwright'));
    expect(behind).not.toContain('<button');
    expect(body.match(/data-slot="actions"/g)).toHaveLength(1);
  });
});

describe('the bell', () => {
  const snapshot = {
    campaign: { id: 1, name: 'The Ashen Road', story_shape: 'heroic', premise: null },
    session: { id: 1, number: 3, started_at: '2026-12-01T10:00:00.000Z' },
    current_scene: { id: 1, title: 'Smoke', summary: null, location_name: 'Westmarch' },
    previous_scene: null,
  } as unknown as Snapshot;

  const bar = (dockCount?: number): string =>
    render(TopBar, {
      props: { snapshot, status: 'live', error: null, dockCount, onsettings: () => undefined, onswitch: () => undefined, onnew: () => undefined },
    }).body;

  /** The live row's bell, not the hidden measuring copy's. */
  const bellOf = (body: string): string => /<button[^>]*class="bell[^"]*"[^>]*>[\s\S]*?<\/button>/.exec(body)?.[0] ?? '';

  it('shows the number of cards waiting', () => {
    const bell = bellOf(bar(3));
    expect(bell).toContain('3 cards wait for your answer');
    expect(bell).toMatch(/class="bell-count[^"]*"[^>]*>3</);
    expect(bellOf(bar(1))).toContain('1 card waits for your answer');
  });

  it('shows nothing alarming at zero', () => {
    const bell = bellOf(bar(0));
    expect(bell).toContain('Nothing is waiting for you');
    expect(bell).not.toContain('bell-count');
    expect(bell).not.toContain('ringing');
    expect(bellOf(bar())).toContain('Nothing is waiting for you');
  });

  it('is one of the parts that never fold, beside the status', () => {
    expect(NEVER_FOLD).toContain('bell');
    const body = bar(2);
    const row = body.slice(0, body.indexOf('measure'));
    expect(row.indexOf('class="status')).toBeLessThan(row.indexOf('class="bell'));
    // A folding part sits inside a fold wrapper; the bell never does.
    expect(row).not.toMatch(/<span class="fold[^"]*"[^>]*>\s*<button[^>]*class="bell/);
  });
});
