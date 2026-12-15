// FS1a package 14: battle maps whose two sides can meet on foot, and map features known by their own cells.
import { createHash } from 'node:crypto';
import { beforeEach, describe, expect, it } from 'vitest';
import { createCampaign } from '../src/core/campaign.js';
import { createCharacter } from '../src/core/character.js';
import { openDb, type Db } from '../src/db/connection.js';
import { endEncounter, startEncounter } from '../src/combat/engine.js';
import { settleLayout, statBlockFor, type EnemySpec } from '../src/combat/encounter.js';
import { reachableCells, type SizeCode, type Token } from '../src/combat/grid.js';
import { findPositions } from '../src/combat/movement.js';
import {
  cellAt,
  featureCells,
  featureTerrain,
  generateBattleMap,
  type BattleMap,
  type MapSize,
  type Terrain,
} from '../src/combat/map.js';
import { combatLog, getBattleState, listCombatants, renderBattle, type Combatant } from '../src/combat/state.js';
import { boxDistance } from '../src/combat/vendor/combat-geometry.js';

let db: Db;
let campaignId: number;

const SMALL_SPLIT = [100, 118, 123, 187, 201, 204, 210, 310, 342, 401, 402, 426, 429, 435, 496];
const MEDIUM_SPLIT = [232, 339];
const SIZES: MapSize[] = ['small', 'medium', 'large'];
const OTHER_TERRAINS: Terrain[] = ['forest', 'road', 'ruins', 'interior'];
const FP: Record<SizeCode, number> = { T: 1, S: 1, M: 1, L: 2, H: 3, G: 4 };

/** The first 16 hex digits of sha256 over each map's JSON, recorded from the generator before features carried cells. */
const BEFORE: Record<string, string> = {
  'forest/small/1': '7e6c127060210c04',
  'forest/small/2': '0e106cdb9e3c5865',
  'forest/small/3': '09ec6933b55fd283',
  'forest/small/4': 'ca7bdb4aed8aacf1',
  'forest/medium/1': 'fdb6a43760268863',
  'forest/medium/2': '0f0731a4f775a41b',
  'forest/medium/3': '899194a1af317e6f',
  'forest/medium/4': '7bb8a16d30ac710e',
  'forest/large/1': 'edd8d651c7229f04',
  'forest/large/2': '3adabdaf755808fb',
  'forest/large/3': '4675efc24fdb2c65',
  'forest/large/4': 'aeffa9c148257151',
  'cave/small/1': 'fe615510f0728855',
  'cave/small/2': '1fd548288c7ba3a7',
  'cave/small/3': '8afd5a021cea7d28',
  'cave/small/4': 'ba28012a2832599a',
  'cave/medium/1': '68d5818331bfe118',
  'cave/medium/2': '7618826684e34d38',
  'cave/medium/3': 'f95690b57130c32c',
  'cave/medium/4': '62399538781bde1b',
  'cave/medium/17': '79e25eef79bc94c8',
  'cave/large/1': 'cdd37c5cf6447486',
  'cave/large/2': '7fc56e6f5218f5d6',
  'cave/large/3': '23c840becd1b4426',
  'cave/large/4': '80883e8fbd472a04',
  'road/small/1': 'a30e6ec8d8a8b401',
  'road/small/2': 'd3f887958ac80d64',
  'road/small/3': 'ec6d8a537c0a4dc8',
  'road/small/4': 'c1629b231ea158dd',
  'road/small/7': 'f7679bbe73515a6c',
  'road/medium/1': 'b350d0a5cb9940de',
  'road/medium/2': 'bab34f379c69f86e',
  'road/medium/3': '271a5df3ea06a726',
  'road/medium/4': 'add6432d0ae4a128',
  'road/large/1': 'b4344a01df89eb9d',
  'road/large/2': '80779ceca0c32bc4',
  'road/large/3': 'cdf17f7d15913955',
  'road/large/4': '4d826d89faf68f53',
  'ruins/small/1': 'bd1f5aad445644e7',
  'ruins/small/2': 'c7eb1fc916a562ab',
  'ruins/small/3': 'a7fa1ef9c8067d3d',
  'ruins/small/4': '0bb04c1e692110b0',
  'ruins/medium/1': 'f835dd72d5d92d21',
  'ruins/medium/2': '8e491bdb4c00a441',
  'ruins/medium/3': '789a829f137cf6ff',
  'ruins/medium/4': 'da1382874c37d77b',
  'ruins/large/1': '9e6ac7122c40323c',
  'ruins/large/2': 'ef7a9267df36a8bb',
  'ruins/large/3': '8ce1859f5452b66a',
  'ruins/large/4': '5c515bb802615f3f',
  'interior/small/1': 'dc20bf26112ecd74',
  'interior/small/2': 'b94acd67de6cb345',
  'interior/small/3': '333fe715be8d80f1',
  'interior/small/4': '21635747c0e19b34',
  'interior/medium/1': '77671f9c7927e796',
  'interior/medium/2': '00e5c69c7b8e6b16',
  'interior/medium/3': 'b7b1c0b105a8dbdb',
  'interior/medium/4': '09ca24221a1bdd31',
  'interior/large/1': '0fcb45e44ae5e3b8',
  'interior/large/2': 'd16f0d1a6e2b94b9',
  'interior/large/3': 'df9287802df35acc',
  'interior/large/4': '711d46776ad422a0',
};

