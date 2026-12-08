// Unit tests for A2b-1 Package 1 (a2b1-core-dice): extradimensional containers, calendar recharge,
// player-rolled daily recharges, mid-fight condition routing, unified passive scores, contest
// conditions, raw-expr tool proficiency, Blinded/Deafened sense auto-fail, and item condition immunities.
import { Client, InMemoryTransport } from '@modelcontextprotocol/client';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { openDb, type Db } from '../src/db/connection.js';
import { createGameServer } from '../src/mcp/server.js';
import { advanceTime, nowState, setCalendar } from '../src/core/calendar.js';
import { createCampaign, getCharacterSheet } from '../src/core/campaign.js';
import {
  addItem,
  createCharacter,
  createCompanion,
  equipItem,
  grantFeature,
  passiveScore,
  rechargeDailyItems,
  rest,
  setCondition,
  setExhaustion,
  type CreateCharacterInput,
} from '../src/core/character.js';
import { setOverrides } from '../src/core/overrides.js';
import {
  advanceTimeWithPlayerRolls,
  openPendingRolls,
  rechargeDailyItemsWithPlayerRolls,
  resolvePendingRoll,
  restWithPlayerRolls,
  setCalendarWithPlayerRolls,
} from '../src/core/rolls.js';
import { updateSettings } from '../src/core/settings.js';
import { autoFailSenseBy } from '../src/combat/conditions.js';
import { startEncounter, undoLastCombatAction } from '../src/combat/engine.js';
import { combatSheet } from '../src/combat/sheet.js';
import { getBattleState } from '../src/combat/state.js';
import { containerSpec } from '../src/srd/lookup.js';
import { replyData, replyText } from './helpers/reply.js';

let db: Db;
let campaignId: number;
const realRandom = Math.random;

beforeEach(() => {
  db = openDb(':memory:');
  campaignId = createCampaign(db, { name: 'A2b1 Core Dice', story_shape: 'sandbox' }).campaign_id;
});

afterEach(() => {
  Math.random = realRandom;
});

function fixRolls(value: number): void {
  Math.random = () => value;
}

async function connect(): Promise<{ client: Client; done: () => Promise<void> }> {
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: 'test', version: '0.0.0' });
  await Promise.all([createGameServer(db).connect(serverTransport), client.connect(clientTransport)]);
  return { client, done: () => client.close() };
}

async function call<T = Record<string, unknown>>(client: Client, name: string, args: Record<string, unknown>): Promise<T> {
  const result = await client.callTool({ name, arguments: args });
  if (result.isError) throw new Error(replyText(result));
  return replyData<T>(result);
}

function makeChar(overrides: Partial<CreateCharacterInput> = {}) {
  return createCharacter(db, {
    campaign_id: campaignId,
    name: 'Aldric',
    species: 'Human',
    class: 'Fighter',
    background: 'Soldier',
    ability_method: 'standard_array',
    abilities: { str: 15, dex: 14, con: 13, int: 12, wis: 10, cha: 8 },
    ability_bonuses: { str: 2, con: 1 },
    skill_choices: ['athletics', 'perception', 'insight'],
    ...overrides,
  });
}

describe('#5 Extradimensional containers', () => {
  it('marks Portable Hole, Efficient Quiver, Bag of Holding, and Handy Haversack as weightless_contents', () => {
    expect(containerSpec('Portable Hole')).toMatchObject({ weightless_contents: true });
    expect(containerSpec('Efficient Quiver')).toMatchObject({ weightless_contents: true });
    expect(containerSpec('Bag of Holding')).toMatchObject({ capacity_lb: 500, weightless_contents: true });
    expect(containerSpec('Handy Haversack')).toMatchObject({ capacity_lb: 500, weightless_contents: true });
  });

  it('does not add contents weight inside a Portable Hole or Efficient Quiver to carried_lb', () => {
    makeChar();
    addItem(db, { campaign_id: campaignId, name: 'Portable Hole', weight_lb: 0 });
    addItem(db, { campaign_id: campaignId, name: 'Efficient Quiver', weight_lb: 2 });
    const baseLoad = getCharacterSheet(db, campaignId)!.carried_lb;

    addItem(db, { campaign_id: campaignId, name: 'Anvil', weight_lb: 200, into: 'Portable Hole' });
    addItem(db, { campaign_id: campaignId, name: 'Javelin', qty: 10, weight_lb: 2, into: 'Efficient Quiver' });
    expect(getCharacterSheet(db, campaignId)!.carried_lb).toBe(baseLoad);
  });
});

