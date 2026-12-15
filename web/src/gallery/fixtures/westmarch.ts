// The normal set: the market town of Westmarch in Caldmark, on the Mill Road, and the playtest party.
// Written by hand as the server would send it to the player's window; nothing here is held back from the player.
import type { KnownBuilding, TownMapAnswer } from '../../lib/api';
import type { PendingDecision } from '../../lib/decisions.svelte';
import type { PresetFile } from '../../lib/presets';
import type { Homebrew, LevelUpAnswer, OptionDetail, PowerReport } from '../../lib/progression';
import type { PlayerRegionMap } from '../../lib/regionmap';
import { DEFAULT_SETTINGS } from '../../lib/settings';
import type { CharacterOptions } from '../../lib/wizard';
import type { PlayerWorld } from '../../lib/world';
import type { DiceEntry } from '../../lib/dicelog';
import type {
  BattleMap,
  BattleState,
  CampaignListItem,
  CodexListItem,
  Combatant,
  CombatLogEntry,
  EntityView,
  GlossaryEntry,
  JournalEntry,
  PartyMember,
  Pc,
  PendingRoll,
  Rumour,
  Snapshot,
  StoryArc,
} from '../../lib/types';
import type { FixtureWorld } from './types';

export const WESTMARCH_ID = 9001;
const BRAM = 11;
const ELOWEN = 12;

/** A small painted face as a data address, so a portrait shows with no server and no file. */
export function face(skin: string, cloth: string, ground: string): string {
  const svg =
    `<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 64 64'><rect width='64' height='64' fill='${ground}'/>` +
    `<path d='M8 64c0-15 10-23 24-23s24 8 24 23z' fill='${cloth}'/><circle cx='32' cy='25' r='12' fill='${skin}'/></svg>`;
  return `data:image/svg+xml,${encodeURIComponent(svg)}`;
}

const BRAM_FACE = face('#d9b48f', '#5b6b7a', '#e9dcc0');
const ELOWEN_FACE = face('#e6c3a5', '#f3ede1', '#c9d6c2');
const GOBLIN_FACE = face('#7f9a52', '#5a3d22', '#d8cdb8');

// --- the party --------------------------------------------------------------

const abilities = (str: number, dex: number, con: number, int: number, wis: number, cha: number): Pc['abilities'] => {
  const entry = (score: number) => ({ score, mod: Math.floor((score - 10) / 2) });
  return { str: entry(str), dex: entry(dex), con: entry(con), int: entry(int), wis: entry(wis), cha: entry(cha) };
};

export const bram: Pc = {
  id: BRAM,
  name: 'Bram',
  species: 'Human',
  lineage: null,
  class: 'Fighter',
  subclass: 'Champion',
  background: 'Soldier',
  level: 3,
  xp: 2100,
  xp_next: 2700,
  hp_current: 21,
  hp_max: 31,
  temp_hp: 0,
  ac: 18,
  speed: 30,
  status: 'alive',
  proficiency_bonus: 2,
  initiative_bonus: 1,
  passive_perception: 13,
  abilities: abilities(17, 13, 15, 8, 12, 10),
  saves: {
    str: { proficient: true, bonus: 5 },
    dex: { proficient: false, bonus: 1 },
    con: { proficient: true, bonus: 4 },
    int: { proficient: false, bonus: -1 },
    wis: { proficient: false, bonus: 1 },
    cha: { proficient: false, bonus: 0 },
  },
  skills: {
    athletics: { ability: 'str', proficient: true, bonus: 5 },
    perception: { ability: 'wis', proficient: true, bonus: 3 },
    insight: { ability: 'wis', proficient: true, bonus: 3 },
    intimidation: { ability: 'cha', proficient: true, bonus: 2 },
    stealth: { ability: 'dex', proficient: false, bonus: 1 },
  },
  proficiencies: {
    armor: ['Light armor', 'Medium armor', 'Heavy armor', 'Shields'],
    weapons: ['Simple weapons', 'Martial weapons'],
    tools: ['Dice set'],
    languages: ['Common', 'Dwarvish'],
  },
  features: [
    { name: 'Fighting Style: Defense', source: 'Fighter 1', text: 'While you wear armor, you gain a +1 bonus to Armor Class.' },
    { name: 'Second Wind', source: 'Fighter 1', text: 'As a Bonus Action, regain 1d10 + your Fighter level hit points.' },
    { name: 'Action Surge', source: 'Fighter 2', text: 'Take one additional action on your turn, once per short rest.' },
    { name: 'Improved Critical', source: 'Champion 3', text: 'Your weapon attacks score a critical hit on a roll of 19 or 20.' },
  ],
  spells: null,
  inventory: [
    { id: 'i1', name: 'Longsword', qty: 1, equipped: true, weight_lb: 3, notes: '1d8 slashing, versatile' },
    { id: 'i2', name: 'Chain Mail', qty: 1, equipped: true, weight_lb: 55 },
    { id: 'i3', name: 'Shield', qty: 1, equipped: true, weight_lb: 6 },
    { id: 'i4', name: 'Javelin', qty: 4, weight_lb: 2 },
    {
      id: 'i5',
      name: 'Backpack',
      qty: 1,
      weight_lb: 5,
      container: {
        capacity_lb: 30,
        contents: [
          { id: 'i6', name: 'Rations', qty: 5, weight_lb: 2 },
          { id: 'i7', name: 'Rope, hempen (50 feet)', qty: 1, weight_lb: 10 },
          { id: 'i8', name: 'Tinderbox', qty: 1, weight_lb: 1 },
        ],
      },
    },
    {
      id: 'i9',
      name: 'Potion of Healing',
      qty: 2,
      weight_lb: 0.5,
      magic: { rarity: 'common', attunement: false, identified: true },
    },
  ],
  conditions: [],
  death_saves: { successes: 0, failures: 0 },
  exhaustion: 0,
  gold: 34.5,
  coins: { cp: 20, sp: 13, ep: 0, gp: 33, pp: 0 },
  attunement: { used: 0, max: 3, items: [] },
  ac_breakdown: { total: 18, armor: 'Chain Mail', shield: true, feature_bonus: 0, magic_bonus: 0, notes: [] },
  role: 'pc',
  inspiration: 1,
  last_long_rest_at: '13 Leaf-fall 1031, evening',
  portrait_path: BRAM_FACE,
  carried_lb: 98,
  capacity_lb: 255,
  encumbered: false,
  size: 'Medium',
  resistances: [],
  vulnerabilities: [],
  immunities: [],
};

