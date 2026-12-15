// What a legal action needs from the player, as the engine's `needs` says: which fields show, what is still missing,
// and the act body the picks build. The window judges nothing here; it reads the engine's lists and sends the picks.

/** One value an act-body field takes; null leaves the field out of the body. */
export type NeedValue = string | number | boolean | null | string[] | Record<string, unknown>;

/** One pick in a choice, in words the player reads. */
export interface NeedOption {
  value: NeedValue;
  label: string;
  detail?: string;
  /** The most creatures the action reaches with this pick: it replaces the creatures field's max. */
  max_targets?: number;
  /** The creature field's candidates with this pick, where they differ from the field's own. */
  candidates?: number[];
}

export interface NeedArea {
  shape: 'sphere' | 'cone' | 'line' | 'cube';
  size_ft: number;
  origin: 'point' | 'self';
}

interface FieldBase {
  /** The act body's field name, exactly as the engine takes it. */
  field: string;
  label: string;
  required: boolean;
  /** Offered only once the named field holds this value. */
  with?: { field: string; value: NeedValue };
  /** Merged into the body when this field is filled. */
  sets?: Record<string, NeedValue>;
}

export type NeedField =
  | (FieldBase & { kind: 'creature'; candidates: number[] })
  | (FieldBase & { kind: 'creatures'; min: number; max: number; candidates: number[] })
  | (FieldBase & { kind: 'point'; range_ft: number | null; area: NeedArea | null; in_range: number[] })
  | (FieldBase & { kind: 'choice'; multiple: number | null; options: NeedOption[] })
  | (FieldBase & { kind: 'number'; min: number; max: number })
  | (FieldBase & { kind: 'toggle'; value: NeedValue })
  | (FieldBase & { kind: 'text'; placeholder: string });

export interface ActionNeeds {
  kind: 'attack' | 'use' | 'move' | 'none';
  fixed: Record<string, NeedValue>;
  fields: NeedField[];
  /** Why the engine would refuse it right now, in the player's words. */
  unavailable?: string;
  /** Why the engine cannot describe its inputs; the action stays listed as text. */
  gap?: string;
}

export interface Cell {
  x: number;
  y: number;
}

/** What the player has picked for one field; a choice keeps the indices of its options. */
export type Pick =
  | { kind: 'creature'; id: number }
  | { kind: 'creatures'; ids: number[] }
  | { kind: 'point'; at: Cell }
  | { kind: 'choice'; options: number[] }
  | { kind: 'number'; value: number }
  | { kind: 'toggle'; on: boolean }
  | { kind: 'text'; value: string };

export type Picks = Readonly<Record<string, Pick>>;

export type MapField = Extract<NeedField, { kind: 'creature' | 'creatures' | 'point' }>;

// --- reading one field ---------------------------------------------------------------

function sameValue(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (Array.isArray(a) && Array.isArray(b)) return a.length === b.length && a.every((one, i) => sameValue(one, b[i]));
  if (a && b && typeof a === 'object' && typeof b === 'object' && !Array.isArray(a) && !Array.isArray(b)) {
    const ka = Object.keys(a).sort();
    const kb = Object.keys(b).sort();
    return sameValue(ka, kb) && ka.every((key) => sameValue((a as Record<string, unknown>)[key], (b as Record<string, unknown>)[key]));
  }
  return false;
}

/** A field's state from its pick: filled or not, and the value it sends (undefined leaves it out of the body). */
interface Reading {
  filled: boolean;
  value?: unknown;
}

