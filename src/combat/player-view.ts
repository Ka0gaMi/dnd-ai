// The player's copy of a fight: which creatures it carries, the unseen marker, the masked turn and the log's words.
import type { GameEvent } from '../core/bus.js';
import type { Db } from '../db/connection.js';
import { scrub } from './log-view.js';
import { perceives } from './perception.js';
import {
  activeEncounter,
  listCombatants,
  type BattleState,
  type Combatant,
  type CombatantView,
  type CombatFlags,
  type CombatLogEntry,
  type UnseenMarker,
} from './state.js';

/** What the player's copy calls a creature the party cannot perceive. */
export const UNSEEN_NAME = 'Something unseen';

/** The same words inside a sentence. */
export const UNSEEN_WORDS = 'something unseen';

/** The payload key a log line stores the ids the party could not perceive under, when it was written. */
export const UNSEEN_KEY = 'party_unseen';

/** What the party cannot perceive: every such creature, and the Invisible foes among them that have not hidden. */
export interface PartySight {
  unseen: Set<number>;
  /** Carried as an unseen marker: its cell and its side, nothing else. */
  marked: Set<number>;
}

const NOBODY: PartySight = { unseen: new Set(), marked: new Set() };

/**
 * The one judgement every player copy uses: a creature is in it when a living party member the player plays
 * perceives it. With none living, the fallen party's members judge, so the closing board reads the same.
 */
export function partySight(combatants: Combatant[]): PartySight {
  const players = combatants.filter((c) => c.team === 'party' && c.kind !== 'monster');
  const living = players.filter((c) => c.alive);
  const viewers = living.length > 0 ? living : players;
  if (viewers.length === 0) return NOBODY;
  const unseen = new Set<number>();
  const marked = new Set<number>();
  for (const other of combatants) {
    if (viewers.some((viewer) => perceives(viewer, other))) continue;
    unseen.add(other.id);
    // An Invisible foe that has not hidden gives its place away by sound.
    if (other.alive && other.visible && other.team !== 'party' && !other.flags.hidden && other.conditions.includes('invisible')) {
      marked.add(other.id);
    }
  }
  return { unseen, marked };
}

/** Whether an id is a creature the player's copy leaves out altogether: unseen and not carried as a marker. */
export const absentFrom = (sight: PartySight, id: number): boolean => sight.unseen.has(id) && !sight.marked.has(id);

/** The name the player may read for a combatant: its own, or "Something unseen" ("something unseen" mid-sentence). */
export function playerName(sight: PartySight, c: { id: number; name: string }, midSentence = false): string {
  if (!sight.unseen.has(c.id)) return c.name;
  return midSentence ? UNSEEN_WORDS : UNSEEN_NAME;
}

/** The campaign's active fight as the party sees it, with its combatants. */
export function sightNow(db: Db, campaignId: number): { sight: PartySight; combatants: Combatant[] } {
  const encounter = activeEncounter(db, campaignId);
  if (!encounter) return { sight: NOBODY, combatants: [] };
  const combatants = listCombatants(db, encounter.id);
  return { sight: partySight(combatants), combatants };
}

/** A log payload with the ids the party cannot perceive right now stored on it; unchanged when there are none. */
export function stampUnseen(payload: unknown, combatants: Combatant[]): unknown {
  const { unseen } = partySight(combatants);
  if (unseen.size === 0) return payload;
  if (payload === undefined || payload === null) return { [UNSEEN_KEY]: [...unseen] };
  if (typeof payload !== 'object' || Array.isArray(payload)) return payload;
  return { ...(payload as Record<string, unknown>), [UNSEEN_KEY]: [...unseen] };
}

// --- the battle state ------------------------------------------------------------------

/**
 * Keys, at any depth, whose value is a combatant id or a list of them: read from every log payload, every
 * CombatFlags key, the act and preview replies, reaction cards and the window's action fields.
 */