export const elowenSheet: Pc = {
  id: ELOWEN,
  name: 'Sister Elowen',
  species: 'Human',
  lineage: null,
  class: 'Cleric',
  subclass: 'Life Domain',
  background: 'Acolyte',
  level: 3,
  xp: 2100,
  xp_next: 2700,
  hp_current: 24,
  hp_max: 24,
  temp_hp: 0,
  ac: 16,
  speed: 30,
  status: 'alive',
  proficiency_bonus: 2,
  initiative_bonus: 0,
  passive_perception: 15,
  abilities: abilities(10, 10, 14, 12, 16, 13),
  saves: {
    str: { proficient: false, bonus: 0 },
    dex: { proficient: false, bonus: 0 },
    con: { proficient: false, bonus: 2 },
    int: { proficient: false, bonus: 1 },
    wis: { proficient: true, bonus: 5 },
    cha: { proficient: true, bonus: 3 },
  },
  skills: {
    insight: { ability: 'wis', proficient: true, bonus: 5 },
    medicine: { ability: 'wis', proficient: true, bonus: 5 },
    religion: { ability: 'int', proficient: true, bonus: 3 },
  },
  features: [
    { name: 'Divine Order: Protector', source: 'Cleric 1', text: 'Training with Martial weapons and Heavy armor.' },
    { name: 'Disciple of Life', source: 'Life Domain 3', text: 'Healing spells restore extra hit points equal to 2 + the spell level.' },
  ],
  spells: {
    spellcasting_ability: 'wis',
    cantrips: ['Guidance', 'Sacred Flame', 'Spare the Dying'],
    prepared: ['Bless', 'Cure Wounds', 'Healing Word', 'Shield of Faith', 'Aid', 'Lesser Restoration'],
    save_dc: 13,
    attack_bonus: 5,
  },
  spell_slots: { '1': { max: 4, used: 1 }, '2': { max: 2, used: 0 } },
  inventory: [
    { id: 'e1', name: 'Mace', qty: 1, equipped: true, weight_lb: 4 },
    { id: 'e2', name: 'Chain Shirt', qty: 1, equipped: true, weight_lb: 20 },
    { id: 'e3', name: 'Shield', qty: 1, equipped: true, weight_lb: 6 },
    { id: 'e4', name: 'Holy Symbol', qty: 1, weight_lb: 1 },
  ],
  conditions: [],
  gold: 12,
  role: 'companion',
  portrait_path: ELOWEN_FACE,
  carried_lb: 31,
  capacity_lb: 150,
  size: 'Medium',
};

const elowen: PartyMember = {
  id: ELOWEN,
  name: 'Sister Elowen',
  role: 'companion',
  class: 'Cleric',
  creature: null,
  level: 3,
  hp_current: 24,
  hp_max: 24,
  temp_hp: 0,
  ac: 16,
  status: 'alive',
  conditions: [],
  inspiration: 0,
  portrait_path: ELOWEN_FACE,
  carried_lb: 31,
  capacity_lb: 150,
  encumbered: false,
};

// --- the fight on the Mill Road ---------------------------------------------

const MAP_ROWS = [
  '##......~~......',
  '#.......~~......',
  '........~.....##',
  '................',
  '......##........',
  '......##....~~~.',
  '............~~~.',
  '..~~............',
  '..~~.......#....',
  '...........#....',
];

const roadMap: BattleMap = {
  w: 16,
  h: 10,
  rows: MAP_ROWS,
  features: [
    { x: 6, y: 4, w: 2, h: 2, kind: 'wall', label: 'Burned cart' },
    { x: 12, y: 5, w: 3, h: 2, kind: 'brush', label: 'Gorse' },
    { x: 8, y: 0, w: 2, h: 3, kind: 'river', label: 'Mill race' },
  ],
};

const goblinStats = {
  cr: 0.25,
  type: 'humanoid',
  size: 'Small',
  speed: { walk: 30 },
  senses: ['darkvision 60 ft.'],
  damage_resistances: '',
  damage_immunities: '',
  damage_vulnerabilities: '',
  condition_immunities: '',
};

/** One combatant with the quiet defaults a fight starts with; each fixture sets what differs. */
export function combatant(fields: Partial<Combatant> & Pick<Combatant, 'id' | 'name' | 'team' | 'kind'>): Combatant {
  return {
    character_id: null,
    initiative: 10,
    initiative_order: fields.id,
    x: 0,
    y: 0,
    size: 'M',
    hp_current: 7,
    hp_max: 7,
    temp_hp: 0,
    ac: 13,
    speed: 30,
    conditions: [],
    flags: {},
    concentration: null,
    death_saves: { successes: 0, failures: 0 },
    movement_left: 30,
    action_used: false,
    bonus_used: false,
    reaction_used: false,
    visible: true,
    alive: true,
    footprint: 1,
    armor_penalty: false,
    hp_fraction: 1,
    distance_ft: null,
    marker: '',
    known: null,
    inspiration: null,
    exhaustion: null,
    portrait_path: null,
    ...fields,
  };
}