function read(field: NeedField, pick: Pick | undefined): Reading {
  const empty: Reading = { filled: false };
  if (!pick || pick.kind !== field.kind) return empty;
  switch (field.kind) {
    case 'creature': {
      const id = (pick as { id: number }).id;
      return field.candidates.includes(id) ? { filled: true, value: id } : empty;
    }
    case 'creatures': {
      const ids = (pick as { ids: number[] }).ids.filter((id) => field.candidates.includes(id));
      return ids.length >= Math.max(1, field.min) && ids.length <= field.max ? { filled: true, value: ids } : empty;
    }
    case 'point': {
      const at = (pick as { at: Cell }).at;
      return { filled: true, value: { x: at.x, y: at.y } };
    }
    case 'choice': {
      const chosen = (pick as { options: number[] }).options.filter((i) => i >= 0 && i < field.options.length);
      if (chosen.length === 0 || chosen.length > (field.multiple ?? 1)) return empty;
      if (field.multiple === null) {
        const value = field.options[chosen[0]!]!.value;
        return value === null ? { filled: true } : { filled: true, value };
      }
      const values = chosen.map((i) => field.options[i]!.value).filter((value) => value !== null);
      return values.length > 0 ? { filled: true, value: values } : { filled: true };
    }
    case 'number': {
      const value = (pick as { value: number }).value;
      return Number.isInteger(value) && value >= field.min && value <= field.max ? { filled: true, value } : empty;
    }
    case 'toggle':
      if (!(pick as { on: boolean }).on) return empty;
      return field.value === null ? { filled: true } : { filled: true, value: field.value };
    case 'text': {
      const value = (pick as { value: string }).value.trim();
      return value ? { filled: true, value } : empty;
    }
  }
}

/** The field a picked option's candidates and reach apply to: the first creature field offered on its own. */
function mainTarget(needs: ActionNeeds): NeedField | null {
  return needs.fields.find((f) => (f.kind === 'creature' || f.kind === 'creatures') && !f.with) ?? null;
}

/** Fields being widened right now, so a `with` that loops back to its own target cannot recurse forever. */
const widening = new Set<NeedField>();

/** The field as it stands with the picks: a picked option's candidates and max_targets replace the main target's own. */
export function effectiveField(needs: ActionNeeds, picks: Picks, field: NeedField): NeedField {
  if ((field.kind !== 'creature' && field.kind !== 'creatures') || mainTarget(needs) !== field || widening.has(field)) return field;
  widening.add(field);
  try {
    return widened(needs, picks, field);
  } finally {
    widening.delete(field);
  }
}

function widened(needs: ActionNeeds, picks: Picks, field: Extract<NeedField, { kind: 'creature' | 'creatures' }>): NeedField {
  let candidates = field.candidates;
  let max = field.kind === 'creatures' ? field.max : 1;
  for (const choice of needs.fields) {
    if (choice.kind !== 'choice' || !shows(needs, picks, choice)) continue;
    const pick = picks[choice.field];
    if (!pick || pick.kind !== 'choice') continue;
    for (const index of pick.options) {
      const option = choice.options[index];
      if (option?.candidates) candidates = option.candidates;
      if (option?.max_targets !== undefined) max = option.max_targets;
    }
  }
  if (field.kind === 'creature') return candidates === field.candidates ? field : { ...field, candidates };
  return { ...field, candidates, max, min: Math.min(field.min, max) };
}

/** Whether the named field, showing, holds this value now (or, for a list, has it among its values). */
function holds(needs: ActionNeeds, picks: Picks, name: string, wanted: NeedValue, depth: number): boolean {
  const field = needs.fields.find((f) => f.field === name);
  if (!field || depth > needs.fields.length || !shows(needs, picks, field, depth + 1)) return false;
  const now = read(effectiveField(needs, picks, field), picks[name]);
  if (!now.filled) return false;
  return Array.isArray(now.value) && !Array.isArray(wanted) ? now.value.some((one) => sameValue(one, wanted)) : sameValue(now.value, wanted);
}

function shows(needs: ActionNeeds, picks: Picks, field: NeedField, depth = 0): boolean {
  return !field.with || holds(needs, picks, field.with.field, field.with.value, depth);
}

// --- the picker's state ------------------------------------------------------------------

/** The fields offered now, in the engine's order; a `with` field appears once its field holds the value. */
export function showingFields(needs: ActionNeeds, picks: Picks): NeedField[] {
  return needs.fields.filter((field) => shows(needs, picks, field)).map((field) => effectiveField(needs, picks, field));
}

/** Whether one showing field is filled by its pick. */
export function isFilled(field: NeedField, picks: Picks): boolean {
  return read(field, picks[field.field]).filled;
}

