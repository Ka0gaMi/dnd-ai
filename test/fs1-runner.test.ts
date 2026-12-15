// FS1a package 3: the basic turn runner plays one whole turn for a foe, and foes treat the fallen by their nature.
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { damageCombatant, startEncounter, type EnemySpec } from '../src/combat/engine.js';
import { defeatKind, feedsOnFallen, isMindless } from '../src/combat/foe-nature.js';
import type { BattleMap } from '../src/combat/map.js';
import { runTurn } from '../src/combat/runner.js';
import { activeCombatant, activeEncounter, listCombatants, type Combatant } from '../src/combat/state.js';
import { createCampaign } from '../src/core/campaign.js';
import { createCharacter, createCompanion } from '../src/core/character.js';
import { openDb, type Db } from '../src/db/connection.js';
import { statBlockFor } from '../src/combat/encounter.js';

process.env.DND_AI_PORTRAITS_DIR ??= mkdtempSync(join(tmpdir(), 'dnd-portraits-fs1-runner-'));

/** Pins every d20 to a natural 1, so a swing misses and nobody drops by chance. */
const NAT_1 = 0;
const realRandom = Math.random;

let db: Db;

beforeEach(() => {
  db = openDb(':memory:');
});

afterEach(() => {
  Math.random = realRandom;
});

interface Fight {
  campaignId: number;
  encounterId: number;
  pc: number;
  companion: number;
  foes: number[];
  /** A foe's id by its stat block name, whatever initiative order they rolled. */
  foe: (name: string) => number;
}

const OPEN: BattleMap = { w: 20, h: 10, rows: Array.from({ length: 10 }, () => '.'.repeat(20)), features: [] };

/** A window-run fight on an open map, the player rolling nothing, every token parked out of the way. */
async function openFight(enemies: EnemySpec[], withCompanion = false, map: BattleMap = OPEN): Promise<Fight> {
  const campaignId = createCampaign(db, { name: 'Runner', story_shape: 'sandbox', settings: { player_rolls: 'none' } }).campaign_id;
  createCharacter(db, {
    campaign_id: campaignId,
    name: 'Borg',
    species: 'Dwarf',
    class: 'Fighter',
    background: 'Soldier',
    ability_method: 'standard_array',
    abilities: { str: 15, dex: 10, con: 14, int: 8, wis: 12, cha: 13 },
    ability_bonuses: { str: 2, con: 1 },
    skill_choices: ['athletics', 'perception'],
  });
  if (withCompanion) {
    createCompanion(db, {
      campaign_id: campaignId,
      name: 'Sella',
      source: { class: 'Cleric', species: 'Human', background: 'Acolyte', cantrips: ['Sacred Flame', 'Guidance', 'Thaumaturgy'] },
    });
  }
  await startEncounter(db, { campaign_id: campaignId, seed: 11, terrain: 'road', size: 'small', enemies, driver: 'window' });
  const encounterId = activeEncounter(db, campaignId)!.id;
  db.prepare('UPDATE encounter SET map_json = ? WHERE id = ?').run(JSON.stringify(map), encounterId);
  const all = listCombatants(db, encounterId);
  const pc = all.find((c) => c.kind === 'pc')!.id;
  const companion = all.find((c) => c.kind === 'companion')?.id ?? -1;
  const foes = all.filter((c) => c.team === 'enemy').map((c) => c.id);
  // Parked along the bottom row, so only the cells a test sets matter.
  all.forEach((c, i) => db.prepare('UPDATE combatant SET x = ?, y = 9 WHERE id = ?').run(19 - i, c.id));
  const foe = (name: string): number => all.find((c) => c.team === 'enemy' && c.stat_block?.name === name)!.id;
  return { campaignId, encounterId, pc, companion, foes, foe };
}

const place = (id: number, x: number, y: number): void => {
  db.prepare('UPDATE combatant SET x = ?, y = ? WHERE id = ?').run(x, y, id);
};

const get = (f: Fight, id: number): Combatant => listCombatants(db, f.encounterId).find((c) => c.id === id)!;

