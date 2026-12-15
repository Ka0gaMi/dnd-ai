// Combat engine: d20 rolls, advantage and disadvantage, saves and ability checks.
import { rollDice, withoutLuckPool, type Advantage, type RollDetail, type RollType } from '../core/dice.js';
import { awaitPlayerRoll, netAdvantage, playerRollsStep, type RollStep } from '../core/rolls.js';
import { abilityMod, type Ability } from '../core/rules.js';
import type { CreatureStatBlock } from '../srd/data.js';
import type { Db } from '../db/connection.js';
import { conditionRule, exhaustionPenalty, isIncapacitated, speedZeroBy } from './conditions.js';
import {
  autoD20Stance,
  auraSaveBonus,
  checkBonuses,
  checkSources,
  deniesAdvantage,
  hasFeature,
  hasReliableTalent,
  naturalOneReroll,
  saveSources,
  primalKnowledgeOffers,
  primalKnowledgeNote,
  strengthIsBetter,
  type CheckOdds,
  type RollSource,
} from './features.js';
import { hasLineOfSight } from './grid.js';
import { sheetAbilityMod, sheetSaveBonus, sheetSkillBonus, type CombatSheet } from './sheet.js';
import { boostsFor, type ClauseCtx, type RollBoost } from './homebrew.js';
import { playerNotes } from './log-view.js';
import { partySight, playerName } from './player-view.js';
import {
  activeCombatant,
  encounterMap,
  getCombatant,
  listCombatants,
  listEffects,
  saveCombatant,
  type Combatant,
  type EncounterRow,
} from './state.js';
import {
  type PreRoll,
  type RollOutcome,
  signed,
  sheetOf,
  auraSources,
  pcLuck,
  wildShapeSheet,
} from './engine-core.js';
import { spendFeatureCost, spendChosenBoosts } from './resources.js';
import { rollDamage } from './damage-math.js';
import { noteRoll } from './roll-record.js';

export interface D20Context {
  advantage: Advantage;
  /** Every source behind `advantage`, so a player card can re-net the whole list when a boost is added. */
  advantage_sources: Advantage[];
  /** Exhaustion: 2 off every d20 test per level. */
  penalty: number;
  /** What the roller's own features add to the roll: a homebrew clause's flat points. */
  bonus: number;
  /** The part of `bonus` an unidentified item's clauses add, which the player's card shows as "+?". */
  hidden_bonus: number;
  /** The notes those clauses wrote, which the player's copy shows without their number. */
  hidden_notes: string[];
  /** Bless, Bane and Guidance: dice rolled with the d20 and written after its modifier, e.g. "+1d4-1d4". */
  dice: string;
  /** Why the roll came out the way it did, for the fight log. */
  notes: string[];
  /** Set when the roll does not happen at all: a paralyzed creature's STR save simply fails. */
  auto_fail: string | null;
  /** The roller's trait that rerolls a natural 1 (Halfling Luck), for rollD20's reroll_ones. */
  reroll_ones: string | null;
  /** Effect ids with `bonus_die.once` that should be ended once this d20 roll actually resolves. */
  once_bonus_effects?: number[];
  /** Each Advantage and Disadvantage counted in `advantage_sources`, with the note that names it. */
  named_sources: Array<{ advantage: 'advantage' | 'disadvantage'; note: string }>;
  /** The notes as the player may read them: no unseen creature named, nothing told of an unseen target. */
  player_notes: string[];
  /** The named sources as the player may read them, by the same rule. */
  player_named: Array<{ advantage: 'advantage' | 'disadvantage'; note: string }>;
}

/** A roll source with the words the player's copy reads for it, or null where the player is told nothing of it. */
export type D20Source = RollSource & { player_note?: string | null };

interface D20Ask {
  kind: 'attack' | 'save' | 'check';
  ability?: Ability;
  /** The creature being attacked; its own conditions move the attacker's die. */
  target?: Combatant | null;
  distance_ft?: number;
  /** The check or save leans on STR or DEX, so unfamiliar armour weighs on it. */
  str_or_dex?: boolean;
  /** The skill a check uses, which some features key off. */
  skill?: string;
  /** The check carries a proficiency bonus already, which is what Jack of All Trades asks about. */
  proficient?: boolean;
  /** This save is the one keeping a spell's Concentration up: Eldritch Mind gives Advantage on it. */
  concentration?: boolean;
  /** The conditions this save is made to avoid or to end: Brave, Fey Ancestry, Dwarven Resilience. */
  against?: string[];
  /** This check is the initiative roll, which Feral Instinct and Remarkable Athlete move. */
  initiative?: boolean;
  advantage?: Advantage;
  /** Sources only the caller knows: long range, a DM ruling, a homebrew clause. */
  extra?: D20Source[];
  /** Read the Advantage state only: nothing a source costs is paid. */
  dry?: boolean;
  /** The target's own side is left out: its conditions, its Dodge and its defences neither count nor show. */
  target_hidden?: boolean;
}

/** Frightened only bites while the creature that caused it is in sight. */
function frightenedApplies(db: Db, encounter: EncounterRow, roller: Combatant): boolean {
  const effect = listEffects(db, encounter.id).find(
    (e) => e.kind === 'condition' && e.target_id === roller.id && e.name === 'frightened' && e.source_id !== null,
  );
  if (!effect) return true;
  const source = listCombatants(db, encounter.id).find((c) => c.id === effect.source_id);
  if (!source || !source.alive) return false;
  return hasLineOfSight(encounterMap(encounter), roller, source);
}

/** The live, visible creatures a Frightened combatant may not move closer to. */
export function frighteners(db: Db, encounter: EncounterRow, roller: Combatant): Combatant[] {
  if (!roller.conditions.includes('frightened')) return [];
  const combatants = listCombatants(db, encounter.id);
  const map = encounterMap(encounter);
  return listEffects(db, encounter.id)
    .filter((e) => e.kind === 'condition' && e.target_id === roller.id && e.name === 'frightened' && e.source_id !== null)
    .map((e) => combatants.find((c) => c.id === e.source_id))
    .filter((c): c is Combatant => c !== undefined && c.alive && hasLineOfSight(map, roller, c));
}

