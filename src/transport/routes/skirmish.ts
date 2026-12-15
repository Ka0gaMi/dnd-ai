import type { Express, Response } from 'express';
import { z } from 'zod';
import { CombatBusyError } from '../../combat/mutex.js';
import { campaignListItem } from '../../core/campaign.js';
import type { Db } from '../../db/connection.js';
import { ownCharacters, plannedParty } from '../../skirmish/copy-character.js';
import { bestiary, difficultyOf, SkirmishRefusal } from '../../skirmish/foes.js';
import { abandon, launchSkirmish, recipeFor, rematch, type Launched } from '../../skirmish/launch.js';
import { getSkirmish, LIMITS, listSkirmishes, scenarioList, skirmishItem } from '../../skirmish/saves.js';
import { SCENARIOS } from '../../skirmish/scenarios.js';

// The limits themselves are checked by checkFoes, so an over-limit list gets a refusal the player can read.
const foesSchema = z.array(z.object({ creature: z.string().trim().min(1).max(80), count: z.number().int() }).strict()).max(50);

const optionsSchema = z.object({ class: z.string().trim().min(1).max(40).optional(), level: z.number().int().optional() }).strict();

const partyFromSchema = z
  .object({ character_id: z.number().int(), companion_ids: z.array(z.number().int()).max(20).optional() })
  .strict();

const launchSchema = z
  .object({
    scenario: z.string().trim().min(1).max(40),
    options: optionsSchema.optional(),
    foes: foesSchema.optional(),
    size: z.enum(LIMITS.sizes).optional(),
    party_from: partyFromSchema.optional(),
  })
  .strict();

const difficultySchema = z
  .object({
    scenario: z.string().trim().min(1).max(40),
    options: optionsSchema.optional(),
    foes: foesSchema.optional(),
    party_from: partyFromSchema.optional(),
  })
  .strict();

const rematchSchema = z.object({ seed: z.enum(['same', 'new']) }).strict();

/** Answers a refused skirmish call with its own status, a busy fight with 409, and lets anything else fail loudly. */
function refuse(res: Response, err: unknown): void {
  if (err instanceof SkirmishRefusal) {
    res.status(err.status).json({ error: err.message });
    return;
  }
  if (err instanceof CombatBusyError) {
    res.status(409).json({ error: err.message });
    return;
  }
  throw err;
}

/** A launched save as the window opens it: the skirmish entry and the campaign as the story shelf reads one. */
function launchedReply(db: Db, launched: Launched) {
  return {
    campaign_id: launched.campaign_id,
    skirmish: skirmishItem(db, getSkirmish(db, launched.skirmish_id)),
    campaign: campaignListItem(db, launched.campaign_id),
  };
}

/** Skirmishes: seeded fights the player launches from the window, plays, replays and leaves, with no one else at the table. */
export default function registerSkirmishRoutes(app: Express, db: Db): void {
  app.get('/api/skirmishes', (_req, res) => {
    res.json({ scenarios: scenarioList(), skirmishes: listSkirmishes(db), limits: LIMITS });
  });

  app.get('/api/skirmishes/characters', (_req, res) => {
    res.json({ characters: ownCharacters(db) });
  });

  app.get('/api/skirmishes/bestiary', (req, res) => {
    const q = typeof req.query.q === 'string' ? req.query.q : '';
    res.json({ creatures: bestiary(q) });
  });

  app.post('/api/skirmishes/difficulty', (req, res) => {
    const parsed = difficultySchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      res.status(400).json({ error: 'bad difficulty request', details: parsed.error.issues });
      return;
    }
    try {
      const recipe = recipeFor(parsed.data);
      // The player's own character and companions are measured at their levels, refused as the launch refuses them.
      const party = recipe.party_from ? plannedParty(db, recipe.party_from) : SCENARIOS[recipe.scenario].party(recipe.options);
      res.json({ difficulty: difficultyOf(party, recipe.foes) });
    } catch (err) {
      refuse(res, err);
    }
  });

  app.post('/api/skirmishes', async (req, res) => {
    const parsed = launchSchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      res.status(400).json({ error: 'bad skirmish request', details: parsed.error.issues });
      return;
    }
    try {
      // The reply goes out as soon as the fight stands, before any foe has acted.
      await launchSkirmish(db, parsed.data, (launched) => res.status(201).json(launchedReply(db, launched)));
    } catch (err) {
      refuse(res, err);
    }
  });

  app.post('/api/skirmishes/:id/rematch', async (req, res) => {
    const id = Number(req.params.id);
    if (!Number.isInteger(id)) {
      res.status(400).json({ error: 'bad skirmish id' });
      return;
    }
    const parsed = rematchSchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      res.status(400).json({ error: 'bad rematch request', details: parsed.error.issues });
      return;
    }
    try {
      await rematch(db, id, parsed.data.seed, (launched) => res.status(201).json(launchedReply(db, launched)));
    } catch (err) {
      refuse(res, err);
    }
  });

  app.post('/api/skirmishes/:id/abandon', async (req, res) => {
    const id = Number(req.params.id);
    if (!Number.isInteger(id)) {
      res.status(400).json({ error: 'bad skirmish id' });
      return;
    }
    try {
      await abandon(db, id);
      res.json({ skirmish: skirmishItem(db, getSkirmish(db, id)) });
    } catch (err) {
      refuse(res, err);
    }
  });
}
