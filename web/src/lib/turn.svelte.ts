// One fight screen's turn controls: what is armed, previewed and chosen, and the calls they make to the act route.
import { prefs } from '../shell/prefs';
import { strings } from '../shell/strings';
import {
  aimWords,
  attackBody,
  cellIntent,
  cycle,
  endTurnBody,
  fightKey,
  foeIntent,
  moveBody,
  moveWords,
  nameList,
  nudgeFor,
  orderTargets,
  postAct,
  previewAttack,
  previewMove,
  Previewer,
  provokeWarning,
  SENDING_KEYS,
  sortActions,
  useBody,
  watchBody,
  type ActReply,
  type AttackPreview,
  type FightKey,
  type FightKeyPress,
  type MovePreview,
  type NeedsBody,
  type Point,
  type SortedActions,
  type TurnButton,
  type Unused,
  type WindowAction,
} from './act';
import { requests } from './api';
import { playable, watching, windowRun } from './beats';
import {
  activeMapField,
  buildBody,
  canSend,
  mapCandidates,
  missingFields,
  pickCreature,
  pickOption,
  quickTarget,
  setPick,
  settle,
  type ActionNeeds,
  type MapField,
  type Pick,
  type Picks,
} from './needs';
import { reachable, type CombatStore } from './combat.svelte';
import { fallenLines, stalledFight } from './fallen';
import { blockedLine, foeTargets, markerAt, markersOf, targetName } from './unseen';
import type { BattleState, Combatant, UnseenMarker } from './types';

/** How long the pointer rests on a cell or a foe before a preview is worth asking for. */
export const PREVIEW_MS = 120;

/** The calls the controller makes; the gallery and the tests hand in their own. */
export interface TurnDeps {
  send(campaignId: number, body: WindowAction): Promise<ActReply>;
  previewMove(campaignId: number, actorId: number, to: Point): Promise<MovePreview>;
  previewAttack(campaignId: number, actorId: number, targetId: number, action: string): Promise<AttackPreview>;
  /** The fight whose nudge the player turned off. */
  nudgeOff: { read(): number | null; write(encounterId: number): void };
  /** Gets a stalled fight moving again; the act route's own `resume` when left out. */
  resume?(campaignId: number): Promise<ActReply>;
}

/** Asks the server to drive a fight that sits on a turn the player does not play; it changes nothing itself. */
export const postResume = (campaignId: number): Promise<ActReply> =>
  requests.postChecked<ActReply>(`/api/campaigns/${campaignId}/combat/act`, { kind: 'resume' });

export const LIVE_DEPS: TurnDeps = {
  send: postAct,
  previewMove,
  previewAttack,
  nudgeOff: { read: () => prefs.read('nudgeOffFor'), write: (id) => prefs.write('nudgeOffFor', id) },
};

export interface MovePlan {
  cell: Point;
  preview: MovePreview;
}

export interface PlanLine {
  text: string;
  /** The walk leaves a foe's reach. */
  warn: boolean;
}

export interface Aim {
  targetId: number;
  action: string;
  preview: AttackPreview;
}

/** An action's picker, open in place by the turn bar: the engine's needs and what the player has picked so far. */
export interface OpenPicker {
  /** The legal action's id. */
  id: string;
  label: string;
  needs: ActionNeeds;
  picks: Picks;
  /** An armed attack's options: its target is the foe clicked on the map, so the picker sends nothing itself. */
  quick: boolean;
  /** The map field the player chose to aim with; null aims with the first one still needed. */
  aimed: string | null;
  /** The creature Tab rings for a creature field, or the cell the keyboard's cursor is on for a point. */
  keyed: number | null;
  cursor: Point | null;
  /** The server's refusal of the last send, shown in place; the picks stay. */
  error: string | null;
}

