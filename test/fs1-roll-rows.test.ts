// FS1a package 4: every die a fight rolls leaves a roll row tied to the fight, the roller and its kind; the
// dice log shows the ones rolled in the open, never a hidden one, and not an undone call's.
import { Client, InMemoryTransport } from '@modelcontextprotocol/client';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  addCombatant,
  advanceTurn,
  applyEffect,
  attack,
  damageCombatant,
  startEncounter,
  undoLastCombatAction,
  useAction,
} from '../src/combat/engine.js';
import type { BattleMap } from '../src/combat/map.js';
import { activeEncounter, getCombatant, listCombatants, type Combatant } from '../src/combat/state.js';
import { bus, type GameEvent } from '../src/core/bus.js';
import { campaignSnapshot, createCampaign, getCharacterSheet, type CharacterSummary } from '../src/core/campaign.js';
import {
  addItem,
  awardXp,
  createCharacter,
  grantFeature,
  levelUp,
  levelUpOptions,
  type CreateCharacterInput,
  type LevelUpChoices,
} from '../src/core/character.js';
import { clausesSchema, type ClauseInput } from '../src/core/mechanics.js';
import { saveHomebrew } from '../src/core/progression.js';
import { updateSettings } from '../src/core/settings.js';
import { XP_THRESHOLDS, type Ability } from '../src/core/rules.js';
import { openDb, type Db } from '../src/db/connection.js';
import { createGameServer } from '../src/mcp/server.js';
import { classLevelRow, findClass, findSpecies, skillChoiceGroups, spellsForClass } from '../src/srd/lookup.js';
import { startHttpServer } from '../src/transport/http.js';
import { resolvePendingRollsImmediately } from './helpers.js';

let db: Db;
let events: GameEvent[];
let unsubscribe: () => void;
const stops: Array<() => Promise<void>> = [];
const realRandom = Math.random;

/** 0.041 pins every d20 to a natural 20, so an attack always lands. */
const NAT_20 = 0.041;

interface RollRow {
  id: number;
  event_id: number | null;
  expr: string;
  results_json: string;
  total: number;
  purpose: string | null;
  dc: number | null;
  encounter_id: number | null;
  combatant_id: number | null;
  roller: string | null;
  team: string | null;
  roll_type: string | null;
  hidden: number;
  call_id: number | null;
  log_id: number | null;
}

/** A roll as /rolls and the combat event carry it. */
interface ShownRoll {
  id: number;
  event_id: number | null;
  expr: string;
  groups: unknown;
  total: number;
  purpose: string | null;
  dc: number | null;
  roll_type: string | null;
  encounter_id: number | null;
  combatant_id: number | null;
  roller: string | null;
  team: string | null;
  log_id: number | null;
  undone?: boolean;
}

interface Fight {
  campaignId: number;
  encounterId: number;
  pcId: number;
  pc: number;
  goblin: number;
}

beforeEach(() => {
  db = openDb(':memory:');
  events = [];
  unsubscribe = bus.subscribe((event) => events.push(event));
  Math.random = () => NAT_20;
});

afterEach(async () => {
  unsubscribe();
  Math.random = realRandom;
  for (const stop of stops.splice(0)) await stop();
});

const BORG: Omit<CreateCharacterInput, 'campaign_id'> = {
  name: 'Borg',
  species: 'Dwarf',
  class: 'Fighter',
  background: 'Soldier',
  ability_method: 'standard_array',
  abilities: { str: 15, dex: 10, con: 14, int: 8, wis: 12, cha: 13 },
  ability_bonuses: { str: 2, con: 1 },
  skill_choices: ['athletics', 'perception'],
};

const openMap = (): BattleMap => ({ w: 20, h: 10, rows: Array.from({ length: 10 }, () => '.'.repeat(20)), features: [] });

/** A Fighter beside one sturdy goblin, the server rolling every die unless the test says otherwise. */
async function openFight(settings: Record<string, unknown> = { roll_mode: 'auto' }, setup?: (campaignId: number, pcId: number) => void): Promise<Fight> {
  const campaignId = createCampaign(db, { name: 'Roll Rows', story_shape: 'sandbox', settings }).campaign_id;
  const pcId = createCharacter(db, { campaign_id: campaignId, ...BORG }).character!.id;
  setup?.(campaignId, pcId);
  const stopClicking = resolvePendingRollsImmediately(db);
  try {
    await startEncounter(db, { campaign_id: campaignId, seed: 7, terrain: 'road', size: 'small', enemies: [{ creature: 'Goblin Warrior' }] });
  } finally {
    stopClicking();
  }
  const encounterId = activeEncounter(db, campaignId)!.id;
  db.prepare('UPDATE encounter SET map_json = ? WHERE id = ?').run(JSON.stringify(openMap()), encounterId);
  const all = listCombatants(db, encounterId);
  const pc = all.find((c) => c.kind === 'pc')!.id;
  const goblin = all.find((c) => c.team === 'enemy')!.id;
  db.prepare('UPDATE combatant SET x = 3, y = 5 WHERE id = ?').run(pc);
  db.prepare('UPDATE combatant SET x = 4, y = 5, hp_max = 100, hp_current = 100 WHERE id = ?').run(goblin);
  giveTurn(encounterId, pc);
  return { campaignId, encounterId, pcId, pc, goblin };
}

function giveTurn(encounterId: number, id: number): void {
  db.prepare('UPDATE combatant SET action_used = 0, bonus_used = 0, reaction_used = 0, movement_left = speed WHERE id = ?').run(id);
  const index = listCombatants(db, encounterId).findIndex((c) => c.id === id);
  db.prepare('UPDATE encounter SET turn_index = ? WHERE id = ?').run(index, encounterId);
}

/** The turn before this combatant's, so advance_turn opens theirs. */
function turnBefore(encounterId: number, id: number): void {
  const all = listCombatants(db, encounterId);
  const index = all.findIndex((c) => c.id === id);
  db.prepare('UPDATE encounter SET turn_index = ? WHERE id = ?').run((index - 1 + all.length) % all.length, encounterId);
}

