// The shapes of a class feature handler and of the questions the engine asks it.
import type { Advantage } from '../../core/dice.js';
import type { Ability } from '../../core/rules.js';
import type { SpellEffect } from '../../core/mechanics.js';
import type { EquipmentData, StatBlockAction } from '../../srd/data.js';
import type { AoeShape, Point } from '../grid.js';
import type { CombatSheet, SheetFeature } from '../sheet.js';
import type { Combatant, CombatFlags, Effect } from '../state.js';

export type FeatureActionKind = 'action' | 'bonus_action' | 'reaction' | 'free';

/** How a feature resource comes back: on a short rest, on a long one, or never at all. */
export type ResourcePeriod = 'short' | 'long' | 'never';

/** Brutal Strike: the two effects at level 9, and the two Improved Brutal Strike adds at 13. */
export type BrutalStrikeOption = 'forceful' | 'hamstring' | 'staggering' | 'sundering';

/** Cunning Strike: the three effects at level 5, Supreme Sneak's Stealth Attack at 9, and Devious Strikes' three at 14. */
export type CunningStrikeOption = 'poison' | 'trip' | 'withdraw' | 'stealth_attack' | 'daze' | 'knock_out' | 'obscure';

/** What each Cunning Strike effect costs in Sneak Attack dice. */
export const CUNNING_STRIKE_COST: Record<CunningStrikeOption, number> = {
  poison: 1,
  trip: 1,
  withdraw: 1,
  stealth_attack: 1,
  daze: 2,
  obscure: 3,
  knock_out: 6,
};

/** The Cunning Strike effects Devious Strikes adds at Rogue level 14. */
export const DEVIOUS_STRIKES: CunningStrikeOption[] = ['daze', 'knock_out', 'obscure'];

/** The Cunning Strike effects the SRD has no condition for: the engine states them, the DM enforces them. */
export const CUNNING_STRIKE_DM_APPLIED: Partial<Record<CunningStrikeOption, string>> = {};

/**
 * A D20 Test stance, declared before the roll the way Uncanny Dodge is declared before the blow: the
 * engine applies it to the next roll of that kind that fails, and the use is spent there, not here.
 */
export interface D20Stance {
  feature: string;
  /** reroll: roll again and keep it. add: add these dice to the total. set_20: the d20 becomes a 20. */
  mode: 'reroll' | 'add' | 'set_20';
  on: Array<'attack' | 'check' | 'save'>;
  /** What the new roll carries on top: Indomitable's Fighter level. */
  bonus?: number;
  /** The dice 'add' rolls: a Bardic Inspiration die, Boon of Fate's 2d4. */
  dice?: string;
  /** What firing costs; it is spent when the stance fires, and refused at the declaration. */
  spend?: FeatureCost;
  /** Peerless Skill: the use comes back when the roll fails even with the die on it. */
  keep_on_failure?: boolean;
}

/** A class resource and how much of it one use costs. */
export interface FeatureCost {
  resource: string;
  amount: number;
}

/** An action the registry puts in front of the DM, taken with use_action {action_name: id}. */
export interface FeatureAction {
  id: string;
  kind: FeatureActionKind;
  name: string;
  hint: string;
  cost?: FeatureCost;
  targets?: 'self' | 'creature' | 'ally';
  /**
   * What the use costs once the resource in cost is gone: Intimidating Presence's use of Rage, Holy
   * Nimbus's level 5 spell slot. The action stays on offer at 0 uses for as long as this is affordable.
   */
  fallback?: { label: string; affordable: boolean };
  /** Taken only with no fight running (Magical Cunning's rite), so a fight's legal actions leave it out. */
  outside_combat?: boolean;
  /** What one use asks of the player beyond `targets`, for the window to offer before it is sent. */
  takes?: FeatureTakes;
}

/** The inputs a feature action reads from the act body; the engine still judges every value sent. */
export interface FeatureTakes {
  /** A choice the engine reads from `option`; an optional one has a default of its own. */
  option?: { label: string; required: boolean; options: Array<{ value: string; label: string }> };
  /** A spell slot level in `slot_level`: one to spend, or one the action creates. */
  slot?: { label: string; mode: 'spend' | 'gain'; levels?: number[] };
  /** A count from 1 to max in `amount`: Lay On Hands' points, Nature Magician's uses. */
  amount?: { label: string; max: number };
  /** A point within range_ft in `point`, and the area centred on it. */
  point?: { label: string; range_ft: number; area?: AoeShape };
  /** The creature may be left out: the action then falls on its taker or on whoever it reaches. */
  target_optional?: boolean;
  /** Up to this many creatures, named together in `target_ids`. */
  many?: number;
}