describe('#10 setCalendar dawn/dusk recharge', () => {
  function addDawnAndDuskWands() {
    addItem(db, {
      campaign_id: campaignId,
      name: 'Dawn Wand',
      magic: { rarity: 'uncommon', attunement: false, charges: { current: 1, max: 7, recharge: 'dawn', dice: '1d6+1' } },
    });
    addItem(db, {
      campaign_id: campaignId,
      name: 'Dusk Rod',
      magic: { rarity: 'uncommon', attunement: false, charges: { current: 0, max: 5, recharge: 'dusk', dice: '1d4+1' } },
    });
  }

  function chargesOf(name: string): number {
    const inv = getCharacterSheet(db, campaignId)!.inventory as Array<{ name: string; magic?: { charges?: { current: number } } }>;
    return inv.find((i) => i.name === name)!.magic!.charges!.current;
  }

  it('does not recharge when initializing an uninitialized calendar for the first time', () => {
    makeChar();
    addDawnAndDuskWands();
    const res = setCalendar(db, campaignId, { year: 1492, month: 3, day: 10, hour: 12 });
    expect(res.recharged).toBeUndefined();
    expect(chargesOf('Dawn Wand')).toBe(1);
    expect(chargesOf('Dusk Rod')).toBe(0);
  });

  it('recharges dawn and dusk items when moving an initialized calendar forward across those marks', () => {
    makeChar();
    addDawnAndDuskWands();
    setCalendar(db, campaignId, { year: 1492, month: 3, day: 10, hour: 5 });
    fixRolls(0.5); // deterministic die rolls

    const morning = setCalendar(db, campaignId, { hour: 8 });
    expect(chargesOf('Dawn Wand')).toBeGreaterThan(1);
    expect(chargesOf('Dusk Rod')).toBe(0);
    expect(morning.recharged?.join(' ')).toContain('Dawn Wand');

    const night = setCalendar(db, campaignId, { hour: 20 });
    expect(chargesOf('Dusk Rod')).toBeGreaterThan(0);
    expect(night.recharged?.join(' ')).toContain('Dusk Rod');
  });

  it('does not recharge when moving the calendar backward', () => {
    makeChar();
    addDawnAndDuskWands();
    setCalendar(db, campaignId, { year: 1492, month: 3, day: 10, hour: 20 });

    const back = setCalendar(db, campaignId, { hour: 4 });
    expect(back.recharged).toBeUndefined();
    expect(chargesOf('Dawn Wand')).toBe(1);
    expect(chargesOf('Dusk Rod')).toBe(0);
  });
});

