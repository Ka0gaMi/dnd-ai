// The screenshot gate's world: two small campaigns and a set of skirmishes through the real engine, holding only what a
// player may see. No secret notes, hidden notes or DM-only fields are written; the window's own filters are not what keeps them out.
import { NumberGenerator } from '@dice-roller/rpg-dice-roller';
import { sweepAfterReply, sweepDone } from '../../src/combat/act.js';
import { attack } from '../../src/combat/attack.js';
import { advanceTurn, startEncounter } from '../../src/combat/engine.js';
import { withCombatLock } from '../../src/combat/mutex.js';
import { createPendingReaction, opportunityCard } from '../../src/combat/reactions.js';
import { activeEncounter, getBattleState, getCombatant, saveCombatant } from '../../src/combat/state.js';
import { setCalendar } from '../../src/core/calendar.js';
import { addCanonFact, createCampaign, upsertQuests } from '../../src/core/campaign.js';
import { createCharacter, createCompanion } from '../../src/core/character.js';
import { upsertEntity } from '../../src/core/codex.js';
import { savePortraitUpload } from '../../src/core/portraits.js';
import { createPendingRoll } from '../../src/core/rolls.js';
import { updateSettings } from '../../src/core/settings.js';
import { openChapter } from '../../src/core/story.js';
import type { Db } from '../../src/db/connection.js';
import { launchSkirmish, type LaunchInput } from '../../src/skirmish/launch.js';

/** The two themes the gate photographs; an ended fight is ended live once per theme, so each pass has its own. */
export type ThemeName = 'light' | 'dark';

export interface Seeded {
  /** A quiet scene in a market town. */
  town: number;
  /** A fight on a forest road with the player's attack roll waiting in the dock. */
  fight: number;
  /** The tutorial skirmish on the player's first turn, its tips arriving; only photographed. */
  turn: number;
  /** The tutorial again, with a rat two cells east of Bram: the smoke plays it by keys. */
  smoke: number;
  /** A practice fight on a ghoul's turn, a reaction card open for the player's fighter; only photographed. */
  reaction: number;
  /** Per theme, a fight with every foe down: the gate's drive ends it in victory once the page is open. */
  victory: Record<ThemeName, number>;
  /** Per theme, a fight with the party down: the gate's drive ends it in defeat once the page is open. */
  defeat: Record<ThemeName, number>;
}

/** Every die the engine rolls in the gate's process comes from this seed, so each run plays and photographs the same fights. */
export const DICE_SEED = 20261215;

/** Pins the dice library's generator; the engine still rolls through src/core/dice.ts, only from a fixed sequence. */
export function pinDice(seed: number = DICE_SEED): void {
  NumberGenerator.generator.engine = NumberGenerator.engines.MersenneTwister19937.seed(seed);
}

function party(db: Db, o: { name: string; premise: string; place: string; placeSummary: string; scene: string; quest: string; steps: string[] }): number {
  // The engine rolls initiative while seeding (the player would be asked and waited for); the table's defaults return after.
  const { campaign_id } = createCampaign(db, { name: o.name, story_shape: 'sandbox', premise: o.premise, settings: { player_rolls: 'none' } });
  createCharacter(db, {
    campaign_id,
    name: 'Bram',
    species: 'Human',
    class: 'Fighter',
    background: 'Soldier',
    ability_method: 'standard_array',
    abilities: { str: 15, dex: 13, con: 14, int: 8, wis: 12, cha: 10 },
    ability_bonuses: { str: 2, con: 1 },
    skill_choices: ['athletics', 'perception', 'insight'],
  });
  createCompanion(db, {
    campaign_id,
    name: 'Sister Elowen',
    source: { class: 'Cleric', species: 'Human', background: 'Acolyte' },
    personality: 'Calm and dry-witted; keeps the party patched up and alive.',
  });
  openChapter(db, { campaign_id, title: o.quest, goal: o.steps[0] });
  upsertEntity(db, { campaign_id, kind: 'place', name: o.place, summary: o.placeSummary });
  upsertQuests(db, campaign_id, [{ title: o.quest, kind: 'main', summary: o.steps.join(', then '), steps: o.steps.map((text) => ({ text })) }]);
  addCanonFact(db, { campaign_id, subject: o.place, fact: o.placeSummary });
  const session = db.prepare('SELECT current_session_id AS id FROM campaign WHERE id = ?').get(campaign_id) as { id: number };
  const scene = db
    .prepare('INSERT INTO scene (session_id, campaign_id, title, location_name, started_at) VALUES (?, ?, ?, ?, ?)')
    .run(session.id, campaign_id, o.scene, o.place, '2026-12-14T18:00:00.000Z');
  db.prepare('UPDATE campaign SET current_scene_id = ? WHERE id = ?').run(Number(scene.lastInsertRowid), campaign_id);
  setCalendar(db, campaign_id, { year: 1203, month: 9, day: 14, hour: 17 });
  return campaign_id;
}