const fighters: Combatant[] = [
  combatant({
    id: 1, kind: 'pc', character_id: BRAM, name: 'Bram', team: 'party', initiative: 17, initiative_order: 1,
    x: 4, y: 5, hp_current: 21, hp_max: 31, ac: 18, hp_fraction: 21 / 31, marker: 'B', inspiration: 1, exhaustion: 0,
    portrait_path: BRAM_FACE, movement_left: 20, action_used: false,
    known: { cr: null, type: 'humanoid', size: 'Medium', speed: { walk: 30 }, senses: [], damage_resistances: '', damage_immunities: '', damage_vulnerabilities: '', condition_immunities: '' },
  }),
  combatant({
    id: 2, kind: 'companion', character_id: ELOWEN, name: 'Sister Elowen', team: 'party', initiative: 12, initiative_order: 4,
    x: 2, y: 6, hp_current: 24, hp_max: 24, ac: 16, marker: 'E', inspiration: 0, exhaustion: 0,
    portrait_path: ELOWEN_FACE, concentration: { name: 'Bless' }, flags: { ready: { trigger: 'a goblin closes in', action: 'Sacred Flame' } },
  }),
  combatant({
    id: 3, kind: 'monster', name: 'Goblin Boss', team: 'enemy', initiative: 15, initiative_order: 2, x: 9, y: 4,
    hp_current: 14, hp_max: 21, hp_fraction: 14 / 21, ac: 17, size: 'S', marker: 'G1', known: goblinStats, distance_ft: 25, portrait_path: GOBLIN_FACE,
  }),
  combatant({
    id: 4, kind: 'monster', name: 'Goblin 2', team: 'enemy', initiative: 14, initiative_order: 3, x: 6, y: 6,
    hp_current: 3, hp_max: 7, hp_fraction: 3 / 7, ac: 15, size: 'S', marker: 'G2', known: goblinStats, distance_ft: 10,
    conditions: ['Prone'], portrait_path: GOBLIN_FACE,
  }),
  combatant({
    id: 5, kind: 'monster', name: 'Goblin 3', team: 'enemy', initiative: 9, initiative_order: 5, x: 11, y: 2,
    hp_current: 0, hp_max: 7, hp_fraction: 0, ac: 15, size: 'S', marker: 'G3', alive: false, distance_ft: 35, portrait_path: GOBLIN_FACE,
  }),
  combatant({
    id: 6, kind: 'monster', name: 'Wolf 1', team: 'enemy', initiative: 13, initiative_order: 6, x: 5, y: 3,
    hp_current: 11, hp_max: 11, ac: 13, speed: 40, marker: 'W1', distance_ft: 10,
  }),
  combatant({
    id: 7, kind: 'monster', name: 'Wolf 2', team: 'enemy', initiative: 6, initiative_order: 7, x: 13, y: 7,
    hp_current: 8, hp_max: 11, hp_fraction: 8 / 11, ac: 13, speed: 40, marker: 'W2', distance_ft: 45,
  }),
];

const at = (minute: number): string => `2026-12-12T19:${String(minute).padStart(2, '0')}:00.000Z`;

export const fightLog: CombatLogEntry[] = [
  { id: 9, round: 2, actor_id: 1, target_id: null, kind: 'move', payload: { cost_ft: 10, movement_left: 20 }, text: 'Bram moves 10 ft toward the burned cart.', ts: at(14) },
  { id: 8, round: 2, actor_id: 4, target_id: null, kind: 'condition', payload: { condition: 'Prone', effect: 'Attacks against it within 5 ft have advantage; it crawls at half speed.' }, text: 'Goblin 2 is knocked prone.', ts: at(13) },
  { id: 7, round: 1, actor_id: 2, target_id: 1, kind: 'heal', payload: { amount: 6 }, text: 'Sister Elowen casts Healing Word on Bram: +6 HP.', ts: at(12) },
  { id: 6, round: 1, actor_id: 6, target_id: 1, kind: 'attack', payload: { hit: true }, text: 'Wolf 1 bites Bram.', ts: at(11) },
  { id: 5, round: 1, actor_id: 6, target_id: 1, kind: 'damage', payload: { applied: 7, type: 'piercing' }, text: 'Bram takes 7 piercing damage.', ts: at(11) },
  { id: 4, round: 1, actor_id: 1, target_id: 5, kind: 'attack', payload: { roll: { total: 19, natural: 14 }, effective_ac: 15, hit: true, grip: 'one_hand' }, text: 'Bram swings his longsword at Goblin 3.', ts: at(10) },
  { id: 3, round: 1, actor_id: 1, target_id: 5, kind: 'damage', payload: { applied: 9, type: 'slashing' }, text: 'Goblin 3 takes 9 slashing damage and falls.', ts: at(10) },
  { id: 2, round: 1, actor_id: 3, target_id: null, kind: 'initiative', payload: { initiative: 15 }, text: 'The Goblin Boss rolls initiative.', ts: at(9) },
  { id: 1, round: 1, actor_id: 1, target_id: null, kind: 'initiative', payload: { initiative: 17 }, text: 'Bram rolls initiative.', ts: at(9) },
];

export const ambush: BattleState = {
  encounter: { id: 7, status: 'active', round: 2, turn_index: 0, seed: 0, visibility: 'bars', outcome: null },
  map: roadMap,
  round: 2,
  turn_index: 0,
  combatants: fighters,
  active: { id: 1, name: 'Bram', team: 'party', kind: 'pc' },
  legal_actions: [
    { id: 'attack', label: 'Attack', hint: 'Longsword +5 to hit, 1d8+3 slashing.' },
    { id: 'dash', label: 'Dash', hint: 'Double your movement this turn.' },
    { id: 'second_wind', label: 'Second Wind', hint: 'Bonus Action: regain 1d10+3 HP.' },
    { id: 'shove', label: 'Shove', hint: 'Push a creature 5 ft or knock it prone.' },
  ],
  effects: [],
  log_tail: fightLog.slice(0, 4),
};

// --- the story --------------------------------------------------------------

