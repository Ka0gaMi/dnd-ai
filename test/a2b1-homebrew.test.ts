// A2b-1 Package 3: once_per_turn/once_per_round tracking across outcomeOf hooks, plus
// save_succeeded classification/handling and effect clause honesty.
import { beforeEach, describe, expect, it } from 'vitest';
import { advanceTurn, attack, startEncounter, useAction } from '../src/combat/engine.js';
import type { SaveSucceededAsk } from '../src/combat/features.js';
import { boostsFor, compileHomebrew, opaqueIndex } from '../src/combat/homebrew.js';
import { playerKeySalt } from '../src/combat/log-view.js';
import type { BattleMap } from '../src/combat/map.js';
import { combatSheet } from '../src/combat/sheet.js';
import { getBattleState, listCombatants, type Combatant } from '../src/combat/state.js';
import { campaignSnapshot, createCampaign } from '../src/core/campaign.js';
import { addItem, createCharacter, grantFeature } from '../src/core/character.js';
import {
  ASK_AT_AUTO_HOOK_REASON,
  CLAUSE_SUPPORT,
  classifyClause,
  clauseSchema,
  clausesSchema,
  type ClauseInput,
} from '../src/core/mechanics.js';
import { saveHomebrew } from '../src/core/progression.js';
import { openDb, type Db } from '../src/db/connection.js';

let db: Db;
let campaignId: number;

beforeEach(() => {
  db = openDb(':memory:');
  campaignId = createCampaign(db, {
    name: 'Emberford',
    story_shape: 'sandbox',
    settings: { player_rolls: 'none' },
  }).campaign_id;
});

function makeFighter(name = 'Bram'): number {
  return createCharacter(db, {
    campaign_id: campaignId,
    name,
    species: 'Dwarf',
    class: 'Fighter',
    background: 'Soldier',
    ability_method: 'standard_array',
    abilities: { str: 15, dex: 10, con: 14, int: 8, wis: 12, cha: 13 },
    ability_bonuses: { str: 2, con: 1 },
    skill_choices: ['athletics', 'perception'],
  }).character!.id;
}

function makeSorcerer(name = 'Sera'): number {
  const id = createCharacter(db, {
    campaign_id: campaignId,
    name,
    species: 'Human',
    class: 'Sorcerer',
    background: 'Acolyte',
    ability_method: 'standard_array',
    abilities: { str: 8, dex: 14, con: 13, int: 10, wis: 12, cha: 15 },
    ability_bonuses: { cha: 2, wis: 1 },
    skill_choices: ['arcana', 'persuasion', 'deception'],
    cantrips: ['Fire Bolt', 'Light', 'Mage Hand', 'Mending'],
    spells: ['Burning Hands', 'Shield'],
  }).character!.id;
  db.prepare("UPDATE character SET inventory_json = '[]' WHERE id = ?").run(id);
  return id;
}

function grantHomebrew(characterId: number, name: string, clauses: ClauseInput[]): number {
  const parsed = clausesSchema.parse(clauses);
  const entry = saveHomebrew(db, {
    campaign_id: campaignId,
    kind: 'feature',
    name,
    schema: { name, text: name, clauses: parsed },
  });
  grantFeature(db, {
    campaign_id: campaignId,
    character_id: characterId,
    name,
    text: name,
    source: 'homebrew',
    mechanics: { homebrew_id: entry.id },
  });
  return entry.id;
}

