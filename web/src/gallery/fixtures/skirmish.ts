// The skirmish page's fixtures: the scenarios, saved skirmishes with their fight records, the bestiary and the player's characters.
import type {
  BestiaryCreature,
  FightRecord,
  FoePick,
  Launched,
  OwnCharacter,
  RecordCombatant,
  ScenarioItem,
  SkirmishItem,
  SkirmishList,
} from '../../lib/skirmish';
import type { CampaignListItem } from '../../lib/types';
import { LONG_NAME } from './stress';

const LIMITS: SkirmishList['limits'] = { foes: { per_entry: 8, total: 12, entries: 6 }, sizes: ['small', 'medium', 'large'] };

export const SCENARIOS: ScenarioItem[] = [
  {
    id: 'tutorial',
    title: 'First Blood',
    description: 'A first fight: one fighter, two giant rats, open ground. Learn to move, attack and end your turn.',
    party: 'Bram, a level 1 Fighter (you)',
    foes: 'Two giant rats.',
    difficulty: 'Low',
  },
  {
    id: 'ambush',
    title: 'Ambush on the Road',
    description: 'Goblins spring from the trees along a forest road. Hold together and cut them down.',
    party: "Bram, a level 3 Fighter (you); and Sister Elowen, a level 3 Cleric. Bram carries Roadwarden's Resolve, a homebrew boon.",
    foes: 'Four goblin warriors and a goblin boss.',
    difficulty: 'Moderate',
  },
  {
    id: 'crypt',
    title: 'The Crypt Door',
    description: 'The dead stir in a sealed crypt: bones that know no fear, and ghouls that hunger for the fallen.',
    party: 'Bram, a level 5 Fighter (you); Sister Elowen, a level 5 Cleric; and Wren, a level 5 Rogue',
    foes: 'Three skeletons, an ogre zombie, two ghouls and a wight.',
    difficulty: 'High',
  },
  {
    id: 'veterans',
    title: 'Veterans of the Long War',
    description: 'Five seasoned heroes hold a ruined fort against giants and trolls. A hard fight, and a showcase of class features.',
    party: 'Bram, a level 11 Fighter (you); Sister Elowen, a level 11 Cleric; Wren, a level 11 Rogue; Maelis, a level 11 Wizard; and Tarn, a level 11 Barbarian',
    foes: 'Two fire giants and three trolls.',
    difficulty: 'Beyond High',
  },
  {
    id: 'practice',
    title: 'Practice Yard',
    description: 'Try out any class at any level against a training dummy that never strikes back.',
    party: 'Bram, a level 5 Fighter (you)',
    foes: 'One suit of training armor that never attacks.',
    difficulty: 'Low',
    choices: {
      classes: ['Barbarian', 'Bard', 'Cleric', 'Druid', 'Fighter', 'Monk', 'Paladin', 'Ranger', 'Rogue', 'Sorcerer', 'Warlock', 'Wizard'],
      level: { min: 1, max: 20 },
      default: { class: 'Fighter', level: 5 },
    },
  },
];

const saveCard = (id: number, title: string, scenario: ScenarioItem, pc: CampaignListItem['pc']): CampaignListItem => ({
  id,
  name: `Skirmish: ${title}`,
  story_shape: 'sandbox',
  created_at: '2026-12-15T14:00:00.000Z',
  last_recap_snippet: null,
  pc,
  premise: scenario.description,
});

const fighter = (id: number, name: string, team: RecordCombatant['team'], dealt: number, taken: number, alive = true, healed = 0): RecordCombatant => ({
  id,
  name,
  team,
  damage_dealt: dealt,
  damage_taken: taken,
  healed,
  alive,
});

export const victory: FightRecord = {
  outcome: 'victory',
  rounds: 3,
  combatants: [fighter(1, 'Bram', 'party', 17, 4), fighter(2, 'Giant Rat 1', 'enemy', 4, 9, false), fighter(3, 'Giant Rat 2', 'enemy', 0, 8, false)],
  biggest_hit: { by: 'Bram', on: 'Giant Rat 1', amount: 9 },
  dropped: ['Giant Rat 1', 'Giant Rat 2'],
};