const story: StoryArc = {
  outline: { premise: 'Carry the sealed tithe from Westmarch to Ashford before Lantern Night.', ending: null, secret_notes: null },
  act: { id: 1, number: 1, title: 'The Tithe Road', goal: 'Bring the tithe to Ashford.', status: 'active' },
  chapter: {
    id: 3, act_id: 1, number: 3, title: 'Smoke on the Mill Road', goal: 'Find who burned the cart at the ford.',
    summary: null, status: 'open', started_at: '2026-12-10T18:00:00.000Z', closed_at: null,
  },
  recaps: [
    { id: 1, chapter_id: 1, number: 1, title: 'Market Day', summary: 'Hollin sold you rope and gossip; the reeve asked you to carry the tithe.' },
    { id: 2, chapter_id: 2, number: 2, title: 'The Ford', summary: 'You crossed the Mill Road ford with the salt carts and found the first goblin sign.' },
  ],
  threads: [
    { id: 1, title: 'Who pays the goblins?', status: 'open', hidden: false, summary: 'The raiders carry Fairbrook silver.', chapter_id: 3 },
    { id: 2, title: 'The doubled watch', status: 'open', hidden: false, summary: 'Two wardens stand at every gate, counting carts.', chapter_id: 3 },
    { id: 3, title: 'Hollin owes you a favour', status: 'resolved', hidden: false, summary: 'Paid back in rope and a warning.', chapter_id: 1 },
  ],
  clues: [
    { id: 1, thread_id: 1, text: 'A Fairbrook shilling in a dead goblin’s pouch.', hidden: false, status: 'found', found_at_scene_id: 4, planted_at: '2026-12-10T18:00:00.000Z' },
    { id: 2, thread_id: 2, text: 'One warden writes each cart’s mark on a slate.', hidden: false, status: 'found', found_at_scene_id: 3, planted_at: '2026-12-09T18:00:00.000Z' },
  ],
};

const rumours: Rumour[] = [
  { id: 1, scope: 'location', text: 'Old Marga says the burned cart carried no salt at all.', source_kind: 'npc', thread_id: 1, heard_at: '2026-12-12T18:40:00.000Z', resolved: false, chapter_id: 3, followed: false },
  { id: 2, scope: 'region', text: 'Wolves have come down from the Greyfell early this year.', source_kind: 'tavern', thread_id: null, heard_at: '2026-12-11T20:00:00.000Z', resolved: false, chapter_id: 2, followed: false },
  { id: 3, scope: 'world', text: 'The salt tax will double at midwinter.', truth: 'false', source_kind: 'traveller', thread_id: null, heard_at: '2026-12-09T20:00:00.000Z', resolved: true, chapter_id: 1, followed: false },
];

const journal: JournalEntry[] = [
  { id: 1, chapter_id: 2, text: 'Hollin wants first pick of the spring stock. Remember to ask about the reeve.', created_at: '2026-12-11T19:10:00.000Z' },
  { id: 2, chapter_id: 3, text: 'Fairbrook silver on a goblin. Who is paying them?', created_at: '2026-12-12T18:55:00.000Z' },
];

export const westmarchSnapshot: Snapshot = {
  campaign: {
    id: WESTMARCH_ID,
    name: 'The Ashen Road',
    story_shape: 'structured',
    premise: 'Bram the Fighter and Sister Elowen the cleric carry a sealed tithe down the Mill Road.',
    setting_preset: 'border-marches',
    setting_name: 'Caldmark',
    tone_dials: { danger: 2, mystery: 2 },
  },
  session: { id: 4, number: 4, started_at: '2026-12-12T18:00:00.000Z' },
  last_recap: 'You crossed the ford at dusk and saw smoke on the road ahead.',
  current_scene: { id: 5, title: 'Smoke on the Mill Road', summary: 'Goblins and wolves spring from the gorse beside the burned cart.', location_name: 'Mill Road, west of Westmarch' },
  previous_scene: { id: 4, title: 'Westmarch market', summary: 'Hollin sold you rope and warned you about the doubled watch.', location_name: 'Westmarch · Market Square' },
  pc: bram,
  character_draft: null,
  open_quests: [
    {
      id: 1, title: 'Carry the tithe to Ashford', kind: 'main', status: 'open', chapter_id: 1,
      summary: 'The reeve of Westmarch trusts you with the sealed tithe chest.',
      steps: [
        { id: 1, text: 'Collect the chest from the reeve', done: true },
        { id: 2, text: 'Cross the Mill Road ford', done: true },
        { id: 3, text: 'Reach Ashford before Lantern Night', done: false },
      ],
    },
    {
      id: 2, title: 'Who pays the goblins?', kind: 'side', status: 'open', chapter_id: 3,
      summary: 'Follow the Fairbrook silver.',
      steps: [{ id: 4, text: 'Ask Enna what the wardens are counting', done: false }],
    },
  ],
  canon_facts: [
    { id: 1, subject: 'Westmarch', fact: 'A market town of wool and salt on the Mill Road.', chapter_id: 1 },
    { id: 2, subject: 'Hollin', fact: 'Outfitter on the market square; owes Bram a favour.', chapter_id: 1 },
    { id: 3, subject: 'The Mill Road', fact: 'Crosses the river at a ford west of town.', chapter_id: 2 },
  ],
  recent_events: [
    { id: 30, ts: at(9), kind: 'combat', text: 'Goblins and wolves burst from the gorse.' },
    { id: 31, ts: at(10), kind: 'narration', text: 'Bram cuts down the first goblin.' },
  ],
  glossary_terms: ['Bloodied', 'Prone'],
  events_since_checkpoint: 6,
  has_checkpoint: true,
  calendar_set: true,
  encounter: ambush,
  companions: [elowen],
  story,
  now: {
    year: 1031, month: 10, day: 14, hour: 18, minute: 30, month_name: 'Leaf-fall',
    date_text: '14 Leaf-fall 1031', time_of_day: 'dusk', season: 'autumn', weather: 'light rain',
  },
  rumours,
  journal,
};

// --- the codex --------------------------------------------------------------

/** Westmarch's own codex entry: the place with a town map and a building. */
export const PLACE = 101;
const HOLLIN = 102;
const ENNA = 103;
const WATCH = 104;

