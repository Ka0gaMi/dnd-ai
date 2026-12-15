/** One card waiting in the dock: its kind, a stable key, its place within the kind, and its head as a compact line. */
export interface DockCard {
  kind: string;
  key: string;
  /** The order the engine asked in within the kind, such as a row id: lower is older. */
  seq: number;
  /** What kind of card it is, in the player's words. */
  label: string;
  /** The card's one sentence. */
  what: string;
  /** Its first action takes Enter from outside a control; a costly or irreversible kind leaves this false. */
  enter: boolean;
  /** The player is working in it (a decision's Edit form, a roll's dice editor), so it keeps the front until they finish or cancel. */
  working?: boolean;
  /** When the engine raised it, in milliseconds: kinds of equal urgency go in the order their moments came. */
  at?: number;
  /** The front card leaves the fight's keys alone, as a tip does; every other card holds them while it leads. */
  quiet?: boolean;
}

/**
 * How urgent each kind is, lowest first: a roll and a reaction hold the engine up, so they lead, in the order their
 * moments came; a death card outranks a decision, and a tip waits behind everything.
 */
export const CARD_PRIORITY: Readonly<Record<string, number>> = {
  roll: 10,
  reaction: 10,
  death: 15,
  decision: 20,
  tip: 90,
};

/** Between kinds of equal urgency raised at the same moment, the lower goes first: an open roll keeps the front. */
const SAME_MOMENT: Readonly<Record<string, number>> = { roll: 0, reaction: 1 };

/** The dock's queue, most urgent kind first and oldest first within a kind; an unknown kind goes last, and the `held` card leads whatever arrives. */
export function orderCards<T extends Pick<DockCard, 'kind' | 'seq'> & { key?: string; at?: number }>(
  cards: readonly T[],
  priority: Readonly<Record<string, number>> = CARD_PRIORITY,
  held: string | null = null,
): T[] {
  const rank = (card: T): number => priority[card.kind] ?? Number.POSITIVE_INFINITY;
  const moment = (a: T, b: T): number => {
    if (a.kind === b.kind) return 0;
    const when = a.at !== undefined && b.at !== undefined ? a.at - b.at : 0;
    return when || (SAME_MOMENT[a.kind] ?? 0) - (SAME_MOMENT[b.kind] ?? 0);
  };
  const ordered = [...cards].sort((a, b) => rank(a) - rank(b) || moment(a, b) || a.seq - b.seq);
  const index = held === null ? -1 : ordered.findIndex((card) => card.key === held);
  if (index > 0) ordered.unshift(...ordered.splice(index, 1));
  return ordered;
}

/** The player is working in a card in this phase: a roll's dice editor or a decision's Edit form, an answer in flight included. */
export function cardWorking(phase: string): boolean {
  return phase === 'editing';
}

/** The card the player is working in, which keeps the front, or null when they are working in none. */
export function heldCard(cards: readonly Pick<DockCard, 'kind' | 'seq' | 'key' | 'working'>[]): string | null {
  return orderCards(cards).find((card) => card.working === true)?.key ?? null;
}

/** How long Enter is ignored after a different card comes to the front by itself, so a key meant for the last card is not spent on it. */
export const ENTER_GUARD_MS = 500;

/** Enter is still guarded this many milliseconds after the front changed. */
export function enterGuarded(sinceFrontMs: number): boolean {
  return sinceFrontMs < ENTER_GUARD_MS;
}

/** Where the bell leaves the keyboard: on the first action of a card that takes Enter, else on the card itself, never on a decision's answer. */
export function revealFocus<E>(cardTakesEnter: boolean, action: E | null, card: E | null): E | null {
  return (cardTakesEnter ? action : null) ?? card;
}

/** The front card's actions, where a focused button would take Enter natively. */
export const FRONT_ACTIONS = '[data-dock-first] [data-slot="actions"]';

/** A front card that holds the fight's keys: any but a quiet one, such as a tip. */
export const DOCK_HOLDS_KEYS = '[data-dock-first]:not([data-dock-quiet])';

