// The player's copy of a fight: which creatures it carries, the unseen marker, the masked turn and the log's words.
import type { GameEvent } from '../core/bus.js';
import type { Db } from '../db/connection.js';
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

/** Every payload or flag key that holds a combatant id, read from what the engine writes. */
const REF_KEYS = new Set([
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
  'grappler_id',
  'grappled_by',
  'grappling',
  'paused_for',
  'opportunity_attacks',
  'opportunity_against',
  'opportunity_barred_against',
  'multiattack_defense_from',
  'reactors',
  'concentration_of',
  'hidden_from',
  'frightened_of',
  'charmed_by',
  'against_id',
  'by_id',
  'until_start_of',
  'monk_id',
  'surprised_ids',
]);

const helpedByRef = (value: unknown, unseen: Set<number>): boolean =>
  !!value &&
  typeof value === 'object' &&
  !Array.isArray(value) &&
  ((typeof (value as { id?: unknown }).id === 'number' && unseen.has((value as { id: number }).id)) ||
    (typeof (value as { against_id?: unknown }).against_id === 'number' &&
      unseen.has((value as { against_id: number }).against_id)));

const refersTo = (value: unknown, key: string, unseen: Set<number>): boolean => {
  if (key === 'helped_by' && helpedByRef(value, unseen)) return true;
  if (typeof value === 'number') return REF_KEYS.has(key) && unseen.has(value);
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
    legal_actions: activeUnseen ? [] : state.legal_actions,
    effects: state.effects
      .filter((e) => !unseen.has(e.target_id))
      .map((e) => ({ ...e, source_id: nulled(e.source_id), concentration_of: nulled(e.concentration_of) })),
  };
}

// --- words ------------------------------------------------------------------------------

const escape = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** A name as a whole word, never the front of a longer one ("Goblin" inside "Goblin 2"). */
const nameRe = (name: string, flags = 'g'): RegExp => new RegExp(`(?<![\\w])${escape(name)}(?![\\w]|'?\\s\\d)`, flags);

const mentions = (text: string, names: string[]): boolean => names.some((name) => nameRe(name, '').test(text));

/** A sentence with every unseen name put as "something unseen", and a blow's source as "an unseen attacker". */
export function unseenWords(text: string, names: string[]): string {
  let out = text;
  for (const name of names) {
    out = out.replace(new RegExp(`from ${escape(name)}'s [^(.;]*?(?= \\(|[.;]|$)`, 'g'), 'from an unseen attacker');
    out = out.replace(nameRe(name), 'something unseen');
  }
  return out.replace(/(^|[.!?]\s+)something unseen/g, (_m, lead: string) => `${lead}Something unseen`);
}

/** Longest first, so a name that holds another is replaced whole. */
const byLength = (names: Array<string | undefined>): string[] =>
  [...new Set(names.filter((n): n is string => !!n))].sort((a, b) => b.length - a.length);

// --- log lines --------------------------------------------------------------------------

const DROP = Symbol('drop');

/** A payload with every reference to an unseen creature taken out and its name put in plain words. */
function scrubPayload(value: unknown, key: string, unseen: Set<number>, names: string[]): unknown {
  if (typeof value === 'string') return unseenWords(value, names);
  if (typeof value === 'number') return REF_KEYS.has(key) && unseen.has(value) ? DROP : value;
  if (Array.isArray(value)) {
    return value.map((one) => scrubPayload(one, key, unseen, names)).filter((one) => one !== DROP);
  }
  if (value && typeof value === 'object') {
    if (key === 'helped_by' && helpedByRef(value, unseen)) return DROP;
    const object = value as Record<string, unknown>;
    const out: Record<string, unknown> = {};
    for (const [inner, one] of Object.entries(object)) {
      const kept = scrubPayload(one, inner, unseen, names);
      if (kept !== DROP) out[inner] = kept;
    }
    return out;
  }
  return value;
}

/** Payload keys that say where a creature stands or how far it is. */
const POSITION_KEYS = ['from', 'to', 'position', 'point', 'origin', 'x', 'y', 'distance_ft', 'path', 'cells'];

/** Payload keys, at any depth, that hold a target's own numbers: its hit points and its defences. */
const NUMBER_KEYS = new Set(['hp_current', 'hp_max', 'temp_hp', 'hp_before', 'ac', 'target_ac', 'effective_ac', 'resistance', 'initiative']);

function withoutNumbers(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(withoutNumbers);
  if (!value || typeof value !== 'object') return value;
  return Object.fromEntries(Object.entries(value).filter(([key]) => !NUMBER_KEYS.has(key)).map(([key, inner]) => [key, withoutNumbers(inner)]));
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
    .replace(/ Leaves the reach of (.+?)\.(?= |$)/, (whole, list: string) => {
      const kept = keptNames(list, names);
      return kept === list ? whole : kept ? ` Leaves the reach of ${kept}.` : '';
    });
}