const codex: CodexListItem[] = [
  { id: PLACE, kind: 'place', name: 'Westmarch', summary: 'Market town of wool and salt on the Mill Road.', status: 'unknown', portrait_path: null, has_voice: false },
  { id: HOLLIN, kind: 'npc', name: 'Hollin', summary: 'Outfitter on the market square.', status: 'alive', portrait_path: face('#c99d78', '#7a5512', '#f1e4c6'), has_voice: true },
  { id: ENNA, kind: 'npc', name: 'Enna', summary: 'Clerk to the reeve; keeps the gate slates.', status: 'alive', portrait_path: null, has_voice: true },
  { id: WATCH, kind: 'faction', name: 'The Westmarch Watch', summary: 'Wardens at every gate since the burned cart.', status: 'unknown', portrait_path: null, has_voice: false },
  { id: 105, kind: 'npc', name: 'Old Marga', summary: 'Brewster; hears everything said over her counter.', status: 'alive', portrait_path: null, has_voice: false },
  { id: 106, kind: 'place', name: 'Fairbrook', summary: 'Silver village up the valley.', status: 'unknown', portrait_path: null, has_voice: false },
];

const entities: EntityView[] = [
  {
    id: PLACE, kind: 'place', name: 'Westmarch', summary: 'Market town of wool and salt on the Mill Road.',
    notes: 'Market day is every fifth day. The hall bell strikes the hours.', voice: null, portrait_path: null, status: 'unknown',
    first_seen_chapter_id: 1, character_id: null,
    relations: [
      { id: 1, type: 'owns', as: 'owned_by', direction: 'in', entity: { id: WATCH, name: 'The Westmarch Watch', kind: 'faction' }, notes: 'Keeps the gates.' },
      { id: 2, type: 'knows', as: 'knows', direction: 'out', entity: { id: HOLLIN, name: 'Hollin', kind: 'npc' }, notes: '' },
    ],
  },
  {
    id: HOLLIN, kind: 'npc', name: 'Hollin', summary: 'Outfitter on the market square.',
    notes: 'Sold Bram rope at a fair price and warned him about the doubled watch.',
    voice: { speech_pattern: 'Short sentences, counts on his fingers', catchphrase: 'Good rope never lies.', goal: 'First pick of the spring stock', attitude: 'Friendly' },
    portrait_path: face('#c99d78', '#7a5512', '#f1e4c6'), status: 'alive', first_seen_chapter_id: 1, character_id: null,
    relations: [
      { id: 3, type: 'parent', as: 'parent', direction: 'out', entity: { id: ENNA, name: 'Enna', kind: 'npc' }, notes: '' },
      { id: 4, type: 'member_of', as: 'member_of', direction: 'out', entity: { id: WATCH, name: 'The Westmarch Watch', kind: 'faction' }, notes: 'Reserve warden.' },
    ],
  },
  {
    id: ENNA, kind: 'npc', name: 'Enna', summary: 'Clerk to the reeve; keeps the gate slates.',
    notes: 'Quick with numbers and quicker to notice who is not counted.',
    voice: { speech_pattern: 'Precise, a little dry', goal: 'Find out who burned the cart' },
    portrait_path: null, status: 'alive', first_seen_chapter_id: 3, character_id: null,
    relations: [{ id: 5, type: 'parent', as: 'child', direction: 'in', entity: { id: HOLLIN, name: 'Hollin', kind: 'npc' }, notes: '' }],
  },
  {
    id: WATCH, kind: 'faction', name: 'The Westmarch Watch', summary: 'Wardens at every gate since the burned cart.',
    notes: 'They count carts, not coin.', voice: null, portrait_path: null, status: 'unknown', first_seen_chapter_id: 3, character_id: null,
    relations: [{ id: 6, type: 'member_of', as: 'has_member', direction: 'in', entity: { id: HOLLIN, name: 'Hollin', kind: 'npc' }, notes: '' }],
  },
  {
    id: 105, kind: 'npc', name: 'Old Marga', summary: 'Brewster; hears everything said over her counter.', notes: '',
    voice: null, portrait_path: null, status: 'alive', first_seen_chapter_id: 1, character_id: null, relations: [],
  },
  {
    id: 106, kind: 'place', name: 'Fairbrook', summary: 'Silver village up the valley.', notes: '',
    voice: null, portrait_path: null, status: 'unknown', first_seen_chapter_id: 3, character_id: null, relations: [],
  },
];

/** Square houses around a market square, a road through and a river along the south, in Watabou's axes. */
function townGeojson(): unknown {
  const house = (x: number, y: number, w: number, h: number): number[][][] => [
    [[x, y], [x + w, y], [x + w, y + h], [x, y + h], [x, y]],
  ];
  const houses: number[][][][] = [];
  for (let i = 0; i < 6; i += 1) {
    houses.push(house(-60 + i * 22, 30, 16, 12));
    houses.push(house(-60 + i * 22, -42, 16, 12));
  }
  houses.push(house(-80, -8, 14, 16), house(70, -8, 14, 16));
  return {
    type: 'FeatureCollection',
    features: [
      { type: 'MultiPolygon', id: 'buildings', coordinates: houses },
      { type: 'MultiPolygon', id: 'squares', coordinates: [house(-30, -14, 60, 28)] },
      { type: 'GeometryCollection', id: 'roads', geometries: [{ type: 'LineString', width: 6, coordinates: [[-120, 0], [120, 0]] }] },
      { type: 'GeometryCollection', id: 'rivers', geometries: [{ type: 'LineString', width: 10, coordinates: [[-120, -70], [0, -60], [120, -75]] }] },
      { type: 'MultiPoint', id: 'trees', coordinates: [[-100, 50], [-95, 60], [90, 55], [100, 45], [95, -55]] },
    ],
  };
}

const townMap: TownMapAnswer = { name: 'Westmarch', kind: 'village', geojson: townGeojson() };