/** The parts of an element the dock's focus moves read, so they can be weighed without a page. */
export interface FocusTarget {
  focus(options?: { preventScroll?: boolean }): void;
  blur(): void;
  closest(selector: string): unknown;
}

/** A card that came to the front by itself never inherits the keyboard on an action: it moves to the card, so a stray Enter clicks nothing. */
export function releaseActionFocus(active: FocusTarget | null, card: FocusTarget | null): boolean {
  if (!active || !active.closest(FRONT_ACTIONS)) return false;
  if (card) card.focus({ preventScroll: true });
  else active.blur();
  return true;
}

/** A key the shell weighs before acting on it. */
export interface ShellKey {
  repeat: boolean;
  source: KeySource;
  modalOpen: boolean;
}

/** A window key the shell leaves alone: one held down, one typed into editable text, or one pressed while a modal dialog is open. */
export function shellKeyIgnored(press: ShellKey): boolean {
  return press.repeat || press.modalOpen || press.source === 'text' || press.source === 'select';
}

/** A modal dialog (LevelUp, a companion's sheet, the lightbox) is open over the window. */
export function modalOpen(doc: { querySelector(selector: string): unknown } | null): boolean {
  return doc?.querySelector('dialog[open]') != null;
}

/** What had the keyboard when a key was pressed: a control keeps Enter for itself, null is anything else. */
export type KeySource = 'text' | 'select' | 'button' | 'link' | 'control' | null;

/** A key press as the dock weighs it. */
export interface EnterPress {
  key: string;
  /** Ctrl, Alt, Meta or Shift was held. */
  modified: boolean;
  /** An input method is still composing the text. */
  composing: boolean;
  /** Another handler already took the key. */
  handled: boolean;
  source: KeySource;
  /** The dock's first card opted in to Enter. */
  cardTakesEnter: boolean;
}

/** Enter goes to the dock's first card only when it opts in, and only from something that is not a control. */
export function dockTakesEnter(press: EnterPress): boolean {
  return press.key === 'Enter' && !press.modified && !press.composing && !press.handled && press.source === null && press.cardTakesEnter;
}

/** The part of an element `keySource` reads, so it can be weighed without a page. */
export interface KeyTarget {
  tagName: string;
  type?: string;
  isContentEditable?: boolean;
  hasAttribute(name: string): boolean;
  getAttribute(name: string): string | null;
}

const BUTTON_INPUTS = new Set(['button', 'submit', 'reset', 'image']);
const OTHER_INPUTS = new Set(['checkbox', 'radio', 'file', 'color', 'range']);
const CONTROL_ROLES = new Set(['button', 'link', 'checkbox', 'radio', 'switch', 'tab', 'menuitem', 'option', 'combobox', 'textbox', 'slider', 'spinbutton']);

/** Sorts the element that had the keyboard into the kinds of control that keep Enter. */
export function keySource(target: KeyTarget | null): KeySource {
  if (!target) return null;
  const tag = target.tagName.toUpperCase();
  if (tag === 'TEXTAREA' || target.isContentEditable) return 'text';
  if (tag === 'INPUT') {
    const type = (target.type ?? 'text').toLowerCase();
    if (BUTTON_INPUTS.has(type)) return 'button';
    return OTHER_INPUTS.has(type) ? 'control' : 'text';
  }
  if (tag === 'SELECT') return 'select';
  if (tag === 'BUTTON') return 'button';
  if (tag === 'A' && target.hasAttribute('href')) return 'link';
  if (tag === 'SUMMARY') return 'control';
  const role = target.getAttribute('role');
  return role !== null && CONTROL_ROLES.has(role) ? 'control' : null;
}

/** A card's actions beyond this many are hidden: the frame never offers more. */
export const MAX_ACTIONS = 3;

/** Hides every action past the third and returns how many it hid. */
export function capActions(actions: ArrayLike<{ hidden: boolean }>): number {
  let hid = 0;
  for (let index = MAX_ACTIONS; index < actions.length; index += 1) {
    if (!actions[index]!.hidden) hid += 1;
    actions[index]!.hidden = true;
  }
  return hid;
}
