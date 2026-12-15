import type { Express } from 'express';
import type { Db } from '../../db/connection.js';
import { sweepAfterReply } from '../../combat/act.js';
import { CombatBusyError, tryCombatLock } from '../../combat/mutex.js';
import { RewindError, rewindToCheckpoint } from '../../core/rewind.js';

/** Undo back to the last checkpoint. The player's call, never the DM's, so there is no tool for it. */
export default function registerRewindRoutes(app: Express, db: Db): void {
  app.post('/api/campaigns/:id/rewind', async (req, res) => {
    const id = Number(req.params.id);
    if (!Number.isInteger(id)) {
      res.status(400).json({ error: 'bad campaign id' });
      return;
    }
    try {
      // A rewind replaces the fight, so it waits for nothing that is resolving; a window-run fight then plays on after the reply.
      await tryCombatLock(id, async () => {
        res.json(rewindToCheckpoint(db, id, { forPlayer: true }));
        await sweepAfterReply(db, id);
      });
    } catch (err) {
      if (err instanceof CombatBusyError) {
        res.status(409).json({ error: err.message });
        return;
      }
      // Nothing to rewind to is a 404; anything thrown inside the restore is a failure on our side.
      res.status(err instanceof RewindError ? err.status : 500).json({ error: (err as Error).message });
    }
  });
}