export class TurnController {
  battle = $state.raw<BattleState | null>(null);
  campaignId = $state(0);
  /** The attack pressed on the turn bar, by the name the act route takes. */
  armed = $state<string | null>(null);
  /** The keyboard's move mode, with its cell cursor. */
  moveMode = $state(false);
  cursor = $state.raw<Point | null>(null);
  /** The foe the keyboard (or a click with nothing armed) chose. */
  targetId = $state<number | null>(null);
  movePlan = $state.raw<MovePlan | null>(null);
  aim = $state.raw<Aim | null>(null);
  /** One quiet line: a refusal, a busy fight, or why a click did nothing. */
  note = $state<string | null>(null);
  busy = $state(false);
  nudge = $state.raw<Unused | null>(null);
  dontAsk = $state(false);
  /** Bumped when a click on a foe needs the player to pick an attack: the turn bar moves the keyboard there. */
  pickAttack = $state(0);
  /** Cards open in the dock that the fight waits on (rolls, reactions, decisions), as the desk counts them. */
  cardsOpen = $state(0);
  picker = $state.raw<OpenPicker | null>(null);
  /** The cell the pointer rests on while a picker aims at a point: the area is drawn from it. */
  pickHover = $state.raw<Point | null>(null);
  /** Bumped when a key completes a picker, so the keyboard moves to "Do it". */
  doItFocus = $state(0);
  /** The watch switch as pressed, until the fight's state says the same. */
  watchWanted = $state<boolean | null>(null);

  private aims = new Map<string, AttackPreview>();
  /** Bumped on every change to the fight, so a prefetch answered late is dropped. */
  private generation = 0;
  private moveKey: string | null = null;
  private aimKey: string | null = null;
  private moves = new Previewer<MovePreview>(PREVIEW_MS);
  private aimer = new Previewer<AttackPreview>(PREVIEW_MS);
  /** A sending key pressed while a call was in flight: applied once when the turn bar is free, dropped if the turn passed. */
  private pending: { actorId: number; apply: () => void } | null = null;

  constructor(
    readonly combat: CombatStore | null = null,
    private readonly deps: TurnDeps = LIVE_DEPS,
  ) {}

  get windowRun(): boolean {
    return windowRun(this.battle);
  }

  /** The engine plays both sides: the switch as pressed, else as the fight's state says. */
  get watching(): boolean {
    return this.watchWanted ?? watching(this.battle);
  }

  /** The active combatant when it is the player's to click for in a window-run fight they are not watching. */
  get actor(): Combatant | null {
    const battle = this.battle;
    if (!battle || !windowRun(battle) || !playable(battle.active) || this.watching) return null;
    return battle.combatants.find((c) => c.id === battle.active?.id) ?? null;
  }

  /** The player's turn, a call in flight or not: keys that change only the window work now. */
  get mayPlan(): boolean {
    return this.actor !== null;
  }

  get beatsWaiting(): number {
    return this.combat?.beatsWaiting ?? 0;
  }

  /** The player may act now: their turn, nothing of the other side's left to show, no call in flight. */
  get canAct(): boolean {
    return this.actor !== null && this.beatsWaiting === 0 && !this.busy;
  }

  get sorted(): SortedActions {
    return sortActions(this.battle?.legal_actions ?? []);
  }

  /** What the fight waits for and who has fallen, in words: a reaction card's answer, then each member down or dead. */
  get statusLines(): string[] {
    const reactor = this.combat?.reactor ?? null;
    return [...(reactor ? [strings.battle.turn.reaction(reactor)] : []), ...fallenLines(this.battle?.combatants ?? [])];
  }

  /** The fight sits on a turn the player does not play, with nothing waiting, showing or open: Continue may get it moving. */
  get stalled(): boolean {
    return stalledFight({
      battle: this.battle,
      beatsWaiting: this.beatsWaiting,
      beatShowing: this.combat?.beatShowing ?? false,
      cardsOpen: this.cardsOpen,
      busy: this.busy,
    });
  }

  /** "Continue the fight": the server drives on from where it stopped; its steps arrive as events. */
  async resume(): Promise<void> {
    if (!this.stalled) return;
    this.busy = true;
    this.note = null;
    try {
      this.combat?.applyReply(await (this.deps.resume ?? postResume)(this.campaignId));
    } catch (failure) {
      this.note = failure instanceof Error ? failure.message : String(failure);
    } finally {
      this.busy = false;
      this.flushPending();
    }
  }

  /** The map field an open (non-quick) picker aims with now, or null. */
  get pickField(): MapField | null {
    const open = this.picker;
    if (!open || open.quick) return null;
    return activeMapField(open.needs, open.picks, open.aimed);
  }

