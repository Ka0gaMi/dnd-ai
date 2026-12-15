// What each legal action needs from the player, read off the engine's own checks so the window computes no rule.
import { heldInspirationDie, slotsLeft } from '../core/character.js';
import { SKILL_KEYS } from '../core/rules.js';
import type { Db } from '../db/connection.js';
import type { StatBlockAction } from '../srd/data.js';
import { findSpell } from '../srd/lookup.js';
import { playerWords } from './act.js';
import { bonusSwing, findAction, hasProperty, shieldEquipped, weaponAbility, weaponOfAction, type LegalAction } from './actions.js';
import { heavyWeaponSource, hitDiceLeft } from './attack.js';
import { speedZeroBy } from './conditions.js';
import { charmedBy } from './d20.js';
import { spentSlotThisTurn } from './engine-core.js';
import { requireAttackOptions } from './feature-helpers.js';
import {
  CUNNING_STRIKE_COST,
  cunningStrikeCount,
  cunningStrikeOptions,
  findFeatureAction,
  hasFeature,
  hasInvocation,
  heldMetamagic,
  isRaging,
  isWildShaped,
  metamagicCost,
  mysticArcanumLevels,
  resourceMax,
  sneakAttackWeapon,
  TRANSMUTABLE,
  type AttackOptions,
  type CastOptions,
  type FeatureAction,
  type FeatureHandler,
  type FeatureOutcome,
} from './features.js';
import type { FeatureTakes } from './features/types.js';
import { coverBetween, distanceBetween, distanceToPoint, type AoeShape, type CoverResult, type Point } from './grid.js';
import { scrub } from './log-view.js';
import { masteryFor } from './mastery.js';
import { crowdedShot, footprintSizes, reachOf } from './movement.js';
import { perceives } from './perception.js';
import { absentFrom, partySight, playerName } from './player-view.js';
import {
  refuseSurgeUnderLimit,
  requireEconomy,
  requireResource,
  requireSlot,
  requireSlotLevel,
} from './resources.js';
import { sheetAbilityMod, type CombatSheet } from './sheet.js';
import {
  beastForm,
  CHOSEN_DAMAGE_TYPES,
  freeCastOf,
  planCast,
  planNamedFreeCast,
  requireMetamagic,
  spellFill,
  type SpellFill,
} from './spells.js';
import { inPlainSightOf } from './standard-actions.js';
import { encounterMap, type Combatant, type EncounterRow } from './state.js';
import { RESISTANCE_TYPES, spellRequiresTarget, spellTargetCap } from './use-action.js';

/** One value an act-body field takes; null leaves the field out of the body. */
export type NeedValue = string | number | boolean | null | string[] | Record<string, unknown>;

/** One pick in a choice, in words the player reads. */
export interface NeedOption {
  value: NeedValue;
  label: string;
  /** What picking it changes, in words: an upcast's dice, a Cunning Strike's cost. */
  detail?: string;
  /** The most creatures the action reaches with this pick, where it changes the creature field's max. */
  max_targets?: number;
  /** The creature field's candidates with this pick, where they differ from the field's own. */
  candidates?: number[];
}

/** Where an area sits: centred on the chosen point, or starting at the actor and pointed at it. */
export interface NeedArea {
  shape: AoeShape['kind'];
  size_ft: number;
  origin: 'point' | 'self';
}

interface FieldBase {
  /** The act-body field this fills, exactly as `windowActionSchema` names it. */
  field: string;
  label: string;
  required: boolean;
  /** Offered only once another field holds this value: a Metamagic option's own creature. */
  with?: { field: string; value: NeedValue };
  /** Fields that ride along when this one is filled: Brutal Strike's Reckless Attack. */
  sets?: Record<string, NeedValue>;
}

export type NeedField =
  | (FieldBase & { kind: 'creature'; candidates: number[] })
  | (FieldBase & { kind: 'creatures'; min: number; max: number; candidates: number[] })
  | (FieldBase & {
      kind: 'point';
      /** How far from the actor the point may be; null when the engine sets no bound. */
      range_ft: number | null;
      area: NeedArea | null;
      /** The creatures whose square is a point in range, nearest first: a quick way to aim. */
      in_range: number[];
    })
  | (FieldBase & { kind: 'choice'; multiple: number | null; options: NeedOption[] })
  | (FieldBase & { kind: 'number'; min: number; max: number })
  | (FieldBase & { kind: 'toggle'; value: NeedValue })
  | (FieldBase & { kind: 'text'; placeholder: string });

export interface ActionNeeds {
  /** The act kind this is sent as: a swing, a use, a move on the map, or nothing the window sends. */
  kind: 'attack' | 'use' | 'move' | 'none';
  /** Body fields sent as they are, so the window never rebuilds a name from a label. */
  fixed: Record<string, NeedValue>;
  fields: NeedField[];
  /** Why the engine would refuse this right now, in the player's words. */
  unavailable?: string;
  /** Why the window cannot build this action's body; it lists the action as text instead. */
  gap?: string;
}

/** The fight a legal-actions list is read against. */
export interface NeedsFight {
  db: Db;
  encounter: EncounterRow;
  combatants: Combatant[];
}

interface Scene extends NeedsFight {
  actor: Combatant;
  sheet: CombatSheet | null;
  map: ReturnType<typeof encounterMap>;
  /** The living creatures the actor perceives, itself included, nearest first. */
  seen: Combatant[];
  cover: (other: Combatant) => CoverResult;
  /** The Bardic Inspiration die the actor holds, read once. */
  heldDie: () => number | null;
  /** The actions on the list, for Ready's choice. */
  listed: LegalAction[];
}

/** A use that takes nothing but its name, or that the engine would refuse for this reason. */
const plainUse = (fixed: Record<string, NeedValue>, unavailable?: string): ActionNeeds => ({
  kind: 'use',
  fixed,
  fields: [],
  ...(unavailable ? { unavailable } : {}),
});