/** Whether this creature's Charmed condition came from the creature it is about to attack. */
export function charmedBy(db: Db, encounter: EncounterRow, roller: Combatant, target: Combatant): boolean {
  if (!roller.conditions.includes('charmed')) return false;
  return listEffects(db, encounter.id).some(
    (e) => e.kind === 'condition' && e.target_id === roller.id && e.name === 'charmed' && e.source_id === target.id,
  );
}

/** Ends any single-use bonus-die effects consumed by a resolved d20 roll. */
export function consumeBonusEffects(db: Db, encounter: EncounterRow, ids: number[] | undefined): void {
  if (!ids || ids.length === 0) return;
  const stmt = db.prepare('UPDATE effect SET active = 0 WHERE id = ? AND encounter_id = ?');
  for (const id of ids) stmt.run(id, encounter.id);
}

/**
 * Structured `effect.bonus_die` buffs (Bless, Bane, Guidance, or custom dice buffs) plus backwards-compatible
 * fallback for older saved Bless/Bane/Guidance rows without `bonus_die`. Each named spell counts once.
 */
function bonusDice(
  db: Db,
  encounter: EncounterRow,
  roller: Combatant,
  ask: D20Ask,
): { dice: string; notes: string[]; onceIds: number[] } {
  const mine = listEffects(db, encounter.id).filter((e) => e.target_id === roller.id);
  const skillKey = (text: string): string => text.toLowerCase().replace(/[^a-z]/g, '');
  let dice = '';
  const notes: string[] = [];
  const onceIds: number[] = [];
  const seen = new Set<string>();

  for (const effect of mine) {
    const bd = effect.bonus_die;
    if (!bd || !bd.applies_to.includes(ask.kind)) continue;
    const name = effect.name.trim();
    const dedupeKey = /^bless(ed)?(\s*\(.*\))?$/i.test(name)
      ? 'bless'
      : /^bane(\s*\(.*\))?$/i.test(name)
        ? 'bane'
        : /^guidance(\s*\(.*\))?$/i.test(name)
          ? 'guidance'
          : name.toLowerCase();
    if (seen.has(dedupeKey)) continue;
    if (ask.kind === 'check') {
      const requiredSkill = bd.skill ?? (/^guidance\b/i.test(name) ? /\(([^)]+)\)/.exec(name)?.[1] : undefined);
      if (requiredSkill !== undefined) {
        if (!ask.skill || skillKey(requiredSkill) !== skillKey(ask.skill)) continue;
      } else if (/^guidance$/i.test(name)) {
        if (ask.skill) notes.push('Guidance names no skill, so it adds nothing: apply it as "Guidance (Stealth)"');
        continue;
      }
    }
    const clean = bd.dice.trim().replace(/^[+-]/, '');
    if (!clean) continue;
    const signedDie = `${bd.sign < 0 ? '-' : '+'}${clean}`;
    seen.add(dedupeKey);
    dice += signedDie;
    notes.push(`${name}: ${signedDie}`);
    if (bd.once) onceIds.push(effect.id);
  }

  const legacyNames = mine.filter((e) => !e.bonus_die).map((e) => e.name.trim());
  if (ask.kind !== 'check') {
    if (!seen.has('bless') && legacyNames.some((name) => /^bless(ed)?(\s*\(.*\))?$/i.test(name))) {
      seen.add('bless');
      dice += '+1d4';
      notes.push('Bless: +1d4');
    }
    if (!seen.has('bane') && legacyNames.some((name) => /^bane(\s*\(.*\))?$/i.test(name))) {
      seen.add('bane');
      dice += '-1d4';
      notes.push('Bane: -1d4');
    }
  } else if (!seen.has('guidance')) {
    const guidance = legacyNames.filter((name) => /^guidance(\s*\(.*\))?$/i.test(name));
    if (ask.skill && guidance.length > 0) {
      const skill = guidance
        .map((name) => /\(([^)]+)\)/.exec(name)?.[1])
        .find((named) => named && skillKey(named) === skillKey(ask.skill!));
      if (skill) {
        seen.add('guidance');
        dice += '+1d4';
        notes.push(`Guidance (${skill}): +1d4`);
      } else if (guidance.some((name) => !name.includes('('))) {
        notes.push('Guidance names no skill, so it adds nothing: apply it as "Guidance (Stealth)"');
      }
    }
  }

  return { dice, notes, onceIds };
}

/**
 * Everything the 2024 rules do to one d20 before it is rolled: the roller's own conditions, the
 * target's, exhaustion, armour worn without proficiency, and the Help and Dodge flags.
 */