describe('#9 Dawn/dusk recharge dice routed through player roll source', () => {
  function addPcWand() {
    addItem(db, {
      campaign_id: campaignId,
      name: 'Sunblade Wand',
      magic: { rarity: 'uncommon', attunement: false, charges: { current: 1, max: 7, recharge: 'dawn', dice: '1d6+1' } },
    });
  }

  function pcWandCharges(): number {
    const inv = getCharacterSheet(db, campaignId)!.inventory as Array<{ name: string; magic?: { charges?: { current: number } } }>;
    return inv.find((i) => i.name === 'Sunblade Wand')!.magic!.charges!.current;
  }

  it('routes PC dawn recharge dice through pending player rolls under player_rolls all', async () => {
    makeChar();
    addPcWand();
    setCalendar(db, campaignId, { year: 1492, month: 1, day: 1, hour: 5 });
    updateSettings(db, campaignId, { roll_mode: 'player', player_rolls: 'all', cheat_mode: true });

    const pending = advanceTimeWithPlayerRolls(db, campaignId, { hours: 3 });
    const cards = openPendingRolls(db, campaignId);
    expect(cards).toHaveLength(1);
    expect(cards[0]).toMatchObject({ expr: '1d6+1', purpose: 'Sunblade Wand recharges at dawn' });
    resolvePendingRoll(db, cards[0]!.id, { dice: [4] }); // 4 + 1 = 5

    const moved = await pending;
    expect(pcWandCharges()).toBe(6); // 1 + 5
    expect(moved.recharged?.join(' ')).toContain('Sunblade Wand regains 5 (6/7)');
    expect(openPendingRolls(db, campaignId)).toEqual([]);
  });

  it('routes setCalendarWithPlayerRolls and rechargeDailyItemsWithPlayerRolls through pending player rolls', async () => {
    makeChar();
    addPcWand();
    setCalendar(db, campaignId, { year: 1492, month: 1, day: 1, hour: 5 });
    updateSettings(db, campaignId, { roll_mode: 'player', player_rolls: 'all', cheat_mode: true });

    const pendingSet = setCalendarWithPlayerRolls(db, campaignId, { hour: 8 });
    const cards = openPendingRolls(db, campaignId);
    expect(cards).toHaveLength(1);
    resolvePendingRoll(db, cards[0]!.id, { dice: [2] }); // 2 + 1 = 3
    const setRes = await pendingSet;
    expect(pcWandCharges()).toBe(4);
    expect(setRes.recharged?.join(' ')).toContain('regains 3 (4/7)');

    const before = nowState(db, campaignId);
    const tomorrow = { ...before, day: before.day + 1 };
    const pendingDirect = rechargeDailyItemsWithPlayerRolls(db, campaignId, before, tomorrow);
    const directCards = openPendingRolls(db, campaignId);
    expect(directCards).toHaveLength(1);
    resolvePendingRoll(db, directCards[0]!.id, { dice: [1] }); // 1 + 1 = 2
    const lines = await pendingDirect;
    expect(pcWandCharges()).toBe(6);
    expect(lines.join(' ')).toContain('regains 2 (6/7)');
  });

  it('routes PC dawn recharge dice during restWithPlayerRolls across dawn without duplicate events', async () => {
    makeChar();
    addPcWand();
    setCalendar(db, campaignId, { year: 1492, month: 1, day: 1, hour: 23 });
    updateSettings(db, campaignId, { roll_mode: 'player', player_rolls: 'all', cheat_mode: true });

    const pending = restWithPlayerRolls(db, { campaign_id: campaignId, kind: 'long' });
    const cards = openPendingRolls(db, campaignId);
    expect(cards).toHaveLength(1);
    expect(cards[0]).toMatchObject({ expr: '1d6+1', purpose: 'Sunblade Wand recharges at dawn' });
    resolvePendingRoll(db, cards[0]!.id, { dice: [3] }); // 3 + 1 = 4

    const rested = await pending;
    expect(pcWandCharges()).toBe(5);
    expect(rested.now?.recharged?.join(' ')).toContain('Sunblade Wand regains 4 (5/7)');
    const restEvents = db.prepare("SELECT id FROM event WHERE campaign_id = ? AND kind = 'rest'").all(campaignId);
    expect(restEvents).toHaveLength(1);
  });

  it('rolls companion recharge dice on the server and respects player_rolls d20_only', async () => {
    makeChar();
    const { companion } = createCompanion(db, { campaign_id: campaignId, name: 'Mira', source: { creature: 'Scout' } });
    addItem(db, {
      campaign_id: campaignId,
      character_id: companion!.id,
      name: 'Companion Wand',
      magic: { rarity: 'uncommon', attunement: false, charges: { current: 1, max: 7, recharge: 'dawn', dice: '1d6+1' } },
    });
    setCalendar(db, campaignId, { year: 1492, month: 1, day: 1, hour: 5 });
    updateSettings(db, campaignId, { roll_mode: 'player', player_rolls: 'all' });
    fixRolls(0.5);

    const moved = await advanceTimeWithPlayerRolls(db, campaignId, { hours: 3 });
    expect(openPendingRolls(db, campaignId)).toEqual([]);
    expect(moved.recharged?.join(' ')).toContain('Companion Wand');

    // Synchronous rechargeDailyItems remains intact and backwards compatible.
    addPcWand();
    const before = nowState(db, campaignId);
    const nextDay = { ...before, day: before.day + 1 };
    const syncLines = rechargeDailyItems(db, campaignId, before, nextDay);
    expect(syncLines.join(' ')).toContain('Sunblade Wand');
  });
});