  /** The extra fields of the armed attack, those its quick path does not fill. */
  get quickSkip(): string[] {
    const open = this.picker;
    const target = open?.quick ? quickTarget(open.needs) : null;
    return target === null ? [] : [target];
  }

  /** The words for the current previews: the walk, then the aim; the line warning of a foe's reach is marked. */
  get planLines(): PlanLine[] {
    const lines: PlanLine[] = [];
    if (this.movePlan) {
      const warning = provokeWarning(this.movePlan.preview.provokes);
      for (const text of moveWords(this.movePlan.preview)) lines.push({ text, warn: text === warning });
    }
    if (this.aim) {
      const name = this.battle ? targetName(this.battle, this.aim.targetId) : '';
      for (const text of aimWords(this.aim.preview, name)) lines.push({ text, warn: false });
    }
    else if (this.armed !== null && this.canAct) lines.push({ text: strings.battle.turn.armed(this.armed), warn: false });
    return lines;
  }

  /** The preview words for one cell, for the map's tooltip. */
  linesAt(cell: Point): string[] {
    const plan = this.movePlan;
    if (plan && plan.cell.x === cell.x && plan.cell.y === cell.y) return moveWords(plan.preview);
    const foe = this.livingAt(cell);
    if (this.aim && foe?.id === this.aim.targetId) return aimWords(this.aim.preview, targetName(this.battle!, foe.id));
    return [];
  }

  /** Takes a new fight state: every preview is dated by it, and a new turn starts clean. */
  sync(battle: BattleState, campaignId: number): void {
    this.campaignId = campaignId;
    if (battle === this.battle) return;
    const before = this.actor?.id ?? null;
    this.battle = battle;
    this.generation += 1;
    this.moves.cancel();
    this.aimer.cancel();
    this.aims.clear();
    this.moveKey = null;
    this.aimKey = null;
    this.movePlan = null;
    this.aim = null;
    if (this.watchWanted !== null && watching(battle) === this.watchWanted) this.watchWanted = null;
    const now = this.actor;
    if (!now || now.id !== before) {
      this.reset();
      return;
    }
    if (this.armed !== null && !this.sorted.attacks.some((a) => a.name === this.armed)) {
      this.armed = null;
      if (this.picker?.quick) this.picker = null;
    }
    if (this.targetId !== null && !this.livingFoe(this.targetId)) this.targetId = null;
    this.refreshPicker();
    if (this.armed !== null) this.prefetchAims();
    if (this.moveMode && this.cursor) this.hoverCell(this.cursor);
    else if (this.armed !== null && this.targetId !== null) this.requestAim(this.targetId);
    this.flushPending();
  }

  /** The open picker follows the engine's newest needs for its action, and closes when the action is gone. */
  private refreshPicker(): void {
    const open = this.picker;
    if (!open) return;
    const found = this.battle?.legal_actions.find((action) => action.id === open.id);
    if (!found?.needs || (!open.quick && found.needs.fields.length === 0)) {
      this.picker = null;
      return;
    }
    this.picker = { ...open, needs: found.needs, picks: settle(found.needs, open.picks) };
  }

  /** Clears every choice, as a new turn or Escape does; a key still waiting is dropped. */
  reset(): void {
    this.armed = null;
    this.moveMode = false;
    this.cursor = null;
    this.targetId = null;
    this.nudge = null;
    this.dontAsk = false;
    this.picker = null;
    this.pickHover = null;
    this.pending = null;
  }

  /** The pointer rests on a cell, or left the map (null). */
  hoverCell(cell: Point | null): void {
    if (!this.mayPlan) return;
    if (this.picker && !this.picker.quick) {
      // A picker aims: no walk is previewed, and the area follows the pointer.
      this.clearMovePlan();
      this.pickHover = cell;
      return;
    }
    if (!cell) {
      if (this.moveMode) return;
      this.clearMovePlan();
      if (this.aim && this.aim.targetId !== this.targetId) this.aim = null;
      return;
    }
    const foe = this.livingAt(cell);
    if (foe && foe.team !== 'party') {
      this.clearMovePlan();
      if (this.armed !== null) this.requestAim(foe.id);
      return;
    }
    if (this.aim && this.aim.targetId !== this.targetId) this.aim = null;
    const actor = this.actor!;
    if (foe || (cell.x === actor.x && cell.y === actor.y)) {
      this.clearMovePlan();
      return;
    }
    this.requestMove(cell);
  }

