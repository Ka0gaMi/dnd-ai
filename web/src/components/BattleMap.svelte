<script lang="ts">
  // The stage's own pointer handlers read Konva.DD, which only the core bundle registers: without it a hover throws.
  import 'konva/lib/_CoreInternals';
  import { Group } from 'konva/lib/Group';
  import { Layer } from 'konva/lib/Layer';
  import { Stage } from 'konva/lib/Stage';
  import { Tween } from 'konva/lib/Tween';
  import { Arc } from 'konva/lib/shapes/Arc';
  import { Circle } from 'konva/lib/shapes/Circle';
  import { Line } from 'konva/lib/shapes/Line';
  import { Rect } from 'konva/lib/shapes/Rect';
  import { Text } from 'konva/lib/shapes/Text';
  import { onMount, untrack } from 'svelte';
  import { getTactics } from '../lib/api';
  import { reachableShown, visibleHp } from '../lib/combat.svelte';
  import { LEGEND_ITEMS, featureAt, featureNotes, terrainWord, tokenTooltip } from '../lib/mapkey';
  import { mapCandidates, pickedCreatures, type MapField, type Picks } from '../lib/needs';
  import { tooltipPosition, type AnchorRect } from '../lib/tooltip';
  import { TacticsCache } from '../lib/tactics';
  import type { Aim, MovePlan, TurnController } from '../lib/turn.svelte';
  import { markerAt, markersOf } from '../lib/unseen';
  import type { BattleState, Combatant, CombatLogEntry } from '../lib/types';
  import { strings } from '../shell/strings';

  let {
    battle,
    log,
    campaignId,
    turn = null,
  }: {
    battle: BattleState;
    log: CombatLogEntry[];
    campaignId: number;
    /** In a fight the window runs: the turn controls the map previews and clicks for. */
    turn?: TurnController | null;
  } = $props();

  const words = strings.battle.map;

  const MIN_CELL = 12;
  const MAX_CELL = 34;
  const MOVE_MS = 200;
  /** The attack line is a plain timer, so it clears even when motion is turned off. */
  const ATTACK_MS = 1500;
  /** How long a hover sits still before the cover of that pair is worth a request. */
  const HOVER_MS = 150;
  /** Room on the top and left edges for the coordinate digits the DM's ASCII grid also shows. */
  const GUTTER = 18;
  const AXIS_FONT = 12;

  let host = $state<HTMLDivElement | null>(null);
  let width = $state(0);
  /** Bumped when the theme changes, so the redraw picks up the new token values. */
  let theme = $state(0);
  let tip = $state<{
    anchor: AnchorRect;
    coords: string;
    terrain: string;
    feature: string | null;
    who: string | null;
    marker: boolean;
    targetId: number | null;
    lines: string[];
    plan: string[];
  } | null>(null);

  let tipEl = $state<HTMLDivElement | null>(null);
  let tipAt = $state({ left: 0, top: 0 });
  let placed = $state(false);

  /** Measured once it is on screen, then flipped and clamped to stay inside the window. */
  $effect(() => {
    if (!tip || !tipEl) {
      placed = false;
      return;
    }
    tipAt = tooltipPosition(
      tip.anchor,
      { width: tipEl.offsetWidth, height: tipEl.offsetHeight },
      { width: window.innerWidth, height: window.innerHeight },
    );
    placed = true;
  });

  let stage: Stage | null = null;
  let axisLayer: Layer | null = null;
  let terrainLayer: Layer | null = null;
  let tokenLayer: Layer | null = null;
  let fxLayer: Layer | null = null;
  /** The walk the server previewed, the keyboard's cell cursor and the chosen foe. */
  let planLayer: Layer | null = null;
  const tokens = new Map<number, Group>();
  const markerTokens = new Map<number, Group>();
  let drawnAttack = 0;
  /** Attacks from before the window opened are history, not something to flash on screen. */
  let openedAt = 0;
  const cover = new TacticsCache();
  let hoverTimer: ReturnType<typeof setTimeout> | undefined;
  /** Cell-sized tiles for the difficult stipple and the blocked hatch, rebuilt when the size or theme changes. */
  let patternKey = '';
  let dotTile: HTMLCanvasElement | null = null;
  let hatchTile: HTMLCanvasElement | null = null;

  const cell = $derived(
    Math.max(
      MIN_CELL,
      Math.min(MAX_CELL, Math.floor(((width || 1) - GUTTER) / Math.max(1, battle.map.w))),
    ),
  );
  const active = $derived(battle.combatants.find((c) => c.id === battle.active?.id) ?? null);
  /** A picker aiming on the map: the walk's shading would only mislead, so it steps aside. */
  const picking = $derived(turn?.picker != null && !turn.picker.quick);
  const reachableCells = $derived(picking ? new Set<string>() : reachableShown(battle, active));
  const notes = $derived(featureNotes(battle.map.features));
  const pc = $derived(battle.combatants.find((c) => c.kind === 'pc') ?? null);
  const names = $derived(new Map(battle.combatants.map((c) => [c.id, c.name])));
  const nameOf = (id: number): string => names.get(id) ?? 'someone';
  /** Cover answers only hold while the fight stands still: the newest log entry dates them. */
  const stateVersion = $derived(log[0]?.id ?? 0);
  const acting = $derived(turn?.canAct ?? false);

  const reduceMotion = (): boolean =>
    window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  const token = (name: string): string =>
    getComputedStyle(document.documentElement).getPropertyValue(name).trim();

  /** Grid lines want the rule colour at 40%: tokens are plain hex, so mix the alpha in here. */
  function fade(colour: string, a: number): string {
    const hex = /^#([0-9a-f]{6})$/i.exec(colour);
    if (!hex) return colour;
    const n = Number.parseInt(hex[1]!, 16);
    return `rgba(${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255}, ${a})`;
  }

  function palette() {
    return {
      open: token('--surface'),
      ground: token('--ground'),
      stone: token('--rule'),
      rule: token('--rule'),
      ink: token('--ink'),
      faint: token('--ink-faint'),
      accent: token('--accent'),
      accentSoft: token('--accent-soft'),
      info: token('--info'),
      bad: token('--bad'),
      good: token('--good'),
      warn: token('--warn'),
    };
  }

  function tile(): HTMLCanvasElement {
    const canvas = document.createElement('canvas');
    canvas.width = cell;
    canvas.height = cell;
    return canvas;
  }

  /** Four dots per cell: difficult ground reads as texture, not as another colour. */
  function dotCanvas(colour: string): HTMLCanvasElement {
    const canvas = tile();
    const ctx = canvas.getContext('2d');
    if (!ctx) return canvas;
    ctx.fillStyle = colour;
    const r = Math.max(0.9, cell * 0.06);
    for (const cy of [0.28, 0.72]) {
      for (const cx of [0.28, 0.72]) {
        ctx.beginPath();
        ctx.arc(cx * cell, cy * cell, r, 0, Math.PI * 2);
        ctx.fill();
      }
    }
    return canvas;
  }

  /** Diagonals at thirds of a cell, so the hatch runs unbroken across neighbouring blocked cells. */
  function hatchCanvas(colour: string): HTMLCanvasElement {
    const canvas = tile();
    const ctx = canvas.getContext('2d');
    if (!ctx) return canvas;
    ctx.strokeStyle = colour;
    ctx.lineWidth = 1;
    for (const step of [1, 2, 3, 4, 5]) {
      const c = (cell * step) / 3;
      ctx.beginPath();
      if (c <= cell) {
        ctx.moveTo(0, c);
        ctx.lineTo(c, 0);
      } else {
        ctx.moveTo(c - cell, cell);
        ctx.lineTo(cell, c - cell);
      }
      ctx.stroke();
    }
    return canvas;
  }

  function syncPatterns(colours: ReturnType<typeof palette>): void {
    const key = `${colours.faint}|${cell}`;
    if (key === patternKey && dotTile && hatchTile) return;
    dotTile = dotCanvas(colours.faint);
    hatchTile = hatchCanvas(colours.faint);
    patternKey = key;
  }

  function patternRect(x: number, y: number, image: HTMLCanvasElement): Rect {
    return new Rect({
      x: x * cell,
      y: y * cell,
      width: cell,
      height: cell,
      fillPatternImage: image as unknown as HTMLImageElement,
      fillPatternRepeat: 'repeat',
      fillPriority: 'pattern',
    });
  }

  /** The coordinate digits: x along the top, y down the left, exactly the numbering the DM reads. */
  function drawAxis(colours: ReturnType<typeof palette>): void {
    const layer = axisLayer;
    if (!layer) return;
    layer.destroyChildren();
    const every = cell < 14 ? 2 : 1;
    const common = { fontSize: AXIS_FONT, fontFamily: 'IBM Plex Mono, monospace', fill: colours.faint };
    for (let x = 0; x < battle.map.w; x += 1) {
      if (x % every !== 0) continue;
      layer.add(
        new Text({
          ...common,
          x: GUTTER + x * cell,
          y: GUTTER - AXIS_FONT - 2,
          width: cell,
          align: 'center',
          text: String(x % 10),
        }),
      );
    }
    for (let y = 0; y < battle.map.h; y += 1) {
      if (y % every !== 0) continue;
      layer.add(
        new Text({
          ...common,
          x: 0,
          y: GUTTER + y * cell + (cell - AXIS_FONT) / 2,
          width: GUTTER - 4,
          align: 'right',
          text: String(y),
        }),
      );
    }
    layer.batchDraw();
  }

  function drawTerrain(colours: ReturnType<typeof palette>): void {
    const layer = terrainLayer;
    if (!layer) return;
    layer.destroyChildren();
    syncPatterns(colours);

    for (let y = 0; y < battle.map.h; y += 1) {
      for (let x = 0; x < battle.map.w; x += 1) {
        const kind = battle.map.rows[y]?.[x] ?? '.';
        // Blocked ground is heavier, never darker: stone fill, hatch, and a faint border around it.
        layer.add(
          new Rect({
            x: x * cell,
            y: y * cell,
            width: cell,
            height: cell,
            fill: kind === '#' ? colours.stone : colours.open,
            stroke: kind === '#' ? colours.faint : undefined,
            strokeWidth: kind === '#' ? 1 : 0,
          }),
        );
        if (kind === '~' && dotTile) layer.add(patternRect(x, y, dotTile));
        if (kind === '#' && hatchTile) layer.add(patternRect(x, y, hatchTile));
      }
    }

    const grid = fade(colours.rule, 0.4);
    for (let x = 0; x <= battle.map.w; x += 1) {
      layer.add(
        new Line({ points: [x * cell, 0, x * cell, battle.map.h * cell], stroke: grid, strokeWidth: 1 }),
      );
    }
    for (let y = 0; y <= battle.map.h; y += 1) {
      layer.add(
        new Line({ points: [0, y * cell, battle.map.w * cell, y * cell], stroke: grid, strokeWidth: 1 }),
      );
    }

    for (const key of reachableCells) {
      const [x, y] = key.split(',').map(Number);
      layer.add(
        new Rect({
          x: (x ?? 0) * cell,
          y: (y ?? 0) * cell,
          width: cell,
          height: cell,
          fill: colours.accentSoft,
        }),
      );
    }
    // One outline around the whole reachable region, so it reads as range rather than as cells.
    for (const key of reachableCells) {
      const [x, y] = key.split(',').map(Number);
      const cx = x ?? 0;
      const cy = y ?? 0;
      const edges: number[][] = [];
      if (!reachableCells.has(`${cx},${cy - 1}`)) edges.push([0, 0, 1, 0]);
      if (!reachableCells.has(`${cx},${cy + 1}`)) edges.push([0, 1, 1, 1]);
      if (!reachableCells.has(`${cx - 1},${cy}`)) edges.push([0, 0, 0, 1]);
      if (!reachableCells.has(`${cx + 1},${cy}`)) edges.push([1, 0, 1, 1]);
      for (const [x1, y1, x2, y2] of edges) {
        layer.add(
          new Line({
            points: [
              (cx + x1!) * cell,
              (cy + y1!) * cell,
              (cx + x2!) * cell,
              (cy + y2!) * cell,
            ],
            stroke: colours.accent,
            strokeWidth: 1.5,
          }),
        );
      }
    }

    // Features are numbered pins only; the words live in the list under the map and in the tooltip.
    battle.map.features.forEach((feature, i) => {
      const r = Math.min(8, Math.max(5, cell * 0.34));
      const px = feature.x * cell + r + 1;
      const py = feature.y * cell + r + 1;
      layer.add(new Circle({ x: px, y: py, radius: r, fill: colours.accent }));
      const size = Math.max(8, r * 1.3);
      layer.add(
        new Text({
          x: px - r,
          y: py - size / 2,
          width: r * 2,
          align: 'center',
          text: String(i + 1),
          fontSize: size,
          fontStyle: '600',
          fontFamily: 'IBM Plex Mono, monospace',
          fill: colours.ground,
        }),
      );
    });
    layer.batchDraw();
  }

  function tokenGroup(id: number): Group {
    const existing = tokens.get(id);
    if (existing) return existing;
    const group = new Group();
    tokenLayer?.add(group);
    tokens.set(id, group);
    return group;
  }

  function syncTokens(colours: ReturnType<typeof palette>): void {
    const shown = new Set<number>();
    for (const combatant of battle.combatants) {
      if (!combatant.visible) continue;
      shown.add(combatant.id);
      const group = tokenGroup(combatant.id);
      const span = combatant.footprint * cell;
      const isActive = combatant.id === battle.active?.id;
      const teamColour =
        combatant.team === 'party' ? colours.info : combatant.team === 'enemy' ? colours.bad : colours.faint;
      const hp = visibleHp(combatant, battle.encounter.visibility);

      group.destroyChildren();
      group.opacity(combatant.alive ? 1 : 0.4);
      group.add(
        combatant.team === 'party'
          ? new Circle({
              x: span / 2,
              y: span / 2,
              radius: span / 2 - 3,
              fill: colours.open,
              stroke: teamColour,
              strokeWidth: 2,
            })
          : new Rect({
              x: 3,
              y: 3,
              width: span - 6,
              height: span - 6,
              fill: colours.open,
              stroke: teamColour,
              strokeWidth: 2,
            }),
      );
      if (hp.bar && combatant.alive) {
        group.add(
          new Arc({
            x: span / 2,
            y: span / 2,
            innerRadius: span / 2 - 2,
            outerRadius: span / 2 - 0.5,
            angle: 360 * hp.fraction,
            rotation: -90,
            fill: hp.fraction >= 0.5 ? colours.good : hp.fraction >= 0.25 ? colours.warn : colours.bad,
          }),
        );
      }
      group.add(
        new Text({
          x: 0,
          y: span / 2 - cell * 0.32,
          width: span,
          align: 'center',
          text: combatant.marker,
          fontSize: Math.max(9, cell * 0.6),
          fontFamily: 'IBM Plex Mono, monospace',
          fill: isActive ? colours.accent : colours.ink,
        }),
      );
      if (isActive) {
        group.add(
          combatant.team === 'party'
            ? new Circle({ x: span / 2, y: span / 2, radius: span / 2 - 0.5, stroke: colours.accent, strokeWidth: 2 })
            : new Rect({
                x: 0.5,
                y: 0.5,
                width: span - 1,
                height: span - 1,
                stroke: colours.accent,
                strokeWidth: 2,
              }),
        );
      }
      if (!combatant.alive) {
        group.add(
          new Line({ points: [3, span - 3, span - 3, 3], stroke: colours.ink, strokeWidth: 2 }),
        );
      }

      const to = { x: combatant.x * cell, y: combatant.y * cell };
      const moved = group.x() !== to.x || group.y() !== to.y;
      if (moved && group.getAttr('placed') && !reduceMotion()) {
        new Tween({ node: group, x: to.x, y: to.y, duration: MOVE_MS / 1000 }).play();
      } else {
        group.position(to);
      }
      group.setAttr('placed', true);
    }
    for (const [id, group] of tokens) {
      if (shown.has(id)) continue;
      group.destroy();
      tokens.delete(id);
    }
    tokenLayer?.batchDraw();
  }

  /** Unseen markers: a dashed enemy-coloured square and a question mark, so colour is not the only signal. */
  function syncMarkers(colours: ReturnType<typeof palette>): void {
    const shown = new Set<number>();
    const inset = Math.max(2, cell * 0.14);
    for (const marker of markersOf(battle)) {
      shown.add(marker.id);
      let group = markerTokens.get(marker.id);
      if (!group) {
        group = new Group();
        tokenLayer?.add(group);
        markerTokens.set(marker.id, group);
      }
      group.destroyChildren();
      group.opacity(1);
      group.add(
        new Rect({
          x: inset,
          y: inset,
          width: cell - inset * 2,
          height: cell - inset * 2,
          stroke: colours.bad,
          strokeWidth: 2,
          dash: [4, 3],
        }),
      );
      group.add(
        new Text({
          x: 0,
          y: cell / 2 - cell * 0.3,
          width: cell,
          align: 'center',
          text: '?',
          fontSize: Math.max(9, cell * 0.55),
          fontStyle: '600',
          fontFamily: 'IBM Plex Mono, monospace',
          fill: colours.bad,
        }),
      );
      group.position({ x: marker.x * cell, y: marker.y * cell });
    }
    for (const [id, group] of markerTokens) {
      if (shown.has(id)) continue;
      group.destroy();
      markerTokens.delete(id);
    }
  }

  /** The newest attack in the log, drawn once as a line from actor to target and cleared by a timer. */
  function drawAttack(colours: ReturnType<typeof palette>): void {
    const entry = log.find((e) => e.kind === 'attack');
    if (!entry || entry.id === drawnAttack) return;
    drawnAttack = entry.id;
    // A reload replays the whole log: only an attack made since the window opened is news.
    if (Date.parse(entry.ts) < openedAt) return;
    const actor = battle.combatants.find((c) => c.id === entry.actor_id);
    const target = battle.combatants.find((c) => c.id === entry.target_id);
    if (!actor || !target || !fxLayer) return;
    const centre = (c: typeof actor): number[] => [
      (c.x + c.footprint / 2) * cell,
      (c.y + c.footprint / 2) * cell,
    ];
    const hit = (entry.payload as { hit?: boolean } | null)?.hit === true;
    const line = new Line({
      points: [...centre(actor), ...centre(target)],
      stroke: hit ? colours.accent : colours.faint,
      strokeWidth: 2,
    });
    fxLayer.add(line);
    fxLayer.batchDraw();
    setTimeout(() => {
      line.destroy();
      fxLayer?.batchDraw();
    }, ATTACK_MS);
  }

  /** Where a combatant or an unseen marker stands, for rings and target boxes. */
  function placeOf(id: number): { id: number; x: number; y: number; footprint: number } | null {
    const who = battle.combatants.find((c) => c.id === id);
    if (who) return { id: who.id, x: who.x, y: who.y, footprint: who.footprint };
    const marker = markersOf(battle).find((m) => m.id === id);
    return marker ? { id: marker.id, x: marker.x, y: marker.y, footprint: 1 } : null;
  }

  /** The server's walk as a line of dots to an outlined cell; a walk that leaves a foe's reach is dashed in the warning colour. */
  function drawPlan(
    colours: ReturnType<typeof palette>,
    plan: MovePlan | null,
    cursor: { x: number; y: number } | null,
    targetId: number | null,
    aim: Aim | null,
    pick: { field: MapField | null; picks: Picks; keyed: number | null; cursor: { x: number; y: number } | null; hover: { x: number; y: number } | null } | null,
  ): void {
    const layer = planLayer;
    if (!layer) return;
    layer.destroyChildren();
    if (pick) drawPick(colours, pick.field, pick.picks, pick.keyed, pick.cursor, pick.hover);
    const mid = (x: number, y: number): number[] => [(x + 0.5) * cell, (y + 0.5) * cell];
    const actor = turn?.actor ?? null;
    if (plan && actor) {
      const { preview } = plan;
      const warn = preview.provokes.length > 0;
      const colour = !preview.reachable ? colours.bad : warn ? colours.warn : colours.accent;
      const steps = preview.path.filter((p) => p.x !== actor.x || p.y !== actor.y);
      if (preview.reachable && steps.length > 0) {
        const start = mid(actor.x + (actor.footprint - 1) / 2, actor.y + (actor.footprint - 1) / 2);
        layer.add(
          new Line({
            points: [...start, ...steps.flatMap((p) => mid(p.x, p.y))],
            stroke: colour,
            strokeWidth: 2.5,
            dash: warn ? [6, 4] : undefined,
            lineCap: 'round',
            lineJoin: 'round',
          }),
        );
        for (const p of steps) {
          const [x, y] = mid(p.x, p.y);
          layer.add(new Circle({ x, y, radius: Math.max(2, cell * 0.1), fill: colour }));
        }
      }
      layer.add(
        new Rect({
          x: plan.cell.x * cell + 1.5,
          y: plan.cell.y * cell + 1.5,
          width: cell - 3,
          height: cell - 3,
          stroke: colour,
          strokeWidth: 2,
          dash: preview.reachable ? undefined : [4, 3],
        }),
      );
      if (preview.stops_at) {
        const [x, y] = mid(preview.stops_at.x, preview.stops_at.y);
        const r = cell * 0.22;
        layer.add(new Rect({ x: x - r, y: y - r, width: r * 2, height: r * 2, fill: colour }));
      }
    }
    if (cursor) {
      layer.add(
        new Rect({
          x: cursor.x * cell + 1,
          y: cursor.y * cell + 1,
          width: cell - 2,
          height: cell - 2,
          stroke: colours.ink,
          strokeWidth: 2,
          dash: [3, 3],
        }),
      );
    }
    const target = targetId === null ? null : placeOf(targetId);
    if (target) {
      const blocked = aim?.targetId === target.id && !aim.preview.can_attack;
      const span = target.footprint * cell;
      layer.add(
        new Rect({
          x: target.x * cell - 2,
          y: target.y * cell - 2,
          width: span + 4,
          height: span + 4,
          stroke: blocked ? colours.bad : colours.accent,
          strokeWidth: 3,
          dash: blocked ? [4, 3] : undefined,
        }),
      );
    }
    layer.batchDraw();
  }

  /** What a picker shows on the map: its candidates ringed, the picked ones heavier, the keyboard's choice boxed, and the area as a guide. */
  function drawPick(
    colours: ReturnType<typeof palette>,
    field: MapField | null,
    picks: Picks,
    keyed: number | null,
    cursor: { x: number; y: number } | null,
    hover: { x: number; y: number } | null,
  ): void {
    const layer = planLayer;
    if (!layer || !field) return;
    const picked = field.kind === 'point' ? [] : pickedCreatures(picks, field.field);
    for (const id of mapCandidates(field)) {
      const who = placeOf(id);
      if (!who) continue;
      const span = who.footprint * cell;
      const chosen = picked.includes(id);
      layer.add(
        new Rect({
          x: who.x * cell - 2,
          y: who.y * cell - 2,
          width: span + 4,
          height: span + 4,
          stroke: colours.accent,
          strokeWidth: chosen ? 4 : 2,
          dash: chosen ? undefined : [5, 3],
          cornerRadius: 3,
        }),
      );
      if (chosen) layer.add(new Circle({ x: who.x * cell + span - 3, y: who.y * cell + 3, radius: Math.max(3, cell * 0.14), fill: colours.accent }));
      if (keyed === id) {
        layer.add(new Rect({ x: who.x * cell - 5, y: who.y * cell - 5, width: span + 10, height: span + 10, stroke: colours.ink, strokeWidth: 2, dash: [3, 3] }));
      }
    }
    if (field.kind !== 'point') return;
    const pick = picks[field.field];
    const at = pick?.kind === 'point' ? pick.at : null;
    if (at) drawArea(colours, field, at, false);
    const aim = hover ?? cursor;
    if (aim && (!at || aim.x !== at.x || aim.y !== at.y)) drawArea(colours, field, aim, true);
    if (cursor) {
      layer.add(new Rect({ x: cursor.x * cell + 1, y: cursor.y * cell + 1, width: cell - 2, height: cell - 2, stroke: colours.ink, strokeWidth: 2, dash: [3, 3] }));
    }
  }

  /** One point and the area drawn from it: a guide only, since who it catches is the engine's call. */
  function drawArea(colours: ReturnType<typeof palette>, field: Extract<MapField, { kind: 'point' }>, at: { x: number; y: number }, guess: boolean): void {
    const layer = planLayer!;
    const cx = (at.x + 0.5) * cell;
    const cy = (at.y + 0.5) * cell;
    const style = { stroke: colours.accent, strokeWidth: 2, dash: guess ? [6, 4] : undefined, fill: fade(colours.accent, guess ? 0.1 : 0.18) };
    layer.add(new Rect({ x: at.x * cell + 1.5, y: at.y * cell + 1.5, width: cell - 3, height: cell - 3, stroke: colours.accent, strokeWidth: 2 }));
    const area = field.area;
    if (!area) return;
    const size = (area.size_ft / 5) * cell;
    const actor = turn?.actor ?? null;
    if (area.shape === 'sphere' || area.shape === 'cube' || !actor) {
      layer.add(area.shape === 'cube' ? new Rect({ x: cx - size / 2, y: cy - size / 2, width: size, height: size, ...style }) : new Circle({ x: cx, y: cy, radius: size, ...style }));
      return;
    }
    const ox = (actor.x + actor.footprint / 2) * cell;
    const oy = (actor.y + actor.footprint / 2) * cell;
    const length = Math.hypot(cx - ox, cy - oy);
    if (length === 0) return;
    const ux = (cx - ox) / length;
    const uy = (cy - oy) / length;
    // A cone is as wide as it is long at its end; a line is one cell wide.
    const half = area.shape === 'cone' ? size / 2 : cell / 2;
    const start = area.shape === 'cone' ? 0 : half;
    const ex = ox + ux * size;
    const ey = oy + uy * size;
    const points =
      area.shape === 'cone'
        ? [ox, oy, ex - uy * half, ey + ux * half, ex + uy * half, ey - ux * half]
        : [ox - uy * start, oy + ux * start, ex - uy * half, ey + ux * half, ex + uy * half, ey - ux * half, ox + uy * start, oy - ux * start];
    layer.add(new Line({ points, closed: true, ...style }));
  }

  const occupant = (cx: number, cy: number): Combatant | null =>
    battle.combatants.find(
      (c) =>
        c.visible &&
        cx >= c.x &&
        cx < c.x + c.footprint &&
        cy >= c.y &&
        cy < c.y + c.footprint,
    ) ?? null;

  const linesFor = (who: Combatant): string[] =>
    tokenTooltip(who, {
      visibility: battle.encounter.visibility,
      pc,
      active,
      nameOf,
      tactics:
        pc && who.team !== 'party' && who.id !== pc.id
          ? (cover.cached(stateVersion, pc.id, who.id) ?? undefined)
          : undefined,
    });

  /** Hovering a foe asks the server what stands between it and the player, once per pair per state. */
  function requestCover(target: Combatant): void {
    clearTimeout(hoverTimer);
    const from = pc;
    if (!from || target.team === 'party' || target.id === from.id) return;
    if (cover.cached(stateVersion, from.id, target.id)) return;
    const version = stateVersion;
    hoverTimer = setTimeout(() => {
      cover.lookup(version, from.id, target.id, (a, b) => getTactics(campaignId, a, b)).then((found) => {
        if (found && tip?.targetId === target.id) tip = { ...tip, lines: linesFor(target) };
      });
    }, HOVER_MS);
  }

  /** The cell under the pointer, or null off the grid. */
  function cellAt(event: MouseEvent): { x: number; y: number } | null {
    const rect = host?.getBoundingClientRect();
    if (!rect) return null;
    const x = Math.floor((event.clientX - rect.left - GUTTER) / cell);
    const y = Math.floor((event.clientY - rect.top - GUTTER) / cell);
    return x < 0 || y < 0 || x >= battle.map.w || y >= battle.map.h ? null : { x, y };
  }

  /** A click acts only on the player's turn in a fight the window runs; the keys reach the same moves without a mouse. */
  function onClick(event: MouseEvent): void {
    const at = cellAt(event);
    if (at && turn?.canAct) turn.clickCell(at);
  }

  /** Mouse only, as agreed: the same facts are already on the cards and in the log for everyone else. */
  function onMove(event: MouseEvent): void {
    const rect = host?.getBoundingClientRect();
    if (!rect) return;
    const at = cellAt(event);
    turn?.hoverCell(at);
    if (!at) {
      tip = null;
      clearTimeout(hoverTimer);
      return;
    }
    const cx = at.x;
    const cy = at.y;
    const featureIndex = featureAt(battle.map.features, at);
    const note = featureIndex >= 0 ? notes[featureIndex] : null;
    const who = occupant(cx, cy);
    const marker = who ? null : markerAt(battle, at);
    // The tip hangs off the cell in viewport coordinates: the column would otherwise clip it.
    const left = rect.left + GUTTER + cx * cell;
    const top = rect.top + GUTTER + cy * cell;
    tip = {
      anchor: { left, right: left + cell, top, bottom: top + cell },
      coords: `${cx},${cy}`,
      terrain: terrainWord(battle.map.rows[cy]?.[cx] ?? '.'),
      feature: note ? `${note.name} — ${note.text}` : null,
      who: who ? who.name : null,
      marker: marker !== null,
      targetId: who?.id ?? null,
      lines: who ? linesFor(who) : [],
      plan: turn ? turn.linesAt(at) : [],
    };
    if (who) requestCover(who);
    else clearTimeout(hoverTimer);
  }

  onMount(() => {
    if (!host) return;
    openedAt = Date.now();
    stage = new Stage({ container: host, width: 1, height: 1 });
    axisLayer = new Layer({ listening: false });
    terrainLayer = new Layer({ listening: false, x: GUTTER, y: GUTTER });
    tokenLayer = new Layer({ listening: false, x: GUTTER, y: GUTTER });
    fxLayer = new Layer({ listening: false, x: GUTTER, y: GUTTER });
    planLayer = new Layer({ listening: false, x: GUTTER, y: GUTTER });
    stage.add(axisLayer, terrainLayer, planLayer, tokenLayer, fxLayer);

    const resize = new ResizeObserver(([entry]) => (width = entry?.contentRect.width ?? 0));
    resize.observe(host);
    const themes = new MutationObserver(() => (theme += 1));
    themes.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });

    return () => {
      resize.disconnect();
      themes.disconnect();
      clearTimeout(hoverTimer);
      tokens.clear();
      markerTokens.clear();
      stage?.destroy();
      stage = null;
    };
  });

  $effect(() => {
    void theme;
    void battle;
    void log;
    if (!stage || width === 0) return;
    const colours = palette();
    stage.size({ width: GUTTER + cell * battle.map.w, height: GUTTER + cell * battle.map.h });
    drawAxis(colours);
    drawTerrain(colours);
    syncTokens(colours);
    syncMarkers(colours);
    drawAttack(colours);
  });

  /** The previews redraw on their own layer, so a hover never repaints the terrain. */
  $effect(() => {
    void theme;
    void battle;
    const plan = turn?.movePlan ?? null;
    const cursor = turn?.moveMode ? turn.cursor : null;
    const targetId = turn?.armed !== null ? (turn?.targetId ?? null) : null;
    const aim = turn?.aim ?? null;
    const open = turn?.picker ?? null;
    const pick =
      open && !open.quick
        ? { field: turn!.pickField, picks: open.picks, keyed: open.keyed, cursor: open.cursor, hover: turn!.pickHover }
        : null;
    if (!stage || width === 0) return;
    drawPlan(palette(), plan, cursor, targetId, aim, pick);
  });

  /** While a picker aims at creatures, the ones it cannot take fade back. */
  $effect(() => {
    void theme;
    void battle;
    void log;
    const field = turn?.pickField ?? null;
    const allowed = field && field.kind !== 'point' ? new Set(field.candidates) : null;
    if (!stage || width === 0) return;
    for (const [id, group] of tokens) {
      const who = battle.combatants.find((c) => c.id === id);
      const base = who && !who.alive ? 0.4 : 1;
      group.opacity(allowed && !allowed.has(id) ? base * 0.35 : base);
    }
    tokenLayer?.batchDraw();
  });

  /** The tooltip follows the previews as their answers arrive. */
  $effect(() => {
    void turn?.movePlan;
    void turn?.aim;
    const shown = untrack(() => tip);
    if (!shown || !turn) return;
    const [x, y] = shown.coords.split(',').map(Number);
    untrack(() => (tip = { ...shown, plan: turn.linesAt({ x: x ?? 0, y: y ?? 0 }) }));
  });
