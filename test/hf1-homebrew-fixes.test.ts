// HF1: homebrew fix wave - classifyClause flags ask_after on hit/miss/cast, granted limited-use
// features seed their sheet counters immediately, and fatal base hits skip rider damage cards.
import { beforeEach, describe, expect, it } from 'vitest';
import { attack, startEncounter } from '../src/combat/engine.js';
import type { BattleMap } from '../src/combat/map.js';
import { listCombatants } from '../src/combat/state.js';
import { bus, type GameEvent } from '../src/core/bus.js';
import { createCampaign, getCharacterSheet } from '../src/core/campaign.js';
import {
  addItem,
  awardXp,
  createCharacter,
  grantFeature,
  levelUp,
  refreshHomebrewHolders,
  spendFeatureResource,
  type Feature,
} from '../src/core/character.js';
import { createDecision, resolveDecision } from '../src/core/decisions.js';
import {
  ASK_AFTER_BLOW_REASON,
  ASK_AFTER_CAST_REASON,
  classifyClause,
  clausesSchema,
  clauseSchema,
} from '../src/core/mechanics.js';
import { powerReport, saveHomebrew } from '../src/core/progression.js';
import { openPendingRolls, resolvePendingRoll } from '../src/core/rolls.js';
import { updateSettings } from '../src/core/settings.js';
import { openDb, type Db } from '../src/db/connection.js';

let db: Db;
let campaignId: number;
let pcId: number;

beforeEach(() => {
  db = openDb(':memory:');
  campaignId = createCampaign(db, {
    name: 'Emberford',
    story_shape: 'sandbox',
    settings: { player_rolls: 'none' },
  }).campaign_id;
  pcId = createCharacter(db, {
    campaign_id: campaignId,
    name: 'Bram',
    species: 'Human',
    class: 'Fighter',
    background: 'Soldier',
    ability_method: 'standard_array',
    abilities: { str: 15, dex: 13, con: 14, int: 8, wis: 12, cha: 10 },
    ability_bonuses: { str: 2, con: 1 },
    skill_choices: ['athletics', 'perception', 'insight'],
  }).character!.id;
});

describe('HF1-1: classifyClause flags ask_after on rider hooks and cast', () => {
  it('marks ask_after on every rider hook as reminds with the blow reason', () => {
    for (const when of ['hit', 'miss', 'spell_damage', 'damage_dealt', 'kill'] as const) {
      const clause = clauseSchema.parse({
        when,
        do: [{ kind: 'extra_damage', dice: '1d4', type: 'bludgeoning' }],
        uses: { per: 'short', count: 1 },
        decide: 'ask_after',
      });
      expect(classifyClause(clause)).toMatchObject({
        status: 'reminds',
        reasons: expect.arrayContaining([ASK_AFTER_BLOW_REASON]),
      });
    }
  });

  it('marks ask_after on cast as reminds while keeping ask_before on hit and ask_after on d20 roll as runs', () => {
    const castClause = clauseSchema.parse({
      when: 'cast',
      do: [{ kind: 'bonus', to: 'spell_attack', amount: 2 }],
      uses: { per: 'long', count: 1 },
      decide: 'ask_after',
    });
    expect(classifyClause(castClause)).toMatchObject({
      status: 'reminds',
      reasons: expect.arrayContaining([ASK_AFTER_CAST_REASON]),
    });

    const beforeHit = clauseSchema.parse({
      when: 'hit',
      if: { weapon: { melee: true } },
      do: [{ kind: 'condition', name: 'prone', until: 'start_of_your_next_turn' }],
      uses: { per: 'short', count: 1 },
      decide: 'ask_before',
    });
    expect(classifyClause(beforeHit).status).toBe('runs');

    const rollReroll = clauseSchema.parse({
      when: 'roll',
      if: { kind: 'check' },
      do: [{ kind: 'reroll', keep: 'higher' }],
      uses: { per: 'long', count: 1 },
      decide: 'ask_after',
    });
    expect(classifyClause(rollReroll).status).toBe('runs');
  });
});