export const ID_KEYS = new Set([
  'actor_id',
  'target_id',
  'target_ids',
  'targets',
  'source_id',
  'attacker_id',
  'reactor_id',
  'trigger_id',
  'mover_id',
  'combatant_id',
  'holder_id',
  'ally_id',
  'ally_target_id',
  'prey_target_id',
  'cleave_from',
  'cleave_targets',
  'grappler_id',
  'grappled_by',
  'grappling',
  'paused_for',
  'opportunity_attacks',
  'opportunity_against',
  'opportunity_barred_against',
  'multiattack_defense_from',
  'concentration_of',
  'hidden_from',
  'frightened_of',
  'charmed_by',
  'against_id',
  'by_id',
  'until_start_of',
  'monk_id',
  'surprised_ids',
  'sapped_by',
  'slowed_by',
  'vex_against',
  'sculpt',
  'careful_targets',
  'twin_target',
  'heighten_target',
]);

/** Keys whose value is a combatant object (its id with a name or a cell) or a list of them. */
export const OBJECT_KEYS = new Set([
  'dragged',
  'reactors',
  'opportunity_attacks',
  'provokes',
  'helped_by',
  'paused_for_reactions',
  'adjacent_enemies',
]);

/** Whether a value under an object key is a combatant object naming one of these ids. */
const objectOf = (value: unknown, unseen: Set<number>): boolean =>
  !!value &&
  typeof value === 'object' &&
  !Array.isArray(value) &&
  ((typeof (value as { id?: unknown }).id === 'number' && unseen.has((value as { id: number }).id)) ||
    (typeof (value as { against_id?: unknown }).against_id === 'number' &&
      unseen.has((value as { against_id: number }).against_id)));

const refersTo = (value: unknown, key: string, unseen: Set<number>): boolean => {
  if (OBJECT_KEYS.has(key) && objectOf(value, unseen)) return true;
  if (typeof value === 'number') return ID_KEYS.has(key) && unseen.has(value);
  if (Array.isArray(value)) return value.some((one) => refersTo(one, key, unseen));
  if (value && typeof value === 'object') return Object.entries(value).some(([inner, one]) => refersTo(one, inner, unseen));
  return false;
};

/** Flags without any mark that names a creature the party cannot perceive; a list of ids loses only those ids. */
function playerFlagRefs(flags: CombatFlags, unseen: Set<number>): CombatFlags {
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(flags)) {
    if (!refersTo(value, key, unseen)) out[key] = value;
    else if (Array.isArray(value) && value.every((one) => typeof one === 'number')) {
      const kept = value.filter((id) => !unseen.has(id as number));
      if (kept.length > 0) out[key] = kept;
    }
  }
  return out as CombatFlags;
}

/** The masked turn: nothing that names, places or numbers the creature whose turn it is. */
function maskedActive(c: Combatant, sight: PartySight): NonNullable<BattleState['active']> {
  const marked = sight.marked.has(c.id);
  return { id: marked ? c.id : 0, name: UNSEEN_NAME, team: marked ? c.team : 'neutral', kind: 'monster', unseen: true };
}

/**
 * The player's battle state: creatures the party cannot perceive leave the combatants, the initiative order and
 * the effects; an Invisible foe that has not hidden stays as a marker; an unseen active turn is masked.
 */
export function playerBattleView(state: BattleState, combatants: Combatant[], sight: PartySight): BattleState {
  if (sight.unseen.size === 0) return state;
  const { unseen } = sight;
  const activeIndex = state.active ? combatants.findIndex((c) => c.id === state.active!.id) : -1;
  const active = activeIndex >= 0 ? combatants[activeIndex]! : null;
  const activeUnseen = active !== null && unseen.has(active.id);
  const turnIndex = activeIndex < 0 ? state.turn_index : combatants.slice(0, activeIndex).filter((c) => !unseen.has(c.id)).length;
  const shown: CombatantView[] = state.combatants
    .filter((c) => !unseen.has(c.id))
    .map((c, order) => ({
      ...c,
      initiative_order: order,
      // From an unseen creature's turn every distance would say where it stands.
      distance_ft: activeUnseen ? null : c.distance_ft,
      flags: playerFlagRefs(c.flags, unseen),
    }));
  const markers: UnseenMarker[] = combatants
    .filter((c) => sight.marked.has(c.id))
    .map((c) => ({ id: c.id, x: c.x, y: c.y, team: c.team, unseen: true }));
  const nulled = (id: number | null): number | null => (id !== null && unseen.has(id) ? null : id);
  const detail = state.encounter.outcome_detail;
  const hiddenBy = detail !== null && unseenNames(sight, combatants).includes(detail.by);
  return {
    ...state,
    encounter: {
      ...state.encounter,
      turn_index: turnIndex,
      ...(hiddenBy && detail ? { outcome_detail: { ...detail, by: UNSEEN_NAME } } : {}),
    },
    turn_index: turnIndex,
    combatants: shown,
    ...(markers.length > 0 ? { unseen: markers } : {}),
    active: active && activeUnseen ? maskedActive(active, sight) : state.active,
    // Their labels and refusals are the engine's free text: no unseen creature is named in them.
    legal_actions: activeUnseen ? [] : (inWords(state.legal_actions, (text) => playerText(sight, combatants, text)) as BattleState['legal_actions']),
    effects: state.effects
      .filter((e) => !unseen.has(e.target_id))
      .map((e) => ({ ...e, source_id: nulled(e.source_id), concentration_of: nulled(e.concentration_of) })),
  };
}