export function d20Context(db: Db, encounter: EncounterRow, roller: Combatant, ask: D20Ask): D20Context {
  const sources: Advantage[] = [ask.advantage ?? 'none'];
  const named: D20Context['named_sources'] =
    ask.advantage && ask.advantage !== 'none'
      ? [{ advantage: ask.advantage, note: `${ask.advantage} passed on the call` }]
      : [];
  const notes: string[] = [];
  // What the player reads: the party's sight names nobody it cannot perceive and tells nothing of an unseen target.
  const sight = partySight(listCombatants(db, encounter.id));
  const shown = (c: { id: number; name: string }, midSentence = false): string => playerName(sight, c, midSentence);
  const playerNamed: D20Context['player_named'] = named.map((one) => ({ ...one }));
  const playerSaid: string[] = [];
  let autoFail: string | null = null;
  const add = (advantage: Advantage, note: string, playerNote: string | null = note): void => {
    sources.push(advantage);
    if (advantage !== 'none') named.push({ advantage, note });
    notes.push(note);
    if (playerNote === null) return;
    if (advantage !== 'none') playerNamed.push({ advantage, note: playerNote });
    playerSaid.push(playerNote);
  };
  const say = (note: string, playerNote: string | null = note): void => {
    notes.push(note);
    if (playerNote !== null) playerSaid.push(playerNote);
  };
  // What an automatic homebrew clause costs, paid here because this is where its source is read. Only
  // the roller's own features carry a spend; nothing in the registry charges a use to somebody else.
  const paid: RollSource[] = [];
  let bonus = 0;
  const bonusSources: RollSource[] = [];
  for (const extra of ask.extra ?? []) {
    add(extra.advantage, extra.note, extra.player_note === undefined ? extra.note : extra.player_note);
    bonus += extra.bonus ?? 0;
    if (extra.bonus) bonusSources.push(extra);
    if (extra.spend) paid.push(extra);
  }

  for (const condition of roller.conditions) {
    const rule = conditionRule(condition);
    if (!rule) continue;
    if (rule.while_source_seen && !frightenedApplies(db, encounter, roller)) continue;
    const self = `${shown(roller)} is ${condition}`;
    if (ask.kind === 'attack' && rule.attack_disadvantage) add('disadvantage', `${roller.name} is ${condition}`, self);
    if (ask.kind === 'attack' && rule.attack_disadvantage_except_grappler && roller.flags.grappled_by !== ask.target?.id) {
      add('disadvantage', `${roller.name} is ${condition} and this is not its grappler`, `${self} and this is not its grappler`);
    }
    if (ask.kind === 'attack' && rule.attack_advantage) add('advantage', `${roller.name} is ${condition}`, self);
    if (ask.kind === 'check' && rule.check_disadvantage) add('disadvantage', `${roller.name} is ${condition}`, self);
    if (ask.initiative && rule.initiative_advantage) add('advantage', `${roller.name} is ${condition}`, self);
    if (ask.initiative && rule.initiative_disadvantage) add('disadvantage', `${roller.name} is ${condition}`, self);
    if (ask.kind === 'save' && ask.ability) {
      if (rule.auto_fail_saves?.includes(ask.ability)) autoFail = `${roller.name} is ${condition}`;
      if (rule.save_disadvantage?.includes(ask.ability)) add('disadvantage', `${roller.name} is ${condition}`, self);
    }
  }
  const target = ask.target;
  // A target the party cannot perceive: its side still moves the real roll, but the player is told none of it.
  const targetUnseen = !!target && sight.unseen.has(target.id);
  const told = (note: string, condition?: string): string | null =>
    !targetUnseen ? note : condition === 'invisible' ? 'the target cannot be seen' : null;
  if (ask.kind === 'attack' && target && !ask.target_hidden) {
    for (const condition of target.conditions) {
      const rule = conditionRule(condition);
      if (!rule) continue;
      if (rule.attacked_advantage) add('advantage', `${target.name} is ${condition}`, told(`${target.name} is ${condition}`, condition));
      if (rule.attacked_disadvantage) add('disadvantage', `${target.name} is ${condition}`, told(`${target.name} is ${condition}`, condition));
      if (rule.attacked_advantage_within_5ft) {
        const close = (ask.distance_ft ?? 0) <= 5;
        const note = `${target.name} is ${condition}${close ? '' : ' and further than 5 ft'}`;
        add(close ? 'advantage' : 'disadvantage', note, told(note, condition));
      }
    }
    // Dodge is lost the moment the dodger is incapacitated or pinned at speed 0.
    if (target.flags.dodging && !isIncapacitated(target.conditions) && speedZeroBy(target.conditions).length === 0) {
      add('disadvantage', `${target.name} is dodging`, told(`${target.name} is dodging`));
    }
    // Stunning Strike saved against: the next attack roll against it has Advantage, spent by spendSapVex.
    if (target.flags.stunning_strike_saved?.advantage) {
      add('advantage', `${target.name} shrugged off a Stunning Strike`, told(`${target.name} shrugged off a Stunning Strike`));
    }
  }
  if (
    ask.kind === 'save' &&
    ask.ability === 'dex' &&
    roller.flags.dodging &&
    !isIncapacitated(roller.conditions) &&
    speedZeroBy(roller.conditions).length === 0
  ) {
    add('advantage', `${roller.name} is dodging`, `${shown(roller)} is dodging`);
  }

  // Staggering Blow: Disadvantage on the next saving throw the creature makes, spent where it is rolled.
  if (ask.kind === 'save' && roller.flags.staggered) add('disadvantage', `${roller.name} was staggered`, `${shown(roller)} was staggered`);

  const help = roller.flags.helped_by;
  if (help && (ask.kind === 'check' || (ask.kind === 'attack' && (help.against_id === undefined || help.against_id === target?.id)))) {
    add('advantage', `${help.name} is helping`, `${shown(help)} is helping`);
  }
  // The mastery properties that ride on the next attack roll: Sap on the one who was hit, Vex on the hitter.
  if (ask.kind === 'attack' && roller.flags.sapped_by) add('disadvantage', `${roller.name} was sapped`, `${shown(roller)} was sapped`);
  if (ask.kind === 'attack' && target && roller.flags.vex_against?.target_id === target.id) {
    add('advantage', `${roller.name} vexed ${target.name} with its last hit`, `${shown(roller)} vexed ${shown(target, true)} with its last hit`);
  }

  const sheet = sheetOf(db, roller);
  let penalty = 0;
  if (sheet && sheet.exhaustion > 0) {
    penalty = exhaustionPenalty(sheet.exhaustion);
    say(`exhaustion ${sheet.exhaustion} (${penalty} to the roll)`);
  }
  if (sheet?.armor_penalty.penalty && (ask.kind === 'attack' || ask.str_or_dex)) {
    add('disadvantage', `${roller.name} is ${sheet.armor_penalty.reason}`, `${shown(roller)} is ${sheet.armor_penalty.reason}`);
  }
  // The class features of whoever is rolling: Danger Sense, Rage, Feral Instinct, Remarkable Athlete.
  if (sheet) {
    const fromFeatures =
      ask.kind === 'save' && ask.ability
        ? saveSources(sheet, {
            actor: roller,
            ability: ask.ability,
            ...(ask.concentration ? { concentration: true } : {}),
            ...(ask.against?.length ? { against: ask.against } : {}),
          })
        : ask.kind === 'check'
          ? checkSources(sheet, {
              actor: roller,
              ability: ask.ability ?? 'dex',
              ...(ask.skill ? { skill: ask.skill } : {}),
              ...(ask.proficient ? { proficient: true } : {}),
              ...(ask.initiative ? { initiative: true } : {}),
            })
          : [];
    for (const source of fromFeatures) {
      add(source.advantage, source.note);
      bonus += source.bonus ?? 0;
      if (source.bonus) bonusSources.push(source);
      if (source.spend) paid.push(source);
    }
  }
  const hiddenSources = sheet ? unknownItemSources(sheet, bonusSources) : [];
  const hiddenBonus = hiddenSources.reduce((sum, source) => sum + (source.bonus ?? 0), 0);
  const hiddenNotes = hiddenSources.map((source) => source.note);
  for (const source of paid) {
    if (!sheet || !roller.character_id || ask.dry) continue;
    spendFeatureCost(db, encounter, roller, sheet, source.spend!, source.feature ?? source.note);
  }
  const { dice, notes: diceNotes, onceIds } = bonusDice(db, encounter, roller, ask);
  for (const note of diceNotes) say(note);
  const rerollOnes = sheet ? naturalOneReroll(sheet, ask.kind) : null;
  const onceField = onceIds.length > 0 ? { once_bonus_effects: onceIds } : {};
  // Elusive: nothing gives an attack roll Advantage against this Rogue unless they are Incapacitated.
  const targetSheet = ask.kind === 'attack' && target && !ask.target_hidden ? sheetOf(db, target) : null;
  if (targetSheet && deniesAdvantage(targetSheet, target!) && sources.includes('advantage')) {
    const elusive = `${target!.name} is Elusive: no attack roll against them has Advantage`;
    say(elusive, told(elusive));
    const limited = sources.filter((source) => source !== 'advantage');
    return {
      advantage: netAdvantage(limited),
      advantage_sources: limited,
      named_sources: named.filter((source) => source.advantage !== 'advantage'),
      player_notes: playerSaid,
      player_named: playerNamed.filter((source) => source.advantage !== 'advantage'),
      penalty,
      bonus,
      hidden_bonus: hiddenBonus,
      hidden_notes: hiddenNotes,
      dice,
      notes,
      auto_fail: autoFail,
      reroll_ones: rerollOnes,
      ...onceField,
    };
  }
  return {
    advantage: netAdvantage(sources),
    advantage_sources: sources,
    named_sources: named,
    player_notes: playerSaid,
    player_named: playerNamed,
    penalty,
    bonus,
    hidden_bonus: hiddenBonus,
    hidden_notes: hiddenNotes,
    dice,
    notes,
    auto_fail: autoFail,
    reroll_ones: rerollOnes,
    ...onceField,
  };
}