const newestRollId = (): number => (db.prepare('SELECT COALESCE(MAX(id), 0) AS id FROM roll').get() as { id: number }).id;
const rowsSince = (id: number): RollRow[] => db.prepare('SELECT * FROM roll WHERE id > ? ORDER BY id').all(id) as RollRow[];

/** Runs a call and answers with the roll rows it left. */
async function rowsOf(run: () => Promise<unknown>): Promise<RollRow[]> {
  const before = newestRollId();
  await run();
  return rowsSince(before);
}

const combatEvents = (campaignId: number): Array<{ tool: string; rolls?: ShownRoll[]; log: Array<{ kind: string; payload: unknown }> }> =>
  events.filter((e) => e.campaign_id === campaignId && e.kind === 'combat').map((e) => e.payload as never);

async function server(): Promise<string> {
  const started = await startHttpServer(db, { port: 0, secret: 'fs1rollrows0123456789abcdef01234' });
  stops.push(started.close);
  return `http://127.0.0.1:${started.port}`;
}

async function dmClient(): Promise<Client> {
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: 'fs1-roll-rows', version: '0.0.0' });
  await Promise.all([createGameServer(db).connect(serverTransport), client.connect(clientTransport)]);
  return client;
}

async function diceLog(base: string, campaignId: number, query = ''): Promise<ShownRoll[]> {
  const res = await fetch(`${base}/api/campaigns/${campaignId}/rolls?limit=200${query}`);
  expect(res.status).toBe(200);
  return (await res.json()) as ShownRoll[];
}

/** One row each, in order, by kind and purpose, all of this fight and this roller. */
function expectRows(rows: RollRow[], fight: Fight, roller: Combatant, wanted: Array<[string, string]>): void {
  expect(rows.map((row) => [row.roll_type, row.purpose])).toEqual(wanted);
  for (const row of rows) {
    expect(row).toMatchObject({ encounter_id: fight.encounterId, combatant_id: roller.id, roller: roller.name, team: roller.team, hidden: 0 });
    expect(row.log_id).not.toBeNull();
  }
}

const combatant = (fight: Fight, id: number): Combatant => getCombatant(db, fight.encounterId, id);

