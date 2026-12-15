// The window's own turn in a fight it runs: the act and preview client, and the plain rules the turn bar, the map and the keys follow.
import { shellKeyIgnored, type KeySource } from '../shell/dock';
import { strings } from '../shell/strings';
import { requests } from './api';
import { cellKey, tokenDistanceFt } from './combat.svelte';
import { placeOf, type ActionNeeds, type GroupKey } from './needs';
import type { BattleState, Combatant, CombatLogEntry, LegalAction } from './types';

export interface Point {
  x: number;
  y: number;
}

/** A body built from an action's `needs`: its fixed fields and the player's picks, each under the engine's own name. */
export type NeedsBody = { kind: 'attack' | 'use'; actor_id: number; action_name: string } & { [field: string]: unknown };

/** One thing the window asks of the act route, as the server's `windowActionSchema` takes it. */
export type WindowAction =
  | { kind: 'move'; actor_id: number; to: Point }
  | { kind: 'attack'; actor_id: number; target_id: number; action_name: string }
  | { kind: 'use'; actor_id: number; action_name: string }
  | { kind: 'end_turn'; actor_id: number }
  | { kind: 'watch'; on: boolean }
  | NeedsBody;

/** The act route's answer, in the player's view. */
export interface ActReply {
  action: WindowAction['kind'];
  log: CombatLogEntry[];
  state: BattleState;
  move?: {
    position: Point;
    movement_left: number;
    reached_target: boolean;
    paused?: { remaining_target: Point; reactors: Array<{ id: number; name: string }> };
  };
}

/** What a walk to one cell would cost and provoke, as the server works it out. */
export interface MovePreview {
  reachable: boolean;
  path: Point[];
  cost_ft: number;
  movement_left_after: number;
  provokes: Array<{ id: number; name: string }>;
  stops_at: Point | null;
  why_not: string | null;
}

export type Cover = 'none' | 'half' | 'three-quarters' | 'total';

/** What an attack on one foe would be, as the server works it out. */
export interface AttackPreview {
  can_attack: boolean;
  why_not: string | null;
  distance_ft: number;
  line_of_sight: boolean;
  cover: Cover;
  range: 'reach' | 'normal' | 'long' | 'out';
  advantage: 'advantage' | 'disadvantage' | 'none';
  reasons: string[];
}

// --- request bodies and the client ------------------------------------------------

export const moveBody = (actorId: number, to: Point): WindowAction => ({ kind: 'move', actor_id: actorId, to: { x: to.x, y: to.y } });
export const attackBody = (actorId: number, targetId: number, actionName: string): WindowAction => ({
  kind: 'attack',
  actor_id: actorId,
  target_id: targetId,
  action_name: actionName,
});
export const useBody = (actorId: number, actionName: string): WindowAction => ({ kind: 'use', actor_id: actorId, action_name: actionName });
export const endTurnBody = (actorId: number): WindowAction => ({ kind: 'end_turn', actor_id: actorId });
export const watchBody = (on: boolean): WindowAction => ({ kind: 'watch', on });

/** A refusal (409), a busy fight or a bad body (400) throws an ApiError carrying the server's sentence for the player. */
export const postAct = (campaignId: number, body: WindowAction): Promise<ActReply> =>
  requests.postChecked<ActReply>(`/api/campaigns/${campaignId}/combat/act`, body);

export const previewMove = (campaignId: number, actorId: number, to: Point): Promise<MovePreview> =>
  requests.getJson<MovePreview>(`/api/campaigns/${campaignId}/combat/preview/move?actor=${actorId}&x=${to.x}&y=${to.y}`);

export const previewAttack = (campaignId: number, actorId: number, targetId: number, action: string): Promise<AttackPreview> =>
  requests.getJson<AttackPreview>(
    `/api/campaigns/${campaignId}/combat/preview/attack?actor=${actorId}&target=${targetId}&action=${encodeURIComponent(action)}`,
  );