/** What a line about an unseen target may keep from its payload: the party member's own action and roll. */
const UNSEEN_TARGET_KEYS = ['action', 'roll', 'natural', 'advantage', 'hit', 'critical', 'out_of_turn', 'type'];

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
const TARGET_SAFE_KEYS = [...UNSEEN_TARGET_KEYS, ...NON_COMBATANT_ID_KEYS];

/** A target's own words with amounts, hit points, AC, save results and conditions taken out. */
function targetWords(text: string, names: string[]): string {
  return unseenWords(text, names)
    .replace(/\s*\([^)]*\b(?:save|check|HP)\b[^)]*\)/gi, '')
    .replace(/\s*\([^)]*\d+d\d+[^)]*\)/gi, '')
    .replace(/\s*\(\s*-?\d+\s*,\s*-?\d+\s*\)/g, '')
    .replace(/\b\d+(?:d\d+)?\s+(?=(?:[a-z]+\s+)?(?:damage|hit points?|HP|temporary hit points?|ft|feet)\b)/gi, '')
    .replace(/\s+vs (?:AC|DC) \d+/gi, '')
    .replace(/\b(?:AC|DC)\s+\d+/gi, '')
    .replace(/\b(save|check) \d+\b/gi, '$1')
    .replace(
      /\b(?:is|are|falls?|drops?|dies?|becomes?|keeps?)\s+(?:now\s+)?(?:knocked\s+)?(?:slowed|sapped|prone|dead|unconscious|restrained|grappled|stunned|incapacitated|charmed|frightened|poisoned|blinded|deafened|petrified|paralyzed|turned|knocked out|its feet)\b[^.;]*/gi,
      '',
    )
    .replace(/\bdrops dead\b/gi, '')
    .replace(/\b\d+d\d+\b/gi, '')
    .replace(/\b\d+\b/g, '')
    .replace(/\(\s*\)|\[\s*\]/g, '')
    .replace(/\s+/g, ' ')
    .replace(/\s+([.,;:])/g, '$1')
    .trim();
}

/**
 * One player log line with every creature the party could not perceive when it was written left unnamed and
 * unplaced, or null where the line is about such a creature alone. A line written in plain view stays as it was.
 */
function maskLine(entry: CombatLogEntry, nameOf: Map<number, string>): CombatLogEntry | null {
  const raw = entry.payload;
  if (!raw || typeof raw !== 'object' || Array.isArray(raw) || !(UNSEEN_KEY in raw)) return entry;
  const { [UNSEEN_KEY]: stamped, ...p } = raw as Record<string, unknown>;
  const unseen = new Set<number>(Array.isArray(stamped) ? (stamped as number[]) : []);
  const names = byLength([...unseen].map((id) => nameOf.get(id)));
  const actorU = entry.actor_id !== null && unseen.has(entry.actor_id);
  const targetU = entry.target_id !== null && unseen.has(entry.target_id);
  const dropTurnIndex = (payload: Record<string, unknown>): Record<string, unknown> => {
    if (unseen.size === 0 || !('turn_index' in payload)) return payload;
    const { turn_index: _index, ...rest } = payload;
    return rest;
  };
  const clean: CombatLogEntry = { ...entry, payload: dropTurnIndex(p) };
  if (!actorU && !targetU && !refersTo(p, '', unseen) && !mentions(entry.text, names) && !mentions(JSON.stringify(p), names)) {
    return clean;
  }
  const actorName = entry.actor_id === null ? undefined : nameOf.get(entry.actor_id);
  const targetName = entry.target_id === null ? undefined : nameOf.get(entry.target_id);
  const line = (text: string, payload: Record<string, unknown>): CombatLogEntry => ({
    ...entry,
    actor_id: actorU ? null : entry.actor_id,
    target_id: targetU ? null : entry.target_id,
    text: mentions(text, names) ? unseenWords(text, names) : text,
    payload: dropTurnIndex(payload),
  });
  if (targetU && !actorU) {
    if (entry.actor_id === null) return null;
    if (entry.kind === 'attack') {
      const action = typeof p.action === 'string' ? ` with ${p.action}` : '';
      return line(`${actorName ?? 'Someone'} attacks something unseen${action}: ${outcome(p)}.`, pick(p, TARGET_SAFE_KEYS) as Record<string, unknown>);
    }
    if (entry.kind === 'damage' || entry.kind === 'feature_damage') {
      const type = typeof p.type === 'string' && p.type ? `${p.type} ` : '';
      return line(`${UNSEEN_NAME} takes ${type}damage.`, pick(p, ['type', ...NON_COMBATANT_ID_KEYS]) as Record<string, unknown>);
    }
    if (entry.kind === 'save') {
      const action = typeof p.action === 'string' && p.action ? ` by ${p.action}` : '';
      return line(`${UNSEEN_NAME} is caught${action}.`, pick(p, TARGET_SAFE_KEYS) as Record<string, unknown>);
    }
    const payload = pick(p, TARGET_SAFE_KEYS) as Record<string, unknown>;
    const scrubbed = scrubPayload(payload, '', unseen, names) as Record<string, unknown>;
    return line(targetWords(entry.text, names), scrubbed);
  }
  switch (entry.kind) {
    case 'turn_start':
      return actorU ? line(`${UNSEEN_NAME} takes its turn.`, pick(p, ['round'])) : line(entry.text, scrubPayload(p, '', unseen, names) as Record<string, unknown>);
    case 'turn_end':
    case 'initiative':
      if (actorU) return null;
      break;
    case 'hide_end':
      if (actorU) return line(`${UNSEEN_NAME} gives itself away.`, {});
      break;
    case 'attack':
      if (actorU && (targetU || entry.target_id === null)) return null;
      if (actorU) {
        return line(`${targetName ?? 'Someone'} is attacked by something unseen: ${outcome(p)}.`, pick(p, ['hit', 'critical', 'opportunity_attack']));
      }
      if (targetU) {
        const notes = Array.isArray(p.notes) ? (p.notes as string[]).filter((note) => !mentions(note, names)) : undefined;
        const action = typeof p.action === 'string' ? ` with ${p.action}` : '';
        return line(`${actorName ?? 'Someone'} attacks something unseen${action}: ${outcome(p)}.`, {
          ...pick(p, ['action', 'roll', 'natural', 'advantage', 'hit', 'critical', 'out_of_turn']),
          ...(notes ? { notes } : {}),
        });
      }
      break;
    case 'damage':
    case 'feature_damage':
      if (actorU && (targetU || entry.target_id === null)) return null;
      if (actorU) {
        const type = typeof p.type === 'string' && p.type ? `${p.type} ` : '';
        return line(
          `${targetName ?? 'Someone'} takes ${String(p.applied ?? p.amount ?? 0)} ${type}damage from an unseen attacker.`,
          pick(p, ['applied', 'amount', 'type', 'hp_current', 'hp_max', 'temp_hp', 'absorbed_by_temp_hp', 'dead', 'downed']),
        );
      }
      if (targetU) {
        const type = typeof p.type === 'string' && p.type ? `${p.type} ` : '';
        return line(`${UNSEEN_NAME} takes ${type}damage.`, pick(p, ['type']));
      }
      break;
    case 'move':
      if (actorU) return null;
      return line(moveWords(entry.text, names), scrubPayload(p, '', unseen, names) as Record<string, unknown>);
    default:
      break;
  }
  // Anything an unseen creature does on its own stays unseen; what it does to the party reads without its name or place.
  if (actorU && (entry.target_id === null || targetU)) return null;
  if (targetU && entry.actor_id === null) return null;
  const scrubbed = scrubPayload(targetU ? withoutNumbers(p) : p, '', unseen, names) as Record<string, unknown>;
  if (actorU) for (const key of POSITION_KEYS) delete scrubbed[key];
  return line(entry.text, scrubbed);
}