describe('a roll row for every die of a fight', () => {
  it("writes the monsters' initiative and tie-break dice as rows of the fight", async () => {
    const fight = await openFight();
    const rows = db.prepare('SELECT * FROM roll WHERE encounter_id = ? ORDER BY id').all(fight.encounterId) as RollRow[];
    const goblin = combatant(fight, fight.goblin);
    expect(rows.filter((row) => row.combatant_id === goblin.id).map((row) => [row.roll_type, row.purpose, row.roller, row.team])).toEqual([
      ['initiative', 'Initiative', 'Goblin Warrior', 'enemy'],
      ['other', 'Initiative tie-break', 'Goblin Warrior', 'enemy'],
    ]);
    expect(rows.filter((row) => row.combatant_id === fight.pc).map((row) => row.roll_type)).toEqual(['initiative', 'other']);
    // Starting a fight takes no snapshot, so its rolls belong to call 0.
    expect(rows.every((row) => row.call_id === 0)).toBe(true);
  });

  it("writes a monster's attack roll and its damage", async () => {
    const fight = await openFight();
    giveTurn(fight.encounterId, fight.goblin);
    const pcAc = combatant(fight, fight.pc).ac;
    const rows = await rowsOf(() =>
      attack(db, { campaign_id: fight.campaignId, attacker_id: fight.goblin, target_id: fight.pc, action_name: 'Scimitar' }),
    );
    expectRows(rows, fight, combatant(fight, fight.goblin), [
      ['attack', 'Scimitar'],
      ['damage', 'Scimitar (slashing)'],
    ]);
    expect(rows[0]!.dc).toBe(pcAc);
    expect(rows[0]!.expr).toMatch(/^1d20\+\d+$/);
    expect(JSON.parse(rows[0]!.results_json)[0]).toMatchObject({ value: 20, dice: [{ value: 20, modifiers: [] }] });
    expect(rows[1]!.expr).toBe('2d6+2');
  });

  it("writes a player character's server-rolled attack and damage under roll_mode automatic", async () => {
    const fight = await openFight({ roll_mode: 'auto', luck_bias: 2 });
    const rows = await rowsOf(() =>
      attack(db, { campaign_id: fight.campaignId, attacker_id: fight.pc, target_id: fight.goblin, action_name: 'Greatsword' }),
    );
    expectRows(rows, fight, combatant(fight, fight.pc), [
      ['attack', 'Greatsword'],
      ['damage', 'Greatsword (slashing)'],
    ]);
    expect(rows.every((row) => row.event_id === null)).toBe(true);
    // The luck dial's extra d20s stay out of what is shown; the row only notes that the dial pulled.
    expect(rows[0]!.expr).toMatch(/^1d20\+\d+$/);
    expect(JSON.parse(rows[0]!.results_json)[0].dice).toHaveLength(1);
    expect((db.prepare('SELECT luck_bias_applied AS luck FROM roll WHERE id = ?').get(rows[0]!.id) as { luck: number }).luck).toBe(2);
  });

  it('fills the new columns on a clicked attack and ties it to the call', async () => {
    const fight = await openFight({ roll_mode: 'player', player_rolls: 'd20_only', roll_timeout_s: 60 });
    const stopClicking = resolvePendingRollsImmediately(db);
    let rows: RollRow[];
    try {
      rows = await rowsOf(() =>
        attack(db, { campaign_id: fight.campaignId, attacker_id: fight.pc, target_id: fight.goblin, action_name: 'Greatsword' }),
      );
    } finally {
      stopClicking();
    }
    expectRows(rows, fight, combatant(fight, fight.pc), [
      ['attack', 'Attack: Greatsword'],
      ['damage', 'Greatsword (slashing)'],
    ]);
    // The clicked d20 is the existing writer's row, with its event; the damage the server rolled is the engine's.
    expect(rows[0]!.event_id).not.toBeNull();
    expect(rows[1]!.event_id).toBeNull();
    expect(rows[0]!.log_id).toBe(rows[1]!.log_id);
  });

  it('writes a saving throw forced on a foe and one forced on a party member', async () => {
    const fight = await openFight();
    const foeSave = await rowsOf(() => useAction(db, { campaign_id: fight.campaignId, actor_id: fight.pc, action_name: 'shove', target_id: fight.goblin }));
    expect(foeSave).toHaveLength(1);
    expectRows(foeSave, fight, combatant(fight, fight.goblin), [[foeSave[0]!.roll_type!, foeSave[0]!.purpose!]]);
    expect(foeSave[0]!.purpose).toMatch(/^(STR|DEX) save$/);
    expect(foeSave[0]!.roll_type).toBe('save');

    giveTurn(fight.encounterId, fight.goblin);
    db.prepare('UPDATE combatant SET x = 4, y = 5 WHERE id = ?').run(fight.goblin);
    const partySave = await rowsOf(() => useAction(db, { campaign_id: fight.campaignId, actor_id: fight.goblin, action_name: 'shove', target_id: fight.pc }));
    expect(partySave).toHaveLength(1);
    expect(partySave[0]).toMatchObject({ roll_type: 'save', combatant_id: fight.pc, roller: 'Borg', team: 'party' });
  });

  it('writes Second Wind, a homebrew action rolling temporary hit points, and a potion drunk in the fight', async () => {
    let clause = 0;
    const fight = await openFight({ roll_mode: 'auto' }, (campaignId, pcId) => {
      clause = grantHomebrew(campaignId, pcId, 'Iron Breath', [{ when: 'action', do: [{ kind: 'temp_hp', dice: '1d6' }] }]);
      addItem(db, { campaign_id: campaignId, character_id: pcId, name: 'Potion of Healing', qty: 1 });
    });
    db.prepare('UPDATE character SET hp_current = 3 WHERE id = ?').run(fight.pcId);
    db.prepare('UPDATE combatant SET hp_current = 3 WHERE id = ?').run(fight.pc);
    const borg = combatant(fight, fight.pc);

    const wind = await rowsOf(() => useAction(db, { campaign_id: fight.campaignId, actor_id: fight.pc, action_name: 'second_wind' }));
    expectRows(wind, fight, borg, [['healing', 'Second Wind']]);
    expect(wind[0]!.expr).toMatch(/^1d10\+\d+$/);

    const breath = await rowsOf(() => useAction(db, { campaign_id: fight.campaignId, actor_id: fight.pc, action_name: `homebrew_${clause}_0` }));
    expectRows(breath, fight, borg, [['healing', 'Iron Breath (temporary hit points)']]);
    expect(breath[0]!.expr).toBe('1d6');

    giveTurn(fight.encounterId, fight.pc);
    const potion = await rowsOf(() => useAction(db, { campaign_id: fight.campaignId, actor_id: fight.pc, action_name: 'Potion of Healing' }));
    expectRows(potion, fight, borg, [['healing', 'Potion of Healing']]);
    expect(potion[0]!.expr).toBe('2d4+2');
  });

  it("writes a homebrew damage rider's die on a hit", async () => {
    const fight = await openFight({ roll_mode: 'auto' }, (campaignId, pcId) => {
      grantHomebrew(campaignId, pcId, 'Ember Edge', [{ when: 'hit', do: [{ kind: 'extra_damage', dice: '1d6', type: 'fire' }] }]);
    });
    const rows = await rowsOf(() =>
      attack(db, { campaign_id: fight.campaignId, attacker_id: fight.pc, target_id: fight.goblin, action_name: 'Greatsword' }),
    );
    const rider = rows.find((row) => row.purpose === 'Ember Edge');
    expect(rider).toMatchObject({ roll_type: 'damage', combatant_id: fight.pc, roller: 'Borg', encounter_id: fight.encounterId });
    // A critical hit doubles the rider's dice too.
    expect(rider!.expr).toBe('2d6');
  });

  it("writes an effect's tick, and the death saves of the player character and of an ally without a sheet", async () => {
    const fight = await openFight();
    applyEffect(db, {
      campaign_id: fight.campaignId,
      target_id: fight.goblin,
      source_id: fight.pc,
      name: 'Burning oil',
      kind: 'damage',
      damage_expr: '1d4',
      damage_type: 'fire',
      tick: 'start',
      ends: 'rounds',
      remaining_rounds: 3,
    });
    turnBefore(fight.encounterId, fight.goblin);
    const tick = await rowsOf(() => advanceTurn(db, fight.campaignId));
    expect(tick.map((row) => [row.roll_type, row.purpose, row.roller])).toEqual([['damage', 'Burning oil', 'Borg']]);
    expect(tick[0]).toMatchObject({ encounter_id: fight.encounterId, combatant_id: fight.pc });

    // Exactly down to 0, short of the massive damage that would kill outright.
    damageCombatant(db, activeEncounter(db, fight.campaignId)!, combatant(fight, fight.pc), { amount: combatant(fight, fight.pc).hp_current, type: 'slashing' });
    const pcSheet = getCharacterSheet(db, fight.campaignId, fight.pcId)!;
    expect(pcSheet.hp_current).toBe(0);
    turnBefore(fight.encounterId, fight.pc);
    const pcSave = await rowsOf(() => advanceTurn(db, fight.campaignId));
    expect(pcSave.map((row) => [row.roll_type, row.purpose, row.roller, row.encounter_id])).toEqual([
      ['death_save', 'Death saving throw', 'Borg', fight.encounterId],
    ]);
    expect(pcSave[0]!.log_id).not.toBeNull();

    const ally = (await addCombatant(db, { campaign_id: fight.campaignId, creature: 'Guard', name: 'Sergeant Torvald', team: 'party', unique: true }))
      .combatant_id;
    damageCombatant(db, activeEncounter(db, fight.campaignId)!, combatant(fight, ally), { amount: combatant(fight, ally).hp_current, type: 'piercing' });
    expect(combatant(fight, ally)).toMatchObject({ hp_current: 0, alive: true });
    turnBefore(fight.encounterId, ally);
    const allySave = await rowsOf(() => advanceTurn(db, fight.campaignId));
    expect(allySave.map((row) => [row.roll_type, row.purpose, row.roller, row.team])).toEqual([
      ['death_save', 'Death saving throw', 'Sergeant Torvald', 'party'],
    ]);
  });

  it("writes a spell's attack and damage", async () => {
    const campaignId = createCampaign(db, { name: 'Roll Rows Wizard', story_shape: 'sandbox', settings: { roll_mode: 'auto' } }).campaign_id;
    createCharacter(db, {
      campaign_id: campaignId,
      name: 'Sera',
      species: 'Human',
      class: 'Wizard',
      background: 'Sage',
      ability_method: 'standard_array',
      abilities: { str: 8, dex: 14, con: 13, int: 15, wis: 12, cha: 10 },
      ability_bonuses: { int: 2, con: 1 },
      skill_choices: skillPicks('Wizard'),
      cantrips: ['Fire Bolt', 'Light', 'Mage Hand'],
      spells: ['Magic Missile', 'Shield', 'Sleep', 'Mage Armor'],
    } as CreateCharacterInput);
    await startEncounter(db, { campaign_id: campaignId, seed: 7, terrain: 'road', size: 'small', enemies: [{ creature: 'Goblin Warrior' }] });
    const encounterId = activeEncounter(db, campaignId)!.id;
    db.prepare('UPDATE encounter SET map_json = ? WHERE id = ?').run(JSON.stringify(openMap()), encounterId);
    const all = listCombatants(db, encounterId);
    const sera = all.find((c) => c.kind === 'pc')!;
    const goblin = all.find((c) => c.team === 'enemy')!;
    db.prepare('UPDATE combatant SET x = 3, y = 5 WHERE id = ?').run(sera.id);
    db.prepare('UPDATE combatant SET x = 8, y = 5, hp_max = 100, hp_current = 100 WHERE id = ?').run(goblin.id);
    giveTurn(encounterId, sera.id);
    const rows = await rowsOf(() =>
      useAction(db, { campaign_id: campaignId, actor_id: sera.id, action_name: 'Fire Bolt', spell: 'Fire Bolt', target_id: goblin.id }),
    );
    expect(rows.map((row) => [row.roll_type, row.purpose, row.roller, row.encounter_id])).toEqual([
      ['attack', 'Fire Bolt', 'Sera', encounterId],
      ['damage', 'Fire Bolt (fire)', 'Sera', encounterId],
    ]);
  });

  it("writes a Hit Point Die Lifedrinker spends on a hit", async () => {
    const fight = await lifedrinker();
    const rows = await rowsOf(() =>
      attack(db, {
        campaign_id: fight.campaignId,
        attacker_id: fight.pc,
        target_id: fight.goblin,
        action_name: 'Dagger',
        lifedrinker: { heal: true },
      } as Parameters<typeof attack>[1]),
    );
    const heal = rows.find((row) => row.roll_type === 'healing');
    expect(heal).toMatchObject({ purpose: 'Lifedrinker (Hit Point Die)', combatant_id: fight.pc, encounter_id: fight.encounterId });
    expect(heal!.expr).toMatch(/^1d8$/);
  });
});