async function setupFight(enemyCount = 1): Promise<{ encounterId: number; pc: number; foes: number[] }> {
  await startEncounter(db, {
    campaign_id: campaignId,
    seed: 7,
    terrain: 'road',
    size: 'small',
    enemies: [{ creature: 'Goblin Warrior', count: enemyCount }],
  });
  const encounterId = getBattleState(db, campaignId)!.encounter.id;
  const map: BattleMap = { w: 20, h: 10, rows: Array.from({ length: 10 }, () => '.'.repeat(20)), features: [] };
  db.prepare('UPDATE encounter SET map_json = ? WHERE id = ?').run(JSON.stringify(map), encounterId);
  const all = listCombatants(db, encounterId);
  const pc = all.find((c) => c.kind === 'pc')!.id;
  const foes = all.filter((c) => c.team === 'enemy').map((c) => c.id);
  db.prepare('UPDATE combatant SET x = 3, y = 5, action_used = 0, bonus_used = 0, reaction_used = 0 WHERE id = ?').run(pc);
  foes.forEach((id, i) => {
    db.prepare('UPDATE combatant SET x = ?, y = 5, hp_max = 100, hp_current = 100 WHERE id = ?').run(4 + i, id);
  });
  const pcTurn = getBattleState(db, campaignId)!.combatants.findIndex((c) => c.id === pc);
  db.prepare('UPDATE encounter SET turn_index = ? WHERE id = ?').run(pcTurn, encounterId);
  return { encounterId, pc, foes };
}

const byId = (encounterId: number, id: number): Combatant =>
  listCombatants(db, encounterId).find((c) => c.id === id)!;

const resetTurnEconomy = (combatantId: number): void => {
  db.prepare('UPDATE combatant SET action_used = 0, bonus_used = 0, reaction_used = 0 WHERE id = ?').run(combatantId);
};