/** The player rolls again, and gets the longest timeout so the waiting card outlasts the whole run. */
function playerRolls(db: Db, campaignId: number): void {
  updateSettings(db, campaignId, { player_rolls: 'all', roll_timeout_s: 600 });
}

/** A one-pixel brown picture for each creature on the skirmish screens, so the window's portrait lookup finds one instead of a 404. */
const PIXEL = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGPoyvICAALAAT/BXX2lAAAAAElFTkSuQmCC', 'base64');

/** Launches a skirmish and waits until the foes' opening turns, if they lead, have played. */
async function launched(db: Db, input: LaunchInput): Promise<number> {
  const { campaign_id } = await launchSkirmish(db, input);
  await sweepDone(campaign_id);
  for (const creature of new Set((getBattleState(db, campaign_id)?.combatants ?? []).filter((c) => c.kind === 'monster').map((c) => c.name.replace(/\s+\d+$/, '')))) {
    savePortraitUpload({ db, campaign_id, subject: { creature }, bytes: PIXEL });
  }
  return campaign_id;
}

/** Moves a token by the engine's own combatant write, for a layout the photographs and the smoke rely on. */
function place(db: Db, campaignId: number, name: string, x: number, y: number): void {
  const encounter = activeEncounter(db, campaignId)!;
  const found = getBattleState(db, campaignId)!.combatants.find((c) => c.name === name);
  if (!found) throw new Error(`seed: no ${name} in campaign ${campaignId}`);
  saveCombatant(db, { ...getCombatant(db, encounter.id, found.id), x, y });
}

const partyOf = (db: Db, campaignId: number) => getBattleState(db, campaignId)!.combatants.filter((c) => c.team === 'party');
const foesOf = (db: Db, campaignId: number) => getBattleState(db, campaignId)!.combatants.filter((c) => c.team === 'enemy');

/** Plays turns through the engine, the attacker swinging on each of its own and everyone else passing, until the target is down. */
async function beatDown(db: Db, campaignId: number, attackerName: string, targetName: string, most = 60): Promise<void> {
  updateSettings(db, campaignId, { player_rolls: 'none' });
  try {
    for (let step = 0; step < most; step += 1) {
      const state = getBattleState(db, campaignId)!;
      const attacker = state.combatants.find((c) => c.name === attackerName)!;
      const target = state.combatants.find((c) => c.name === targetName)!;
      if (target.hp_current <= 0 || !target.alive) return;
      if (state.active?.id !== attacker.id) {
        await advanceTurn(db, campaignId);
        continue;
      }
      const action = attacker.kind === 'monster' ? meleeAttackOf(db, campaignId, attacker.id) : FIGHTER_WEAPON;
      try {
        await attack(db, { campaign_id: campaignId, attacker_id: attacker.id, target_id: target.id, action_name: action });
      } catch {
        // The turn's attacks are spent: the turn passes.
        await advanceTurn(db, campaignId);
      }
    }
    throw new Error(`seed: ${targetName} is still standing after ${most} steps`);
  } finally {
    updateSettings(db, campaignId, { player_rolls: 'all' });
  }
}

/** The practice fighter's own weapon, as its starting gear names it. */
const FIGHTER_WEAPON = 'Greatsword';

/** A monster's first melee attack, as its SRD stat block names it. */
function meleeAttackOf(db: Db, campaignId: number, id: number): string {
  const block = getCombatant(db, activeEncounter(db, campaignId)!.id, id).stat_block;
  const found = block?.actions.find((a) => /melee attack roll/i.test(a.text));
  if (!found) throw new Error(`seed: no melee attack for combatant ${id}`);
  return found.name;
}

/**
 * The skirmishes the live screens and the smoke stand on, each built the same way on every run. Seeded once the
 * server runs: its start lets open reaction cards go and drives every window-run fight left on a foe's turn.
 */