  clickCell(cell: Point): void {
    if (!this.canAct) return;
    if (this.picker && !this.picker.quick) {
      this.pickAt(cell);
      return;
    }
    const actor = this.actor!;
    const battle = this.battle!;
    const plan = this.movePlan && this.movePlan.cell.x === cell.x && this.movePlan.cell.y === cell.y ? this.movePlan.preview : null;
    const intent = cellIntent({ cell, occupant: this.livingAt(cell), reachable: reachable(battle.map, battle.combatants, actor), preview: plan });
    if (intent.kind === 'move') void this.move(intent.to);
    else if (intent.kind === 'foe') this.clickFoe(intent.id);
    else if (intent.kind === 'why') this.note = intent.text;
  }

  clickFoe(id: number): void {
    if (!this.canAct) return;
    const known = this.armed === null ? null : (this.aims.get(this.aimCacheKey(id, this.armed)) ?? null);
    const intent = foeIntent(this.armed, this.sorted.attacks.map((a) => a.name), known);
    if (intent.kind === 'attack') void this.attack(id, intent.action);
    else if (intent.kind === 'arm') {
      this.arm(intent.action);
      this.targetId = id;
      this.requestAim(id);
    } else if (intent.kind === 'pick') {
      this.targetId = id;
      this.note = strings.battle.turn.pickAttack;
      this.pickAttack += 1;
    } else this.note = intent.text;
  }

  /** Presses an attack button: arms it, or disarms it when it was armed already; its options open beside it. */
  arm(name: string): void {
    if (!this.mayPlan) return;
    this.moveMode = false;
    this.cursor = null;
    this.clearMovePlan();
    this.note = null;
    this.picker = null;
    this.pickHover = null;
    if (this.armed === name) {
      this.armed = null;
      this.aim = null;
      return;
    }
    const button = this.sorted.attacks.find((a) => a.name === name);
    if (button?.unavailable) {
      this.note = button.unavailable;
      return;
    }
    this.armed = name;
    this.aim = null;
    const needs = button?.needs;
    const target = needs ? quickTarget(needs) : null;
    if (button && needs && needs.fields.some((f) => f.field !== target)) {
      this.picker = { id: button.id, label: button.text, needs, picks: {}, quick: true, aimed: null, keyed: null, cursor: null, error: null };
    }
    this.prefetchAims();
    if (this.targetId !== null) this.requestAim(this.targetId);
  }

  /** `A`: the first attack, then the next; the nearest foe the server says can be hit is chosen if none is. */
  armNext(): void {
    const next = cycle(this.sorted.attacks.filter((a) => !a.unavailable).map((a) => a.name), this.armed, 1);
    if (next === null) {
      this.note = strings.battle.turn.noAttack;
      return;
    }
    this.arm(next);
    if (this.targetId === null) this.targetId = this.targets()[0] ?? null;
    if (this.targetId !== null) this.requestAim(this.targetId);
  }

  cycleTarget(step: 1 | -1): void {
    this.targetId = cycle(this.targets(), this.targetId, step);
    if (this.targetId !== null) this.requestAim(this.targetId);
  }

  async use(name: string): Promise<void> {
    const actor = this.actor;
    if (!actor || !this.canAct) return;
    await this.run(useBody(actor.id, name));
  }

  /**
   * A turn-bar button: an unavailable one says why, one with nothing to fill is sent at once, any other opens its
   * picker (pressed again, it closes). One without needs is a plain action, as before.
   */
  async choose(button: TurnButton): Promise<void> {
    const actor = this.actor;
    if (!actor) return;
    if (button.unavailable) {
      this.note = button.unavailable;
      return;
    }
    if (this.picker?.id === button.id) {
      this.closePicker();
      return;
    }
    if (!button.needs || button.needs.fields.length === 0) {
      const body = button.needs ? (buildBody(button.needs, actor.id, {}) as NeedsBody) : useBody(actor.id, button.name);
      await this.sendOnce(actor.id, button.id, body);
      return;
    }
    this.armed = null;
    this.aim = null;
    this.moveMode = false;
    this.cursor = null;
    this.clearMovePlan();
    this.note = null;
    this.pickHover = null;
    this.picker = { id: button.id, label: button.text, needs: button.needs, picks: {}, quick: false, aimed: null, keyed: null, cursor: null, error: null };
  }

