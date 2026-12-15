// The stress set: the Westmarch fixtures pushed to what breaks layouts, and an empty world for every empty state.
// Still only what the player may see; the long words are long, not secret.
import type { PendingDecision } from '../../lib/decisions.svelte';
import type { PowerReport } from '../../lib/progression';
import type { DiceEntry } from '../../lib/dicelog';
import type {
  Combatant,
  CombatLogEntry,
  EntityView,
  PartyMember,
  Pc,
  PendingRoll,
  Snapshot,
} from '../../lib/types';
import type { FixtureWorld } from './types';
import { bram, combatant, westmarch, westmarchSnapshot } from './westmarch';

export const STRESS_ID = 9002;
export const EMPTY_ID = 9003;

/** Forty characters, the longest name the window should expect for a character. */
export const LONG_NAME = 'Ser Aldous Fenwick-Harrowgate of Ashford';
/** A place name in three clauses. */
export const LONG_PLACE = 'The Drowned Abbey of Saint Wendreth, Below the Old Weir, Where the Bells Still Ring at Dusk';

/** Twelve conditions on one creature, of the fifteen the rules name. */
export const TWELVE_CONDITIONS = [
  'Blinded', 'Charmed', 'Deafened', 'Frightened', 'Grappled', 'Incapacitated',
  'Invisible', 'Paralyzed', 'Poisoned', 'Prone', 'Restrained', 'Stunned',
];

export const LONG_SENTENCE =
  'The wardens of the Westmarch Watch, the salt factors of the coast road and the silver reeves of Fairbrook all claim the same cart, and none of them will say why it burned at the ford.';

// --- the party of six -------------------------------------------------------

const hero: Pc = {
  ...bram,
  id: 21,
  name: LONG_NAME,
  subclass: 'Champion of the Long Watch and the Burning Ford',
  background: 'Soldier of the Caldmark Border Marches',
  level: 20,
  xp: 355000,
  xp_next: null,
  hp_current: 1250,
  hp_max: 1480,
  temp_hp: 120,
  ac: 27,
  ac_unknown: true,
  speed: 15,
  speed_reason: 'Heavy armour without the Strength for it, and three layers of furs over it',
  conditions: TWELVE_CONDITIONS,
  exhaustion: 4,
  death_saves: { successes: 2, failures: 2 },
  portrait_path: null,
  gold: 123456.78,
  coins: { cp: 98765, sp: 43210, ep: 999, gp: 12345, pp: 678 },
  carried_lb: 612,
  capacity_lb: 255,
  encumbered: true,
  armor_penalty: true,
  stealth_disadvantage: true,
  concentrating_on: { spell: 'Mordenkainen’s Magnificent Mansion of Many Doors', slot_level: 7, started_at: '2026-12-12T19:00:00.000Z', duration: 'Up to 24 hours' },
  features: [
    ...(bram.features ?? []),
    { name: 'A feature with a very long name that wraps across the whole width of the sheet', source: 'Homebrew', text: LONG_SENTENCE, mechanics: { homebrew_id: 32, over_budget: true } },
  ],
  inventory: [
    ...(bram.inventory ?? []),
    { id: 's1', name: 'Greatsword of the Last Warden of the Burning Ford, Twice Reforged', qty: 1, equipped: true, weight_lb: 6, notes: LONG_SENTENCE, magic: { rarity: 'legendary', attunement: 'by a Fighter of the Westmarch Watch', attuned: true, bonus: 3, identified: true, charges: { current: 7, max: 10, recharge: 'dawn', dice: '1d6+4' } } },
    { id: 's2', name: 'Arrows', qty: 9999, weight_lb: 0.05 },
  ],
  attunement: { used: 3, max: 3, items: ['Greatsword of the Last Warden of the Burning Ford, Twice Reforged', 'Cloak of Protection', 'Ring of the Ram'] },
};

const companionNames = [
  'Sister Elowen of the Sunken Chapel and the Weir',
  'Hollin',
  'Old Marga the Brewster of the Market Square',
  'Enna',
  'A wolf the party tamed on the Greyfell road, still nameless',
];