// --- which legal action goes where -------------------------------------------------

/** The standard actions that need no target and no choice, sent as `use` by their id. */
const NO_TARGET = new Set(['dash', 'disengage', 'dodge', 'hide', 'stand', 'escape_grapple']);

/** Where a legal action lives: an attack button, a no-target button, the map itself, or the list under "What can I do". */
export type ActionPlace = 'attack' | 'use' | 'map' | 'listed';

export function actionPlace(action: LegalAction): ActionPlace {
  if (action.id.startsWith('attack:')) return 'attack';
  if (action.id === 'move') return 'map';
  if (NO_TARGET.has(action.id)) return 'use';
  return 'listed';
}

export interface TurnButton {
  id: string;
  /** The name the act route takes for an attack or a plain action; the legal action's id for one with needs. */
  name: string;
  /** The server's label, less the prefix the group heading already says. */
  text: string;
  hint: string;
  /** What it needs, when the engine said; absent on an older server or a chat-run fight. */
  needs?: ActionNeeds;
  /** Why the engine would refuse it now: shown disabled with this reason. */
  unavailable?: string;
}

export interface ButtonGroup {
  key: Exclude<GroupKey, 'attack'>;
  label: string;
  buttons: TurnButton[];
}

export interface SortedActions {
  attacks: TurnButton[];
  /** Every button that is not an attack, in the order of the engine's list. */
  uses: TurnButton[];
  /** The same buttons in their turn-bar groups: spells, features, Bonus Actions, then the standard actions. */
  groups: ButtonGroup[];
  listed: LegalAction[];
}

const GROUP_ORDER: ReadonlyArray<ButtonGroup['key']> = ['spell', 'feature', 'bonus', 'standard'];

/** The prefix a group heading already says, dropped from the button. */
const PREFIX: Record<GroupKey, RegExp> = {
  attack: /^Attack:\s*/,
  spell: /^Cast\s+/,
  feature: /^$/,
  bonus: /^Bonus action:\s*/,
  standard: /^$/,
};

export function sortActions(actions: readonly LegalAction[]): SortedActions {
  const sorted: SortedActions = { attacks: [], uses: [], groups: [], listed: [] };
  const groups = new Map<ButtonGroup['key'], TurnButton[]>();
  const add = (key: ButtonGroup['key'], button: TurnButton): void => {
    sorted.uses.push(button);
    groups.set(key, [...(groups.get(key) ?? []), button]);
  };
  for (const action of actions) {
    if (!action.needs) {
      const place = actionPlace(action);
      if (place === 'attack') {
        const name = action.id.slice('attack:'.length);
        sorted.attacks.push({ id: action.id, name, text: action.label.replace(PREFIX.attack, ''), hint: action.hint });
      } else if (place === 'use') {
        add('standard', { id: action.id, name: action.id, text: action.label, hint: action.hint });
      } else if (place === 'listed') {
        sorted.listed.push(action);
      }
      continue;
    }
    const place = placeOf(action.id, action.label, action.needs);
    if (place.kind === 'listed') sorted.listed.push(action);
    if (place.kind !== 'button') continue;
    const unavailable = action.needs.unavailable ? { unavailable: action.needs.unavailable } : {};
    if (place.group === 'attack') {
      const name = action.id.slice('attack:'.length);
      sorted.attacks.push({ id: action.id, name, text: action.label.replace(PREFIX.attack, ''), hint: action.hint, needs: action.needs, ...unavailable });
    } else {
      const text = action.label.replace(PREFIX[place.group], '') || action.label;
      add(place.group, { id: action.id, name: action.id, text, hint: action.hint, needs: action.needs, ...unavailable });
    }
  }
  const words = strings.battle.turn.groups;
  sorted.groups = GROUP_ORDER.filter((key) => groups.has(key)).map((key) => ({ key, label: words[key], buttons: groups.get(key)! }));
  return sorted;
}