export const defeat: FightRecord = {
  outcome: 'defeat',
  rounds: 5,
  combatants: [
    fighter(1, 'Bram', 'party', 21, 28, true),
    fighter(2, 'Sister Elowen', 'party', 6, 24, true, 11),
    fighter(3, 'Goblin Warrior 1', 'enemy', 9, 7, false),
    fighter(4, 'Goblin Warrior 2', 'enemy', 12, 0),
    fighter(5, 'Goblin Boss', 'enemy', 31, 13),
  ],
  biggest_hit: { by: 'Goblin Boss', on: 'Bram', amount: 12 },
  dropped: ['Goblin Warrior 1', 'Sister Elowen', 'Bram'],
};

export const abandoned: FightRecord = {
  outcome: 'other',
  rounds: 1,
  combatants: [fighter(1, 'Bram', 'party', 0, 0), fighter(2, 'Training Armor', 'enemy', 0, 0)],
  biggest_hit: null,
  dropped: [],
};

const item = (
  id: number,
  scenario: ScenarioItem,
  state: SkirmishItem['state'],
  record: FightRecord | null,
  extra: Partial<SkirmishItem> = {},
): SkirmishItem => ({
  id,
  campaign_id: 9100 + id,
  scenario: scenario.id,
  title: scenario.title,
  created_at: `2026-12-1${id % 6}T1${id % 10}:30:00.000Z`,
  seed: 101,
  party: scenario.party,
  foes: scenario.foes,
  custom_foes: false,
  state,
  record,
  campaign: saveCard(9100 + id, scenario.title, scenario, { name: 'Bram', level: 1, class: 'Fighter' }),
  ...extra,
});

const [tutorial, ambush, crypt, veterans, practice] = SCENARIOS as [ScenarioItem, ScenarioItem, ScenarioItem, ScenarioItem, ScenarioItem];

export const skirmishList: SkirmishList = {
  scenarios: SCENARIOS,
  skirmishes: [
    item(4, ambush, 'running', null),
    item(3, ambush, 'ended', defeat),
    item(2, practice, 'ended', abandoned),
    item(1, tutorial, 'ended', victory),
  ],
  limits: LIMITS,
};

const LONG_TITLE = 'Veterans of the Long War at the Drowned Abbey of Saint Wendreth, Below the Old Weir';

/** Twelve foes in six kinds: the most a player's own list may hold. */
export const twelveFoes: FoePick[] = [
  { creature: 'Fire Giant', count: 2 },
  { creature: 'Troll', count: 3 },
  { creature: 'Goblin Warrior', count: 2 },
  { creature: 'Animated Armor', count: 1 },
  { creature: 'Ogre Zombie', count: 2 },
  { creature: 'Swarm of Venomous Snakes', count: 2 },
];

const longRecord: FightRecord = {
  outcome: 'retreat',
  rounds: 14,
  combatants: [
    fighter(1, LONG_NAME, 'party', 412, 233, true, 64),
    fighter(2, 'Sister Elowen of the Grey Lantern', 'party', 96, 140, true, 188),
    fighter(3, 'Wren', 'party', 301, 77, false),
    fighter(4, 'Maelis the Unhurried', 'party', 355, 61),
    fighter(5, 'Tarn Ironside', 'party', 280, 290, false),
    ...Array.from({ length: 3 }, (_, i) => fighter(10 + i, `Troll ${i + 1}`, 'enemy', 120 + i * 7, 160 + i * 11, i !== 2)),
    fighter(20, 'Fire Giant 1', 'enemy', 210, 182),
    fighter(21, 'Fire Giant 2', 'enemy', 188, 230, false),
    ...Array.from({ length: 4 }, (_, i) => fighter(30 + i, `Swarm of Venomous Snakes ${i + 1}`, 'enemy', 14, 30, false)),
    fighter(40, 'The Ferryman Who Waits Below the Weir', 'neutral', 0, 0),
  ],
  biggest_hit: { by: 'Fire Giant 2', on: LONG_NAME, amount: 58 },
  dropped: ['Wren', 'Swarm of Venomous Snakes 1', 'Swarm of Venomous Snakes 2', 'Tarn Ironside', 'Fire Giant 2', 'Troll 3', 'Swarm of Venomous Snakes 3', 'Swarm of Venomous Snakes 4'],
};