const companions: PartyMember[] = companionNames.map((name, index) => ({
  id: 22 + index,
  name,
  role: 'companion',
  class: index === 4 ? null : 'Cleric',
  creature: index === 4 ? 'Wolf' : null,
  level: 20 - index,
  hp_current: index === 1 ? 0 : 900 - index * 150,
  hp_max: 1000,
  temp_hp: index === 0 ? 45 : 0,
  ac: 20 + index,
  ac_unknown: index === 2,
  status: index === 1 ? 'dying' : 'alive',
  conditions: index === 0 ? TWELVE_CONDITIONS : index === 1 ? ['Unconscious'] : [],
  inspiration: index % 2,
  portrait_path: null,
  carried_lb: 400,
  capacity_lb: 150,
  encumbered: true,
}));

// --- the fight of sixteen ---------------------------------------------------

const enemyNames = [
  'Goblin Boss of the Greyfell Warrens', 'Goblin 2', 'Goblin 3', 'Goblin 4', 'Goblin 5', 'Goblin 6',
  'Wolf 1', 'Wolf 2', 'Wolf 3', 'Dire Wolf Matriarch of the High Moor and the Burned Forest',
];

const sixteen: Combatant[] = [
  combatant({ id: 1, kind: 'pc', character_id: 21, name: LONG_NAME, team: 'party', initiative: 25, x: 2, y: 2, hp_current: 1250, hp_max: 1480, temp_hp: 120, hp_fraction: 1250 / 1480, ac: 27, ac_unknown: true, conditions: TWELVE_CONDITIONS, marker: 'S', inspiration: 1, exhaustion: 4, flags: { dodging: true, disengaged: true, hidden: true, helped_by: { id: 2, name: companionNames[0] }, ready: { trigger: 'the dire wolf matriarch steps into reach of the burned cart', action: 'Attack' }, grappled_by: 16, grappling: [8, 9] }, concentration: { name: 'Mordenkainen’s Magnificent Mansion' }, death_saves: { successes: 2, failures: 2 } }),
  ...companions.map((member, index) =>
    combatant({ id: 2 + index, kind: 'companion', character_id: member.id, name: member.name, team: 'party', initiative: 20 - index, x: 1 + index, y: 4, hp_current: member.hp_current ?? 0, hp_max: member.hp_max ?? 1, hp_fraction: (member.hp_current ?? 0) / (member.hp_max ?? 1), ac: member.ac ?? 10, marker: `C${index + 1}`, alive: member.hp_current !== 0 }),
  ),
  ...enemyNames.map((name, index) =>
    combatant({ id: 7 + index, kind: 'monster', name, team: index === 9 ? 'neutral' : 'enemy', initiative: 15 - index, x: index === 9 ? 12 : 7 + (index % 5) * 2, y: index === 9 ? 6 : 1 + Math.floor(index / 5) * 4, size: index === 9 ? 'H' : 'S', footprint: index === 9 ? 3 : 1, hp_current: 7 - (index % 7), hp_max: 7, hp_fraction: (7 - (index % 7)) / 7, marker: `E${index + 1}`, conditions: index === 0 ? ['Frightened', 'Poisoned', 'Prone'] : [], distance_ft: 5 + index * 10 }),
  ),
];

const stressLog: CombatLogEntry[] = Array.from({ length: 24 }, (_, index) => ({
  id: 24 - index,
  round: 12 - Math.floor(index / 2),
  actor_id: 1 + (index % 16),
  target_id: 16 - (index % 16),
  kind: index % 3 === 0 ? 'attack' : index % 3 === 1 ? 'damage' : 'narration',
  payload: index % 3 === 0 ? { roll: { total: 31, natural: 20 }, effective_ac: 13, hit: true, critical: true, cover: 'three_quarters' } : { applied: 1234, type: 'radiant', resistance: 'resisted by the matriarch’s hide' },
  text: index === 0 ? LONG_SENTENCE : `${sixteen[index % 16]!.name} acts against ${sixteen[15 - (index % 16)]!.name}.`,
  ts: '2026-12-12T20:00:00.000Z',
}));

// --- the long roll and the long decision ------------------------------------

export const longRoll: PendingRoll = {
  id: 141,
  campaign_id: STRESS_ID,
  expr: '4d6+2d8+1d10+1d12+3d4+1d20+17',
  purpose: 'Greatsword of the Last Warden damage against the Dire Wolf Matriarch of the High Moor, with Divine Smite, Hunter’s Mark and the Vigil',
  dc: 30,
  roll_type: 'damage',
  advantage: 'advantage',
  created_at: '',
  resolved_at: null,
  modifier_parts: [
    { label: 'Strength', value: 5 },
    { label: 'Proficiency', value: 6 },
    { label: 'Greatsword of the Last Warden of the Burning Ford', value: 3 },
    { label: 'Road Warden’s Vigil', value: 1 },
    { label: 'Bless', value: 2 },
  ],
  dice_notes: ['Critical hit: every damage die is doubled.', 'Divine Smite adds 2d8 radiant at a first-level slot.'],
  boosts_available: [
    { id: 'b1', name: 'Road Warden’s Vigil, the long form of a homebrew name', describe: LONG_SENTENCE, uses_left: 1, advantage: false, bonus: 1, label: '+1', max: 1, per: 'short', when: 'roll' },
  ],
  boosts_chosen: [],
};

