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
  sortActions,
  useBody,
  type ActReply,
  type AttackPreview,
  type FightKeyPress,
  type MovePreview,
  type Point,
  type SortedActions,
  type Unused,
  type WindowAction,
} from './act';
import { requests } from './api';
import { playable, windowRun } from './beats';
import { reachable, type CombatStore } from './combat.svelte';
import { fallenLines, stalledFight } from './fallen';
import type { BattleState, Combatant } from './types';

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

  private aims = new Map<string, AttackPreview>();
  /** Bumped on every change to the fight, so a prefetch answered late is dropped. */
  private generation = 0;
  private moveKey: string | null = null;
  private aimKey: string | null = null;
  private moves = new Previewer<MovePreview>(PREVIEW_MS);
  private aimer = new Previewer<AttackPreview>(PREVIEW_MS);

  constructor(
    readonly combat: CombatStore | null = null,
    private readonly deps: TurnDeps = LIVE_DEPS,
  ) {}

  get windowRun(): boolean {
    return windowRun(this.battle);
  }

  /** The active combatant when it is the player's to click for in a window-run fight. */
  get actor(): Combatant | null {
    const battle = this.battle;
    if (!battle || !windowRun(battle) || !playable(battle.active)) return null;
    return battle.combatants.find((c) => c.id === battle.active?.id) ?? null;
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
    }
  }

  /** The words for the current previews: the walk, then the aim; the line warning of a foe's reach is marked. */
  get planLines(): PlanLine[] {
    const lines: PlanLine[] = [];
    if (this.movePlan) {
      const warning = provokeWarning(this.movePlan.preview.provokes);
      for (const text of moveWords(this.movePlan.preview)) lines.push({ text, warn: text === warning });
    }
    if (this.aim) for (const text of aimWords(this.aim.preview, this.nameOf(this.aim.targetId))) lines.push({ text, warn: false });
    else if (this.armed !== null && this.canAct) lines.push({ text: strings.battle.turn.armed(this.armed), warn: false });
    return lines;
  }

  /** The preview words for one cell, for the map's tooltip. */
  linesAt(cell: Point): string[] {
    const plan = this.movePlan;
    if (plan && plan.cell.x === cell.x && plan.cell.y === cell.y) return moveWords(plan.preview);
    const foe = this.livingAt(cell);
    if (this.aim && foe?.id === this.aim.targetId) return aimWords(this.aim.preview, foe.name);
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
    const now = this.actor;
    if (!now || now.id !== before) {
      this.reset();
      return;
    }
    if (this.armed !== null && !this.sorted.attacks.some((a) => a.name === this.armed)) this.armed = null;
    if (this.targetId !== null && !this.livingFoe(this.targetId)) this.targetId = null;
    if (this.armed !== null) this.prefetchAims();
    if (this.moveMode && this.cursor) this.hoverCell(this.cursor);
    else if (this.armed !== null && this.targetId !== null) this.requestAim(this.targetId);
  }

  /** Clears every choice, as a new turn or Escape does. */
  reset(): void {
    this.armed = null;
    this.moveMode = false;
    this.cursor = null;
    this.targetId = null;
    this.nudge = null;
    this.dontAsk = false;
  }

  /** The pointer rests on a cell, or left the map (null). */
  hoverCell(cell: Point | null): void {
    if (!this.canAct) return;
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

  /** Presses an attack button: arms it, or disarms it when it was armed already. */
  arm(name: string): void {
    if (!this.canAct) return;
    this.moveMode = false;
    this.cursor = null;
    this.clearMovePlan();
    this.note = null;
    if (this.armed === name) {
      this.armed = null;
      this.aim = null;
      return;
    }
    this.armed = name;
    this.aim = null;
    this.prefetchAims();
    if (this.targetId !== null) this.requestAim(this.targetId);
  }

  /** `A`: the first attack, then the next; the nearest foe the server says can be hit is chosen if none is. */
  armNext(): void {
    const next = cycle(this.sorted.attacks.map((a) => a.name), this.armed, 1);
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

  /** A key on the fight screen; true when it did something, so the caller keeps it from the page. */
  onKey(press: FightKeyPress): boolean {
    const key = fightKey(press, {
      windowRun: this.windowRun,
      myTurn: this.canAct,
      moveMode: this.moveMode,
      armed: this.armed !== null,
      nudgeOpen: this.nudge !== null,
    });
    switch (key.kind) {
      case 'none':
        return false;
      case 'move-mode': {
        const actor = this.actor!;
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
        if (!cell) return true;
        if (this.livingAt(cell)) this.note = strings.battle.move.unreachable;
        else this.clickCell(cell);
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
      case 'cancel':
        if (this.nudge) this.nudge = null;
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
    if (paused) this.note = strings.battle.move.paused(nameList(paused.reactors.map((r) => r.name)));
  }

  private async attack(targetId: number, action: string): Promise<void> {
    const actor = this.actor;
    if (!actor) return;
    this.targetId = targetId;
    await this.run(attackBody(actor.id, targetId, action));
  }

  /** One call to the act route; a refusal or a busy fight lands on the note line, never in a dialog. */
  private async run(body: WindowAction): Promise<ActReply | null> {
    this.busy = true;
    this.note = null;
    try {
      const reply = await this.deps.send(this.campaignId, body);
      this.combat?.applyReply(reply);
      return reply;
    } catch (failure) {
      this.note = failure instanceof Error ? failure.message : String(failure);
      return null;
    } finally {
      this.busy = false;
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
    if (!actor) return [];
    return orderTargets(this.battle!.combatants, actor, (id) =>
      action === null ? undefined : this.aims.get(this.aimCacheKey(id, action))?.can_attack,
    );
  }

  private livingAt(cell: Point): Combatant | null {
    return (
      this.battle?.combatants.find(
        (c) => c.alive && c.visible && cell.x >= c.x && cell.x < c.x + c.footprint && cell.y >= c.y && cell.y < c.y + c.footprint,
      ) ?? null
    );
  }

  private livingFoe(id: number): Combatant | null {
    return this.battle?.combatants.find((c) => c.id === id && c.alive && c.visible && c.team !== 'party') ?? null;
  }

  private nameOf(id: number): string {
    return this.battle?.combatants.find((c) => c.id === id)?.name ?? '';
  }
}

const clamp = (value: number, max: number): number => Math.max(0, Math.min(max, value));
