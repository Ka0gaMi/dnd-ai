// The pickers on fixture data: Sister Elowen's turn as a level 11 caster with thirty-odd legal actions, each with the needs the engine sends.
import type { ActionNeeds, NeedField, NeedOption } from '../../lib/needs';
import type { BattleState, LegalAction } from '../../lib/types';
import { windowAmbush } from './fight';
import { LONG_NAME, LONG_SENTENCE } from './stress';

const FOES = [3, 4, 6, 7];
const PARTY = [1, 2];

const target = (candidates: number[], label = 'Target'): NeedField => ({ kind: 'creature', field: 'target_id', label, required: true, candidates });

const slots = (from: number, caps: Record<number, number> = {}): NeedField => ({
  kind: 'choice',
  field: 'slot_level',
  label: 'Spell slot',
  required: true,
  multiple: null,
  options: [1, 2, 3, 4, 5, 6]
    .filter((level) => level >= from)
    .map((level): NeedOption => ({
      value: level,
      label: `Level ${level} slot (${7 - level} left)`,
      ...(caps[level] !== undefined ? { max_targets: caps[level], ...(caps[level]! > 1 ? { detail: `up to ${caps[level]} creatures` } : {}) } : {}),
    })),
});

const use = (name: string, fields: NeedField[], extra: Partial<ActionNeeds> = {}): ActionNeeds => ({ kind: 'use', fixed: { action_name: name }, fields, ...extra });
const spell = (name: string, fields: NeedField[], extra: Partial<ActionNeeds> = {}): ActionNeeds => ({
  kind: 'use',
  fixed: { action_name: name, spell: name },
  fields,
  ...extra,
});

/** Hold Person: one creature at level 2, one more for each slot above. */
export const holdPerson: ActionNeeds = spell('Hold Person', [
  slots(2, { 2: 1, 3: 2, 4: 3, 5: 4, 6: 5 }),
  { kind: 'creatures', field: 'target_ids', label: 'Targets', required: true, min: 1, max: 1, candidates: FOES },
]);

/** An area centred on a point, with the allies it may leave alone. */
export const flameStrike: ActionNeeds = spell('Flame Strike', [
  slots(5),
  { kind: 'point', field: 'point', label: 'Where it is centred', required: true, range_ft: 60, area: { shape: 'sphere', size_ft: 10, origin: 'point' }, in_range: [3, 4, 6] },
]);

/** A feature whose second pick appears only once its first holds one value. */
export const rally: ActionNeeds = use('feature:rallying_cry', [
  {
    kind: 'choice',
    field: 'option',
    label: 'What the cry asks of them',
    required: true,
    multiple: 2,
    options: [
      { value: 'steady', label: 'Steady', detail: 'Temporary hit points for each ally who hears' },
      { value: 'press_on', label: 'Press on', detail: 'One ally moves and makes one attack' },
      { value: 'hold', label: 'Hold the line', detail: 'Allies within 10 ft gain half cover' },
    ],
  },
  { kind: 'creature', field: 'target_id', label: 'The ally who presses on', required: true, candidates: [1], with: { field: 'option', value: 'press_on' } },
  { kind: 'number', field: 'amount', label: 'Channel Divinity uses to spend', required: false, min: 1, max: 2 },
]);

const help = use('help', [target([1], 'Ally to help'), { kind: 'creature', field: 'ally_target_id', label: 'Enemy beside you they will attack (leave out to help with a check)', required: false, candidates: [4] }]);

/** Every word pushed long: labels, details, a typed line, a toggle, and the server's refusal in place. */
export const longNeeds: ActionNeeds = use('ready', [
  { kind: 'text', field: 'trigger', label: `When it goes off, as ${LONG_NAME} sees it`, required: true, placeholder: LONG_SENTENCE },
  {
    kind: 'choice',
    field: 'readied_action',
    label: 'What you ready',
    required: true,
    multiple: null,
    options: [
      { value: 'Sacred Flame', label: `Sacred Flame at ${LONG_NAME}`, detail: LONG_SENTENCE },
      { value: 'Dodge', label: 'Dodge' },
    ],
  },
  { kind: 'toggle', field: 'shove_prone', label: `Knock ${LONG_NAME} prone instead of pushing them back toward the burned cart`, required: false, value: true },
]);