export const overBudget: PowerReport = {
  budget_used: 11,
  budget_allowed: 3,
  items: [
    { part: '+3 to hit with every weapon, always', cost: 4, rule: 'An unconditional +3 costs four points.' },
    { part: 'Resistance to all damage while standing on a road', cost: 4, rule: 'Broad resistance costs four points.' },
    { part: 'Extra 2d8 radiant damage on every hit', cost: 3, rule: 'Extra dice on every hit cost three points.' },
  ],
  verdict: 'over_budget',
  text: 'Eleven points of three: far over the budget for a third-level feature. Accepting it is your call, but the table will feel it.',
};

export const longDecision: PendingDecision = {
  id: 151,
  campaign_id: STRESS_ID,
  kind: 'homebrew_feature',
  payload: {
    name: 'The Unbroken Vigil of the Last Warden of the Burning Ford',
    text: `${LONG_SENTENCE} ${LONG_SENTENCE} While you stand on any road you gain +3 to hit, resistance to all damage and 2d8 extra radiant damage on every hit.`,
    mechanics: { to_hit: 3, extra_damage: { dice: '2d8', per: 'hit' }, resistances: ['all'], effect: LONG_SENTENCE, over_budget: true },
    clause_status: [
      { describe: '+3 to attack rolls', status: 'runs', reasons: [] },
      { describe: 'Resistance to all damage while on a road', status: 'planned', reasons: ['Roads are not on the battle map yet.'] },
      { describe: '2d8 radiant on every hit', status: 'reminds', reasons: [LONG_SENTENCE] },
    ],
    justification: LONG_SENTENCE,
    report: overBudget,
    character_id: 21,
  },
  created_at: '',
  resolved_at: null,
};

const longRolls: DiceEntry[] = Array.from({ length: 12 }, (_, index) => ({
  ...(index < 3 ? { roll_type: index === 1 ? 'save' : 'attack', roller: LONG_NAME, team: index === 2 ? 'enemy' : 'party', encounter_id: 7, log_id: 40 + index } : {}),
  key: `s${index}`,
  purpose: index === 0 ? longRoll.purpose : `Attack ${index + 1}`,
  expr: index === 0 ? longRoll.expr : '1d20+11',
  groups: index === 0
    ? [{ value: 14, dice: [{ value: 6, modifiers: [] }, { value: 1, modifiers: [] }, { value: 3, modifiers: [] }, { value: 4, modifiers: [] }] }, '+', { value: 9, dice: [{ value: 8, modifiers: [] }, { value: 1, modifiers: [] }] }, '+', 17]
    : [{ value: 20, dice: [{ value: 20, modifiers: [] }, { value: 3, modifiers: ['drop'] }] }, '+', 11],
  total: index === 0 ? 1040 : 31,
  dc: 30,
  outcome: index % 2 === 0 ? 'critical_hit' : 'success',
  natural: index === 0 ? null : 20,
  overridden: index === 1,
  rules_applied: ['tool proficiency +2', 'exhaustion -8', 'Bless +1d4', 'cover +5'],
  ts: '2026-12-12T20:00:00.000Z',
}));

// --- the long codex ---------------------------------------------------------

const longEntities: EntityView[] = westmarch.entities.map((entity) => ({
  ...entity,
  name: entity.kind === 'place' ? LONG_PLACE : `${entity.name}, ${LONG_NAME}`,
  summary: LONG_SENTENCE,
  notes: `${LONG_SENTENCE}\n\n${LONG_SENTENCE}`,
  portrait_path: null,
  voice: entity.voice ? { speech_pattern: LONG_SENTENCE, catchphrase: LONG_SENTENCE, goal: LONG_SENTENCE, fear: LONG_SENTENCE, attitude: 'Wary, steady, a letter unanswered for nine days' } : null,
}));

