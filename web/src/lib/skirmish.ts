// Skirmishes in the window: the typed client for the skirmish routes and the launcher page's pure logic.
import type { Crumb } from '../shell/router';
import { strings } from '../shell/strings';
import { Previewer } from './act';
import { requests } from './api';
import type { CampaignListItem } from './types';

/** The SRD's own word for how hard an encounter is, as the server measures it. */
export type Difficulty = 'Low' | 'Moderate' | 'High' | 'Beyond High';
export type MapSize = 'small' | 'medium' | 'large';
export type Battlefield = 'same' | 'new';

export interface ScenarioChoices {
  classes: string[];
  level: { min: number; max: number };
  default: { class: string; level: number };
}

export interface ScenarioItem {
  id: string;
  title: string;
  description: string;
  party: string;
  foes: string;
  difficulty: Difficulty;
  /** Only the practice yard: the classes and levels it may be launched with. */
  choices?: ScenarioChoices;
}

export interface RecordCombatant {
  id: number;
  name: string;
  team: 'party' | 'enemy' | 'neutral';
  damage_dealt: number;
  damage_taken: number;
  healed: number;
  alive: boolean;
}

export interface FightRecord {
  outcome: 'victory' | 'retreat' | 'defeat' | 'other' | null;
  rounds: number;
  combatants: RecordCombatant[];
  biggest_hit: { by: string; on: string; amount: number } | null;
  dropped: string[];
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
  campaign: CampaignListItem;
}

export interface FoeLimits {
  per_entry: number;
  total: number;
  entries: number;
}

export interface SkirmishList {
  scenarios: ScenarioItem[];
  /** Newest first. */
  skirmishes: SkirmishItem[];
  limits: { foes: FoeLimits; sizes: MapSize[] };
}

export interface BestiaryCreature {
  name: string;
  cr: number;
  type: string;
  size: string;
}

export interface OwnCompanion {
  character_id: number;
  name: string;
  level: number;
  class: string;
}

/** One of the player's characters from a story campaign, with the companions that travel with it. */
export interface OwnCharacter extends OwnCompanion {
  campaign_id: number;
  campaign_name: string;
  companions: OwnCompanion[];
}

export interface FoePick {
  creature: string;
  count: number;
}

export interface PartyFrom {
  character_id: number;
  companion_ids: number[];
}

export interface LaunchBody {
  scenario: string;
  options?: { class?: string; level?: number };
  foes?: FoePick[];
  size?: MapSize;
  party_from?: PartyFrom;
}

export type DifficultyBody = Pick<LaunchBody, 'scenario' | 'options' | 'foes'>;

export interface Launched {
  campaign_id: number;
  skirmish: SkirmishItem;
  campaign: CampaignListItem;
}

// --- the client ------------------------------------------------------------------------------------------------

export const getSkirmishes = () => requests.getJson<SkirmishList>('/api/skirmishes');
export const searchBestiary = (query: string) =>
  requests
    .getJson<{ creatures: BestiaryCreature[] }>(`/api/skirmishes/bestiary?q=${encodeURIComponent(query)}`)
    .then((answer) => answer.creatures);
export const getOwnCharacters = () =>
  requests.getJson<{ characters: OwnCharacter[] }>('/api/skirmishes/characters').then((answer) => answer.characters);
export const askDifficulty = (body: DifficultyBody) =>
  requests.postChecked<{ difficulty: Difficulty }>('/api/skirmishes/difficulty', body).then((answer) => answer.difficulty);
export const launchSkirmish = (body: LaunchBody) => requests.postChecked<Launched>('/api/skirmishes', body);
export const rematchSkirmish = (id: number, battlefield: Battlefield) =>
  requests.postChecked<Launched>(`/api/skirmishes/${id}/rematch`, rematchBody(battlefield));
export const abandonSkirmish = (id: number) =>
  requests.postChecked<{ skirmish: SkirmishItem }>(`/api/skirmishes/${id}/abandon`, {});

/** The player's characters, or null when the route fails or is missing, so the page hides that option and nothing else. */
export function loadOwnCharacters(load: () => Promise<OwnCharacter[]> = getOwnCharacters): Promise<OwnCharacter[] | null> {
  return load().then(
    (list) => (Array.isArray(list) ? list : null),
    () => null,
  );
}

/** The scenarios as the page lists them: the tutorial first, as the place to start, the rest in the server's order. */
export function orderScenarios(scenarios: ScenarioItem[]): ScenarioItem[] {
  return [...scenarios.filter((s) => s.id === 'tutorial'), ...scenarios.filter((s) => s.id !== 'tutorial')];
}

/** Whether "Bring my own character" is offered at all. */
export const ownCharacterOffered = (characters: OwnCharacter[] | null): characters is OwnCharacter[] =>
  characters !== null && characters.length > 0;