/** Every legal action with what it needs, the same for both audiences; nothing is spent, logged or rolled. */
export function withNeeds(list: LegalAction[], actor: Combatant, sheet: CombatSheet | null, fight: NeedsFight): LegalAction[] {
  const scene = sceneOf(list, actor, sheet, fight);
  return list.map((action) => ({ ...action, needs: needsOf(scene, action) }));
}

function sceneOf(list: LegalAction[], actor: Combatant, sheet: CombatSheet | null, fight: NeedsFight): Scene {
  const map = encounterMap(fight.encounter);
  const covers = new Map<number, CoverResult>();
  const cover = (other: Combatant): CoverResult => {
    let found = covers.get(other.id);
    if (!found) {
      found = other.id === actor.id ? { cover: 'none', ac_bonus: 0, line_of_sight: true } : coverBetween(map, fight.combatants, actor, other);
      covers.set(other.id, found);
    }
    return found;
  };
  const seen = fight.combatants
    .filter((c) => c.alive && perceives(actor, c))
    .sort((a, b) => distanceBetween(actor, a) - distanceBetween(actor, b) || a.id - b.id);
  let held: number | null | undefined;
  const heldDie = (): number | null => {
    if (held === undefined) held = actor.character_id ? heldInspirationDie(fight.db, fight.encounter.campaign_id, actor.character_id) : null;
    return held;
  };
  return { ...fight, actor, sheet, map, seen, cover, heldDie, listed: list };
}

const foesOf = (s: Scene): Combatant[] => s.seen.filter((c) => c.team !== s.actor.team);
const friendsOf = (s: Scene): Combatant[] => s.seen.filter((c) => c.team === s.actor.team);
const ids = (list: Combatant[]): number[] => list.map((c) => c.id);

/** An engine refusal as the player may read it: no call, no parameter, no number the table hides. */
const refusalWords = (err: unknown): string => scrub(playerWords(err instanceof Error ? err.message : String(err)));

const tryIt = (run: () => void): string | null => {
  try {
    run();
    return null;
  } catch (err) {
    return refusalWords(err);
  }
};

function needsOf(s: Scene, action: LegalAction): ActionNeeds {
  const id = action.id;
  try {
    if (id === 'move') return moveNeeds(s);
    if (id.startsWith('attack:')) return attackNeeds(s, id.slice('attack:'.length));
    if (id.startsWith('cast:')) return spellNeeds(s, id.slice('cast:'.length));
    if (id.startsWith('feature:')) return featureNeeds(s, id.slice('feature:'.length));
    if (id.startsWith('bonus:') || id.startsWith('action:')) {
      const name = id.slice(id.indexOf(':') + 1);
      // The Martial Arts strike is sent as the attack roll it is, and spends the Bonus Action.
      if (s.sheet && bonusSwing(findAction(s.actor, s.sheet, name))) return attackNeeds(s, name);
      return { kind: 'use', fixed: { action_name: name }, fields: [], gap: 'This action names its own targets in its text.' };
    }
    if (id.startsWith('reaction:')) {
      return { kind: 'none', fixed: {}, fields: [], gap: 'A reaction goes off when what triggers it happens, not on your turn.' };
    }
    const standard = standardNeeds(s, id);
    if (standard) return standard;
    return { kind: 'none', fixed: {}, fields: [] };
  } catch (err) {
    // A slip in reading the engine must not cost the battle state: the action is listed as text instead.
    return { kind: 'none', fixed: {}, fields: [], gap: `The window cannot read what this needs (${refusalWords(err)}).` };
  }
}

function moveNeeds(s: Scene): ActionNeeds {
  return {
    kind: 'move',
    fixed: {},
    fields: [
      { kind: 'point', field: 'to', label: 'Where to', required: true, range_ft: s.actor.movement_left, area: null, in_range: [] },
    ],
  };
}

const creatureField = (field: string, label: string, required: boolean, candidates: number[]): NeedField => ({
  kind: 'creature',
  field,
  label,
  required,
  candidates,
});

/** The refusal a required creature field with nobody on it stands for. */
function noCandidates(needs: ActionNeeds, what: string): ActionNeeds {
  const empty = needs.fields.find((f) => f.required && (f.kind === 'creature' || f.kind === 'creatures') && f.candidates.length === 0);
  if (!empty || needs.unavailable) return needs;
  return { ...needs, unavailable: `There is nobody you can choose for ${what} within reach or range.` };
}

// --- the standard actions ------------------------------------------------------------