/** A stored map as the generator wrote it before features carried cells. */
const withoutCells = (map: BattleMap): string =>
  JSON.stringify({ ...map, features: map.features.map(({ cells: _cells, ...rest }) => rest) });
const shortHash = (json: string): string => createHash('sha256').update(json).digest('hex').slice(0, 16);

function makeCampaign(database: Db): number {
  const id = createCampaign(database, { name: 'Maps', story_shape: 'sandbox', settings: { player_rolls: 'none' } }).campaign_id;
  createCharacter(database, {
    campaign_id: id,
    name: 'Borg',
    species: 'Dwarf',
    class: 'Fighter',
    background: 'Soldier',
    ability_method: 'standard_array',
    abilities: { str: 15, dex: 10, con: 14, int: 8, wis: 12, cha: 13 },
    ability_bonuses: { str: 2, con: 1 },
    skill_choices: ['athletics', 'perception'],
  });
  return id;
}

/** Can this creature walk, on the terrain alone and with no budget, to a cell within 5 ft of the other one? */
function canMeet(map: BattleMap, mover: Token, other: Token): boolean {
  return reachableCells(map, [mover], mover, 1_000_000).some(
    (cell) => boxDistance({ ...cell, fp: FP[mover.size] }, { x: other.x, y: other.y, fp: FP[other.size] }) <= 5,
  );
}

const bothMeet = (map: BattleMap, a: Token, b: Token): boolean => canMeet(map, a, b) && canMeet(map, b, a);

interface Started {
  map: BattleMap;
  json: string;
  pc: Combatant;
  foe: Combatant;
  layout: unknown;
  ms: number;
}

async function fight(
  seed: number,
  size: MapSize,
  terrain: Terrain = 'cave',
  enemies: EnemySpec[] = [{ creature: 'Goblin Warrior' }],
): Promise<Started> {
  const t0 = performance.now();
  await startEncounter(db, { campaign_id: campaignId, seed, terrain, size, enemies });
  const ms = performance.now() - t0;
  const state = getBattleState(db, campaignId)!;
  const all = listCombatants(db, state.encounter.id);
  const json = (db.prepare('SELECT map_json FROM encounter WHERE id = ?').get(state.encounter.id) as { map_json: string })
    .map_json;
  const start = combatLog(db, state.encounter.id).find((e) => e.kind === 'encounter_start')!;
  const out = {
    map: state.map,
    json,
    pc: all.find((c) => c.kind === 'pc')!,
    foe: all.find((c) => c.team === 'enemy')!,
    layout: (start.payload as { layout?: unknown }).layout,
    ms,
  };
  endEncounter(db, { campaign_id: campaignId, outcome: 'other' });
  return out;
}

const tokenAt = (id: number, p: { x: number; y: number }, size: SizeCode): Token => ({ id, ...p, size, alive: true });

beforeEach(() => {
  db = openDb(':memory:');
  campaignId = makeCampaign(db);
});

