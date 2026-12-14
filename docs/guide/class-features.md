# Class features

Class features of all twenty levels are engine mechanics, not notes: all twelve SRD classes with their
SRD subclasses (Path of the Berserker, Champion, Thief, Warrior of the Open Hand, Oath of Devotion,
Hunter, College of Lore, Life Domain, Circle of the Land, Draconic Sorcery, Fiend Patron, Evoker). The
engine owns uses, resources, durations and dice. `get_battle_state` lists what a character may take
under `legal_actions` as `feature:<id>`; each combatant's `class_features` carries the uses left,
whether a Rage, Wild Shape or Innate Sorcery runs, and why any is left to you.

## Feature actions

**Features with an action of their own** are taken with `use_action {actor_id, action_name: "<id>"}`.
The engine spends the action, the bonus action or the reaction, spends the resource, and refuses with
what is left when there is none: `rage`, `second_wind`, `action_surge`, `cunning_action_dash`,
`cunning_action_disengage`, `cunning_action_hide`, `steady_aim`, `fast_hands`, `uncanny_dodge`,
`flurry_of_blows`, `patient_defense`, `step_of_the_wind`, `deflect_attacks`, `deflect_redirect`,
`uncanny_metabolism`, `wholeness_of_body`, `lay_on_hands` (with `amount`, or `option: "poison"`),
`divine_sense`, `abjure_foes` (with `target_ids`), `hunters_lore`, `tireless`, `bardic_inspiration`
(with `target_id`), `font_of_inspiration` (with `slot_level`), `cutting_words`, `divine_spark_heal` /
`divine_spark_radiant` / `divine_spark_necrotic` (with `target_id`), `turn_undead`, `preserve_life`,
`wild_shape` (with `option` naming the Beast), `wild_shape_revert`, `wild_resurgence_shape` (with
`slot_level`), `wild_resurgence_slot`, `lands_aid` (with `point`), `innate_sorcery`,
`font_of_magic_to_points` / `font_of_magic_to_slot` (with `slot_level`), `dark_ones_own_luck`,
`pact_weapon` (with `option` naming the weapon), `magical_cunning` (no fight running). From level 11:
`intimidating_presence`, `fleet_step` (or `fleet_step_focus`), `persistent_rage_regain`, `natures_veil`,
`superior_hunters_defense`, `superior_defense`, `quivering_palm` (with `target_id`, to end the
vibrations), `holy_nimbus`, `natures_sanctuary` (with `point`),
`natures_magician` (with `amount`), `lay_on_hands_blinded` and its five siblings (Restoring Touch),
and the six stances (topic `stances-and-epic-boons`). An id the character has no feature for is
refused, naming the ones it has; so is an unknown id-shaped `action_name`, spending nothing. Anything
the engine has no feature for is named in words, with its own dice and DC.

## Feature action details

**Patient Defense** and **Step of the Wind** are the free halves of Monk's Focus: Disengage, or Dash, as
a Bonus Action for nothing. Pass `option: "focus"` (or the id `patient_defense_focus` /
`step_of_the_wind_focus`) to spend 1 Focus Point for Disengage **and** Dodge, or Disengage **and** Dash
with the jump distance doubled for the turn. **Fleet Step** takes Step of the Wind on the heels of
another Bonus Action and takes the same option: `fleet_step` for the free Dash, `fleet_step_focus` for
both halves.

**Persistent Rage is offered, never taken for the Barbarian.** Its text says "you can regain", so
the start_encounter reply names the uses of Rage on offer under Offers, and
nothing moves until `use_action {action_name: "persistent_rage_regain"}` takes them. It costs no
action, and the window closes at the end of that Barbarian's first turn of the fight.

**An action whose uses are gone stays on offer when something else buys it back.** Intimidating
Presence costs a use of Rage once its own use is spent, and Holy Nimbus a level 5 spell slot; both stay
in `legal_actions` at 0 uses while that fallback is affordable, and the hint names what the next one
will cost.

