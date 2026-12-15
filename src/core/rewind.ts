import type { Db } from '../db/connection.js';
import { campaignSnapshot, getCampaign, logEvent, type Briefing } from './campaign.js';
import { letOpenReactionsGo } from '../combat/reactions.js';
import { cancelPendingRolls } from './rolls.js';

type Row = Record<string, unknown>;

/** Parent rows first: restoring in this order means a child never points at a missing parent. */
const TABLES = [
  'session',
  'scene',
  'character',
  'quest',
  'quest_step',
  'canon_fact',
  'glossary_entry',
  'encounter',
  'combatant',
  'effect',
  'combat_log',
  'world_state',
  'world_faith',
  'world_faction',
  'world_agenda',
  'world_event',
  'world_packet',
  'world_attitude',
  'world_visit',
  'world_contest',
  'world_packet_arrival',
  'world_place_state',
] as const;

/** The world tables whose AUTOINCREMENT counters feed seeded dice and so must survive a rewind. */
const WORLD_SEQUENCE_TABLES = [
  'world_faith',
  'world_faction',
  'world_agenda',
  'world_event',
  'world_packet',
  'world_attitude',
] as const;

/** The many-row world tables a v2 snapshot stores column-wise; every other table stays as row objects. */
const COLUMNAR_TABLES = new Set(['world_event', 'world_packet', 'world_packet_arrival']);

const SNAPSHOT_VERSION = 2;

/** Rewind only ever reads the latest checkpoint, so a campaign keeps just its last few. */
const CHECKPOINTS_KEPT = 3;

/** One table as its column names and one value array per row. */
interface ColumnTable {
  columns: string[];
  rows: unknown[][];
}

/** A snapshot with every table decoded to row objects, whichever version wrote it. */
export interface CheckpointSnapshot {
  /** 2 when the heavy world tables were stored column-wise; absent in v1 checkpoints. */
  version?: number;
  last_event_id: number;
  tables: Record<string, Row[]>;
  /** Where the story stood; absent in checkpoints written before scenes were captured. */
  campaign?: { current_session_id: number | null; current_scene_id: number | null };
  /** What the player reads the save point as, such as "The start of the fight"; absent on a scene's own checkpoint. */
  label?: string;
  /** The newest roll and reaction-card ids then, so a rewind drops the fight's later rows; absent in older checkpoints. */
  marks?: FightMarks;
  /** Each realm's excommunication; absent in checkpoints written before faiths. */
  world_realm_excommunication?: Array<{ id: number; excommunicated_until: number | null }>;
  /** The world tables' AUTOINCREMENT high-water marks; absent in older checkpoints. */
  world_sequences?: Record<string, number>;
  /** Who held each county and the claims on them; absent in checkpoints written before counties changed hands. */
  world_counties?: { holders: CountyHolder[]; claims: Row[] };
  /** Each realm's liege link and each duchy's seat; absent in checkpoints written before they could change. */
  world_hierarchy?: { realms: RealmLiege[]; duchies: DuchySeat[] };
}

interface FightMarks {
  roll: number;
  pending_reaction: number;
}

interface CountyHolder {
  id: number;
  realm_id: number;
  duchy_id: number | null;
  is_march: number;
}

interface RealmLiege {
  id: number;
  liege_realm_id: number | null;
}

interface DuchySeat {
  id: number;
  seat_place_id: number | null;
}

export interface CheckpointRow {
  id: number;
  campaign_id: number;
  scene_id: number | null;
  created_at: string;
  snapshot_json: string;
}

const nowIso = (): string => new Date().toISOString();

/**
 * Everything a rewind puts back: the sessions and scenes, the party, the quests, the canon, the
 * glossary and any live fight.
 */