const outfitters: KnownBuilding = {
  id: 1,
  name: 'Hollin’s outfitters',
  kind: 'shop',
  plan: {
    floors: [
      {
        level: 0,
        rooms: [
          { name: 'Shop', cells: [{ i: 0, j: 0 }, { i: 0, j: 1 }, { i: 0, j: 2 }, { i: 1, j: 0 }, { i: 1, j: 1 }, { i: 1, j: 2 }] },
          { name: 'Store', cells: [{ i: 2, j: 0 }, { i: 2, j: 1 }] },
          { name: 'Stair', cells: [{ i: 2, j: 2 }] },
        ],
        doors: [{ edge: { cell: { i: 1, j: 0 }, dir: 's' }, type: 'REGULAR' }, { edge: { cell: { i: 1, j: 2 }, dir: 's' }, type: 'DOORWAY' }],
        windows: [{ cell: { i: 0, j: 1 }, dir: 'n' }],
        stairs: [{ cell: { i: 2, j: 2 }, up: true }],
      },
      { level: 1, rooms: [{ name: 'Loft', cells: [{ i: 0, j: 0 }, { i: 0, j: 1 }, { i: 1, j: 0 }, { i: 1, j: 1 }] }], doors: [], windows: [], stairs: [] },
    ],
    exit: { cell: { i: 0, j: 1 }, dir: 'w' },
  },
};

// --- the region -------------------------------------------------------------

const TERRAIN = [
  'ppffffwwww',
  'pppffpwwww',
  'ppppppppww',
  'rrpppppppw',
  'mrrpppsspp',
  'mmrpppsspp',
];
const TERRAIN_NAMES: Record<string, string> = { p: 'plains', f: 'forest-light', w: 'water', r: 'rocks', m: 'mountain', s: 'swamp' };

/** A small hex region drawn from the rows above; the two counties split it down the middle. */
function hexes(rows: string[]): PlayerRegionMap['hexes'] {
  return rows.flatMap((row, r) =>
    [...row].map((cell, q) => ({ id: `q${q}_r${r}`, q, r, terrain: TERRAIN_NAMES[cell] ?? 'plains', county: q < 5 ? 0 : 1 })),
  );
}

export const caldmarkMap: PlayerRegionMap = {
  name: 'Caldmark',
  width: 10,
  height: 6,
  hexes: hexes(TERRAIN),
  counties: [{ name: 'Westmarch Hundred', realm: 0 }, { name: 'Fairbrook Vale', realm: 0 }],
  realms: [{ name: 'Caldmark' }],
  duchies: [],
  places: [
    { name: 'Westmarch', kind: 'settlement', size: 'town', port: false, q: 3, r: 2 },
    { name: 'Fairbrook', kind: 'settlement', size: 'village', port: false, q: 7, r: 4 },
    { name: 'Greyfell', kind: 'area', size: null, port: false, q: 1, r: 5 },
    { name: 'Goblin sign', kind: 'danger', size: null, port: false, q: 5, r: 3 },
  ],
  routes: [{ kind: 'road', hexes: ['q3_r2', 'q4_r2', 'q5_r3', 'q6_r3', 'q7_r4'] }],
  party: { q: 5, r: 3 },
};

// --- homebrew, level-up and the library -------------------------------------

export const vigilReport: PowerReport = {
  budget_used: 2,
  budget_allowed: 3,
  items: [
    { part: '+1 to hit while guarding a cart', cost: 1, rule: 'A narrow +1 costs one point.' },
    { part: 'Once per short rest', cost: 1, rule: 'A refreshing use costs one point.' },
  ],
  verdict: 'within',
  text: 'Two points of three: within the budget for a third-level feature.',
};

export const vigilDecision: PendingDecision = {
  id: 51,
  campaign_id: WESTMARCH_ID,
  kind: 'homebrew_feature',
  payload: {
    name: 'Road Warden’s Vigil',
    text: 'While you stand within 5 feet of a cart or wagon you guard, you gain +1 to attack rolls.',
    mechanics: { to_hit: 1, once_per: 'short', effect: 'guarding a cart' },
    clause_status: [{ describe: '+1 to attack rolls while guarding', status: 'runs', reasons: [] }],
    justification: 'Bram has guarded the salt carts for three sessions.',
    report: vigilReport,
    character_id: BRAM,
  },
  created_at: '2026-12-12T19:15:00.000Z',
  resolved_at: null,
};

export const longswordRoll: PendingRoll = {
  id: 41,
  campaign_id: WESTMARCH_ID,
  expr: '1d20+5',
  purpose: 'Longsword attack against Goblin 2',
  dc: 15,
  roll_type: 'attack',
  advantage: 'none',
  created_at: '2026-12-12T19:15:00.000Z',
  resolved_at: null,
  modifier_parts: [
    { label: 'Strength', value: 3 },
    { label: 'Proficiency', value: 2 },
  ],
  context_json: JSON.stringify({ encounter_id: 7, tool: 'attack', step: 'attack', actor_id: 1, target_id: 4 }),
};

const vigilHomebrew: Homebrew = {
  id: 31,
  campaign_id: WESTMARCH_ID,
  scope: 'campaign',
  kind: 'feature',
  name: 'Road Warden’s Vigil',
  schema: { text: 'While you stand within 5 feet of a cart you guard, +1 to attack rolls.', justification: null },
  power_report: vigilReport,
  power_label: 'within',
  created_by: 'player',
  created_at: '2026-12-12T19:20:00.000Z',
  clauses: [{ when: 'roll', do: [{ kind: 'bonus' }], uses: { per: 'short', count: 1 } }],
  clause_status: [{ describe: '+1 to attack rolls while guarding', status: 'runs', reasons: [] }],
};