/** The sources among these that unidentified items' clauses add: the sheet names such an item by its kind and keeps an opaque key. */
function unknownItemSources(sheet: CombatSheet, sources: RollSource[]): RollSource[] {
  const unknown = new Set(sheet.features.filter((f) => f.source === 'item' && f.shown !== undefined).map((f) => f.name));
  return sources.filter((source) => source.feature !== undefined && unknown.has(source.feature));
}

/** A d20 roll whose natural 1 a trait may have rerolled; the note says so, for the fight log. */
export type D20Roll = RollOutcome & { reroll_note?: string };

/** A pre-roll that may bring the leading d20 pool the player's click rolled, and whether that pool keeps its highest die. */
type PooledPreRoll = PreRoll & { d20_pool?: { dice: number[]; high: boolean } };

/** A d20 roll, or the caller's pre-rolled one passed straight through. */
export function rollD20(
  bonus: number,
  options: {
    advantage?: Advantage;
    dc?: number;
    kind: 'attack' | 'save' | 'check';
    luck_bias?: number;
    /** D20Context.dice: rolled with the d20, so "1d20+5+1d4". */
    dice?: string;
    /** D20Context.reroll_ones: the trait that rerolls a natural 1 on the d20. */
    reroll_ones?: string | null;
  },
  pre?: PooledPreRoll,
): D20Roll {
  const expr = `1d20${signed(bonus)}${options.dice ?? ''}`;
  if (pre) {
    const natural = pre.natural ?? pre.natural_d20 ?? null;
    const given: RollOutcome = { total: pre.total, natural, expr: `${expr} (player roll)`, output: `${pre.total}`, injected: true };
    if (natural !== 1 || !options.reroll_ones) return given;
    // A clicked roll brings its pool, so the other die of Advantage or Disadvantage still counts.
    // A bare total handed in has none, and the new die stands on its own.
    return pre.d20_pool
      ? rerollOne(given, pre.d20_pool.dice, pre.d20_pool.high, options.reroll_ones)
      : rerollOne(given, [1], true, options.reroll_ones);
  }
  const advantage = options.advantage ?? 'none';
  const detail = withoutLuckPool(
    rollDice(expr, {
      advantage,
      dc: options.dc ?? null,
      roll_type: options.kind === 'check' ? 'check' : options.kind,
      luck_bias: options.luck_bias ?? 0,
    }),
  );
  const rolled: RollOutcome = { total: detail.total, natural: detail.natural_d20, expr: detail.expr, output: detail.output, injected: false };
  if (detail.natural_d20 !== 1 || !options.reroll_ones) return rolled;
  const high = advantage === 'none' ? (options.luck_bias ?? 0) > 0 : advantage === 'advantage';
  return rerollOne(rolled, d20Pool(detail), high, options.reroll_ones);
}

/** The faces of the leading d20 pool: the die, one more for Advantage, and any the luck dial added. */
function d20Pool(detail: RollDetail): number[] {
  const first = detail.groups[0];
  return typeof first === 'object' && first !== null ? first.dice.map((die) => die.value) : [1];
}

/**
 * Halfling Luck rerolls the die that came up 1, not the pool: the other dice stand, the pool keeps its
 * higher-or-lower rule, and a Bless die and the modifiers stay as they were.
 */
