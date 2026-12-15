import type { Express, Response } from 'express';
import type { Db } from '../../db/connection.js';
import { previewAttack, previewMove, PreviewRefusal } from '../../combat/preview.js';
import { sightNow, unseenNames, unseenWords } from '../../combat/player-view.js';

/** A query value that is a whole number, or null. */
const whole = (value: unknown): number | null =>
  typeof value === 'string' && /^-?\d{1,9}$/.test(value) ? Number(value) : null;

/** Answers a preview, or the refusal that stopped it; a preview never takes or waits on the combat lock. */
function answer(db: Db, campaignId: number, res: Response, run: () => unknown): void {
  try {
    res.json(run());
  } catch (err) {
    if (err instanceof PreviewRefusal) {
      const { sight, combatants } = sightNow(db, campaignId);
      res.status(err.status).json({ error: unseenWords(err.message, unseenNames(sight, combatants)) });
      return;
    }
    throw err;
  }
}

/** What a move or an attack would mean for the active party member, for the window's hover over the battle map. */
export default function registerCombatPreviewRoutes(app: Express, db: Db): void {
  app.get('/api/campaigns/:id/combat/preview/move', (req, res) => {
    const id = whole(req.params.id);
    const actor = whole(req.query.actor);
    const x = whole(req.query.x);
    const y = whole(req.query.y);
    if (id === null || actor === null || x === null || y === null) {
      res.status(400).json({ error: 'actor, x and y must be whole numbers' });
      return;
    }
    answer(db, id, res, () => previewMove(db, id, actor, { x, y }));
  });

  app.get('/api/campaigns/:id/combat/preview/attack', (req, res) => {
    const id = whole(req.params.id);
    const actor = whole(req.query.actor);
    const target = whole(req.query.target);
    const action = req.query.action;
    if (id === null || actor === null || target === null || typeof action !== 'string' || !action.trim() || action.length > 200) {
      res.status(400).json({ error: 'actor and target must be whole numbers and action an attack name' });
      return;
    }
    answer(db, id, res, () => previewAttack(db, id, actor, target, action));
  });
}