describe('starts that can meet', () => {
  it('starts every listed small and medium cave seed connected, on the same layout every time', async () => {
    const split: string[] = [];
    for (const [size, seeds] of [['small', SMALL_SPLIT], ['medium', MEDIUM_SPLIT]] as const) {
      for (const seed of seeds) {
        // The seed's own layout really is split for these: the review's finding, reproduced.
        const own = generateBattleMap(seed, { terrain: 'cave', size });
        const ownStart = settleLayout(seed, { terrain: 'cave', size }, { party: [{ size: 'M', alive: true }], foes: [{ size: 'M', alive: true }] }, { ensure_sides_meet: false });
        expect(bothMeet(own, tokenAt(1, ownStart.party[0]!, 'M'), tokenAt(2, ownStart.foes[0]!, 'M'))).toBe(false);

        const first = await fight(seed, size);
        const again = await fight(seed, size);
        if (!bothMeet(first.map, first.pc, first.foe)) split.push(`${size} ${seed}`);
        expect(again.json).toBe(first.json);
        expect(first.layout).toMatchObject({ fallback: false });
        expect((first.layout as { attempt: number }).attempt).toBeGreaterThan(0);
      }
    }
    expect(split).toEqual([]);
  });

  /** How many of the cave seeds 1-500 a Medium foe needs a further layout for: the review's 15, 2 and 0. */
  const CAVE_RETRIES: Record<MapSize, number> = { small: 15, medium: 2, large: 0 };
  const SWEEP = (['cave', ...OTHER_TERRAINS] as Terrain[]).flatMap((terrain) => SIZES.map((size) => [terrain, size] as const));

  it.each(SWEEP)('settles %s %s seeds (cave 1-500, others 1-100) so a Medium and a Large foe can meet the party', (terrain, size) => {
    const party = [{ size: 'M' as const, alive: true }];
    const last = terrain === 'cave' ? 500 : 100;
    const tally: Record<string, { retried: number; fallback: number }> = {};
    const split: string[] = [];
    for (const foe of ['M', 'L'] as const) {
      const counts = (tally[foe] = { retried: 0, fallback: 0 });
      for (let seed = 1; seed <= last; seed += 1) {
        const layout = settleLayout(seed, { terrain, size }, { party, foes: [{ size: foe, alive: true }] });
        if (layout.attempt > 0) counts.retried += 1;
        if (layout.fallback) counts.fallback += 1;
        if (!bothMeet(layout.map, tokenAt(1, layout.party[0]!, 'M'), tokenAt(2, layout.foes[0]!, foe))) split.push(`${foe} ${seed}`);
      }
    }
    console.log(`${terrain} ${size} layouts replaced (retried, of which opened): ${JSON.stringify(tally)}`);
    expect(split).toEqual([]);
    if (terrain === 'cave') expect(tally.M).toEqual({ retried: CAVE_RETRIES[size], fallback: 0 });
    else expect(tally.M).toEqual({ retried: 0, fallback: 0 });
  });

  it('stores a connected seed byte for byte as the generator made it before this change', async () => {
    const differ: string[] = [];
    for (const [key, hash] of Object.entries(BEFORE)) {
      const [terrain, size, seed] = key.split('/') as [Terrain, MapSize, string];
      const enemies = key === 'road/small/7' ? [{ creature: 'Goblin Warrior', count: 2 }] : undefined;
      const started = await fight(Number(seed), size, terrain, enemies);
      expect(started.layout).toBeUndefined();
      if (shortHash(withoutCells(JSON.parse(started.json) as BattleMap)) !== hash) differ.push(key);
    }
    expect(Object.keys(BEFORE).length).toBeGreaterThanOrEqual(50);
    expect(differ).toEqual([]);
  });

  it('opens the ground and says so when no further layout is allowed', () => {
    const roster = { party: [{ size: 'M' as const, alive: true }], foes: [{ size: 'M' as const, alive: true }] };
    const opened = settleLayout(100, { terrain: 'cave', size: 'small' }, roster, { retries: 0 });
    expect(opened.fallback).toBe(true);
    expect(opened.attempt).toBe(1);
    expect(bothMeet(opened.map, tokenAt(1, opened.party[0]!, 'M'), tokenAt(2, opened.foes[0]!, 'M'))).toBe(true);
    // The outer wall stays; only blocking ground inside it opens.
    expect(opened.map.rows[0]).toBe('#'.repeat(opened.map.w));
    expect(opened.map.rows.slice(1, -1).every((row) => !row.slice(1, -1).includes('#'))).toBe(true);
    expect(settleLayout(100, { terrain: 'cave', size: 'small' }, roster, { retries: 0 })).toEqual(opened);
  });

  it('leaves the seed layout untouched when the check is switched off', async () => {
    const own = generateBattleMap(100, { terrain: 'cave', size: 'small' });
    await startEncounter(db, {
      campaign_id: campaignId,
      seed: 100,
      terrain: 'cave',
      size: 'small',
      enemies: [{ creature: 'Goblin Warrior' }],
      ensure_sides_meet: false,
    });
    const state = getBattleState(db, campaignId)!;
    expect(state.map).toEqual(own);
    const all = listCombatants(db, state.encounter.id);
    expect(bothMeet(state.map, all.find((c) => c.kind === 'pc')!, all.find((c) => c.team === 'enemy')!)).toBe(false);
  });

  it('meets a Large foe on foot, with a wide enough way', async () => {
    for (const seed of [17, ...MEDIUM_SPLIT]) {
      const started = await fight(seed, 'medium', 'cave', [{ creature: 'Ogre' }]);
      expect(started.foe.size).toBe('L');
      expect(bothMeet(started.map, started.pc, started.foe)).toBe(true);
    }
  });

  it('refuses a foe that fits nowhere and leaves no rows behind', async () => {
    const count = (table: string): number => (db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number }).n;
    const before = { encounter: count('encounter'), combatant: count('combatant'), log: count('combat_log') };
    await expect(
      startEncounter(db, {
        campaign_id: campaignId,
        seed: 100,
        terrain: 'cave',
        size: 'small',
        enemies: [{ creature: 'Goblin Warrior', count: 200 }],
      }),
    ).rejects.toThrow(/no free cell/);
    expect({ encounter: count('encounter'), combatant: count('combatant'), log: count('combat_log') }).toEqual(before);
  });

  it('starts the worst listed seed quickly', async () => {
    const started = await fight(426, 'small');
    console.log(`Small cave 426 (second further layout) started in ${started.ms.toFixed(1)} ms`);
    expect((started.layout as { attempt: number }).attempt).toBe(2);
    expect(started.ms).toBeLessThan(2000);
  });

  it('keeps a homebrew action override on a foe placed on a formerly split seed', async () => {
    const override = {
      name: 'Rusty Cleaver',
      kind: 'melee_weapon_attack' as const,
      attack_bonus: 5,
      reach_ft: 5,
      damage: [{ dice: '1d8+3', type: 'slashing' }],
      text: 'A homebrew cleaver.',
    };
    const started = await fight(100, 'small', 'cave', [{ creature: 'Goblin Warrior', name: 'Grub', actions: [override] }]);
    expect(bothMeet(started.map, started.pc, started.foe)).toBe(true);
    expect(started.foe.name).toBe('Grub');
    expect(started.foe.stat_block!.actions.find((a) => a.name === 'Rusty Cleaver')).toMatchObject({
      attack_bonus: 5,
      damage: [{ dice: '1d8+3', type: 'slashing' }],
    });
    expect(statBlockFor('Goblin Warrior').actions.some((a) => a.name === 'Rusty Cleaver')).toBe(false);
  });
});