function rerollOne(rolled: RollOutcome, pool: number[], high: boolean, trait: string): D20Roll {
  const fresh = rollDice('1d20', { roll_type: 'other' }).natural_d20 ?? 1;
  const faces = [...pool];
  faces[Math.max(0, faces.indexOf(1))] = fresh;
  const kept = high ? Math.max(...faces) : Math.min(...faces);
  const total = rolled.total - 1 + kept;
  return { ...rolled, total, natural: kept, reroll_note: `${trait}: the natural 1 is rerolled and the d20 now reads ${kept}, for ${total}` };
}

/**
 * The die the player clicks for their own character: the card goes out, the call waits for it (or for
 * the timeout), and the answer comes back as a pre-roll for the resolver below.
 */
export async function askPlayer(
  db: Db,
  encounter: EncounterRow,
  combatant: Combatant,
  step: RollStep,
  ask: {
    tool: string;
    expr: string;
    /** What the roll is for, never its number: the AC or DC rides in dc alone, shown per dc_disclosure. */
    purpose: string;
    roll_type: RollType;
    dc?: number;
    advantage?: Advantage;
    /** Every source behind `advantage`, kept on the card so a later boost re-nets the whole list. */
    advantage_sources?: Advantage[];
    target_id?: number;
    /** The homebrew clauses this step may be boosted with; the card offers them before it is rolled. */
    boosts_available?: RollBoost[];
    /** Why the dice are what they are, shown beside the expression on the player's card. */
    dice_notes?: string[];
    /** The +N unidentified gear puts in expr, which the card shows as "+?". */
    hidden_bonus?: number;
  },
): Promise<(PooledPreRoll & { output: string }) | undefined> {
  if (!playerRollsStep(db, encounter.campaign_id, combatant.kind === 'pc', step)) return undefined;
  const record = await awaitPlayerRoll(db, {
    expr: ask.expr,
    purpose: ask.purpose,
    dc: ask.dc,
    advantage: ask.advantage,
    ...(ask.advantage_sources?.length ? { advantage_sources: ask.advantage_sources } : {}),
    ...(ask.dice_notes?.length ? { dice_notes: ask.dice_notes } : {}),
    roll_type: ask.roll_type,
    campaign_id: encounter.campaign_id,
    ...(combatant.character_id === null ? {} : { character_id: combatant.character_id }),
    ...(ask.boosts_available?.length ? { boosts_available: ask.boosts_available } : {}),
    ...(ask.hidden_bonus ? { hidden_bonus: ask.hidden_bonus } : {}),
    context: {
      encounter_id: encounter.id,
      tool: ask.tool,
      step,
      actor_id: combatant.id,
      ...(ask.target_id === undefined ? {} : { target_id: ask.target_id }),
    },
  });
  // The card's d20 pool goes back with its keep rule, so a trait that rerolls one die leaves the others standing.
  const pool = record.natural_d20 === null ? [] : d20Pool(record);
  const high = record.advantage === 'none' ? pcLuck(db, encounter, combatant) > 0 : record.advantage === 'advantage';
  return {
    total: record.total,
    natural: record.natural_d20,
    output: record.output,
    ...(pool.length > 1 ? { d20_pool: { dice: pool, high } } : {}),
    ...(record.boosts_chosen?.length ? { boosts_chosen: record.boosts_chosen } : {}),
  };
}

/** The abilities Wild Shape leaves the Druid's own; the Beast lends the other three. */
const MENTAL_ABILITIES: Ability[] = ['int', 'wis', 'cha'];

/**
 * Wild Shape keeps the Druid's Intelligence, Wisdom and Charisma and every skill and saving throw
 * proficiency they have, with their own proficiency bonus; the Beast's own modifier wins where it is
 * higher. This is that comparison, for one d20 modifier.
 */
function wildShapeBonus(
  block: CreatureStatBlock,
  druid: CombatSheet,
  ability: Ability,
  own: number,
  proficient: boolean,
  beast: number,
): number {
  const kept = MENTAL_ABILITIES.includes(ability)
    ? own
    : abilityMod(block.abilities[ability] ?? 10) + (proficient ? druid.proficiency_bonus : 0);
  return Math.max(beast, kept);
}

export function saveBonus(db: Db, combatant: Combatant, ability: Ability): number {
  if (combatant.stat_block) {
    const block = combatant.stat_block;
    const beast = block.saves[ability] ?? abilityMod(block.abilities[ability] ?? 10);
    const druid = wildShapeSheet(db, combatant);
    if (!druid) return beast;
    return wildShapeBonus(block, druid, ability, sheetSaveBonus(druid, ability), druid.saves[ability]?.proficient === true, beast);
  }
  const sheet = sheetOf(db, combatant);
  return sheet ? sheetSaveBonus(sheet, ability) : 0;
}

export interface SaveResult {
  ability: Ability;
  dc: number;
  total: number;
  natural: number | null;
  bonus: number;
  success: boolean;
  advantage: Advantage;
  /** A save a condition fails outright: no die is rolled. */
  auto_fail: string | null;
  notes: string[];
  /** The part of bonus unidentified gear adds, and the notes as the player reads them; the player's log copy uses both. */
  hidden_bonus?: number;
  player_notes?: string[];
}

/**
 * Dark One's Own Luck, declared ahead of the roll it rides on: the 1d10 the warlock bought with a use of
 * the feature is added to the next ability check or saving throw they make, and the declaration is spent.
 */
function darkOnesLuck(
  db: Db,
  encounter: EncounterRow,
  roller: Combatant,
  kind: 'check' | 'save',
): { bonus: number; note: string } | null {
  if (!roller.flags.dark_ones_luck_ready) return null;
  const rolled = rollDice('1d10', { roll_type: 'other' });
  noteRoll(db, encounter, roller, 'other', "Dark One's Own Luck", rolled);
  const fresh = getCombatant(db, encounter.id, roller.id);
  fresh.flags = { ...fresh.flags, dark_ones_luck_ready: undefined };
  saveCombatant(db, fresh);
  roller.flags = fresh.flags;
  return { bonus: rolled.total, note: `Dark One's Own Luck: +${rolled.total} on this ${kind} (${rolled.output})` };
}

