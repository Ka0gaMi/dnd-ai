// The screenshot gate's world: two small campaigns through the real engine, holding only what a player may see.
// No secret notes, hidden notes or DM-only fields are written; the window's own filters are not what keeps them out.
import { startEncounter } from '../../src/combat/engine.js';
import { setCalendar } from '../../src/core/calendar.js';
import { addCanonFact, createCampaign, upsertQuests } from '../../src/core/campaign.js';
import { createCharacter, createCompanion } from '../../src/core/character.js';
import { upsertEntity } from '../../src/core/codex.js';
import { createPendingRoll } from '../../src/core/rolls.js';
import { updateSettings } from '../../src/core/settings.js';
import { openChapter } from '../../src/core/story.js';
import type { Db } from '../../src/db/connection.js';

export interface Seeded {
  /** A quiet scene in a market town. */
  town: number;
  /** A fight on a forest road with the player's attack roll waiting in the dock. */
  fight: number;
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

/** Seeds both campaigns and returns their ids; the fight's map is fixed by its seed, its initiative by the engine's dice. */
export async function seedScreens(db: Db): Promise<Seeded> {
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