// --- words ------------------------------------------------------------------------------

/** Every string in a value put through the rewording, the rest as it was. */
function inWords(value: unknown, reword: (text: string) => string): unknown {
  if (typeof value === 'string') return reword(value);
  if (Array.isArray(value)) return value.map((one) => inWords(one, reword));
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value as Record<string, unknown>).map(([key, one]) => [key, inWords(one, reword)]));
  }
  return value;
}

const escape = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** A name as a whole word. */
const nameRe = (name: string, flags = 'g'): RegExp => new RegExp(`(?<![\\w])${escape(name)}(?![\\w])`, flags);

/** Whether a text names one of these creatures where no protected name holds it. */
const mentions = (text: string, names: string[], seen: string[] = []): boolean =>
  names.length > 0 && names.some((name) => nameRe(name, '').test(guarded(text, names, seen).text));

/** The text with every seen name that holds an unseen one set aside as a placeholder, longest first. */
function guarded(text: string, names: string[], seen: string[]): { text: string; kept: string[] } {
  const kept: string[] = [];
  const risky = byLength(seen.filter((one) => !names.includes(one) && names.some((name) => one !== name && one.includes(name))));
  let out = text;
  for (const one of risky) {
    out = out.replace(nameRe(one), () => {
      kept.push(one);
      return `\u0000${kept.length - 1}\u0000`;
    });
  }
  return { text: out, kept };
}

/**
 * A sentence with every unseen name put as "something unseen", and a blow's source as "an unseen attacker".
 * A seen creature's name is never touched, even where it holds an unseen one ("Dire Wolf" beside "Wolf").
 */
export function unseenWords(text: string, names: string[], seen: string[] = []): string {
  if (names.length === 0) return text;
  const { text: held, kept } = guarded(text, names, seen);
  let out = held;
  for (const name of byLength(names)) {
    out = out.replace(new RegExp(`from ${escape(name)}'s [^(.;\\u0000]*?(?= \\(|[.;]|$)`, 'g'), 'from an unseen attacker');
    out = out.replace(nameRe(name), UNSEEN_WORDS);
  }
  out = out.replace(/(^|[.!?]\s+)something unseen/g, (_m, lead: string) => `${lead}${UNSEEN_NAME}`);
  return out.replace(/\u0000(\d+)\u0000/g, (_m, at: string) => kept[Number(at)]!);
}

/** Longest first, so a name that holds another is replaced whole. */
const byLength = (names: Array<string | undefined>): string[] =>
  [...new Set(names.filter((n): n is string => !!n))].sort((a, b) => b.length - a.length);

// --- log lines --------------------------------------------------------------------------

const DROP = Symbol('drop');

/** A payload with every reference to an unseen creature taken out and its name put in plain words. */
function scrubPayload(value: unknown, key: string, unseen: Set<number>, names: string[], seen: string[]): unknown {
  if (typeof value === 'string') return mentions(value, names, seen) ? unseenWords(value, names, seen) : value;
  if (typeof value === 'number') return ID_KEYS.has(key) && unseen.has(value) ? DROP : value;
  if (Array.isArray(value)) {
    return value.map((one) => scrubPayload(one, key, unseen, names, seen)).filter((one) => one !== DROP);
  }
  if (value && typeof value === 'object') {
    if (OBJECT_KEYS.has(key) && objectOf(value, unseen)) return DROP;
    const out: Record<string, unknown> = {};
    for (const [inner, one] of Object.entries(value as Record<string, unknown>)) {
      const kept = scrubPayload(one, inner, unseen, names, seen);
      if (kept !== DROP) out[inner] = kept;
    }
    return out;
  }
  return value;
}