describe('features by their own cells', () => {
  const cave17 = (): BattleMap => generateBattleMap(17, { terrain: 'cave', size: 'medium' });
  const has = (cells: Array<{ x: number; y: number }>, x: number, y: number): boolean =>
    cells.some((c) => c.x === x && c.y === y);

  it("knows cave 17's pillars by their cells, not their 120-cell rectangle", () => {
    const map = cave17();
    const pillars = map.features[0]!;
    expect(pillars.kind).toBe('pillars');
    expect(pillars.w * pillars.h).toBe(120);
    expect(pillars.cells.length).toBe(9);
    expect(has(pillars.cells, 4, 2)).toBe(true);
    expect(cellAt(map, 5, 2)).toBe('.');
    expect(has(pillars.cells, 5, 2)).toBe(false);
    // Walkable ground well inside the group, and a separate wall inside the rectangle, are neither of them pillars.
    expect(cellAt(map, 6, 4)).toBe('.');
    expect(has(pillars.cells, 6, 4)).toBe(false);
    expect(cellAt(map, 13, 3)).toBe('#');
    expect(has(pillars.cells, 13, 3)).toBe(false);
  });

  it('keeps every generated feature cell inside its bounds and on the terrain its kind paints', () => {
    const extra = ['river', 'road', 'pillars', 'wall', 'fire', 'rubble', 'thicket', 'altar'];
    const wrong: string[] = [];
    for (const terrain of ['cave', ...OTHER_TERRAINS] as Terrain[]) {
      for (const size of SIZES) {
        for (let seed = 1; seed <= 40; seed += 1) {
          for (const features of [undefined, extra]) {
            const map = generateBattleMap(seed, { terrain, size, features });
            for (const f of map.features) {
              for (const c of f.cells) {
                const inside = c.x >= f.x && c.x < f.x + f.w && c.y >= f.y && c.y < f.y + f.h;
                if (!inside || cellAt(map, c.x, c.y) !== featureTerrain(f.kind)) wrong.push(`${terrain} ${size} ${seed} ${f.kind}`);
              }
            }
          }
        }
      }
    }
    expect(wrong).toEqual([]);
  });

  it('reads a map stored before features carried cells, without calling open ground a pillar', async () => {
    await startEncounter(db, { campaign_id: campaignId, seed: 17, terrain: 'cave', size: 'medium', enemies: [{ creature: 'Goblin Warrior' }] });
    const encounterId = getBattleState(db, campaignId)!.encounter.id;
    const old = cave17();
    db.prepare('UPDATE encounter SET map_json = ? WHERE id = ?').run(withoutCells(old), encounterId);

    const state = getBattleState(db, campaignId)!;
    const pillars = state.map.features[0]!;
    expect(has(pillars.cells, 4, 2)).toBe(true);
    expect(has(pillars.cells, 5, 2)).toBe(false);
    expect(has(pillars.cells, 6, 4)).toBe(false);
    expect(pillars.cells.every((c) => cellAt(state.map, c.x, c.y) === '#')).toBe(true);
    expect(featureCells(old, { ...pillars, cells: undefined })).toEqual(pillars.cells);
    expect(() => renderBattle(state)).not.toThrow();
  });
});