export const bramLevelUp: LevelUpAnswer = {
  character_id: BRAM,
  available: true,
  level_up: {
    to_level: 4,
    prepared_at: '2026-12-12T19:30:00.000Z',
    srd: {
      supported: true,
      from_level: 3,
      to_level: 4,
      proficiency_bonus: 2,
      hp: { average: 9, roll: '1d10+2', choose: ['average', 'roll'] },
      features: [{ name: 'Ability Score Improvement', text: 'Raise one ability by 2, or two abilities by 1, or take a feat.' }],
      ability_score_improvement: {
        rule: 'Raise one score by 2 or two scores by 1, to at most 20; or take a feat.',
        feat_options: [
          { name: 'Great Weapon Master', text: 'Your heavy weapon hits harder.' },
          { name: 'Sentinel', text: 'Creatures you hit stop moving.' },
        ],
      },
    },
    suggestions: [
      {
        name: 'Road Warden’s Vigil',
        text: 'While you stand within 5 feet of a cart you guard, +1 to attack rolls.',
        mechanics: { to_hit: 1, once_per: 'short' },
        justification: 'Bram has guarded the salt carts for three sessions.',
        report: vigilReport,
        homebrew_id: 31,
      },
    ],
    recommendations: { asi: { abilities: ['str', 'con'], why: 'You stand in front; more Strength and Constitution keep you there.' }, hp: 'average' },
  },
};

const presets: PresetFile = {
  presets: [
    {
      id: 'border-marches',
      name: 'Border Marches',
      pitch: 'Market towns, toll roads and raiders in the hills.',
      tone: ['grounded', 'hopeful'],
      themes: ['trade', 'duty'],
      typical_conflicts: ['raids on the road', 'a corrupt reeve'],
      common_locations: ['market squares', 'fords', 'watchtowers'],
      sample_hooks: ['A cart burns at the ford.'],
      suggested_classes: [{ class: 'Fighter', why: 'Roads need guarding.' }, { class: 'Cleric', why: 'Every hamlet has a shrine.' }],
      content_notes: 'Banditry and wolves; nothing grisly.',
      pacing: 'steady',
    },
    {
      id: 'sunken-chapel',
      name: 'Sunken Chapel',
      pitch: 'Old crypts under a drowned abbey.',
      tone: ['eerie'],
      themes: ['faith', 'memory'],
      typical_conflicts: ['restless dead'],
      common_locations: ['crypts', 'cloisters'],
      sample_hooks: ['The bells ring under the water.'],
      suggested_classes: [{ class: 'Cleric', why: 'The dead listen to prayer.' }],
      content_notes: 'Undead, mild horror.',
      pacing: 'slow',
    },
  ],
  tone_dials: [
    { id: 'danger', name: 'Danger', levels: ['Gentle', 'Fair', 'Deadly'] },
    { id: 'mystery', name: 'Mystery', levels: ['Plain', 'Some secrets', 'Layered'] },
  ],
  session_zero_fields: [
    { id: 'lines', name: 'Lines', help: 'Things that never appear.' },
    { id: 'veils', name: 'Veils', help: 'Things that happen off screen.' },
  ],
};

const options: CharacterOptions = {
  classes: [
    { name: 'Fighter', hit_die: 'd10', primary_ability: 'str', saving_throws: ['str', 'con'], spellcaster: false },
    { name: 'Cleric', hit_die: 'd8', primary_ability: 'wis', saving_throws: ['wis', 'cha'], spellcaster: true },
  ],
  species: [
    { name: 'Human', size: 'Medium', speed: 30, lineages: [] },
    { name: 'Dwarf', size: 'Medium', speed: 30, lineages: [] },
  ],
  backgrounds: [
    { name: 'Soldier', ability_scores: ['str', 'dex', 'con'], feat: 'Savage Attacker', skills: ['athletics', 'intimidation'] },
    { name: 'Acolyte', ability_scores: ['int', 'wis', 'cha'], feat: 'Magic Initiate', skills: ['insight', 'religion'] },
  ],
};

const spellDetails: Record<string, OptionDetail> = {
  Bless: { name: 'Bless', level: 1, school: 'Enchantment', casting_time: '1 action', range: '30 ft', duration: 'Up to 1 minute', concentration: true, short_text: 'Up to three creatures add 1d4 to attack rolls and saving throws.' },
  'Cure Wounds': { name: 'Cure Wounds', level: 1, school: 'Abjuration', casting_time: '1 action', range: 'Touch', duration: 'Instantaneous', short_text: 'A creature you touch regains 2d8 + your spellcasting modifier hit points.' },
  'Healing Word': { name: 'Healing Word', level: 1, school: 'Abjuration', casting_time: '1 bonus action', range: '60 ft', duration: 'Instantaneous', short_text: 'A creature you can see regains 2d4 + your spellcasting modifier hit points.' },
};

const world: PlayerWorld = {
  news: [
    { id: 1, text: 'The reeve has doubled the watch at every gate.', local: true },
    { id: 2, text: 'Salt carts from the coast are three days late.', local: false },
  ],
  clocks: [{ id: 1, faction: 'The Westmarch Watch', emblem: null, goal: 'Find who burned the cart', filled: 2, size: 6, signs: ['Wardens count every wheel.'] }],
  regard: [{ id: 1, faction: 'The Westmarch Watch', emblem: null, value: 3, reasons: [{ reason: 'Carried the tithe', value: 2 }, { reason: 'Helped at the ford', value: 1 }] }],
};

const glossary: GlossaryEntry[] = [
  { term: 'Bloodied', definition: 'At half its hit points or fewer.', source: 'srd' },
  { term: 'Prone', definition: 'Lying down: crawl at half speed; attacks within 5 ft have advantage against you.', source: 'srd' },
  { term: 'Lantern Night', definition: 'The autumn festival in Caldmark, when the tithe is due.', source: 'campaign', chapter_id: 1 },
];