describe('a refused call costs nothing, and an undone one leaves the dice log', () => {
  it('leaves no row for a call that throws after rolling, and keeps none for the next call either', async () => {
    const fight = await openFight();
    giveTurn(fight.encounterId, fight.goblin);
    // The PC's damage event fires after the attack and damage dice are rolled; throwing there refuses the whole call.
    const refuse = bus.subscribe((event) => {
      if (event.kind === 'damage') throw new Error('refused after the dice');
    });
    const before = newestRollId();
    const logBefore = (db.prepare('SELECT COUNT(*) AS n FROM combat_log').get() as { n: number }).n;
    try {
      await expect(
        attack(db, { campaign_id: fight.campaignId, attacker_id: fight.goblin, target_id: fight.pc, action_name: 'Scimitar' }),
      ).rejects.toThrow('refused after the dice');
    } finally {
      refuse();
    }
    expect(rowsSince(before)).toEqual([]);
    expect((db.prepare('SELECT COUNT(*) AS n FROM combat_log').get() as { n: number }).n).toBe(logBefore);
    // The next call writes its own dice only, not the refused call's left behind.
    giveTurn(fight.encounterId, fight.pc);
    const next = await rowsOf(() =>
      attack(db, { campaign_id: fight.campaignId, attacker_id: fight.pc, target_id: fight.goblin, action_name: 'Greatsword' }),
    );
    expect(next.map((row) => [row.roller, row.roll_type])).toEqual([
      ['Borg', 'attack'],
      ['Borg', 'damage'],
    ]);
  });

  it("drops an undone call's rows from /rolls by default and marks them when asked", async () => {
    const base = await server();
    const fight = await openFight();
    const swing = await rowsOf(() =>
      attack(db, { campaign_id: fight.campaignId, attacker_id: fight.pc, target_id: fight.goblin, action_name: 'Greatsword' }),
    );
    const ids = swing.map((row) => row.id);
    expect((await diceLog(base, fight.campaignId)).map((roll) => roll.id)).toEqual(expect.arrayContaining(ids));
    undoLastCombatAction(db, fight.campaignId);
    const after = await diceLog(base, fight.campaignId);
    expect(after.map((roll) => roll.id)).not.toEqual(expect.arrayContaining([ids[0]]));
    expect(after.some((roll) => ids.includes(roll.id))).toBe(false);
    // The rows stay in the table: the dice log simply reads them as the fight log reads the undone lines.
    expect(rowsSince(swing[0]!.id - 1).map((row) => row.id)).toEqual(expect.arrayContaining(ids));
    const all = await diceLog(base, fight.campaignId, '&include_undone=1');
    expect(all.filter((roll) => ids.includes(roll.id)).map((roll) => roll.undone)).toEqual([true, true]);
    // The initiative rolled before the undone call stands.
    expect(after.some((roll) => roll.roll_type === 'initiative')).toBe(true);
  });
});