export function captureCheckpoint(db: Db, campaignId: number, sceneId: number | null, label?: string): number {
  const campaign = getCampaign(db, campaignId);
  const encounters = db
    .prepare("SELECT * FROM encounter WHERE campaign_id = ? AND status = 'active'")
    .all(campaignId) as Row[];
  const encounterIds = encounters.map((e) => e.id as number);
  const snapshot: CheckpointSnapshot = {
    last_event_id: (db.prepare('SELECT MAX(id) AS id FROM event WHERE campaign_id = ?').get(campaignId) as {
      id: number | null;
    }).id ?? 0,
    campaign: { current_session_id: campaign.current_session_id, current_scene_id: campaign.current_scene_id },
    ...(label ? { label } : {}),
    marks: { roll: newestId(db, 'roll'), pending_reaction: newestId(db, 'pending_reaction') },
    tables: {
      session: db.prepare('SELECT * FROM session WHERE campaign_id = ?').all(campaignId) as Row[],
      scene: db.prepare('SELECT * FROM scene WHERE campaign_id = ?').all(campaignId) as Row[],
      character: db.prepare('SELECT * FROM character WHERE campaign_id = ?').all(campaignId) as Row[],
      quest: db.prepare('SELECT * FROM quest WHERE campaign_id = ?').all(campaignId) as Row[],
      quest_step: db
        .prepare('SELECT * FROM quest_step WHERE quest_id IN (SELECT id FROM quest WHERE campaign_id = ?)')
        .all(campaignId) as Row[],
      canon_fact: db.prepare('SELECT * FROM canon_fact WHERE campaign_id = ?').all(campaignId) as Row[],
      glossary_entry: db.prepare('SELECT * FROM glossary_entry WHERE campaign_id = ?').all(campaignId) as Row[],
      encounter: encounters,
      combatant: childRows(db, 'combatant', encounterIds),
      effect: childRows(db, 'effect', encounterIds),
      combat_log: childRows(db, 'combat_log', encounterIds),
      world_state: db.prepare('SELECT * FROM world_state WHERE campaign_id = ?').all(campaignId) as Row[],
      world_faith: db.prepare('SELECT * FROM world_faith WHERE campaign_id = ?').all(campaignId) as Row[],
      world_faction: db.prepare('SELECT * FROM world_faction WHERE campaign_id = ?').all(campaignId) as Row[],
      world_agenda: db.prepare('SELECT * FROM world_agenda WHERE campaign_id = ?').all(campaignId) as Row[],
      world_event: db.prepare('SELECT * FROM world_event WHERE campaign_id = ?').all(campaignId) as Row[],
      world_packet: db.prepare('SELECT * FROM world_packet WHERE campaign_id = ?').all(campaignId) as Row[],
      world_attitude: db.prepare('SELECT * FROM world_attitude WHERE campaign_id = ?').all(campaignId) as Row[],
      world_visit: db.prepare('SELECT * FROM world_visit WHERE campaign_id = ?').all(campaignId) as Row[],
      world_contest: db.prepare('SELECT * FROM world_contest WHERE campaign_id = ?').all(campaignId) as Row[],
      world_packet_arrival: db
        .prepare('SELECT * FROM world_packet_arrival WHERE packet_id IN (SELECT id FROM world_packet WHERE campaign_id = ?)')
        .all(campaignId) as Row[],
      world_place_state: db.prepare('SELECT * FROM world_place_state WHERE campaign_id = ?').all(campaignId) as Row[],
    },
    world_realm_excommunication: db
      .prepare('SELECT id, excommunicated_until FROM world_realm WHERE campaign_id = ?')
      .all(campaignId) as Array<{ id: number; excommunicated_until: number | null }>,
    world_sequences: worldSequences(db),
    world_counties: {
      holders: db
        .prepare('SELECT id, realm_id, duchy_id, is_march FROM world_county WHERE campaign_id = ?')
        .all(campaignId) as CountyHolder[],
      claims: db.prepare('SELECT * FROM world_claim WHERE campaign_id = ?').all(campaignId) as Row[],
    },
    world_hierarchy: {
      realms: db
        .prepare('SELECT id, liege_realm_id FROM world_realm WHERE campaign_id = ?')
        .all(campaignId) as RealmLiege[],
      duchies: db
        .prepare('SELECT id, seat_place_id FROM world_duchy WHERE campaign_id = ?')
        .all(campaignId) as DuchySeat[],
    },
  };
  return db.transaction(() => {
    const id = Number(
      db
        .prepare('INSERT INTO checkpoint (campaign_id, scene_id, created_at, snapshot_json) VALUES (?, ?, ?, ?)')
        .run(campaignId, sceneId, nowIso(), encodeSnapshot(snapshot)).lastInsertRowid,
    );
    db.prepare(
      `DELETE FROM checkpoint WHERE campaign_id = ?
         AND id NOT IN (SELECT id FROM checkpoint WHERE campaign_id = ? ORDER BY id DESC LIMIT ?)`,
    ).run(campaignId, campaignId, CHECKPOINTS_KEPT);
    return id;
  })();
}