/** Payload keys that say where a creature stands or how far it is. */
const POSITION_KEYS = ['from', 'to', 'position', 'point', 'origin', 'x', 'y', 'distance_ft', 'path', 'cells'];

/** Payload keys, at any depth, that hold the AC or DC a roll was made against. */
const DC_KEYS = new Set(['dc', 'save_dc', 'escape_dc', 'next_dc', 'target_ac', 'effective_ac']);

/** A payload without the AC or DC numbers in it, at any depth. */
function withoutDcs(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(withoutDcs);
  if (!value || typeof value !== 'object') return value;
  return Object.fromEntries(Object.entries(value).filter(([key]) => !DC_KEYS.has(key)).map(([key, inner]) => [key, withoutDcs(inner)]));
}

const pick = (payload: Record<string, unknown>, keys: string[]): Record<string, unknown> =>
  Object.fromEntries(keys.filter((key) => payload[key] !== undefined).map((key) => [key, payload[key]]));

const outcome = (p: Record<string, unknown>): string => (p.critical ? 'critical hit' : p.hit ? 'hit' : 'miss');

/** A list of names in a move line ("A, B") with the unseen ones taken out; empty when none is left. */
const keptNames = (list: string, names: string[]): string =>
  list
    .split(', ')
    .filter((one) => !names.includes(one))
    .join(', ');

/** A party member's move line with no unseen creature named: a pause for one reads as an interrupted walk. */
function moveWords(text: string, names: string[]): string {
  return text
    .replace(/ holds at \((\d+),(\d+)\) on the edge of (.+?)'s reach; the next step leaves it\./, (whole, _x, _y, list: string) => {
      const kept = keptNames(list, names);
      return kept === list ? whole : kept ? whole.replace(list, kept) : "'s walk is interrupted.";
    })
    .replace(/, and stops at the edge of (.+?)'s reach\./, (whole, list: string) => {
      const kept = keptNames(list, names);
      return kept === list ? whole : kept ? whole.replace(list, kept) : '. The walk is interrupted.';
    })
    .replace(/ Drags (.+?) along\./, (whole, list: string) => {
      const kept = keptNames(list, names);
      return kept === list ? whole : kept ? ` Drags ${kept} along.` : '';
    })
    .replace(/ Leaves the reach of (.+?)\.(?= |$)/, (whole, list: string) => {
      const kept = keptNames(list, names);
      return kept === list ? whole : kept ? ` Leaves the reach of ${kept}.` : '';
    });
}

/** Numbers that identify rows or records, never combatants: kept even on a line about an unseen target. */
const NON_COMBATANT_ID_KEYS = [
  'call_id',
  'encounter_id',
  'effect_id',
  'effect_ids',
  'log_id',
  'pending_roll_id',
  'campaign_id',
  'character_id',
  'event_id',
  'homebrew_id',
  'scene_id',
  'current_scene_id',
  'action_id',
  'log_from',
  'reverted_log_ids',
];

/** What a party member's own attack on an unseen target may keep: its action and its own roll. */
const ATTACK_KEYS = ['action', 'roll', 'natural', 'advantage', 'hit', 'critical', 'out_of_turn', ...NON_COMBATANT_ID_KEYS];

/** The payload fields that name what was done, first found first used. */
const NAMING_KEYS = ['feature', 'spell', 'action', 'mastery'];

/** What a line about an unseen target may keep: the names of what was done and the record ids. */
const TARGET_SAFE_KEYS = ['property', ...NAMING_KEYS, 'out_of_turn', ...NON_COMBATANT_ID_KEYS];

