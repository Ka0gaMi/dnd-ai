import type { Express } from 'express';
import type { Db } from '../../db/connection.js';
import { undoLastCombatAction } from '../../combat/engine.js';
import { CombatBusyError, tryCombatLock } from '../../combat/mutex.js';
import { activeEncounter } from '../../combat/state.js';
import { lastSnapshot } from '../../combat/undo.js';

/** A window-run fight keeps only the current party turn's own actions to take back, and says so plainly. */
const WINDOW_FENCE = "Nothing more on this turn can be taken back: the foes' turns and the turns before this one stand. Pick your next move instead.";

/** Taking back the last combat call is the player's button, so it is a route as well as a tool. */
export default function registerCombatUndoRoutes(app: Express, db: Db): void {
  app.post('/api/campaigns/:id/combat/undo', async (req, res) => {
    const id = Number(req.params.id);
    if (!Number.isInteger(id)) {
      res.status(400).json({ error: 'bad campaign id' });
      return;
    }
    try {
      // The tool name stays on the DM side; the window gets a plain note.
      const undone = await tryCombatLock(id, () => {
        const encounter = activeEncounter(db, id);
        if (encounter?.driver === 'window' && !lastSnapshot(db, encounter.id)) return null;
        return { ...undoLastCombatAction(db, id), undone: 'the last action' };
      });
      if (undone) res.json(undone);
      else res.status(409).json({ error: WINDOW_FENCE });
    } catch (err) {
      // An undo in the middle of a call still resolving would take back half of it, so it waits for none.
      if (err instanceof CombatBusyError) {
        res.status(409).json({ error: err.message });
        return;
      }
      res.status(404).json({ error: (err as Error).message });
    }
  });
}
