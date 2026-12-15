// Bringing a story character into a skirmish: a copy of the sheet, its companions and the homebrew they use, rested.
import { rest } from '../core/character.js';
import type { Db } from '../db/connection.js';
import { SkirmishRefusal } from './foes.js';
import { describeParty, type SkirmishMember } from './scenarios.js';

/** The story character a skirmish copies, and the companions of theirs that come along. */
export interface PartyFrom {
  character_id: number;
  companion_ids?: number[];
}

export interface OwnCompanion {
  character_id: number;
  name: string;
  level: number;
  class: string | null;
}

export interface OwnCharacter extends OwnCompanion {
  campaign_id: number;
  campaign_name: string;
  companions: OwnCompanion[];
}

type Row = Record<string, unknown>;

/** A story campaign: one that is not deleted and is not a skirmish's own save. */
const STORY = 'c.deleted_at IS NULL AND c.id NOT IN (SELECT campaign_id FROM skirmish)';

function companionsOf(db: Db, campaignId: number): OwnCompanion[] {
  return db
    .prepare(
      "SELECT id AS character_id, name, level, class FROM character WHERE campaign_id = ? AND role = 'companion' AND status = 'active' ORDER BY id",
    )
    .all(campaignId) as OwnCompanion[];
}

/** Every living player character of every story campaign, with the companions still travelling with them. */
export function ownCharacters(db: Db): OwnCharacter[] {
  const rows = db
    .prepare(
      `SELECT ch.id AS character_id, ch.campaign_id, c.name AS campaign_name, ch.name, ch.level, ch.class
         FROM character ch JOIN campaign c ON c.id = ch.campaign_id
        WHERE ch.is_pc = 1 AND ch.status = 'active' AND ${STORY}
        ORDER BY c.id, ch.id`,
    )
    .all() as Array<Omit<OwnCharacter, 'companions'>>;
  return rows.map((row) => ({ ...row, companions: companionsOf(db, row.campaign_id) }));
}

/**
 * The rows a copy takes, player character first, or the refusal that stops it before anything is written.
 * A rematch says the original is gone rather than naming an id the player never typed.
 */
export function planCopy(db: Db, from: PartyFrom, rematch = false): Row[] {
  const pc = db
    .prepare(`SELECT ch.* FROM character ch JOIN campaign c ON c.id = ch.campaign_id WHERE ch.id = ? AND ch.is_pc = 1 AND ${STORY}`)
    .get(from.character_id) as Row | undefined;
  if (!pc) {
    throw new SkirmishRefusal(
      rematch
        ? 'The character this skirmish copied is gone, so it cannot be played again. Pick a character and launch a new skirmish.'
        : `There is no character ${from.character_id} to bring. Pick one from your characters.`,
      rematch ? 409 : 400,
    );
  }
  if (pc.status !== 'active') {
    const why = pc.status === 'dead' ? 'has died' : 'is no longer played';
    throw new SkirmishRefusal(`${String(pc.name)} ${why}, so they cannot fight here. Pick a living character.`, rematch ? 409 : 400);
  }
  const companions = [...new Set(from.companion_ids ?? [])].map((id) => {
    const row = db
      .prepare("SELECT * FROM character WHERE id = ? AND campaign_id = ? AND role = 'companion' AND status = 'active'")
      .get(id, pc.campaign_id) as Row | undefined;
    if (!row) {
      throw new SkirmishRefusal(
        rematch
          ? `A companion this skirmish copied no longer travels with ${String(pc.name)}. Pick a character and launch a new skirmish.`
          : `Companion ${id} does not travel with ${String(pc.name)}. Pick from ${String(pc.name)}'s companions.`,
        rematch ? 409 : 400,
      );
    }
    return row;
  });
  return [pc, ...companions];
}

/** The party a copy would bring, as the difficulty word measures it: each member at their level, nothing copied. */
export function plannedParty(db: Db, from: PartyFrom): SkirmishMember[] {
  return planCopy(db, from).map((row, i) => ({
    name: String(row.name),
    class: String(row.class ?? row.species),
    level: Number(row.level),
    pc: i === 0,
    species: String(row.species),
    background: '',
  }));
}

/** Every homebrew id a sheet's JSON points at, under homebrew_id or homebrew_ids, at any depth. */
function homebrewIds(value: unknown, into: Set<number>): void {
  if (Array.isArray(value)) {
    for (const item of value) homebrewIds(item, into);
    return;
  }
  if (!value || typeof value !== 'object') return;
  for (const [key, inner] of Object.entries(value)) {
    if (key === 'homebrew_id' && typeof inner === 'number') {
      into.add(inner);
    } else if (key === 'homebrew_ids' && Array.isArray(inner)) {
      for (const id of inner) if (typeof id === 'number') into.add(id);
    } else {
      homebrewIds(inner, into);
    }
  }
}

/** A clause counter's key, `homebrew:<id>:…`, which names the homebrew row by id. */
const COUNTER_KEY = /^homebrew:(\d+)(:.*)$/;