/** The fields still needed before it can be sent: showing, required and not filled. */
export function missingFields(needs: ActionNeeds, picks: Picks, skip: readonly string[] = []): NeedField[] {
  return showingFields(needs, picks).filter((field) => field.required && !skip.includes(field.field) && !isFilled(field, picks));
}

/** "Do it" is on exactly when the engine would take it now and every required showing field is filled. */
export function canSend(needs: ActionNeeds, picks: Picks): boolean {
  if (needs.unavailable || needs.gap || (needs.kind !== 'attack' && needs.kind !== 'use')) return false;
  return missingFields(needs, picks).length === 0;
}

/** Picks kept only where they still count: hidden fields lose theirs, creatures no longer offered drop, lists are cut to their limit. */
export function settle(needs: ActionNeeds, picks: Picks): Picks {
  let current: Record<string, Pick> = { ...picks };
  for (let pass = 0; pass <= needs.fields.length; pass += 1) {
    const next: Record<string, Pick> = {};
    const visible = new Set(showingFields(needs, current).map((f) => f.field));
    for (const raw of needs.fields) {
      const pick = current[raw.field];
      if (!pick || pick.kind !== raw.kind || !visible.has(raw.field)) continue;
      const field = effectiveField(needs, current, raw);
      if (field.kind === 'creature' && pick.kind === 'creature') {
        if (field.candidates.includes(pick.id)) next[raw.field] = pick;
      } else if (field.kind === 'creatures' && pick.kind === 'creatures') {
        const ids = pick.ids.filter((id) => field.candidates.includes(id)).slice(0, field.max);
        if (ids.length > 0) next[raw.field] = { kind: 'creatures', ids };
      } else if (field.kind === 'choice' && pick.kind === 'choice') {
        const options = pick.options.filter((i) => i >= 0 && i < field.options.length).slice(0, field.multiple ?? 1);
        if (options.length > 0) next[raw.field] = { kind: 'choice', options };
      } else {
        next[raw.field] = pick;
      }
    }
    const stable = sameValue(next, current);
    current = next;
    if (stable) break;
  }
  return current;
}

/** The act body: kind, actor, the fixed fields as given, then each filled showing field under its own name with what it sets. */
export function buildBody(needs: ActionNeeds, actorId: number, picks: Picks): Record<string, unknown> {
  const body: Record<string, unknown> = { kind: needs.kind, actor_id: actorId };
  for (const [name, value] of Object.entries(needs.fixed)) if (value !== null) body[name] = value;
  for (const field of showingFields(needs, picks)) {
    const now = read(field, picks[field.field]);
    if (!now.filled) continue;
    if (now.value !== undefined) body[field.field] = now.value;
    for (const [name, value] of Object.entries(field.sets ?? {})) {
      if (value === null) delete body[name];
      else body[name] = value;
    }
  }
  return body;
}

// --- picking -----------------------------------------------------------------------------

/** One creature clicked or keyed: a single field takes it (again clears it), a list adds or drops it up to its max. */
export function pickCreature(needs: ActionNeeds, picks: Picks, name: string, id: number): Picks {
  const raw = needs.fields.find((f) => f.field === name);
  if (!raw) return picks;
  const field = effectiveField(needs, picks, raw);
  if ((field.kind !== 'creature' && field.kind !== 'creatures') || !field.candidates.includes(id)) return picks;
  const next: Record<string, Pick> = { ...picks };
  const pick = picks[name];
  if (field.kind === 'creature') {
    if (pick?.kind === 'creature' && pick.id === id) delete next[name];
    else next[name] = { kind: 'creature', id };
  } else {
    const ids = pick?.kind === 'creatures' ? pick.ids : [];
    if (ids.includes(id)) next[name] = { kind: 'creatures', ids: ids.filter((one) => one !== id) };
    else if (ids.length < field.max) next[name] = { kind: 'creatures', ids: [...ids, id] };
    else if (field.max === 1) next[name] = { kind: 'creatures', ids: [id] };
    else return picks;
  }
  return settle(needs, next);
}

