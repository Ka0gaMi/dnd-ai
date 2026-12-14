// A2b-2 Package 2: hit-time class features as the SRD words them, and the opportunity attacks the engine recognises.
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createCampaign, getCharacterSheet, type CharacterSummary } from '../src/core/campaign.js';
import {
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
import { advanceTurn, attack, moveToken, startEncounter, undoLastCombatAction, useAction } from '../src/combat/engine.js';
import { FEATURES } from '../src/combat/features.js';
import type { BattleMap } from '../src/combat/map.js';
import { getBattleState, listCombatants, saveCombatant, type Combatant } from '../src/combat/state.js';
import { XP_THRESHOLDS, type Ability } from '../src/core/rules.js';
import { classLevelRow, findClass, findSpecies, skillChoiceGroups, spellsForClass } from '../src/srd/lookup.js';
import { openDb, type Db } from '../src/db/connection.js';

let db: Db;
let campaignId: number;
const realRandom = Math.random;
const hit = { total: 30, natural: 12 };
const miss = { total: 2, natural: 2 };
const crit = { total: 30, natural: 20 };
/** Stubs for the dice engine, which reads Math.random its own way: these roll a d20 of 20 and of 4. */
const HIGH = (): number => 0.2;
const LOW = (): number => 0.45;

// --- building a character -----------------------------------------------------

interface Options {
  subclass_choice?: unknown;
  ability_score_improvement?: unknown;
  feature_choices?: Array<{ feature: string; choose: number; from: string[] }>;
  spellcasting?: { cantrips_to_add: number; spells_to_add: number; cantrip_options: string[]; spell_options: Record<string, string[]> };
}

const sheetOf = (id: number): CharacterSummary => getCharacterSheet(db, campaignId, id)!;

function spreadIncrease(abilities: Record<string, { score: number }>): Partial<Record<Ability, number>> {
  const order = (Object.keys(abilities) as Ability[])
    .filter((a) => abilities[a]!.score < 20)
    .sort((a, b) => abilities[a]!.score - abilities[b]!.score);
  return { [order[0]!]: 1, [order[1]!]: 1 };
}

function climbTo(characterId: number, level: number, subclass: string, picks: Record<string, string[]> = {}): void {
  const owed = XP_THRESHOLDS[level - 1]! - sheetOf(characterId).xp;
  if (owed > 0) awardXp(db, { campaign_id: campaignId, character_id: characterId, amount: owed });
  while (sheetOf(characterId).level < level) {
    const options = levelUpOptions(db, campaignId, characterId) as Options;
    const character = sheetOf(characterId);
    const choices: LevelUpChoices = { hp: 'average' };
    if (options.subclass_choice) choices.subclass = subclass;
    if (options.ability_score_improvement) {
      choices.ability_increases = spreadIncrease(character.abilities as Record<string, { score: number }>);
    }
    if (options.feature_choices) {
      // The picks are a wish list: what is still on offer comes first, and the rest is filled from the top.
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
      choices.cantrips = options.spellcasting.cantrip_options
        .filter((name) => !spells.cantrips.includes(name))
        .slice(0, options.spellcasting.cantrips_to_add);
      choices.spells = pool.filter((name) => !spells.known.includes(name)).slice(0, options.spellcasting.spells_to_add);
    }
    levelUp(db, { campaign_id: campaignId, character_id: characterId, choices });
  }
}

const ABILITIES = { str: 15, dex: 14, con: 13, int: 8, wis: 12, cha: 10 };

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

const arm = (id: number, ...items: string[]): void => {
  db.prepare('UPDATE character SET inventory_json = ? WHERE id = ?').run(
    JSON.stringify(items.map((name) => ({ name, qty: 1, equipped: true }))),
    id,
  );
};

function hero(
  cls: string,
  level: number,
  options: { subclass?: string; abilities?: Partial<typeof ABILITIES>; gear?: string[]; picks?: Record<string, string[]>; name?: string } = {},
): number {
  const data = findClass(cls);
  const casting = data.spellcasting ? classLevelRow(data.index, 1).spellcasting : undefined;
  const id = createCharacter(db, {
    campaign_id: campaignId,
    species: 'Human',
    background: 'Soldier',
    ability_method: 'manual',
    abilities: { ...ABILITIES, ...options.abilities },
    ability_bonuses: { str: 2, con: 1 },
    skill_choices: skillPicks(cls),
    cantrips: spellsForClass(data.index, 0).slice(0, casting?.cantrips_known ?? 0),
    spells: spellsForClass(data.index, 1).slice(0, casting?.prepared_spells ?? 0),
    class: cls,
    name: options.name ?? cls,
  } as CreateCharacterInput).character!.id;
  if (level > 1) climbTo(id, level, options.subclass ?? '', options.picks);
  arm(id, ...(options.gear ?? ['Longsword']));
  return id;
}

function grantHomebrew(characterId: number, name: string, clauses: ClauseInput[]): number {
  const parsed = clausesSchema.parse(clauses);
  const entry = saveHomebrew(db, { campaign_id: campaignId, kind: 'feature', name, schema: { name, text: name, clauses: parsed } });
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

// --- the battlefield ----------------------------------------------------------

const plainMap = (rows: string[]): BattleMap => ({ w: rows[0]!.length, h: rows.length, rows, features: [] });

function setMap(map: BattleMap): void {
  db.prepare('UPDATE encounter SET map_json = ? WHERE id = ?').run(JSON.stringify(map), getBattleState(db, campaignId)!.encounter.id);
}

/** The first PC at (3,5) with the goblin beside it at (4,5); anyone else along row 8. */
async function ambush(extraParty: number[] = []): Promise<void> {
  await startEncounter(db, {
    campaign_id: campaignId,
    ...(extraParty.length ? { extra_party: extraParty } : {}),
    seed: 7,
    terrain: 'road',
    size: 'small',
    enemies: [{ creature: 'Goblin Warrior', count: 1 }],
  });
  setMap(plainMap(Array.from({ length: 14 }, () => '.'.repeat(30))));
  const first = pc().id;
  let x = 3;
  for (const c of combatants()) {
    if (c.id === first) place(c.id, 3, 5);
    else if (c.team === 'enemy') place(c.id, 4, 5);
    else place(c.id, x++, 8);
  }
  db.prepare("UPDATE combatant SET hp_max = 200, hp_current = 200 WHERE team = 'enemy'").run();
}

const place = (id: number, x: number, y: number): void => {
  db.prepare('UPDATE combatant SET x = ?, y = ? WHERE id = ?').run(x, y, id);
};

const combatants = (): Combatant[] => listCombatants(db, getBattleState(db, campaignId)!.encounter.id);
const pc = (): Combatant => combatants().find((c) => c.kind === 'pc')!;
const foe = (): Combatant => combatants().find((c) => c.team === 'enemy')!;
const byId = (id: number): Combatant => combatants().find((c) => c.id === id)!;

const startTurn = (id: number): void => {
  const state = getBattleState(db, campaignId)!;
  db.prepare('UPDATE combatant SET action_used = 0, bonus_used = 0, reaction_used = 0, movement_left = speed WHERE id = ?').run(id);
  db.prepare('UPDATE encounter SET turn_index = ? WHERE id = ?').run(
    state.combatants.findIndex((c) => c.id === id),
    state.encounter.id,
  );
};

/** Advances the real turn order until it is this combatant's turn, so every turn edge runs. */
async function turnOf(id: number): Promise<void> {
  await advanceTurn(db, campaignId);
  while (getBattleState(db, campaignId)!.active!.id !== id) await advanceTurn(db, campaignId);
}

const swing = (attacker: number, target: number, action: string, extra: Record<string, unknown> = {}) =>
  attack(db, { campaign_id: campaignId, attacker_id: attacker, target_id: target, action_name: action, roll: hit, ...extra });

/** An out-of-turn swing whose reason names an opportunity attack. */
const reactSwing = (attacker: number, target: number, action: string, extra: Record<string, unknown> = {}) =>
  swing(attacker, target, action, { out_of_turn: true, reason: 'opportunity attack', ...extra });

const use = (actor: number, action: string, extra: Record<string, unknown> = {}) =>
  useAction(db, { campaign_id: campaignId, actor_id: actor, action_name: action, ...extra });

const move = (id: number, to: { x: number; y: number }, extra: Record<string, unknown> = {}) =>
  moveToken(db, { campaign_id: campaignId, combatant_id: id, to, ...extra });

const freshAction = (id: number): void => {
  db.prepare('UPDATE combatant SET action_used = 0 WHERE id = ?').run(id);
};

const setFlags = (id: number, flags: Record<string, unknown>): void => {
  const one = byId(id);
  one.flags = { ...one.flags, ...flags };
  saveCombatant(db, one);
};

const logCount = (): number =>
  (db.prepare('SELECT COUNT(*) AS n FROM combat_log WHERE encounter_id = ?').get(getBattleState(db, campaignId)!.encounter.id) as { n: number }).n;

type Logged = { log: Array<{ kind: string; text: string; payload: Record<string, unknown> }> };
const attackEntry = (result: unknown) => (result as Logged).log.find((e) => e.kind === 'attack')!;
const applied = (result: unknown, feature: string): Array<Record<string, unknown>> =>
  ((result as { features?: Array<Record<string, unknown>> }).features ?? []).filter((f) => f.feature === feature);

beforeEach(() => {
  db = openDb(':memory:');
  campaignId = createCampaign(db, { name: 'A2b2', story_shape: 'sandbox', settings: { player_rolls: 'none' } }).campaign_id;
  Math.random = () => 0.5;
});

afterEach(() => {
  Math.random = realRandom;
});

// --- the seam: opportunity attacks --------------------------------------------

describe('Opportunity attacks the engine recognises', () => {
  it('records the creature a move pauses for, and logs its out-of-turn attack on the mover as an opportunity attack', async () => {
    hero('fighter', 1);
    await ambush();
    startTurn(pc().id);
    const held = move(pc().id, { x: 0, y: 5 });
    expect(held.paused_for_reactions?.map((p) => p.id)).toEqual([foe().id]);
    expect(foe().flags.opportunity_against).toEqual([pc().id]);
    const struck = await reactSwing(foe().id, pc().id, 'Scimitar');
    expect(attackEntry(struck).payload.opportunity_attack).toBe(true);
    expect((struck as { opportunity_attack?: boolean }).opportunity_attack).toBe(true);
    expect(foe().flags.opportunity_against).toBeUndefined();
  });

  it('forgets the record when the mover moves on', async () => {
    hero('fighter', 1);
    await ambush();
    startTurn(pc().id);
    move(pc().id, { x: 0, y: 5 });
    expect(foe().flags.opportunity_against).toEqual([pc().id]);
    move(pc().id, { x: 0, y: 5 }, { waive_reactions: true });
    expect(foe().flags.opportunity_against).toBeUndefined();
    const late = await swing(foe().id, pc().id, 'Scimitar', { out_of_turn: true, reason: 'opportunity attack', roll: miss }).catch(
      (err: Error) => err,
    );
    // Out of reach now: whatever it is, it is not an opportunity attack the engine counted.
    expect(late).toBeInstanceOf(Error);
  });

  it('forgets the record at the next turn boundary', async () => {
    hero('fighter', 1);
    await ambush();
    startTurn(pc().id);
    move(pc().id, { x: 0, y: 5 });
    expect(foe().flags.opportunity_against).toEqual([pc().id]);
    await advanceTurn(db, campaignId);
    expect(foe().flags.opportunity_against).toBeUndefined();
  });

  it('leaves an out-of-turn attack with no record exactly as it was', async () => {
    hero('fighter', 1);
    await ambush();
    startTurn(pc().id);
    const struck = await reactSwing(foe().id, pc().id, 'Scimitar');
    expect(attackEntry(struck).payload.opportunity_attack).toBeUndefined();
    expect(attackEntry(struck).payload.out_of_turn).toBe(true);
  });

  it('does not pause for a creature that cannot make opportunity attacks, and refuses its one at no cost', async () => {
    hero('fighter', 1);
    await ambush();
    startTurn(pc().id);
    setFlags(foe().id, { no_opportunity_attacks: { feature: 'Open Hand Technique (Addle)', until_start_of: foe().id } });
    const before = logCount();
    await expect(reactSwing(foe().id, pc().id, 'Scimitar')).rejects.toThrow(/cannot make Opportunity Attacks[^]*move_token/);
    expect(foe().reaction_used).toBe(false);
    expect(logCount()).toBe(before);
    // A reaction that is not an opportunity attack is not refused.
    const other = await swing(foe().id, pc().id, 'Scimitar', { out_of_turn: true, reason: 'readied attack', roll: miss });
    expect(other.hit).toBe(false);
    db.prepare('UPDATE combatant SET reaction_used = 0').run();
    const walked = move(pc().id, { x: 0, y: 5 });
    expect(walked.paused_for_reactions).toBeUndefined();
    expect(walked.reached_target).toBe(true);
    expect(foe().flags.opportunity_against).toBeUndefined();
  });

  it('refuses a barred creature’s out-of-turn attack on the mover it was recorded against, whatever the reason says', async () => {
    const moverId = hero('fighter', 1, { name: 'Mover' });
    const rivalId = hero('fighter', 1, { name: 'Rival' });
    const allyId = hero('fighter', 1, { name: 'Ally' });
    await ambush([moverId, rivalId, allyId]);
    const rival = combatants().find((c) => c.character_id === rivalId)!.id;
    const ally = combatants().find((c) => c.character_id === allyId)!.id;
    const mover = combatants().find((c) => c.character_id === moverId)!.id;
    db.prepare("UPDATE combatant SET team = 'enemy' WHERE id = ?").run(rival);
    place(mover, 3, 5);
    place(foe().id, 4, 5);
    place(rival, 4, 6);
    place(ally, 5, 5);
    startTurn(mover);
    setFlags(foe().id, { no_opportunity_attacks: { feature: 'Open Hand Technique (Addle)', until_start_of: foe().id } });
    const held = move(mover, { x: 0, y: 5 });
    expect(held.paused_for_reactions?.map((p) => p.id)).toEqual([rival]);
    expect(foe().flags.opportunity_barred_against).toEqual([mover]);
    const before = logCount();
    for (const reason of ['AoO', 'reaction']) {
      await expect(swing(foe().id, mover, 'Scimitar', { out_of_turn: true, reason })).rejects.toThrow(
        /cannot make Opportunity Attacks[^]*move_token/,
      );
    }
    expect(foe().reaction_used).toBe(false);
    expect(logCount()).toBe(before);
    // On a creature that is no recorded mover, the same swing is an ordinary reaction.
    const other = await swing(foe().id, ally, 'Scimitar', { out_of_turn: true, reason: 'AoO', roll: miss });
    expect(other.hit).toBe(false);
    expect(foe().flags.opportunity_barred_against).toBeUndefined();
  });

  it('forgets the barred record as it forgets the plain one', async () => {
    const moverId = hero('fighter', 1, { name: 'Mover' });
    const rivalId = hero('fighter', 1, { name: 'Rival' });
    await ambush([moverId, rivalId]);
    const rival = combatants().find((c) => c.character_id === rivalId)!.id;
    const mover = combatants().find((c) => c.character_id === moverId)!.id;
    db.prepare("UPDATE combatant SET team = 'enemy' WHERE id = ?").run(rival);
    place(mover, 3, 5);
    place(foe().id, 4, 5);
    place(rival, 4, 6);
    startTurn(mover);
    setFlags(foe().id, { no_opportunity_attacks: { feature: 'Staggering Blow', until_start_of: mover } });
    move(mover, { x: 0, y: 5 });
    expect(foe().flags.opportunity_barred_against).toEqual([mover]);
    move(mover, { x: 0, y: 5 }, { waive_reactions: true });
    expect(foe().flags.opportunity_barred_against).toBeUndefined();
    place(mover, 3, 5);
    db.prepare('UPDATE combatant SET movement_left = speed WHERE id = ?').run(mover);
    move(mover, { x: 0, y: 5 });
    expect(foe().flags.opportunity_barred_against).toEqual([mover]);
    await advanceTurn(db, campaignId);
    expect(foe().flags.opportunity_barred_against).toBeUndefined();
  });

  it('pauses for nobody on movement from the no-opportunity-attack budget, and spends that first', async () => {
    hero('fighter', 1);
    await ambush();
    startTurn(pc().id);
    setFlags(pc().id, { no_oa_move_ft: 10 });
    const walked = move(pc().id, { x: 0, y: 5 });
    expect(walked.paused_for_reactions).toBeUndefined();
    expect(walked.reached_target).toBe(true);
    expect(walked.opportunity_attack_warning).toEqual([]);
    expect(foe().flags.opportunity_against).toBeUndefined();
    expect(pc().flags.no_oa_move_ft).toBeUndefined();
    expect(pc().movement_left).toBe(pc().speed - 15);
  });

  it('pays a homebrew clause movement without Opportunity Attacks into the budget, and pauses for the plain one', async () => {
    const id = hero('fighter', 1);
    grantHomebrew(id, 'Slip Away', [{ when: 'hit', do: [{ kind: 'move_ft', amount: 10, no_opportunity_attacks: true }] }]);
    await ambush();
    startTurn(pc().id);
    await swing(pc().id, foe().id, 'Longsword');
    expect(pc().flags.no_oa_move_ft).toBe(10);
    const walked = move(pc().id, { x: 0, y: 5 });
    expect(walked.paused_for_reactions).toBeUndefined();
    expect(foe().flags.opportunity_against).toBeUndefined();
  });

  it('still pauses for the same homebrew movement without the flag', async () => {
    const id = hero('fighter', 1);
    grantHomebrew(id, 'Step Back', [{ when: 'hit', do: [{ kind: 'move_ft', amount: 10 }] }]);
    await ambush();
    startTurn(pc().id);
    await swing(pc().id, foe().id, 'Longsword');
    expect(pc().flags.no_oa_move_ft).toBeUndefined();
    const held = move(pc().id, { x: 0, y: 5 });
    expect(held.paused_for_reactions?.map((p) => p.id)).toEqual([foe().id]);
    expect(foe().flags.opportunity_against).toEqual([pc().id]);
  });

  it('ends the no-opportunity-attack budget with the turn', async () => {
    hero('fighter', 1);
    await ambush();
    startTurn(pc().id);
    setFlags(pc().id, { no_oa_move_ft: 10 });
    await advanceTurn(db, campaignId);
    expect(pc().flags.no_oa_move_ft).toBeUndefined();
  });
});

// --- 1. Open Hand Technique ---------------------------------------------------

describe('Open Hand Technique', () => {
  const monk = (level = 3) => hero('monk', level, { subclass: 'Warrior of the Open Hand', gear: [] });

  async function flurry(): Promise<void> {
    await ambush();
    startTurn(pc().id);
    await use(pc().id, 'flurry_of_blows');
  }

  it('is refused before the roll without Flurry of Blows', async () => {
    monk();
    await ambush();
    startTurn(pc().id);
    const before = logCount();
    await expect(swing(pc().id, foe().id, 'Unarmed Strike', { open_hand: 'addle' })).rejects.toThrow(/Flurry of Blows[^]*flurry/);
    expect(pc().action_used).toBe(false);
    expect(logCount()).toBe(before);
  });

  it('is refused before the roll without the feature', async () => {
    hero('monk', 2, { gear: [] });
    await flurry();
    await expect(swing(pc().id, foe().id, 'Unarmed Strike', { flurry: true, open_hand: 'topple' })).rejects.toThrow(
      /no Open Hand Technique/,
    );
    expect(pc().flags.flurry_strikes).toBe(2);
  });

  it('Addle: the target makes no opportunity attacks until the start of its next turn', async () => {
    monk();
    await flurry();
    await swing(pc().id, foe().id, 'Unarmed Strike', { flurry: true, open_hand: 'addle' });
    expect(foe().flags.no_opportunity_attacks).toMatchObject({ until_start_of: foe().id });
    const walked = move(pc().id, { x: 0, y: 5 });
    expect(walked.paused_for_reactions).toBeUndefined();
    await turnOf(foe().id);
    expect(foe().flags.no_opportunity_attacks).toBeUndefined();
  });

  it('Push: a failed Strength save drives the target 15 ft away', async () => {
    monk();
    await flurry();
    const from = foe().x;
    Math.random = LOW;
    const pushed = await swing(pc().id, foe().id, 'Unarmed Strike', { flurry: true, open_hand: 'push' });
    expect(applied(pushed, 'Open Hand Technique')[0]).toMatchObject({ pushed_ft: 15 });
    expect(foe().x).toBe(from + 3);
  });

  it('Push: a successful Strength save leaves the target where it stands', async () => {
    monk();
    await flurry();
    const from = foe().x;
    Math.random = HIGH;
    await swing(pc().id, foe().id, 'Unarmed Strike', { flurry: true, open_hand: 'push' });
    expect(foe().x).toBe(from);
  });

  it('Topple: a failed Dexterity save knocks the target Prone', async () => {
    monk();
    await flurry();
    Math.random = LOW;
    await swing(pc().id, foe().id, 'Unarmed Strike', { flurry: true, open_hand: 'topple' });
    expect(foe().conditions).toContain('prone');
  });

  it('Topple: a successful Dexterity save keeps the target on its feet', async () => {
    monk();
    await flurry();
    Math.random = HIGH;
    await swing(pc().id, foe().id, 'Unarmed Strike', { flurry: true, open_hand: 'topple' });
    expect(foe().conditions).not.toContain('prone');
  });

  it('is taken back by undo', async () => {
    monk();
    await flurry();
    await swing(pc().id, foe().id, 'Unarmed Strike', { flurry: true, open_hand: 'addle' });
    undoLastCombatAction(db, campaignId);
    expect(foe().flags.no_opportunity_attacks).toBeUndefined();
    expect(pc().flags.flurry_strikes).toBe(2);
  });

  it('applies nothing on a miss', async () => {
    monk();
    await flurry();
    const missed = await swing(pc().id, foe().id, 'Unarmed Strike', { flurry: true, open_hand: 'addle', roll: miss });
    expect(missed.hit).toBe(false);
    expect(foe().flags.no_opportunity_attacks).toBeUndefined();
  });
});

// --- 2. Stunning Strike -------------------------------------------------------

describe('Stunning Strike on a successful save', () => {
  const monk = () => hero('monk', 5, { subclass: 'Warrior of the Open Hand', gear: [] });

  it("halves the target's Speed and gives the next attack roll against it Advantage, once", async () => {
    monk();
    await ambush();
    startTurn(pc().id);
    Math.random = HIGH;
    await swing(pc().id, foe().id, 'Unarmed Strike', { stunning_strike: true });
    expect(foe().conditions).not.toContain('stunned');
    expect(foe().flags.stunning_strike_saved).toMatchObject({ by_id: pc().id, advantage: true });
    Math.random = () => 0.5;
    const next = await swing(pc().id, foe().id, 'Unarmed Strike');
    expect(next.advantage).toBe('advantage');
    expect(foe().flags.stunning_strike_saved?.advantage).toBeFalsy();
    setFlags(pc().id, { attacks_used: 0 });
    freshAction(pc().id);
    const after = await swing(pc().id, foe().id, 'Unarmed Strike');
    expect(after.advantage).toBe('none');
    // The goblin's own turn opens on half its Speed.
    await turnOf(foe().id);
    expect(foe().movement_left).toBe(Math.floor(foe().speed / 2));
  });

  it('meets a homebrew Disadvantage clause: the two cancel, and that roll still spends the Advantage', async () => {
    const id = monk();
    grantHomebrew(id, 'Heavy Hands', [{ when: 'roll', if: { kind: 'attack' }, do: [{ kind: 'disadvantage' }] }]);
    await ambush();
    startTurn(pc().id);
    Math.random = HIGH;
    await swing(pc().id, foe().id, 'Unarmed Strike', { stunning_strike: true });
    expect(foe().flags.stunning_strike_saved?.advantage).toBe(true);
    Math.random = () => 0.5;
    const next = await swing(pc().id, foe().id, 'Unarmed Strike');
    expect(next.advantage).toBe('none');
    expect(next.notes.join(' ')).toMatch(/Stunning Strike/);
    expect(next.notes.join(' ')).toMatch(/Heavy Hands/);
    expect(foe().flags.stunning_strike_saved?.advantage).toBe(false);
  });

  it("ends both at the start of the Monk's next turn", async () => {
    monk();
    await ambush();
    startTurn(pc().id);
    Math.random = HIGH;
    await swing(pc().id, foe().id, 'Unarmed Strike', { stunning_strike: true });
    Math.random = () => 0.5;
    await turnOf(foe().id);
    expect(foe().flags.stunning_strike_saved).toBeDefined();
    await turnOf(pc().id);
    expect(foe().flags.stunning_strike_saved).toBeUndefined();
    const later = await swing(pc().id, foe().id, 'Unarmed Strike');
    expect(later.advantage).toBe('none');
  });
});

// --- 3. Lifedrinker -----------------------------------------------------------

describe('Lifedrinker', () => {
  const warlock = (abilities: Partial<typeof ABILITIES> = {}) =>
    hero('warlock', 9, { subclass: 'Fiend Patron', gear: ['Dagger'], abilities, picks: { 'Eldritch Invocations': ['Pact of the Blade', 'Lifedrinker'] } });

  async function bonded(): Promise<void> {
    await ambush();
    startTurn(pc().id);
    await use(pc().id, 'pact_weapon', { option: 'Dagger' });
  }

  const hitDice = (id: number) => sheetOf(id).hit_dice as { die: string; max: number; used: number };

  it('deals Necrotic when nothing is said', async () => {
    warlock();
    await bonded();
    const struck = await swing(pc().id, foe().id, 'Dagger');
    expect(applied(struck, 'Lifedrinker').find((f) => 'damage' in f)).toMatchObject({ type: 'necrotic' });
  });

  it.each(['necrotic', 'psychic', 'radiant'])('deals %s when chosen', async (type) => {
    warlock();
    await bonded();
    const struck = await swing(pc().id, foe().id, 'Dagger', { lifedrinker: { type } });
    expect(applied(struck, 'Lifedrinker').find((f) => 'damage' in f)).toMatchObject({ type });
  });

  it('heals on request: one Hit Point Die spent, the roll plus CON, never automatically', async () => {
    const id = warlock();
    await bonded();
    db.prepare('UPDATE character SET hp_current = 10 WHERE id = ?').run(id);
    db.prepare('UPDATE combatant SET hp_current = 10 WHERE id = ?').run(pc().id);
    const plain = await swing(pc().id, foe().id, 'Dagger');
    expect(applied(plain, 'Lifedrinker').some((f) => 'healed' in f)).toBe(false);
    expect(hitDice(id).used).toBe(0);
    await turnOf(foe().id);
    await turnOf(pc().id);
    const drank = await swing(pc().id, foe().id, 'Dagger', { lifedrinker: { heal: true } });
    const heal = applied(drank, 'Lifedrinker').find((f) => 'healed' in f)!;
    const con = sheetOf(id).abilities as Record<string, { mod: number }>;
    expect(heal.healed).toBe(Math.max(1, (heal.roll as number) + con.con!.mod));
    expect(hitDice(id).used).toBe(1);
    expect(pc().hp_current).toBe(10 + (heal.healed as number));
  });

  it('heals at least 1', async () => {
    const id = warlock({ con: 3 });
    await bonded();
    db.prepare('UPDATE character SET hp_current = 5 WHERE id = ?').run(id);
    db.prepare('UPDATE combatant SET hp_current = 5 WHERE id = ?').run(pc().id);
    Math.random = () => 0.01;
    const drank = await swing(pc().id, foe().id, 'Dagger', { lifedrinker: { heal: true } });
    const heal = applied(drank, 'Lifedrinker').find((f) => 'healed' in f)!;
    expect(heal.roll).toBe(1);
    expect(heal.healed).toBe(1);
  });

  it('is refused before the roll with no Hit Point Die left', async () => {
    const id = warlock();
    await bonded();
    const dice = hitDice(id);
    db.prepare('UPDATE character SET hit_dice_json = ? WHERE id = ?').run(JSON.stringify({ ...dice, used: dice.max }), id);
    const before = logCount();
    await expect(swing(pc().id, foe().id, 'Dagger', { lifedrinker: { heal: true } })).rejects.toThrow(/Hit Point Di[^]*heal/);
    expect(pc().action_used).toBe(false);
    expect(pc().flags.lifedrinker_used).toBeUndefined();
    expect(logCount()).toBe(before);
  });

  it('is taken back by undo: the Hit Point Die, the hit points and the once-a-turn use', async () => {
    const id = warlock();
    await bonded();
    db.prepare('UPDATE character SET hp_current = 10 WHERE id = ?').run(id);
    db.prepare('UPDATE combatant SET hp_current = 10 WHERE id = ?').run(pc().id);
    await swing(pc().id, foe().id, 'Dagger', { lifedrinker: { heal: true } });
    expect(hitDice(id).used).toBe(1);
    expect(pc().hp_current).toBeGreaterThan(10);
    undoLastCombatAction(db, campaignId);
    expect(hitDice(id).used).toBe(0);
    expect(pc().hp_current).toBe(10);
    expect(sheetOf(id).hp_current).toBe(10);
    expect(pc().flags.lifedrinker_used).toBeUndefined();
  });

  it('is once a turn, as before', async () => {
    warlock();
    await bonded();
    await swing(pc().id, foe().id, 'Dagger');
    freshAction(pc().id);
    const second = await swing(pc().id, foe().id, 'Dagger');
    expect(applied(second, 'Lifedrinker')).toEqual([]);
    freshAction(pc().id);
    await expect(swing(pc().id, foe().id, 'Dagger', { lifedrinker: { heal: true } })).rejects.toThrow(/once (a|per) turn/i);
  });
});

// --- 4. Sacred Weapon ---------------------------------------------------------

describe('Sacred Weapon', () => {
  const paladin = () => hero('paladin', 3, { subclass: 'Oath of Devotion', gear: ['Longsword', 'Mace'] });

  it('deals Radiant with the blessed weapon when asked, and its own type otherwise', async () => {
    paladin();
    await ambush();
    startTurn(pc().id);
    const blessed = await swing(pc().id, foe().id, 'Longsword', { sacred_weapon: true, sacred_radiant: true });
    expect(blessed.damage[0]!.type).toBe('radiant');
    expect((blessed as Logged).log.map((e) => e.text).join(' ')).not.toMatch(/at will/);
    freshAction(pc().id);
    const plain = await swing(pc().id, foe().id, 'Longsword');
    expect(plain.damage[0]!.type).toBe('slashing');
    freshAction(pc().id);
    const again = await swing(pc().id, foe().id, 'Longsword', { sacred_radiant: true });
    expect(again.damage[0]!.type).toBe('radiant');
  });

  it('is refused on a weapon that is not the blessed one, and with no blessing running', async () => {
    paladin();
    await ambush();
    startTurn(pc().id);
    await expect(swing(pc().id, foe().id, 'Longsword', { sacred_radiant: true })).rejects.toThrow(/sacred_weapon/);
    await swing(pc().id, foe().id, 'Longsword', { sacred_weapon: true });
    freshAction(pc().id);
    await expect(swing(pc().id, foe().id, 'Mace', { sacred_radiant: true })).rejects.toThrow(/Longsword[^]*sacred_radiant/);
    expect(pc().action_used).toBe(false);
  });

  it('stays DM-applied for the light alone', () => {
    const why = FEATURES['devotion-sacred-weapon']!.dm_applied!;
    expect(why).toMatch(/light/i);
    expect(why).not.toMatch(/Radiant damage instead/);
  });
});

// --- 5. Remarkable Athlete ----------------------------------------------------

describe('Remarkable Athlete', () => {
  it('turns a Critical Hit into half Speed that pauses for nobody', async () => {
    hero('fighter', 3, { subclass: 'Champion' });
    await ambush();
    startTurn(pc().id);
    db.prepare('UPDATE combatant SET movement_left = 0 WHERE id = ?').run(pc().id);
    const struck = await swing(pc().id, foe().id, 'Longsword', { roll: crit });
    expect(struck.critical).toBe(true);
    const half = Math.floor(pc().speed / 2);
    expect(pc().movement_left).toBe(half);
    expect(pc().flags.no_oa_move_ft).toBe(half);
    const walked = move(pc().id, { x: 0, y: 5 });
    expect(walked.paused_for_reactions).toBeUndefined();
    expect(foe().flags.opportunity_against).toBeUndefined();
    expect(FEATURES['champion-remarkable-athlete']!.dm_applied).toBeUndefined();
    undoLastCombatAction(db, campaignId);
    undoLastCombatAction(db, campaignId);
    expect(pc().flags.no_oa_move_ft).toBeUndefined();
    expect(pc().movement_left).toBe(0);
  });

  it('gives nothing on an ordinary hit', async () => {
    hero('fighter', 3, { subclass: 'Champion' });
    await ambush();
    startTurn(pc().id);
    await swing(pc().id, foe().id, 'Longsword');
    expect(pc().flags.no_oa_move_ft).toBeUndefined();
  });
});

// --- 6. Rage upkeep -----------------------------------------------------------

describe('Rage upkeep, on the Barbarian own turn only', () => {
  const barbarian = () => hero('barbarian', 2, { gear: ['Greataxe'], name: 'Brute' });

  /** Rage on the Barbarian's turn, then on to its next turn in the following round. */
  async function ragingNextRound(extra: number[] = []): Promise<number> {
    const id = barbarian();
    await ambush(extra.length ? [id, ...extra] : []);
    const brute = combatants().find((c) => c.character_id === id)!.id;
    await turnOf(brute);
    await use(brute, 'rage');
    await turnOf(brute);
    return brute;
  }

  const raging = (id: number) => byId(id).flags.raging;

  it('is extended by an own-turn attack roll against an enemy', async () => {
    const brute = await ragingNextRound();
    await swing(brute, foe().id, 'Greataxe', { roll: miss });
    await advanceTurn(db, campaignId);
    expect(raging(brute)).toBeDefined();
  });

  it('is extended by an own-turn save forced on an enemy', async () => {
    const brute = await ragingNextRound();
    await use(brute, 'shove', { target_id: foe().id });
    await advanceTurn(db, campaignId);
    expect(raging(brute)).toBeDefined();
  });

  it('is not extended by an attack on an ally', async () => {
    const ally = hero('fighter', 1, { name: 'Ally' });
    const brute = await ragingNextRound([ally]);
    const friend = combatants().find((c) => c.character_id === ally)!;
    place(friend.id, byId(brute).x, byId(brute).y + 1);
    await swing(brute, friend.id, 'Greataxe', { roll: miss });
    await advanceTurn(db, campaignId);
    expect(raging(brute)).toBeUndefined();
  });

  it('is not extended by a save forced on an ally', async () => {
    const ally = hero('fighter', 1, { name: 'Ally' });
    const brute = await ragingNextRound([ally]);
    const friend = combatants().find((c) => c.character_id === ally)!;
    place(friend.id, byId(brute).x, byId(brute).y + 1);
    await use(brute, 'shove', { target_id: friend.id });
    await advanceTurn(db, campaignId);
    expect(raging(brute)).toBeUndefined();
  });

  it('is not extended by an out-of-turn attack', async () => {
    const id = barbarian();
    await ambush();
    const brute = combatants().find((c) => c.character_id === id)!.id;
    await turnOf(brute);
    await use(brute, 'rage');
    await turnOf(foe().id);
    await reactSwing(brute, foe().id, 'Greataxe', { roll: miss });
    await turnOf(brute);
    const ended = await advanceTurn(db, campaignId);
    expect(raging(brute)).toBeUndefined();
    expect((ended as Logged).log.some((e) => /Rage ends/.test(e.text))).toBe(true);
  });

  it('ends at the end of a turn with none of them', async () => {
    const brute = await ragingNextRound();
    await advanceTurn(db, campaignId);
    expect(raging(brute)).toBeUndefined();
  });

  it('is not extended out of turn by its Bonus Action: refused, at no cost', async () => {
    const id = hero('barbarian', 3, { subclass: 'Path of the Berserker', gear: ['Greataxe'], name: 'Brute' });
    await ambush();
    const brute = combatants().find((c) => c.character_id === id)!.id;
    await turnOf(brute);
    await use(brute, 'rage');
    const entered = raging(brute)!.extended_round;
    await turnOf(foe().id);
    expect(getBattleState(db, campaignId)!.encounter.round).toBeGreaterThan(entered);
    const before = logCount();
    await expect(use(brute, 'rage', { out_of_turn: true, reason: 'DM ruling' })).rejects.toThrow(
      /only on their own turn[^]*nothing was spent[^]*use_action/,
    );
    expect(raging(brute)!.extended_round).toBe(entered);
    expect(byId(brute).reaction_used).toBe(false);
    expect(logCount()).toBe(before);
  });

  it('keeps the turn it was entered', async () => {
    const id = barbarian();
    await ambush();
    const brute = combatants().find((c) => c.character_id === id)!.id;
    await turnOf(brute);
    await use(brute, 'rage');
    await advanceTurn(db, campaignId);
    expect(raging(brute)).toBeDefined();
  });
});

// --- Staggering Blow ----------------------------------------------------------

describe('Staggering Blow', () => {
  it("bars the target's opportunity attacks until the start of the Barbarian's next turn", async () => {
    hero('barbarian', 13, { subclass: 'Path of the Berserker', gear: ['Greataxe'] });
    await ambush();
    await turnOf(pc().id);
    await swing(pc().id, foe().id, 'Greataxe', { reckless: true, brutal_strike: 'staggering' });
    expect(foe().flags.no_opportunity_attacks).toMatchObject({ until_start_of: pc().id });
    const walked = move(pc().id, { x: 0, y: 5 });
    expect(walked.paused_for_reactions).toBeUndefined();
    place(pc().id, foe().x - 1, foe().y);
    await turnOf(foe().id);
    // The goblin's own turn does not lift it.
    expect(foe().flags.no_opportunity_attacks).toBeDefined();
    await expect(reactSwing(foe().id, pc().id, 'Scimitar')).rejects.toThrow(/cannot make Opportunity Attacks/);
    await turnOf(pc().id);
    expect(foe().flags.no_opportunity_attacks).toBeUndefined();
    expect(FEATURES['barbarian-brutal-strike']).toBeDefined();
  });
});