/**
 * A D20 Test stance declared ahead of the roll - Indomitable, Disciplined Survivor, Peerless Skill,
 * Stroke of Luck, Boon of Fate - applied to the roll that has just failed. The reroll, the die or the 20
 * lands here, inside the same call, and the use is spent here rather than at the declaration.
 */
export async function applyD20Stance(
  db: Db,
  encounter: EncounterRow,
  roller: Combatant,
  kind: 'attack' | 'check' | 'save',
  rolled: RollOutcome,
  ask: {
    total: number;
    bonus: number;
    dc: number;
    advantage: Advantage;
    advantage_sources?: Advantage[];
    tool: string;
    purpose: string;
    /** D20Context.dice, rolled again with a reroll and kept on a d20 turned into a 20. */
    dice?: string;
    /** The part of bonus unidentified gear adds, kept off the reroll's card. */
    hidden_bonus?: number;
    /** The AC or DC is an unseen creature's, so the reroll's card and row name none. */
    unseen_target?: boolean;
  },
): Promise<{ total: number; natural: number | null; notes: string[] } | null> {
  const sheet = sheetOf(db, roller);
  if (!sheet) return null;
  const declared = roller.flags.d20_stance;
  // A homebrew clause whose prose gives the reroll outright is armed on every roll it fits.
  const stance = declared?.on.includes(kind) ? declared : autoD20Stance(sheet, kind);
  if (!stance) return null;
  const notes: string[] = [];
  let total = ask.total;
  let natural = rolled.natural;
  if (stance.mode === 'set_20') {
    // Only the d20 turns into a 20: a Bless or Bane die rolled beside it stays on the total.
    const die = ask.dice && rolled.natural !== null ? rolled.total - rolled.natural - ask.bonus : 0;
    natural = 20;
    total = 20 + ask.bonus + die;
    notes.push(`${stance.feature}: the die is turned into a 20, for ${total}`);
  } else if (stance.mode === 'add') {
    const die = rollDamage(stance.dice ?? '1d4', false);
    noteRoll(db, encounter, roller, 'other', stance.feature, die);
    total += die.total;
    notes.push(`${stance.feature}: +${die.total} on the roll (${die.output}), for ${total}`);
  } else {
    const bonus = ask.bonus + (stance.bonus ?? 0);
    const pre = await askPlayer(db, encounter, roller, kind === 'attack' ? 'attack' : kind === 'save' ? 'save' : 'check', {
      tool: ask.tool,
      expr: `1d20${signed(bonus)}${ask.dice ?? ''}`,
      purpose: `${stance.feature}: ${ask.purpose} rerolled`,
      roll_type: kind === 'check' ? 'check' : kind,
      ...(ask.unseen_target ? {} : { dc: ask.dc }),
      advantage: ask.advantage,
      ...(ask.advantage_sources?.length ? { advantage_sources: ask.advantage_sources } : {}),
      ...(ask.hidden_bonus ? { hidden_bonus: ask.hidden_bonus } : {}),
    });
    const again = rollD20(
      bonus,
      {
        advantage: ask.advantage,
        dc: ask.dc,
        kind,
        luck_bias: pcLuck(db, encounter, roller),
        dice: ask.dice,
        reroll_ones: naturalOneReroll(sheet, kind),
      },
      pre,
    );
    // An attack's AC may carry the target's unidentified gear, so a rerolled attack's row names none.
    noteRoll(db, encounter, roller, kind, `${stance.feature}: ${ask.purpose} rerolled`, again, {
      dc: kind === 'attack' || ask.unseen_target ? null : ask.dc,
      ...(ask.hidden_bonus ? { hidden_bonus: ask.hidden_bonus } : {}),
    });
    total = again.total;
    natural = again.natural;
    notes.push(
      `${stance.feature}: the roll is made again${stance.bonus ? ` with +${stance.bonus}` : ''} and stands at ${total}`,
    );
    if (again.reroll_note) notes.push(again.reroll_note);
  }
  // Peerless Skill: the Bardic Inspiration is not expended when the roll fails even with the die on it.
  const kept = stance.keep_on_failure === true && total < ask.dc;
  const fresh = getCombatant(db, encounter.id, roller.id);
  fresh.flags = { ...fresh.flags, d20_stance: kept ? stance : undefined };
  saveCombatant(db, fresh);
  roller.flags = fresh.flags;
  if (kept) notes.push(`${stance.feature}: the roll still fails, so the use is not spent.`);
  else if (stance.spend) spendFeatureCost(db, encounter, roller, sheet, stance.spend, stance.feature);
  return { total, natural, notes };
}

/** Indomitable Might: a Strength total below the Barbarian's own Strength score counts as that score. */
function indomitableMight(db: Db, roller: Combatant, ability: Ability, total: number): { total: number; note: string } | null {
  const sheet = sheetOf(db, roller);
  if (!sheet || ability !== 'str' || !hasFeature(sheet, 'barbarian-indomitable-might')) return null;
  const score = sheet.abilities.str?.score ?? 10;
  if (total >= score) return null;
  return { total: score, note: `Indomitable Might: ${total} counts as ${score}, your Strength score` };
}

/**
 * Whether the party may read a save's or check's DC: not when the creature it comes from is one the party cannot
 * perceive. The source is the one the caller names; with none, a save's is the creature whose turn it is and a check's none.
 */
function dcShown(db: Db, encounter: EncounterRow, roller: Combatant, sourceId: number | 'turn' | undefined): boolean {
  if (sourceId === undefined) return true;
  const combatants = listCombatants(db, encounter.id);
  const sight = partySight(combatants);
  if (sight.unseen.size === 0) return true;
  const turn = (db.prepare('SELECT turn_index FROM encounter WHERE id = ?').get(encounter.id) as { turn_index: number } | undefined)?.turn_index;
  const source = sourceId !== 'turn' ? sourceId : turn === undefined ? undefined : activeCombatant(combatants, turn)?.id;
  return source === undefined || source === roller.id || !sight.unseen.has(source);
}