/** Hands the turn to this combatant with a fresh action economy, as a new turn would. */
function turnTo(f: Fight, id: number): void {
  const index = listCombatants(db, f.encounterId).findIndex((c) => c.id === id);
  db.prepare('UPDATE encounter SET turn_index = ? WHERE id = ?').run(index, f.encounterId);
  db.prepare('UPDATE combatant SET action_used = 0, bonus_used = 0, reaction_used = 0, movement_left = speed WHERE id = ?').run(id);
}

/** Enough hit points that no swing in a test drops this one. */
function toughen(id: number): void {
  db.prepare('UPDATE combatant SET hp_max = 300, hp_current = 300 WHERE id = ?').run(id);
  db.prepare('UPDATE character SET hp_max = 300, hp_current = 300 WHERE id = (SELECT character_id FROM combatant WHERE id = ?)').run(id);
}

/** Drops a party member to 0 HP through the engine, as a blow would. */
function down(f: Fight, id: number): void {
  const target = get(f, id);
  damageCombatant(db, activeEncounter(db, f.campaignId)!, target, { amount: target.hp_current });
  expect(get(f, id)).toMatchObject({ hp_current: 0, alive: true });
}

const attacksBy = (f: Fight, id: number): Array<{ target_id: number; text: string }> =>
  db
    .prepare("SELECT target_id, text FROM combat_log WHERE encounter_id = ? AND kind = 'attack' AND actor_id = ? ORDER BY id")
    .all(f.encounterId, id) as Array<{ target_id: number; text: string }>;

const activeId = (f: Fight): number | undefined => {
  const encounter = activeEncounter(db, f.campaignId)!;
  return activeCombatant(listCombatants(db, f.encounterId), encounter.turn_index)?.id;
};

