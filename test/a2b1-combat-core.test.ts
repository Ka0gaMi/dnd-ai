import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { actionsFor, STANDARD_ACTIONS } from '../src/combat/actions.js';
import { d20Context, rollCheck, rollSave } from '../src/combat/d20.js';
import {
  addCombatant,
  applyEffect,
  attack,
  damageCombatant,
  moveToken,
  setCombatCondition,
  startEncounter,
  undoLastCombatAction,
  useAction,
} from '../src/combat/engine.js';
import { stabilizeCombatant } from '../src/combat/hp.js';
import { combatSheet } from '../src/combat/sheet.js';
import { planNamedFreeCast, spellFill } from '../src/combat/spells.js';
import {
  combatLog,
  getBattleState,
  getCombatant,
  listCombatants,
  listEffects,
  requireEncounter,
  setCombatantStatBlock,
  type Combatant,
} from '../src/combat/state.js';
import { createCampaign } from '../src/core/campaign.js';
import { createCharacter, createCompanion, grantFeature, levelUp, levelUpOptions, type LevelUpChoices } from '../src/core/character.js';
import { clausesSchema } from '../src/core/mechanics.js';
import { saveHomebrew } from '../src/core/progression.js';
import { XP_THRESHOLDS } from '../src/core/rules.js';
import { openPendingRolls, resolvePendingRoll, type PendingRollRow } from '../src/core/rolls.js';
import { openDb, type Db } from '../src/db/connection.js';
import { resolvePendingRollsImmediately } from './helpers.js';

let db: Db;
let campaignId: number;
const realRandom = Math.random;
/** Pins d20 to 20 and d4 to 4. */
const HIGH = 0.041;
/** Pins d20 to 1 and d4 to 1 (via Math.random = 0 -> 1 on dice, wait: dice.ts uses floor(r * faces) + 1 or similar). */
const ZERO = 0.0;
const LOW = 0.99;

beforeEach(() => {
  db = openDb(':memory:');
  Math.random = () => HIGH;
});

afterEach(() => {
  Math.random = realRandom;
});

const encounter = () => requireEncounter(db, campaignId);
const who = (id: number): Combatant => getCombatant(db, encounter().id, id);

function openMap(): void {
  const map = { w: 30, h: 12, rows: Array.from({ length: 12 }, () => '.'.repeat(30)), features: [] };
  db.prepare('UPDATE encounter SET map_json = ? WHERE id = ?').run(JSON.stringify(map), encounter().id);
}

function place(id: number, x: number, y = 5): void {
  db.prepare('UPDATE combatant SET x = ?, y = ? WHERE id = ?').run(x, y, id);
}

function startTurn(id: number): void {
  const index = listCombatants(db, encounter().id).findIndex((c) => c.id === id);
  db.prepare('UPDATE encounter SET turn_index = ? WHERE id = ?').run(index, encounter().id);
  db.prepare(
    "UPDATE combatant SET action_used = 0, bonus_used = 0, reaction_used = 0, movement_left = speed, flags_json = json_remove(coalesce(flags_json, '{}'), '$.spent_slot_this_turn', '$.cast_levelled_spell', '$.quickened_this_turn', '$.attacks_used') WHERE id = ?",
  ).run(id);
}

async function setupCamp(options: {
  playerRolls?: 'none' | 'all';
  pcClass?: string;
  pcSpecies?: string;
  pcAbilities?: { str: number; dex: number; con: number; int: number; wis: number; cha: number };
  pcSpells?: { cantrips?: string[]; spells?: string[] };
  enemies?: Array<{ creature: string; count?: number; name?: string }>;
} = {}) {
  campaignId = createCampaign(db, {
    name: 'Combat Core',
    story_shape: 'sandbox',
    settings: { player_rolls: options.playerRolls ?? 'none' },
  }).campaign_id;
  const pcClass = options.pcClass ?? 'Fighter';
  const isAcolyte = pcClass === 'Cleric' || pcClass === 'Druid';
  const isSage = pcClass === 'Wizard' || pcClass === 'Sorcerer';
  const defaultSpells =
    pcClass === 'Druid'
      ? { cantrips: ['Guidance', 'Produce Flame'], spells: ['Cure Wounds', 'Entangle', 'Healing Word', 'Thunderwave'] }
      : pcClass === 'Cleric'
        ? { cantrips: ['Guidance', 'Light', 'Sacred Flame'], spells: ['Bless', 'Cure Wounds', 'Healing Word', 'Shield of Faith'] }
        : {};
  const pcCreated = createCharacter(db, {
    campaign_id: campaignId,
    name: 'Hero',
    species: options.pcSpecies ?? 'Dwarf',
    class: pcClass,
    background: isSage ? 'Sage' : isAcolyte ? 'Acolyte' : 'Soldier',
    ability_method: 'standard_array',
    abilities: options.pcAbilities ?? { str: 15, dex: 12, con: 14, int: 10, wis: 13, cha: 8 },
    ability_bonuses: isAcolyte ? { wis: 2, int: 1 } : isSage ? { int: 2, con: 1 } : { str: 2, con: 1 },
    skill_choices:
      isSage
        ? ['arcana', 'insight']
        : pcClass === 'Cleric'
          ? ['medicine', 'insight']
          : pcClass === 'Druid'
            ? ['medicine', 'nature']
            : pcClass === 'Barbarian'
              ? ['athletics', 'perception']
              : ['athletics', 'perception'],
    ...defaultSpells,
    ...(options.pcSpells ?? {}),
  });
  const pcCharId = pcCreated.character!.id;

  const clericId = createCompanion(db, {
    campaign_id: campaignId,
    name: 'Elowen',
    source: { class: 'Cleric', species: 'Human', background: 'Acolyte' },
  }).companion!.id;
  db.prepare('UPDATE character SET spells_json = ?, spell_slots_json = ? WHERE id = ?').run(
    JSON.stringify({
      cantrips: ['Guidance', 'Resistance', 'Sorcerous Burst'],
      known: ['Bless', 'Bane', 'Cure Wounds', 'Shield', 'Misty Step', 'Mirror Image', 'Fireball', 'Burning Hands', 'Chromatic Orb'],
      prepared: ['Bless', 'Bane', 'Cure Wounds', 'Shield', 'Misty Step', 'Mirror Image', 'Fireball', 'Burning Hands', 'Chromatic Orb'],
      save_dc: 14,
      attack_bonus: 6,
    }),
    JSON.stringify({ '1': { max: 4, used: 0 }, '2': { max: 3, used: 0 }, '3': { max: 2, used: 0 } }),
    clericId,
  );

  const stopClicking = resolvePendingRollsImmediately(db);
  await startEncounter(db, {
    campaign_id: campaignId,
    seed: 7,
    terrain: 'road',
    size: 'small',
    enemies: options.enemies ?? [{ creature: 'Goblin Warrior', count: 1 }],
  });
  stopClicking();
  openMap();
  const all = listCombatants(db, encounter().id);
  const pc = all.find((c) => c.kind === 'pc')!.id;
  const elowen = all.find((c) => c.name === 'Elowen')!.id;
  const foes = all.filter((c) => c.team === 'enemy').map((c) => c.id);
  place(pc, 5, 5);
  place(elowen, 4, 5);
  foes.forEach((id, i) => {
    place(id, 6, 5 + i);
    db.prepare('UPDATE combatant SET hp_current = 100, hp_max = 100 WHERE id = ?').run(id);
  });
  return { pc, pcCharId, elowen, elowenCharId: clericId, foe: foes[0]!, foes };
}