/** Writes a v2 snapshot: the heavy world tables column-wise, everything else as captured. */
function encodeSnapshot(snapshot: CheckpointSnapshot): string {
  const tables: Record<string, Row[] | ColumnTable> = {};
  for (const [table, rows] of Object.entries(snapshot.tables)) {
    const columns = Object.keys(rows[0] ?? {});
    tables[table] = COLUMNAR_TABLES.has(table)
      ? { columns, rows: rows.map((row) => columns.map((column) => row[column])) }
      : rows;
  }
  return JSON.stringify({ version: SNAPSHOT_VERSION, ...snapshot, tables });
}

/** Reads a v1 snapshot (row objects throughout) or a v2 one, telling the two table forms apart by shape. */
function decodeSnapshot(json: string): CheckpointSnapshot {
  const stored = JSON.parse(json) as Omit<CheckpointSnapshot, 'tables'> & { tables: Record<string, Row[] | ColumnTable> };
  const tables: Record<string, Row[]> = {};
  for (const [table, value] of Object.entries(stored.tables)) {
    tables[table] = Array.isArray(value)
      ? value
      : value.rows.map((row) => Object.fromEntries(value.columns.map((column, index) => [column, row[index]])));
  }
  return { ...stored, tables };
}

export function latestCheckpoint(db: Db, campaignId: number): CheckpointRow | undefined {
  return db.prepare('SELECT * FROM checkpoint WHERE campaign_id = ? ORDER BY id DESC LIMIT 1').get(campaignId) as
    | CheckpointRow
    | undefined;
}

export interface RewindResult {
  checkpoint_id: number;
  checkpoint_at: string;
  /** The save point's own name, when it has one. */
  label: string | null;
  scene_id: number | null;
  reverted_events: number;
  cancelled_rolls: number;
  briefing: Briefing;
}

/** Carries the HTTP status the rewind route answers with; anything else is a failed restore. */
export class RewindError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
  }
}

/**
 * Puts the campaign back to its last checkpoint. Everything that happened since stays in the event
 * ledger, marked reverted, so the ledger is still a true record of the session. The briefing is the
 * DM's unless the caller passes `forPlayer`, which the player's rewind route does.
 */