// --- the form and its request bodies ------------------------------------------------------------------------------

/** Everything the player chose for one launch. */
export interface SetupForm {
  scenario: ScenarioItem;
  /** The practice yard's class and level; ignored for every other scenario. */
  practice: { class: string; level: number } | null;
  /** Empty: the scenario's own foes. */
  foes: FoePick[];
  /** Null: the scenario's own map size. */
  size: MapSize | null;
  partyFrom: PartyFrom | null;
}

/** A fresh form for a scenario: its own foes, map and party, and the practice yard's default class and level. */
export function freshForm(scenario: ScenarioItem): SetupForm {
  return {
    scenario,
    practice: scenario.choices ? { ...scenario.choices.default } : null,
    foes: [],
    size: null,
    partyFrom: null,
  };
}

/** The practice options to send, or none: only the practice yard takes them, and not with the player's own character. */
function optionsOf(form: SetupForm): LaunchBody['options'] | undefined {
  if (!form.scenario.choices || !form.practice || form.partyFrom) return undefined;
  return { class: form.practice.class, level: form.practice.level };
}

/** The launch request for the form: only what the player changed goes with the scenario. */
export function launchBody(form: SetupForm): LaunchBody {
  const body: LaunchBody = { scenario: form.scenario.id };
  const options = optionsOf(form);
  if (options) body.options = options;
  if (form.foes.length > 0) body.foes = form.foes.map((foe) => ({ creature: foe.creature, count: foe.count }));
  if (form.size) body.size = form.size;
  if (form.partyFrom) {
    body.party_from = { character_id: form.partyFrom.character_id, companion_ids: [...form.partyFrom.companion_ids] };
  }
  return body;
}

/** The difficulty question for the form, or null when the scenario's listed word already answers it. */
export function difficultyBody(form: SetupForm): DifficultyBody | null {
  const options = optionsOf(form);
  const choices = form.scenario.choices;
  const practiceChanged =
    options !== undefined && choices !== undefined && (options.class !== choices.default.class || options.level !== choices.default.level);
  if (form.foes.length === 0 && !practiceChanged) return null;
  const body: DifficultyBody = { scenario: form.scenario.id };
  if (options) body.options = options;
  if (form.foes.length > 0) body.foes = form.foes.map((foe) => ({ creature: foe.creature, count: foe.count }));
  return body;
}

export const rematchBody = (battlefield: Battlefield): { seed: Battlefield } => ({ seed: battlefield });

/** The word on show and whether a newer one is being asked for. */
export interface ShownDifficulty {
  word: Difficulty | null;
  checking: boolean;
}

export const DIFFICULTY_DELAY_MS = 300;

/**
 * Keeps the difficulty word current as the form changes: the server is asked after a short rest, a newer form
 * cancels an older question, and an answer to an older form is dropped; an unchanged form shows the listed word.
 */
export class DifficultyGauge {
  private readonly previewer: Previewer<Difficulty>;
  private last: Difficulty | null = null;

  constructor(
    private readonly show: (shown: ShownDifficulty) => void,
    private readonly ask: (body: DifficultyBody) => Promise<Difficulty> = askDifficulty,
    delayMs = DIFFICULTY_DELAY_MS,
  ) {
    this.previewer = new Previewer<Difficulty>(delayMs);
  }

  update(form: SetupForm): void {
    const body = difficultyBody(form);
    if (body === null) {
      this.previewer.cancel();
      this.last = form.scenario.difficulty;
      this.show({ word: this.last, checking: false });
      return;
    }
    this.show({ word: this.last, checking: true });
    this.previewer.request(
      () => this.ask(body),
      (word) => {
        this.last = word;
        this.show({ word, checking: false });
      },
    );
  }

  stop(): void {
    this.previewer.cancel();
  }
}

// --- the foe list ---------------------------------------------------------------------------------------------------

export type FoeChange = { ok: true; foes: FoePick[] } | { ok: false; why: string };

const total = (foes: FoePick[]): number => foes.reduce((sum, foe) => sum + foe.count, 0);

/** Adds one of a creature, or one more of it if it is already listed, within the server's limits. */
export function addFoe(foes: FoePick[], creature: string, limits: FoeLimits): FoeChange {
  const listed = foes.find((foe) => foe.creature === creature);
  if (listed) return changeCount(foes, creature, listed.count + 1, limits);
  const words = strings.skirmish.foes;
  if (foes.length >= limits.entries) return { ok: false, why: words.tooManyKinds(limits.entries) };
  if (total(foes) + 1 > limits.total) return { ok: false, why: words.tooManyInAll(limits.total) };
  return { ok: true, foes: [...foes, { creature, count: 1 }] };
}