describe('#17 condition{set} by character_id mid-fight routes through setCombatCondition', () => {
  it('supports duration_rounds, combat log, undo snapshot, and clearing active condition effects', async () => {
    const pc = makeChar().character!;
    updateSettings(db, campaignId, { player_rolls: 'none' });
    await startEncounter(db, {
      campaign_id: campaignId,
      seed: 7,
      terrain: 'cave',
      size: 'small',
      enemies: [{ creature: 'Goblin Warrior' }],
    });

    const { client, done } = await connect();
    try {
      const added = await call<{ combatant_id: number; conditions: string[] }>(client, 'condition', {
        campaign_id: campaignId,
        op: 'set',
        character_id: pc.id,
        condition: 'prone',
        active: true,
        duration_rounds: 3,
      });
      expect(added.conditions).toContain('prone');

      const stateAfterAdd = getBattleState(db, campaignId, false)!;
      const effect = stateAfterAdd.effects.find((e) => e.active && e.target_id === added.combatant_id && e.name === 'prone');
      expect(effect).toBeTruthy();
      expect(effect!.remaining_rounds).toBe(3);
      expect(getCharacterSheet(db, campaignId)!.conditions).toContain('prone');

      // Clearing by character_id clears both the combatant condition and its active effect row.
      const cleared = await call<{ conditions: string[] }>(client, 'condition', {
        campaign_id: campaignId,
        op: 'set',
        character_id: pc.id,
        condition: 'prone',
        active: false,
      });
      expect(cleared.conditions).not.toContain('prone');
      const stateAfterClear = getBattleState(db, campaignId, false)!;
      const stillActive = stateAfterClear.effects.find((e) => e.active && e.target_id === added.combatant_id && e.name === 'prone');
      expect(stillActive).toBeUndefined();
      expect(getCharacterSheet(db, campaignId)!.conditions).not.toContain('prone');

      // Undo restores the state from before the clear (underSnapshot ran cleanly).
      undoLastCombatAction(db, campaignId);
      const stateAfterUndo = getBattleState(db, campaignId, false)!;
      const pcCombatant = stateAfterUndo.combatants.find((c) => c.id === added.combatant_id)!;
      expect(pcCombatant.conditions).toContain('prone');
    } finally {
      await done();
    }
  });
});