  closePicker(): void {
    const quick = this.picker?.quick ?? false;
    this.picker = null;
    this.pickHover = null;
    if (quick) {
      this.armed = null;
      this.aim = null;
    }
  }

  /** Changes the open picker's picks; every change clears the last refusal. */
  private repick(change: (needs: ActionNeeds, picks: Picks) => Picks): void {
    const open = this.picker;
    if (!open || !this.mayPlan) return;
    this.picker = { ...open, picks: change(open.needs, open.picks), error: null };
  }

  pickCreature(field: string, id: number): void {
    this.repick((needs, picks) => pickCreature(needs, picks, field, id));
  }

  pickOption(field: string, index: number): void {
    this.repick((needs, picks) => pickOption(needs, picks, field, index));
  }

  setPick(field: string, pick: Pick | null): void {
    this.repick((needs, picks) => setPick(needs, picks, field, pick));
  }

  /** "Pick on the map" for one field: map clicks and Tab fill it until another is chosen; again, it lets go. */
  aimWith(field: string | null): void {
    const open = this.picker;
    if (!open) return;
    this.picker = { ...open, aimed: open.aimed === field ? null : field, keyed: null };
  }

  /** Sends now when the turn bar is free; pressed while a call is in flight, it waits and is sent once, if the action is still legal. */
  private async sendOnce(actorId: number, id: string, body: WindowAction): Promise<void> {
    if (this.canAct) await this.run(body);
    else if (!this.pending) this.pending = { actorId, apply: () => void (this.stillLegal(id) && this.run(body)) };
  }

  /** The action is still among the legal ones and available, as the newest fight state says. */
  private stillLegal(id: string): boolean {
    const action = this.battle?.legal_actions.find((a) => a.id === id);
    return action !== undefined && !action.needs?.unavailable;
  }

  /**
   * "Do it": sends the picks; a refusal stays in place with them, a success closes the picker. Pressed during a call,
   * the body built now waits and is sent once if the action is still legal, whatever picker is open by then.
   */
  async sendPicker(): Promise<void> {
    const open = this.picker;
    const actor = this.actor;
    if (!open || open.quick || !actor || !canSend(open.needs, open.picks)) return;
    const body = buildBody(open.needs, actor.id, open.picks) as NeedsBody;
    if (!this.canAct) {
      if (!this.pending) this.pending = { actorId: actor.id, apply: () => void (this.stillLegal(open.id) && this.sendPicked(open.id, body)) };
      return;
    }
    await this.sendPicked(open.id, body);
  }

  private async sendPicked(id: string, body: NeedsBody): Promise<void> {
    const reply = await this.run(body, (message) => {
      if (this.picker?.id === id) this.picker = { ...this.picker, error: message };
      else this.note = message;
    });
    if (reply && this.picker?.id === id) this.closePicker();
  }

  /** A map click while a picker aims: a ringed creature for a creature field, any cell for a point. */
  private pickAt(cell: Point): void {
    const open = this.picker!;
    const field = activeMapField(open.needs, open.picks, open.aimed);
    if (!field) return;
    if (field.kind === 'point') {
      this.setPick(field.field, { kind: 'point', at: { x: cell.x, y: cell.y } });
      return;
    }
    const who = this.livingAt(cell);
    if (!who) this.note = strings.picker.notCell;
    else if (!field.candidates.includes(who.id)) this.note = strings.picker.notCandidate(targetName(this.battle!, who.id));
    else {
      this.note = null;
      this.pickCreature(field.field, who.id);
    }
  }