function standardNeeds(s: Scene, id: string): ActionNeeds | null {
  const fixed = { action_name: id };
  const { actor } = s;
  switch (id) {
    case 'dash':
    case 'disengage':
    case 'utilize':
    case 'stand':
    case 'escape_grapple':
      return plainUse(fixed);
    case 'dodge': {
      const stuck = speedZeroBy(actor.conditions);
      return plainUse(fixed, stuck.length ? `At speed 0 while ${stuck.join(' and ')}, Dodge does nothing.` : undefined);
    }
    case 'hide': {
      const seenBy = inPlainSightOf(s.map, s.combatants, actor).filter((c) => perceives(actor, c));
      return plainUse(
        fixed,
        seenBy.length ? `You are in plain sight of ${seenBy.map((c) => c.name).join(', ')}: hiding needs three-quarters or total cover.` : undefined,
      );
    }
    case 'help': {
      const allies = friendsOf(s).filter((c) => c.id !== actor.id);
      const foes = foesOf(s).filter((c) => distanceBetween(actor, c) <= 5);
      return noCandidates(
        {
          kind: 'use',
          fixed,
          fields: [
            creatureField('target_id', 'Ally to help', true, ids(allies)),
            creatureField('ally_target_id', 'Enemy beside you they will attack (leave out to help with a check)', false, ids(foes)),
          ],
        },
        'Help',
      );
    }
    case 'ready': {
      const options: NeedOption[] = [];
      for (const one of s.listed) {
        const name = one.id.startsWith('attack:')
          ? one.id.slice('attack:'.length)
          : one.id.startsWith('cast:')
            ? one.id.slice('cast:'.length)
            : ['dash', 'disengage', 'dodge', 'help', 'hide'].includes(one.id)
              ? one.label
              : null;
        if (name && !options.some((o) => o.value === name)) options.push({ value: name, label: name });
      }
      return {
        kind: 'use',
        fixed,
        fields: [
          { kind: 'text', field: 'trigger', label: 'When it goes off', required: true, placeholder: 'When the goblin steps into the doorway' },
          { kind: 'choice', field: 'readied_action', label: 'What you ready', required: true, multiple: null, options },
        ],
      };
    }
    case 'grapple':
    case 'shove': {
      const reach = reachOf(s.db, actor);
      const within = foesOf(s).filter(
        (c) => distanceBetween(actor, c) <= reach && footprintSizes(c.size) - footprintSizes(actor.size) <= 1,
      );
      const fields: NeedField[] = [creatureField('target_id', id === 'grapple' ? 'Creature to grab' : 'Creature to shove', true, ids(within))];
      if (id === 'shove') fields.push({ kind: 'toggle', field: 'shove_prone', label: 'Knock it prone instead of pushing it', required: false, value: true });
      return noCandidates({ kind: 'use', fixed, fields }, id === 'grapple' ? 'a grapple' : 'a shove');
    }
    case 'stabilize': {
      const dying = s.seen.filter((c) => {
        if (c.id === actor.id || distanceBetween(actor, c) > 5) return false;
        if (c.hp_current > 0) return c.conditions.includes('unconscious');
        return c.flags.stable !== true;
      });
      return noCandidates({ kind: 'use', fixed, fields: [creatureField('target_id', 'Creature to tend', true, ids(dying))] }, 'first aid');
    }
    case 'no_move':
    case 'death_save':
    case 'incapacitated':
    case 'no_spells':
      return { kind: 'none', fixed: {}, fields: [] };
    case 'release_ready':
      return { kind: 'none', fixed: {}, fields: [], gap: 'A readied action goes off when its trigger happens, not on your turn.' };
    default:
      return null;
  }
}

// --- attacks ---------------------------------------------------------------------------

const CUNNING_NAMES: Record<string, string> = {
  poison: 'Poison',
  trip: 'Trip',
  withdraw: 'Withdraw',
  stealth_attack: 'Stealth Attack',
  daze: 'Daze',
  knock_out: 'Knock Out',
  obscure: 'Obscure',
};

const BRUTAL_NAMES: Record<string, string> = {
  forceful: 'Forceful Blow',
  hamstring: 'Hamstring Blow',
  staggering: 'Staggering Blow',
  sundering: 'Sundering Blow',
};

function attackNeeds(s: Scene, name: string): ActionNeeds {
  const { actor, sheet } = s;
  const fixed = { action_name: name };
  const found = findAction(actor, sheet, name);
  const action = bonusSwing(found) ?? found;
  const melee = action.kind === 'melee_weapon_attack';
  // The same bounds runAttack refuses past: the reach of a melee swing, the long range of a shot.
  const bound = melee ? (action.reach_ft ?? 5) : (action.long_range_ft ?? action.range_ft ?? 30);
  const charmed = (c: Combatant): boolean => actor.conditions.includes('charmed') && charmedBy(s.db, s.encounter, actor, c);
  // An Invisible foe that has not hidden gives its place away by sound, so it may be attacked, at Disadvantage.
  const { marked } = partySight(s.combatants);
  const heard = s.combatants.filter((c) => marked.has(c.id) && c.team !== actor.team && !s.seen.includes(c));
  const candidates = [...foesOf(s), ...heard].filter((c) => distanceBetween(actor, c) <= bound && s.cover(c).line_of_sight && !charmed(c));
  const fields: NeedField[] = [creatureField('target_id', 'Target', true, ids(candidates))];
  if (sheet) fields.push(...attackOptionFields(s, sheet, action, melee, found.kind === 'bonus_action'));
  return noCandidates({ kind: 'attack', fixed, fields }, action.name);
}