describe('#13: once_per_turn and once_per_round homebrew outcomes', () => {
  it('records homebrew_used on a once_per_turn action, refuses reuse on the same turn, and resets next turn', async () => {
    const pcId = makeFighter();
    const hbId = grantHomebrew(pcId, 'Iron Breath', [
      { when: 'action', do: [{ kind: 'temp_hp', amount: 5 }], uses: 'once_per_turn' },
    ]);
    const { encounterId, pc } = await setupFight();
    const actionName = `homebrew_${hbId}_0`;

    await useAction(db, { campaign_id: campaignId, actor_id: pc, action_name: actionName });
    expect(byId(encounterId, pc).temp_hp).toBe(5);
    expect(byId(encounterId, pc).flags.homebrew_used).toEqual([`homebrew:${hbId}:0`]);

    // Give the action back on the same turn: the once_per_turn guard must refuse without spending the action.
    resetTurnEconomy(pc);
    await expect(
      useAction(db, { campaign_id: campaignId, actor_id: pc, action_name: actionName }),
    ).rejects.toThrow(/already used Iron Breath this turn; it is once per turn/i);
    expect(byId(encounterId, pc).action_used).toBe(false);

    // Advancing past the enemy's turn back to the PC clears homebrew_used and lets it fire again.
    await advanceTurn(db, campaignId);
    await advanceTurn(db, campaignId);
    expect(byId(encounterId, pc).flags.homebrew_used).toBeUndefined();
    await useAction(db, { campaign_id: campaignId, actor_id: pc, action_name: actionName });
    expect(byId(encounterId, pc).flags.homebrew_used).toEqual([`homebrew:${hbId}:0`]);
  });

  it('refuses a second once_per_round action in the same turn with a round message', async () => {
    const pcId = makeFighter();
    const hbId = grantHomebrew(pcId, 'Steady Footing', [
      { when: 'action', do: [{ kind: 'move_ft', amount: 10 }], uses: 'once_per_round' },
    ]);
    const { encounterId, pc } = await setupFight();
    const actionName = `homebrew_${hbId}_0`;

    await useAction(db, { campaign_id: campaignId, actor_id: pc, action_name: actionName });
    expect(byId(encounterId, pc).flags.homebrew_used).toEqual([`homebrew:${hbId}:0`]);

    resetTurnEconomy(pc);
    await expect(
      useAction(db, { campaign_id: campaignId, actor_id: pc, action_name: actionName }),
    ).rejects.toThrow(/already used Steady Footing this round; it is once per round/i);
  });

  it('preserves sibling flags (action_surged) and prior homebrew_used entries', async () => {
    const pcId = makeFighter();
    const surgeId = grantHomebrew(pcId, 'Battle Rush', [
      { when: 'action', do: [{ kind: 'extra_action' }], uses: 'once_per_turn' },
    ]);
    const guardId = grantHomebrew(pcId, 'Steel Will', [
      { when: 'action', do: [{ kind: 'temp_hp', amount: 4 }], uses: 'once_per_turn' },
    ]);
    const { encounterId, pc } = await setupFight();

    await useAction(db, { campaign_id: campaignId, actor_id: pc, action_name: `homebrew_${surgeId}_0` });
    const afterSurge = byId(encounterId, pc);
    expect(afterSurge.flags.action_surged).toBe(true);
    expect(afterSurge.flags.homebrew_used).toEqual([`homebrew:${surgeId}:0`]);

    await useAction(db, { campaign_id: campaignId, actor_id: pc, action_name: `homebrew_${guardId}_0` });
    expect(byId(encounterId, pc).flags.homebrew_used).toEqual([
      `homebrew:${surgeId}:0`,
      `homebrew:${guardId}:0`,
    ]);
  });

  it('keeps unidentified and identified item marks opaque in player views while blocking reuse', async () => {
    const pcId = makeFighter();
    db.prepare('UPDATE character SET inventory_json = ? WHERE id = ?').run('[]', pcId);
    const clauses = clausesSchema.parse([
      { when: 'action', do: [{ kind: 'temp_hp', amount: 6 }], uses: 'once_per_turn' },
    ]);
    addItem(db, {
      campaign_id: campaignId,
      character_id: pcId,
      name: 'Sunstone Brooch',
      equipped: true,
      unidentified: true,
      magic: { rarity: 'uncommon', attunement: false, mechanics: { clauses } },
    });
    const { encounterId, pc } = await setupFight();
    const salt = playerKeySalt(db, campaignId);
    const opaque = opaqueIndex('homebrew:sunstone_brooch', salt);
    const actionId = `${opaque.replace(/[^a-z0-9]+/gi, '_')}_0`;

    await useAction(db, { campaign_id: campaignId, actor_id: pc, action_name: actionId });
    expect(byId(encounterId, pc).flags.homebrew_used).toEqual([`${opaque}:0`]);
    expect(JSON.stringify(campaignSnapshot(db, campaignId, { forPlayer: true }))).not.toMatch(/sunstone/i);
    expect(JSON.stringify(getBattleState(db, campaignId, true))).not.toMatch(/sunstone/i);

    resetTurnEconomy(pc);
    await expect(
      useAction(db, { campaign_id: campaignId, actor_id: pc, action_name: actionId }),
    ).rejects.toThrow(/already used .* this turn/i);
  });

  it('masks an identified item action mark in player views via maskItemKeys while keeping the DM key true', async () => {
    const pcId = makeFighter();
    db.prepare('UPDATE character SET inventory_json = ? WHERE id = ?').run('[]', pcId);
    const clauses = clausesSchema.parse([
      { when: 'action', do: [{ kind: 'temp_hp', amount: 6 }], uses: 'once_per_turn' },
    ]);
    addItem(db, {
      campaign_id: campaignId,
      character_id: pcId,
      name: 'Sunstone Brooch',
      equipped: true,
      magic: { rarity: 'uncommon', attunement: false, mechanics: { clauses } },
    });
    const { pc } = await setupFight();
    const salt = playerKeySalt(db, campaignId);
    const opaque = `${opaqueIndex('homebrew:sunstone_brooch', salt)}:0`;

    await useAction(db, { campaign_id: campaignId, actor_id: pc, action_name: 'homebrew_sunstone_brooch_0' });
    const playerMarks = getBattleState(db, campaignId, true)!.combatants.find((c) => c.id === pc)!.flags.homebrew_used;
    const dmMarks = getBattleState(db, campaignId, false)!.combatants.find((c) => c.id === pc)!.flags.homebrew_used;
    expect(playerMarks).toEqual([opaque]);
    expect(dmMarks).toEqual(['homebrew:sunstone_brooch:0']);
  });

  it('limits once_per_turn damage_taken clauses to one trigger per turn', async () => {
    const pcId = makeFighter();
    const hbId = grantHomebrew(pcId, 'Ember Ward', [
      { when: 'damage_taken', do: [{ kind: 'move_ft', amount: 10 }], uses: 'once_per_turn' },
    ]);
    const { encounterId, pc, foes } = await setupFight();
    const moveBefore = byId(encounterId, pc).movement_left;

    await attack(db, {
      campaign_id: campaignId,
      attacker_id: foes[0]!,
      target_id: pc,
      action_name: 'Scimitar',
      roll: { total: 25, natural: 15 },
      out_of_turn: true,
      reason: 'first blow',
    });
    expect(byId(encounterId, pc).movement_left).toBe(moveBefore + 10);
    expect(byId(encounterId, pc).flags.homebrew_used).toEqual([`homebrew:${hbId}:0`]);

    resetTurnEconomy(foes[0]!);
    await attack(db, {
      campaign_id: campaignId,
      attacker_id: foes[0]!,
      target_id: pc,
      action_name: 'Scimitar',
      roll: { total: 25, natural: 15 },
      out_of_turn: true,
      reason: 'second blow in the same turn',
    });
    expect(byId(encounterId, pc).movement_left).toBe(moveBefore + 10);
  });

  it('limits once_per_turn kill clauses to one trigger per turn', async () => {
    const pcId = makeFighter();
    const hbId = grantHomebrew(pcId, 'Reaper Stride', [
      { when: 'kill', do: [{ kind: 'move_ft', amount: 10 }], uses: 'once_per_turn' },
    ]);
    const { encounterId, pc, foes } = await setupFight(2);
    db.prepare('UPDATE combatant SET x = 4, y = 5, hp_max = 1, hp_current = 1 WHERE id = ?').run(foes[0]!);
    db.prepare('UPDATE combatant SET x = 3, y = 6, hp_max = 1, hp_current = 1 WHERE id = ?').run(foes[1]!);
    const moveBefore = byId(encounterId, pc).movement_left;

    await attack(db, {
      campaign_id: campaignId,
      attacker_id: pc,
      target_id: foes[0]!,
      action_name: 'Unarmed Strike',
      roll: { total: 30, natural: 15 },
    });
    expect(byId(encounterId, pc).movement_left).toBe(moveBefore + 10);
    expect(byId(encounterId, pc).flags.homebrew_used).toEqual([`homebrew:${hbId}:0`]);

    resetTurnEconomy(pc);
    await attack(db, {
      campaign_id: campaignId,
      attacker_id: pc,
      target_id: foes[1]!,
      action_name: 'Unarmed Strike',
      roll: { total: 30, natural: 15 },
    });
    expect(byId(encounterId, pc).movement_left).toBe(moveBefore + 10);
  });

  it('limits once_per_turn save_succeeded clauses across multiple saving targets on one AoE cast', async () => {
    const pcId = makeSorcerer();
    const hbId = grantHomebrew(pcId, 'Defiant Step', [
      { when: 'save_succeeded', do: [{ kind: 'move_ft', amount: 10 }], uses: 'once_per_turn' },
    ]);
    const { encounterId, pc, foes } = await setupFight(2);
    db.prepare('UPDATE combatant SET x = 1, y = 5 WHERE id = ?').run(pc);
    db.prepare('UPDATE combatant SET x = 2, y = 5 WHERE id = ?').run(foes[0]!);
    db.prepare('UPDATE combatant SET x = 3, y = 5 WHERE id = ?').run(foes[1]!);
    const moveBefore = byId(encounterId, pc).movement_left;

    const cast = await useAction(db, {
      campaign_id: campaignId,
      actor_id: pc,
      action_name: 'Burning Hands',
      spell: 'Burning Hands',
      slot_level: 1,
      point: { x: 2, y: 5 },
      rolls: {
        [foes[0]!]: { total: 30, natural: 20 },
        [foes[1]!]: { total: 30, natural: 20 },
      },
    });
    // Both goblins succeeded on their saves, but once_per_turn must fire only once.
    expect((cast as { targets: unknown[] }).targets).toHaveLength(2);
    expect(byId(encounterId, pc).movement_left).toBe(moveBefore + 10);
    expect(byId(encounterId, pc).flags.homebrew_used).toEqual([`homebrew:${hbId}:0`]);
  });

  it('records homebrew_used on turn_start, turn_end, initiative, and effect action outcomes, and blocks re-firing', () => {
    const pcId = makeFighter();
    const sheet = combatSheet(db, pcId);
    const baseActor = { id: 1, name: 'Bram', hp_current: 12, hp_max: 12, conditions: [], flags: {} } as unknown as Combatant;

    for (const [when, method] of [
      ['turn_start', 'turnStart'],
      ['turn_end', 'turnEnd'],
      ['initiative', 'onInitiative'],
    ] as const) {
      const feature = {
        name: `Pulse ${when}`,
        mechanics: { homebrew_id: 90 },
        clauses: clausesSchema.parse([{ when, do: [{ kind: 'temp_hp', amount: 3 }], uses: 'once_per_turn' }]),
      };
      const handler = compileHomebrew(feature, sheet)!;
      const first = handler[method]!({ sheet, actor: baseActor, feature });
      expect(first?.flags?.homebrew_used).toEqual(['homebrew:90:0']);
      const spentActor = { ...baseActor, flags: { homebrew_used: ['homebrew:90:0'] } } as unknown as Combatant;
      expect(handler[method]!({ sheet, actor: spentActor, feature })).toBeNull();
    }

    // An effect action clause also carries homebrew_used on its outcome and throws cleanly if already spent.
    const effectFeature = {
      name: 'Arc Spark',
      mechanics: { homebrew_id: 91 },
      clauses: clausesSchema.parse([
        {
          when: 'action',
          uses: 'once_per_turn',
          do: [{ kind: 'effect', economy: 'bonus', effect: { kind: 'auto', damage: { dice: '1d4', type: 'lightning' } } }],
        },
      ]),
    };
    const effectHandler = compileHomebrew(effectFeature, sheet)!;
    const firstEffect = effectHandler.resolve!({
      sheet,
      actor: baseActor,
      feature: effectFeature,
      target: null,
      combatants: [baseActor],
      round: 1,
      action_id: 'homebrew_91_0',
    });
    expect(firstEffect.action_effect).toBeDefined();
    expect(firstEffect.flags?.homebrew_used).toEqual(['homebrew:91:0']);
    const spentActor = { ...baseActor, flags: { homebrew_used: ['homebrew:91:0'] } } as unknown as Combatant;
    expect(() =>
      effectHandler.resolve!({
        sheet,
        actor: spentActor,
        feature: effectFeature,
        target: null,
        combatants: [spentActor],
        round: 1,
        action_id: 'homebrew_91_0',
      }),
    ).toThrow(/already used Arc Spark this turn/i);
  });

  it('omits an already-spent once_per_turn boost from boostsFor', () => {
    const pcId = makeFighter();
    const sheet = combatSheet(db, pcId);
    const holder = {
      name: 'Sharp Focus',
      mechanics: { homebrew_id: 77 },
      clauses: clausesSchema.parse([
        { when: 'roll', if: { kind: 'attack' }, do: [{ kind: 'advantage' }], uses: 'once_per_turn', decide: 'ask_before' },
      ]),
    };
    const freshActor = { id: 1, name: 'Bram', hp_current: 12, hp_max: 12, conditions: [], flags: {} } as unknown as Combatant;
    const spentActor = { ...freshActor, flags: { homebrew_used: ['homebrew:77:0'] } } as unknown as Combatant;

    expect(boostsFor(sheet, [holder], { actor: freshActor, kind: 'attack' })).toHaveLength(1);
    expect(boostsFor(sheet, [holder], { actor: spentActor, kind: 'attack' })).toEqual([]);
  });
});