export function rewindToCheckpoint(
  db: Db,
  campaignId: number,
  options: { forPlayer?: boolean } = {},
): RewindResult {
  const known = db.prepare('SELECT id FROM campaign WHERE id = ?').get(campaignId);
  if (!known) throw new RewindError(`No campaign with id ${campaignId}.`, 404);
  const checkpoint = latestCheckpoint(db, campaignId);
  if (!checkpoint) throw new RewindError(`Campaign ${campaignId} has no checkpoint to rewind to.`, 404);
  const snapshot = decodeSnapshot(checkpoint.snapshot_json);

  let cleared: number[] = [];
  const reverted = db.transaction(() => {
    // Rows come back parent-first but are deleted child-first; deferring lets both orders be legal.
    db.pragma('defer_foreign_keys = ON');
    // A checkpoint that predates faiths has no links to restore, so the links now held are kept.
    const preFaithWorld = snapshot.tables.world_state !== undefined && snapshot.tables.world_faith === undefined;
    const preservedLinks = preFaithWorld ? factionFaithLinks(db, campaignId) : [];
    cleared = clearCombat(db, campaignId, snapshot.tables.encounter ?? [], snapshot.marks);
    db.prepare('DELETE FROM quest_step WHERE quest_id IN (SELECT id FROM quest WHERE campaign_id = ?)').run(campaignId);
    db.prepare('DELETE FROM quest WHERE campaign_id = ?').run(campaignId);
    db.prepare('DELETE FROM canon_fact WHERE campaign_id = ?').run(campaignId);
    db.prepare('DELETE FROM glossary_entry WHERE campaign_id = ?').run(campaignId);
    dropLaterRows(db, campaignId, snapshot);
    // A checkpoint taken before the world tables existed must leave the living world untouched.
    if (snapshot.tables.world_state !== undefined) {
      // Place states cite world events and faiths, so they go with the world; a checkpoint without them had none.
      db.prepare('DELETE FROM world_place_state WHERE campaign_id = ?').run(campaignId);
      db.prepare(
        'DELETE FROM world_packet_arrival WHERE packet_id IN (SELECT id FROM world_packet WHERE campaign_id = ?)',
      ).run(campaignId);
      db.prepare('DELETE FROM world_packet WHERE campaign_id = ?').run(campaignId);
      db.prepare('DELETE FROM world_attitude WHERE campaign_id = ?').run(campaignId);
      db.prepare('DELETE FROM world_event WHERE campaign_id = ?').run(campaignId);
      db.prepare('DELETE FROM world_agenda WHERE campaign_id = ?').run(campaignId);
      db.prepare('DELETE FROM world_faction WHERE campaign_id = ?').run(campaignId);
      db.prepare('DELETE FROM world_visit WHERE campaign_id = ?').run(campaignId);
      db.prepare('DELETE FROM world_state WHERE campaign_id = ?').run(campaignId);
    }
    // A checkpoint that predates faiths keeps them; only one that captured them may clear them.
    if (snapshot.tables.world_faith !== undefined) {
      db.prepare('DELETE FROM world_contest WHERE campaign_id = ?').run(campaignId);
      db.prepare('DELETE FROM world_faith WHERE campaign_id = ?').run(campaignId);
    }
    for (const table of TABLES) insertRows(db, table, snapshot.tables[table] ?? []);
    if (preFaithWorld) restorePreFaithLinks(db, campaignId, preservedLinks);
    if (snapshot.world_realm_excommunication !== undefined) {
      restoreExcommunication(db, campaignId, snapshot.world_realm_excommunication);
    }
    if (snapshot.world_sequences !== undefined) restoreWorldSequences(db, snapshot.world_sequences);
    if (snapshot.world_counties !== undefined) restoreCounties(db, campaignId, snapshot.world_counties);
    if (snapshot.world_hierarchy !== undefined) {
      restoreHierarchy(db, campaignId, snapshot.world_hierarchy);
      dropLaterRealms(db, campaignId, snapshot.world_hierarchy.realms);
    }
    if (snapshot.campaign) {
      db.prepare('UPDATE campaign SET current_session_id = ?, current_scene_id = ? WHERE id = ?').run(
        snapshot.campaign.current_session_id,
        snapshot.campaign.current_scene_id,
        campaignId,
      );
    }
    return db
      .prepare('UPDATE event SET reverted = 1 WHERE campaign_id = ? AND id > ? AND reverted = 0')
      .run(campaignId, snapshot.last_event_id).changes;
  })();

  const cancelled = cancelPendingRolls(db, campaignId);
  // A card the restored fight still holds open has nothing waiting on it any more, so it is let go.
  for (const encounterId of cleared) letOpenReactionsGo(db, campaignId, encounterId);
  logEvent(db, {
    campaign_id: campaignId,
    kind: 'rewind',
    text: `Rewound to the checkpoint of ${checkpoint.created_at}; ${reverted} later event(s) reverted.`,
    payload: { checkpoint_id: checkpoint.id, reverted_events: reverted, cancelled_rolls: cancelled },
  });

  return {
    checkpoint_id: checkpoint.id,
    checkpoint_at: checkpoint.created_at,
    label: snapshot.label ?? null,
    scene_id: checkpoint.scene_id,
    reverted_events: reverted,
    cancelled_rolls: cancelled,
    briefing: campaignSnapshot(db, campaignId, options),
  };
}

/** The ids in a snapshot table as a SQL list; -1 stands in for none, so NOT IN stays valid SQL. */
const idList = (rows: Row[]): string => (rows.length ? rows.map((r) => Number(r.id)).join(',') : '-1');

/**
 * Characters, scenes and sessions created after the checkpoint are gone: a PC rolled up since must
 * not survive the rewind, and a later scene must not show up as the story so far. The reverted events
 * and any fight already over keep their text but lose the pointer to a row that no longer exists.
 */
function dropLaterRows(db: Db, campaignId: number, snapshot: CheckpointSnapshot): void {
  const characters = idList(snapshot.tables.character ?? []);
  db.prepare(
    `UPDATE combatant SET character_id = NULL
     WHERE character_id IN (SELECT id FROM character WHERE campaign_id = ?) AND character_id NOT IN (${characters})`,
  ).run(campaignId);
  db.prepare(`DELETE FROM character WHERE campaign_id = ? AND id NOT IN (${characters})`).run(campaignId);

  // A checkpoint written before scenes were captured has neither table; it can only restore what it holds.
  if (!snapshot.tables.scene || !snapshot.tables.session) return;
  const scenes = idList(snapshot.tables.scene);
  const sessions = idList(snapshot.tables.session);
  db.prepare(`UPDATE event SET scene_id = NULL WHERE campaign_id = ? AND scene_id NOT IN (${scenes})`).run(campaignId);
  db.prepare(`UPDATE event SET session_id = NULL WHERE campaign_id = ? AND session_id NOT IN (${sessions})`).run(
    campaignId,
  );
  db.prepare(`UPDATE encounter SET scene_id = NULL WHERE campaign_id = ? AND scene_id NOT IN (${scenes})`).run(
    campaignId,
  );
  db.prepare(`DELETE FROM scene WHERE campaign_id = ? AND id NOT IN (${scenes})`).run(campaignId);
  db.prepare(`DELETE FROM session WHERE campaign_id = ? AND id NOT IN (${sessions})`).run(campaignId);
}