/** What a legal action would spend: the Action, the Bonus Action, or neither. */
export type Economy = 'action' | 'bonus' | 'none';

const SPENDS_NOTHING = new Set(['move', 'stand', 'no_move', 'death_save', 'incapacitated', 'no_spells', 'release_ready']);

/** Read off the id, and for a class feature off the label the server gives it ("Bonus action: …", "… (no action)"). */
export function economyOf(action: LegalAction): Economy {
  const id = action.id;
  if (SPENDS_NOTHING.has(id) || id.startsWith('reaction:')) return 'none';
  if (id.startsWith('bonus:')) return 'bonus';
  if (id.startsWith('feature:')) {
    if (action.label.startsWith('Bonus action:')) return 'bonus';
    if (action.label.startsWith('Reaction:') || action.label.includes('(no action)')) return 'none';
  }
  return 'action';
}

// --- the end-turn nudge ----------------------------------------------------------

export interface Unused {
  action: boolean;
  bonus: boolean;
}

/** What is still unused and still usable, or null: nothing to ask, or the player said not to ask in this fight. */
export function nudgeFor(
  actor: Pick<Combatant, 'action_used' | 'bonus_used'>,
  actions: readonly LegalAction[],
  encounterId: number,
  dismissedFor: number | null,
): Unused | null {
  if (dismissedFor === encounterId) return null;
  const action = !actor.action_used && actions.some((one) => economyOf(one) === 'action');
  const bonus = !actor.bonus_used && actions.some((one) => economyOf(one) === 'bonus');
  return action || bonus ? { action, bonus } : null;
}

export function nudgeText(unused: Unused): string {
  const words = strings.battle;
  const parts = [unused.action ? words.turn.economy.action : null, unused.bonus ? words.turn.economy.bonus : null].filter(
    (part): part is string => part !== null,
  );
  return words.nudge.ask(nameList(parts));
}

/** "A", "A and B", "A, B and C". */
export function nameList(names: readonly string[]): string {
  if (names.length <= 1) return names[0] ?? '';
  return strings.battle.nudge.both(names.slice(0, -1).join(', '), names[names.length - 1]!);
}

// --- previews in words ---------------------------------------------------------------

/** The warning a walk carries when it leaves a foe's reach, naming every foe that may strike. */
export function provokeWarning(provokes: ReadonlyArray<{ name: string }>): string | null {
  const words = strings.battle.move;
  if (provokes.length === 0) return null;
  if (provokes.length === 1) return words.provokesOne(provokes[0]!.name);
  return words.provokesMany(nameList(provokes.map((foe) => foe.name)));
}

export function moveWords(preview: MovePreview): string[] {
  const words = strings.battle.move;
  if (!preview.reachable) return [preview.why_not ?? words.unreachable];
  const lines = [words.path(preview.cost_ft, preview.movement_left_after)];
  if (preview.stops_at) lines.push(words.stopsAt(preview.stops_at.x, preview.stops_at.y));
  const warning = provokeWarning(preview.provokes);
  if (warning) lines.push(warning);
  return lines;
}

export function aimWords(preview: AttackPreview, targetName: string): string[] {
  const words = strings.battle.aim;
  const head = words.at(targetName, preview.distance_ft);
  if (!preview.can_attack) return [head, preview.why_not ?? words.cannot];
  const facts = [words.range[preview.range], words.cover[preview.cover], preview.line_of_sight ? '' : words.noSight].filter(Boolean);
  const lines = [head, facts.join(' · ')];
  if (preview.advantage !== 'none') {
    const what = preview.advantage === 'advantage' ? words.advantage : words.disadvantage;
    lines.push(preview.reasons.length > 0 ? words.because(what, preview.reasons.join(', ')) : what);
  }
  return lines;
}

/**
 * Asks after a short rest, as hover previews should: a newer question cancels an older one, an answer to an
 * older question is dropped, and a failure answers null so the click it was helping still works.
 */