const stressSnapshot: Snapshot = {
  ...westmarchSnapshot,
  campaign: { ...westmarchSnapshot.campaign, id: STRESS_ID, name: `The Ashen Road to ${LONG_PLACE}`, premise: LONG_SENTENCE, setting_name: LONG_PLACE },
  session: { id: 99, number: 1234, started_at: '2026-12-12T18:00:00.000Z' },
  last_recap: `${LONG_SENTENCE} ${LONG_SENTENCE}`,
  current_scene: { id: 9, title: LONG_PLACE, summary: LONG_SENTENCE, location_name: LONG_PLACE },
  previous_scene: { id: 8, title: LONG_PLACE, summary: LONG_SENTENCE, location_name: LONG_PLACE },
  pc: hero,
  companions,
  open_quests: Array.from({ length: 9 }, (_, index) => ({
    id: 10 + index,
    title: index === 0 ? `Carry the tithe to ${LONG_PLACE}` : `Quest ${index + 1}`,
    kind: index === 0 ? 'main' : index % 2 ? 'side' : 'personal',
    status: 'open',
    summary: LONG_SENTENCE,
    chapter_id: 3,
    steps: Array.from({ length: 6 }, (__, step) => ({ id: index * 10 + step, text: step === 0 ? LONG_SENTENCE : `Step ${step + 1}`, done: step < 3 })),
  })),
  canon_facts: Array.from({ length: 14 }, (_, index) => ({ id: index + 1, subject: index % 3 === 0 ? LONG_PLACE : LONG_NAME, fact: LONG_SENTENCE, chapter_id: 3 })),
  encounter: { ...westmarch.battle, combatants: sixteen },
  story: {
    ...westmarchSnapshot.story!,
    chapter: { ...westmarchSnapshot.story!.chapter!, number: 128, title: `Smoke on the Road to ${LONG_PLACE}`, goal: LONG_SENTENCE },
    recaps: Array.from({ length: 12 }, (_, index) => ({ id: index + 1, chapter_id: index + 1, number: index + 1, title: index === 0 ? LONG_PLACE : `Chapter ${index + 1}`, summary: LONG_SENTENCE })),
    threads: Array.from({ length: 10 }, (_, index) => ({ id: index + 1, title: index === 0 ? LONG_SENTENCE : `Thread ${index + 1}`, status: index % 4 === 3 ? 'resolved' : 'open', hidden: false, summary: LONG_SENTENCE, chapter_id: 3 })),
    clues: Array.from({ length: 10 }, (_, index) => ({ id: index + 1, thread_id: (index % 3) + 1, text: LONG_SENTENCE, hidden: false, status: 'found', found_at_scene_id: 4, planted_at: '2026-12-10T18:00:00.000Z' })),
  },
  now: { year: 10031, month: 12, day: 31, hour: 23, minute: 59, month_name: 'The Long Dark Before the Lantern Festival', date_text: '31 The Long Dark Before the Lantern Festival 10031', time_of_day: 'the last hour before midnight', season: 'deep midwinter', weather: 'freezing fog with sleet blowing in off the high moor' },
  rumours: Array.from({ length: 10 }, (_, index) => ({ id: index + 1, scope: index % 3 === 0 ? 'world' : index % 3 === 1 ? 'region' : 'location', text: LONG_SENTENCE, source_kind: 'tavern', thread_id: index < 3 ? 1 : null, heard_at: '2026-12-12T18:40:00.000Z', resolved: index === 9, ...(index === 9 ? { truth: 'twisted' as const } : {}), chapter_id: 3, followed: index === 1 })),
  journal: Array.from({ length: 10 }, (_, index) => ({ id: index + 1, chapter_id: 3, text: `${LONG_SENTENCE} ${index + 1}`, created_at: '2026-12-12T18:55:00.000Z' })),
};