/** The options a swing may carry, each offered only where requireAttackOptions and runAttack would take it. */
function attackOptionFields(s: Scene, sheet: CombatSheet, action: StatBlockAction, melee: boolean, bonus = false): NeedField[] {
  const { actor } = s;
  const weapon = weaponOfAction(action.name, sheet);
  const own = masteryFor(sheet, action);
  const { heldDie } = s;
  const swing = (opts: AttackOptions) => ({
    own_turn: true,
    ability: weaponAbility(sheet, weapon),
    has_mastery: own !== null,
    ...(opts.lifedrinker?.heal && actor.character_id ? { hit_dice_left: hitDiceLeft(s.db, s.encounter.campaign_id, actor.character_id) } : {}),
  });
  const accepts = (opts: AttackOptions, mastery?: 'push' | 'sap' | 'slow'): boolean =>
    tryIt(() => requireAttackOptions(sheet, actor, action, opts, mastery, opts.inspiration ? heldDie() : null, swing(opts))) === null;
  const toggle = (field: string, label: string, value: NeedValue = true): NeedField => ({ kind: 'toggle', field, label, required: false, value });
  const out: NeedField[] = [];

  if (!actor.flags.reckless && hasFeature(sheet, 'barbarian-reckless-attack') && accepts({ reckless: true })) {
    out.push(toggle('reckless', 'Reckless Attack'));
  }
  // Brutal Strike's roll mustn't have Disadvantage: a shot with a foe beside the shooter, or a heavy weapon swung too weak, always has.
  const hampered = (!melee && crowdedShot(s.db, s.encounter, actor) !== null) || heavyWeaponSource(sheet, weapon, action, actor) !== null;
  if (!hampered && hasFeature(sheet, 'barbarian-brutal-strike')) {
    const options = (['forceful', 'hamstring', 'staggering', 'sundering'] as const).filter((o) =>
      accepts({ reckless: true, brutal_strike: [o] }),
    );
    if (options.length) {
      out.push({
        kind: 'choice',
        field: 'brutal_strike',
        label: 'Brutal Strike (gives up the Advantage of Reckless Attack)',
        required: false,
        multiple: hasFeature(sheet, 'barbarian-improved-brutal-strike-2') ? 2 : 1,
        options: options.map((o) => ({ value: o, label: BRUTAL_NAMES[o]! })),
        ...(actor.flags.reckless ? {} : { sets: { reckless: true } }),
      });
    }
  }
  // Sneak Attack rides on a Finesse or ranged hit once a turn; Cunning Strike trades its dice away.
  const sneaking = resourceMax(sheet, 'sneak_attack_dice') > 0 && !actor.flags.sneak_attack_used && sneakAttackWeapon(weapon);
  if (sneaking) {
    out.push(toggle('sneak_attack', 'Hold back Sneak Attack for a later swing', false));
    if (hasFeature(sheet, 'rogue-cunning-strike')) {
      const options = cunningStrikeOptions(sheet).filter((o) => accepts({ cunning_strike: [o] }));
      if (options.length) {
        out.push({
          kind: 'choice',
          field: 'cunning_strike',
          label: 'Cunning Strike',
          required: false,
          multiple: cunningStrikeCount(sheet),
          options: options.map((o) => ({ value: o, label: CUNNING_NAMES[o] ?? o, detail: `Costs ${CUNNING_STRIKE_COST[o]}d6 of the Sneak Attack` })),
        });
      }
    }
  }
  const unarmed = !weapon;
  if (hasFeature(sheet, 'monk-stunning-strike') && accepts({ stunning_strike: true })) out.push(toggle('stunning_strike', 'Stunning Strike (1 Focus Point)'));
  const flurry = !bonus && (actor.flags.flurry_strikes ?? 0) > 0 && accepts({ flurry: true });
  if (flurry) out.push(toggle('flurry', 'One of the Flurry of Blows strikes'));
  if (flurry && hasFeature(sheet, 'open-hand-technique')) {
    out.push({
      kind: 'choice',
      field: 'open_hand',
      label: 'Open Hand Technique',
      required: false,
      multiple: null,
      options: [
        { value: 'addle', label: 'Addle: no Opportunity Attacks' },
        { value: 'push', label: 'Push: 15 ft away' },
        { value: 'topple', label: 'Topple: knocked Prone' },
      ],
      sets: { flurry: true },
    });
  }
  if (unarmed && hasFeature(sheet, 'monk-empowered-strikes') && accepts({ empowered_strike: true })) {
    out.push(toggle('empowered_strike', 'Force damage (Empowered Strikes)'));
  }
  if (hasFeature(sheet, 'open-hand-quivering-palm') && accepts({ quivering_palm: true })) {
    out.push(toggle('quivering_palm', 'Quivering Palm (4 Focus Points)'));
  }
  if (hasFeature(sheet, 'fiend-patron-hurl-through-hell') && accepts({ hurl_through_hell: true })) {
    out.push(toggle('hurl_through_hell', 'Hurl Through Hell'));
  }
  // Eldritch Smite lands only on a pact weapon's melee hit, which is what onHit asks of it.
  if (melee && weapon && hasInvocation(sheet, 'Eldritch Smite') && accepts({ eldritch_smite: true })) {
    out.push(toggle('eldritch_smite', 'Eldritch Smite (a Pact Magic slot)'));
  }
  if (melee && weapon && hasInvocation(sheet, 'Lifedrinker') && accepts({ lifedrinker: {} })) {
    const types = ['necrotic', 'psychic', 'radiant'] as const;
    const heal = accepts({ lifedrinker: { heal: true } });
    const options: NeedOption[] = types.map((type) => ({ value: { type }, label: `Lifedrinker: ${type}` }));
    if (heal) options.push(...types.map((type) => ({ value: { type, heal: true }, label: `Lifedrinker: ${type}, and spend a Hit Point Die to heal` })));
    out.push({ kind: 'choice', field: 'lifedrinker', label: 'Lifedrinker', required: false, multiple: null, options });
  }
  if (heldDie() !== null && accepts({ inspiration: true })) out.push(toggle('inspiration', 'Add your Bardic Inspiration die if it would miss'));
  if (accepts({ peerless_aim: true })) out.push(toggle('peerless_aim', 'Peerless Aim'));
  if (!bonus && hasFeature(sheet, 'devotion-sacred-weapon')) {
    if (accepts({ sacred_weapon: true })) out.push(toggle('sacred_weapon', 'Sacred Weapon: bless this weapon (Channel Divinity)'));
    if (accepts({ sacred_radiant: true })) out.push(toggle('sacred_radiant', 'Radiant damage (Sacred Weapon)'));
  }
  if (hasFeature(sheet, 'fighter-tactical-master') && own) {
    const options = (['push', 'sap', 'slow'] as const).filter((o) => accepts({}, o));
    if (options.length) {
      out.push({
        kind: 'choice',
        field: 'mastery_property',
        label: 'Tactical Master: swing with another mastery',
        required: false,
        multiple: null,
        options: options.map((o) => ({ value: o, label: o[0]!.toUpperCase() + o.slice(1) })),
      });
    }
  }
  // A versatile weapon swings two-handed unless a shield is in the other hand.
  if (weapon && hasProperty(weapon, 'versatile') && !shieldEquipped(sheet)) {
    out.push({
      kind: 'choice',
      field: 'grip',
      label: 'Grip',
      required: false,
      multiple: null,
      options: [
        { value: 'two_hands', label: `Two hands (${weapon.two_handed_damage?.damage_dice ?? 'the bigger die'})` },
        { value: 'one_hand', label: `One hand (${weapon.damage?.damage_dice ?? 'the smaller die'})` },
      ],
    });
  }
  if (melee) out.push(toggle('knock_out', 'Knock out instead of killing'));
  if (own?.index === 'push') out.push(toggle('no_push', 'Leave it where it stands (no Push)'));
  const cleave = actor.flags.cleave_ready;
  if (own?.index === 'cleave' && cleave && cleave.weapon === action.name && !actor.flags.cleaved) {
    const first = s.combatants.find((c) => c.id === cleave.target_id);
    // The first target as the party may name it; one left out of the player's copy is not offered at all.
    const sight = partySight(s.combatants);
    if (first && !absentFrom(sight, first.id)) out.push(toggle('cleave_from', `Cleave on from ${playerName(sight, first, true)}`, first.id));
  }
  return out;
}