  /** Tab in a picker: the next ringed creature, or for a point the next creature in range, whose cell the cursor takes. */
  private pickNext(step: 1 | -1): void {
    const open = this.picker;
    const field = this.pickField;
    if (!open || !field) return;
    const list = mapCandidates(field);
    const keyed = cycle(list, open.keyed !== null && list.includes(open.keyed) ? open.keyed : null, step);
    const battle = this.battle;
    const at =
      keyed === null || !battle
        ? null
        : (battle.combatants.find((c) => c.id === keyed) ?? markersOf(battle).find((m) => m.id === keyed) ?? null);
    this.picker = { ...open, keyed, cursor: field.kind === 'point' && at ? { x: at.x, y: at.y } : open.cursor };
    if (field.kind === 'point' && at) this.pickHover = { x: at.x, y: at.y };
  }

  /** The arrow keys move a point field's cell cursor, from the actor when it has none. */
  private pickCursor(dx: number, dy: number): void {
    const open = this.picker;
    const map = this.battle?.map;
    if (!open || !map) return;
    const from = open.cursor ?? { x: this.actor!.x, y: this.actor!.y };
    const cursor = { x: clamp(from.x + dx, map.w - 1), y: clamp(from.y + dy, map.h - 1) };
    this.picker = { ...open, cursor };
    this.pickHover = cursor;
  }

  /** Space in a picker: picks the creature Tab rings, or the cursor's cell; a pick that completes it moves the keyboard to "Do it". */
  private pickKeyed(): void {
    const open = this.picker;
    const field = this.pickField;
    if (!open || !field) return;
    if (field.kind === 'point') {
      if (open.cursor) this.setPick(field.field, { kind: 'point', at: open.cursor });
    } else if (open.keyed !== null) {
      this.pickCreature(field.field, open.keyed);
    }
    const after = this.picker;
    if (after && canSend(after.needs, after.picks)) this.doItFocus += 1;
  }

  /** The armed attack's body: its target and the options picked, or null with the note saying what is still needed. */
  private attackWith(actorId: number, targetId: number, action: string): WindowAction | null {
    const open = this.picker;
    const button = this.sorted.attacks.find((a) => a.name === action);
    const needs = open?.quick && open.id === button?.id ? open.needs : button?.needs;
    const target = needs ? quickTarget(needs) : null;
    if (!needs || target === null) return attackBody(actorId, targetId, action);
    const picks: Picks = { ...(open?.quick ? open.picks : {}), [target]: { kind: 'creature', id: targetId } };
    const missing = missingFields(needs, picks, [target]);
    if (missing.length > 0) {
      this.note = strings.picker.missing(nameList(missing.map((f) => f.label)));
      return null;
    }
    return buildBody(needs, actorId, picks) as NeedsBody;
  }

  /** The watch switch: the engine plays the party's characters too, or hands them back; it waits for nothing in flight. */
  async setWatch(on: boolean): Promise<void> {
    if (!windowRun(this.battle)) return;
    this.watchWanted = on;
    this.reset();
    this.clearMovePlan();
    this.aim = null;
    try {
      const reply = await this.deps.send(this.campaignId, watchBody(on));
      this.combat?.applyWatch(reply.state);
    } catch (failure) {
      this.watchWanted = null;
      this.note = failure instanceof Error ? failure.message : String(failure);
    }
  }

  /** End turn asks first when part of the turn is unused, unless turned off for this fight. */
  async endTurn(): Promise<void> {
    const actor = this.actor;
    if (!actor || !this.canAct || this.nudge) return;
    const unused = nudgeFor(actor, this.battle!.legal_actions, this.battle!.encounter.id, this.deps.nudgeOff.read());
    if (unused) {
      this.nudge = unused;
      return;
    }
    await this.run(endTurnBody(actor.id));
  }

  async endAnyway(): Promise<void> {
    const actor = this.actor;
    if (!actor || !this.canAct) return;
    if (this.dontAsk) this.deps.nudgeOff.write(this.battle!.encounter.id);
    this.nudge = null;
    await this.run(endTurnBody(actor.id));
  }

  keepPlaying(): void {
    this.nudge = null;
  }

  skipBeats(): void {
    this.combat?.skipBeats();
  }