describe('#14: save_succeeded and effect classification and runtime', () => {
  it('classifies save_succeeded as runs for supported verbs and reminds for ask_after/ask_before or unsupported verbs', () => {
    expect(CLAUSE_SUPPORT.when.save_succeeded.status).toBe('runs');

    const basic = clauseSchema.parse({ when: 'save_succeeded', do: [{ kind: 'temp_hp', amount: 3 }] });
    expect(classifyClause(basic)).toEqual({ status: 'runs', reasons: [] });

    const withRollAndSpell = clauseSchema.parse({
      when: 'save_succeeded',
      if: { spell: { school: 'evocation', level_min: 1 }, roll: { margin_at_least: 5 } },
      do: [{ kind: 'move_ft', amount: 10 }],
      uses: 'once_per_turn',
    });
    expect(classifyClause(withRollAndSpell)).toEqual({ status: 'runs', reasons: [] });

    const askAfter = clauseSchema.parse({
      when: 'save_succeeded',
      do: [{ kind: 'temp_hp', amount: 3 }],
      decide: 'ask_after',
    });
    expect(classifyClause(askAfter)).toMatchObject({
      status: 'reminds',
      reasons: expect.arrayContaining([ASK_AT_AUTO_HOOK_REASON]),
    });

    const askBefore = clauseSchema.parse({
      when: 'save_succeeded',
      do: [{ kind: 'temp_hp', amount: 3 }],
      decide: 'ask_before',
    });
    expect(classifyClause(askBefore)).toMatchObject({
      status: 'reminds',
      reasons: expect.arrayContaining([ASK_AT_AUTO_HOOK_REASON]),
    });

    const unsupportedVerb = clauseSchema.parse({
      when: 'save_succeeded',
      do: [{ kind: 'extra_damage', dice: '1d6' }],
    });
    expect(classifyClause(unsupportedVerb).status).toBe('reminds');
  });

  it('handles save_succeeded cleanly for spell saves and absent/empty non-spell saves', () => {
    const pcId = makeSorcerer();
    const sheet = combatSheet(db, pcId);
    const actor = { id: 1, name: 'Sera', x: 1, y: 1, hp_current: 10, hp_max: 10, conditions: [], flags: {} } as unknown as Combatant;
    const target = { id: 2, name: 'Goblin', x: 2, y: 1, hp_current: 10, hp_max: 10, conditions: [], flags: {} } as unknown as Combatant;

    const anySaveFeature = {
      name: 'Unfazed',
      mechanics: { homebrew_id: 50 },
      clauses: clausesSchema.parse([{ when: 'save_succeeded', do: [{ kind: 'temp_hp', amount: 3 }] }]),
    };
    const spellOnlyFeature = {
      name: 'Evocation Echo',
      mechanics: { homebrew_id: 51 },
      clauses: clausesSchema.parse([
        { when: 'save_succeeded', if: { spell: { school: 'evocation', level_min: 1 } }, do: [{ kind: 'temp_hp', amount: 4 }] },
      ]),
    };

    const anyHandler = compileHomebrew(anySaveFeature, sheet)!;
    const spellHandler = compileHomebrew(spellOnlyFeature, sheet)!;

    // Matching spell save fires both.
    const spellAsk: SaveSucceededAsk = {
      sheet,
      actor,
      target,
      feature: spellOnlyFeature,
      missed: false,
      spell: { name: 'Fireball', school: 'evocation', level: 3, slot_level: 3, damage_type: 'fire', attack_roll: false, concentration: false, range_ft: 150, classes: [] },
      roll: { natural: 18, total: 19, dc: 14, success: true },
    };
    expect(anyHandler.onSaveSucceededOutcome!(spellAsk)?.temp_hp_amount).toBe(3);
    expect(spellHandler.onSaveSucceededOutcome!(spellAsk)?.temp_hp_amount).toBe(4);

    // Absent or empty spell (non-spell save): does not crash; un-narrowed fires, spell-narrowed skips.
    const emptySpellAsk = {
      sheet,
      actor,
      target,
      feature: anySaveFeature,
      missed: false,
      spell: { name: '', school: '', level: 0 },
      roll: { natural: 15, total: 16, dc: 14, success: true },
    } as unknown as SaveSucceededAsk;
    expect(anyHandler.onSaveSucceededOutcome!(emptySpellAsk)?.temp_hp_amount).toBe(3);
    expect(spellHandler.onSaveSucceededOutcome!(emptySpellAsk)).toBeNull();

    const missingSpellAsk = {
      sheet,
      actor,
      target,
      feature: anySaveFeature,
      missed: false,
      spell: undefined,
      roll: { natural: 15, total: 16, dc: 14, success: true },
    } as unknown as SaveSucceededAsk;
    expect(anyHandler.onSaveSucceededOutcome!(missingSpellAsk)?.temp_hp_amount).toBe(3);
    expect(spellHandler.onSaveSucceededOutcome!(missingSpellAsk)).toBeNull();
  });

  it('classifies effect honestly by hook and rejects duplicate effects without silently overwriting', () => {
    const singleAction = clauseSchema.parse({
      when: 'action',
      do: [{ kind: 'effect', economy: 'action', effect: { kind: 'auto', damage: { dice: '1d6', type: 'force' } } }],
    });
    expect(classifyClause(singleAction)).toEqual({ status: 'runs', reasons: [] });

    // Non-action hooks cannot execute action_effect in applyOutcome yet, so they classify as reminds.
    for (const when of ['turn_start', 'turn_end', 'damage_taken', 'save_succeeded', 'kill', 'hit'] as const) {
      const clause = clauseSchema.parse({
        when,
        do: [{ kind: 'effect', economy: 'free', effect: { kind: 'auto', damage: { dice: '1d6', type: 'force' } } }],
      });
      const result = classifyClause(clause);
      expect(result.status).toBe('reminds');
      expect(result.reasons.join(' ')).toContain(when);
    }

    // Duplicate effects in one action clause remind instead of silently dropping the first.
    const doubleEffect = clauseSchema.parse({
      when: 'action',
      do: [
        { kind: 'effect', economy: 'action', effect: { kind: 'auto', damage: { dice: '1d6', type: 'fire' } } },
        { kind: 'effect', economy: 'action', effect: { kind: 'auto', damage: { dice: '1d6', type: 'cold' } } },
      ],
    });
    expect(classifyClause(doubleEffect).status).toBe('reminds');

    const pcId = makeFighter();
    const sheet = combatSheet(db, pcId);
    const actor = { id: 1, name: 'Bram', hp_current: 12, hp_max: 12, conditions: [], flags: {} } as unknown as Combatant;
    const feature = { name: 'Twin Flame', mechanics: { homebrew_id: 95 }, clauses: [doubleEffect] };
    const handler = compileHomebrew(feature, sheet)!;
    const outcome = handler.resolve!({
      sheet,
      actor,
      feature,
      target: null,
      combatants: [actor],
      round: 1,
      action_id: 'homebrew_95_0',
    });
    expect(outcome.action_effect?.effect.damage?.type).toBe('fire');
    expect(outcome.notes?.join(' ')).toMatch(/at most one spell-shaped effect/i);

    // Reaction economy on an effect action preserves kind: 'reaction' on FeatureAction.
    const reactionFeature = {
      name: 'Snap Ward',
      mechanics: { homebrew_id: 96 },
      clauses: clausesSchema.parse([
        { when: 'action', do: [{ kind: 'effect', economy: 'reaction', effect: { kind: 'utility' } }] },
      ]),
    };
    const reactionHandler = compileHomebrew(reactionFeature, sheet)!;
    const offered = reactionHandler.action!(sheet);
    expect(Array.isArray(offered) ? offered[0]?.kind : offered?.kind).toBe('reaction');
  });
});