// --- spells -------------------------------------------------------------------------------

const titled = (word: string): string => word.replace(/_/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());

/** What a casting at this slot does, in words: its dice and how many it reaches. */
function slotWords(fill: SpellFill, cap: number): string {
  const parts: string[] = [];
  if (fill.damage_expr) parts.push(`${fill.damage_expr}${fill.damage_type ? ` ${fill.damage_type}` : ''} damage`);
  if (fill.heal_expr) parts.push(`heals ${fill.heal_expr}`);
  if (cap > 1) parts.push(`up to ${cap} creatures`);
  return parts.join(', ');
}

/** A spell the engine refuses for its own casting time or for the caster's state, in the player's words. */
function castingRefusal(s: Scene, fill: SpellFill): string | null {
  const { actor, sheet } = s;
  if (fill.economy === 'long') return `${fill.name} takes longer than a turn to cast.`;
  if (fill.economy === 'reaction') return `${fill.name} is cast as a Reaction, when what triggers it happens.`;
  if (isRaging(actor)) return 'You cannot cast spells while raging.';
  if (isWildShaped(actor) && !(sheet && hasFeature(sheet, 'druid-beast-spells'))) return 'You cannot cast spells in a Beast form.';
  if (fill.level >= 1 && actor.flags.quickened_this_turn) return 'No level 1+ spell may follow a Quickened Spell on the same turn.';
  return tryIt(() => requireEconomy({ ...actor, flags: { ...actor.flags } }, fill.economy === 'bonus_action' ? 'bonus' : 'action', fill.name));
}

function spellNeeds(s: Scene, name: string): ActionNeeds {
  const { actor, sheet } = s;
  const fixed: Record<string, NeedValue> = { action_name: name, spell: name };
  const base = sheet && findSpell(name) ? spellFill(name, sheet) : null;
  if (!sheet || !base) return { kind: 'use', fixed: { action_name: name }, fields: [], gap: 'A spell written for this table is cast from the chat for now.' };
  const fields: NeedField[] = [];
  let unavailable = castingRefusal(s, base);

  const marking = /hunter.s mark/i.test(base.name);
  const smiting = /^divine smite$/i.test(base.name);
  if (smiting) {
    const ready = actor.flags.smite_ready;
    if (ready) fixed.target_id = ready.target_id;
    else unavailable ??= 'Divine Smite follows a melee hit you land this turn.';
  }

  // The slot: one with a use left at the spell's level or above, or a feature that pays for the casting.
  const capAt = (fill: SpellFill): number => spellTargetCap(fill).cap;
  const slotCaps = new Map<number, number>();
  if (base.level >= 1) {
    const held = Object.keys(sheet.spell_slots).map(Number);
    const arcanum =
      hasFeature(sheet, 'warlock-mystic-arcanum') &&
      mysticArcanumLevels(sheet.level).includes(base.level) &&
      !held.some((level) => level >= base.level);
    if (arcanum) {
      fixed.free_cast = 'mystic_arcanum';
      unavailable ??= tryIt(() => planNamedFreeCast(actor, sheet, { ...base, notes: [] }, 'mystic_arcanum', undefined));
    } else {
      const free = freeCastOf(sheet, base.name);
      const spent = spentSlotThisTurn(actor);
      const options: NeedOption[] = free ? [{ value: null, label: `No slot: ${free.feature}` }] : [];
      for (const [level, slot] of Object.entries(sheet.spell_slots).sort(([a], [b]) => Number(a) - Number(b))) {
        const at = Number(level);
        if (spent || at < base.level || slotsLeft(slot) <= 0) continue;
        const fill = spellFill(base.name, sheet, at)!;
        const cap = capAt(fill);
        slotCaps.set(at, cap);
        const words = slotWords(fill, cap);
        options.push({ value: at, label: `Level ${at} slot (${slotsLeft(slot)} left)`, ...(words ? { detail: words } : {}), max_targets: cap });
      }
      // A slot's reach only matters where a higher one reaches more creatures.
      if (![...slotCaps.values()].some((cap) => cap > 1)) for (const option of options) delete option.max_targets;
      if (options.length === 0) {
        unavailable ??= spent ? 'You have already spent a spell slot this turn.' : `No spell slot of level ${base.level} or higher is left.`;
      } else {
        fields.push({ kind: 'choice', field: 'slot_level', label: 'Spell slot', required: true, multiple: null, options });
      }
    }
  }

  // The engine's own range, after Distant Spell's like have had their say; null is a Self spell.
  let range = base.range_ft;
  try {
    range = planCast(sheet, actor, base, [], { metamagic: [] }, { save_dc: base.save_dc, damage_type: base.damage_type ?? null }).range_ft;
  } catch {
    // A plan that refuses with no Metamagic named leaves the entry's own range.
  }
  const harmful = Boolean(base.attack_roll || base.save_ability || (base.damage_expr && !base.heal_expr) || marking);
  const pool = (harmful ? foesOf(s) : friendsOf(s)).filter((c) => range === null || distanceBetween(actor, c) <= range);
  const sighted = (list: Combatant[]): Combatant[] =>
    base.save_ability || base.attack_roll ? list.filter((c) => s.cover(c).line_of_sight) : list;
  let targets: Combatant[] = [];
  if (base.shape) {
    const origin = base.shape.kind === 'cone' || base.shape.kind === 'line' ? 'self' : 'point';
    const near = s.seen.filter((c) => c.id !== actor.id && distanceBetween(actor, c) <= (range ?? base.shape!.size_ft));
    fields.push({
      kind: 'point',
      field: 'point',
      label: origin === 'self' ? 'Which way it points' : 'Where it is centred',
      required: true,
      range_ft: range,
      area: { shape: base.shape.kind, size_ft: base.shape.size_ft, origin },
      // A Self area centred on a point goes where the caster stands; the engine sets no bound of its own.
      in_range: origin === 'point' && range === null ? [actor.id] : ids(near),
    });
  } else if (
    !smiting &&
    spellRequiresTarget(base, {
      hasEffect: marking || /^(bless|bane|guidance|resistance)$/i.test(base.name),
      hasDamageOrHeal: Boolean(base.damage_expr || base.heal_expr),
      hasShape: false,
    })
  ) {
    targets = sighted(pool);
    const cap = capAt(base);
    const upcasts = [...slotCaps.values()].some((one) => one > 1);
    fields.push(
      cap > 1 || upcasts
        ? { kind: 'creatures', field: 'target_ids', label: 'Targets', required: true, min: 1, max: cap, candidates: ids(targets) }
        : creatureField('target_id', harmful ? 'Target' : 'Creature', true, ids(targets)),
    );
  }

  const chosen = CHOSEN_DAMAGE_TYPES[base.name.toLowerCase()];
  const choice = /^guidance$/i.test(base.name)
    ? { label: 'Skill', values: SKILL_KEYS }
    : /^resistance$/i.test(base.name)
      ? { label: 'Damage type to resist', values: RESISTANCE_TYPES }
      : chosen
        ? { label: 'Damage type', values: [...chosen] }
        : null;
  if (choice) {
    fields.push({
      kind: 'choice',
      field: 'choice',
      label: choice.label,
      required: true,
      multiple: null,
      options: choice.values.map((value) => ({ value, label: titled(value) })),
    });
  }

  fields.push(...metamagicFields(s, sheet, base, targets));
  if (hasFeature(sheet, 'evoker-sculpt-spells') && /evocation/i.test(base.school) && base.shape) {
    fields.push({
      kind: 'creatures',
      field: 'sculpt',
      label: 'Sculpt Spells: allies the spell leaves alone',
      required: false,
      min: 1,
      max: 1 + base.level,
      candidates: ids(friendsOf(s)),
    });
  }
  if (
    hasFeature(sheet, 'evoker-overchannel') &&
    base.damage_expr &&
    base.level >= 1 &&
    base.level <= 5 &&
    base.classes.some((entry) => entry.endsWith('_wizard'))
  ) {
    fields.push({ kind: 'toggle', field: 'overchannel', label: 'Overchannel: maximum damage', required: false, value: true });
  }
  const needs: ActionNeeds = { kind: 'use', fixed, fields, ...(unavailable ? { unavailable } : {}) };
  return noCandidates(needs, base.name);
}