const rolls: DiceEntry[] = [
  // The fight's own rolls name who rolled and what kind: a foe's attack reads its target as an AC.
  { key: 'e44', purpose: 'Scimitar attack against Bram', expr: '1d20+4', groups: [{ value: 11, dice: [{ value: 11, modifiers: [] }] }, '+', 4], total: 15, dc: 18, outcome: 'failure', natural: 11, overridden: false, ts: at(11), roll_type: 'attack', roller: 'Goblin Boss', team: 'enemy', encounter_id: 7, log_id: 6 },
  { key: 'e43', purpose: 'Wisdom save against Hold Person', expr: '1d20+3', groups: [{ value: 9, dice: [{ value: 9, modifiers: [] }] }, '+', 3], total: 12, dc: 13, outcome: 'failure', natural: 9, overridden: false, ts: at(11), roll_type: 'save', roller: 'Sister Elowen', team: 'party', encounter_id: 7, log_id: 5 },
  { key: 'e42', purpose: 'Longsword attack against Goblin 3', expr: '1d20+5', groups: [{ value: 14, dice: [{ value: 14, modifiers: [] }] }, '+', 5], total: 19, dc: 15, outcome: 'success', natural: 14, overridden: false, ts: at(10), roll_type: 'attack', roller: 'Bram', team: 'party', encounter_id: 7, log_id: 4 },
  { key: 'e40', purpose: 'Longsword attack against Goblin 3', expr: '1d20+5', groups: [{ value: 14, dice: [{ value: 14, modifiers: [] }] }, '+', 5], total: 19, dc: 15, outcome: 'success', natural: 14, overridden: false, ts: at(10) },
  { key: 'e41', purpose: 'Longsword damage', expr: '1d8+3', groups: [{ value: 6, dice: [{ value: 6, modifiers: [] }] }, '+', 3], total: 9, dc: null, outcome: null, natural: null, overridden: false, ts: at(10) },
  { key: 'e39', purpose: 'Initiative', expr: '1d20+1', groups: [{ value: 16, dice: [{ value: 16, modifiers: [] }] }, '+', 1], total: 17, dc: null, outcome: null, natural: null, overridden: false, ts: at(9) },
  { key: 'e38', purpose: 'Perception check at the ford', expr: '1d20+3', groups: [{ value: 20, dice: [{ value: 20, modifiers: [] }] }, '+', 3], total: 23, dc: 12, outcome: 'success', natural: 20, overridden: false, rules_applied: ['Proficiency +2'], ts: at(2) },
];

const campaigns: CampaignListItem[] = [
  {
    id: WESTMARCH_ID, name: 'The Ashen Road', story_shape: 'structured', created_at: '2026-12-01T18:00:00.000Z',
    last_recap_snippet: 'You crossed the ford at dusk and saw smoke on the road ahead.',
    pc: { name: 'Bram', level: 3, class: 'Fighter' }, setting_name: 'Caldmark',
  },
  {
    id: 9005, name: 'The Sunken Chapel', story_shape: 'sandbox', created_at: '2026-11-20T18:00:00.000Z',
    last_recap_snippet: 'The crypt door would not open.', pc: { name: 'Bram', level: 2, class: 'Fighter' },
  },
];

export const westmarch: FixtureWorld = {
  campaignId: WESTMARCH_ID,
  snapshot: westmarchSnapshot,
  campaigns,
  battle: ambush,
  combatLog: fightLog,
  encounterEnd: {
    encounter_id: 6,
    outcome: 'victory',
    rounds: 3,
    xp_suggestion: 150,
    defeated: [
      { name: 'Goblin', cr: 0.25, xp: 50 },
      { name: 'Wolf', cr: 0.25, xp: 50 },
    ],
    combatants: [
      { id: 1, name: 'Bram', team: 'party', damage_dealt: 18, damage_taken: 7, healed: 6, alive: true },
      { id: 2, name: 'Sister Elowen', team: 'party', damage_dealt: 4, damage_taken: 0, healed: 0, alive: true },
    ],
  },
  rolls,
  pendingRolls: [longswordRoll],
  decisions: [vigilDecision],
  glossary,
  rumours,
  codex,
  entities,
  trees: {
    [HOLLIN]: {
      id: HOLLIN, name: 'Hollin', kind: 'npc', relation: null,
      links: [
        { id: ENNA, name: 'Enna', kind: 'npc', relation: 'parent', links: [] },
        { id: WATCH, name: 'The Westmarch Watch', kind: 'faction', relation: 'member_of', links: [] },
      ],
    },
  },
  townMaps: { [PLACE]: townMap },
  buildings: { [PLACE]: [outfitters] },
  timelines: {
    [PLACE]: [
      { id: 1, day: 280, days_ago: 9, text: 'A salt cart burned at the Mill Road ford.' },
      { id: 2, day: 287, days_ago: 2, text: 'The reeve doubled the watch at every gate.' },
    ],
  },
  pageEntityId: HOLLIN,
  library: { campaign: [vigilHomebrew], library: [] },
  playProfile: {
    tags: { bold: 5, protective: 3, careful: 1 },
    exemplars: [{ text: 'Stood between the goblins and the cart.', tags: ['protective'], created_at: '2026-12-12T19:12:00.000Z' }],
    engine: { skills: { athletics: 4, perception: 3 }, rolls: { attack: 12, check: 5 }, actions: { attack: 9, dash: 1 }, effects: {} },
  },
  levelUp: bramLevelUp,
  world,
  region: {
    name: 'Caldmark',
    tags: ['farmland', 'river'],
    seed: 4127,
    settlements: [{ name: 'Westmarch', size: 'town' }, { name: 'Fairbrook', size: 'village' }],
    areas: 3,
    dangers: 2,
    locked: true,
  },
  regionMap: caldmarkMap,
  settings: { ...DEFAULT_SETTINGS, dc_disclosure: 'shown' },
  sheets: [elowenSheet],
  presets,
  characterOptions: options,
  spellDetails,
  card: {
    kind: 'Plan',
    asker: 'Hollin',
    seconds: null,
    what: 'Listen to the wardens from behind the weighhouse cart.',
    odds: 'Likely',
    stakes: 'The wardens move you on.',
    notices: 'The two wardens. The crowd will not.',
    why: 'Your Stealth against their passive Perception.',
    irreversible: false,
    actions: ['Listen', 'Walk on'],
  },
  tactics: { distance_ft: 10, line_of_sight: true, cover: 'half', in_reach: false, in_range: { normal: true, long: true }, path_cost_ft: 10 },
};