describe('#29 Unified passive Perception/Insight/Investigation', () => {
  it('agrees between getCharacterSheet and passiveCheck across Jack of All Trades, conditions, clauses, exhaustion, and overrides', async () => {
    const bard = createCharacter(db, {
      campaign_id: campaignId,
      name: 'Lyra',
      species: 'Human',
      class: 'Bard',
      background: 'Sage',
      ability_method: 'standard_array',
      abilities: { str: 8, dex: 14, con: 12, int: 13, wis: 10, cha: 15 },
      ability_bonuses: { con: 2, int: 1 },
      versatile_feat: 'Alert',
      skill_choices: ['performance', 'persuasion', 'deception', 'acrobatics'],
      cantrips: ['Light', 'Vicious Mockery'],
      spells: ['Charm Person', 'Healing Word', 'Heroism', 'Sleep'],
    }).character!;
    // Level 2 Bard gains Jack of All Trades (+1 to non-proficient checks).
    db.prepare('UPDATE character SET level = 2 WHERE id = ?').run(bard.id);
    grantFeature(db, {
      campaign_id: campaignId,
      character_id: bard.id,
      name: 'Jack of All Trades',
      source: 'homebrew',
      text: 'Add half your Proficiency Bonus to non-proficient ability checks.',
    });

    const { client, done } = await connect();
    try {
      const sheet1 = getCharacterSheet(db, campaignId, bard.id)!;
      const pPerc = await call<{ total: number }>(client, 'roll', {
        campaign_id: campaignId,
        character_id: bard.id,
        purpose: 'Passive Perception',
        skill: 'perception',
        passive: true,
      });
      const pIns = await call<{ total: number }>(client, 'roll', {
        campaign_id: campaignId,
        character_id: bard.id,
        purpose: 'Passive Insight',
        skill: 'insight',
        passive: true,
      });
      const pInv = await call<{ total: number }>(client, 'roll', {
        campaign_id: campaignId,
        character_id: bard.id,
        purpose: 'Passive Investigation',
        skill: 'investigation',
        passive: true,
      });
      // WIS 10 (+0) + JoAT (+1) = 11; INT 14 (+2) + JoAT (+1) = 13.
      expect(sheet1.passive_perception).toBe(11);
      expect(pPerc.total).toBe(sheet1.passive_perception);
      expect(sheet1.passive_insight).toBe(11);
      expect(pIns.total).toBe(sheet1.passive_insight);
      expect(sheet1.passive_investigation).toBe(13);
      expect(pInv.total).toBe(sheet1.passive_investigation);

      // Exhaustion does not reduce passive scores on either path.
      setExhaustion(db, { campaign_id: campaignId, character_id: bard.id, level: 2 });
      expect(getCharacterSheet(db, campaignId, bard.id)!.passive_perception).toBe(11);
      expect(passiveScore(db, campaignId, bard.id, { skill: 'perception' }).total).toBe(11);

      // Poisoned applies -5 to both sheet and passiveCheck.
      setCondition(db, { campaign_id: campaignId, character_id: bard.id, condition: 'poisoned', active: true });
      const sheetPoisoned = getCharacterSheet(db, campaignId, bard.id)!;
      const pPoisoned = await call<{ total: number; advantage: string }>(client, 'roll', {
        campaign_id: campaignId,
        character_id: bard.id,
        purpose: 'Passive Perception',
        skill: 'perception',
        passive: true,
      });
      expect(sheetPoisoned.passive_perception).toBe(6);
      expect(pPoisoned.total).toBe(6);
      expect(pPoisoned.advantage).toBe('disadvantage');

      // Hand-set passive_perception override is honored by both getCharacterSheet and passiveCheck.
      setOverrides(db, bard.id, { passive_perception: 19 });
      expect(getCharacterSheet(db, campaignId, bard.id)!.passive_perception).toBe(19);
      const pOver = await call<{ total: number }>(client, 'roll', {
        campaign_id: campaignId,
        character_id: bard.id,
        purpose: 'Passive Perception',
        skill: 'perception',
        passive: true,
      });
      expect(pOver.total).toBe(19);

      const pOverAdv = await call<{ total: number }>(client, 'roll', {
        campaign_id: campaignId,
        character_id: bard.id,
        purpose: 'Passive Perception',
        skill: 'perception',
        passive: true,
        advantage: 'advantage',
      });
      expect(pOverAdv.total).toBe(24);
    } finally {
      await done();
    }
  });
});