/** The Metamagic a Sorcerer may bend this casting with, each one the engine's plan takes, and what each one asks for. */
function metamagicFields(s: Scene, sheet: CombatSheet, base: SpellFill, targets: Combatant[]): NeedField[] {
  const known = heldMetamagic(sheet);
  if (known.length === 0) return [];
  const first = targets[0];
  const second = targets.find((c) => c.id !== first?.id);
  const spared = friendsOf(s)[0];
  const swapTo = TRANSMUTABLE.find((type) => type !== base.damage_type);
  const options = (name: string): CastOptions => ({
    metamagic: [name],
    ...(/careful/i.test(name) && spared ? { careful_targets: [spared.id] } : {}),
    ...(/twinned/i.test(name) && second ? { twin_target: second.id } : {}),
    ...(/heightened/i.test(name) && first ? { heighten_target: first.id } : {}),
    ...(/transmuted/i.test(name) && swapTo ? { transmute_to: swapTo } : {}),
  });
  const usable = known.filter((name) => {
    try {
      requireMetamagic(sheet, s.actor, [name]);
      const plan = planCast(sheet, s.actor, base, first ? [first] : [], options(name), {
        save_dc: base.save_dc,
        damage_type: base.damage_type ?? null,
      });
      // A cantrip has no higher slot for Twinned Spell to raise it to, which the casting refuses next.
      return !(plan.slot_increase > 0 && base.level === 0);
    } catch {
      return false;
    }
  });
  if (usable.length === 0) return [];
  const allowed = hasFeature(sheet, 'sorcerer-sorcery-incarnate') && s.actor.flags.innate_sorcery ? 2 : 1;
  const out: NeedField[] = [
    {
      kind: 'choice',
      field: 'metamagic',
      label: 'Metamagic',
      required: false,
      multiple: allowed,
      options: usable.map((name) => ({ value: name, label: name, detail: `${metamagicCost(name)} Sorcery Points` })),
    },
  ];
  const has = (name: string): string | undefined => usable.find((one) => new RegExp(name, 'i').test(one));
  const twinned = has('twinned');
  if (twinned) {
    out.push({
      ...creatureField('twin_target', 'Twinned Spell: the second creature', true, ids(targets.filter((c) => c.id !== first?.id))),
      with: { field: 'metamagic', value: twinned },
    });
  }
  const heightened = has('heightened');
  if (heightened) {
    out.push({
      ...creatureField('heighten_target', 'Heightened Spell: who saves with Disadvantage', false, ids(targets.length ? targets : foesOf(s))),
      with: { field: 'metamagic', value: heightened },
    });
  }
  const careful = has('careful');
  if (careful) {
    out.push({
      kind: 'creatures',
      field: 'careful_targets',
      label: 'Careful Spell: who is spared',
      required: true,
      min: 1,
      max: Math.max(1, sheetAbilityMod(sheet, 'cha')),
      candidates: ids(friendsOf(s)),
      with: { field: 'metamagic', value: careful },
    });
  }
  const transmuted = has('transmuted');
  if (transmuted) {
    out.push({
      kind: 'choice',
      field: 'transmute_to',
      label: 'Transmuted Spell: the new damage type',
      required: true,
      multiple: null,
      options: TRANSMUTABLE.filter((type) => type !== base.damage_type).map((value) => ({ value, label: titled(value) })),
      with: { field: 'metamagic', value: transmuted },
    });
  }
  return out;
}

// --- class features --------------------------------------------------------------------------

interface FeatureInput {
  target?: Combatant | null;
  target_ids?: number[];
  option?: string;
  slot_level?: number;
  amount?: number;
  point?: Point;
}

const beastChecks = new Map<string, string | null>();