export async function rollSave(
  db: Db,
  encounter: EncounterRow,
  combatant: Combatant,
  ability: Ability,
  dc: number,
  options: {
    advantage?: Advantage;
    coverBonus?: number;
    roll?: PreRoll;
    tool?: string;
    concentration?: boolean;
    /** The conditions the save is made to avoid or to end, for Brave and its kin. */
    against?: string[];
    /** The creature the save is made against, when it is not the one whose turn it is. */
    source_id?: number;
  } = {},
): Promise<SaveResult> {
  const ctx = d20Context(db, encounter, combatant, {
    kind: 'save',
    ability,
    advantage: options.advantage,
    str_or_dex: ability === 'str' || ability === 'dex',
    ...(options.concentration ? { concentration: true } : {}),
    ...(options.against?.length ? { against: options.against } : {}),
  });
  // Aura of Protection: a paladin within 10 ft lends its Charisma modifier to this save.
  const aura = auraSaveBonus(combatant, auraSources(db, encounter));
  const notes = aura ? [...ctx.notes, aura.note] : ctx.notes;
  const bonus =
    saveBonus(db, combatant, ability) +
    (ability === 'dex' ? (options.coverBonus ?? 0) : 0) +
    ctx.penalty +
    ctx.bonus +
    (aura?.bonus ?? 0);
  if (ctx.auto_fail) {
    return {
      ability,
      dc,
      total: 0,
      natural: null,
      bonus,
      success: false,
      advantage: ctx.advantage,
      auto_fail: ctx.auto_fail,
      notes,
    };
  }
  const saveSheet = sheetOf(db, combatant);
  const shown = dcShown(db, encounter, combatant, options.source_id ?? 'turn');
  const saveBoostCtx: Omit<ClauseCtx, 'sheet'> = { kind: 'save', save: ability, ability };
  const saveBoosts = saveSheet ? boostsFor(saveSheet, saveSheet.features, saveBoostCtx) : [];
  const pre =
    options.roll ??
    (await askPlayer(db, encounter, combatant, 'save', {
      tool: options.tool ?? 'use_action',
      expr: `1d20${signed(bonus)}${ctx.dice}`,
      purpose: `Saving throw: ${ability.toUpperCase()}`,
      roll_type: 'save',
      ...(shown ? { dc } : {}),
      advantage: ctx.advantage,
      advantage_sources: ctx.advantage_sources,
      ...(saveBoosts.length ? { boosts_available: saveBoosts } : {}),
      ...(ctx.hidden_bonus ? { hidden_bonus: ctx.hidden_bonus } : {}),
    }));
  // Taken on the card, spent here: the fight log carries the line, and the snapshot can undo it.
  for (const entry of pre?.boosts_chosen?.length
    ? spendChosenBoosts(db, encounter, combatant, saveSheet, pre.boosts_chosen, saveBoostCtx)
    : []) {
    notes.push(entry.text);
  }
  const { reroll_note: lucky, ...rolled } = rollD20(
    bonus,
    {
      advantage: ctx.advantage,
      dc,
      kind: 'save',
      luck_bias: pcLuck(db, encounter, combatant),
      dice: ctx.dice,
      reroll_ones: ctx.reroll_ones,
    },
    pre,
  );
  noteRoll(db, encounter, combatant, 'save', `${ability.toUpperCase()} save`, rolled, { dc: shown ? dc : null, hidden_bonus: ctx.hidden_bonus });
  consumeBonusEffects(db, encounter, ctx.once_bonus_effects);
  // A 1d10 the warlock declared before the roll: it is added here and the declaration is spent.
  const luck = darkOnesLuck(db, encounter, combatant, 'save');
  let total = rolled.total + (luck?.bonus ?? 0);
  let natural = rolled.natural;
  const after = [...notes, ...(lucky ? [lucky] : []), ...(luck ? [luck.note] : [])];
  // Staggering Blow: the Disadvantage was spent on this save, whichever way it went.
  if (combatant.flags.staggered) {
    const fresh = getCombatant(db, encounter.id, combatant.id);
    fresh.flags = { ...fresh.flags, staggered: undefined };
    saveCombatant(db, fresh);
    combatant.flags = fresh.flags;
  }
  const might = indomitableMight(db, combatant, ability, total);
  if (might) {
    total = might.total;
    after.push(might.note);
  }
  if (total < dc) {
    const stance = await applyD20Stance(db, encounter, combatant, 'save', rolled, {
      total,
      bonus,
      dc,
      advantage: ctx.advantage,
      advantage_sources: ctx.advantage_sources,
      tool: options.tool ?? 'use_action',
      purpose: `${ability.toUpperCase()} save`,
      dice: ctx.dice,
      ...(ctx.hidden_bonus ? { hidden_bonus: ctx.hidden_bonus } : {}),
      ...(shown ? {} : { unseen_target: true }),
    });
    if (stance) {
      total = stance.total;
      natural = stance.natural;
      after.push(...stance.notes);
    }
  }
  return {
    ability,
    dc,
    total,
    natural,
    bonus: bonus + (luck?.bonus ?? 0),
    success: total >= dc,
    advantage: ctx.advantage,
    auto_fail: null,
    notes: after,
    ...(ctx.hidden_bonus ? { hidden_bonus: ctx.hidden_bonus, player_notes: playerNotes(after, ctx.hidden_notes) } : {}),
  };
}

/** A skill's bonus made with another ability than its own (Primal Knowledge): that ability's modifier swapped in. */
const skillWith = (sheet: CombatSheet, skill: string, own: Ability, ability: Ability): number =>
  sheetSkillBonus(sheet, skill, own) + (ability === own ? 0 : sheetAbilityMod(sheet, ability) - sheetAbilityMod(sheet, own));