describe('#31 Contests respect opponent conditions, auto-fail, and reroll_ones', () => {
  it('applies poisoned disadvantage, paralyzed auto-fail, sight auto-fail, and Halfling Luck to opponent', async () => {
    const pc = makeChar().character!;
    const rival = createCompanion(db, {
      campaign_id: campaignId,
      name: 'Rival',
      source: {
        species: 'Halfling',
        class: 'Fighter',
        background: 'Soldier',
        abilities: { str: 15, dex: 14, con: 13, int: 12, wis: 10, cha: 8 },
        ability_bonuses: { str: 2, con: 1 },
        skill_choices: ['athletics', 'perception'],
      },
    }).companion!;
    updateSettings(db, campaignId, { roll_mode: 'auto' });

    const { client, done } = await connect();
    try {
      // 1. Poisoned opponent rolls with disadvantage and is reported in rules_applied.
      setCondition(db, { campaign_id: campaignId, character_id: rival.id, condition: 'poisoned', active: true });
      const poisonedContest = await call<{
        contest: { opponent: { advantage?: string; total: number } };
        rules_applied?: string[];
      }>(client, 'roll', {
        campaign_id: campaignId,
        character_id: pc.id,
        purpose: 'Grapple contest',
        skill: 'athletics',
        contest: { opponent: { character_id: rival.id, skill: 'athletics' } },
      });
      expect(poisonedContest.contest.opponent.advantage).toBe('disadvantage');
      expect(poisonedContest.rules_applied?.join(' ')).toContain('Rival is poisoned');
      setCondition(db, { campaign_id: campaignId, character_id: rival.id, condition: 'poisoned', active: false });

      // 2. Blinded opponent on a sight check auto-fails and loses the contest.
      setCondition(db, { campaign_id: campaignId, character_id: rival.id, condition: 'blinded', active: true });
      const blindedContest = await call<{
        contest: { winner: string; opponent_auto_fail?: string; opponent: { total: number | null } };
      }>(client, 'roll', {
        campaign_id: campaignId,
        character_id: pc.id,
        purpose: 'Stealth vs Perception',
        skill: 'stealth',
        contest: { opponent: { character_id: rival.id, skill: 'perception', sense: 'sight' } },
      });
      expect(blindedContest.contest.winner).toBe('character');
      expect(blindedContest.contest.opponent.total).toBeNull();
      expect(blindedContest.contest.opponent_auto_fail).toMatch(/blinded/i);
      setCondition(db, { campaign_id: campaignId, character_id: rival.id, condition: 'blinded', active: false });

      // 3. Halfling opponent rerolls natural 1s via reroll_ones.
      // Sequence: PC rolls 1 (0), Rival rolls 1 (0) then Halfling Luck rerolls 18 (0.6).
      const seq = [0, 0, 0.6];
      let idx = 0;
      Math.random = () => seq[idx++] ?? 0.5;
      const luckyContest = await call<{
        contest: { winner: string; opponent: { total: number } };
        rules_applied?: string[];
      }>(client, 'roll', {
        campaign_id: campaignId,
        character_id: pc.id,
        purpose: 'Arm wrestle',
        ability: 'str',
        contest: { opponent: { character_id: rival.id, ability: 'str' } },
      });
      expect(luckyContest.contest.winner).toBe('opponent');
      expect(luckyContest.rules_applied?.join(' ')).toMatch(/Luck.*rerolled/i);
    } finally {
      await done();
    }
  });
});