export class Previewer<T> {
  private seq = 0;
  private timer: ReturnType<typeof setTimeout> | undefined;

  constructor(private readonly delayMs: number) {}

  request(ask: () => Promise<T>, done: (answer: T | null) => void): void {
    const mine = ++this.seq;
    clearTimeout(this.timer);
    this.timer = setTimeout(() => {
      ask().then(
        (answer) => {
          if (mine === this.seq) done(answer);
        },
        () => {
          if (mine === this.seq) done(null);
        },
      );
    }, this.delayMs);
  }

  /** Drops whatever is pending or in flight. */
  cancel(): void {
    this.seq += 1;
    clearTimeout(this.timer);
  }
}

// --- what a click means ------------------------------------------------------------

export type CellIntent = { kind: 'move'; to: Point } | { kind: 'foe'; id: number } | { kind: 'why'; text: string } | { kind: 'none' };

/** A click on a map cell: a living foe there is a target, a lit or previewed-reachable cell is a move, anything else says why not. */
export function cellIntent(input: {
  cell: Point;
  /** The living creature standing there, if any. */
  occupant: Pick<Combatant, 'id' | 'team'> | null;
  reachable: ReadonlySet<string>;
  /** The server's preview of this very cell, or null when it failed or has not come yet. */
  preview: MovePreview | null;
}): CellIntent {
  const { cell, occupant, preview } = input;
  if (occupant) return occupant.team === 'party' ? { kind: 'none' } : { kind: 'foe', id: occupant.id };
  if (preview && !preview.reachable) return { kind: 'why', text: preview.why_not ?? strings.battle.move.unreachable };
  if (preview?.reachable || input.reachable.has(cellKey(cell.x, cell.y))) return { kind: 'move', to: { x: cell.x, y: cell.y } };
  return { kind: 'why', text: strings.battle.move.unreachable };
}

export type FoeIntent = { kind: 'attack'; action: string } | { kind: 'arm'; action: string } | { kind: 'pick' } | { kind: 'why'; text: string };

/** A click on a foe: attack with what is armed, arm the only attack, or ask which attack. */
export function foeIntent(armed: string | null, attacks: readonly string[], aim: AttackPreview | null): FoeIntent {
  if (armed !== null) {
    return aim && !aim.can_attack ? { kind: 'why', text: aim.why_not ?? strings.battle.aim.cannot } : { kind: 'attack', action: armed };
  }
  if (attacks.length === 1) return { kind: 'arm', action: attacks[0]! };
  if (attacks.length === 0) return { kind: 'why', text: strings.battle.turn.noAttack };
  return { kind: 'pick' };
}

/** The foes Tab walks through: the ones the server says can be hit first, then the unknown, then the rest, nearest first within each. */
export function orderTargets(
  combatants: readonly Combatant[],
  actor: Combatant,
  canAttack: (id: number) => boolean | undefined,
): number[] {
  const rank = (id: number): number => {
    const can = canAttack(id);
    return can === true ? 0 : can === undefined ? 1 : 2;
  };
  return combatants
    .filter((c) => c.team !== 'party' && c.alive && c.visible)
    .map((c) => ({ id: c.id, rank: rank(c.id), far: tokenDistanceFt(actor, c) }))
    .sort((a, b) => a.rank - b.rank || a.far - b.far || a.id - b.id)
    .map((c) => c.id);
}

/** The next item after `current` (or the first), wrapping both ways; null for an empty list. */
export function cycle<T>(list: readonly T[], current: T | null, step: 1 | -1): T | null {
  if (list.length === 0) return null;
  const at = current === null ? -1 : list.indexOf(current);
  if (at < 0) return step === 1 ? list[0]! : list[list.length - 1]!;
  return list[(at + step + list.length) % list.length]!;
}

// --- keys for a fight ------------------------------------------------------------------