/** The flags the player sets on one attack; everything unconditional applies itself. */
export interface AttackOptions {
  /** Barbarian: Advantage on Strength attacks until your next turn, and Advantage on attacks against you. */
  reckless?: boolean;
  /** Rogue: false keeps the once-per-turn Sneak Attack back for a better swing. */
  sneak_attack?: boolean;
  /** Monk: spend a Focus Point on a hit to try to stun. */
  stunning_strike?: boolean;
  /** Barbarian 9: give up the Advantage on this swing for 1d10 and an effect, or two of them at 17. */
  brutal_strike?: BrutalStrikeOption | BrutalStrikeOption[];
  /** Rogue 5: Sneak Attack dice traded for these effects, at the die cost each one lists. */
  cunning_strike?: CunningStrikeOption[];
  /** Monk 17: spend 4 Focus Points on an Unarmed Strike to set the lethal vibrations going. */
  quivering_palm?: boolean;
  /** Warlock 14: try to hurl the creature you just hit through the Lower Planes. */
  hurl_through_hell?: boolean;
  /** Monk 6: an Unarmed Strike deals Force damage instead of its own type. */
  empowered_strike?: boolean;
  /** Monk 2: this swing is one of the Unarmed Strikes a Flurry of Blows bought. */
  flurry?: boolean;
  /** Paladin 3: this attack of the Attack action spends a Channel Divinity to bless the weapon first. */
  sacred_weapon?: boolean;
  /** Warlock: spend a Pact Magic slot on this pact-weapon hit (Eldritch Smite). */
  eldritch_smite?: boolean;
  /** The attacker holds a Bardic Inspiration die and adds it if the roll would otherwise miss. */
  inspiration?: boolean;
  /** Boon of Combat Prowess: turn this attack into a hit if it misses, once until your next turn starts. */
  peerless_aim?: boolean;
  /** Monk 3, Warrior of the Open Hand: what this Flurry of Blows hit does to its target. */
  open_hand?: OpenHandOption;
  /** Warlock invocation: Lifedrinker's damage type (Necrotic when unsaid), and a Hit Point Die spent to heal. */
  lifedrinker?: { type?: LifedrinkerType; heal?: boolean };
  /** Paladin 3: a hit with the weapon Sacred Weapon blessed deals Radiant damage instead of its own type. */
  sacred_radiant?: boolean;
}

/** Open Hand Technique's three effects. */
export type OpenHandOption = 'addle' | 'push' | 'topple';

/** The damage types Lifedrinker may deal. */
export type LifedrinkerType = 'necrotic' | 'psychic' | 'radiant';

/** What the registry is told about the holder of a feature. */
export interface FeatureCtx {
  sheet: CombatSheet;
  actor: Combatant;
  /** The row on the sheet, so a handler can read the number the level table gave it. */
  feature: SheetFeature;
}

export interface AttackAsk extends FeatureCtx {
  target: Combatant;
  action: StatBlockAction;
  weapon: EquipmentData | undefined;
  /** The ability the swing uses, which is what Rage and Reckless Attack key off. */
  ability: Ability;
  melee: boolean;
  distance_ft: number;
  combatants: Combatant[];
  effects: Effect[];
  options: AttackOptions;
  /** The swing is made out of turn: a reaction, a readied attack or a DM ruling. */
  out_of_turn?: boolean;
  /** The swing is an opportunity attack on a creature leaving this attacker's reach (opportunityAttackOn). */
  opportunity_attack?: boolean;
}

export interface HitAsk extends AttackAsk {
  advantage: Advantage;
  critical: boolean;
  damage_type: string | null;
  /** The target's hit points before this swing landed: Colossus Slayer asks whether it was already hurt. */
  target_hp_before: number;
  roll: { natural: number | null; total: number; dc: number; success: boolean };
}

/** An attack roll made against the holder: who makes it, and whether the engine knows it as an opportunity attack. */
export interface DefenceAsk extends FeatureCtx {
  attacker?: Combatant;
  opportunity_attack?: boolean;
}