function advanceLevel(charId: number, targetLevel: number, subclass?: string): void {
  db.prepare('UPDATE character SET xp = ? WHERE id = ?').run(XP_THRESHOLDS[targetLevel - 1]!, charId);
  for (let lv = 2; lv <= targetLevel; lv += 1) {
    const opts = levelUpOptions(db, campaignId, charId) as {
      subclass_choice?: { options: Array<{ name: string }> };
      ability_score_improvement?: unknown;
      spellcasting?: {
        cantrip_options?: string[];
        spell_options?: Record<string, string[]>;
        cantrips_to_add?: number;
        spells_to_add?: number;
      };
      feature_choices?: Array<{ feature: string; choose: number; from: string[] }>;
    };
    const choices: LevelUpChoices = { hp: 'average' };
    if (opts.subclass_choice) choices.subclass = subclass ?? opts.subclass_choice.options[0]!.name;
    if (opts.ability_score_improvement) choices.ability_increases = { wis: 2 };
    if (opts.feature_choices?.length) {
      choices.feature_options = Object.fromEntries(
        opts.feature_choices.map((spec) => [spec.feature, spec.from.slice(0, spec.choose)]),
      );
    }
    const spells = JSON.parse(
      (db.prepare('SELECT spells_json FROM character WHERE id = ?').get(charId) as { spells_json: string | null }).spells_json ?? '{}',
    ) as { cantrips?: string[]; known?: string[]; prepared?: string[] };
    if (opts.spellcasting?.cantrips_to_add && opts.spellcasting.cantrip_options) {
      const held = new Set(spells.cantrips ?? []);
      choices.cantrips = opts.spellcasting.cantrip_options.filter((s) => !held.has(s)).slice(0, opts.spellcasting.cantrips_to_add);
    }
    if (opts.spellcasting?.spells_to_add && opts.spellcasting.spell_options) {
      const held = new Set([...(spells.known ?? []), ...(spells.prepared ?? [])]);
      const pool = Object.values(opts.spellcasting.spell_options).flat().filter((s) => !held.has(s));
      choices.spells = pool.slice(0, opts.spellcasting.spells_to_add);
    }
    levelUp(db, { campaign_id: campaignId, character_id: charId, choices });
  }
}