describe('the turn runner', () => {
  it('walks a melee foe up to its target and attacks, then ends its turn once', async () => {
    Math.random = () => NAT_1;
    const f = await openFight([{ creature: 'Wolf' }]);
    const wolf = f.foes[0]!;
    place(f.pc, 3, 5);
    place(wolf, 9, 5);
    turnTo(f, wolf);
    const turns = (): number =>
      (db.prepare("SELECT COUNT(*) AS n FROM combat_log WHERE encounter_id = ? AND kind = 'turn_end'").get(f.encounterId) as { n: number }).n;
    const before = turns();
    const turn = await runTurn(db, f.campaignId);
    expect(turn).toMatchObject({ actor_id: wolf, target_id: f.pc });
    expect(turn.moved_to).not.toBeNull();
    expect(Math.max(Math.abs(get(f, wolf).x - 3), Math.abs(get(f, wolf).y - 5))).toBe(1);
    expect(attacksBy(f, wolf)).toHaveLength(1);
    expect(turns()).toBe(before + 1);
    expect(activeId(f)).not.toBe(wolf);
  });

  it('attacks without moving when the target is already in reach', async () => {
    Math.random = () => NAT_1;
    const f = await openFight([{ creature: 'Wolf' }]);
    const wolf = f.foes[0]!;
    place(f.pc, 3, 5);
    place(wolf, 4, 5);
    turnTo(f, wolf);
    const turn = await runTurn(db, f.campaignId);
    expect(turn.moved_to).toBeNull();
    expect(get(f, wolf)).toMatchObject({ x: 4, y: 5 });
    expect(attacksBy(f, wolf)).toHaveLength(1);
  });

  it('shoots from range with a ranged attack rather than walking in', async () => {
    Math.random = () => NAT_1;
    const f = await openFight([{ creature: 'Goblin Warrior' }]);
    const goblin = f.foes[0]!;
    place(f.pc, 3, 5);
    place(goblin, 12, 5);
    turnTo(f, goblin);
    const turn = await runTurn(db, f.campaignId);
    expect(turn.moved_to).toBeNull();
    const shots = attacksBy(f, goblin);
    expect(shots).toHaveLength(1);
    expect(shots[0]!.text).toContain('Shortbow');
  });

  it('leaves a foe with no attack standing still, and an incapacitated one too', async () => {
    const f = await openFight([{ creature: 'Shrieker Fungus' }, { creature: 'Wolf' }]);
    const [fungus, wolf] = [f.foe('Shrieker Fungus'), f.foe('Wolf')];
    place(f.pc, 3, 5);
    place(fungus, 6, 5);
    place(wolf, 4, 5);
    turnTo(f, fungus);
    const still = await runTurn(db, f.campaignId);
    expect(still).toMatchObject({ target_id: null, moved_to: null, swings: 0 });
    expect(get(f, fungus)).toMatchObject({ x: 6, y: 5 });
    expect(activeId(f)).not.toBe(fungus);

    db.prepare('UPDATE combatant SET conditions_json = ? WHERE id = ?').run(JSON.stringify(['incapacitated']), wolf);
    turnTo(f, wolf);
    const dazed = await runTurn(db, f.campaignId);
    expect(dazed).toMatchObject({ target_id: null, moved_to: null, swings: 0 });
    expect(attacksBy(f, wolf)).toEqual([]);
    expect(activeId(f)).not.toBe(wolf);
  });

  it('ends its turn without an error when every way to its target is walled off', async () => {
    const rows = Array.from({ length: 10 }, () => '.'.repeat(20).split(''));
    for (const [x, y] of [[9, 4], [10, 4], [11, 4], [9, 5], [11, 5], [9, 6], [10, 6], [11, 6]] as const) rows[y]![x] = '#';
    const boxed: BattleMap = { w: 20, h: 10, rows: rows.map((r) => r.join('')), features: [] };
    const f = await openFight([{ creature: 'Wolf' }], false, boxed);
    const wolf = f.foes[0]!;
    place(f.pc, 3, 5);
    place(wolf, 10, 5);
    turnTo(f, wolf);
    const turn = await runTurn(db, f.campaignId);
    expect(turn).toMatchObject({ target_id: null, moved_to: null, swings: 0 });
    expect(get(f, wolf)).toMatchObject({ x: 10, y: 5 });
    expect(activeId(f)).not.toBe(wolf);
  });

  it('uses every swing a Multiattack allows, and no more', async () => {
    Math.random = () => NAT_1;
    const f = await openFight([{ creature: 'Animated Armor' }, { creature: 'Brown Bear' }]);
    const [armor, bear] = [f.foe('Animated Armor'), f.foe('Brown Bear')];
    toughen(f.pc);
    place(f.pc, 3, 5);
    place(armor, 4, 5);
    place(bear, 2, 4);
    turnTo(f, armor);
    expect((await runTurn(db, f.campaignId)).swings).toBe(2);
    expect(attacksBy(f, armor)).toHaveLength(2);
    turnTo(f, bear);
    expect((await runTurn(db, f.campaignId)).swings).toBe(2);
    expect(attacksBy(f, bear).map((a) => a.text.includes('Bite') || a.text.includes('Claw'))).toEqual([true, true]);
  });

  it('makes the same choices from the same seed, twice', async () => {
    const play = async (): Promise<unknown> => {
      db = openDb(':memory:');
      Math.random = () => NAT_1;
      const f = await openFight([{ creature: 'Wolf' }], true);
      const wolf = f.foes[0]!;
      // Borg and Sella stand the same walk away, so only the seeded pick tells them apart.
      place(f.pc, 5, 2);
      place(f.companion, 5, 8);
      place(wolf, 5, 5);
      db.prepare('UPDATE combatant SET speed = 5 WHERE id = ?').run(wolf);
      turnTo(f, wolf);
      const turn = await runTurn(db, f.campaignId);
      return { turn, at: { x: get(f, wolf).x, y: get(f, wolf).y } };
    };
    const first = await play();
    const second = await play();
    expect(second).toEqual(first);
    expect((first as { turn: { target_id: number | null } }).turn.target_id).not.toBeNull();
  });

  it('plays a homebrew action override placed on the foe', async () => {
    Math.random = () => NAT_1;
    const lash = {
      name: 'Spore Lash',
      kind: 'melee_weapon_attack' as const,
      attack_bonus: 4,
      reach_ft: 10,
      damage: [{ dice: '1d4', type: 'poison' }],
      text: 'Melee Attack Roll: +4, reach 10 ft. 2 (1d4) Poison damage.',
    };
    const f = await openFight([{ creature: 'Shrieker Fungus', actions: [lash] }]);
    const fungus = f.foes[0]!;
    place(f.pc, 3, 5);
    place(fungus, 5, 5);
    turnTo(f, fungus);
    const turn = await runTurn(db, f.campaignId);
    expect(turn).toMatchObject({ target_id: f.pc, moved_to: null, swings: 1 });
    expect(attacksBy(f, fungus)[0]!.text).toContain('Spore Lash');
  });
});