export interface SaveAsk extends FeatureCtx {
  ability: Ability;
  /** The save is the one that keeps a spell's Concentration up, which Eldritch Mind cares about. */
  concentration?: boolean;
  /** The conditions this save is made to avoid or to end, which Brave and Fey Ancestry key off. */
  against?: string[];
}

export interface CheckAsk extends FeatureCtx {
  ability: Ability;
  skill?: string;
  /** Initiative is a DEX check the registry treats specially. */
  initiative?: boolean;
  /** The check already carries a proficiency bonus, which is what Jack of All Trades asks about. */
  proficient?: boolean;
}

export interface DamageTakenAsk extends FeatureCtx {
  attacker: Combatant;
  damage: number;
  damage_type: string | null;
  distance_ft: number;
}

/** One reason a d20 moved, in the words the fight log prints. */
export interface RollSource {
  advantage: Advantage;
  note: string;
  /** The feature behind it, for the resource its use is spent from. */
  feature?: string;
  /** A flat bonus on the roll: what a homebrew clause adds to an attack, the way Archery would. */
  bonus?: number;
  /** What applying it costs; the engine spends it where the roll is made. */
  spend?: FeatureCost;
}

interface RiderBase {
  feature: string;
  note: string;
  /** The exact call the note's plain words stand for; it goes to the DM and never to the player's log. */
  dm_note?: string;
  /** Set when the engine could not run it: why it is the DM's to apply, for the reminders in the reply. */
  reminder?: string;
  /** The resource this rider costs; the engine spends it and says so in the log. */
  spend?: FeatureCost;
  /** A spell slot of this level the rider burns: Eldritch Smite, and nothing else. */
  spend_slot?: number;
  /** "One damage roll of that spell": the rider lands on the first target only, however many there are. */
  once_per_cast?: boolean;
}

/**
 * How long a condition a hit leaves runs, in the SRD's own words. Three of them close on a turn edge,
 * and whose edge it is decides everything: "its next turn" is the target's, "your next turn" the
 * source's. The engine keys each window to the creature the text names.
 */
export type RiderWindow =
  | 'start_of_your_next_turn'
  | 'end_of_your_next_turn'
  | 'end_of_its_next_turn'
  | 'minute'
  | 'manual';

/** What a feature adds to a hit, as data the engine resolves. */
export type HitRider =
  | (RiderBase & { kind: 'damage'; dice: string; damage_type: string | null })
  | (RiderBase & {
      kind: 'save';
      ability: Ability;
      dc: number;
      condition: string;
      ends: RiderWindow;
      /** What the target suffers on a successful save, in words. */
      on_success?: string;
      /** Flags a successful save still leaves on the target: Stunning Strike's halved Speed and Advantage. */
      on_success_flags?: Partial<CombatFlags>;
      /** Damage a failed save takes on top of the condition: Hurl Through Hell's 8d10. */
      damage?: { expr: string; type: string; unless_type?: string };
    })
  | (RiderBase & { kind: 'condition'; condition: string; ends: RiderWindow; rounds?: number })
  | (RiderBase & { kind: 'stance'; flags: Partial<CombatFlags>; on: 'self' | 'target' })
  | (RiderBase & { kind: 'temp_hp'; amount: number; on: 'self' })
  | (RiderBase & { kind: 'push'; ft: number })
  /** A save that drives the target away on a failure: Open Hand Technique's Push. */
  | (RiderBase & { kind: 'save_push'; ability: Ability; dc: number; ft: number })
  /** Movement for the attacker; no_opportunity_attacks pays it into the budget that provokes none. */
  | (RiderBase & { kind: 'move'; ft: number; no_opportunity_attacks?: boolean })
  /** A save that, failed, holds the target to one of move, action or Bonus Action on its next turn: Daze. */
  | (RiderBase & { kind: 'save_turn_limit'; ability: Ability; dc: number; limit: string })
  /** One Hit Point Die spent, rolled and healed with the CON modifier, at least 1: Lifedrinker. */
  | (RiderBase & { kind: 'hit_die_heal' })
  | (RiderBase & { kind: 'note' });

/** What the registry is told about a spell being cast, off the entry the engine filled in. */
export interface SpellInfo {
  name: string;
  level: number;
  /** The slot the casting spends; null for a cantrip or a casting a feature pays for. */
  slot_level: number | null;
  school: string;
  damage_type: string | null;
  attack_roll: boolean;
  save_ability?: Ability;
  concentration: boolean;
  range_ft: number | null;
  /** The class lists the spell is on, as the SRD entry carries them ("srd-2024_wizard"). */
  classes: string[];
}

