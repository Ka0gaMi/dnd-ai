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
}

/** How urgent each kind is, lowest first: a roll holds the engine up and runs a timer, so it leads. */
export const CARD_PRIORITY: Readonly<Record<string, number>> = {
  roll: 10,
  decision: 20,
};

/** The dock's queue, most urgent kind first and oldest first within a kind; an unknown kind goes last. */
export function orderCards<T extends Pick<DockCard, 'kind' | 'seq'>>(
  cards: readonly T[],
  priority: Readonly<Record<string, number>> = CARD_PRIORITY,
): T[] {
  const rank = (card: T): number => priority[card.kind] ?? Number.POSITIVE_INFINITY;
  return [...cards].sort((a, b) => rank(a) - rank(b) || a.seq - b.seq);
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