export interface FightKeyPress {
  key: string;
  shift: boolean;
  /** Ctrl, Alt or Meta was held. */
  modified: boolean;
  repeat: boolean;
  source: KeySource;
  modalOpen: boolean;
  /** A card at the front of the dock is waiting for an answer. */
  dockWaiting: boolean;
  /** The keyboard was inside the turn bar (its buttons and the open picker), where Tab on a control moves the focus. */
  inTurnBar?: boolean;
}

export interface FightKeyState {
  windowRun: boolean;
  /** The active combatant is the player's to play; a call may still be in flight. */
  myTurn: boolean;
  moveMode: boolean;
  armed: boolean;
  nudgeOpen: boolean;
  /** A picker is open: what its map field takes (creatures or a cell), or 'panel' when nothing is left to pick on the map. */
  picking?: 'creature' | 'point' | 'panel' | null;
}

export type FightKey =
  | { kind: 'none' }
  | { kind: 'move-mode' }
  | { kind: 'confirm-move' }
  | { kind: 'cursor'; dx: number; dy: number }
  | { kind: 'arm-next' }
  | { kind: 'target'; step: 1 | -1 }
  | { kind: 'attack' }
  | { kind: 'end-turn' }
  | { kind: 'cancel' }
  | { kind: 'pick-next'; step: 1 | -1 }
  | { kind: 'pick-cursor'; dx: number; dy: number }
  | { kind: 'pick' };

/** The keys that send something: they wait for a call in flight to come back, then apply once. */
export const SENDING_KEYS: ReadonlySet<FightKey['kind']> = new Set(['confirm-move', 'attack', 'end-turn']);

const ARROWS: Record<string, [number, number]> = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] };
const NONE: FightKey = { kind: 'none' };

/**
 * What a key does on the fight screen: nothing outside the player's turn in a window-run fight, in editable text,
 * on repeat, behind a dialog or while a dock card waits. Enter belongs to the dock and 1 to 3 to the stage tabs, so neither is bound.
 */
export function fightKey(press: FightKeyPress, state: FightKeyState): FightKey {
  if (press.key === 'Enter' || !state.windowRun || !state.myTurn || press.modified || press.dockWaiting) return NONE;
  if (shellKeyIgnored({ repeat: press.repeat, source: press.source, modalOpen: press.modalOpen })) return NONE;
  const onControl = press.source === 'button' || press.source === 'link' || press.source === 'control';
  const onMap = state.picking === 'creature' || state.picking === 'point';
  const arrow = ARROWS[press.key];
  if (arrow) {
    if (state.moveMode) return { kind: 'cursor', dx: arrow[0], dy: arrow[1] };
    return state.picking === 'point' ? { kind: 'pick-cursor', dx: arrow[0], dy: arrow[1] } : NONE;
  }
  switch (press.key) {
    case 'm':
    case 'M':
      return state.moveMode ? { kind: 'confirm-move' } : { kind: 'move-mode' };
    case ' ':
      // A focused button or link keeps Space for itself.
      if (onControl) return NONE;
      if (state.moveMode) return { kind: 'confirm-move' };
      return onMap ? { kind: 'pick' } : state.armed ? { kind: 'attack' } : NONE;
    case 'a':
    case 'A':
      return { kind: 'arm-next' };
    case 'Tab': {
      // Tab walks the foes (or a picker's ringed creatures) only from outside the turn bar's controls; there it moves the keyboard.
      if (state.moveMode || (press.inTurnBar && onControl)) return NONE;
      const step = press.shift ? -1 : 1;
      return onMap ? { kind: 'pick-next', step } : state.armed ? { kind: 'target', step } : NONE;
    }
    case 'e':
    case 'E':
      return { kind: 'end-turn' };
    case 'Escape':
      return state.moveMode || state.armed || state.nudgeOpen || (state.picking ?? null) !== null ? { kind: 'cancel' } : NONE;
    default:
      return NONE;
  }
}
