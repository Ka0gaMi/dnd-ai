// Launching a skirmish: a throwaway save with its party, its record row and a window-run fight; rematch and abandon.
import { sweepAfterReply } from '../combat/act.js';
import { endEncounter, startEncounter } from '../combat/engine.js';
import type { MapSize, Terrain } from '../combat/map.js';
import { withCombatLock, tryCombatLock } from '../combat/mutex.js';
import { activeEncounter } from '../combat/state.js';
import { holdEvents } from '../core/bus.js';
import { createCampaign } from '../core/campaign.js';
import { deleteCampaign } from '../core/campaign-delete.js';
import { randomSeed } from '../core/dice.js';
import { captureCheckpoint } from '../core/rewind.js';
import { updateSettings } from '../core/settings.js';
import type { Db } from '../db/connection.js';
import { copyParty, planCopy, type PartyFrom } from './copy-character.js';
import { checkFoes, SkirmishRefusal } from './foes.js';
import { getSkirmish, lastEncounter } from './saves.js';
import {
  buildParty,
  MAX_LEVEL,
  practiceClasses,
  PRACTICE_DEFAULT,
  SCENARIO_IDS,
  SCENARIOS,
  type ScenarioId,
  type ScenarioOptions,
  type SkirmishFoe,
} from './scenarios.js';

/** Everything needed to build the same fight again. */
export interface SkirmishRecipe {
  scenario: ScenarioId;
  options: ScenarioOptions;
  foes: SkirmishFoe[];
  /** The player picked these foes rather than taking the scenario's own. */
  custom_foes: boolean;
  terrain: Terrain;
  size: MapSize;
  seed: number;
  /** The player's own character, copied from a story campaign each time instead of the scenario's party. */
  party_from?: PartyFrom;
}

export interface LaunchInput {
  scenario: string;
  options?: ScenarioOptions;
  foes?: Array<{ creature: string; count: number }>;
  size?: MapSize;
  party_from?: PartyFrom;
}

export interface Launched {
  skirmish_id: number;
  campaign_id: number;
}

/** Turns the player's launch request into a recipe, refusing anything unknown or over a limit before a row is written. */
export function recipeFor(input: LaunchInput): SkirmishRecipe {
  if (!(SCENARIO_IDS as readonly string[]).includes(input.scenario)) {
    throw new SkirmishRefusal(`There is no skirmish called "${input.scenario}". Pick one of: ${SCENARIO_IDS.join(', ')}.`);
  }
  const scenario = SCENARIOS[input.scenario as ScenarioId];
  let options: ScenarioOptions = {};
  if (scenario.id === 'practice') {
    const wanted = input.options?.class ?? PRACTICE_DEFAULT.class;
    const cls = practiceClasses().find((name) => name.toLowerCase() === wanted.trim().toLowerCase());
    if (!cls) throw new SkirmishRefusal(`"${wanted}" is not a class you can practise with. Pick one of: ${practiceClasses().join(', ')}.`);
    const level = input.options?.level ?? PRACTICE_DEFAULT.level;
    if (!Number.isInteger(level) || level < 1 || level > MAX_LEVEL) {
      throw new SkirmishRefusal(`Pick a level from 1 to ${MAX_LEVEL} for the practice character.`);
    }
    options = { class: cls, level };
  }
  const custom = input.foes !== undefined;
  return {
    scenario: scenario.id,
    options,
    foes: custom ? checkFoes(input.foes!) : scenario.foes(options),
    custom_foes: custom,
    terrain: scenario.terrain,
    size: input.size ?? scenario.size,
    seed: scenario.seed,
    ...(input.party_from
      ? { party_from: { character_id: input.party_from.character_id, companion_ids: [...new Set(input.party_from.companion_ids ?? [])] } }
      : {}),
  };
}

/** The name of the save point a skirmish takes as its fight stands, which a rewind goes back to. */
export const FIGHT_START = 'The start of the fight';

/**
 * Builds the save, its party and its record row in one transaction, then starts the fight under the lock; a failure removes the save.
 * Resolves once the fight stands, after `answer` has run; the foes' first turns then play on under the same lock.
 */