/** Lines that only tell what became of the target: about an unseen one they are left out whole. */
const CONSEQUENCE_KINDS = new Set([
  'condition',
  'effect_start',
  'effect_end',
  'effect_tick',
  'downed',
  'kill',
  'knock_out',
  'mastery_end',
  'grapple_end',
  'note',
  'death_save',
  'concentration',
  'join',
  'initiative',
  'turn_start',
  'turn_end',
  'hide_end',
  'move',
  'move_blocked',
]);

/** The standard actions whose line names the action by its kind alone. */
const KIND_NAMES: Record<string, string> = { grapple: 'Grapple', shove: 'Shove', stabilize: 'first aid' };

/** An engine id ("escape_grapple") in plain words; a name already in words stays as it is. */
const plainName = (name: string): string => (/^[a-z_]+$/.test(name) ? `${name.charAt(0).toUpperCase()}${name.slice(1).replace(/_/g, ' ')}` : name);

/** What a line says was done: the first naming field its payload carries, or null. */
function deedOf(kind: string, p: Record<string, unknown>): string | null {
  if (kind === 'mastery' && typeof p.property === 'string' && p.property) return p.property;
  for (const key of NAMING_KEYS) {
    const value = p[key];
    if (typeof value === 'string' && value) return plainName(value);
  }
  return KIND_NAMES[kind] ?? null;
}

/**
 * The sentence for a line a seen creature wrote about an unseen target, built from the line's fields alone:
 * what the actor did, never what became of the target. Null where the line is only about the target.
 */
function aimedAtUnseen(
  entry: CombatLogEntry,
  actor: string,
  p: Record<string, unknown>,
  named: (id: number) => string,
  told: (text: string) => boolean,
): { text: string; payload: Record<string, unknown> } | null {
  if (CONSEQUENCE_KINDS.has(entry.kind)) return null;
  const deed = deedOf(entry.kind, p);
  // A Cleave offer says only where the next swing may go: the candidates, as the party may name them.
  if (entry.kind === 'mastery' && p.property === 'Cleave' && Array.isArray(p.cleave_targets) && p.cleave_targets.length > 0) {
    const into = (p.cleave_targets as number[]).map(named).join(' or ');
    return { text: `${actor} may cleave on into ${into}: one more swing that spends no further attack.`, payload: pick(p, TARGET_SAFE_KEYS) };
  }
  switch (entry.kind) {
    case 'attack': {
      const action = typeof p.action === 'string' ? ` with ${p.action}` : '';
      // The notes are the party's own copy, written with the line; one that still names an unseen creature goes.
      const notes = Array.isArray(p.notes) ? (p.notes as unknown[]).filter((note): note is string => typeof note === 'string' && !told(note)) : undefined;
      return {
        text: `${actor} attacks ${UNSEEN_WORDS}${action}: ${outcome(p)}.`,
        payload: { ...pick(p, ATTACK_KEYS), ...(notes ? { notes } : {}) },
      };
    }
    case 'damage':
    case 'feature_damage': {
      const type = typeof p.type === 'string' && p.type ? `${p.type} ` : '';
      return { text: `${UNSEEN_NAME} takes ${type}damage.`, payload: pick(p, ['type', ...NON_COMBATANT_ID_KEYS]) };
    }
    case 'save':
    case 'feature_save':
      return {
        text: deed ? `${actor}'s ${deed} reaches ${UNSEEN_WORDS}.` : `${actor} acts against ${UNSEEN_WORDS}.`,
        payload: pick(p, TARGET_SAFE_KEYS),
      };
    default:
      return {
        text: deed ? `${actor} uses ${deed} on ${UNSEEN_WORDS}.` : `${actor} acts against ${UNSEEN_WORDS}.`,
        payload: pick(p, TARGET_SAFE_KEYS),
      };
  }
}

/** Payload keys that number the order with the unseen in it, which the player's order leaves out. */
const ORDER_KEYS = ['turn_index', 'order'];

/** The names a set of lines may need: every combatant of the fights the lines are about. */
interface Names {
  nameOf: Map<number, string>;
}

/**
 * One player log line with every creature the party could not perceive when it was written left unnamed and
 * unplaced, or null where the line is about such a creature alone. A line written in plain view stays as it was.
 */