  /**
   * A key on the fight screen; true when it did something, so the caller keeps it from the page. A key that changes
   * only the window works at once; one that sends waits for a call in flight, then applies once on the same turn.
   */
  onKey(press: FightKeyPress): boolean {
    const field = this.pickField;
    const key = fightKey(press, {
      windowRun: this.windowRun,
      myTurn: this.mayPlan,
      moveMode: this.moveMode,
      armed: this.armed !== null,
      nudgeOpen: this.nudge !== null,
      picking: this.picker && !this.picker.quick ? (field ? (field.kind === 'point' ? 'point' : 'creature') : 'panel') : null,
    });
    if (key.kind === 'none') return false;
    if (SENDING_KEYS.has(key.kind) && !this.canAct) {
      this.defer(key);
      return true;
    }
    return this.apply(key);
  }

  /** Keeps one sending key for when the turn bar is free; what it acts on is taken now, so later keys cannot change it. */
  private defer(key: FightKey): void {
    const actor = this.actor;
    if (!actor || this.pending) return;
    if (key.kind === 'confirm-move') {
      const cell = this.cursor;
      this.moveMode = false;
      this.cursor = null;
      if (cell) this.pending = { actorId: actor.id, apply: () => this.confirmMove(cell) };
    } else if (key.kind === 'attack') {
      const target = this.targetId;
      const armed = this.armed;
      this.pending = {
        actorId: actor.id,
        apply: () => {
          if (target === null || armed === null || this.armed !== armed) this.note = strings.battle.turn.armed(armed ?? '');
          else this.clickFoe(target);
        },
      };
    } else {
      this.pending = { actorId: actor.id, apply: () => void this.endTurn() };
    }
  }

  /** The waiting key, once the turn bar is free and the shown fight is the newest; never on a turn that has passed. */
  private flushPending(): void {
    const waiting = this.pending;
    if (!waiting || !this.canAct) return;
    if (this.combat?.state && this.combat.state !== this.battle) return;
    this.pending = null;
    if (this.actor?.id === waiting.actorId) waiting.apply();
  }

  private confirmMove(cell: Point): void {
    if (this.livingAt(cell)) this.note = strings.battle.move.unreachable;
    else this.clickCell(cell);
  }

  private apply(key: FightKey): boolean {
    switch (key.kind) {
      case 'none':
        return false;
      case 'move-mode': {
        const actor = this.actor!;
        this.closePicker();
        this.armed = null;
        this.aim = null;
        this.moveMode = true;
        this.cursor = { x: actor.x, y: actor.y };
        this.note = strings.battle.move.cursor;
        return true;
      }
      case 'cursor': {
        const map = this.battle!.map;
        const from = this.cursor ?? { x: this.actor!.x, y: this.actor!.y };
        this.cursor = { x: clamp(from.x + key.dx, map.w - 1), y: clamp(from.y + key.dy, map.h - 1) };
        this.hoverCell(this.cursor);
        return true;
      }
      case 'confirm-move': {
        const cell = this.cursor;
        this.moveMode = false;
        this.cursor = null;
        if (cell) this.confirmMove(cell);
        return true;
      }
      case 'arm-next':
        this.armNext();
        return true;
      case 'target':
        this.cycleTarget(key.step);
        return true;
      case 'attack':
        if (this.targetId === null) this.note = strings.battle.turn.armed(this.armed ?? '');
        else this.clickFoe(this.targetId);
        return true;
      case 'end-turn':
        void this.endTurn();
        return true;
      case 'pick-next':
        this.pickNext(key.step);
        return true;
      case 'pick-cursor':
        this.pickCursor(key.dx, key.dy);
        return true;
      case 'pick':
        this.pickKeyed();
        return true;
      case 'cancel':
        if (this.nudge) this.nudge = null;
        else if (this.picker && !this.picker.quick && this.picker.aimed !== null) this.aimWith(null);
        else {
          this.reset();
          this.clearMovePlan();
          this.aim = null;
          this.note = null;
        }
        return true;
    }
  }

  private async move(to: Point): Promise<void> {
    const actor = this.actor;
    if (!actor) return;
    const reply = await this.run(moveBody(actor.id, to));
    const paused = reply?.move?.paused;
    if (paused) {
      this.note = strings.battle.move.paused(nameList(paused.reactors.map((r) => r.name)));
    } else {
      const blocked = reply && reply.move?.reached_target === false ? blockedLine(reply.log) : null;
      if (blocked !== null) this.note = blocked;
    }
  }

