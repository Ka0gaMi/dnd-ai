import type { Express } from 'express';
import type { Db } from '../../db/connection.js';
import { act, ActRefusal, setWatch, sweepAfterReply, windowActionSchema } from '../../combat/act.js';
import { CombatBusyError, tryCombatLock } from '../../combat/mutex.js';

/** The window plays its own party's turn in a fight it runs: move, attack, use and end the turn. */
export default function registerCombatActRoutes(app: Express, db: Db): void {
  app.post('/api/campaigns/:id/combat/act', async (req, res) => {
    const id = Number(req.params.id);
    if (!Number.isInteger(id)) {
      res.status(400).json({ error: 'bad campaign id' });
      return;
    }
    const parsed = windowActionSchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      res.status(400).json({ error: 'bad action', details: parsed.error.issues });
      return;
    }
    const action = parsed.data;
    try {
      if (action.kind === 'watch') {
        // A switch, not a move: it never waits for the lock, so it can be turned off while the engine plays.
        res.json(setWatch(db, id, action.on));
        if (action.on) void tryCombatLock(id, () => sweepAfterReply(db, id)).catch(() => undefined);
        return;
      }
      // The window never queues: a click made while something is resolving is refused, not fired later.
      // The reply goes out once the player's own action is done; the foes' turns then play inside the same lock.
      await tryCombatLock(id, async () => {
        res.json(await act(db, id, action));
        await sweepAfterReply(db, id);
      });
    } catch (err) {
      if (err instanceof ActRefusal) {
        res.status(err.status).json({ error: err.message });
        return;
      }
      if (err instanceof CombatBusyError) {
        res.status(409).json({ error: err.message });
        return;
      }
      throw err;
    }
  });
}