describe('what the party could not perceive', () => {
  /** The goblin hidden behind three-quarters cover, the PC out in the open. */
  async function hiddenGoblin(fight: Fight): Promise<RollRow[]> {
    const rows = ['..............', '..............', '..##..........', '..............', '..............', '..............'];
    db.prepare('UPDATE encounter SET map_json = ? WHERE id = ?').run(JSON.stringify({ w: 14, h: 6, rows, features: [] }), fight.encounterId);
    db.prepare('UPDATE combatant SET x = 2, y = 1 WHERE id = ?').run(fight.goblin);
    db.prepare('UPDATE combatant SET x = 5, y = 4 WHERE id = ?').run(fight.pc);
    giveTurn(fight.encounterId, fight.goblin);
    return rowsOf(() => useAction(db, { campaign_id: fight.campaignId, actor_id: fight.goblin, action_name: 'hide' }));
  }

  it("hides a hidden foe's attack roll and a foe's Hide check on every player surface, and shows the same foe's attack once seen", async () => {
    const base = await server();
    const fight = await openFight();
    const hide = await hiddenGoblin(fight);
    expect(hide.map((row) => [row.roll_type, row.purpose, row.hidden])).toEqual([['check', 'Stealth check to hide', 1]]);
    expect(combatant(fight, fight.goblin).flags.hidden).toBe(true);

    db.prepare('UPDATE combatant SET x = 4, y = 4 WHERE id = ?').run(fight.goblin);
    giveTurn(fight.encounterId, fight.goblin);
    const unseen = await rowsOf(() =>
      attack(db, { campaign_id: fight.campaignId, attacker_id: fight.goblin, target_id: fight.pc, action_name: 'Scimitar' }),
    );
    // The roll was made unseen; the attack gives the goblin away, so the damage it then rolls is in the open.
    expect(unseen.map((row) => [row.roll_type, row.hidden])).toEqual([
      ['attack', 1],
      ['damage', 0],
    ]);
    giveTurn(fight.encounterId, fight.goblin);
    const seen = await rowsOf(() =>
      attack(db, { campaign_id: fight.campaignId, attacker_id: fight.goblin, target_id: fight.pc, action_name: 'Scimitar' }),
    );
    expect(seen.map((row) => [row.roll_type, row.hidden])).toEqual([
      ['attack', 0],
      ['damage', 0],
    ]);

    const hidden = [hide[0]!.id, unseen[0]!.id];
    const shown = await diceLog(base, fight.campaignId);
    expect(shown.some((roll) => hidden.includes(roll.id))).toBe(false);
    expect(shown.map((roll) => roll.id)).toEqual(expect.arrayContaining([unseen[1]!.id, seen[0]!.id, seen[1]!.id]));
    const carried = combatEvents(fight.campaignId).flatMap((event) => event.rolls ?? []);
    expect(carried.some((roll) => hidden.includes(roll.id))).toBe(false);
    expect(carried.map((roll) => roll.id)).toEqual(expect.arrayContaining([seen[0]!.id, seen[1]!.id]));
    const snapshot = JSON.stringify(campaignSnapshot(db, fight.campaignId, { forPlayer: true }));
    expect(snapshot).not.toContain('Stealth check to hide');
    for (const event of events.filter((e) => e.campaign_id === fight.campaignId)) {
      expect(JSON.stringify(event)).not.toContain('Stealth check to hide');
    }
  });
});

describe('a foe open roll as the player reads it', () => {
  it('carries dice and total, no AC while the table hides it, and an unidentified bonus as "+?"', async () => {
    const base = await server();
    const fight = await openFight({ roll_mode: 'auto' }, (campaignId) => {
      addItem(db, { campaign_id: campaignId, name: 'Zqxfangq', magic: { rarity: 'rare', base: 'Longsword', bonus: 7 }, unidentified: true, equipped: true });
    });
    giveTurn(fight.encounterId, fight.goblin);
    await attack(db, { campaign_id: fight.campaignId, attacker_id: fight.goblin, target_id: fight.pc, action_name: 'Scimitar' });
    giveTurn(fight.encounterId, fight.pc);
    await attack(db, { campaign_id: fight.campaignId, attacker_id: fight.pc, target_id: fight.goblin, action_name: 'Zqxfangq' });

    const [goblinEvent, borgEvent] = combatEvents(fight.campaignId).slice(-2);
    const foeAttack = goblinEvent!.rolls!.find((roll) => roll.roll_type === 'attack')!;
    expect(foeAttack).toMatchObject({ roller: 'Goblin Warrior', team: 'enemy', purpose: 'Scimitar', dc: null, encounter_id: fight.encounterId });
    expect(foeAttack.total).toBeGreaterThan(20);
    expect(foeAttack.groups).toEqual([{ value: 20, dice: [{ value: 20, modifiers: [] }] }, '+', foeAttack.total - 20]);
    const fromRoute = (await diceLog(base, fight.campaignId)).find((roll) => roll.id === foeAttack.id)!;
    expect(fromRoute).toEqual(foeAttack);

    // Borg's unidentified +7 blade reads "+?" in the expression and the dice, as a clicked roll's does.
    const blade = borgEvent!.rolls!.filter((roll) => roll.roller === 'Borg');
    // A versatile longsword with no shield swings two-handed, and the critical doubles its d10.
    expect(blade.map((roll) => roll.expr)).toEqual(['1d20+5 +?', '2d10+3 +?']);
    expect(JSON.stringify(blade)).not.toMatch(/\+12\b|\+10\b/);
    expect(blade[0]!.groups).toEqual([{ value: 20, dice: [{ value: 20, modifiers: [] }] }, '+', 5, '+', '?']);

    updateSettings(db, fight.campaignId, { dc_disclosure: 'shown' });
    const told = (await diceLog(base, fight.campaignId)).find((roll) => roll.id === foeAttack.id)!;
    expect(told.dc).toBe(combatant(fight, fight.pc).ac);
  });
});