/** The refusals runFeatureActionCall makes before it writes anything, run on a copy: the outcome, or the reason. */
function probeFeature(
  s: Scene,
  found: { handler: FeatureHandler; action: FeatureAction; option?: string },
  input: FeatureInput,
): { outcome: FeatureOutcome } | { refused: string } {
  const sheet = s.sheet!;
  const actor: Combatant = { ...s.actor, flags: { ...s.actor.flags } };
  const { handler, action } = found;
  try {
    if (handler.index.startsWith('homebrew:') && action.cost) requireResource(sheet, actor, action.cost, action.name);
    // Rage is entered once and kept going after that, which spends nothing.
    if (handler.index === 'barbarian-rage' && isRaging(actor)) return { outcome: { economy: 'bonus_action', text: '' } };
    const named = input.target_ids ?? (input.target ? [input.target.id] : []);
    const outcome = handler.resolve!({
      sheet,
      actor,
      feature: sheet.features.find((f) => f.name === handler.name) ?? { name: handler.name },
      target: input.target ?? null,
      combatants: s.combatants,
      round: s.encounter.round,
      action_id: action.id,
      target_ids: named,
      sees: (other) => !actor.conditions.includes('blinded') && !other.conditions.includes('invisible') && s.cover(other).line_of_sight,
      ...(input.amount === undefined ? {} : { amount: input.amount }),
      ...(input.slot_level === undefined ? {} : { slot_level: input.slot_level }),
      ...(input.point === undefined ? {} : { point: input.point }),
      ...((found.option ?? input.option) ? { option: found.option ?? input.option! } : {}),
    });
    if (outcome.pact_slots) return { refused: `${action.name} is a 1-minute rite and cannot be performed in a fight.` };
    if (outcome.action_effect) return { outcome };
    if (outcome.flags?.action_surged) refuseSurgeUnderLimit(actor, action.name);
    if (outcome.economy === 'action' || outcome.economy === 'bonus_action') {
      requireEconomy(actor, outcome.economy === 'bonus_action' ? 'bonus' : 'action', action.name);
    }
    if (outcome.economy === 'reaction' && actor.reaction_used) return { refused: `${actor.name} has already used their reaction this round.` };
    const costs = outcome.spend ? (Array.isArray(outcome.spend) ? outcome.spend : [outcome.spend]) : [];
    for (const cost of costs) requireResource(sheet, actor, cost, action.name);
    if (outcome.d20_stance?.spend) requireResource(sheet, actor, outcome.d20_stance.spend, action.name);
    if (outcome.spend_slot !== undefined) requireSlot(sheet, actor, outcome.spend_slot, action.name);
    if (outcome.gain_slot !== undefined) requireSlotLevel(sheet, actor, outcome.gain_slot, action.name);
    if (outcome.shape && 'form' in outcome.shape) {
      const key = `${outcome.shape.form}|${outcome.shape.max_cr}|${outcome.shape.fly}`;
      if (!beastChecks.has(key)) {
        const shape = outcome.shape;
        beastChecks.set(key, tryIt(() => beastForm(shape.form, shape)));
      }
      const refused = beastChecks.get(key);
      if (refused) return { refused };
    }
    return { outcome };
  } catch (err) {
    return { refused: refusalWords(err) };
  }
}

/** Who an outcome serves: one that heals or lends something is for the actor's side, one that forces a save is for the other. */
function sideOf(outcome: FeatureOutcome): 'friend' | 'foe' | 'any' {
  if (outcome.save) return 'foe';
  if (outcome.heals || outcome.heal_amount !== undefined || outcome.heal_expr || outcome.inspire || outcome.temp_hp_expr || outcome.remove_conditions) {
    return 'friend';
  }
  return 'any';
}