/** The same JSON with every homebrew id the copy moved, and every counter key naming one, swapped for the copy's own. */
function remapHomebrew(value: unknown, ids: Map<number, number>): unknown {
  const swap = (id: unknown): unknown => (typeof id === 'number' ? (ids.get(id) ?? id) : id);
  if (typeof value === 'string') {
    const key = COUNTER_KEY.exec(value);
    const moved = key ? ids.get(Number(key[1])) : undefined;
    return moved === undefined ? value : `homebrew:${moved}${key![2]}`;
  }
  if (Array.isArray(value)) return value.map((item) => remapHomebrew(item, ids));
  if (!value || typeof value !== 'object') return value;
  return Object.fromEntries(
    Object.entries(value).map(([key, inner]) => [
      key,
      key === 'homebrew_id' ? swap(inner) : key === 'homebrew_ids' && Array.isArray(inner) ? inner.map(swap) : remapHomebrew(inner, ids),
    ]),
  );
}

const parse = (text: unknown): unknown => {
  if (typeof text !== 'string') return null;
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
};

/** The spell names on a sheet, which a homebrew spell is found by. */
function spellNames(row: Row): string[] {
  const spells = parse(row.spells_json) as Record<string, unknown> | null;
  if (!spells) return [];
  return ['cantrips', 'known', 'prepared', 'spellbook', 'granted'].flatMap((key) =>
    Array.isArray(spells[key]) ? (spells[key] as unknown[]).filter((n): n is string => typeof n === 'string') : [],
  );
}

/** Copies the campaign's own homebrew the sheets use, found by id or by the name a spell or background is looked up by. */
function copyHomebrew(db: Db, sourceId: number, targetId: number, rows: Row[]): Map<number, number> {
  const wanted = new Set<number>();
  for (const row of rows) {
    if (typeof row.subclass_homebrew_id === 'number') wanted.add(row.subclass_homebrew_id);
    for (const [column, text] of Object.entries(row)) if (column.endsWith('_json')) homebrewIds(parse(text), wanted);
  }
  const byName = db.prepare(
    "SELECT id FROM homebrew WHERE campaign_id = ? AND scope = 'campaign' AND kind = ? AND lower(name) = lower(?)",
  );
  for (const row of rows) {
    for (const name of spellNames(row)) for (const hit of byName.all(sourceId, 'spell', name) as Array<{ id: number }>) wanted.add(hit.id);
    if (typeof row.background === 'string') {
      for (const hit of byName.all(sourceId, 'background', row.background) as Array<{ id: number }>) wanted.add(hit.id);
    }
  }
  const ids = new Map<number, number>();
  const own = db.prepare("SELECT * FROM homebrew WHERE id = ? AND campaign_id = ? AND scope = 'campaign'");
  for (const id of [...wanted].sort((a, b) => a - b)) {
    const entry = own.get(id, sourceId) as Row | undefined;
    // A library entry belongs to every campaign already, so the copy keeps pointing at it.
    if (!entry) continue;
    const { id: _id, ...rest } = entry;
    void _id;
    const columns = Object.keys(rest);
    const inserted = db
      .prepare(`INSERT INTO homebrew (${columns.join(', ')}) VALUES (${columns.map(() => '?').join(', ')})`)
      .run(...columns.map((c) => (c === 'campaign_id' ? targetId : rest[c]) as never));
    ids.set(id, Number(inserted.lastInsertRowid));
  }
  return ids;
}

/**
 * Copies the planned party into the skirmish's save with the homebrew it uses, then gives each a long rest so
 * the fight starts fresh. The caller holds the launch transaction; the original rows are only read.
 */
export function copyParty(db: Db, targetId: number, from: PartyFrom, rematch = false): number[] {
  const rows = planCopy(db, from, rematch);
  const sourceId = rows[0]!.campaign_id as number;
  const homebrew = copyHomebrew(db, sourceId, targetId, rows);
  const now = new Date().toISOString();
  const copied = rows.map((row) => {
    const { id: _id, ...rest } = row;
    void _id;
    const values: Row = { ...rest, campaign_id: targetId, created_at: now, updated_at: now };
    for (const column of Object.keys(values)) {
      if (column.endsWith('_json') && typeof values[column] === 'string') {
        const json = parse(values[column]);
        if (json !== null) values[column] = JSON.stringify(remapHomebrew(json, homebrew));
      }
    }
    if (typeof values.subclass_homebrew_id === 'number') values.subclass_homebrew_id = homebrew.get(values.subclass_homebrew_id) ?? values.subclass_homebrew_id;
    // The save has its own clock, so the original's last long rest means nothing here and must not hold the rest back.
    values.last_long_rest_at = null;
    values.hp_current = values.hp_max;
    const columns = Object.keys(values);
    return Number(
      db
        .prepare(`INSERT INTO character (${columns.join(', ')}) VALUES (${columns.map(() => '?').join(', ')})`)
        .run(...columns.map((c) => values[c] as never)).lastInsertRowid,
    );
  });
  for (const id of copied) rest(db, { campaign_id: targetId, character_id: id, kind: 'long', advance_time: false });
  return copied;
}

/** The copied party in words, the player character first, read off the save's own sheets. */
export function copiedPartySummary(db: Db, campaignId: number): string {
  const rows = db
    .prepare("SELECT name, class, species, level, is_pc FROM character WHERE campaign_id = ? AND (is_pc = 1 OR role = 'companion') ORDER BY is_pc DESC, id")
    .all(campaignId) as Array<{ name: string; class: string | null; species: string; level: number; is_pc: number }>;
  const members: SkirmishMember[] = rows.map((r) => ({
    name: r.name,
    class: r.class ?? r.species,
    level: r.level,
    pc: r.is_pc === 1,
    species: r.species,
    background: '',
  }));
  return members.length > 0 ? describeParty(members) : '';
}