**Steady Aim** needs a Rogue who has not moved yet this turn, and the engine refuses it once they have.
Movement paid for by a Dash or a Tactical Shift counts the same as any other; being pushed or dragged
does not, because that is not the Rogue moving. Its Advantage is spent by the next attack roll of that
turn, and the Rogue's Speed is 0 until the turn ends: `move_token` is refused, Dash or not.

**Superior Defense** is taken only first thing on the Monk's own turn; after a move, an action, a
Bonus Action or an attack roll, or out of turn, it is refused.

**Action Surge** buys one more action, the Magic action excepted: the surged action gets a full Attack
(Extra Attack included) or any other action, but the engine refuses a spell cast with it.

## Attack flags

**Features the player chooses per swing** are flags on `attack`, checked before the roll; a refused
flag costs nothing. `reckless` (Barbarian) is decided on the first attack roll of their own turn and
refused after it or out of turn unless already running: Advantage on Strength attacks, and on attacks
against them, until their next turn. `brutal_strike` (Barbarian 9, with Reckless Attack: `"forceful"`,
`"hamstring"`, and `"staggering"` or `"sundering"` from level 13; an array of two different effects
from 17, when the dice become 2d10) is once a turn, on their own turn, on a Strength attack; it forgoes
every Advantage on that roll and is refused when anything gives the roll Disadvantage. `sneak_attack:
false` keeps the turn's one Sneak Attack back. `cunning_strike` pays in Sneak Attack dice, one left to
deal damage: `["poison"]`, `["trip"]`, `["withdraw"]` and `["stealth_attack"]` (Thief 9, only while
hidden: the hit does not end the Hide, and the end of the turn tests cover as Hide does) at one die
each, `["daze"]` at two, `["obscure"]` at three and `["knock_out"]` at six from level 14, two at once
from level 11. Daze's failed CON save puts a turn limit on the creature's next turn (topic
`opportunity-attacks-and-turn-limits`). The Monk, Fighter, Paladin, Warlock and Ranger flags are in
topic `more-attack-flags`. Everything unconditional applies itself and is reported under `features` in
the reply: Rage Damage, Sneak Attack, Frenzy, Colossus Slayer, Hunter's Mark. Narrate what the reply
says; never add the damage yourself.

## More attack flags

**Monk:** `stunning_strike` (a successful save still halves the target's Speed and gives the next
attack roll against it Advantage, until the start of the Monk's next turn), `flurry` (one of the
Unarmed Strikes the Bonus Action bought) with `open_hand: "addle" | "push" | "topple"` (Open Hand
Technique on a hit: Addle bars the target's opportunity attacks until the start of its next turn, Push
is a STR save or 15 ft away, Topple a DEX save or Prone), `empowered_strike` (Force damage),
`quivering_palm` (Monk 17, 4 Focus Points on an Unarmed Strike).

**Fighter:** `mastery_property` (Tactical Master: Push, Sap or Slow, only on a weapon whose own mastery
the Fighter can use), `peerless_aim` (Boon of Combat Prowess, turn this miss into a hit).

**Paladin:** `sacred_weapon` (on a melee swing of the Attack action) blesses the weapon, and
`sacred_radiant` makes a hit with the blessed weapon deal Radiant damage instead of its own type.

**Warlock:** `lifedrinker` (once a turn on a pact-weapon hit: its `type` is `"necrotic"`, the
default, `"psychic"` or `"radiant"`; its other field, which the attack tool names, spends a Hit Point
Die to regain that die's roll + CON, refused with none left), `hurl_through_hell` (Warlock 14, once a
turn).