async function nextAsk(): Promise<PendingRollRow> {
  for (let tries = 0; tries < 100; tries += 1) {
    const open = openPendingRolls(db, campaignId);
    if (open.length > 0) return open[0]!;
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  throw new Error('Expected a player roll card.');
}

// --- 1. #12 Bless / generic bonus-die buff ----------------------------------

describe('#12 SRD spell no-target check and generic bonus_die effect', () => {
  it('refuses Bless, Bane, Guidance, Resistance and Cure Wounds with no targets before spending slots or concentration', async () => {
    const { pc, elowen, elowenCharId } = await setupCamp();
    startTurn(elowen);
    // Start a real concentration first so we verify a refused cast does not drop it.
    await useAction(db, {
      campaign_id: campaignId,
      actor_id: elowen,
      action_name: 'Bless',
      spell: 'Bless',
      target_id: pc,
    });
    expect(combatSheet(db, elowenCharId).spell_slots['1']!.used).toBe(1);
    expect(who(elowen).concentration?.name).toBe('Bless');

    startTurn(elowen);
    for (const [spell, extra] of [
      ['Bless', {}],
      ['Bane', {}],
      ['Guidance', { choice: 'stealth' }],
      ['Resistance', { choice: 'fire' }],
      ['Cure Wounds', {}],
    ] as Array<[string, Record<string, unknown>]>) {
      await expect(
        useAction(db, {
          campaign_id: campaignId,
          actor_id: elowen,
          action_name: spell,
          spell,
          ...extra,
        }),
      ).rejects.toThrow(/needs (?:at least one target|a target)/i);
    }
    // Nothing spent and existing Concentration untouched.
    expect(combatSheet(db, elowenCharId).spell_slots['1']!.used).toBe(1);
    expect(who(elowen).action_used).toBe(false);
    expect(who(elowen).concentration?.name).toBe('Bless');
    expect(listEffects(db, encounter().id).filter((e) => e.name === 'Bless')).toHaveLength(1);
  });

  it('still allows self-only spells (Shield, Misty Step, Mirror Image) and area spells (Fireball, Burning Hands) with 0 targets', async () => {
    const { elowen } = await setupCamp();
    startTurn(elowen);
    await expect(
      useAction(db, { campaign_id: campaignId, actor_id: elowen, action_name: 'Misty Step', spell: 'Misty Step' }),
    ).resolves.toBeDefined();

    startTurn(elowen);
    await expect(
      useAction(db, { campaign_id: campaignId, actor_id: elowen, action_name: 'Mirror Image', spell: 'Mirror Image' }),
    ).resolves.toBeDefined();

    startTurn(elowen);
    await expect(
      useAction(db, {
        campaign_id: campaignId,
        actor_id: elowen,
        action_name: 'Shield',
        spell: 'Shield',
        out_of_turn: true,
        reason: 'hit by an arrow',
      }),
    ).resolves.toBeDefined();

    // Area spell pointed at empty space (0 creatures inside) succeeds.
    startTurn(elowen);
    const fire = await useAction(db, {
      campaign_id: campaignId,
      actor_id: elowen,
      action_name: 'Fireball',
      spell: 'Fireball',
      point: { x: 25, y: 10 },
    });
    expect(fire.targets).toHaveLength(0);

    startTurn(elowen);
    const hands = await useAction(db, {
      campaign_id: campaignId,
      actor_id: elowen,
      action_name: 'Burning Hands',
      spell: 'Burning Hands',
      point: { x: 0, y: 5 },
    });
    expect(hands.targets).toHaveLength(0);
  });

  it('populates structured bonus_die on Bless, Bane, and lasting Guidance, and reads custom bonus_die effects generically', async () => {
    const { pc, elowen, foe } = await setupCamp();
    startTurn(elowen);
    // Cast Bless on self and PC to also verify self-buff preserves effect_bonus_dice on saveCombatant.
    await useAction(db, {
      campaign_id: campaignId,
      actor_id: elowen,
      action_name: 'Bless',
      spell: 'Bless',
      target_ids: [pc, elowen],
    });
    const blessEffects = listEffects(db, encounter().id).filter((e) => e.name === 'Bless');
    expect(blessEffects).toHaveLength(2);
    for (const eff of blessEffects) {
      expect(eff.bonus_die).toEqual({ dice: '1d4', sign: 1, applies_to: ['attack', 'save'] });
    }
    expect(d20Context(db, encounter(), who(elowen), { kind: 'save', ability: 'wis' }).dice).toBe('+1d4');
    expect(d20Context(db, encounter(), who(pc), { kind: 'attack', target: who(foe) }).dice).toBe('+1d4');
    expect(d20Context(db, encounter(), who(pc), { kind: 'check', skill: 'athletics' }).dice).toBe('');

    // Bane populates negative bonus_die.
    Math.random = () => LOW;
    startTurn(elowen);
    await useAction(db, {
      campaign_id: campaignId,
      actor_id: elowen,
      action_name: 'Bane',
      spell: 'Bane',
      target_id: foe,
    });
    const bane = listEffects(db, encounter().id).find((e) => e.name === 'Bane')!;
    expect(bane.bonus_die).toEqual({ dice: '1d4', sign: -1, applies_to: ['attack', 'save'] });
    expect(d20Context(db, encounter(), who(foe), { kind: 'attack', target: who(pc) }).dice).toBe('-1d4');

    // SRD 5.2.1 Guidance adds 1d4 to every check with the chosen skill until the spell ends.
    Math.random = () => HIGH;
    startTurn(elowen);
    await useAction(db, {
      campaign_id: campaignId,
      actor_id: elowen,
      action_name: 'Guidance',
      spell: 'Guidance',
      target_id: pc,
      choice: 'athletics',
    });
    const guidance = listEffects(db, encounter().id).find((e) => e.name === 'Guidance (athletics)')!;
    expect(guidance.bonus_die).toMatchObject({ dice: '1d4', sign: 1, applies_to: ['check'], skill: 'athletics' });
    expect(guidance.bonus_die?.once).toBeUndefined();

    const wrongSkill = await rollCheck(db, encounter(), who(pc), {
      ability: 'wis',
      skill: 'perception',
      dc: 10,
      purpose: 'Perception',
      tool: 'use_action',
    });
    expect(wrongSkill.notes).not.toContain('Guidance (athletics): +1d4');
    expect(listEffects(db, encounter().id).some((e) => e.id === guidance.id)).toBe(true);

    const first = await rollCheck(db, encounter(), who(pc), {
      ability: 'str',
      skill: 'athletics',
      dc: 10,
      purpose: 'Athletics 1',
      tool: 'use_action',
    });
    expect(first.notes).toContain('Guidance (athletics): +1d4');
    expect(first.total).toBe(20 + first.bonus + 4);
    // Not consumed: the spell keeps helping until Concentration ends.
    expect(listEffects(db, encounter().id).some((e) => e.id === guidance.id)).toBe(true);

    const second = await rollCheck(db, encounter(), who(pc), {
      ability: 'str',
      skill: 'athletics',
      dc: 10,
      purpose: 'Athletics 2',
      tool: 'use_action',
    });
    expect(second.notes).toContain('Guidance (athletics): +1d4');
    expect(second.total).toBe(20 + second.bonus + 4);

    // Custom generic bonus_die effect (non-Bless/Bane/Guidance name) with once: true works and consumes.
    applyEffect(db, {
      campaign_id: campaignId,
      target_id: pc,
      source_id: elowen,
      name: 'Warchief Boon',
      kind: 'buff',
      tick: 'end',
      ends: 'manual',
      bonus_die: { dice: '1d6', sign: 1, applies_to: ['attack', 'save'], once: true },
    });
    expect(d20Context(db, encounter(), who(pc), { kind: 'attack', target: who(foe) }).dice).toBe('+1d6');
    const saved = await rollSave(db, encounter(), who(pc), 'con', 10);
    expect(saved.notes).toContain('Warchief Boon: +1d6');
    expect(listEffects(db, encounter().id).some((e) => e.name === 'Warchief Boon')).toBe(false);
    expect(d20Context(db, encounter(), who(pc), { kind: 'save', ability: 'con' }).dice).toBe('');
  });
});

// --- 2. #32 Chromatic Orb / Sorcerous Burst damage type ---------------------

describe('#32 Chromatic Orb and Sorcerous Burst chosen damage type', () => {
  it('refuses Chromatic Orb and Sorcerous Burst when damage type is omitted or invalid, at zero cost', async () => {
    const { elowen, elowenCharId, foe } = await setupCamp();
    startTurn(elowen);

    await expect(
      useAction(db, {
        campaign_id: campaignId,
        actor_id: elowen,
        action_name: 'Chromatic Orb',
        spell: 'Chromatic Orb',
        target_id: foe,
      }),
    ).rejects.toThrow(/acid, cold, fire, lightning, poison, thunder/i);

    await expect(
      useAction(db, {
        campaign_id: campaignId,
        actor_id: elowen,
        action_name: 'Chromatic Orb',
        spell: 'Chromatic Orb',
        target_id: foe,
        damage_type: 'psychic',
      }),
    ).rejects.toThrow(/acid, cold, fire, lightning, poison, thunder/i);

    await expect(
      useAction(db, {
        campaign_id: campaignId,
        actor_id: elowen,
        action_name: 'Sorcerous Burst',
        spell: 'Sorcerous Burst',
        target_id: foe,
      }),
    ).rejects.toThrow(/acid, cold, fire, lightning, poison, psychic, thunder/i);

    await expect(
      useAction(db, {
        campaign_id: campaignId,
        actor_id: elowen,
        action_name: 'Sorcerous Burst',
        spell: 'Sorcerous Burst',
        target_id: foe,
        choice: 'radiant',
      }),
    ).rejects.toThrow(/acid, cold, fire, lightning, poison, psychic, thunder/i);

    expect(combatSheet(db, elowenCharId).spell_slots['1']!.used).toBe(0);
    expect(who(elowen).action_used).toBe(false);
  });

  it('applies the chosen damage type so immunities and resistances take effect', async () => {
    const { elowen, foe } = await setupCamp();
    setCombatantStatBlock(db, foe, {
      ...who(foe).stat_block!,
      damage_immunities: 'fire',
      damage_resistances: 'cold',
    });

    startTurn(elowen);
    const fireOrb = await useAction(db, {
      campaign_id: campaignId,
      actor_id: elowen,
      action_name: 'Chromatic Orb',
      spell: 'Chromatic Orb',
      target_id: foe,
      damage_type: 'fire',
      roll: { total: 22, natural: 16 },
    });
    const fireTarget = fireOrb.targets[0] as { damage: { applied: number; resistance: string | null } };
    expect(fireTarget.damage.applied).toBe(0);
    expect(fireTarget.damage.resistance).toMatch(/immune/i);

    startTurn(elowen);
    const coldOrb = await useAction(db, {
      campaign_id: campaignId,
      actor_id: elowen,
      action_name: 'Chromatic Orb',
      spell: 'Chromatic Orb',
      target_id: foe,
      choice: 'Cold',
      roll: { total: 22, natural: 16 },
    });
    const coldTarget = coldOrb.targets[0] as { damage: { rolled: number; applied: number; resistance: string | null } };
    expect(coldTarget.damage.applied).toBe(Math.floor(coldTarget.damage.rolled / 2));
    expect(coldTarget.damage.resistance).toMatch(/resistant/i);

    startTurn(elowen);
    const burst = await useAction(db, {
      campaign_id: campaignId,
      actor_id: elowen,
      action_name: 'Sorcerous Burst',
      spell: 'Sorcerous Burst',
      target_id: foe,
      damage_type: 'psychic',
      roll: { total: 22, natural: 16 },
    });
    const burstTarget = burst.targets[0] as { damage: { applied: number } };
    expect(burstTarget.damage.applied).toBeGreaterThan(0);
    expect(burst.log.some((e) => e.kind === 'damage' && /psychic damage/i.test(e.text))).toBe(true);
  });
});

// --- 3. #33 First aid to wake someone ---------------------------------------

describe('#33 First aid / stabilize combat action', () => {
  it('exposes stabilize in STANDARD_ACTIONS and wakes a knocked-out creature on DC 10 Medicine success', async () => {
    expect(STANDARD_ACTIONS.stabilize).toBeDefined();
    const { pc, elowen, foe } = await setupCamp();

    // Knock out the foe with a non-lethal blow -> 1 HP and Unconscious + Prone.
    damageCombatant(db, encounter(), who(foe), { amount: 200, knock_out: true });
    expect(who(foe).hp_current).toBe(1);
    expect(who(foe).conditions).toContain('unconscious');
    expect(who(foe).conditions).toContain('prone');

    // Out of range (> 5 ft) is refused without spending the action.
    place(elowen, 1, 5);
    startTurn(elowen);
    await expect(
      useAction(db, { campaign_id: campaignId, actor_id: elowen, action_name: 'first_aid', target_id: foe }),
    ).rejects.toThrow(/within 5 ft/i);
    expect(who(elowen).action_used).toBe(false);

    // Within 5 ft: failed Medicine check spends action and leaves target unconscious.
    place(elowen, 5, 6);
    startTurn(elowen);
    const fail = (await useAction(db, {
      campaign_id: campaignId,
      actor_id: elowen,
      action_name: 'first_aid',
      target_id: foe,
      rolls: { [String(elowen)]: { total: 6, natural: 5 } },
    })) as unknown as { woken: boolean; check: { success: boolean } };
    expect(fail.check.success).toBe(false);
    expect(fail.woken).toBe(false);
    expect(who(elowen).action_used).toBe(true);
    expect(who(foe).conditions).toContain('unconscious');

    // Successful DC 10 Medicine check wakes them and clears unconscious (leaving prone).
    startTurn(elowen);
    const woke = (await useAction(db, {
      campaign_id: campaignId,
      actor_id: elowen,
      action_name: 'first_aid',
      target_id: foe,
      rolls: { [String(elowen)]: { total: 14, natural: 12 } },
    })) as unknown as { woken: boolean; check: { success: boolean } };
    expect(woke.check.success).toBe(true);
    expect(woke.woken).toBe(true);
    expect(who(foe).conditions).not.toContain('unconscious');
    expect(who(foe).conditions).toContain('prone');

    // Awake target is refused without spending the action.
    startTurn(elowen);
    await expect(
      useAction(db, { campaign_id: campaignId, actor_id: elowen, action_name: 'stabilize', target_id: pc }),
    ).rejects.toThrow(/awake/i);
    expect(who(elowen).action_used).toBe(false);
  });

  it('stabilizes a dying PC at 0 HP and wakes a knocked-out combatant via stabilizeCombatant', async () => {
    const { pc, pcCharId, elowen, foe } = await setupCamp();

    // Drop PC to 0 HP (dying).
    damageCombatant(db, encounter(), who(pc), { amount: who(pc).hp_current });
    expect(who(pc).hp_current).toBe(0);
    expect(combatSheet(db, pcCharId).stable).toBe(false);

    startTurn(elowen);
    const done = (await useAction(db, {
      campaign_id: campaignId,
      actor_id: elowen,
      action_name: 'stabilize',
      target_id: pc,
      rolls: { [String(elowen)]: { total: 15, natural: 13 } },
    })) as unknown as { stabilized: boolean };
    expect(done.stabilized).toBe(true);
    expect(combatSheet(db, pcCharId).stable).toBe(true);

    // Already stable at 0 HP is refused.
    startTurn(elowen);
    await expect(
      useAction(db, { campaign_id: campaignId, actor_id: elowen, action_name: 'stabilize', target_id: pc }),
    ).rejects.toThrow(/already stable/i);

    // stabilizeCombatant also wakes a knocked-out creature cleanly.
    damageCombatant(db, encounter(), who(foe), { amount: 200, knock_out: true });
    expect(who(foe).hp_current).toBe(1);
    expect(who(foe).conditions).toContain('unconscious');
    const direct = stabilizeCombatant(db, { campaign_id: campaignId, combatant_id: foe, source: 'smelling salts' });
    expect((direct as unknown as { woken: boolean }).woken).toBe(true);
    expect(who(foe).conditions).not.toContain('unconscious');
  });
});

// --- 4. #42 Monster attack options validated --------------------------------

describe('#42 Monster attack options are rejected instead of silently ignored', () => {
  it('refuses PC-only attack options on a monster without spending its action or mutating flags', async () => {
    const { pc, foe } = await setupCamp();
    startTurn(foe);

    for (const opts of [
      { reckless: true },
      { stunning_strike: true },
      { brutal_strike: 'forceful' as const },
      { cunning_strike: ['trip' as const] },
      { sacred_weapon: true },
      { mastery_property: 'push' as const },
      { sneak_attack: true },
      { eldritch_smite: true },
      { peerless_aim: true },
    ]) {
      await expect(
        attack(db, {
          campaign_id: campaignId,
          attacker_id: foe,
          target_id: pc,
          action_name: 'Scimitar',
          ...opts,
        }),
      ).rejects.toThrow(/no character sheet.*PC attack option/i);
    }

    expect(who(foe).action_used).toBe(false);
    expect(who(foe).flags.reckless).toBeUndefined();

    // Plain monster attack (and knock_out) still works normally.
    await expect(
      attack(db, { campaign_id: campaignId, attacker_id: foe, target_id: pc, action_name: 'Scimitar', knock_out: true }),
    ).resolves.toBeDefined();
  });
});

// --- 5. #45 Avoid pointless rider damage cards ------------------------------

describe('#45 Flat positive damage riders never pop a player roll card', () => {
  it('skips player cards for Rage flat damage and homebrew positive flat riders while still prompting for dice riders', async () => {
    const { pc, pcCharId, foe } = await setupCamp({ playerRolls: 'all', pcClass: 'Barbarian' });

    // Grant a homebrew positive flat damage rider ("+3") as well.
    const flatHb = saveHomebrew(db, {
      campaign_id: campaignId,
      kind: 'feature',
      name: 'Iron Knuckles',
      schema: {
        name: 'Iron Knuckles',
        text: 'Iron Knuckles',
        clauses: clausesSchema.parse([{ when: 'hit', do: [{ kind: 'extra_damage', dice: '+3', type: 'bludgeoning' }] }]),
      },
    });
    grantFeature(db, {
      campaign_id: campaignId,
      character_id: pcCharId,
      name: 'Iron Knuckles',
      source: 'homebrew',
      text: 'Iron Knuckles',
      mechanics: { homebrew_id: flatHb.id },
    });

    startTurn(pc);
    await useAction(db, { campaign_id: campaignId, actor_id: pc, action_name: 'rage' });
    expect(who(pc).flags.raging).toBeDefined();

    const lastAskBefore = (db.prepare('SELECT COALESCE(MAX(id), 0) AS id FROM pending_roll').get() as { id: number }).id;

    // Swing Greataxe: should ask ONLY for attack d20 + weapon damage (2 cards total; ZERO cards for Rage +2 or Iron Knuckles +3!).
    const running = attack(db, {
      campaign_id: campaignId,
      attacker_id: pc,
      target_id: foe,
      action_name: 'Greataxe',
    });

    const d20 = await nextAsk();
    expect(d20.roll_type).toBe('attack');
    resolvePendingRoll(db, d20.id);

    const dmg = await nextAsk();
    expect(dmg.roll_type).toBe('damage');
    resolvePendingRoll(db, dmg.id);

    const result = (await running) as unknown as {
      hit: boolean;
      features?: Array<{ feature: string; damage?: number }>;
    };
    expect(result.hit).toBe(true);
    const asks = db
      .prepare('SELECT * FROM pending_roll WHERE campaign_id = ? AND id > ? ORDER BY id')
      .all(campaignId, lastAskBefore) as PendingRollRow[];
    expect(asks).toHaveLength(2);
    expect(result.features?.find((f) => f.feature === 'Rage')?.damage).toBe(2);
    expect(result.features?.find((f) => f.feature === 'Iron Knuckles')?.damage).toBe(3);
  });
});

// --- 6. #14 save_succeeded hook on homebrew spells and target-side saves ----

describe('#14 save_succeeded hook on homebrew spells and target-side saves', () => {
  it('fires caster save_succeeded clause on a homebrew spell and target save_succeeded clause when a PC saves', async () => {
    const { pc, pcCharId, elowen, elowenCharId, foe } = await setupCamp();

    // Homebrew spell cast by Elowen.
    saveHomebrew(db, {
      campaign_id: campaignId,
      kind: 'spell',
      name: 'Frost Lash',
      schema: {
        name: 'Frost Lash',
        level: 1,
        school: 'evocation',
        casting_time: '1 action',
        range: '60 feet',
        components: 'V, S',
        duration: 'Instantaneous',
        text: 'A frigid lash forces a CON save.',
        effect: {
          kind: 'save',
          save_ability: 'con',
          damage: { dice: '2d6', type: 'cold' },
          half_on_save: true,
        },
      },
    });

    // Caster-side save_succeeded clause on Elowen: gain 5 temp HP when a target saves against her spell.
    const casterClause = saveHomebrew(db, {
      campaign_id: campaignId,
      kind: 'feature',
      name: 'Spiteful Rebuke',
      schema: {
        name: 'Spiteful Rebuke',
        text: 'When a creature succeeds on a saving throw against your spell, you gain 5 temp HP.',
        clauses: clausesSchema.parse([{ when: 'save_succeeded', do: [{ kind: 'temp_hp', amount: 5 }] }]),
      },
    });
    grantFeature(db, {
      campaign_id: campaignId,
      character_id: elowenCharId,
      name: 'Spiteful Rebuke',
      source: 'homebrew',
      text: 'Spiteful Rebuke',
      mechanics: { homebrew_id: casterClause.id },
    });

    // Target-side save_succeeded clause on Hero: gain 7 temp HP when Hero succeeds on a saving throw.
    const targetClause = saveHomebrew(db, {
      campaign_id: campaignId,
      kind: 'feature',
      name: 'Iron Resolve',
      schema: {
        name: 'Iron Resolve',
        text: 'When you succeed on a saving throw, you gain 7 temp HP.',
        clauses: clausesSchema.parse([{ when: 'save_succeeded', do: [{ kind: 'temp_hp', amount: 7 }] }]),
      },
    });
    grantFeature(db, {
      campaign_id: campaignId,
      character_id: pcCharId,
      name: 'Iron Resolve',
      source: 'homebrew',
      text: 'Iron Resolve',
      mechanics: { homebrew_id: targetClause.id },
    });

    // 1) Elowen casts homebrew Frost Lash on Goblin; Goblin succeeds -> Elowen's caster-side clause fires!
    startTurn(elowen);
    await useAction(db, {
      campaign_id: campaignId,
      actor_id: elowen,
      action_name: 'Frost Lash',
      target_id: foe,
      rolls: { [String(foe)]: { total: 20, natural: 18 } },
    });
    expect(who(elowen).temp_hp).toBe(5);

    // 2) Goblin forces a saving throw on Hero; Hero succeeds -> Hero's target-side clause fires!
    startTurn(foe);
    await useAction(db, {
      campaign_id: campaignId,
      actor_id: foe,
      action_name: 'Venom Spray',
      target_id: pc,
      damage_expr: '1d6',
      damage_type: 'poison',
      save_ability: 'con',
      save_dc: 12,
      half_on_save: false,
      rolls: { [String(pc)]: { total: 18, natural: 15 } },
    });
    expect(who(pc).temp_hp).toBe(7);
  });
});

// --- 7. Audit A combat-core fixes -------------------------------------------

describe('Audit A combat-core fixes', () => {
  it('floors Unarmed Strike damage at 0 (not 1) when STR modifier is -1 or lower', async () => {
    const { pc, pcCharId } = await setupCamp({
      pcAbilities: { str: 8, dex: 14, con: 13, int: 12, wis: 10, cha: 15 },
    });
    // Override STR score directly to 8 (-1) and 6 (-2) to verify floor 0 without ability bonuses.
    const row = db.prepare('SELECT abilities_json FROM character WHERE id = ?').get(pcCharId) as { abilities_json: string };
    const abilities = JSON.parse(row.abilities_json) as Record<string, { score: number; mod: number }>;
    abilities.str = { score: 8, mod: -1 };
    db.prepare('UPDATE character SET abilities_json = ? WHERE id = ?').run(JSON.stringify(abilities), pcCharId);
    const str8 = actionsFor(who(pc), combatSheet(db, pcCharId)).find((a) => a.name === 'Unarmed Strike')!;
    expect(str8.damage![0]!.dice).toBe('0');

    abilities.str = { score: 6, mod: -2 };
    db.prepare('UPDATE character SET abilities_json = ? WHERE id = ?').run(JSON.stringify(abilities), pcCharId);
    const str6 = actionsFor(who(pc), combatSheet(db, pcCharId)).find((a) => a.name === 'Unarmed Strike')!;
    expect(str6.damage![0]!.dice).toBe('0');

    abilities.str = { score: 10, mod: 0 };
    db.prepare('UPDATE character SET abilities_json = ? WHERE id = ?').run(JSON.stringify(abilities), pcCharId);
    const str10 = actionsFor(who(pc), combatSheet(db, pcCharId)).find((a) => a.name === 'Unarmed Strike')!;
    expect(str10.damage![0]!.dice).toBe('1');
  });

  it('exempts Tiny grappled creatures from halving drag speed even for a Small mover', async () => {
    const { pc } = await setupCamp({ pcSpecies: 'Halfling' });
    // Ensure PC is Small with 30 ft speed.
    db.prepare("UPDATE combatant SET size = 'S', speed = 30, movement_left = 30 WHERE id = ?").run(pc);
    const rat = (await addCombatant(db, { campaign_id: campaignId, creature: 'Rat', team: 'enemy', x: 5, y: 6 })).combatant_id;
    expect(who(rat).size).toBe('T');

    // Grapple the Tiny rat (force failed save).
    Math.random = () => ZERO;
    startTurn(pc);
    await useAction(db, {
      campaign_id: campaignId,
      actor_id: pc,
      action_name: 'grapple',
      target_id: rat,
      rolls: { [String(rat)]: { total: 2, natural: 1 } },
    });
    expect(who(pc).flags.grappling).toContain(rat);

    // Drag the Tiny rat 25 ft (5 cells): would fail if speed were halved to 15 ft!
    const moved = moveToken(db, { campaign_id: campaignId, combatant_id: pc, to: { x: 10, y: 5 }, waive_reactions: true });
    expect(moved.state.combatants.find((c) => c.id === pc)!.x).toBe(10);
    expect(who(pc).movement_left).toBe(5);
  });

  it('ends Rage and reverts Wild Shape immediately when an incapacitating condition lands (honoring Persistent Rage)', async () => {
    // 1) Level 1 Barbarian: stunned immediately ends Rage, and undo restores it.
    const barb = await setupCamp({ pcClass: 'Barbarian' });
    startTurn(barb.pc);
    await useAction(db, { campaign_id: campaignId, actor_id: barb.pc, action_name: 'rage' });
    expect(who(barb.pc).flags.raging).toBeDefined();

    const stunned = setCombatCondition(db, {
      campaign_id: campaignId,
      combatant_id: barb.pc,
      condition: 'stunned',
      active: true,
    });
    expect(who(barb.pc).flags.raging).toBeUndefined();
    expect(stunned.log.some((e) => /Rage ends: Hero is stunned/.test(e.text))).toBe(true);

    undoLastCombatAction(db, campaignId);
    expect(who(barb.pc).flags.raging).toBeDefined();

    // 2) Level 15 Barbarian with Persistent Rage: stunned keeps Rage, unconscious ends Rage immediately!
    advanceLevel(barb.pcCharId, 15, 'Path of the Berserker');
    setCombatCondition(db, { campaign_id: campaignId, combatant_id: barb.pc, condition: 'stunned', active: true });
    expect(who(barb.pc).flags.raging).toBeDefined();

    const ko = setCombatCondition(db, { campaign_id: campaignId, combatant_id: barb.pc, condition: 'unconscious', active: true });
    expect(who(barb.pc).flags.raging).toBeUndefined();
    expect(ko.log.some((e) => /Rage ends: Hero is unconscious/.test(e.text))).toBe(true);

    // 3) Level 2 Druid in Wild Shape: incapacitated immediately reverts Wild Shape and restores AC/speed/stat_block.
    const druid = await setupCamp({ pcClass: 'Druid' });
    advanceLevel(druid.pcCharId, 2);
    const baseAc = who(druid.pc).ac;
    const baseSpeed = who(druid.pc).speed;
    startTurn(druid.pc);
    await useAction(db, { campaign_id: campaignId, actor_id: druid.pc, action_name: 'wild_shape', option: 'Wolf' });
    expect(who(druid.pc).flags.wild_shape?.form).toBe('Wolf');

    const paralyzed = setCombatCondition(db, {
      campaign_id: campaignId,
      combatant_id: druid.pc,
      condition: 'paralyzed',
      active: true,
    });
    expect(who(druid.pc).flags.wild_shape).toBeUndefined();
    expect(who(druid.pc).stat_block).toBeNull();
    expect(who(druid.pc).ac).toBe(baseAc);
    expect(who(druid.pc).speed).toBe(baseSpeed);
    expect(paralyzed.log.some((e) => /drops the Wolf form: Hero is paralyzed/.test(e.text))).toBe(true);

    undoLastCombatAction(db, campaignId);
    expect(who(druid.pc).flags.wild_shape?.form).toBe('Wolf');
  });

  it('allows Wild Companion to be paid with a spell slot when requested or when Wild Shape uses are exhausted', async () => {
    const druid = await setupCamp({ pcClass: 'Druid' });
    advanceLevel(druid.pcCharId, 2);

    const wildShapeUsed = () =>
      combatSheet(db, druid.pcCharId).features.find((f) => f.mechanics?.resource === 'wild_shape')?.mechanics?.used ?? 0;

    // Explicitly pay with a level 1 spell slot: keeps all Wild Shape uses!
    startTurn(druid.pc);
    await useAction(db, {
      campaign_id: campaignId,
      actor_id: druid.pc,
      action_name: 'Find Familiar',
      spell: 'Find Familiar',
      free_cast: 'wild_companion',
      option: 'Owl',
      slot_level: 1,
    });
    expect(combatSheet(db, druid.pcCharId).spell_slots['1']!.used).toBe(1);
    expect(wildShapeUsed()).toBe(0);
    expect(listCombatants(db, encounter().id).some((c) => /Owl/.test(c.name))).toBe(true);

    // Exhaust all Wild Shape uses, then cast Wild Companion without slot_level -> falls back to spell slot!
    const features = combatSheet(db, druid.pcCharId).features.map((f) =>
      f.mechanics?.resource === 'wild_shape' ? { ...f, mechanics: { ...f.mechanics, used: f.mechanics.max ?? 2 } } : f,
    );
    db.prepare('UPDATE character SET features_json = ? WHERE id = ?').run(JSON.stringify(features), druid.pcCharId);

    startTurn(druid.pc);
    await useAction(db, {
      campaign_id: campaignId,
      actor_id: druid.pc,
      action_name: 'Find Familiar',
      spell: 'Find Familiar',
      free_cast: 'wild_companion',
      option: 'Cat',
    });
    expect(combatSheet(db, druid.pcCharId).spell_slots['1']!.used).toBe(2);
    expect(listCombatants(db, encounter().id).some((c) => /Cat/.test(c.name))).toBe(true);
  });

  it('refuses Reaction spells with Divine Intervention', async () => {
    const cleric = await setupCamp({ pcClass: 'Cleric' });
    advanceLevel(cleric.pcCharId, 10, 'Life Domain');

    // Direct planNamedFreeCast check.
    const shieldSpell = spellFill('Shield', combatSheet(db, cleric.pcCharId))!;
    expect(() =>
      planNamedFreeCast(who(cleric.pc), combatSheet(db, cleric.pcCharId), shieldSpell, 'divine_intervention', undefined),
    ).toThrow(/does not require a Reaction/i);

    // End-to-end useAction check (both on-turn and out-of-turn).
    startTurn(cleric.pc);
    await expect(
      useAction(db, {
        campaign_id: campaignId,
        actor_id: cleric.pc,
        action_name: 'Shield',
        spell: 'Shield',
        free_cast: 'divine_intervention',
      }),
    ).rejects.toThrow(/does not require a Reaction/i);

    await expect(
      useAction(db, {
        campaign_id: campaignId,
        actor_id: cleric.pc,
        action_name: 'Shield',
        spell: 'Shield',
        free_cast: 'divine_intervention',
        out_of_turn: true,
        reason: 'hit by attack',
      }),
    ).rejects.toThrow(/does not require a Reaction/i);

    // Divine Intervention use was not spent.
    const diUsed =
      combatSheet(db, cleric.pcCharId).features.find((f) => f.mechanics?.resource === 'divine_intervention')?.mechanics?.used ?? 0;
    expect(diUsed).toBe(0);
    expect(combatLog(db, encounter().id).filter((e) => e.kind === 'spell_entry')).toHaveLength(0);
    expect(getBattleState(db, campaignId)).not.toBeNull();
  });
});