export async function launchRecipe(
  db: Db,
  recipe: SkirmishRecipe,
  answer?: (launched: Launched) => void,
  rematch = false,
): Promise<Launched> {
  const scenario = SCENARIOS[recipe.scenario];
  const built = holdEvents(() =>
    db.transaction((): Launched => {
      // The engine rolls initiative while starting, so the player's dice wait until the fight stands.
      const { campaign_id } = createCampaign(db, {
        name: `Skirmish: ${scenario.title}`,
        story_shape: 'sandbox',
        premise: scenario.description,
        settings: { roll_mode: 'player', player_rolls: 'none' },
      });
      if (recipe.party_from) copyParty(db, campaign_id, recipe.party_from, rematch);
      else buildParty(db, campaign_id, scenario, recipe.options);
      const skirmish = db
        .prepare('INSERT INTO skirmish (campaign_id, scenario, recipe_json, created_at) VALUES (?, ?, ?, ?)')
        .run(campaign_id, recipe.scenario, JSON.stringify(recipe), new Date().toISOString());
      return { skirmish_id: Number(skirmish.lastInsertRowid), campaign_id };
    })(),
  );
  let stood!: () => void;
  const standing = new Promise<void>((resolve) => (stood = resolve));
  const locked = withCombatLock(built.campaign_id, async () => {
    await startEncounter(db, {
      campaign_id: built.campaign_id,
      seed: recipe.seed,
      terrain: recipe.terrain,
      size: recipe.size,
      enemies: recipe.foes.map((f) => ({ creature: f.creature, count: f.count, name: f.name, actions: f.actions })),
      driver: 'window',
    });
    updateSettings(db, built.campaign_id, { player_rolls: 'all' });
    captureCheckpoint(db, built.campaign_id, null, FIGHT_START);
    answer?.(built);
    stood();
    // The reply has gone; a roll or reaction card a foe's turn raises waits here, never in the launch.
    await sweepAfterReply(db, built.campaign_id);
  });
  try {
    await Promise.race([standing, locked]);
  } catch (err) {
    deleteCampaign(db, built.campaign_id);
    if (/no free cell/i.test((err as Error).message)) {
      throw new SkirmishRefusal('These foes do not fit on the map. Pick a larger map or fewer foes, then try again.');
    }
    throw err;
  }
  return built;
}

/** Launches a scenario, with its own foes or the player's, and its own party or a copy of the player's character. */
export function launchSkirmish(db: Db, input: LaunchInput, answer?: (launched: Launched) => void): Promise<Launched> {
  const recipe = recipeFor(input);
  if (recipe.party_from) planCopy(db, recipe.party_from);
  return launchRecipe(db, recipe, answer);
}

/** A fresh save from a finished or abandoned skirmish's recipe, on the same battlefield or a new one; the old save stays. */
export async function rematch(
  db: Db,
  skirmishId: number,
  seed: 'same' | 'new',
  answer?: (launched: Launched) => void,
): Promise<Launched> {
  const row = getSkirmish(db, skirmishId);
  if (lastEncounter(db, row.campaign_id)?.status === 'active') {
    throw new SkirmishRefusal('This fight is still running. Finish it or leave it, then play it again.', 409);
  }
  const recipe = { ...row.recipe, seed: seed === 'same' ? row.recipe.seed : randomSeed() };
  if (recipe.party_from) planCopy(db, recipe.party_from, true);
  return launchRecipe(db, recipe, answer, true);
}

/** Ends a running skirmish fight as 'other', refused as busy while something in it is resolving. */
export async function abandon(db: Db, skirmishId: number): Promise<void> {
  const row = getSkirmish(db, skirmishId);
  await tryCombatLock(row.campaign_id, () => {
    if (!activeEncounter(db, row.campaign_id)) {
      throw new SkirmishRefusal('This fight has already ended. Play it again or pick another skirmish.', 409);
    }
    endEncounter(db, { campaign_id: row.campaign_id, outcome: 'other', summary: 'The party left the field.' });
  });
}