function childRows(db: Db, table: string, encounterIds: number[]): Row[] {
  if (!encounterIds.length) return [];
  return db.prepare(`SELECT * FROM ${table} WHERE encounter_id IN (${encounterIds.join(',')})`).all() as Row[];
}

/** The highest id a table has handed out so far, 0 when it is empty. */
function newestId(db: Db, table: 'roll' | 'pending_reaction'): number {
  return (db.prepare(`SELECT COALESCE(MAX(id), 0) AS id FROM ${table}`).get() as { id: number }).id;
}

/**
 * Only the fight that was running then and the one running now are touched; ended fights are history.
 * Their undo history, and the rolls and reaction cards made since the checkpoint, go with them; answers the ids cleared.
 */
function clearCombat(db: Db, campaignId: number, snapshotEncounters: Row[], marks: FightMarks | undefined): number[] {
  const active = (
    db.prepare("SELECT id FROM encounter WHERE campaign_id = ? AND status = 'active'").all(campaignId) as Array<{
      id: number;
    }>
  ).map((e) => e.id);
  const restored = snapshotEncounters.map((e) => Number(e.id));
  const ids = [...new Set([...active, ...restored])];
  if (!ids.length) return [];
  const list = ids.join(',');
  for (const table of ['effect', 'combat_log', 'combat_undo', 'combatant']) {
    db.prepare(`DELETE FROM ${table} WHERE encounter_id IN (${list})`).run();
  }
  // An older checkpoint has no marks: a fight it restores keeps its rows, and one that is gone loses them all.
  const gone = ids.filter((id) => !restored.includes(id)).join(',') || '-1';
  const since = (table: 'roll' | 'pending_reaction'): string =>
    marks ? `encounter_id IN (${list}) AND id > ${Number(marks[table])}` : `encounter_id IN (${gone})`;
  db.prepare(`DELETE FROM pending_reaction WHERE ${since('pending_reaction')}`).run();
  db.prepare(`DELETE FROM roll WHERE ${since('roll')}`).run();
  db.prepare(`DELETE FROM encounter WHERE id IN (${list})`).run();
  return restored;
}

function insertRows(db: Db, table: string, rows: Row[]): void {
  for (const row of rows) {
    const columns = Object.keys(row);
    const statement = db.prepare(
      `INSERT OR REPLACE INTO ${table} (${columns.join(', ')}) VALUES (${columns.map(() => '?').join(', ')})`,
    );
    statement.run(columns.map((c) => row[c] as never));
  }
}

/** The AUTOINCREMENT high-water mark of each world table that uses one, keyed by table name. */
function worldSequences(db: Db): Record<string, number> {
  const placeholders = WORLD_SEQUENCE_TABLES.map(() => '?').join(', ');
  const rows = db
    .prepare(`SELECT name, seq FROM sqlite_sequence WHERE name IN (${placeholders})`)
    .all(...WORLD_SEQUENCE_TABLES) as Array<{ name: string; seq: number }>;
  return Object.fromEntries(rows.map((row) => [row.name, row.seq]));
}

interface FaithLink {
  id: number;
  faith_id: number | null;
  influence: string | null;
}

/** Every faction's faith link in the campaign, read before a rewind deletes and reinserts factions. */
function factionFaithLinks(db: Db, campaignId: number): FaithLink[] {
  return db
    .prepare('SELECT id, faith_id, influence FROM world_faction WHERE campaign_id = ?')
    .all(campaignId) as FaithLink[];
}

/** A pre-faith checkpoint carries no links, so surviving factions keep theirs and orphaned heresies go. */
function restorePreFaithLinks(db: Db, campaignId: number, links: FaithLink[]): void {
  for (const link of links) {
    db.prepare('UPDATE world_faction SET faith_id = ?, influence = ? WHERE id = ? AND campaign_id = ?').run(
      link.faith_id,
      link.influence,
      link.id,
      campaignId,
    );
  }
  const orphans = `SELECT id FROM world_faith
      WHERE campaign_id = ? AND heresy_of IS NOT NULL
        AND id NOT IN (SELECT faith_id FROM world_faction WHERE campaign_id = ? AND faith_id IS NOT NULL)`;
  db.prepare(`DELETE FROM world_contest WHERE campaign_id = ? AND faith_id IN (${orphans})`).run(
    campaignId,
    campaignId,
    campaignId,
  );
  db.prepare(`DELETE FROM world_faith WHERE id IN (${orphans})`).run(campaignId, campaignId);
}