const longScenarios: ScenarioItem[] = SCENARIOS.map((scenario) =>
  scenario.id === 'veterans' ? { ...scenario, title: LONG_TITLE, description: `${scenario.description} ${scenario.description}` } : scenario,
);

export const skirmishStress: SkirmishList = {
  scenarios: longScenarios,
  skirmishes: [
    item(9, veterans, 'running', null, { title: LONG_TITLE, foes: 'Fire Giant (2), Troll (3), Goblin Warrior (2), Animated Armor, Ogre Zombie (2), Swarm of Venomous Snakes (2)', custom_foes: true }),
    item(8, veterans, 'ended', longRecord, { title: LONG_TITLE }),
    item(7, crypt, 'ended', defeat),
    item(6, ambush, 'ended', null),
  ],
  limits: LIMITS,
};

export const skirmishEmpty: SkirmishList = { scenarios: SCENARIOS, skirmishes: [], limits: LIMITS };

export const ownCharacters: OwnCharacter[] = [
  {
    character_id: 501, campaign_id: 9001, campaign_name: 'The Ashen Road', name: 'Bram', level: 3, class: 'Fighter',
    companions: [{ character_id: 502, name: 'Sister Elowen', level: 3, class: 'Cleric' }],
  },
  { character_id: 511, campaign_id: 9005, campaign_name: 'The Sunken Chapel', name: 'Wren', level: 2, class: 'Rogue', companions: [] },
];

export const ownCharactersLong: OwnCharacter[] = [
  {
    character_id: 601, campaign_id: 9002, campaign_name: 'The Drowned Abbey of Saint Wendreth, Below the Old Weir', name: LONG_NAME, level: 20, class: 'Paladin',
    companions: [
      { character_id: 602, name: 'Sister Elowen of the Grey Lantern', level: 19, class: 'Cleric' },
      { character_id: 603, name: 'Maelis the Unhurried', level: 19, class: 'Wizard' },
      { character_id: 604, name: 'Tarn Ironside', level: 18, class: 'Barbarian' },
      { character_id: 605, name: 'Wren', level: 18, class: 'Rogue' },
      { character_id: 606, name: 'Old Hob, Who Keeps the Bells', level: 17, class: 'Bard' },
    ],
  },
  ...ownCharacters,
];

export const bestiary: BestiaryCreature[] = [
  { name: 'Animated Armor', cr: 1, type: 'Construct', size: 'Medium' },
  { name: 'Fire Giant', cr: 9, type: 'Giant', size: 'Huge' },
  { name: 'Giant Rat', cr: 0.125, type: 'Beast', size: 'Small' },
  { name: 'Goblin Boss', cr: 1, type: 'Fey', size: 'Small' },
  { name: 'Goblin Minion', cr: 0.125, type: 'Fey', size: 'Small' },
  { name: 'Goblin Warrior', cr: 0.25, type: 'Fey', size: 'Small' },
  { name: 'Ogre Zombie', cr: 2, type: 'Undead', size: 'Large' },
  { name: 'Skeleton', cr: 0.25, type: 'Undead', size: 'Medium' },
  { name: 'Swarm of Venomous Snakes', cr: 2, type: 'Beast', size: 'Large' },
  { name: 'Troll', cr: 5, type: 'Giant', size: 'Large' },
];

/** What a launch or a rematch answers in the gallery: the newest running save. */
export const launched: Launched = {
  campaign_id: skirmishList.skirmishes[0]!.campaign_id,
  skirmish: skirmishList.skirmishes[0]!,
  campaign: skirmishList.skirmishes[0]!.campaign,
};

/** A skirmish save as the story shelf would list it, with the longest scenario name the server has. */
export const skirmishSaveCard: CampaignListItem = saveCard(9199, 'Veterans of the Long War', veterans, { name: 'Bram', level: 11, class: 'Fighter' });