/** Every creature name a set of stamped lines may need, read in one query. */
function namesFor(db: Db, entries: CombatLogEntry[]): Map<number, string> {
  const ids = new Set<number>();
  for (const entry of entries) {
    const stamped = (entry.payload as Record<string, unknown> | null)?.[UNSEEN_KEY];
    if (!Array.isArray(stamped)) continue;
    for (const id of stamped as number[]) ids.add(id);
    if (entry.actor_id !== null) ids.add(entry.actor_id);
    if (entry.target_id !== null) ids.add(entry.target_id);
  }
  if (ids.size === 0) return new Map();
  const rows = db.prepare(`SELECT id, name FROM combatant WHERE id IN (${[...ids].map(() => '?').join(', ')})`).all(...ids) as Array<{
    id: number;
    name: string;
  }>;
  return new Map(rows.map((row) => [row.id, row.name]));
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

/** A roll purpose with every unseen creature's name put in plain words; unchanged with no active fight or nothing unseen. */
export function playerPurpose(db: Db, campaignId: number, purpose: string): string {
  const { sight, combatants } = sightNow(db, campaignId);
  if (sight.unseen.size === 0) return purpose;
  return unseenWords(purpose, unseenNames(sight, combatants));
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
  const text = mentions(event.text, names) ? unseenWords(event.text, names) : event.text;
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

/** Recent event texts as the player may read them, judged by what the party perceives now. */
export function playerEventTexts<T extends { text: string }>(db: Db, campaignId: number, events: T[]): T[] {
  const { sight, combatants } = sightNow(db, campaignId);
  if (sight.unseen.size === 0) return events;
  const names = unseenNames(sight, combatants);
  return events.map((event) => (mentions(event.text, names) ? { ...event, text: unseenWords(event.text, names) } : event));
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
  const names = unseenNames(sight, combatants);
  const visit = (value: unknown, key: string): unknown => {
    if (typeof value === 'string') return unseenWords(value, names);
    if (typeof value === 'number') {
      if (!sight.unseen.has(value)) return value;
      if (REF_KEYS.has(key) || key === 'trigger_id') return absentFrom(sight, value) ? null : value;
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