/** What the player asked for on this casting, beyond the spell itself. */
export interface CastOptions {
  /** Metamagic options named for this casting; the engine has already checked they are known and paid for. */
  metamagic: string[];
  /** Sculpt Spells: the creatures carved out of the evocation. */
  sculpt?: number[];
  /** Careful Spell: the creatures the caster protects. */
  careful_targets?: number[];
  /** Twinned Spell: the second creature. */
  twin_target?: number;
  /** Heightened Spell: the creature that saves with Disadvantage. */
  heighten_target?: number;
  /** Transmuted Spell: the damage type the spell deals instead. */
  transmute_to?: string;
}

export interface CastAsk extends FeatureCtx {
  spell: SpellInfo;
  targets: Combatant[];
  options: CastOptions;
}

/** What a feature does to a casting before it happens, as data the engine applies. */
export type CastModifier = RiderBase &
  (
    | { kind: 'economy'; economy: FeatureActionKind }
    | { kind: 'range'; multiplier?: number; least_ft?: number }
    | { kind: 'save_dc'; bonus: number }
    | { kind: 'attack_bonus'; bonus: number }
    | { kind: 'attack_advantage' }
    | { kind: 'reroll_attack' }
    | { kind: 'extra_target'; target_id: number; within_ft?: number }
    | { kind: 'slot_level'; increase: number }
    | { kind: 'duration'; multiplier: number; concentration_advantage?: boolean }
    | { kind: 'save_disadvantage'; target_id: number }
    | { kind: 'auto_success'; target_ids: number[] }
    | { kind: 'damage_type'; to: string }
    | { kind: 'reroll_damage'; dice: number }
    | { kind: 'note' }
  );

export interface SpellDamageAsk extends FeatureCtx {
  spell: SpellInfo;
  target: Combatant;
  damage_type: string | null;
}

export interface HealAsk extends FeatureCtx {
  spell: SpellInfo;
  target: Combatant;
  amount: number;
}

/** Hit points a feature adds to a spell's healing, and the ones it pours back into the caster. */
export interface HealRider {
  feature: string;
  note: string;
  bonus?: number;
  self_heal?: number;
  /** What the extra healing costs; the engine spends it where the healing lands. */
  spend?: FeatureCost;
  /** A rationed rider lands on the first creature the casting heals, however many it heals. */
  once_per_cast?: boolean;
}

export interface SaveSucceededAsk extends FeatureCtx {
  spell: SpellInfo;
  target: Combatant;
  /** The spell attack missed rather than the save succeeding; Potent Cantrip covers both. */
  missed: boolean;
  roll?: { natural: number | null; total: number; dc: number; success: boolean };
}

/** What a creature that got out of the way takes anyway: Potent Cantrip's half damage. */
export interface DamageMitigation {
  feature: string;
  note: string;
  take: 'half';
}

export interface KillAsk extends FeatureCtx {
  victim: Combatant;
  distance_ft: number;
  /** The holder of the feature struck the blow; false when somebody else did. */
  by_me: boolean;
}

/** A reaction the result offers; the DM takes it with use_action {action_name, out_of_turn: true}. */
export interface ReactionOffer {
  action: string;
  name: string;
  hint: string;
  /** The combatant who may take it: the one hit, or a bard watching (Cutting Words). */
  holder_id: number;
}

/** A save a feature's own action forces on the creatures it names, resolved by the engine. */
export interface FeatureSave {
  ability: Ability;
  dc: number;
  target_ids: number[];
  damage_expr?: string;
  damage_type?: string;
  half_on_save?: boolean;
  /** What a failed save leaves on the creature. */
  conditions?: string[];
  ends?: 'start_of_next_turn' | 'minute' | 'manual';
  /** The conditions end the moment the creature takes damage, however long it had left: Turn Undead. */
  ends_on_damage?: boolean;
  /** While the condition lasts, the creature may only move, take an action or take a Bonus Action on its turns: Abjure Foes. */
  turn_limit?: boolean;
  /** The creature repeats the save at the end of each of its turns: Intimidating Presence. */
  repeat_save?: boolean;
  /** Damage every creature that failed takes on top of the save's own: Sear Undead. */
  extra_expr?: string;
  extra_type?: string;
  extra_note?: string;
}

