// Harness v0's checks that need no fight to run: what the player must not see, the shape of the window's replies, and sums.
/* eslint-disable @typescript-eslint/no-explicit-any */

/** Payload keys that hold the AC or DC a roll was made against (the engine's own list in src/combat/log-view.ts). */
const TARGET_KEYS = new Set(['dc', 'save_dc', 'escape_dc', 'next_dc', 'target_ac', 'effective_ac']);

/** Ways a sentence names the number a roll had to reach. */
const TARGET_TEXT: RegExp[] = [/ (?:vs|against) (?:AC|DC) \d+/, /\bDC \d+/, /\bneeds? (?:an? )?\d+\b/i, /\bto beat \d+\b/i];

/** Every dm_note anywhere in a value, by path. */
export function dmNotes(value: unknown, where: string, out: string[] = []): string[] {
  if (Array.isArray(value)) value.forEach((one, i) => dmNotes(one, `${where}[${i}]`, out));
  else if (value && typeof value === 'object') {
    for (const [key, inner] of Object.entries(value)) {
      if (key === 'dm_note') out.push(`${where}.dm_note`);
      else dmNotes(inner, `${where}.${key}`, out);
    }
  }
  return out;
}

/** Every AC or DC number in roll-bearing data (log lines, roll rows, cards), by path, for a table that hides them. */
export function targetNumbers(value: unknown, where: string, out: string[] = []): string[] {
  if (typeof value === 'string') {
    const hit = TARGET_TEXT.find((pattern) => pattern.test(value));
    if (hit) out.push(`${where}: "${value.slice(0, 160)}"`);
  } else if (Array.isArray(value)) {
    value.forEach((one, i) => targetNumbers(one, `${where}[${i}]`, out));
  } else if (value && typeof value === 'object') {
    for (const [key, inner] of Object.entries(value)) {
      if (TARGET_KEYS.has(key) && typeof inner === 'number') out.push(`${where}.${key} = ${inner}`);
      else targetNumbers(inner, `${where}.${key}`, out);
    }
  }
  return out;
}

/** What a battle state shows that a table hiding numbers must not: a foe's AC, an effect's save DC, a number in its log. */
export function stateLeaks(state: any, where: string, hidden: boolean): string[] {
  const out: string[] = [];
  if (!state || typeof state !== 'object') return out;
  out.push(...dmNotes(state, where));
  if (!hidden) return out;
  for (const c of state.combatants ?? []) {
    if (c.team !== 'party' && c.ac !== null && c.ac !== undefined) out.push(`${where}.combatants[${c.name}].ac = ${c.ac}`);
  }
  targetNumbers(state.effects ?? [], `${where}.effects`, out);
  targetNumbers(state.log_tail ?? [], `${where}.log_tail`, out);
  return out;
}

type Shape = Record<string, 'number' | 'string' | 'boolean' | 'object' | 'array' | 'nullable-object' | 'nullable-number'>;

/** The keys a reply must carry for the harness (and the window) to read it; a missing one is a changed route. */
export function shapeErrors(value: unknown, shape: Shape, where: string): string[] {
  if (!value || typeof value !== 'object') return [`${where} is not an object`];
  const out: string[] = [];
  for (const [key, kind] of Object.entries(shape)) {
    const inner = (value as Record<string, unknown>)[key];
    const ok =
      kind === 'array'
        ? Array.isArray(inner)
        : kind === 'nullable-object'
          ? inner === null || (typeof inner === 'object' && !Array.isArray(inner))
          : kind === 'nullable-number'
            ? inner === null || typeof inner === 'number'
            : kind === 'object'
              ? !!inner && typeof inner === 'object' && !Array.isArray(inner)
              : typeof inner === kind;
    if (!ok) out.push(`${where}.${key} is not ${kind}`);
  }
  return out;
}

export const SHAPES = {
  state: { encounter: 'object', map: 'object', round: 'number', combatants: 'array', active: 'nullable-object', legal_actions: 'array', effects: 'array' },
  combatant: { id: 'number', name: 'string', team: 'string', kind: 'string', x: 'number', y: 'number', hp_current: 'number', hp_max: 'number', alive: 'boolean', footprint: 'number', movement_left: 'number' },
  actReply: { action: 'string', log: 'array', state: 'object' },
  movePreview: { reachable: 'boolean', path: 'array', cost_ft: 'number', provokes: 'array' },
  aimPreview: { can_attack: 'boolean', distance_ft: 'number', range: 'string', advantage: 'string', reasons: 'array' },
  launch: { campaign_id: 'number', skirmish: 'object' },
  skirmish: { id: 'number', campaign_id: 'number', scenario: 'string', seed: 'number', state: 'string', record: 'nullable-object' },
  record: { outcome: 'string', rounds: 'number', combatants: 'array', dropped: 'array' },
  rollCard: { id: 'number', expr: 'string', purpose: 'string', resolved_at: 'nullable-object' },
  reactionCard: { id: 'number', reactor_id: 'number', options: 'array' },
} satisfies Record<string, Shape>;