export async function seedSkirmishes(db: Db): Promise<Omit<Seeded, 'town' | 'fight'>> {
  const turn = await launched(db, { scenario: 'tutorial' });

  const smoke = await launched(db, { scenario: 'tutorial' });
  const bram = partyOf(db, smoke)[0]!;
  place(db, smoke, 'Giant Rat 1', bram.x + 2, bram.y);

  const reaction = await launched(db, { scenario: 'practice', foes: [{ creature: 'Ghoul', count: 1 }] });
  const fighter = partyOf(db, reaction)[0]!;
  place(db, reaction, 'Ghoul', fighter.x + 1, fighter.y);
  const ghoul = foesOf(db, reaction)[0]!;
  // The card comes on the ghoul's turn, as it would when the ghoul walks away.
  for (let turns = 0; getBattleState(db, reaction)!.active?.id !== ghoul.id; turns += 1) {
    if (turns > 4) throw new Error('seed: the ghoul’s turn never came');
    await advanceTurn(db, reaction);
  }
  const encounter = activeEncounter(db, reaction)!;
  const card = opportunityCard(db, getCombatant(db, encounter.id, fighter.id), getCombatant(db, encounter.id, ghoul.id));
  if (!card) throw new Error('seed: the fighter has no opportunity attack on the ghoul');
  createPendingReaction(db, encounter, card);

  const victory = {} as Record<ThemeName, number>;
  const defeat = {} as Record<ThemeName, number>;
  for (const theme of ['light', 'dark'] as const) {
    const won = await launched(db, { scenario: 'practice', foes: [{ creature: 'Goblin Warrior', count: 2 }] });
    const hero = partyOf(db, won)[0]!;
    place(db, won, 'Goblin Warrior 1', hero.x + 1, hero.y);
    place(db, won, 'Goblin Warrior 2', hero.x + 1, hero.y + 1);
    await beatDown(db, won, hero.name, 'Goblin Warrior 1');
    await beatDown(db, won, hero.name, 'Goblin Warrior 2');
    victory[theme] = won;

    const lost = await launched(db, { scenario: 'practice', foes: [{ creature: 'Bandit Captain', count: 1 }] });
    const beaten = partyOf(db, lost)[0]!;
    place(db, lost, 'Bandit Captain', beaten.x + 1, beaten.y);
    await beatDown(db, lost, 'Bandit Captain', beaten.name);
    defeat[theme] = lost;
  }
  return { turn, smoke, reaction, victory, defeat };
}

/** The drive a window-run fight takes after the player's call: here it finds a side with nobody standing and ends the fight. */
export function endByDrive(db: Db, campaignId: number): Promise<void> {
  return withCombatLock(campaignId, () => sweepAfterReply(db, campaignId));
}

/** Seeds the two story campaigns and returns their ids; maps are fixed by their seeds, and initiative and every roll by `pinDice`. */
export async function seedScreens(db: Db): Promise<Pick<Seeded, 'town' | 'fight'>> {
  pinDice();
  const town = party(db, {
    name: 'The Hollow Market',
    premise: 'Bram the Fighter and Sister Elowen the cleric arrive in Quillmere, a market town on a marsh causeway, looking for work and lodging.',
    place: 'Quillmere',
    placeSummary: 'A marsh-edge market town of reed-roofed stalls, a causeway gate, and a tight-lipped watch.',
    scene: 'Arrival at the market square',
    quest: 'Settle in at Quillmere',
    steps: ['Find a place to sleep', 'Find paying work'],
  });
  const fight = party(db, {
    name: 'The Millbrook Road',
    premise: 'Bram and Sister Elowen carry a sealed tithe of silver from Millbrook to the abbey at Ashford, along a forest road that has gone dangerous.',
    place: 'The Ashford road',
    placeSummary: 'A rutted forest road through old oak woods, a day from Millbrook.',
    scene: 'Ambush at the cutting',
    quest: 'Deliver the tithe to Ashford Abbey',
    steps: ['Get through the forest road', 'Reach Ashford Abbey'],
  });
  await startEncounter(db, { campaign_id: fight, seed: 7, terrain: 'road', size: 'small', enemies: [{ creature: 'Goblin Warrior', count: 2 }] });
  playerRolls(db, town);
  playerRolls(db, fight);
  createPendingRoll(db, { campaign_id: fight, expr: '1d20+5', purpose: 'Attack the goblin with the longsword', roll_type: 'attack' });
  return { town, fight };
}