export const stress: FixtureWorld = {
  ...westmarch,
  campaignId: STRESS_ID,
  snapshot: stressSnapshot,
  campaigns: Array.from({ length: 8 }, (_, index) => ({
    id: STRESS_ID + index * 100,
    name: index === 0 ? `The Ashen Road to ${LONG_PLACE}` : `${LONG_PLACE} ${index + 1}`,
    story_shape: index % 2 ? 'sandbox' : 'structured',
    created_at: '2026-12-01T18:00:00.000Z',
    last_recap_snippet: LONG_SENTENCE,
    pc: { name: LONG_NAME, level: 20, class: 'Fighter' },
    setting_name: LONG_PLACE,
    needs_fill: { name: index === 1, premise: index === 1 },
    character_draft: index === 2 ? { name: LONG_NAME, species: 'Human' } : null,
  })),
  battle: { ...westmarch.battle, round: 999, combatants: sixteen, active: { id: 1, name: LONG_NAME, team: 'party', kind: 'pc' }, log_tail: stressLog.slice(0, 5) },
  combatLog: stressLog,
  encounterEnd: {
    ...westmarch.encounterEnd,
    rounds: 999,
    xp_suggestion: 155000,
    defeated: enemyNames.map((name) => ({ name, cr: 30, xp: 155000 })),
    combatants: sixteen.map((c) => ({ id: c.id, name: c.name, team: c.team, damage_dealt: 12345, damage_taken: 9876, healed: 4321, alive: c.alive })),
  },
  rolls: longRolls,
  pendingRolls: [longRoll],
  decisions: [longDecision],
  glossary: Array.from({ length: 20 }, (_, index) => ({ term: index === 0 ? LONG_PLACE : `Term ${index + 1}`, definition: LONG_SENTENCE, source: index % 2 ? 'srd' : 'campaign', chapter_id: 3 })),
  rumours: stressSnapshot.rumours ?? [],
  codex: westmarch.codex.map((item, index) => ({ ...item, name: longEntities[index]?.name ?? item.name, summary: LONG_SENTENCE, portrait_path: null })),
  entities: longEntities,
  trees: Object.fromEntries(Object.entries(westmarch.trees).map(([id, tree]) => [id, { ...tree, name: LONG_NAME, links: tree.links.map((link) => ({ ...link, name: `${link.name}, ${LONG_NAME}` })) }])),
  townMaps: Object.fromEntries(Object.entries(westmarch.townMaps).map(([id, map]) => [id, { ...map, name: LONG_PLACE, kind: 'city' as const }])),
  buildings: Object.fromEntries(Object.entries(westmarch.buildings).map(([id, list]) => [id, list.map((building) => ({ ...building, name: LONG_PLACE }))])),
  timelines: Object.fromEntries(Object.entries(westmarch.timelines).map(([id, list]) => [id, list.map((entry) => ({ ...entry, text: LONG_SENTENCE, days_ago: 3650 }))])),
  library: {
    campaign: westmarch.library.campaign.map((row) => ({ ...row, name: overBudget.text, power_report: overBudget, power_label: 'over_budget' })),
    library: westmarch.library.campaign.map((row) => ({ ...row, id: 99, scope: 'library', name: LONG_PLACE })),
  },
  playProfile: {
    tags: Object.fromEntries(Array.from({ length: 14 }, (_, index) => [`a-very-long-play-tag-${index + 1}`, 999 - index])),
    exemplars: Array.from({ length: 6 }, (_, index) => ({ text: LONG_SENTENCE, tags: ['protective', 'bold', `tag-${index}`], created_at: '2026-12-12T19:12:00.000Z' })),
    engine: westmarch.playProfile.engine,
  },
  levelUp: {
    ...westmarch.levelUp,
    character_id: 21,
    level_up: westmarch.levelUp.level_up && {
      ...westmarch.levelUp.level_up,
      prepared_at: '2026-12-12T19:31:00.000Z',
      suggestions: westmarch.levelUp.level_up.suggestions.map((suggestion) => ({ ...suggestion, name: overBudget.text, text: LONG_SENTENCE, report: overBudget })),
    },
  },
  world: {
    news: Array.from({ length: 8 }, (_, index) => ({ id: index + 1, text: LONG_SENTENCE, local: index % 2 === 0 })),
    clocks: [{ id: 1, faction: LONG_PLACE, emblem: null, goal: LONG_SENTENCE, filled: 11, size: 12, signs: [LONG_SENTENCE, LONG_SENTENCE] }],
    regard: [{ id: 1, faction: LONG_PLACE, emblem: null, value: -9, reasons: [{ reason: LONG_SENTENCE, value: -9 }] }],
  },
  region: westmarch.region && { ...westmarch.region, name: LONG_PLACE, tags: ['farmland', 'river', 'mountains', 'swamp', 'coast', 'old empire'], settlements: Array.from({ length: 12 }, (_, index) => ({ name: `${LONG_PLACE} ${index + 1}`, size: 'city' })), areas: 99, dangers: 42 },
  regionMap: westmarch.regionMap && { ...westmarch.regionMap, name: LONG_PLACE, places: westmarch.regionMap.places.map((place) => ({ ...place, name: LONG_PLACE })), counties: [{ name: LONG_PLACE, realm: 0 }, { name: LONG_NAME, realm: 0 }] },
  settings: { ...westmarch.settings, cheat_mode: true, roll_timeout_s: 86400 },
  presets: {
    presets: westmarch.presets.presets.map((preset, index) => ({
      ...preset,
      name: index === 0 ? LONG_PLACE : preset.name,
      pitch: LONG_SENTENCE,
      tone: ['grounded', 'hopeful', 'grim when it has to be', 'slow-burning'],
      themes: ['trade', 'duty', 'debts that outlive the people who made them'],
      content_notes: LONG_SENTENCE,
      suggested_classes: [{ class: 'Fighter', why: LONG_SENTENCE }, { class: 'Cleric', why: LONG_SENTENCE }],
    })),
    tone_dials: westmarch.presets.tone_dials.map((dial) => ({ ...dial, name: `${dial.name} on the road to ${LONG_PLACE}`, levels: ['Gentle, nobody you love is ever at risk', 'Fair, with real stakes', 'Deadly, and the dice decide'] })),
    session_zero_fields: westmarch.presets.session_zero_fields.map((field) => ({ ...field, help: LONG_SENTENCE })),
  },
  sheets: [{ ...hero, id: 22, name: companionNames[0], role: 'companion' }],
  card: {
    kind: 'A ruling the engine cannot run, asked of you',
    asker: LONG_NAME,
    seconds: 86400,
    what: LONG_SENTENCE,
    odds: 'Almost impossible, and the step is a word you have not seen before',
    stakes: LONG_SENTENCE,
    notices: `${companionNames.join(', ')}, and everyone on the market square.`,
    why: `${LONG_SENTENCE} ${LONG_SENTENCE}`,
    irreversible: true,
    actions: ['Burn the cart and everything in it', 'Ask the wardens of the Westmarch Watch first', 'Walk on'],
  },
  tactics: { distance_ft: 1205, line_of_sight: false, cover: 'three-quarters', in_reach: false, in_range: { normal: false, long: true }, path_cost_ft: 2410 },
};