/** An ability check the engine rolls itself: the escape from a grapple, a Stealth check for Hide. */
export async function rollCheck(
  db: Db,
  encounter: EncounterRow,
  combatant: Combatant,
  input: {
    ability: Ability;
    skill?: string;
    dc: number;
    purpose: string;
    tool: string;
    roll?: PreRoll;
    /** The creature whose number the DC is, such as a grappler's escape DC; a fixed DC names none. */
    dc_from?: number;
  },
): Promise<{ total: number; natural: number | null; bonus: number; success: boolean; advantage: Advantage; notes: string[] }> {
  const sheet = sheetOf(db, combatant);
  const shown = dcShown(db, encounter, combatant, input.dc_from);
  const statSkill = combatant.stat_block?.skills[input.skill ?? ''];
  const proficient = input.skill !== undefined && sheet?.skills[input.skill]?.proficient === true;
  // Jack of All Trades and its like: a flat bonus a feature puts on the check itself. Read before the
  // d20 context, which is where a rationed homebrew clause pays for the number this just took.
  const bonusesWith = (ability: Ability) =>
    sheet
      ? checkBonuses(sheet, { actor: combatant, ability, proficient, ...(input.skill ? { skill: input.skill } : {}) })
      : [];
  const askWith = (ability: Ability) => ({
    kind: 'check' as const,
    ability,
    ...(input.skill ? { skill: input.skill } : {}),
    proficient,
    str_or_dex: ability === 'str' || ability === 'dex',
  });
  // Primal Knowledge: a raging holder makes one of five skills as a Strength check when that is the better chance.
  const oddsWith = (ability: Ability): CheckOdds => ({
    bonus: skillWith(sheet!, input.skill!, input.ability, ability) + bonusesWith(ability).reduce((sum, entry) => sum + entry.bonus, 0),
    advantage: d20Context(db, encounter, combatant, { ...askWith(ability), dry: true }).advantage,
    ...(ability === 'str' && hasFeature(sheet!, 'barbarian-indomitable-might') ? { floor: sheet!.abilities.str?.score ?? 10 } : {}),
  });
  const primal =
    sheet !== null &&
    primalKnowledgeOffers(sheet, combatant, input.skill, input.ability) &&
    strengthIsBetter(oddsWith(input.ability), oddsWith('str'), input.dc);
  const ability: Ability = primal ? 'str' : input.ability;
  const bonusFromSheet = sheet
    ? input.skill
      ? skillWith(sheet, input.skill, input.ability, ability)
      : sheetAbilityMod(sheet, ability)
    : abilityMod(combatant.stat_block?.abilities[ability] ?? 10);
  const fromFeatures = bonusesWith(ability);
  const featureBonus = fromFeatures.reduce((sum, entry) => sum + entry.bonus, 0);
  const ctx = d20Context(db, encounter, combatant, askWith(ability));
  // A Druid in a Beast form keeps their mental scores and their proficiencies, the Beast's own when higher.
  const shifted = wildShapeSheet(db, combatant);
  const beastBonus = statSkill ?? abilityMod(combatant.stat_block?.abilities[ability] ?? 10);
  const base =
    shifted && combatant.stat_block
      ? wildShapeBonus(combatant.stat_block, shifted, ability, bonusFromSheet, proficient, beastBonus)
      : (statSkill ?? bonusFromSheet);
  const bonus = base + ctx.penalty + featureBonus;
  const pre =
    input.roll ??
    (await askPlayer(db, encounter, combatant, 'check', {
      tool: input.tool,
      expr: `1d20${signed(bonus)}${ctx.dice}`,
      purpose: input.purpose,
      roll_type: 'check',
      ...(shown ? { dc: input.dc } : {}),
      advantage: ctx.advantage,
      advantage_sources: ctx.advantage_sources,
    }));
  const { reroll_note: lucky, ...rolled } = rollD20(
    bonus,
    {
      advantage: ctx.advantage,
      dc: input.dc,
      kind: 'check',
      luck_bias: pcLuck(db, encounter, combatant),
      dice: ctx.dice,
      reroll_ones: ctx.reroll_ones,
    },
    pre,
  );
  // A foe's Stealth check is made out of the party's sight, so its row is hidden from them.
  noteRoll(db, encounter, combatant, 'check', input.purpose, rolled, { dc: shown ? input.dc : null, stealth: input.skill === 'stealth' });
  consumeBonusEffects(db, encounter, ctx.once_bonus_effects);
  // Reliable Talent: a d20 of 9 or lower counts as a 10 on a check the Rogue is proficient in.
  const talented = sheet !== null && hasReliableTalent(sheet) && proficient && rolled.natural !== null && rolled.natural < 10;
  const luck = darkOnesLuck(db, encounter, combatant, 'check');
  let total = (talented ? rolled.total - rolled.natural! + 10 : rolled.total) + (luck?.bonus ?? 0);
  let natural = rolled.natural;
  const notes = [
    ...(primal ? [primalKnowledgeNote(input.skill!)] : []),
    ...ctx.notes,
    ...fromFeatures.map((entry) => entry.note),
    ...(lucky ? [lucky] : []),
    ...(talented ? [`Reliable Talent: the ${rolled.natural} on the die counts as a 10`] : []),
    ...(luck ? [luck.note] : []),
  ];
  const might = indomitableMight(db, combatant, ability, total);
  if (might) {
    total = might.total;
    notes.push(might.note);
  }
  if (total < input.dc) {
    const stance = await applyD20Stance(db, encounter, combatant, 'check', rolled, {
      total,
      bonus,
      dc: input.dc,
      advantage: ctx.advantage,
      advantage_sources: ctx.advantage_sources,
      tool: input.tool,
      purpose: input.purpose,
      dice: ctx.dice,
      ...(shown ? {} : { unseen_target: true }),
    });
    if (stance) {
      total = stance.total;
      natural = stance.natural;
      notes.push(...stance.notes);
    }
  }
  return {
    total,
    natural,
    bonus: bonus + (luck?.bonus ?? 0),
    success: total >= input.dc,
    advantage: ctx.advantage,
    notes,
  };
}
