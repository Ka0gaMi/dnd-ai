// A window-run fight the server died in the middle of: put back as it stood before the interrupted call.
import type { Db } from '../db/connection.js';
import { sweepAfterReply } from './act.js';
import { tryCombatLock } from './mutex.js';
import { letOpenReactionsGo, logLetGoOnRestart } from './reactions.js';
import type { EncounterRow } from './state.js';
import { dropSnapshot, lastSnapshot, restoreSnapshot } from './undo.js';

interface OpenCombatRoll {
  id: number;
  created_at: string;
  context_json: string;
}

export interface RecoveredFight {
  encounter_id: number;
  /** The undo snapshot put back, or null when the interrupted call took none (a fight still being opened). */
  restored_tool: string | null;
  closed_rolls: number[];
}

/**
 * At server start, every active window-run fight left with an unanswered combat roll goes back to the newest
 * undo snapshot (the lock means it is the interrupted call's) and its orphaned rolls are closed; chat-run fights are left alone.
 */
export function recoverInterruptedFights(db: Db): RecoveredFight[] {
  const fights = db
    .prepare("SELECT id, campaign_id FROM encounter WHERE status = 'active' AND driver = 'window'")
    .all() as Array<{ id: number; campaign_id: number }>;
  const recovered: RecoveredFight[] = [];
  for (const fight of fights) {
    const open = (
      db
        .prepare('SELECT id, created_at, context_json FROM pending_roll WHERE campaign_id = ? AND resolved_at IS NULL AND context_json IS NOT NULL')
        .all(fight.campaign_id) as OpenCombatRoll[]
    ).filter((row) => {
      try {
        return (JSON.parse(row.context_json) as { encounter_id?: unknown }).encounter_id === fight.id;
      } catch {
        return false;
      }
    });
    if (open.length === 0) continue;
    const firstAsked = open.map((row) => row.created_at).sort()[0]!;
    // Opening a fight takes no snapshot, so a newer one than the first open roll cannot be the interrupted call's.
    const snapshot = lastSnapshot(db, fight.id);
    const ts = snapshot
      ? (db.prepare('SELECT ts FROM combat_undo WHERE id = ?').get(snapshot.id) as { ts: string }).ts
      : null;
    const restore = snapshot && ts !== null && ts <= firstAsked ? snapshot : null;
    db.transaction(() => {
      if (restore) {
        restoreSnapshot(db, fight.id, restore.snapshot);
        dropSnapshot(db, restore.id);
        // The lines the interrupted call wrote describe something that never finished.
        if (restore.snapshot.log_from !== undefined) {
          db.prepare('DELETE FROM combat_log WHERE encounter_id = ? AND id >= ?').run(fight.id, restore.snapshot.log_from);
        }
      }
      const closed = db.prepare(
        "UPDATE pending_roll SET resolved_at = ?, source = 'auto', result_json = ? WHERE id = ? AND resolved_at IS NULL",
      );
      for (const row of open) closed.run(new Date().toISOString(), JSON.stringify({ cancelled: true, recovered: true }), row.id);
    })();
    recovered.push({ encounter_id: fight.id, restored_tool: restore?.tool ?? null, closed_rolls: open.map((row) => row.id) });
  }
  // A reaction card nobody answered is let go, with a fight-log line saying so, before its fight goes on.
  const asking = db.prepare('SELECT DISTINCT campaign_id FROM pending_reaction WHERE answered_at IS NULL').all() as Array<{ campaign_id: number }>;
  for (const { campaign_id } of asking) {
    for (const card of letOpenReactionsGo(db, campaign_id)) {
      const encounter = db.prepare("SELECT * FROM encounter WHERE id = ? AND status = 'active'").get(card.encounter_id) as EncounterRow | undefined;
      if (encounter) logLetGoOnRestart(db, encounter, card);
    }
  }
  // A fight left on a foe's turn (a restart, a drive error, the step cap) goes on; one waiting on the player is left alone.
  for (const fight of fights) void tryCombatLock(fight.campaign_id, () => sweepAfterReply(db, fight.campaign_id)).catch(() => undefined);
  return recovered;
}
