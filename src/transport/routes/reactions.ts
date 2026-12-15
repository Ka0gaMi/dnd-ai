import type { Express } from 'express';
import type { Db } from '../../db/connection.js';
import { answerPendingReaction, openPendingReactions, ReactionError } from '../../combat/reactions.js';
import { playerReaction } from '../../combat/player-view.js';

/** The player's reaction cards: list the open ones, answer one. Neither waits for the combat lock, which the waiting drive holds. */
export default function registerReactionRoutes(app: Express, db: Db): void {
  app.get('/api/campaigns/:id/reactions', (req, res) => {
    const id = Number(req.params.id);
    if (!Number.isInteger(id)) {
      res.status(400).json({ error: 'That is not a campaign id. Pick a campaign from the list.' });
      return;
    }
    res.json(openPendingReactions(db, id).map((card) => playerReaction(db, card)));
  });

  app.post('/api/reactions/:id/answer', (req, res) => {
    const id = Number(req.params.id);
    if (!Number.isInteger(id)) {
      res.status(400).json({ error: 'That is not a reaction card. Pick one of the open cards.' });
      return;
    }
    const choice = (req.body ?? {}) as { choice?: unknown };
    if (typeof choice.choice !== 'string' || choice.choice.length === 0) {
      res.status(400).json({ error: 'Pick one of the options on the card, or let it go.' });
      return;
    }
    try {
      res.json(playerReaction(db, answerPendingReaction(db, id, choice.choice)));
    } catch (err) {
      if (err instanceof ReactionError) {
        res.status(err.status).json({ error: err.message });
        return;
      }
      throw err;
    }
  });
}