describe('an AC unidentified gear raises', () => {
  it("names no AC on a foe's attack against it, even while the table shows DCs", async () => {
    const base = await server();
    const fight = await openFight({ roll_mode: 'auto', dc_disclosure: 'shown' }, (campaignId) => {
      addItem(db, { campaign_id: campaignId, name: '+1 Shield', unidentified: true, equipped: true });
    });
    giveTurn(fight.encounterId, fight.goblin);
    const rows = await rowsOf(() =>
      attack(db, { campaign_id: fight.campaignId, attacker_id: fight.goblin, target_id: fight.pc, action_name: 'Scimitar' }),
    );
    expect(rows[0]).toMatchObject({ roll_type: 'attack', dc: null });
    expect((await diceLog(base, fight.campaignId)).find((roll) => roll.id === rows[0]!.id)!.dc).toBeNull();
    // Against the goblin, whose AC hides nothing, the shown table names it.
    giveTurn(fight.encounterId, fight.pc);
    const swing = await rowsOf(() =>
      attack(db, { campaign_id: fight.campaignId, attacker_id: fight.pc, target_id: fight.goblin, action_name: 'Greatsword' }),
    );
    expect((await diceLog(base, fight.campaignId)).find((roll) => roll.id === swing[0]!.id)!.dc).toBe(combatant(fight, fight.goblin).ac);
  });
});

describe('the dice the fight rolls', () => {
  /** A short fight run the same way every time: what it rolled and said, and how many random numbers it drew. */
  async function scripted(): Promise<{ draws: number; log: string[]; rows: number }> {
    let draws = 0;
    let step = 0;
    Math.random = () => {
      draws += 1;
      return (++step * 0.6180339887498949) % 1;
    };
    const fight = await openFight();
    await attack(db, { campaign_id: fight.campaignId, attacker_id: fight.pc, target_id: fight.goblin, action_name: 'Greatsword' });
    giveTurn(fight.encounterId, fight.pc);
    await useAction(db, { campaign_id: fight.campaignId, actor_id: fight.pc, action_name: 'shove', target_id: fight.goblin });
    turnBefore(fight.encounterId, fight.goblin);
    await advanceTurn(db, fight.campaignId);
    await attack(db, { campaign_id: fight.campaignId, attacker_id: fight.goblin, target_id: fight.pc, action_name: 'Scimitar' });
    const log = (db.prepare('SELECT text FROM combat_log WHERE encounter_id = ? ORDER BY id').all(fight.encounterId) as Array<{ text: string }>).map(
      (row) => row.text,
    );
    const rows = (db.prepare('SELECT COUNT(*) AS n FROM roll WHERE encounter_id = ?').get(fight.encounterId) as { n: number }).n;
    return { draws, log, rows };
  }

  it('rolls exactly the dice the engine rolled before rows were kept', async () => {
    const { draws, log, rows } = await scripted();
    // Recorded from the engine before this package, on the same script and the same walk of numbers.
    expect(draws).toBe(SCRIPTED_DRAWS);
    expect(log).toEqual(SCRIPTED_LOG);
    expect(rows).toBeGreaterThan(0);
  });
});

describe("the DM's side", () => {
  it('answers a short chat-run fight in the same words as before', async () => {
    Math.random = () => NAT_20;
    const client = await dmClient();
    const texts: string[] = [];
    const say = async (name: string, args: Record<string, unknown>): Promise<void> => {
      const result = await client.callTool({ name, arguments: args });
      const text = (result.content as Array<{ text: string }>).map((part) => part.text).join('\n');
      if (result.isError) throw new Error(text);
      texts.push(text);
    };
    const campaignId = createCampaign(db, { name: 'Chat Fight', story_shape: 'sandbox', settings: { roll_mode: 'auto' } }).campaign_id;
    createCharacter(db, { campaign_id: campaignId, ...BORG });
    await say('start_encounter', { campaign_id: campaignId, seed: 7, terrain: 'road', size: 'small', enemies: [{ creature: 'Goblin Warrior' }] });
    const encounterId = activeEncounter(db, campaignId)!.id;
    const all = listCombatants(db, encounterId);
    const pc = all.find((c) => c.kind === 'pc')!.id;
    const goblin = all.find((c) => c.team === 'enemy')!.id;
    db.prepare('UPDATE encounter SET map_json = ? WHERE id = ?').run(JSON.stringify(openMap()), encounterId);
    db.prepare('UPDATE combatant SET x = 3, y = 5 WHERE id = ?').run(pc);
    db.prepare('UPDATE combatant SET x = 4, y = 5, hp_max = 100, hp_current = 100 WHERE id = ?').run(goblin);
    giveTurn(encounterId, pc);
    await say('attack', { campaign_id: campaignId, attacker_id: pc, target_id: goblin, action_name: 'Greatsword' });
    await say('advance_turn', { campaign_id: campaignId });
    await say('attack', { campaign_id: campaignId, attacker_id: goblin, target_id: pc, action_name: 'Scimitar' });
    await client.close();
    // The fight gained its rows, and the replies did not change by a byte.
    expect((db.prepare('SELECT COUNT(*) AS n FROM roll WHERE encounter_id = ?').get(encounterId) as { n: number }).n).toBeGreaterThan(4);
    expect(texts.map(stripVolatile)).toEqual(CHAT_REPLIES);
  });
});