function featureNeeds(s: Scene, id: string): ActionNeeds {
  const { actor, sheet } = s;
  const fixed: Record<string, NeedValue> = { action_name: id };
  const found = sheet ? findFeatureAction(sheet, id) : null;
  if (!sheet || !found?.handler.resolve) return { kind: 'use', fixed, fields: [], gap: 'The window cannot read what this feature needs.' };
  const takes: FeatureTakes = found.action.takes ?? {};
  const wantsTarget = found.action.targets === 'creature' || found.action.targets === 'ally';
  const pool = wantsTarget ? s.seen : [];
  const fields: NeedField[] = [];
  const passes = (input: FeatureInput): boolean => 'outcome' in probeFeature(s, found, input);
  // With a creature to name, an input passes when the engine takes it with any one of them.
  const passesWithAnyone = (input: FeatureInput): boolean =>
    passes(input) || pool.some((c) => passes({ ...input, target: c, ...(takes.many ? { target_ids: [c.id] } : {}) }));

  // The point first: an area feature is centred on it, and its default is the nearest creature in range.
  let point: Point | undefined;
  if (takes.point) {
    const near = s.seen.filter((c) => distanceToPoint(actor, { x: c.x, y: c.y }) <= takes.point!.range_ft);
    point = near[0] ? { x: near[0].x, y: near[0].y } : { x: actor.x, y: actor.y };
    fields.push({
      kind: 'point',
      field: 'point',
      label: takes.point.label,
      required: true,
      range_ft: takes.point.range_ft,
      area: takes.point.area ? { shape: takes.point.area.kind, size_ft: takes.point.area.size_ft, origin: 'point' } : null,
      in_range: ids(near),
    });
  }
  const at = point ? { point } : {};

  let slot: number | undefined;
  let levels: number[] = [];
  if (takes.slot) {
    levels =
      takes.slot.mode === 'spend'
        ? Object.entries(sheet.spell_slots).filter(([, one]) => slotsLeft(one) > 0).map(([level]) => Number(level))
        : (takes.slot.levels ?? Object.keys(sheet.spell_slots).map(Number));
    levels.sort((a, b) => a - b);
    const open = levels.filter((level) => passesWithAnyone({ ...at, slot_level: level }));
    slot = open[0];
    if (open.length) {
      fields.push({
        kind: 'choice',
        field: 'slot_level',
        label: takes.slot.label,
        required: true,
        multiple: null,
        options: open.map((level) => ({ value: level, label: `Level ${level}` })),
      });
    }
  }
  const sloted = slot === undefined ? {} : { slot_level: slot };

  if (takes.amount && takes.amount.max >= 1) {
    fields.push({ kind: 'number', field: 'amount', label: takes.amount.label, required: false, min: 1, max: takes.amount.max });
  }

  let options: NeedOption[] = [];
  if (takes.option) {
    options = takes.option.options
      .filter((one) => passesWithAnyone({ ...at, ...sloted, option: one.value }))
      .map((one) => ({ value: one.value, label: one.label }));
    if (options.length) {
      fields.push({ kind: 'choice', field: 'option', label: takes.option.label, required: takes.option.required, multiple: null, options });
    }
  }
  const firstOption = takes.option?.required && options[0] ? { option: options[0].value as string } : {};

  // The creatures the engine takes for this action, with the first option, or each option's own where it changes them.
  const judge = (extra: FeatureInput): { list: Combatant[]; outcome: FeatureOutcome | null } => {
    let first: FeatureOutcome | null = null;
    const list = pool.filter((c) => {
      const probe = probeFeature(s, found, { ...at, ...sloted, ...extra, target: c, ...(takes.many ? { target_ids: [c.id] } : {}) });
      if (!('outcome' in probe)) return false;
      const side = sideOf(probe.outcome);
      first ??= probe.outcome;
      return side === 'any' || (side === 'friend') === (c.team === actor.team);
    });
    return { list, outcome: first };
  };
  let effect: FeatureOutcome['action_effect'];
  if (wantsTarget) {
    const judged = judge(firstOption);
    effect = judged.outcome?.action_effect;
    let candidates = judged.list;
    if (effect) candidates = effectCandidates(s, effect, candidates);
    if (takes.option && options.length > 1) {
      for (const one of options) one.candidates = ids(judge({ option: one.value as string }).list);
    }
    const required = !takes.target_optional;
    const many = takes.many ?? (effect?.effect.targets !== undefined && effect.effect.targets > 1 ? effect.effect.targets : undefined);
    fields.push(
      many
        ? { kind: 'creatures', field: 'target_ids', label: 'Creatures', required, min: 1, max: many, candidates: ids(candidates) }
        : creatureField('target_id', found.action.targets === 'ally' ? 'Ally' : 'Creature', required, ids(candidates)),
    );
  } else {
    const probe = probeFeature(s, found, { ...at, ...sloted, ...firstOption });
    effect = 'outcome' in probe ? probe.outcome.action_effect : undefined;
  }
  // A homebrew action's own area, read from its clause: the point it is centred on.
  if (effect?.effect.shape && !takes.point) {
    const shape = effect.effect.shape;
    const range = effect.range_ft;
    const origin = shape.kind === 'cone' || shape.kind === 'line' ? 'self' : 'point';
    fields.splice(0, fields.length, ...fields.filter((f) => f.field !== 'target_id' && f.field !== 'target_ids'));
    fields.push({
      kind: 'point',
      field: 'point',
      label: origin === 'self' ? 'Which way it points' : 'Where it is centred',
      required: true,
      range_ft: range,
      area: { shape: shape.kind, size_ft: shape.size_ft, origin },
      in_range: ids(s.seen.filter((c) => c.id !== actor.id && (range === null || distanceBetween(actor, c) <= range))),
    });
  }

  // What the engine says with the first of everything, so a refusal the window could not see coming is named.
  const target = fields.find((f) => f.field === 'target_id' || f.field === 'target_ids');
  const firstId = target && (target.kind === 'creature' || target.kind === 'creatures') ? target.candidates[0] : undefined;
  const firstTarget = firstId === undefined ? null : (s.combatants.find((c) => c.id === firstId) ?? null);
  const needs: ActionNeeds = { kind: 'use', fixed, fields };
  // The engine's own reason when nothing on offer passes: with no creature first, then with the nearest one.
  const refusalOf = (input: FeatureInput, creatureFirst = false): string | null => {
    const withCreature = pool.slice(0, 1).map((c) => ({ ...input, target: c, ...(takes.many ? { target_ids: [c.id] } : {}) }));
    for (const one of creatureFirst ? [...withCreature, input] : [input, ...withCreature]) {
      const probe = probeFeature(s, found, one);
      if ('refused' in probe) return probe.refused;
    }
    return null;
  };
  if (takes.slot && slot === undefined) {
    needs.unavailable = refusalOf({ ...at, ...(levels[0] === undefined ? {} : { slot_level: levels[0] }) }) ?? 'No spell slot you could spend on this is left.';
  } else if (takes.option?.required && options.length === 0) {
    needs.unavailable = refusalOf({ ...at, ...sloted, option: takes.option.options[0]?.value }) ?? `None of ${found.action.name}'s choices can be taken right now.`;
  } else if (target?.required && firstTarget === null) {
    const refused = refusalOf({ ...at, ...sloted, ...firstOption }, true);
    if (refused) needs.unavailable = refused;
  } else if (!effect?.effect.shape) {
    const probe = probeFeature(s, found, {
      ...at,
      ...sloted,
      ...firstOption,
      ...(firstTarget ? { target: firstTarget, ...(target?.field === 'target_ids' ? { target_ids: [firstTarget.id] } : {}) } : {}),
    });
    if ('refused' in probe) needs.unavailable = probe.refused;
  }
  return noCandidates(needs, found.action.name);
}

/** A homebrew effect's reach: its range, and a line of sight for one that rolls against its target. */
function effectCandidates(s: Scene, effect: NonNullable<FeatureOutcome['action_effect']>, list: Combatant[]): Combatant[] {
  const range = effect.range_ft;
  const sight = effect.effect.kind === 'attack' || effect.effect.save_ability !== undefined;
  const helps = effect.effect.kind === 'heal';
  return list.filter(
    (c) =>
      (range === null || distanceBetween(s.actor, c) <= range) &&
      (!sight || s.cover(c).line_of_sight) &&
      (helps ? c.team === s.actor.team : effect.effect.kind === 'utility' || c.team !== s.actor.team),
  );
}