describe('Audit A — Tool proficiency on raw expr', () => {
  it('applies tool proficiency when tool is passed with raw expr and roll_type is omitted', async () => {
    createCharacter(db, {
      campaign_id: campaignId,
      name: 'Vex',
      species: 'Human',
      class: 'Rogue',
      background: 'Criminal',
      ability_method: 'standard_array',
      abilities: { str: 8, dex: 15, con: 12, int: 13, wis: 14, cha: 10 },
      ability_bonuses: { dex: 2, int: 1 },
      skill_choices: ['stealth', 'perception', 'acrobatics', 'sleight_of_hand', 'investigation'],
      feature_options: { Expertise: ['stealth', 'perception'] },
    });
    updateSettings(db, campaignId, { roll_mode: 'auto' });

    const { client, done } = await connect();
    try {
      // roll_type omitted with raw expr and non-proficient skill -> adds +2 tool proficiency bonus.
      const added = await call<{ expr: string; roll_type: string; rules_applied: string[] }>(client, 'roll', {
        campaign_id: campaignId,
        expr: '1d20+3',
        purpose: 'Arcana lock check',
        roller: 'player',
        tool: "Thieves' Tools",
      });
      expect(added.expr).toBe('1d20+3+2');
      expect(added.roll_type).toBe('check');
      expect(added.rules_applied[0]).toMatch(/Proficient with Thieves' Tools: \+2 added/);

      // roll_type omitted with proficient skill in purpose -> grants Advantage.
      const adv = await call<{ advantage: string; rules_applied: string[] }>(client, 'roll', {
        campaign_id: campaignId,
        expr: '1d20+5',
        purpose: 'Stealth check on the lock',
        roller: 'player',
        tool: "Thieves' Tools",
      });
      expect(adv.advantage).toBe('advantage');
      expect(adv.rules_applied[0]).toMatch(/Advantage/);

      // Explicit non-check roll_type still skips tool proficiency.
      const attackRoll = await call<{ expr: string; rules_applied: string[] }>(client, 'roll', {
        campaign_id: campaignId,
        expr: '1d20+5',
        purpose: 'Attack with lockpick',
        roll_type: 'attack',
        roller: 'player',
        tool: "Thieves' Tools",
      });
      expect(attackRoll.expr).toBe('1d20+5');
      expect(attackRoll.rules_applied[0]).toMatch(/applies to a player check/);
    } finally {
      await done();
    }
  });
});

describe('Audit A — Blinded & Deafened sense auto-fail', () => {
  it('identifies sense auto-fail conditions via autoFailSenseBy', () => {
    expect(autoFailSenseBy(['blinded'], 'sight')).toBe('blinded');
    expect(autoFailSenseBy(['blinded'], 'hearing')).toBeNull();
    expect(autoFailSenseBy(['deafened'], 'hearing')).toBe('deafened');
    expect(autoFailSenseBy(['deafened'], 'sight')).toBeNull();
  });

  it('auto-fails sight checks when Blinded and hearing checks when Deafened (sheet, passive, and raw expr)', async () => {
    makeChar();
    updateSettings(db, campaignId, { roll_mode: 'auto' });
    fixRolls(0.99); // natural 20 if rolled

    const { client, done } = await connect();
    try {
      setCondition(db, { campaign_id: campaignId, condition: 'blinded', active: true });
      const sightCheck = await call<{ total: number | null; outcome: string; auto_fail?: string; rules_applied?: string[] }>(
        client,
        'roll',
        { campaign_id: campaignId, purpose: 'Spot the ambush', skill: 'perception', sense: 'sight', dc: 5 },
      );
      expect(sightCheck.total).toBeNull();
      expect(sightCheck.outcome).toBe('failure');
      expect(sightCheck.auto_fail).toMatch(/blinded.*sight/i);
      expect(sightCheck.rules_applied?.[0]).toMatch(/fails automatically/i);

      // Hearing check while Blinded still succeeds normally.
      const hearingWhileBlinded = await call<{ total: number | null; outcome: string }>(client, 'roll', {
        campaign_id: campaignId,
        purpose: 'Listen at the door',
        skill: 'perception',
        sense: 'hearing',
        dc: 5,
      });
      expect(hearingWhileBlinded.total).not.toBeNull();
      expect(hearingWhileBlinded.outcome).toBe('success');

      // Raw expr sight check while Blinded auto-fails too.
      const rawSight = await call<{ total: number | null; outcome: string; auto_fail?: string }>(client, 'roll', {
        campaign_id: campaignId,
        expr: '1d20+10',
        purpose: 'Read the inscription',
        roller: 'player',
        sense: 'sight',
        dc: 5,
      });
      expect(rawSight.total).toBeNull();
      expect(rawSight.outcome).toBe('failure');
      expect(rawSight.auto_fail).toMatch(/blinded/i);

      // Passive sight check while Blinded auto-fails too.
      const passiveSight = await call<{ total: number | null; outcome: string; auto_fail?: string }>(client, 'roll', {
        campaign_id: campaignId,
        purpose: 'Spot hidden lever',
        skill: 'perception',
        passive: true,
        sense: 'sight',
        dc: 5,
      });
      expect(passiveSight.total).toBeNull();
      expect(passiveSight.outcome).toBe('failure');

      // Deafened auto-fails hearing checks but allows sight checks.
      setCondition(db, { campaign_id: campaignId, condition: 'blinded', active: false });
      setCondition(db, { campaign_id: campaignId, condition: 'deafened', active: true });
      const hearingCheck = await call<{ total: number | null; outcome: string; auto_fail?: string }>(client, 'roll', {
        campaign_id: campaignId,
        purpose: 'Hear approaching footsteps',
        skill: 'perception',
        sense: 'hearing',
        dc: 5,
      });
      expect(hearingCheck.total).toBeNull();
      expect(hearingCheck.outcome).toBe('failure');
      expect(hearingCheck.auto_fail).toMatch(/deafened.*hearing/i);

      const sightWhileDeafened = await call<{ total: number | null; outcome: string }>(client, 'roll', {
        campaign_id: campaignId,
        purpose: 'Spot approaching guards',
        skill: 'perception',
        sense: 'sight',
        dc: 5,
      });
      expect(sightWhileDeafened.total).not.toBeNull();
      expect(sightWhileDeafened.outcome).toBe('success');
    } finally {
      await done();
    }
  });
});

describe('Audit A — Items granting condition immunities', () => {
  it('preserves mechanics.condition_immunities through Zod and enforces it when equipped and attuned', async () => {
    const pc = makeChar().character!;
    const { client, done } = await connect();
    try {
      // Add via MCP inventory tool so ITEM_MAGIC Zod schema runs.
      await call(client, 'inventory', {
        campaign_id: campaignId,
        op: 'add',
        name: 'Crown of Iron Will',
        magic: {
          rarity: 'rare',
          attunement: true,
          mechanics: { condition_immunities: ['Frightened', 'Charmed'] },
        },
      });
      // Not equipped or attuned yet -> no immunity.
      expect(combatSheet(db, pc.id).condition_immunities).toEqual([]);

      // Equipped but not yet attuned -> still no immunity.
      equipItem(db, { campaign_id: campaignId, name: 'Crown of Iron Will', equipped: true });
      expect(combatSheet(db, pc.id).condition_immunities).toEqual([]);

      // Attune on a short rest -> immunity activates and is lowercased.
      rest(db, { campaign_id: campaignId, kind: 'short', attune: ['Crown of Iron Will'], advance_time: false });
      expect(combatSheet(db, pc.id).condition_immunities).toEqual(['frightened', 'charmed']);
      expect(() => setCondition(db, { campaign_id: campaignId, condition: 'frightened', active: true })).toThrow(/immune/i);
      expect(() => setCondition(db, { campaign_id: campaignId, condition: 'charmed', active: true })).toThrow(/immune/i);

      // Non-attunement item activates immediately when equipped.
      await call(client, 'inventory', {
        campaign_id: campaignId,
        op: 'add',
        name: 'Periapt of Steady Nerves',
        equipped: true,
        magic: {
          rarity: 'uncommon',
          attunement: false,
          mechanics: { condition_immunities: ['Poisoned'] },
        },
      });
      expect(combatSheet(db, pc.id).condition_immunities).toContain('poisoned');
      expect(() => setCondition(db, { campaign_id: campaignId, condition: 'poisoned', active: true })).toThrow(/immune/i);
    } finally {
      await done();
    }
  });
});