/** Puts each realm's excommunication back; world_realm rows are never reinserted, and only dropLaterRealms deletes any. */
function restoreExcommunication(
  db: Db,
  campaignId: number,
  rows: Array<{ id: number; excommunicated_until: number | null }>,
): void {
  for (const row of rows) {
    db.prepare('UPDATE world_realm SET excommunicated_until = ? WHERE id = ? AND campaign_id = ?').run(
      row.excommunicated_until,
      row.id,
      campaignId,
    );
  }
}

/** Puts the world tables' AUTOINCREMENT counters back so a replay draws the same ids. */
function restoreWorldSequences(db: Db, captured: Record<string, number>): void {
  for (const table of WORLD_SEQUENCE_TABLES) {
    const seq = captured[table];
    if (seq === undefined) continue;
    // sqlite_sequence is global, so never drop it below the highest id another campaign still holds.
    const maxRow = db.prepare(`SELECT MAX(id) AS id FROM ${table}`).get() as { id: number | null };
    const next = Math.max(seq, maxRow.id ?? 0);
    const changed = db.prepare('UPDATE sqlite_sequence SET seq = ? WHERE name = ?').run(next, table).changes;
    if (changed === 0) db.prepare('INSERT INTO sqlite_sequence (name, seq) VALUES (?, ?)').run(table, next);
  }
}

/** Puts holders and claims back only for counties that still exist, so a recomputed map is left alone. */
function restoreCounties(
  db: Db,
  campaignId: number,
  captured: NonNullable<CheckpointSnapshot['world_counties']>,
): void {
  const update = db.prepare('UPDATE world_county SET realm_id = ?, duchy_id = ?, is_march = ? WHERE id = ? AND campaign_id = ?');
  const restored = new Set(
    captured.holders
      .filter((row) => update.run(row.realm_id, row.duchy_id, row.is_march, row.id, campaignId).changes > 0)
      .map((row) => row.id),
  );
  if (restored.size === 0) return;
  db.prepare(`DELETE FROM world_claim WHERE campaign_id = ? AND county_id IN (${[...restored].join(',')})`).run(campaignId);
  insertRows(db, 'world_claim', captured.claims.filter((row) => restored.has(Number(row.county_id))));
}

/** Puts each realm's liege link and each duchy's seat back; rows that no longer exist are left alone. */
function restoreHierarchy(
  db: Db,
  campaignId: number,
  captured: NonNullable<CheckpointSnapshot['world_hierarchy']>,
): void {
  const setLiege = db.prepare('UPDATE world_realm SET liege_realm_id = ? WHERE id = ? AND campaign_id = ?');
  for (const row of captured.realms) setLiege.run(row.liege_realm_id, row.id, campaignId);
  const setSeat = db.prepare('UPDATE world_duchy SET seat_place_id = ? WHERE id = ? AND campaign_id = ?');
  for (const row of captured.duchies) setSeat.run(row.seat_place_id, row.id, campaignId);
}

/** Drops realms the checkpoint did not hold, such as a house's lordship made since, once no row points at them. */
function dropLaterRealms(db: Db, campaignId: number, captured: RealmLiege[]): void {
  db.prepare(
    `DELETE FROM world_realm WHERE campaign_id = ? AND id NOT IN (SELECT value FROM json_each(?))
       AND NOT EXISTS (SELECT 1 FROM world_county WHERE realm_id = world_realm.id)
       AND NOT EXISTS (SELECT 1 FROM world_duchy WHERE realm_id = world_realm.id)
       AND NOT EXISTS (SELECT 1 FROM world_claim WHERE claimant_realm_id = world_realm.id)
       AND NOT EXISTS (SELECT 1 FROM world_faction WHERE realm_id = world_realm.id)
       AND NOT EXISTS (SELECT 1 FROM world_contest WHERE realm_id = world_realm.id)
       AND NOT EXISTS (SELECT 1 FROM world_attitude WHERE realm_id = world_realm.id)
       AND NOT EXISTS (SELECT 1 FROM world_realm AS vassal WHERE vassal.liege_realm_id = world_realm.id)`,
  ).run(campaignId, JSON.stringify(captured.map((row) => row.id)));
}