/** Everything a feature's own action does, as data; the engine applies it inside its snapshot. */
export interface FeatureOutcome {
  economy: FeatureActionKind;
  text: string;
  /** Which feature it came from, for the hooks that have no action of their own to name. */
  feature?: string;
  /** What the use costs; an array when it costs two resources at once, as Wild Resurgence does. */
  spend?: FeatureCost | FeatureCost[];
  /** A saving throw the action forces: Divine Spark, Turn Undead, Land's Aid. */
  save?: FeatureSave;
  /** Hit points poured into named creatures: Preserve Life, Land's Aid, Divine Spark. */
  heals?: Array<{ target_id: number; amount?: number; expr?: string }>;
  /** Flags left on the action's target rather than on its taker. */
  target_flags?: Partial<CombatFlags>;
  /** A Bardic Inspiration die handed to a creature, which its own sheet then carries. */
  inspire?: { target_id: number; die: number };
  /** Uses handed back to another class resource: Font of Inspiration, Wild Resurgence. */
  restore_resource?: { key: string; amount: number };
  /** A spell slot of this level the feature burns, and one it hands back. */
  spend_slot?: number;
  gain_slot?: number;
  /** Temporary hit points with no dice behind them: Wild Shape's, which is the Druid's level. */
  temp_hp_amount?: number;
  /** Wild Shape: the Beast form to take, or the way back out of one. */
  shape?: { form: string; max_cr: number; fly: boolean } | { revert: true };
  /** Hit points restored to the action's target, which is the actor when it touches itself. */
  heal_expr?: string;
  heal_amount?: number;
  temp_hp_expr?: string;
  flags?: Partial<CombatFlags>;
  /** Standard actions the feature takes for free: Cunning Action, Patient Defense, Step of the Wind. */
  standard?: string[];
  /** Feet of movement the feature hands out on top of what is left. */
  movement_ft?: number;
  /** The movement_ft provokes no Opportunity Attacks: it goes into the mover's no_oa_move_ft budget too. */
  movement_no_opportunity_attacks?: boolean;
  /** Conditions lifted off the actor, by name. */
  remove_conditions?: string[];
  /** A condition the feature puts on its own taker: Nature's Veil's Invisible. */
  self_condition?: { name: string; rounds: number };
  /** A stance on the next failed D20 Test: Indomitable, Peerless Skill, Stroke of Luck. */
  d20_stance?: D20Stance;
  /** Every expended Focus Point back: Uncanny Metabolism, and nothing else. */
  restore_focus?: boolean;
  /** Expended Pact Magic slots back outside a fight: half the maximum rounded up, or all (Magical Cunning). */
  pact_slots?: 'half' | 'all';
  /** Heroic Inspiration for the player character: Heroic Warrior, and nothing else. */
  grant_inspiration?: boolean;
  /** The target's damage traits, read out: Hunter's Lore. */
  read_traits?: boolean;
  notes?: string[];
  /** The exact call the outcome's plain words stand for; DM-only. */
  dm_note?: string;
  /** A homebrew action's spell-shaped payload, resolved by the combat action runner rather than here. */
  action_effect?: {
    effect: SpellEffect;
    concentration: boolean;
    duration_rounds: number | null;
    range_ft: number | null;
  };
}

export interface ResolveAsk extends FeatureCtx {
  target: Combatant | null;
  combatants: Combatant[];
  round: number;
  /** The cell an area feature is centred on: Land's Aid, and nothing else. */
  point?: Point;
  /** The spell slot the feature burns or creates: Font of Magic, Font of Inspiration, Wild Resurgence. */
  slot_level?: number;
  /** Which of the handler's actions was taken, for a feature that offers more than one. */
  action_id: string;
  /** How many hit points a Lay On Hands touch pours out. */
  amount?: number;
  /** Which of a feature's options the DM chose: "dash", "poison", the weapon a Sacred Weapon blesses. */
  option?: string;
  /** Every creature the call named, target first: Abjure Foes. */
  target_ids?: number[];
  /** Whether the actor can see that creature: line of sight, the actor not Blinded, the creature not Invisible. */
  sees?: (other: Combatant) => boolean;
  /** The use is taken out of turn, as a reaction or a DM ruling. */
  out_of_turn?: boolean;
}

/** What a feature puts on the sheet rather than on a roll; the AC and the speed live in character.ts. */
export interface FeaturePassive {
  /** Damage types the holder resists while the feature is running. */
  resistances?: string[];
  /** Conditions the feature keeps off its holder. */
  condition_immunities?: string[];
}