function maskLine(entry: CombatLogEntry, { nameOf }: Names): CombatLogEntry | null {
  const raw = entry.payload;
  if (!raw || typeof raw !== 'object' || Array.isArray(raw) || !(UNSEEN_KEY in raw)) return entry;
  const { [UNSEEN_KEY]: stamped, ...p } = raw as Record<string, unknown>;
  const unseen = new Set<number>(Array.isArray(stamped) ? (stamped as number[]) : []);
  const names = byLength([...unseen].map((id) => nameOf.get(id)));
  const seen = byLength([...nameOf].filter(([id]) => !unseen.has(id)).map(([, name]) => name));
  const words = (text: string): string => (mentions(text, names, seen) ? unseenWords(text, names, seen) : text);
  const actorU = entry.actor_id !== null && unseen.has(entry.actor_id);
  const targetU = entry.target_id !== null && unseen.has(entry.target_id);
  const unordered = (payload: Record<string, unknown>): Record<string, unknown> =>
    unseen.size === 0 ? payload : Object.fromEntries(Object.entries(payload).filter(([key]) => !ORDER_KEYS.includes(key)));
  if (!actorU && !targetU && !refersTo(p, '', unseen) && !mentions(entry.text, names, seen) && !mentions(JSON.stringify(p), names, seen)) {
    return { ...entry, payload: unordered(p) };
  }
  const actorName = entry.actor_id === null ? undefined : nameOf.get(entry.actor_id);
  const targetName = entry.target_id === null ? undefined : nameOf.get(entry.target_id);
  const line = (text: string, payload: Record<string, unknown>): CombatLogEntry => ({
    ...entry,
    actor_id: actorU ? null : entry.actor_id,
    target_id: targetU ? null : entry.target_id,
    text: words(text),
    payload: unordered(payload),
  });
  const scrubbed = (payload: Record<string, unknown>): Record<string, unknown> =>
    scrubPayload(payload, '', unseen, names, seen) as Record<string, unknown>;
  // A line a seen creature wrote about an unseen one is rebuilt from its fields, never edited from the engine's words.
  if (targetU && !actorU) {
    if (entry.actor_id === null) return null;
    const named = (id: number): string => (unseen.has(id) ? UNSEEN_WORDS : (nameOf.get(id) ?? UNSEEN_WORDS));
    const rebuilt = aimedAtUnseen(entry, actorName ?? 'Someone', p, named, (text) => mentions(text, names, seen));
    return rebuilt ? line(rebuilt.text, rebuilt.payload) : null;
  }
  if (actorU) {
    // Anything an unseen creature does on its own stays unseen; what it does to the party reads without its name, place or numbers.
    switch (entry.kind) {
      case 'turn_start':
        return line(`${UNSEEN_NAME} takes its turn.`, pick(p, ['round']));
      case 'hide_end':
        return line(`${UNSEEN_NAME} gives itself away.`, {});
      case 'attack':
        if (targetU || entry.target_id === null) return null;
        return line(`${targetName ?? 'Someone'} is attacked by ${UNSEEN_WORDS}: ${outcome(p)}.`, pick(p, ['hit', 'critical', 'opportunity_attack']));
      case 'damage':
      case 'feature_damage': {
        if (targetU || entry.target_id === null) return null;
        const type = typeof p.type === 'string' && p.type ? `${p.type} ` : '';
        return line(
          `${targetName ?? 'Someone'} takes ${String(p.applied ?? p.amount ?? 0)} ${type}damage from an unseen attacker.`,
          pick(p, ['applied', 'amount', 'type', 'hp_current', 'hp_max', 'temp_hp', 'absorbed_by_temp_hp', 'dead', 'downed']),
        );
      }
      default: {
        if (targetU || entry.target_id === null) return null;
        const kept = withoutDcs(scrubbed(p)) as Record<string, unknown>;
        for (const key of POSITION_KEYS) delete kept[key];
        return line(scrub(entry.text), kept);
      }
    }
  }
  // Neither actor nor target is unseen, but the line names or points at one: it goes without it.
  switch (entry.kind) {
    case 'move':
      return line(moveWords(entry.text, names), scrubbed(p));
    case 'action': {
      // An area's summary line names the creatures it reached: the unseen are left out of it.
      const targets = Array.isArray(p.targets) ? (p.targets as unknown[]).filter((id): id is number => typeof id === 'number') : [];
      const all = targets.map((id) => nameOf.get(id) ?? '').join(', ');
      const kept = targets.filter((id) => !unseen.has(id)).map((id) => nameOf.get(id) ?? '');
      const text = targets.length > 0 && all ? entry.text.replace(` on ${all}.`, kept.length > 0 ? ` on ${kept.join(', ')}.` : '.') : entry.text;
      // An escape from an unseen grappler names none of its numbers.
      const grappler = typeof p.grappler_id === 'number' && unseen.has(p.grappler_id);
      return grappler ? line(scrub(text), withoutDcs(scrubbed(p)) as Record<string, unknown>) : line(text, scrubbed(p));
    }
    case 'encounter_end': {
      const defeated = Array.isArray(p.defeated) ? (p.defeated as unknown[]).filter((name) => typeof name !== 'string' || !names.includes(name)) : undefined;
      return line(entry.text, scrubbed({ ...p, ...(defeated ? { defeated } : {}) }));
    }
    default:
      return line(entry.text, scrubbed(p));
  }
}