describe('the position search and battle text on cave 17', () => {
  const PILLARS = [2, 6, 10].flatMap((y) => [4, 8, 12].map((x) => ({ x, y })));
  const nearPillar = (c: { x: number; y: number }): number =>
    Math.min(...PILLARS.map((p) => Math.max(Math.abs(p.x - c.x), Math.abs(p.y - c.y))));

  async function cave17Fight(): Promise<{ pc: Combatant; foe: Combatant }> {
    await startEncounter(db, { campaign_id: campaignId, seed: 17, terrain: 'cave', size: 'medium', enemies: [{ creature: 'Goblin Warrior' }] });
    const state = getBattleState(db, campaignId)!;
    expect(state.map.features[0]!.cells).toEqual(PILLARS);
    const all = listCombatants(db, state.encounter.id);
    return { pc: all.find((c) => c.kind === 'pc')!, foe: all.find((c) => c.team === 'enemy')! };
  }

  it('offers cells beside a real pillar and none merely inside the rectangle', async () => {
    const { pc } = await cave17Fight();
    const found = findPositions(db, {
      campaign_id: campaignId,
      combatant_id: pc.id,
      adjacent_to_feature: 'pillar',
      max_ft: 1000,
      limit: 500,
    });
    expect(found.candidates.length).toBeGreaterThan(0);
    for (const cell of found.candidates) expect(nearPillar(cell)).toBeLessThanOrEqual(1);
    expect(found.candidates.some((c) => c.x === 6 && c.y === 4)).toBe(false);
  });

  it('still finds real cover from a foe', async () => {
    const { pc, foe } = await cave17Fight();
    const found = findPositions(db, { campaign_id: campaignId, combatant_id: pc.id, cover_from: foe.id, max_ft: 1000 });
    expect(found.candidates.length).toBeGreaterThan(0);
    for (const cell of found.candidates) expect(cell.cover_from_target).not.toBe('none');
  });

  it('names the pillars by the distance to a real pillar, never as standing in them', async () => {
    const { pc, foe } = await cave17Fight();
    db.prepare('UPDATE combatant SET x = 6, y = 4 WHERE id = ?').run(pc.id);
    const text = renderBattle(getBattleState(db, campaignId, false)!);
    expect(text).not.toContain('in the Pillars');
    expect(text).toMatch(/Borg \(B\) at 6,4 - [^\n]*the Pillars ① is 10 ft north-west/);
    const moved = listCombatants(db, getBattleState(db, campaignId)!.encounter.id).find((c) => c.id === foe.id)!;
    const ft = nearPillar(moved) * 5;
    expect(text).toMatch(new RegExp(`at ${moved.x},${moved.y} - [^\\n]*the Pillars ① is ${ft} ft`));
    // The feature's cells are window data: none of them is printed for the DM.
    expect(text).not.toMatch(/"cells"|"x":/);
  });
});