describe('HF1-2: limited-use homebrew features initialize their sheet counter on grant', () => {
  it('seeds resource, max, used=0 and per immediately when granted via proposal decision', () => {
    const clauses = clausesSchema.parse([
      {
        when: 'hit',
        if: { weapon: { melee: true } },
        do: [{ kind: 'condition', name: 'prone', until: 'start_of_your_next_turn' }],
        uses: { per: 'short', count: 1 },
        decide: 'ask_before',
      },
    ]);
    const pending = createDecision(db, {
      campaign_id: campaignId,
      kind: 'homebrew_feature',
      payload: {
        name: "Smith's Hammerfall",
        text: 'Knock a foe prone once per short rest.',
        mechanics: {},
        clauses,
        report: powerReport({ clauses }),
        character_id: pcId,
      },
    });
    const resolved = resolveDecision(db, pending.id, { decision: 'accept' });
    const sheet = getCharacterSheet(db, campaignId, pcId)!;
    const features = sheet.features as Feature[];
    const feature = features.find((f) => f.name === "Smith's Hammerfall");
    expect(feature?.mechanics).toMatchObject({
      homebrew_id: resolved.homebrew_id,
      resource: `homebrew:${resolved.homebrew_id}:0`,
      max: 1,
      used: 0,
      per: 'short',
    });
  });

  it('seeds separate counter rows for multi-clause features and refreshes prof-scaled max on level-up', () => {
    const clauses = clausesSchema.parse([
      { when: 'damage_taken', do: [{ kind: 'temp_hp', dice: '1d8' }], uses: { per: 'short', count: 'prof' } },
      { when: 'hit', do: [{ kind: 'extra_damage', dice: '1d4', type: 'fire' }], uses: { per: 'long', count: 2 } },
    ]);
    const entry = saveHomebrew(db, {
      campaign_id: campaignId,
      kind: 'feature',
      name: 'Ember Stance',
      schema: { text: 'Two limited stances.', mechanics: {}, clauses },
      report: powerReport({ clauses }),
      created_by: 'dm',
    });
    grantFeature(db, {
      campaign_id: campaignId,
      character_id: pcId,
      name: 'Ember Stance',
      text: 'Two limited stances.',
      source: 'homebrew',
      mechanics: { homebrew_id: entry.id },
    });
    let features = getCharacterSheet(db, campaignId, pcId)!.features as Feature[];
    const first = features.find((f) => f.mechanics?.resource === `homebrew:${entry.id}:0`);
    const second = features.find((f) => f.mechanics?.resource === `homebrew:${entry.id}:1`);
    expect(first?.mechanics).toMatchObject({ max: 2, used: 0, per: 'short' });
    expect(second?.mechanics).toMatchObject({ max: 2, used: 0, per: 'long' });

    // Spend 1 use of the prof-scaled clause before leveling up to confirm used is preserved.
    spendFeatureResource(db, { campaign_id: campaignId, character_id: pcId, resource: `homebrew:${entry.id}:0` });

    // Level Bram to 5 (proficiency bonus 2 -> 3): the prof-scaled counter updates while keeping used=1.
    awardXp(db, { campaign_id: campaignId, character_id: pcId, amount: 6500 });
    for (let lvl = 2; lvl <= 5; lvl += 1) {
      const choices: Record<string, unknown> = { hp: 'average' };
      if (lvl === 3) choices.subclass = 'Champion';
      if (lvl === 4) choices.ability_increases = { str: 1, con: 1 };
      levelUp(db, { campaign_id: campaignId, character_id: pcId, choices });
    }
    features = getCharacterSheet(db, campaignId, pcId)!.features as Feature[];
    expect(features.find((f) => f.mechanics?.resource === `homebrew:${entry.id}:0`)?.mechanics).toMatchObject({
      max: 3,
      used: 1,
    });
    expect(refreshHomebrewHolders(db, campaignId, entry.id)).toBe(1);
  });

  it('clears stale recharge_at on revision and preserves an unrelated base mechanics.resource', () => {
    const dawnClauses = clausesSchema.parse([
      {
        when: 'hit',
        do: [{ kind: 'extra_damage', dice: '1d6', type: 'radiant' }],
        uses: { charges: { max: 3, recharge: 'dawn' } },
      },
    ]);
    const entry = saveHomebrew(db, {
      campaign_id: campaignId,
      kind: 'feature',
      name: 'Sunlit Edge',
      schema: { text: 'Radiant charges.', mechanics: {}, clauses: dawnClauses },
      report: powerReport({ clauses: dawnClauses }),
      created_by: 'dm',
    });
    const callerMechanics = { homebrew_id: entry.id, resource: 'custom_base', max: 2, used: 1, per: 'long' as const };
    grantFeature(db, {
      campaign_id: campaignId,
      character_id: pcId,
      name: 'Sunlit Edge',
      text: 'Radiant charges.',
      source: 'homebrew',
      mechanics: callerMechanics,
    });
    // Caller object was not mutated and base resource stays intact while clause gets its own row.
    expect(callerMechanics.resource).toBe('custom_base');
    let features = getCharacterSheet(db, campaignId, pcId)!.features as Feature[];
    expect(features.find((f) => f.mechanics?.resource === 'custom_base')?.mechanics).toMatchObject({ max: 2, used: 1 });
    expect(features.find((f) => f.mechanics?.resource === `homebrew:${entry.id}:0`)?.mechanics).toMatchObject({
      max: 3,
      used: 0,
      recharge_at: 'dawn',
    });

    // Revise to short-rest uses: recharge_at must be removed so short rests recover it.
    const restClauses = clausesSchema.parse([
      {
        when: 'hit',
        do: [{ kind: 'extra_damage', dice: '1d6', type: 'radiant' }],
        uses: { per: 'short', count: 2 },
      },
    ]);
    db.prepare('UPDATE homebrew SET schema_json = ? WHERE id = ?').run(
      JSON.stringify({ text: 'Radiant strikes.', mechanics: {}, clauses: restClauses }),
      entry.id,
    );
    refreshHomebrewHolders(db, campaignId, entry.id);
    features = getCharacterSheet(db, campaignId, pcId)!.features as Feature[];
    const revised = features.find((f) => f.mechanics?.resource === `homebrew:${entry.id}:0`)?.mechanics;
    expect(revised).toMatchObject({ max: 2, per: 'short' });
    expect(revised?.recharge_at).toBeUndefined();
  });
});