/** Every combatant name the fights of a set of stamped lines hold, read in one query. */
function namesFor(db: Db, entries: CombatLogEntry[]): Names {
  const ids = new Set<number>();
  for (const entry of entries) {
    const stamped = (entry.payload as Record<string, unknown> | null)?.[UNSEEN_KEY];
    if (!Array.isArray(stamped)) continue;
    for (const id of stamped as number[]) ids.add(id);
    if (entry.actor_id !== null) ids.add(entry.actor_id);
    if (entry.target_id !== null) ids.add(entry.target_id);
  }
  if (ids.size === 0) return { nameOf: new Map() };
  const rows = db
    .prepare(
      `SELECT id, name FROM combatant WHERE encounter_id IN (SELECT encounter_id FROM combatant WHERE id IN (${[...ids].map(() => '?').join(', ')}))`,
    )
    .all(...ids) as Array<{ id: number; name: string }>;
  return { nameOf: new Map(rows.map((row) => [row.id, row.name])) };
}

const stamped = (entry: CombatLogEntry): boolean =>
  !!entry.payload && typeof entry.payload === 'object' && !Array.isArray(entry.payload) && UNSEEN_KEY in entry.payload;

/** The player's log lines, each judged by what the party perceived when it was written. */
export function playerLines(db: Db, entries: CombatLogEntry[]): CombatLogEntry[] {
  if (!entries.some(stamped)) return entries;
  const names = namesFor(db, entries);
  return entries.flatMap((entry) => maskLine(entry, names) ?? []);
}

// --- other copies -----------------------------------------------------------------------

/** The names of the creatures the party cannot perceive in this fight, longest first. */
export function unseenNames(sight: PartySight, combatants: Combatant[]): string[] {
  return byLength(combatants.filter((c) => sight.unseen.has(c.id)).map((c) => c.name));
}

/** The names of the creatures the party perceives in this fight, which a rewording never touches. */
export function seenNames(sight: PartySight, combatants: Combatant[]): string[] {
  return byLength(combatants.filter((c) => !sight.unseen.has(c.id)).map((c) => c.name));
}

/** A free text of this fight with no unseen creature named and every seen one left exactly as it was. */
export function playerText(sight: PartySight, combatants: Combatant[], text: string): string {
  if (sight.unseen.size === 0) return text;
  const names = unseenNames(sight, combatants);
  const seen = seenNames(sight, combatants);
  return mentions(text, names, seen) ? unseenWords(text, names, seen) : text;
}

/** A roll purpose with every unseen creature's name put in plain words; unchanged with no active fight or nothing unseen. */
export function playerPurpose(db: Db, campaignId: number, purpose: string): string {
  const { sight, combatants } = sightNow(db, campaignId);
  return playerText(sight, combatants, purpose);
}

/** Whether a payload is a reaction card. */
const isCard = (value: unknown): boolean =>
  !!value &&
  typeof value === 'object' &&
  !Array.isArray(value) &&
  'trigger_id' in value &&
  'reactor_id' in value &&
  Array.isArray((value as { options?: unknown }).options);

/**
 * A /ws event as the player may read it: its text with no unseen creature named, and a fight's closing summary
 * without them. Combat events already carry the player's state and log, made when the call finished.
 */