const casterLegal: LegalAction[] = [
  { id: 'move', label: 'Move (30 ft left)', hint: 'Walk to a square.', needs: { kind: 'move', fixed: {}, fields: [] } },
  { id: 'attack:Mace', label: 'Attack: Mace', hint: '+4 to hit, 1d6+1 bludgeoning, reach 5 ft.', needs: { kind: 'attack', fixed: { action_name: 'Mace' }, fields: [target([4, 6]), { kind: 'toggle', field: 'knock_out', label: 'Knock out instead of killing', required: false, value: true }] } },
  ...['Sacred Flame', 'Toll the Dead', 'Word of Radiance'].map((name) => ({ id: `cast:${name}`, label: `Cast ${name}`, hint: 'Cantrip, no slot.', needs: spell(name, [target(FOES)]) })),
  { id: 'cast:Guidance', label: 'Cast Guidance', hint: 'Cantrip, no slot.', needs: spell('Guidance', [target(PARTY, 'Creature'), { kind: 'choice', field: 'choice', label: 'Skill', required: true, multiple: null, options: [{ value: 'athletics', label: 'Athletics' }, { value: 'perception', label: 'Perception' }] }]) },
  { id: 'cast:Thaumaturgy', label: 'Cast Thaumaturgy', hint: 'Cantrip, no slot.', needs: { kind: 'use', fixed: { action_name: 'Thaumaturgy' }, fields: [], gap: 'A spell written for this table is cast from the chat for now.' } },
  { id: 'cast:Bless', label: 'Cast Bless', hint: 'Slots open.', needs: spell('Bless', [slots(1, { 1: 3, 2: 4 }), { kind: 'creatures', field: 'target_ids', label: 'Targets', required: true, min: 1, max: 3, candidates: PARTY }]) },
  { id: 'cast:Cure Wounds', label: 'Cast Cure Wounds', hint: 'Slots open.', needs: spell('Cure Wounds', [slots(1), target(PARTY, 'Creature')]) },
  { id: 'cast:Guiding Bolt', label: 'Cast Guiding Bolt', hint: 'Slots open.', needs: spell('Guiding Bolt', [slots(1), target(FOES)]) },
  { id: 'cast:Healing Word', label: 'Cast Healing Word', hint: 'Slots open.', needs: spell('Healing Word', [slots(1), target(PARTY, 'Creature')], { unavailable: 'You have already taken a Bonus Action this turn.' }) },
  { id: 'cast:Shield of Faith', label: 'Cast Shield of Faith', hint: 'Slots open.', needs: spell('Shield of Faith', [slots(1), target(PARTY, 'Creature')]) },
  { id: 'cast:Spiritual Weapon', label: 'Cast Spiritual Weapon', hint: 'Slots open.', needs: spell('Spiritual Weapon', [slots(2), target(FOES)]) },
  { id: 'cast:Hold Person', label: 'Cast Hold Person', hint: 'Slots open.', needs: holdPerson },
  { id: 'cast:Aid', label: 'Cast Aid', hint: 'Slots open.', needs: spell('Aid', [slots(2), { kind: 'creatures', field: 'target_ids', label: 'Targets', required: true, min: 1, max: 3, candidates: PARTY }]) },
  { id: 'cast:Spirit Guardians', label: 'Cast Spirit Guardians', hint: 'Slots open.', needs: spell('Spirit Guardians', [slots(3)]) },
  { id: 'cast:Revivify', label: 'Cast Revivify', hint: 'Slots open.', needs: spell('Revivify', [slots(3), target([], 'Creature')], { unavailable: 'There is nobody you can choose for Revivify within reach or range.' }) },
  { id: 'cast:Mass Healing Word', label: 'Cast Mass Healing Word', hint: 'Slots open.', needs: spell('Mass Healing Word', [slots(3), { kind: 'creatures', field: 'target_ids', label: 'Targets', required: true, min: 1, max: 6, candidates: PARTY }]) },
  { id: 'cast:Banishment', label: 'Cast Banishment', hint: 'Slots open.', needs: spell('Banishment', [slots(4), target(FOES)]) },
  { id: 'cast:Death Ward', label: 'Cast Death Ward', hint: 'Slots open.', needs: spell('Death Ward', [slots(4), target(PARTY, 'Creature')]) },
  { id: 'cast:Flame Strike', label: 'Cast Flame Strike', hint: 'Slots open.', needs: flameStrike },
  { id: 'cast:Greater Restoration', label: 'Cast Greater Restoration', hint: 'Slots open.', needs: spell('Greater Restoration', [slots(5), target(PARTY, 'Creature')]) },
  { id: 'cast:Heal', label: 'Cast Heal', hint: 'Slots open.', needs: spell('Heal', [slots(6), target(PARTY, 'Creature')]) },
  { id: 'feature:channel_divinity', label: 'Channel Divinity: Divine Spark (2 left)', hint: 'Heal an ally or harm a foe.', needs: use('feature:channel_divinity', [{ kind: 'choice', field: 'option', label: 'Heal or harm', required: true, multiple: null, options: [{ value: 'heal', label: 'Heal', candidates: PARTY }, { value: 'harm', label: 'Harm', candidates: FOES }] }, target(PARTY, 'Creature')]) },
  { id: 'feature:turn_undead', label: 'Turn Undead (2 left)', hint: 'Undead within 30 ft save or flee.', needs: use('feature:turn_undead', [], { unavailable: 'No Undead you can see is within 30 feet.' }) },
  { id: 'feature:rallying_cry', label: 'Rallying Cry (1 left)', hint: 'A homebrew boon.', needs: rally },
  { id: 'feature:sear_undead', label: 'Bonus action: Sear Undead', hint: 'Radiant damage to an Undead you turned.', needs: use('feature:sear_undead', [target(FOES)]) },
  { id: 'dash', label: 'Dash', hint: 'Adds 30 ft.', needs: use('dash', []) },
  { id: 'disengage', label: 'Disengage', hint: 'No opportunity attacks.', needs: use('disengage', []) },
  { id: 'dodge', label: 'Dodge', hint: 'Attacks against you have Disadvantage.', needs: use('dodge', []) },
  { id: 'help', label: 'Help', hint: 'An ally gets Advantage.', needs: help },
  { id: 'hide', label: 'Hide', hint: 'DC 15 Stealth.', needs: use('hide', [], { unavailable: 'You are in plain sight of Wolf 1: hiding needs three-quarters or total cover.' }) },
  { id: 'ready', label: 'Ready', hint: 'Pick a trigger and an action.', needs: use('ready', longNeeds.fields.slice(0, 2).map((f) => (f.kind === 'text' ? { ...f, label: 'When it goes off', placeholder: 'When the goblin steps into the doorway' } : f))) },
  { id: 'grapple', label: 'Grapple', hint: 'A creature within reach saves or is Grappled.', needs: use('grapple', [target([4, 6], 'Creature to grab')]) },
  { id: 'shove', label: 'Shove', hint: 'Push it 5 ft or knock it Prone.', needs: use('shove', [target([4, 6], 'Creature to shove'), { kind: 'toggle', field: 'shove_prone', label: 'Knock it prone instead of pushing it', required: false, value: true }]) },
  { id: 'reaction:Warding Flare', label: 'Reaction: Warding Flare', hint: 'Impose Disadvantage on an attack.', needs: { kind: 'none', fixed: {}, fields: [], gap: 'A reaction goes off when what triggers it happens, not on your turn.' } },
];

/** The Mill Road on Sister Elowen's turn, run by the window, with a level 11 cleric's legal actions. */
export const casterTurn: BattleState = {
  ...windowAmbush,
  active: { id: 2, name: 'Sister Elowen', team: 'party', kind: 'companion' },
  legal_actions: casterLegal,
};

/** The long picker's action, on the same turn. */
export const longTurn: BattleState = {
  ...casterTurn,
  legal_actions: [...casterLegal.filter((a) => a.id !== 'ready'), { id: 'ready', label: `Ready an action for ${LONG_NAME}`, hint: LONG_SENTENCE, needs: longNeeds }],
};