describe('HF1-3: no rider damage prompt when the base hit already drops the target', () => {
  async function setupCinderbrandFight(): Promise<{ bramId: number; enemyId: number; encounterId: number }> {
    db.prepare('UPDATE character SET inventory_json = ? WHERE id = ?').run('[]', pcId);
    addItem(db, {
      campaign_id: campaignId,
      character_id: pcId,
      name: 'Cinderbrand',
      equipped: true,
      magic: {
        rarity: 'uncommon',
        attunement: false,
        base: 'Greatsword',
        mechanics: {
          clauses: clausesSchema.parse([
            { when: 'hit', if: { weapon: { melee: true } }, do: [{ kind: 'extra_damage', dice: '1d4', type: 'fire' }], uses: 'once_per_turn' },
          ]),
        },
      },
    });
    const started = await startEncounter(db, {
      campaign_id: campaignId,
      seed: 7,
      terrain: 'ruins',
      size: 'small',
      enemies: [{ creature: 'Hyena', count: 1 }],
    });
    updateSettings(db, campaignId, { player_rolls: 'all', cheat_mode: true, roll_timeout_s: 5 });
    const encId = started.encounter_id;
    // Open map and place Bram adjacent to Hyena 1 on Bram's turn.
    const map: BattleMap = { w: 8, h: 6, rows: Array.from({ length: 6 }, () => '.'.repeat(8)), features: [] };
    db.prepare('UPDATE encounter SET map_json = ?, turn_index = 0 WHERE id = ?').run(JSON.stringify(map), encId);
    const combatants = listCombatants(db, encId);
    const bram = combatants.find((c) => c.name === 'Bram')!;
    const hyena = combatants.find((c) => c.team === 'enemy')!;
    db.prepare('UPDATE combatant SET x = 2, y = 2, initiative = 20, initiative_order = 0 WHERE id = ?').run(bram.id);
    db.prepare('UPDATE combatant SET x = 3, y = 2, initiative = 5, initiative_order = 1 WHERE id = ?').run(hyena.id);
    return { bramId: bram.id, enemyId: hyena.id, encounterId: encId };
  }

  it('skips the fire-rider damage card when base weapon damage drops the target', async () => {
    const { bramId, enemyId } = await setupCinderbrandFight();
    // 5 HP hyena; base 2d6+3 = 10 slashing kills it outright.
    db.prepare('UPDATE combatant SET hp_current = 5, hp_max = 5 WHERE id = ?').run(enemyId);

    const prompted: string[] = [];
    const off = bus.subscribe((event: GameEvent) => {
      if (event.kind !== 'pending_roll') return;
      const open = openPendingRolls(db, campaignId);
      for (const row of open) {
        prompted.push(row.purpose ?? row.expr);
        // Attack roll = 18 (hit), base damage 2d6+3 = [4,3]+3 = 10.
        const dice = row.expr.includes('d20') ? [18] : [4, 3];
        resolvePendingRoll(db, row.id, { dice });
      }
    });
    try {
      const res = await attack(db, {
        campaign_id: campaignId,
        attacker_id: bramId,
        target_id: enemyId,
        action_name: 'Cinderbrand',
      });
      expect(prompted).toHaveLength(2); // Attack d20 + base 2d6+3 ONLY; no 1d4 fire rider card!
      expect(prompted.some((p) => p.includes('fire'))).toBe(false);
      expect(res.log.some((entry) => entry.text.includes('already dropped'))).toBe(true);
    } finally {
      off();
    }
  });

  it('still prompts for the fire-rider damage card when the target survives the base hit', async () => {
    const { bramId, enemyId } = await setupCinderbrandFight();
    // 30 HP hyena survives the 10-damage base hit, so the 1d4 fire rider must prompt and land.
    db.prepare('UPDATE combatant SET hp_current = 30, hp_max = 30 WHERE id = ?').run(enemyId);

    const prompted: string[] = [];
    const off = bus.subscribe((event: GameEvent) => {
      if (event.kind !== 'pending_roll') return;
      const open = openPendingRolls(db, campaignId);
      for (const row of open) {
        prompted.push(row.purpose ?? row.expr);
        const dice = row.expr.includes('d20') ? [18] : row.expr.includes('2d6') ? [4, 3] : [3];
        resolvePendingRoll(db, row.id, { dice });
      }
    });
    try {
      const res = await attack(db, {
        campaign_id: campaignId,
        attacker_id: bramId,
        target_id: enemyId,
        action_name: 'Cinderbrand',
      });
      expect(prompted).toHaveLength(3);
      expect(prompted.some((p) => p.includes('fire'))).toBe(true);
      expect(res.log.some((entry) => entry.text.includes('fire'))).toBe(true);
    } finally {
      off();
    }
  });
});