/** Sets how many of a listed creature come, refusing below one and above either limit. */
export function changeCount(foes: FoePick[], creature: string, count: number, limits: FoeLimits): FoeChange {
  const words = strings.skirmish.foes;
  const listed = foes.find((foe) => foe.creature === creature);
  if (!listed) return { ok: true, foes };
  if (!Number.isInteger(count) || count < 1) return { ok: false, why: words.atLeastOne(creature) };
  if (count > limits.per_entry) return { ok: false, why: words.tooManyOfOne(limits.per_entry, creature) };
  if (total(foes) - listed.count + count > limits.total) return { ok: false, why: words.tooManyInAll(limits.total) };
  return { ok: true, foes: foes.map((foe) => (foe.creature === creature ? { ...foe, count } : foe)) };
}

export const removeFoe = (foes: FoePick[], creature: string): FoePick[] => foes.filter((foe) => foe.creature !== creature);

export const foeTotal = total;

/** A challenge rating as the rulebook writes it: 1/8, 1/4, 1/2, then whole numbers. */
export function crText(cr: number): string {
  if (cr === 0.125) return '1/8';
  if (cr === 0.25) return '1/4';
  if (cr === 0.5) return '1/2';
  return String(cr);
}

// --- the fight record -----------------------------------------------------------------------------------------------

export interface RecordSide {
  team: RecordCombatant['team'];
  label: string;
  rows: RecordCombatant[];
}

export interface RecordWords {
  outcome: string;
  rounds: string;
  biggest: string;
  dropped: string;
  /** Your side first, then the foes, then anyone else; a side with nobody is left out. */
  sides: RecordSide[];
  /** Anyone healed: the healed column is shown. */
  healing: boolean;
}

/** An ended fight's record in words: the outcome, the rounds, the biggest hit, who dropped, and each side's damage. */
export function recordWords(record: FightRecord): RecordWords {
  const words = strings.skirmish.record;
  const teams: Array<RecordCombatant['team']> = ['party', 'enemy', 'neutral'];
  return {
    outcome: words.outcome[record.outcome ?? 'none'],
    rounds: words.rounds(record.rounds),
    biggest: record.biggest_hit
      ? words.biggest(record.biggest_hit.by, record.biggest_hit.on, record.biggest_hit.amount)
      : words.noHit,
    dropped: record.dropped.length > 0 ? words.dropped(record.dropped.join(', ')) : words.noneDropped,
    sides: teams
      .map((team) => ({ team, label: words.sides[team], rows: record.combatants.filter((c) => c.team === team) }))
      .filter((side) => side.rows.length > 0),
    healing: record.combatants.some((c) => c.healed > 0),
  };
}

// --- the rest of the window -----------------------------------------------------------------------------------------

/** Every skirmish save is named this way by the server; it is how the window tells one from a story. */
export const SKIRMISH_PREFIX = 'Skirmish: ';

export const isSkirmishSave = (campaignName: string | null | undefined): boolean =>
  typeof campaignName === 'string' && campaignName.startsWith(SKIRMISH_PREFIX);

/** The skirmish saves' campaign ids as far as the window knows them: still loading, or the route failed. */
export type SkirmishIds = readonly number[] | 'loading' | 'failed';

/** The skirmish saves' campaign ids, or 'failed' when the route is missing or down; it never rejects. */
export function loadSkirmishIds(load: () => Promise<SkirmishList> = getSkirmishes): Promise<readonly number[] | 'failed'> {
  return load().then(
    (list) => list.skirmishes.map((item) => item.campaign_id),
    () => 'failed' as const,
  );
}

/**
 * Whether an open campaign is gone: held neither among the stories nor among the skirmish saves.
 * Undecided while the skirmish list loads; if it failed, the stories alone decide, as an older server lists saves there.
 */
export function campaignGone(id: number | null, stories: readonly number[], skirmishes: SkirmishIds): boolean {
  if (id === null || stories.includes(id) || skirmishes === 'loading') return false;
  return skirmishes === 'failed' || !skirmishes.includes(id);
}

/** Inside a skirmish save the trail passes the skirmish page, so a save opened by address has its way back. */
export function skirmishTrail(crumbs: Crumb[], campaignName: string | null | undefined): Crumb[] {
  if (!isSkirmishSave(campaignName) || crumbs[1]?.route?.name !== 'stage') return crumbs;
  return [crumbs[0]!, { label: strings.skirmish.trail, route: { name: 'skirmish' } }, ...crumbs.slice(1)];
}

/** "m" swaps the Scene between Battle and Story in a running fight, except one the window runs, where "M" is the fight's move. */
export function sceneSwapKey(battle: { encounter: { status: string; driver?: 'chat' | 'window' } } | null | undefined): boolean {
  return battle?.encounter.status === 'active' && battle.encounter.driver !== 'window';
}