</script>

<section>
  <h2 class="section-title">{words.title}</h2>
  <div
    class="frame"
    class:acting
    onmousemove={onMove}
    onclick={onClick}
    onmouseleave={() => {
      tip = null;
      clearTimeout(hoverTimer);
      turn?.hoverCell(null);
    }}
    role="presentation"
  >
    <div class="map" bind:this={host}></div>
    {#if tip}
      <div
        class="tip"
        class:placed
        bind:this={tipEl}
        style="left: {tipAt.left}px; top: {tipAt.top}px"
      >
        {#if tip.marker}<span class="who">{strings.battle.unseen.tooltip}</span>{/if}
        <span class="label">{tip.coords} · {tip.terrain}</span>
        {#if tip.feature}<span class="muted">{tip.feature}</span>{/if}
        {#if tip.who}
          <span class="who">{tip.who}</span>
          {#each tip.lines as line, i (i)}<span class="muted">{line}</span>{/each}
        {/if}
        {#each tip.plan as line, i (i)}<span class="plan">{line}</span>{/each}
      </div>
    {/if}
  </div>

  <ul class="key label">
    {#each LEGEND_ITEMS as item (item.key)}
      <li><span class="sw {item.key}" aria-hidden="true"></span>{item.text}</li>
    {/each}
  </ul>

  {#if notes.length > 0}
    <ul class="features">
      {#each notes as note (note.index)}
        <li>
          <span class="pin num" aria-hidden="true">{note.index}</span>
          <span class="fname">{note.name}</span>
          <span class="muted">— {note.text}</span>
        </li>
      {/each}
    </ul>
  {/if}
  <p class="foot label">{turn ? `${words.foot} · ${words.footWindow}` : words.foot}</p>
</section>

<style>
  .frame {
    position: relative;
  }

  .frame.acting .map {
    cursor: pointer;
  }

  .map {
    width: 100%;
    overflow: hidden;
    border: 1px solid var(--rule);
    background: var(--surface);
  }

  .tip {
    position: fixed;
    z-index: 20;
    /* Hidden for the frame between rendering and being measured, so it never flashes at 0,0. */
    visibility: hidden;
    display: grid;
    gap: 0.1rem;
    max-width: 16rem;
    padding: 0.3rem 0.45rem;
    font-size: var(--t-12);
    background: var(--surface-raised);
    border: 1px solid var(--rule);
    border-left: 3px solid var(--accent);
    pointer-events: none;
  }

  .tip.placed {
    visibility: visible;
  }

  .tip .plan {
    color: var(--ink);
    font-weight: 500;
  }

  .tip .who {
    font-family: var(--font-mono);
    color: var(--ink);
  }

  .key {
    display: flex;
    flex-wrap: wrap;
    gap: 0.15rem 0.8rem;
    list-style: none;
    margin: 0.4rem 0 0;
    padding: 0;
    text-transform: none;
    letter-spacing: 0;
  }

  .key li {
    display: flex;
    align-items: center;
    gap: 0.3rem;
  }

  .sw {
    position: relative;
    flex: none;
    width: 0.8rem;
    height: 0.8rem;
    background-color: var(--surface);
    border: 1px solid var(--rule);
  }

  .key :global(.difficult) {
    background-image: radial-gradient(var(--ink-faint) 0.9px, transparent 1px);
    background-size: 4px 4px;
    background-position: 1px 1px;
  }

  .key :global(.blocked) {
    background-color: var(--rule);
    background-image: repeating-linear-gradient(
      45deg,
      transparent 0 2px,
      var(--ink-faint) 2px 2.5px
    );
    border-color: var(--ink-faint);
  }

  .key :global(.reach) {
    background-color: var(--accent-soft);
    border-color: var(--accent);
  }

  .key :global(.party) {
    border: 2px solid var(--info);
    border-radius: 50%;
  }

  .key :global(.enemy) {
    border: 2px solid var(--bad);
  }

  .key :global(.active) {
    border: 2px solid var(--accent);
    border-radius: 50%;
  }

  .key :global(.down) {
    border: 2px solid var(--ink-faint);
    border-radius: 50%;
    opacity: 0.5;
  }

  .key :global(.attack) {
    background-image: linear-gradient(
      45deg,
      transparent 0 44%,
      var(--accent) 44% 56%,
      transparent 56% 100%
    );
  }

  .key :global(.down)::after {
    content: '';
    position: absolute;
    left: -2px;
    right: -2px;
    top: 50%;
    border-top: 1px solid var(--ink);
    transform: rotate(-45deg);
  }

  .features {
    list-style: none;
    margin: 0.35rem 0 0;
    padding: 0;
    font-size: var(--t-13);
  }

  .features li {
    display: flex;
    align-items: baseline;
    gap: 0.35rem;
    padding: 0.1rem 0;
  }

  .pin {
    flex: none;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 1.05rem;
    height: 1.05rem;
    font-size: var(--t-12);
    color: var(--ground);
    background: var(--accent);
    border-radius: 50%;
  }

  .fname {
    font-weight: 500;
  }

  .foot {
    margin: 0.35rem 0 0;
    text-transform: none;
    letter-spacing: 0;
  }
</style>