describe('foes and the fallen', () => {
  it('sends an ordinary foe past a downed character to the one still standing', async () => {
    Math.random = () => NAT_1;
    const f = await openFight([{ creature: 'Wolf' }], true);
    const wolf = f.foes[0]!;
    place(f.pc, 5, 6);
    place(wolf, 5, 5);
    place(f.companion, 5, 1);
    down(f, f.pc);
    turnTo(f, wolf);
    const turn = await runTurn(db, f.campaignId);
    expect(turn.target_id).toBe(f.companion);
    expect(attacksBy(f, wolf).every((a) => a.target_id === f.companion)).toBe(true);
  });

  it('lets a mindless foe with nobody standing in reach strike the downed one', async () => {
    Math.random = () => NAT_1;
    const f = await openFight([{ creature: 'Zombie' }], true);
    const zombie = f.foes[0]!;
    place(f.pc, 5, 6);
    place(zombie, 5, 5);
    place(f.companion, 16, 1);
    down(f, f.pc);
    turnTo(f, zombie);
    const turn = await runTurn(db, f.campaignId);
    expect(turn.target_id).toBe(f.pc);
    expect(attacksBy(f, zombie)[0]!.target_id).toBe(f.pc);
  });

  it('lets a foe that feeds on the fallen go for the downed one first', async () => {
    Math.random = () => NAT_1;
    const f = await openFight([{ creature: 'Sahuagin Warrior' }], true);
    const sahuagin = f.foes[0]!;
    toughen(f.companion);
    place(f.pc, 5, 6);
    place(sahuagin, 5, 5);
    place(f.companion, 5, 4);
    down(f, f.pc);
    turnTo(f, sahuagin);
    const turn = await runTurn(db, f.campaignId);
    expect(turn.target_id).toBe(f.pc);
    expect(attacksBy(f, sahuagin)[0]!.target_id).toBe(f.pc);
  });

  it('sends a ghoul, which feeds by name, to the downed one while another stands', async () => {
    Math.random = () => NAT_1;
    const f = await openFight([{ creature: 'Ghoul' }], true);
    const ghoul = f.foes[0]!;
    toughen(f.companion);
    place(f.pc, 5, 6);
    place(ghoul, 5, 5);
    place(f.companion, 5, 4);
    down(f, f.pc);
    turnTo(f, ghoul);
    const turn = await runTurn(db, f.campaignId);
    expect(turn.target_id).toBe(f.pc);
    expect(attacksBy(f, ghoul)[0]!.target_id).toBe(f.pc);
  });

  it('reads mindless, feeding and the defeat kind off the stat block', () => {
    expect(isMindless(statBlockFor('Zombie'))).toBe(true);
    expect(isMindless(statBlockFor('Skeleton'))).toBe(false);
    expect(isMindless(statBlockFor('Wolf'))).toBe(false);
    expect(feedsOnFallen(statBlockFor('Sahuagin Warrior'))).toBe(true);
    expect(feedsOnFallen(statBlockFor('Vampire Spawn'))).toBe(true);
    expect(feedsOnFallen(statBlockFor('Ghoul'))).toBe(true);
    expect(feedsOnFallen(statBlockFor('Ghast'))).toBe(true);
    expect(feedsOnFallen(statBlockFor('Goblin Warrior'))).toBe(false);
    expect(defeatKind(statBlockFor('Bandit'))).toBe('robbed');
    expect(defeatKind(statBlockFor('Cultist'))).toBe('captured');
    expect(defeatKind(statBlockFor('Guard'))).toBe('ransomed');
    expect(defeatKind(statBlockFor('Zombie'))).toBe('killed');
    expect(defeatKind(statBlockFor('Wolf'))).toBe('left');
    expect(defeatKind(statBlockFor('Brown Bear'))).toBe('dragged_off');
    // A Large swarm leaves them where they fell; a Large beast drags them off.
    expect(statBlockFor('Swarm of Bats').size.toLowerCase()).toBe('large');
    expect(defeatKind(statBlockFor('Swarm of Bats'))).toBe('left');
    // Owner's ruling (FS1a package 7): goblins rob a beaten party.
    expect(defeatKind(statBlockFor('Goblin Warrior'))).toBe('robbed');
  });
});