**Ranger:** `prey_target_id` (Ranger 11, the second creature the Hunter's Mark damage jumps to).

## Opportunity attacks and turn limits

**The engine knows an opportunity attack.** When `move_token` pauses at the edge of a creature's
reach, that creature is recorded, and its `attack {out_of_turn: true}` on the mover is logged as an
opportunity attack. The record goes when the mover moves on, attacks or takes a `use_action` instead,
or at the next turn boundary; any other out-of-turn attack is an ordinary reaction.

**No opportunity attacks:** a Staggering Blow target until the start of the Barbarian's next turn, an
Addled one until the start of its own. The move does not pause for it, and its out-of-turn attack is
refused at no cost: on a mover whose paused move left its reach whatever the `reason` says, and on
anyone when the `reason` names an opportunity attack. **Movement that provokes none** - Forceful
Blow's follow-up, Withdraw, Tactical Shift, and Remarkable Athlete's half Speed after a Critical Hit -
goes into one budget that `move_token` spends first and that ends with the turn.

**Defensive Tactics** (Hunter 7) is chosen at level-up, `feature_options: {"Defensive Tactics":
["Escape the Horde"]}` or `["Multiattack Defense"]`; Escape the Horde when none is stored. Escape the
Horde gives a recognised opportunity attack on the Ranger Disadvantage; Multiattack Defense gives a
creature that hit them Disadvantage on its other attack rolls against them that turn.

**A turn limit** holds a creature to one of move, action or Bonus Action on its turn: Daze's failed
save for its next turn, Abjure Foes for each turn it lasts. Once it does one, the engine refuses the
other two and `legal_actions` drops them; standing up from Prone is the move, and forced movement and
reactions are untouched. The action is one action: Extra Attack's swings stay, but Action Surge and
any second action are refused, at no cost.

## Rage and Wild Shape

**Rage** is a Bonus Action that lasts until the end of the Barbarian's next turn. Only on their own
turn is it extended: by an attack roll against an enemy, a save forced on an enemy, or the Bonus Action
again (`use_action "rage"` while raging spends no use). Entering it ends their Concentration, and with
Mindless Rage ends Charmed and Frightened. While it runs: Resistance to bludgeoning, piercing and
slashing, Rage Damage on Strength attacks, Advantage on Strength checks and saves, and no spells and no
Concentration (the engine refuses them). Primal Knowledge makes a raging Acrobatics, Intimidation,
Perception, Stealth or Survival check with Strength when that is the better chance (its extra
Barbarian skill is a level 3 pick). Rage ends on a turn it was not extended, on Incapacitation or
after ten minutes, with a line in the log.

**Wild Shape** puts the Beast's game statistics on the Druid: `use_action {action_name: "wild_shape",
option: "Wolf"}` swaps in the creature's Armor Class, Speed, senses and attacks, hands out temporary
hit points equal to the Druid level, and leaves the hit points, the class features and the mental
scores where they are. The Druid keeps every skill and saving throw proficiency with their own
proficiency bonus, and what their features make them resist or shrug off holds inside the Beast; the
Beast's own modifier is used wherever it is the higher one. `get_battle_state` shows the form under the combatant's `known` block and the
result carries `wild_shape {form, ac, speed, attacks}`. The form lasts half the Druid's level in
hours on the world clock, across fights: it can start with no fight running (`actor_id` the character
id), a fight begins with it on, and `end_encounter` keeps it. It ends early on `wild_shape_revert` (a
Bonus Action, no use), when the Druid is Incapacitated, or when the hours run out. **No spells while shifted** - the engine refuses them - and
the level table gates the form: CR 1/4 and no Fly Speed at 2, CR 1/2 at 4, CR 1 and flight at 8.

## Reactions

**Reactions are offered, not taken.** A hit lists them under Offers when the one who was
hit could still spend a reaction on Uncanny Dodge, Deflect Attacks or Retaliation. Uncanny Dodge and
Deflect Attacks are **declared before the blow**: `use_action {action_name: "uncanny_dodge"}` spends
the reaction and the next attack the character can see is halved (Deflect Attacks takes
1d10 + DEX + level off it instead). Either one works on the attack's **whole** damage - the weapon dice
and every rider on them, Sneak Attack and a smite included - and what is left is taken out of the parts
in order, weapon damage first. Offer it; let the player decide. Retaliation is an
`attack {out_of_turn: true, reason: "Retaliation"}`.

A Deflect Attacks that takes the blow to 0 offers a redirect under Offers, attacker and range named:
`use_action {action_name: "deflect_redirect", target_id, out_of_turn: true, reason: "Deflect Attacks"}`
spends 1 Focus Point and no second reaction, and the creature makes a DEX save against 8 + WIS +
proficiency bonus or takes two rolls of the Martial Arts die + DEX in the attack's own damage type. The
window closes at the next turn boundary.

**Cutting Words** is the College of Lore's reaction, declared the same way a stance is:
`use_action {action_name: "cutting_words", out_of_turn: true, reason: "Cutting Words"}` spends the
reaction and a use of Bardic Inspiration, and the next attack roll by an enemy within 60 ft is cut by
the die. An attack lists it under Offers while the Bard can still take
it. Subtracting the die from a damage roll or an ability check instead is yours to narrate.

## Smites and auras

**Sacred Weapon** is not an action of its own: it rides on the Attack action as
`attack {sacred_weapon: true}` on one of that action's melee swings. It spends a Channel Divinity before
the roll and blesses that weapon for 10 minutes: Charisma (minimum +1) on its attack rolls, and a hit
with it deals Radiant damage when the swing passes `sacred_radiant: true` (that swing or a later one).
The fight log names it on every attack it helps. Its light is yours to describe (topic `left-to-you`).

**Divine Smite** is a spell that follows a melee hit. The hit's log says it is
ready and names the target's id; inside the same turn,
`use_action {actor_id, spell: "Divine Smite", slot_level?}` lands 2d8 Radiant (one more d8 per slot
level above 1, and one more against a Fiend or an Undead). Leaving `slot_level` out spends the free
casting Paladin's Smite gives once a long rest. **Hunter's Mark** works the same way for the free
castings of Favored Enemy: `use_action {spell: "Hunter's Mark", target_id}` marks the quarry, and
every later weapon hit on it by that Ranger carries 1d6 force damage on its own.

**The auras at the top of the table.** Aura Expansion widens every aura of that Paladin's to 30 ft,
Smite of Protection gives everyone inside Half Cover until the Paladin's next turn, so it covers them
through the enemies' own turns in between (the attack log says so), and Holy Nimbus burns each enemy
that starts its turn inside for Charisma + proficiency bonus in Radiant damage. Advantage on the saves a Fiend or an Undead forces is yours to pass, because
the engine does not know what forced a save.

## Inspiration and Channel Divinity

**Bardic Inspiration** is a Bonus Action that hands a creature within 60 ft one die of the Bard's
level (d6, d8 at 5, d10 at 10) - `use_action {action_name: "bardic_inspiration", target_id}` - and the
die is held on **that creature's** sheet until it is rolled. Because a tool call cannot stop halfway
through a roll to ask, the die is **declared before** the roll it might save: `attack {inspiration:
true}` in a fight and `roll {bardic_inspiration: true, dc}` outside one. The engine rolls the die only
when the test would otherwise fail. On an attack it is spent only when it turns the miss into a hit,
and a miss it could not save keeps it and says so under Offers. On `roll` it is spent once rolled,
even when the check still fails, unless the roller has Peerless Skill; with no `dc` it is added and
spent outright.

**Channel Divinity** is the Cleric's two effects on one resource: `divine_spark_heal`,
`divine_spark_radiant` or `divine_spark_necrotic` at a creature within 30 ft (1d8 + WIS, another d8 at
7, 13 and 18, half damage on a successful CON save), and `turn_undead`, which forces a WIS save on
every Undead within 30 ft and leaves the ones that fail Frightened and Incapacitated for a fixed
minute - ten rounds, no repeat save, and it ends the moment that creature takes any damage;
Sear Undead adds WIS d8 Radiant to each of them from level 5. Turn Undead is refused, and costs
nothing, when there is no Undead in range. **Preserve Life** pours five times the Cleric's level into
the Bloodied within 30 ft, the Cleric included and whichever side they are on, and never past half
their hit points; name one with `target_id` to pour it all into them.

**Abjure Foes** (Paladin 9) spends a Channel Divinity on `target_ids`: up to the Charisma modifier
(minimum one) creatures the Paladin can see within 60 ft. Each that fails a WIS save is Frightened for
a minute or until it takes damage, and under a turn limit on each of its turns (topic
`opportunity-attacks-and-turn-limits`).

## Metamagic and Overchannel

**Metamagic** rides on `use_action {spell, metamagic: ["Quickened Spell", ...]}`. The engine checks
the Sorcerer knows the option, that only one rides on a casting (Empowered Spell and Seeking Spell may
always come along, and Sorcery Incarnate allows two while Innate Sorcery runs), and that the sorcery
points are there - and that the slot the casting costs is there - all before anything is spent, so a
refused casting leaves no points behind. Careful Spell takes `careful_targets` and is refused without
them, Twinned Spell `twin_target` and only on a spell a higher-level slot would reach an additional
creature with (Charm Person yes, Fireball no), Heightened Spell `heighten_target`, Transmuted Spell
`transmute_to`; Quickened Spell turns the casting into a Bonus Action and locks the turn's other level
1+ casting out, Distant Spell doubles the range, Empowered Spell rerolls the lowest damage dice,
Seeking Spell rerolls a missed spell attack, Extended Spell doubles the duration and gives Advantage
on the saves that keep its Concentration, and Subtle Spell is narrated. **Font of Magic** turns a slot
into points (`font_of_magic_to_points`) and points into a slot (`font_of_magic_to_slot`), by the table
the SRD prints. A created slot is a bonus one beside the class table's: no slot need be expended to
make it, it is spent before the table's own, and it vanishes on a long rest. Wild Resurgence's slot
works the same way.

**Overchannel** is `use_action {spell, slot_level, overchannel: true}` on a damaging Wizard spell cast
with a slot of level 1 to 5: every die comes up at its highest. The first use each long rest is free;
each one after it burns the Evoker for 2d12 Necrotic per slot level, a d12 more each time, and no
Resistance or Immunity softens that.

## Casting features

**The caster's own features shape the casting**, and the reply says which: Innate Sorcery's +1 to the
save DC and Advantage on Sorcerer spell attacks, Metamagic under `spell_modifiers`, Sculpt Spells
(`sculpt: [ids]`, up to 1 + the spell's level creatures carved out of an Evocation), Potent Cantrip
(half damage on a save or a miss), Empowered Evocation, Elemental Affinity and Agonizing Blast under
`features`, and Disciple of Life and Blessed Healer on the healing line. A damage bonus that the SRD
puts on "one damage roll of that spell" lands once, however many creatures the spell caught.

**A spell a feature pays for** is `use_action {spell, free_cast: "divine_intervention"}` (any Cleric
spell of level 5 or lower, once per long rest - and Wish itself once Greater Divine Intervention
arrives at 20, after which the feature waits 2d4 long rests, which is yours to count),
`free_cast: "mystic_arcanum"` (Warlock 11+, the one Warlock spell chosen at each of levels 6, 7, 8 and
9 as the table hands them out at 11, 13, 15 and 17, once a long rest each; another spell of that level
is refused, naming the one the level-up recorded), `free_cast: "spell_mastery"` (Wizard 18, the
chosen level 1 and level 2 spells at will), `free_cast: "signature_spell"` (Wizard 20, each of the two
level 3 signature spells once before a rest), `free_cast: "natural_recovery"` (one prepared Circle
spell), or `free_cast: "wild_companion" | "pact_of_the_chain"` with `option` naming the animal - both
cast Find Familiar as a Magic action rather than over an hour, the Druid for a use of Wild Shape and
the Warlock for nothing, and the familiar joins the fight as a companion of the chosen form (Bat, Cat,
Frog, Hawk, Lizard, Octopus, Owl, Rat, Raven, Spider or Weasel). Everything else that casts for free
applies itself.

## Eldritch Invocations

**Eldritch Invocations** apply themselves off the sheet: Agonizing Blast and Repelling Blast on a
Warlock cantrip, Pact of the Blade's Charisma on a Melee weapon, Thirsting Blade's second attack,
Eldritch Smite as `attack {eldritch_smite: true}` (a Pact Magic slot for 1d8 Force per slot level plus
one, and Prone), Lifedrinker's 1d6 (`attack {lifedrinker}`, topic `more-attack-flags`), Eldritch Mind's
Advantage on Concentration saves, and the ones that simply cast a spell with no slot (Armor of Shadows,
Fiendish Vigor and the rest, which need nothing but the spell's own name). Gift of the Depths counts
its free Water Breathing: one per long rest, and the next comes out of a Pact Magic slot. The ones the
engine leaves alone say so in the sheet's `class_features` note. The level each invocation may first be
taken at is read from the bundled SRD text, so Agonizing Blast, Devil's Sight, Eldritch Spear, Fiendish
Vigor, Lessons of the First Ones, Mask of Many Faces, Misty Visions, Otherworldly Leap and Repelling
Blast are Level 2+. Lessons of the First Ones grants its Origin feat at level-up: `level_up {choices:
{invocation_feat, invocation_feat_choices}}`, the picks shaped as `feat_choices`, and Skilled when no
feat is named.

**Magical Cunning** is `use_action {actor_id, action_name: "magical_cunning"}` with no fight running
(`actor_id` the character id; a fight refuses it at no cost). Once a long rest, it gives back half the
Pact Magic slots, rounded up, never more than were spent; Eldritch Master makes it every slot.

## Timing windows

**Once per turn means once per turn.** Sneak Attack, Stunning Strike, Colossus Slayer, Frenzy, Divine
Strike, Primal Strike, Eldritch Smite, Lifedrinker, Quivering Palm, Hurl Through Hell, Superior
Hunter's Prey and Arcane Apotheosis's free Metamagic come back at every turn boundary, so a Rogue who
sneak-attacked on its own turn may sneak again on an opportunity attack during someone else's.
Peerless Aim is not one of them: its window is "once until the start of your next turn", so it comes
back only when that Fighter's own turn comes round.

**How long a condition a hit leaves runs is a question of whose turn edge closes it.** Stunning
Strike's Stunned runs to the start of *your* next turn, Hurl Through Hell's Incapacitated to the end
of *your* next turn, and Devious Strikes' Obscure Blinded to the end of *its* next turn - so a stunned
or incapacitated creature loses the turn in between, which is the point of the feature. `get_battle_state`
lists each of them under `effects` until it ends, and the log says whose turn ended it.

**The level 11-20 features whose window is easy to get wrong.** Studied Attacks buys Advantage on your
**next** attack roll against that creature and is spent on it, hit or miss. Relentless Rage counts
every attempt, successful or not: the DC climbs 5 each time and goes back to 10 on a short or a long
rest, and the count sits on the sheet, so it survives the end of the fight. Quivering Palm carries on
one creature at a time - setting it on a new one takes it off the last, and the reply says so. Words
of Creation keeps Power Word Heal and Power Word Kill always prepared and reaches a second creature
**within 10 ft of the first** with `twin_target`; further than that is refused and costs nothing.
Survivor rolls the Champion's death saves with Advantage and counts an 18 or better as a 20, whether
the server rolls them or the player clicks the card.

## Stances and Epic Boons

**A stance on a D20 Test is declared before the roll**, the way Uncanny Dodge is declared before the
blow: a tool call cannot stop halfway through a roll to ask. `use_action {action_name: "indomitable"}`
(Fighter 9, reroll a failed save with your level on it), `"disciplined_survivor"` (Monk 14, the same
for 1 Focus Point), `"peerless_skill"` (College of Lore 14, a Bardic Inspiration die on a failed
ability check or attack roll), `"stroke_of_luck"` (Rogue 20, a failed D20 Test becomes a 20),
`"boon_of_fate"` (2d4 on one of your own) and `"tactical_mind"` (Fighter 2, 1d10 on a failed ability
check for a use of Second Wind; outside a fight, `roll {tactical_mind: true, dc}` on the check). None
costs an action, and **the use is spent only when the stance fires** - on the next roll of that kind
that fails - so a declaration never needed costs nothing. Peerless Skill and Tactical Mind keep the use
when the roll fails even with the die on. The roll's own `notes` say what happened.

**A declared stance shows in `class_features`** as `active: true` with its `stance_mode`, on every
turn until the roll it was bought for comes: `get_battle_state` tells you an Indomitable or a Boon of
Fate is still armed.

**The Epic Boon taken at 19** is a feat on the sheet, and the ones the engine applies do so on their
own: Boon of Combat Prowess turns a miss into a hit when the swing asks for it with
`attack {peerless_aim: true}` (once until the start of your next turn; a swing that asks when it is
already spent is refused), Boon of Irresistible Offense makes your
bludgeoning, piercing and slashing damage ignore Resistance and adds the raised score on a natural 20,
Boon of Spell Recall sometimes leaves a level 1-4 slot unspent, and Boon of Fate is the stance above -
lending its 2d4 to another creature within 60 ft, and subtracting it from a successful D20 Test an
enemy made, are both yours to call. The other three boons are in topic `left-to-you`.

## Passives and Fighting Styles

**Passives are already in the numbers.** Unarmored Defense (Barbarian and Monk), the Defense and
Archery Fighting Styles, Fast Movement, Unarmored Movement, Roving and Martial Arts show in the sheet's
`ac_breakdown`, `speed_reason` and the attack lines - do not add them again. Improved Critical widens
the critical range to 19; Danger Sense, Feral Instinct and Remarkable Athlete move the d20 and say so
in `notes` (Remarkable Athlete's move after a Critical Hit is in topic
`opportunity-attacks-and-turn-limits`); Aura of Protection adds the Paladin's Charisma to every save
inside 10 ft; Evasion and Reliable Talent apply where the roll is made.

**The level 20 capstones that are pure numbers** are on the sheet already: Primal Champion's +4 to
Strength and Constitution, Body and Mind's +4 to Dexterity and Wisdom (both to a maximum of 25), the
saving throw proficiencies of Slippery Mind and Disciplined Survivor, and the fourth attunement slot
Use Magic Device opens. Two and Three Extra Attacks are the Attack action's count.

**Only four Fighting Styles exist here**, because those are the four the SRD carries: Archery,
Defense, Great Weapon Fighting and Two Weapon Fighting. Archery, Defense and Great Weapon Fighting
apply themselves; Great Weapon Fighting's floor of 3 on a damage die needs the server to have rolled
that die, so it is skipped when the player rolled their own damage. Two Weapon Fighting waits for
two-weapon fighting itself. Dueling, Protection, Interception and the rest are not SRD content: if a
player wants one, write it as homebrew with `propose {op: feature}`.

## Left to you

**Left to you, and why.** Countercharm (no reroll seam on a save already resolved). Sacred Weapon's
light (Bright Light 20 ft, Dim Light 20 ft beyond) and its end when the Paladin stops carrying the
weapon. Movement modes are not built: Second-Story Work, Slow Fall (nor falling damage), Acrobatic
Movement, Dragon Wings, Roving's climb and swim speeds, and Boon of Dimensional Travel's teleport.
Light and vision are not built: Devil's Sight, Witch Sight, Feral Senses (Blindsight), Boon of the
Night Spirit and Boon of Truesight. Summoning is not built: Faithful Steed, Dragon Companion and
Investment of the Chain Master. Narrated, never rolled: Thieves' Cant, Druidic and Gaze of Two Minds.
Ritual Adept (ritual casting is not built), Contact Patron (Contact Other Plane takes a minute to
cast: the free casting and the automatic save are yours to narrate), Pact of the Tome (add its
cantrips and rituals with `spells {op: learn}`), Gift of the Protectors (no seam on the blow that
would drop a creature to 0, and the names in the Book of Shadows are yours), Thief's Reflexes (two
turns in the first round needs a second slot in the initiative order - take the second turn with
`out_of_turn` calls at initiative minus 10), and Hunter's Prey's Horde Breaker (its second attack is
another `attack` call, which the reply asks you for). Nature's Ward names the Poisoned immunity itself
and leaves the land's Resistance to you until a land is recorded on the sheet. Nature's Sanctuary
spends the use of Wild Shape and describes the grove; the Half Cover and the borrowed Resistance inside
it are yours to apply, because the engine keeps no standing zone on the map.
