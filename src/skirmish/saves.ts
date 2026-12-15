// Reading skirmish saves: the record row, its fight's state and the listing the window shows.
import type { EncounterRow } from '../combat/state.js';
import { campaignListItem } from '../core/campaign.js';
import type { Db } from '../db/connection.js';
import { copiedPartySummary } from './copy-character.js';
import { difficultyOf, FOE_LIMITS, SkirmishRefusal, type DifficultyWord } from './foes.js';
import type { SkirmishRecipe } from './launch.js';
import { fightRecord, type FightRecord } from './record.js';
import { MAX_LEVEL, practiceClasses, PRACTICE_DEFAULT, SCENARIO_IDS, SCENARIOS, type SkirmishFoe } from './scenarios.js';

export interface SkirmishRow {
  id: number;
  campaign_id: number;
  scenario: string;
  recipe: SkirmishRecipe;
  created_at: string;
}

/** The skirmish row whose save still exists; a missing or deleted one is refused with 404. */
export function getSkirmish(db: Db, id: number): SkirmishRow {
  const row = db
    .prepare(
      'SELECT s.id, s.campaign_id, s.scenario, s.recipe_json, s.created_at FROM skirmish s JOIN campaign c ON c.id = s.campaign_id WHERE s.id = ? AND c.deleted_at IS NULL',
    )
    .get(id) as (Omit<SkirmishRow, 'recipe'> & { recipe_json: string }) | undefined;
  if (!row) throw new SkirmishRefusal(`There is no skirmish ${id}. Pick one from the skirmish list.`, 404);
  const { recipe_json, ...rest } = row;
  return { ...rest, recipe: JSON.parse(recipe_json) as SkirmishRecipe };
}

/** The save's newest fight, running or ended. */
export function lastEncounter(db: Db, campaignId: number): EncounterRow | undefined {
  return db.prepare('SELECT * FROM encounter WHERE campaign_id = ? ORDER BY id DESC LIMIT 1').get(campaignId) as EncounterRow | undefined;
}

/** A foe list in words: "Troll (3), Fire Giant (2)", with the practice target's own name. */
export function describeFoes(foes: SkirmishFoe[]): string {
  return foes.map((f) => `${f.name ?? f.creature}${f.count > 1 ? ` (${f.count})` : ''}`).join(', ');
}

export interface SkirmishItem {
  id: number;
  campaign_id: number;
  scenario: string;
  title: string;
  created_at: string;
  seed: number;
  party: string;
  foes: string;
  custom_foes: boolean;
  state: 'running' | 'ended';
  record: FightRecord | null;
  /** The save as the story shelf reads a campaign. */
  campaign: ReturnType<typeof campaignListItem>;
}

/** One saved skirmish as the window lists it: what it is, whether its fight runs, and the record once it has ended. */
export function skirmishItem(db: Db, row: SkirmishRow): SkirmishItem {
  const scenario = SCENARIOS[row.recipe.scenario];
  const encounter = lastEncounter(db, row.campaign_id);
  return {
    id: row.id,
    campaign_id: row.campaign_id,
    scenario: row.scenario,
    title: scenario.title,
    created_at: row.created_at,
    seed: row.recipe.seed,
    party: row.recipe.party_from ? copiedPartySummary(db, row.campaign_id) : scenario.party_summary(row.recipe.options),
    foes: row.recipe.custom_foes ? describeFoes(row.recipe.foes) : scenario.foes_summary,
    custom_foes: row.recipe.custom_foes,
    state: encounter?.status === 'active' ? 'running' : 'ended',
    record: encounter ? fightRecord(db, encounter) : null,
    campaign: campaignListItem(db, row.campaign_id),
  };
}

/** Every skirmish save that still exists, newest first. */
export function listSkirmishes(db: Db): SkirmishItem[] {
  const ids = db
    .prepare('SELECT s.id FROM skirmish s JOIN campaign c ON c.id = s.campaign_id WHERE c.deleted_at IS NULL ORDER BY s.id DESC')
    .all() as Array<{ id: number }>;
  return ids.map(({ id }) => skirmishItem(db, getSkirmish(db, id)));
}

export interface ScenarioItem {
  id: string;
  title: string;
  description: string;
  party: string;
  foes: string;
  difficulty: DifficultyWord;
  /** Only the practice scenario: the classes and levels it may be launched with. */
  choices?: { classes: string[]; level: { min: number; max: number }; default: { class: string; level: number } };
}

/** The scenarios on offer, each with the SRD's word for how hard its own fight is. */
export function scenarioList(): ScenarioItem[] {
  return SCENARIO_IDS.map((id) => {
    const s = SCENARIOS[id];
    return {
      id,
      title: s.title,
      description: s.description,
      party: s.party_summary({}),
      foes: s.foes_summary,
      difficulty: difficultyOf(s.party({}), s.foes({})),
      ...(id === 'practice'
        ? { choices: { classes: practiceClasses(), level: { min: 1, max: MAX_LEVEL }, default: { ...PRACTICE_DEFAULT } } }
        : {}),
    };
  });
}

export const LIMITS = { foes: FOE_LIMITS, sizes: ['small', 'medium', 'large'] as const };