/** A preview's why_not is a string or null; the shape table cannot say "nullable string", so it is checked here. */
export function whyNotOk(value: any): boolean {
  return value === null || typeof value === 'string';
}

export interface Totals {
  damage_dealt: number;
  damage_taken: number;
  healed: number;
}

/**
 * Damage dealt and taken and healing per combatant, summed from the fight log the player reads, the lines an
 * undo took back left out; the log's own words for what happened, so the record can be checked against it.
 */
export function logTotals(log: any[]): Map<number, Totals> {
  const reverted: Array<[number, number]> = log
    .filter((e) => e.kind === 'undo' && e.payload?.reverted_log_ids)
    .map((e) => [Number(e.payload.reverted_log_ids.from), Number(e.payload.reverted_log_ids.to)]);
  const undone = (id: number): boolean => reverted.some(([from, to]) => id >= from && id <= to);
  const totals = new Map<number, Totals>();
  const of = (id: number): Totals => {
    const known = totals.get(id) ?? { damage_dealt: 0, damage_taken: 0, healed: 0 };
    totals.set(id, known);
    return known;
  };
  for (const entry of log) {
    if (undone(entry.id)) continue;
    const payload = entry.payload ?? null;
    const applied = entry.kind === 'effect_tick' ? payload?.result?.applied : payload?.applied;
    if ((entry.kind === 'damage' || entry.kind === 'effect_tick') && applied) {
      if (entry.target_id) of(entry.target_id).damage_taken += applied;
      if (entry.actor_id) of(entry.actor_id).damage_dealt += applied;
    }
    if (entry.kind === 'heal' && payload?.amount && entry.target_id) of(entry.target_id).healed += payload.amount;
  }
  return totals;
}

/** Every roll-like object (an expression with dice and a total) in a log payload: the dice that line says were rolled. */
export function rollsIn(value: unknown, out: Array<{ expr: string; total: number }> = []): Array<{ expr: string; total: number }> {
  if (Array.isArray(value)) value.forEach((one) => rollsIn(one, out));
  else if (value && typeof value === 'object') {
    const v = value as Record<string, unknown>;
    if (typeof v.expr === 'string' && typeof v.total === 'number' && /\d*d\d+/.test(v.expr)) out.push({ expr: v.expr, total: v.total });
    else for (const inner of Object.values(v)) rollsIn(inner, out);
  }
  return out;
}

/** A dice expression without the engine's trailing note ("1d20+5 (player roll)") or spaces, for matching a log line to a dice-log row. */
export const exprBase = (expr: string): string =>
  expr
    .replace(/\s*\(.*\)\s*$/, '')
    .replace(/\s+/g, '')
    // A line names the d20 test; its row names the pool Advantage or Disadvantage rolled for it.
    .replace(/^\d+d20k[hl]1/i, '1d20');

/** Nearest-rank percentile of a sorted list. */
export function percentile(sorted: number[], p: number): number {
  if (sorted.length === 0) return 0;
  return sorted[Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1))]!;
}

export interface Spread {
  n: number;
  min: number;
  median: number;
  max: number;
}

export function spread(values: number[]): Spread {
  const sorted = [...values].sort((a, b) => a - b);
  return { n: sorted.length, min: sorted[0] ?? 0, median: percentile(sorted, 50), max: sorted.at(-1) ?? 0 };
}

export interface Timing {
  n: number;
  median_ms: number;
  p95_ms: number;
  max_ms: number;
}

export function timingOf(values: number[]): Timing {
  const sorted = [...values].sort((a, b) => a - b);
  const round = (ms: number): number => Math.round(ms * 10) / 10;
  return { n: sorted.length, median_ms: round(percentile(sorted, 50)), p95_ms: round(percentile(sorted, 95)), max_ms: round(sorted.at(-1) ?? 0) };
}

/** A refusal's sentence with its numbers and quoted names folded, so the same reason counts as one. */
export const reasonOf = (message: unknown): string =>
  String(message ?? 'no message')
    .replace(/\d+/g, '#')
    .slice(0, 160);