export interface FeatureHandler {
  /** The SRD feature index this handler is filed under. */
  index: string;
  name: string;
  /** The SRD class index the feature belongs to; a subclass feature is filed under its parent class. */
  class?: string;
  /** The SRD species index a species trait belongs to; a species handler has no class. */
  species?: string;
  level: number;
  /** What the engine leaves to the DM; a feature that is applied in part names only the part it leaves. */
  dm_applied?: string;
  /** The resource the feature spends, for the features the level table has no column for. */
  resource?: {
    key: string;
    label: string;
    /** never: a use that no rest gives back, which is what `once_ever` means. */
    per: ResourcePeriod;
    regain_on_short?: 'one';
    max: (sheet: CombatSheet) => number;
  };
  /** The resources of a feature that counts several at once: one Mystic Arcanum a spell level. */
  resources?: (sheet: CombatSheet) => Array<{ key: string; label: string; per: ResourcePeriod; max: number }>;
  action?: (sheet: CombatSheet) => FeatureAction | FeatureAction[] | null;
  resolve?: (ask: ResolveAsk) => FeatureOutcome;
  beforeAttack?: (ask: AttackAsk) => RollSource[];
  /** What this feature does to an attack roll made against its holder. */
  againstMe?: (ask: DefenceAsk) => RollSource[];
  onHit?: (ask: HitAsk) => HitRider[];
  onMiss?: (ask: HitAsk) => HitRider[];
  onDamageTaken?: (ask: DamageTakenAsk) => Omit<ReactionOffer, 'holder_id'> | null;
  /** What applies to the holder after damage, alongside (never instead of) reaction offers. */
  onDamageTakenOutcome?: (ask: DamageTakenAsk) => FeatureOutcome | null;
  /** The lowest natural d20 that is a critical hit for this holder. */
  critRange?: (sheet: CombatSheet) => number;
  beforeSave?: (ask: SaveAsk) => RollSource[];
  beforeCheck?: (ask: CheckAsk) => RollSource[];
  /** The flat bonus this feature puts on an ability check: Jack of All Trades, Thaumaturge, Magician. */
  checkBonus?: (ask: CheckAsk) => { bonus: number; note: string } | null;
  /** What the feature does to a casting before it happens: Metamagic, Sculpt Spells, Innate Sorcery. */
  beforeCast?: (ask: CastAsk) => CastModifier[];
  /** What it adds to a spell's damage: Empowered Evocation, Elemental Affinity, Agonizing Blast. */
  onSpellDamage?: (ask: SpellDamageAsk) => HitRider[];
  /** What it adds to a spell's healing: Disciple of Life, Blessed Healer. */
  onHeal?: (ask: HealAsk) => HealRider[];
  /** What a creature that saved (or was missed) takes anyway: Potent Cantrip. */
  onSaveSucceeded?: (ask: SaveSucceededAsk) => DamageMitigation | null;
  /** What applies to the spell's holder after a target succeeds on its save or avoids its attack. */
  onSaveSucceededOutcome?: (ask: SaveSucceededAsk) => FeatureOutcome | null;
  /** What dropping a creature to 0 hit points gives its holder: Dark One's Blessing. */
  onKill?: (ask: KillAsk) => FeatureOutcome | null;
  passive?: (sheet: CombatSheet) => FeaturePassive | null;
  /** What rolling Initiative hands back: Perfect Focus, Superior Inspiration, Persistent Rage, Archdruid. */
  onInitiative?: (ask: FeatureCtx) => FeatureOutcome | null;
  /** A stance that arms itself rather than being declared: a homebrew reroll the prose gives outright. */
  autoStance?: (sheet: CombatSheet, kind: 'attack' | 'check' | 'save') => D20Stance | null;
  /** A natural 1 on this D20 Test is rerolled once and the new roll stands; returns the name the log gives it. */
  naturalOne?: (sheet: CombatSheet, kind: 'attack' | 'check' | 'save') => string | null;
  turnStart?: (ask: FeatureCtx) => FeatureOutcome | null;
  turnEnd?: (ask: FeatureCtx) => FeatureOutcome | null;
}

/** The actions one handler puts in front of this character; Monk's Focus offers three. */
export function actionsOf(handler: FeatureHandler, sheet: CombatSheet): FeatureAction[] {
  const declared = handler.action?.(sheet);
  if (!declared) return [];
  return Array.isArray(declared) ? declared : [declared];
}