// --- the empty world --------------------------------------------------------

const emptySnapshot: Snapshot = {
  campaign: { id: EMPTY_ID, name: 'A story not yet begun', story_shape: 'sandbox', premise: null },
  session: { id: 1, number: 1, started_at: '2026-12-12T18:00:00.000Z' },
  last_recap: null,
  current_scene: null,
  previous_scene: null,
  pc: null,
  open_quests: [],
  canon_facts: [],
  recent_events: [],
  glossary_terms: [],
  events_since_checkpoint: 0,
  has_checkpoint: false,
  calendar_set: false,
  encounter: null,
  companions: [],
  story: { outline: { premise: null, ending: null, secret_notes: null }, act: null, chapter: null, recaps: [], threads: [], clues: [] },
  now: undefined,
  rumours: [],
  journal: [],
};

/** No character, no scene, no date, and every list empty. */
export const empty: FixtureWorld = {
  ...westmarch,
  campaignId: EMPTY_ID,
  snapshot: emptySnapshot,
  campaigns: [],
  battle: { ...westmarch.battle, combatants: [], active: null, legal_actions: [], effects: [], log_tail: [], map: { w: 8, h: 6, rows: Array.from({ length: 6 }, () => '........'), features: [] } },
  combatLog: [],
  encounterEnd: { ...westmarch.encounterEnd, rounds: 0, xp_suggestion: 0, defeated: [], combatants: [] },
  rolls: [],
  pendingRolls: [],
  decisions: [],
  glossary: [],
  rumours: [],
  codex: [],
  entities: [],
  trees: {},
  townMaps: {},
  buildings: {},
  timelines: {},
  library: { campaign: [], library: [] },
  playProfile: { tags: {}, exemplars: [], engine: { skills: {}, rolls: {}, actions: {}, effects: {} } },
  levelUp: { character_id: 0, available: false, level_up: null },
  world: null,
  region: null,
  regionMap: null,
  sheets: [],
  presets: { presets: [], tone_dials: [], session_zero_fields: [] },
  characterOptions: { classes: [], species: [], backgrounds: [] },
  spellDetails: {},
};

/** Every fixture world the stand-in answers for, by campaign id. */
export const WORLDS: Record<number, FixtureWorld> = { [westmarch.campaignId]: westmarch, [STRESS_ID]: stress, [EMPTY_ID]: empty };

/** Party members the stress set seats beside the hero: with the hero, a party of six. */
export const stressCompanions = companions;