/** Ids and timestamps vary with the run's own rows; the words around them are what is compared. */
const stripVolatile = (text: string): string => text.replace(/\d{4}-\d{2}-\d{2}T[\d:.]+Z/g, '<ts>');

// --- Lifedrinker, after a2b2-hit-riders ------------------------------------------------

const ABILITIES = { str: 15, dex: 14, con: 13, int: 8, wis: 12, cha: 10 };

function grantHomebrew(campaignId: number, characterId: number, name: string, clauses: ClauseInput[]): number {
  const entry = saveHomebrew(db, { campaign_id: campaignId, kind: 'feature', name, schema: { name, text: name, clauses: clausesSchema.parse(clauses) } });
  grantFeature(db, { campaign_id: campaignId, character_id: characterId, name, text: name, source: 'homebrew', mechanics: { homebrew_id: entry.id } });
  return entry.id;
}

function skillPicks(cls: string): string[] {
  const picks: string[] = [];
  for (const group of skillChoiceGroups(findClass(cls), findSpecies('Human'))) {
    let taken = 0;
    for (const option of group.from) {
      if (taken >= group.choose) break;
      if (picks.includes(option)) continue;
      picks.push(option);
      taken += 1;
    }
  }
  return picks;
}

function spreadIncrease(abilities: Record<string, { score: number }>): Partial<Record<Ability, number>> {
  const order = (Object.keys(abilities) as Ability[]).filter((a) => abilities[a]!.score < 20).sort((a, b) => abilities[a]!.score - abilities[b]!.score);
  return { [order[0]!]: 1, [order[1]!]: 1 };
}

/** A level 9 Fiend warlock with Pact of the Blade and Lifedrinker, bonded to a Dagger, beside the goblin. */
async function lifedrinker(): Promise<Fight> {
  const campaignId = createCampaign(db, { name: 'Roll Rows Warlock', story_shape: 'sandbox', settings: { roll_mode: 'auto' } }).campaign_id;
  const data = findClass('warlock');
  const casting = classLevelRow(data.index, 1).spellcasting;
  const pcId = createCharacter(db, {
    campaign_id: campaignId,
    name: 'Vex',
    species: 'Human',
    background: 'Soldier',
    ability_method: 'manual',
    abilities: ABILITIES,
    ability_bonuses: { str: 2, con: 1 },
    skill_choices: skillPicks('warlock'),
    cantrips: spellsForClass(data.index, 0).slice(0, casting?.cantrips_known ?? 0),
    spells: spellsForClass(data.index, 1).slice(0, casting?.prepared_spells ?? 0),
    class: 'warlock',
  } as CreateCharacterInput).character!.id;
  const sheetOf = (): CharacterSummary => getCharacterSheet(db, campaignId, pcId)!;
  awardXp(db, { campaign_id: campaignId, character_id: pcId, amount: XP_THRESHOLDS[8]! });
  const picks: Record<string, string[]> = { 'Eldritch Invocations': ['Pact of the Blade', 'Lifedrinker'] };
  while (sheetOf().level < 9) {
    const options = levelUpOptions(db, campaignId, pcId) as {
      subclass_choice?: unknown;
      ability_score_improvement?: unknown;
      feature_choices?: Array<{ feature: string; choose: number; from: string[] }>;
      spellcasting?: { cantrips_to_add: number; spells_to_add: number; cantrip_options: string[]; spell_options: Record<string, string[]> };
    };
    const character = sheetOf();
    const choices: LevelUpChoices = { hp: 'average' };
    if (options.subclass_choice) choices.subclass = 'Fiend Patron';
    if (options.ability_score_improvement) choices.ability_increases = spreadIncrease(character.abilities as Record<string, { score: number }>);
    if (options.feature_choices) {
      choices.feature_options = Object.fromEntries(
        options.feature_choices.map((spec) => {
          const wanted = (picks[spec.feature] ?? []).filter((option) => spec.from.includes(option));
          const filled = [...wanted, ...spec.from.filter((option) => !wanted.includes(option))];
          return [spec.feature, filled.slice(0, spec.choose)];
        }),
      );
    }
    if (options.spellcasting) {
      const spells = character.spells as { cantrips: string[]; known: string[] };
      const pool = Object.values(options.spellcasting.spell_options).flat();
      choices.cantrips = options.spellcasting.cantrip_options.filter((name) => !spells.cantrips.includes(name)).slice(0, options.spellcasting.cantrips_to_add);
      choices.spells = pool.filter((name) => !spells.known.includes(name)).slice(0, options.spellcasting.spells_to_add);
    }
    levelUp(db, { campaign_id: campaignId, character_id: pcId, choices });
  }
  db.prepare('UPDATE character SET inventory_json = ? WHERE id = ?').run(JSON.stringify([{ name: 'Dagger', qty: 1, equipped: true }]), pcId);
  await startEncounter(db, { campaign_id: campaignId, seed: 7, terrain: 'road', size: 'small', enemies: [{ creature: 'Goblin Warrior' }] });
  const encounterId = activeEncounter(db, campaignId)!.id;
  db.prepare('UPDATE encounter SET map_json = ? WHERE id = ?').run(JSON.stringify(openMap()), encounterId);
  const all = listCombatants(db, encounterId);
  const pc = all.find((c) => c.kind === 'pc')!.id;
  const goblin = all.find((c) => c.team === 'enemy')!.id;
  db.prepare('UPDATE combatant SET x = 3, y = 5 WHERE id = ?').run(pc);
  db.prepare('UPDATE combatant SET x = 4, y = 5, hp_max = 100, hp_current = 100 WHERE id = ?').run(goblin);
  giveTurn(encounterId, pc);
  await useAction(db, { campaign_id: campaignId, actor_id: pc, action_name: 'pact_weapon', option: 'Dagger' } as Parameters<typeof useAction>[1]);
  db.prepare('UPDATE character SET hp_current = 10 WHERE id = ?').run(pcId);
  db.prepare('UPDATE combatant SET hp_current = 10 WHERE id = ?').run(pc);
  giveTurn(encounterId, pc);
  return { campaignId, encounterId, pcId, pc, goblin };
}