export function playerEvent(db: Db, event: GameEvent): GameEvent {
  const payload = event.payload as {
    encounter_id?: unknown;
    card?: unknown;
    summary?: { combatants?: Array<{ id: number }>; defeated?: Array<{ name: string }> };
  } | null;
  const encounterId = typeof payload?.encounter_id === 'number' ? payload.encounter_id : activeEncounter(db, event.campaign_id)?.id;
  if (encounterId === undefined) return event;
  const combatants = listCombatants(db, encounterId);
  const sight = partySight(combatants);
  if (sight.unseen.size === 0) return event;
  const names = unseenNames(sight, combatants);
  const text = playerText(sight, combatants, event.text);
  let maskedPayload: unknown = event.payload;
  if (payload && typeof payload === 'object' && !Array.isArray(payload)) {
    const raw = payload as Record<string, unknown>;
    if (isCard(raw)) maskedPayload = playerReaction(db, raw);
    else if (isCard(raw.card)) maskedPayload = { ...raw, card: playerReaction(db, raw.card as Record<string, unknown>) };
  }
  const summary = event.kind === 'combat' ? payload?.summary : undefined;
  if (!summary) {
    if (text === event.text && maskedPayload === event.payload) return event;
    return { ...event, text, ...(maskedPayload === event.payload ? {} : { payload: maskedPayload }) };
  }
  return {
    ...event,
    text,
    payload: {
      ...payload,
      ...(maskedPayload === event.payload ? {} : (maskedPayload as Record<string, unknown>)),
      summary: {
        ...summary,
        ...(summary.combatants ? { combatants: summary.combatants.filter((c) => !sight.unseen.has(c.id)) } : {}),
        ...(summary.defeated ? { defeated: summary.defeated.filter((c) => !names.includes(c.name)) } : {}),
      },
    },
  };
}

/** Recent event texts as the player may read them, judged by what the party perceives now, or perceived as its last fight ended. */
export function playerEventTexts<T extends { text: string }>(db: Db, campaignId: number, events: T[]): T[] {
  const last = db.prepare('SELECT id FROM encounter WHERE campaign_id = ? ORDER BY id DESC LIMIT 1').get(campaignId) as { id: number } | undefined;
  const combatants = last ? listCombatants(db, last.id) : [];
  const sight = partySight(combatants);
  if (sight.unseen.size === 0) return events;
  return events.map((event) => {
    const text = playerText(sight, combatants, event.text);
    return text === event.text ? event : { ...event, text };
  });
}

/** The player's copy of a reaction card: no unseen name, and no id of a creature left out of the copy. */
export function playerReaction<T>(db: Db, card: T): T;
export function playerReaction<T>(db: Db, campaignId: number, card: T): T;
export function playerReaction<T>(db: Db, second: T | number, third?: T): T {
  const passedCampaign = typeof second === 'number' ? second : undefined;
  const card = (third === undefined ? second : third) as T;
  const source = card as Record<string, unknown>;
  const campaignId = typeof source.campaign_id === 'number' ? source.campaign_id : passedCampaign;
  const encounterId = typeof source.encounter_id === 'number' ? source.encounter_id : undefined;
  let combatants: Combatant[] = [];
  if (encounterId !== undefined) combatants = listCombatants(db, encounterId);
  else if (campaignId !== undefined) {
    const encounter = activeEncounter(db, campaignId);
    if (encounter) combatants = listCombatants(db, encounter.id);
  }
  const sight = partySight(combatants);
  if (sight.unseen.size === 0) return card;
  const visit = (value: unknown, key: string): unknown => {
    if (typeof value === 'string') return playerText(sight, combatants, value);
    if (typeof value === 'number') {
      if (!sight.unseen.has(value)) return value;
      if (ID_KEYS.has(key)) return absentFrom(sight, value) ? null : value;
      return value;
    }
    if (Array.isArray(value)) return value.map((one) => visit(one, key));
    if (value && typeof value === 'object') {
      const out: Record<string, unknown> = {};
      for (const [inner, one] of Object.entries(value as Record<string, unknown>)) out[inner] = visit(one, inner);
      return out;
    }
    return value;
  };
  return visit(source, '') as T;
}