/** One option pressed: a single choice takes it (again clears it), a multiple one adds or drops it up to its limit. */
export function pickOption(needs: ActionNeeds, picks: Picks, name: string, index: number): Picks {
  const field = needs.fields.find((f) => f.field === name);
  if (!field || field.kind !== 'choice' || index < 0 || index >= field.options.length) return picks;
  const next: Record<string, Pick> = { ...picks };
  const now = picks[name]?.kind === 'choice' ? (picks[name] as { options: number[] }).options : [];
  if (field.multiple === null) {
    if (now.includes(index)) delete next[name];
    else next[name] = { kind: 'choice', options: [index] };
  } else if (now.includes(index)) {
    next[name] = { kind: 'choice', options: now.filter((one) => one !== index) };
  } else if (now.length < field.multiple) {
    next[name] = { kind: 'choice', options: [...now, index] };
  } else {
    return picks;
  }
  return settle(needs, next);
}

/** Any other field set straight: a cell, a number, a switch or a typed line; null clears it. */
export function setPick(needs: ActionNeeds, picks: Picks, name: string, pick: Pick | null): Picks {
  const next: Record<string, Pick> = { ...picks };
  if (pick === null) delete next[name];
  else next[name] = pick;
  return settle(needs, next);
}

/** Whether this option of a choice is picked. */
export function optionPicked(picks: Picks, name: string, index: number): boolean {
  const pick = picks[name];
  return pick?.kind === 'choice' && pick.options.includes(index);
}

/** The creatures picked for a creature field, in pick order. */
export function pickedCreatures(picks: Picks, name: string): number[] {
  const pick = picks[name];
  return pick?.kind === 'creature' ? [pick.id] : pick?.kind === 'creatures' ? pick.ids : [];
}

const isMapField = (field: NeedField): field is MapField => field.kind === 'creature' || field.kind === 'creatures' || field.kind === 'point';

/** The field a map click or Tab fills: the one the player aimed with if it shows, else the first required map field still empty. */
export function activeMapField(needs: ActionNeeds, picks: Picks, aimed: string | null = null, skip: readonly string[] = []): MapField | null {
  const showing = showingFields(needs, picks).filter(isMapField).filter((field) => !skip.includes(field.field));
  const chosen = aimed === null ? undefined : showing.find((field) => field.field === aimed);
  return chosen ?? showing.find((field) => field.required && !isFilled(field, picks)) ?? null;
}

/** The creatures a map field rings: its candidates, or the creatures standing on a usable point. */
export function mapCandidates(field: MapField): number[] {
  return field.kind === 'point' ? field.in_range : field.candidates;
}

// --- where each legal action goes ------------------------------------------------------------

/** A turn-bar group; the window decides only how to lay the engine's list out. */
export type GroupKey = 'attack' | 'spell' | 'feature' | 'bonus' | 'standard';

/** Where one legal action goes: a button in a group, the map, or the "What can I do" list. */
export type Place = { kind: 'button'; group: GroupKey } | { kind: 'map' } | { kind: 'listed' };

/** Read off the legal action's id and its `needs` alone; `bonus` is a label the server writes for a Bonus Action feature. */
export function placeOf(id: string, label: string, needs: ActionNeeds | undefined): Place {
  if (id === 'move' || needs?.kind === 'move') return { kind: 'map' };
  if (!needs) return { kind: 'listed' };
  if (needs.gap || needs.kind === 'none') return { kind: 'listed' };
  if (id.startsWith('attack:')) return { kind: 'button', group: 'attack' };
  if (id.startsWith('cast:')) return { kind: 'button', group: 'spell' };
  if (id.startsWith('bonus:') || (id.startsWith('feature:') && label.startsWith('Bonus action:'))) return { kind: 'button', group: 'bonus' };
  if (id.startsWith('feature:') || id.startsWith('action:')) return { kind: 'button', group: 'feature' };
  return { kind: 'button', group: 'standard' };
}

/** The required creature field an armed attack fills by its quick path, a click on a foe. */
export function quickTarget(needs: ActionNeeds): string | null {
  return needs.fields.find((f) => f.kind === 'creature' && f.required && !f.with)?.field ?? null;
}