  private async attack(targetId: number, action: string): Promise<void> {
    const actor = this.actor;
    if (!actor) return;
    this.targetId = targetId;
    const body = this.attackWith(actor.id, targetId, action);
    if (body) await this.run(body);
  }

  /** One call to the act route; a refusal or a busy fight lands on the note line (or `refused`), never in a dialog. */
  private async run(body: WindowAction, refused?: (message: string) => void): Promise<ActReply | null> {
    this.busy = true;
    this.note = null;
    try {
      const reply = await this.deps.send(this.campaignId, body);
      this.combat?.applyReply(reply);
      return reply;
    } catch (failure) {
      const message = failure instanceof Error ? failure.message : String(failure);
      if (refused) refused(message);
      else this.note = message;
      return null;
    } finally {
      this.busy = false;
      this.flushPending();
    }
  }

  private requestMove(cell: Point): void {
    const key = `${cell.x},${cell.y}`;
    if (this.moveKey === key) return;
    this.moveKey = key;
    const actorId = this.actor!.id;
    const campaignId = this.campaignId;
    this.moves.request(
      () => this.deps.previewMove(campaignId, actorId, cell),
      (preview) => {
        this.movePlan = preview ? { cell, preview } : null;
      },
    );
  }

  private clearMovePlan(): void {
    this.moves.cancel();
    this.moveKey = null;
    this.movePlan = null;
  }

  private aimCacheKey(targetId: number, action: string): string {
    return `${this.actor?.id ?? 0}|${targetId}|${action}`;
  }

  private requestAim(targetId: number): void {
    const action = this.armed;
    const actor = this.actor;
    if (action === null || !actor) return;
    const key = this.aimCacheKey(targetId, action);
    const known = this.aims.get(key);
    if (known) {
      this.aimKey = null;
      this.aim = { targetId, action, preview: known };
      return;
    }
    if (this.aimKey === key) return;
    this.aimKey = key;
    const campaignId = this.campaignId;
    this.aimer.request(
      () => this.deps.previewAttack(campaignId, actor.id, targetId, action),
      (preview) => {
        this.aimKey = null;
        if (preview) this.aims.set(key, preview);
        this.aim = preview ? { targetId, action, preview } : null;
      },
    );
  }

  /** Asks about every visible foe once an attack is armed, so Tab can lead with the ones it can hit. */
  private prefetchAims(): void {
    const action = this.armed;
    const actor = this.actor;
    if (action === null || !actor) return;
    const generation = this.generation;
    for (const id of this.targets()) {
      const key = this.aimCacheKey(id, action);
      if (this.aims.has(key)) continue;
      this.deps.previewAttack(this.campaignId, actor.id, id, action).then(
        (preview) => {
          if (generation === this.generation) this.aims.set(key, preview);
        },
        () => undefined,
      );
    }
  }

  private targets(): number[] {
    const actor = this.actor;
    const action = this.armed;
    const battle = this.battle;
    if (!actor || !battle) return [];
    const combatants = orderTargets(battle.combatants, actor, (id) =>
      action === null ? undefined : this.aims.get(this.aimCacheKey(id, action))?.can_attack,
    );
    const markers = foeTargets(battle).filter((foe) => foe.unseen).map((foe) => foe.id);
    return [...combatants, ...markers];
  }

  private livingAt(cell: Point): Combatant | UnseenMarker | null {
    const battle = this.battle;
    if (!battle) return null;
    const combatant = battle.combatants.find(
      (c) => c.alive && c.visible && cell.x >= c.x && cell.x < c.x + c.footprint && cell.y >= c.y && cell.y < c.y + c.footprint,
    );
    return combatant ?? markerAt(battle, cell);
  }

  private livingFoe(id: number): boolean {
    const battle = this.battle;
    if (!battle) return false;
    if (battle.combatants.some((c) => c.id === id && c.alive && c.visible && c.team !== 'party')) return true;
    return markersOf(battle).some((m) => m.id === id);
  }
}

const clamp = (value: number, max: number): number => Math.max(0, Math.min(max, value));