// Taken from the same two scripts run on the engine as it was before this package (kk/fs1a at 60085b6).
const SCRIPTED_DRAWS = 11;
const SCRIPTED_LOG: string[] = [
  "Combat begins on a road map (14x10 cells, seed 7).",
  "Goblin Warrior rolls initiative 15 (1d20+2: [13]+2 = 15).",
  "Borg rolls initiative 10 (1d20+0: [10]+0 = 10).",
  "Round 1: Goblin Warrior acts first.",
  "Borg attacks Goblin Warrior with Greatsword: 25 vs AC 15 - critical hit.",
  "Goblin Warrior takes 21 slashing damage (4d6+3: [3, 3, 6, 6]+3 = 21).",
  "Goblin Warrior resists Borg's shove (DEX save 21 vs DC 13).",
  "Borg ends their turn.",
  "Round 2 begins.",
  "Round 2: Goblin Warrior's turn (30 ft of movement).",
  "Goblin Warrior attacks Borg with Scimitar: 13 vs AC 16 - miss.",
];
const CHAT_REPLIES: string[] = [
  "Encounter 1, round 1, turn 0 - Goblin Warrior #2 is up.\n    01234567890123\n  0 ..............\n  1 ..~.~.........\n  2 ..~~~~........\n  3 ..............\n  4 ...........~..\n  5 .B..........g.\n  6 ..............\n  7 ..#...........\n  8 ....#.........\n  9 ..............\n\nTerrain: . open, ~ difficult (double cost), # blocked (full cover). Each cell is 5 ft.\nTokens: upper case = party, lower case = enemy or neutral.\n#2 g = Goblin Warrior (enemy, 10/10 HP, AC 15, at 12,5)\n#1 B = Borg (party, 13/13 HP, AC 16, at 1,5) - 55 ft away\n\nCompass: north is up (-y), south is down (+y), east is right (+x), west is left (-x).\nGoblin Warrior (g) at 12,5 - acting now, 30 ft of movement left; in the Road ①.\n  nearest cover from Borg: 6,9 (half, 30 ft away)\nBorg (B) at 1,5 - 55 ft west of Goblin Warrior, in the open; in the Road ①.\n\nFeatures: ① Road (open ground)\n\nRecent log:\nCombat begins on a road map (14x10 cells, seed 7).\nGoblin Warrior rolls initiative 22 (1d20+2: [20]+2 = 22).\nBorg rolls initiative 20 (1d20+0: [20]+0 = 20).\nRound 1: Goblin Warrior acts first.\n\nLegal actions for Goblin Warrior: move (Move (30 ft left)), attack:Scimitar, attack:Shortbow, dash, disengage, dodge, help, hide, ready, utilize, grapple, shove, stabilize (Stabilize / First aid), bonus:Nimble Escape (Bonus action: Nimble Escape)\nTurn loop: read_guide {section: \"combat\", topic: \"turn-loop\"}.\n\nMode: combat · r1 · Goblin Warrior #2 up.",
  "Borg attacks Goblin Warrior with Greatsword: 25 vs AC 15 - critical hit.\nGoblin Warrior takes 11 slashing damage (4d6+3: [2, 2, 2, 2]+3 = 11).\nNarrate this hit or miss and its effect first, before any enemy turn.\nHidden DC: say success or failure, never the DC, AC or margin.\n\nRound 1 - Borg #1 is up, has acted.\nActions: move (Move (30 ft left)), feature:second_wind (Bonus action: Second Wind (2 left))\nB Borg #1: 13/13 HP, AC 16, at 3,5\ng Goblin Warrior #2: 89/100 HP, AC 15, at 4,5\nFoes within 35 ft (30 ft move + 5 ft reach): g Goblin Warrior #2, 5 ft, no cover, AC 15, scratched.",
  "Act for Goblin Warrior now with attack or use_action, then call advance_turn once.\nBorg ends their turn.\nRound 2 begins.\nRound 2: Goblin Warrior's turn (30 ft of movement).\nEnemy turn: no text mid-turn, no \"Let me...\" or status lines. Narrate after.\n\nRound 2 - Goblin Warrior #2 is up, has not acted yet.\nActions: move (Move (30 ft left)), attack:Scimitar (Attack: Scimitar), attack:Shortbow (Attack: Shortbow), dash (Dash), disengage (Disengage), dodge (Dodge), help (Help), hide (Hide), ready (Ready), utilize (Utilize), grapple (Grapple), shove (Shove), stabilize (Stabilize / First aid), bonus:Nimble Escape (Bonus action: Nimble Escape)\nAttacks: Scimitar +4 to hit, 1d6+2 slashing, reach 5 ft; Shortbow +4 to hit, 1d6+2 piercing, range 80/320 ft\ng Goblin Warrior #2: 89/100 HP, AC 15, at 4,5\nB Borg #1: 13/13 HP, AC 16, at 3,5\nFoes within 35 ft (30 ft move + 5 ft reach): B Borg #1, 5 ft, no cover, AC 16, untouched.",
  "Goblin Warrior attacks Borg with Scimitar: 24 vs AC 16 - critical hit.\nBorg takes 6 slashing damage (2d6+2: [2, 2]+2 = 6) - 7/13 HP.\nEnemy turn: no text mid-turn, no \"Let me...\" or status lines. Narrate after.\n\nRound 2 - Goblin Warrior #2 is up, has acted.\nActions: move (Move (30 ft left)), bonus:Nimble Escape (Bonus action: Nimble Escape)\ng Goblin Warrior #2: 89/100 HP, AC 15, at 4,5\nB Borg #1: 7/13 HP, AC 16, at 3,5\nFoes within 35 ft (30 ft move + 5 ft reach): B Borg #1, 5 ft, no cover, AC 16, scratched.",
];

