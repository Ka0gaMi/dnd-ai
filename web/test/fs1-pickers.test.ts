// FS1a package 9: the pickers. What a legal action needs, read off the engine's `needs`: the body, the fields that show,
// the turn bar's groups, the keys during a call, and the fight screen's loose ends, all as plain functions and stores.
import { render } from 'svelte/server';
import { describe, expect, it } from 'vitest';
import Battle from '../src/components/Battle.svelte';
import CombatantCard from '../src/components/CombatantCard.svelte';
import { sortActions, type ActReply, type FightKeyPress, type WindowAction } from '../src/lib/act';
import { isBeat } from '../src/lib/beats';
import { CombatStore, reachable, reachableShown } from '../src/lib/combat.svelte';
import { featureAt, featureNotes, tokenTooltip } from '../src/lib/mapkey';
import {
  activeMapField,
  buildBody,
  canSend,
  effectiveField,
  missingFields,
  pickCreature,
  pickOption,
  placeOf,
  setPick,
  settle,
  showingFields,
  type ActionNeeds,
  type Picks,
} from '../src/lib/needs';
import { TurnController, type TurnDeps } from '../src/lib/turn.svelte';
import type { BattleState, Combatant, LegalAction, MapFeature } from '../src/lib/types';
import { strings } from '../src/shell/strings';

const combatant = (over: Partial<Combatant> & Pick<Combatant, 'id' | 'name' | 'team' | 'kind'>): Combatant => ({
  character_id: null,
  initiative: 10,
  initiative_order: over.id,
  x: 0,
  y: 0,
  size: 'M',
  hp_current: 10,
  hp_max: 10,
  temp_hp: 0,
  ac: 12,
  speed: 30,
  conditions: [],
  flags: {},
  concentration: null,
  death_saves: { successes: 0, failures: 0 },
  movement_left: 30,
  action_used: false,
  bonus_used: false,
  reaction_used: false,
  visible: true,
  alive: true,
  footprint: 1,
  armor_penalty: false,
  hp_fraction: 1,
  distance_ft: null,
  marker: '',
  known: null,
  inspiration: null,
  exhaustion: null,
  portrait_path: null,
  ...over,
});

// --- the brief's examples ---------------------------------------------------------------

const greataxe: ActionNeeds = {
  kind: 'attack',
  fixed: { action_name: 'Greataxe' },
  fields: [
    { kind: 'creature', field: 'target_id', label: 'Target', required: true, candidates: [10] },
    { kind: 'toggle', field: 'reckless', label: 'Reckless Attack', required: false, value: true },
    {
      kind: 'choice',
      field: 'brutal_strike',
      label: 'Brutal Strike (gives up the Advantage of Reckless Attack)',
      required: false,
      multiple: 1,
      options: [{ value: 'forceful', label: 'Forceful Blow' }],
      sets: { reckless: true },
    },
  ],
};

const holdPerson: ActionNeeds = {
  kind: 'use',
  fixed: { action_name: 'Hold Person', spell: 'Hold Person' },
  fields: [
    {
      kind: 'choice',
      field: 'slot_level',
      label: 'Spell slot',
      required: true,
      multiple: null,
      options: [
        { value: 2, label: 'Level 2 slot (3 left)', max_targets: 1 },
        { value: 3, label: 'Level 3 slot (2 left)', detail: 'up to 2 creatures', max_targets: 2 },
      ],
    },
    { kind: 'creatures', field: 'target_ids', label: 'Targets', required: true, min: 1, max: 1, candidates: [14, 15] },
  ],
};

const fireball: ActionNeeds = {
  kind: 'use',
  fixed: { action_name: 'Fireball', spell: 'Fireball' },
  fields: [
    { kind: 'choice', field: 'slot_level', label: 'Spell slot', required: true, multiple: null, options: [{ value: 3, label: 'Level 3 slot (2 left)' }] },
    {
      kind: 'point',
      field: 'point',
      label: 'Where it is centred',
      required: true,
      range_ft: 150,
      area: { shape: 'sphere', size_ft: 20, origin: 'point' },
      in_range: [18, 19, 21],
    },
  ],
};

const ready: ActionNeeds = {
  kind: 'use',
  fixed: { action_name: 'ready' },
  fields: [
    { kind: 'text', field: 'trigger', label: 'When it goes off', required: true, placeholder: 'When the goblin steps into the doorway' },
    {
      kind: 'choice',
      field: 'readied_action',
      label: 'What you ready',
      required: true,
      multiple: null,
      options: [
        { value: 'Greataxe', label: 'Greataxe' },
        { value: 'Dash', label: 'Dash' },
      ],
    },
  ],
};

// --- fixtures of this package's own ---------------------------------------------------------

const dodge: ActionNeeds = { kind: 'use', fixed: { action_name: 'dodge' }, fields: [] };

/** A Sorcerer's casting: Metamagic of up to two, the Twinned creature asked for only once Twinned Spell is picked. */
const scorching: ActionNeeds = {
  kind: 'use',
  fixed: { action_name: 'Chromatic Orb', spell: 'Chromatic Orb', free_cast: null },
  fields: [
    { kind: 'creature', field: 'target_id', label: 'Target', required: true, candidates: [3, 4] },
    {
      kind: 'choice',
      field: 'metamagic',
      label: 'Metamagic',
      required: false,
      multiple: 2,
      options: [
        { value: 'Twinned Spell', label: 'Twinned Spell', detail: '1 Sorcery Points' },
        { value: 'Quickened Spell', label: 'Quickened Spell', detail: '2 Sorcery Points' },
        { value: 'Distant Spell', label: 'Distant Spell', detail: '1 Sorcery Points' },
      ],
    },
    { kind: 'creature', field: 'twin_target', label: 'Twinned Spell: the second creature', required: true, candidates: [4], with: { field: 'metamagic', value: 'Twinned Spell' } },
    { kind: 'number', field: 'amount', label: 'How many', required: false, min: 1, max: 3 },
    { kind: 'toggle', field: 'sneak_attack', label: 'Hold back Sneak Attack for a later swing', required: false, value: false },
  ],
};

/** A feature whose options name who they reach: heal an ally or harm a foe. */
const spark: ActionNeeds = {
  kind: 'use',
  fixed: { action_name: 'feature:divine_spark' },
  fields: [
    {
      kind: 'choice',
      field: 'option',
      label: 'Heal or harm',
      required: true,
      multiple: null,
      options: [
        { value: 'heal', label: 'Heal', candidates: [1, 2] },
        { value: 'harm', label: 'Harm', candidates: [3, 4] },
      ],
    },
    { kind: 'creature', field: 'target_id', label: 'Creature', required: true, candidates: [1, 2, 3, 4] },
  ],
};

const brutalTwice: ActionNeeds = {
  ...greataxe,
  fields: greataxe.fields.map((f) =>
    f.kind === 'choice' ? { ...f, multiple: 2, options: [{ value: 'forceful', label: 'Forceful Blow' }, { value: 'hamstring', label: 'Hamstring Blow' }] } : f,
  ),
};

describe('the body built from needs', () => {
  it('sends an action with nothing to fill as its fixed fields alone', () => {
    expect(buildBody(dodge, 1, {})).toEqual({ kind: 'use', actor_id: 1, action_name: 'dodge' });
    expect(canSend(dodge, {})).toBe(true);
  });

  it('puts one creature under the field’s own name, and the fixed name, never a label', () => {
    const picks = pickCreature(greataxe, {}, 'target_id', 10);
    const body = buildBody(greataxe, 1, picks);
    expect(body).toEqual({ kind: 'attack', actor_id: 1, action_name: 'Greataxe', target_id: 10 });
    expect(Object.keys(body)).not.toContain('Target');
    expect(Object.values(body)).not.toContain('Forceful Blow');
    // A creature not on the engine's list is never taken.
    expect(pickCreature(greataxe, {}, 'target_id', 99)).toEqual({});
  });

  it('takes several creatures between min and max, the max set by the slot picked', () => {
    let picks: Picks = pickOption(holdPerson, {}, 'slot_level', 1);
    picks = pickCreature(holdPerson, picks, 'target_ids', 14);
    picks = pickCreature(holdPerson, picks, 'target_ids', 15);
    expect(buildBody(holdPerson, 1, picks)).toEqual({ kind: 'use', actor_id: 1, action_name: 'Hold Person', spell: 'Hold Person', slot_level: 3, target_ids: [14, 15] });
    // At a level 2 slot only one is reached: the second is cut, and a third pick is refused.
    const lower = pickOption(holdPerson, picks, 'slot_level', 0);
    expect(buildBody(holdPerson, 1, lower).target_ids).toEqual([14]);
    expect(pickCreature(holdPerson, pickOption(holdPerson, {}, 'slot_level', 1), 'target_ids', 14)).toEqual({
      slot_level: { kind: 'choice', options: [1] },
      target_ids: { kind: 'creatures', ids: [14] },
    });
  });

  it('sends a point as a cell', () => {
    let picks = pickOption(fireball, {}, 'slot_level', 0);
    expect(canSend(fireball, picks)).toBe(false);
    picks = setPick(fireball, picks, 'point', { kind: 'point', at: { x: 7, y: 3 } });
    expect(buildBody(fireball, 2, picks)).toEqual({ kind: 'use', actor_id: 2, action_name: 'Fireball', spell: 'Fireball', slot_level: 3, point: { x: 7, y: 3 } });
  });

  it('sends a single choice as its value and a multiple one as a list of values', () => {
    const one = pickOption(ready, {}, 'readied_action', 1);
    expect(buildBody(ready, 1, one).readied_action).toBe('Dash');
    let two = pickOption(brutalTwice, {}, 'brutal_strike', 0);
    two = pickOption(brutalTwice, two, 'brutal_strike', 1);
    expect(buildBody(brutalTwice, 1, two).brutal_strike).toEqual(['forceful', 'hamstring']);
    // Over the limit is refused; pressed again, an option is dropped.
    expect(pickOption(greataxe, pickOption(greataxe, {}, 'brutal_strike', 0), 'brutal_strike', 0)).toEqual({});
    const full = pickOption(scorching, pickOption(scorching, {}, 'metamagic', 0), 'metamagic', 1);
    expect(pickOption(scorching, full, 'metamagic', 2)).toBe(full);
  });

  it('sends a number only inside its bounds', () => {
    const base = pickCreature(scorching, {}, 'target_id', 3);
    expect(buildBody(scorching, 1, setPick(scorching, base, 'amount', { kind: 'number', value: 2 })).amount).toBe(2);
    expect(buildBody(scorching, 1, setPick(scorching, base, 'amount', { kind: 'number', value: 7 }))).not.toHaveProperty('amount');
    expect(buildBody(scorching, 1, setPick(scorching, base, 'amount', { kind: 'number', value: 1.5 }))).not.toHaveProperty('amount');
  });

  it('sends a toggle’s own value when on, nothing when off', () => {
    const target = pickCreature(greataxe, {}, 'target_id', 10);
    expect(buildBody(greataxe, 1, setPick(greataxe, target, 'reckless', { kind: 'toggle', on: true })).reckless).toBe(true);
    expect(buildBody(greataxe, 1, setPick(greataxe, target, 'reckless', { kind: 'toggle', on: false }))).not.toHaveProperty('reckless');
    // The engine's value is sent as it is, false included.
    const held = setPick(scorching, pickCreature(scorching, {}, 'target_id', 3), 'sneak_attack', { kind: 'toggle', on: true });
    expect(buildBody(scorching, 1, held).sneak_attack).toBe(false);
  });

  it('sends a typed line trimmed, and an empty one counts as not filled', () => {
    let picks = pickOption(ready, {}, 'readied_action', 0);
    picks = setPick(ready, picks, 'trigger', { kind: 'text', value: '  When the troll moves  ' });
    expect(buildBody(ready, 1, picks)).toEqual({ kind: 'use', actor_id: 1, action_name: 'ready', trigger: 'When the troll moves', readied_action: 'Greataxe' });
    expect(canSend(ready, setPick(ready, picks, 'trigger', { kind: 'text', value: '   ' }))).toBe(false);
  });

  it('keeps every fixed field, leaving out a null one', () => {
    const body = buildBody(scorching, 1, pickCreature(scorching, {}, 'target_id', 3));
    expect(body).toMatchObject({ action_name: 'Chromatic Orb', spell: 'Chromatic Orb' });
    expect(body).not.toHaveProperty('free_cast');
  });
});

describe('with, sets and what a picked option changes', () => {
  it('hides a with field until its field holds the value, then requires it', () => {
    const aimed = pickCreature(scorching, {}, 'target_id', 3);
    expect(showingFields(scorching, aimed).map((f) => f.field)).not.toContain('twin_target');
    expect(canSend(scorching, aimed)).toBe(true);
    const twinned = pickOption(scorching, aimed, 'metamagic', 0);
    expect(showingFields(scorching, twinned).map((f) => f.field)).toContain('twin_target');
    expect(missingFields(scorching, twinned).map((f) => f.field)).toEqual(['twin_target']);
    expect(canSend(scorching, twinned)).toBe(false);
    const done = pickCreature(scorching, twinned, 'twin_target', 4);
    expect(buildBody(scorching, 1, done)).toMatchObject({ metamagic: ['Twinned Spell'], twin_target: 4 });
    // Twinned Spell dropped: its creature goes with it.
    const dropped = pickOption(scorching, done, 'metamagic', 0);
    expect(dropped).not.toHaveProperty('twin_target');
    expect(buildBody(scorching, 1, dropped)).not.toHaveProperty('twin_target');
  });

  it('merges sets while its field is filled, and drops them when it is cleared', () => {
    const target = pickCreature(greataxe, {}, 'target_id', 10);
    const brutal = pickOption(greataxe, target, 'brutal_strike', 0);
    expect(buildBody(greataxe, 1, brutal)).toEqual({ kind: 'attack', actor_id: 1, action_name: 'Greataxe', target_id: 10, brutal_strike: ['forceful'], reckless: true });
    const cleared = pickOption(greataxe, brutal, 'brutal_strike', 0);
    expect(buildBody(greataxe, 1, cleared)).toEqual({ kind: 'attack', actor_id: 1, action_name: 'Greataxe', target_id: 10 });
  });

  it('lets a picked option replace the creature field’s candidates, dropping a creature no longer offered', () => {
    let picks = pickOption(spark, {}, 'option', 0);
    const field = effectiveField(spark, picks, spark.fields[1]!);
    expect(field.kind === 'creature' && field.candidates).toEqual([1, 2]);
    picks = pickCreature(spark, picks, 'target_id', 2);
    expect(buildBody(spark, 1, picks).target_id).toBe(2);
    picks = pickOption(spark, picks, 'option', 1);
    expect(picks).not.toHaveProperty('target_id');
    expect(pickCreature(spark, picks, 'target_id', 2)).toEqual(picks);
    expect(buildBody(spark, 1, pickCreature(spark, picks, 'target_id', 3))).toEqual({ kind: 'use', actor_id: 1, action_name: 'feature:divine_spark', option: 'harm', target_id: 3 });
  });

  it('lets a picked option’s max_targets replace the creatures field’s max', () => {
    const at3 = effectiveField(holdPerson, pickOption(holdPerson, {}, 'slot_level', 1), holdPerson.fields[1]!);
    expect(at3.kind === 'creatures' && at3.max).toBe(2);
    const plain = effectiveField(holdPerson, {}, holdPerson.fields[1]!);
    expect(plain.kind === 'creatures' && plain.max).toBe(1);
    // A picks object from an older list is settled against the newer one.
    expect(settle(holdPerson, { target_ids: { kind: 'creatures', ids: [14, 15, 99] } })).toEqual({ target_ids: { kind: 'creatures', ids: [14] } });
  });

  it('enables "Do it" exactly when every required showing field is filled', () => {
    expect(canSend(holdPerson, {})).toBe(false);
    const slot = pickOption(holdPerson, {}, 'slot_level', 0);
    expect(canSend(holdPerson, slot)).toBe(false);
    expect(canSend(holdPerson, pickCreature(holdPerson, slot, 'target_ids', 15))).toBe(true);
    // Optional fields never hold it back.
    expect(canSend(greataxe, pickCreature(greataxe, {}, 'target_id', 10))).toBe(true);
  });

  it('aims the map at the first required map field still empty, or the one the player chose', () => {
    expect(activeMapField(holdPerson, {})?.field).toBe('target_ids');
    expect(activeMapField(fireball, {})?.field).toBe('point');
    const filled = setPick(fireball, {}, 'point', { kind: 'point', at: { x: 1, y: 1 } });
    expect(activeMapField(fireball, filled)).toBeNull();
    expect(activeMapField(fireball, filled, 'point')?.field).toBe('point');
  });
});

describe('unavailable and gap', () => {
  const unavailable: ActionNeeds = { ...dodge, unavailable: 'At speed 0 while grappled, Dodge does nothing.' };
  const gapped: ActionNeeds = { kind: 'use', fixed: { action_name: 'Wish' }, fields: [], gap: 'A spell written for this table is cast from the chat for now.' };

  it('never sends an unavailable action and says why', async () => {
    expect(canSend(unavailable, {})).toBe(false);
    const sent: WindowAction[] = [];
    const turn = new TurnController(null, deps({ send: async (_, body) => (sent.push(body), reply(fight())) }));
    turn.sync(fight({ legal_actions: [{ id: 'dodge', label: 'Dodge', hint: '', needs: unavailable }] }), 7);
    const button = turn.sorted.groups[0]!.buttons[0]!;
    expect(button.unavailable).toBe(unavailable.unavailable);
    await turn.choose(button);
    expect(sent).toEqual([]);
    expect(turn.note).toBe(unavailable.unavailable);
    expect(turn.picker).toBeNull();
    expect(strings.battle.turn.notAvailable(button.unavailable!)).toContain('Dodge does nothing');
  });

  it('lists a gap as text with its sentence, and anything without needs as before', () => {
    const sorted = sortActions([
      { id: 'cast:Wish', label: 'Cast Wish', hint: 'Slots open.', needs: gapped },
      { id: 'reaction:Parry', label: 'Reaction: Parry', hint: '', needs: { kind: 'none', fixed: {}, fields: [], gap: 'A reaction goes off when what triggers it happens, not on your turn.' } },
      { id: 'death_save', label: 'Death saving throw', hint: '', needs: { kind: 'none', fixed: {}, fields: [] } },
      { id: 'cast:Old Spell', label: 'Cast Old Spell', hint: '' },
    ]);
    expect(sorted.listed.map((a) => [a.id, a.needs?.gap ?? null])).toEqual([
      ['cast:Wish', gapped.gap],
      ['reaction:Parry', 'A reaction goes off when what triggers it happens, not on your turn.'],
      ['death_save', null],
      ['cast:Old Spell', null],
    ]);
    expect(sorted.uses).toEqual([]);
  });
});

describe('the turn bar for a level 11 caster', () => {
  const spell = (name: string, extra: Partial<ActionNeeds> = {}): LegalAction => ({
    id: `cast:${name}`,
    label: `Cast ${name}`,
    hint: '',
    needs: { kind: 'use', fixed: { action_name: name, spell: name }, fields: [{ kind: 'creature', field: 'target_id', label: 'Target', required: true, candidates: [3] }], ...extra },
  });
  const plain = (id: string, label: string, extra: Partial<ActionNeeds> = {}): LegalAction => ({ id, label, hint: '', needs: { kind: 'use', fixed: { action_name: id }, fields: [], ...extra } });
  const list: LegalAction[] = [
    { id: 'move', label: 'Move (30 ft left)', hint: '', needs: { kind: 'move', fixed: {}, fields: [] } },
    { id: 'attack:Quarterstaff', label: 'Attack: Quarterstaff', hint: '', needs: greataxe },
    ...['Fire Bolt', 'Ray of Frost', 'Shocking Grasp', 'Toll the Dead', 'Magic Missile', 'Shield', 'Misty Step', 'Scorching Ray', 'Hold Person', 'Fireball', 'Counterspell', 'Haste', 'Banishment', 'Polymorph', 'Wall of Fire', 'Cone of Cold', 'Disintegrate', 'Chain Lightning'].map((name) => spell(name)),
    spell('Wish', { gap: 'A spell written for this table is cast from the chat for now.' }),
    plain('feature:arcane_recovery', 'Arcane Recovery (1 left)', { unavailable: 'Arcane Recovery is taken on a Short Rest.' }),
    plain('feature:portent', 'Portent (2 left)'),
    plain('feature:misty_escape', 'Bonus action: Misty Escape'),
    plain('bonus:Second Wind', 'Bonus action: Second Wind'),
    plain('bonus:Cunning Action', 'Bonus action: Cunning Action', { gap: 'This action names its own targets in its text.' }),
    ...['dash', 'disengage', 'dodge', 'hide', 'utilize'].map((id) => plain(id, id)),
    { id: 'help', label: 'Help', hint: '', needs: { kind: 'use', fixed: { action_name: 'help' }, fields: [{ kind: 'creature', field: 'target_id', label: 'Ally to help', required: true, candidates: [2] }] } },
    { id: 'ready', label: 'Ready', hint: '', needs: ready },
    { id: 'reaction:Shield', label: 'Reaction: Shield', hint: '', needs: { kind: 'none', fixed: {}, fields: [], gap: 'A reaction goes off when what triggers it happens, not on your turn.' } },
  ];

  it('puts attacks first, then spells, features, Bonus Actions and the standard actions, each a labelled group', () => {
    expect(list.length).toBeGreaterThanOrEqual(30);
    const sorted = sortActions(list);
    expect(sorted.attacks.map((a) => a.text)).toEqual(['Quarterstaff']);
    expect(sorted.groups.map((g) => [g.key, g.label, g.buttons.length])).toEqual([
      ['spell', 'Spells', 18],
      ['feature', 'Features', 2],
      ['bonus', 'Bonus Actions', 2],
      ['standard', 'Actions', 7],
    ]);
    expect(sorted.groups[0]!.buttons[0]!.text).toBe('Fire Bolt');
    expect(sorted.groups[2]!.buttons.map((b) => b.text)).toEqual(['Misty Escape', 'Second Wind']);
    expect(sorted.groups[1]!.buttons.find((b) => b.id === 'feature:arcane_recovery')?.unavailable).toBe('Arcane Recovery is taken on a Short Rest.');
    expect(sorted.listed.map((a) => a.id)).toEqual(['cast:Wish', 'bonus:Cunning Action', 'reaction:Shield']);
    expect(placeOf('move', 'Move', list[0]!.needs)).toEqual({ kind: 'map' });
  });
});

// --- the controller -------------------------------------------------------------------------

const hero = combatant({ id: 1, name: 'Bram', team: 'party', kind: 'pc', x: 2, y: 2 });
const friend = combatant({ id: 2, name: 'Elowen', team: 'party', kind: 'companion', x: 1, y: 1 });
const goblin = combatant({ id: 3, name: 'Goblin', team: 'enemy', kind: 'monster', x: 3, y: 2 });
const wolf = combatant({ id: 4, name: 'Wolf', team: 'enemy', kind: 'monster', x: 6, y: 6 });

const help: ActionNeeds = { kind: 'use', fixed: { action_name: 'help' }, fields: [{ kind: 'creature', field: 'target_id', label: 'Ally to help', required: true, candidates: [2] }] };
const shove: ActionNeeds = {
  kind: 'use',
  fixed: { action_name: 'shove' },
  fields: [
    { kind: 'creature', field: 'target_id', label: 'Creature to shove', required: true, candidates: [3] },
    { kind: 'toggle', field: 'shove_prone', label: 'Knock it prone instead of pushing it', required: false, value: true },
  ],
};

const LEGAL: LegalAction[] = [
  { id: 'attack:Greataxe', label: 'Attack: Greataxe', hint: '', needs: { ...greataxe, fields: greataxe.fields.map((f) => (f.kind === 'creature' ? { ...f, candidates: [3, 4] } : f)) } },
  { id: 'dodge', label: 'Dodge', hint: '', needs: dodge },
  { id: 'help', label: 'Help', hint: '', needs: help },
  { id: 'shove', label: 'Shove', hint: '', needs: shove },
  { id: 'cast:Fireball', label: 'Cast Fireball', hint: '', needs: { ...fireball, fields: fireball.fields.map((f) => (f.kind === 'point' ? { ...f, in_range: [3, 4] } : f)) } },
];

function fight(over: Partial<BattleState> = {}, activeId = 1): BattleState {
  const combatants = over.combatants ?? [hero, friend, goblin, wolf];
  const up = combatants.find((c) => c.id === activeId) ?? null;
  return {
    encounter: { id: 5, status: 'active', round: 1, turn_index: 0, seed: 1, visibility: 'bars', outcome: null, driver: 'window' },
    map: { w: 8, h: 8, rows: Array.from({ length: 8 }, () => '........'), features: [] },
    round: 1,
    turn_index: 0,
    combatants,
    active: up ? { id: up.id, name: up.name, team: up.team, kind: up.kind } : null,
    legal_actions: LEGAL,
    effects: [],
    log_tail: [],
    ...over,
  };
}

const press = (key: string, over: Partial<FightKeyPress> = {}): FightKeyPress => ({
  key,
  shift: false,
  modified: false,
  repeat: false,
  source: null,
  modalOpen: false,
  dockWaiting: false,
  ...over,
});

const flush = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));

function deps(over: Partial<TurnDeps> = {}): TurnDeps {
  let off: number | null = null;
  return {
    send: async () => reply(fight()),
    previewMove: async () => ({ reachable: true, path: [], cost_ft: 5, movement_left_after: 25, provokes: [], stops_at: null, why_not: null }),
    previewAttack: async () => ({ can_attack: true, why_not: null, distance_ft: 5, line_of_sight: true, cover: 'none', range: 'reach', advantage: 'none', reasons: [] }),
    nudgeOff: { read: () => off, write: (id) => (off = id) },
    ...over,
  };
}

function reply(state: BattleState): ActReply {
  return { action: 'use', log: [], state };
}

const button = (turn: TurnController, id: string) => turn.sorted.groups.flatMap((g) => g.buttons).find((b) => b.id === id)!;

describe('the picker on the turn bar', () => {
  it('sends an action with nothing to fill at once, as Dash is', async () => {
    const sent: WindowAction[] = [];
    const turn = new TurnController(null, deps({ send: async (_, body) => (sent.push(body), reply(fight())) }));
    turn.sync(fight(), 7);
    await turn.choose(button(turn, 'dodge'));
    expect(sent).toEqual([{ kind: 'use', actor_id: 1, action_name: 'dodge' }]);
    expect(turn.picker).toBeNull();
  });

  it('opens a picker, picks by Tab and Space, sends with "Do it", and closes', async () => {
    const sent: WindowAction[] = [];
    const turn = new TurnController(null, deps({ send: async (_, body) => (sent.push(body), reply(fight())) }));
    turn.sync(fight(), 7);
    await turn.choose(button(turn, 'shove'));
    expect(turn.picker?.id).toBe('shove');
    expect(turn.pickField?.field).toBe('target_id');
    turn.onKey(press('Tab'));
    expect(turn.picker?.keyed).toBe(3);
    const before = turn.doItFocus;
    turn.onKey(press(' '));
    expect(turn.picker?.picks).toEqual({ target_id: { kind: 'creature', id: 3 } });
    expect(turn.doItFocus).toBe(before + 1);
    await turn.sendPicker();
    expect(sent).toEqual([{ kind: 'use', actor_id: 1, action_name: 'shove', target_id: 3 }]);
    expect(turn.picker).toBeNull();
  });

  it('keeps the picks and shows the server’s sentence when it refuses', async () => {
    const turn = new TurnController(null, deps({ send: async () => Promise.reject(new Error('Goblin is too big to shove.')) }));
    turn.sync(fight(), 7);
    await turn.choose(button(turn, 'shove'));
    turn.pickCreature('target_id', 3);
    await turn.sendPicker();
    expect(turn.picker?.error).toBe('Goblin is too big to shove.');
    expect(turn.picker?.picks).toEqual({ target_id: { kind: 'creature', id: 3 } });
  });

  it('closes with Escape or Cancel and sends nothing', async () => {
    const sent: WindowAction[] = [];
    const turn = new TurnController(null, deps({ send: async (_, body) => (sent.push(body), reply(fight())) }));
    turn.sync(fight(), 7);
    await turn.choose(button(turn, 'help'));
    expect(turn.onKey(press('Escape'))).toBe(true);
    expect(turn.picker).toBeNull();
    await turn.choose(button(turn, 'help'));
    turn.closePicker();
    expect(turn.picker).toBeNull();
    expect(sent).toEqual([]);
  });

  it('picks a creature on the map only among the ringed ones, and a point anywhere', async () => {
    const turn = new TurnController(null, deps());
    turn.sync(fight(), 7);
    await turn.choose(button(turn, 'help'));
    turn.clickCell({ x: 3, y: 2 });
    expect(turn.note).toBe(strings.picker.notCandidate('Goblin'));
    turn.clickCell({ x: 1, y: 1 });
    expect(turn.picker?.picks).toEqual({ target_id: { kind: 'creature', id: 2 } });
    await turn.choose(button(turn, 'cast:Fireball'));
    turn.clickCell({ x: 5, y: 5 });
    expect(turn.picker?.picks.point).toEqual({ kind: 'point', at: { x: 5, y: 5 } });
    // The keyboard: Tab jumps to a creature in range, the arrows move on from it, Space picks the cell.
    turn.setPick('point', null);
    turn.onKey(press('Tab'));
    turn.onKey(press('ArrowDown'));
    turn.onKey(press(' '));
    expect(turn.picker?.picks.point).toEqual({ kind: 'point', at: { x: 3, y: 3 } });
  });

  it('gives an armed attack its options and sends them with the foe clicked', async () => {
    const sent: WindowAction[] = [];
    const turn = new TurnController(null, deps({ send: async (_, body) => (sent.push(body), reply(fight())) }));
    turn.sync(fight(), 7);
    turn.arm('Greataxe');
    expect(turn.picker?.quick).toBe(true);
    expect(turn.quickSkip).toEqual(['target_id']);
    turn.setPick('reckless', { kind: 'toggle', on: true });
    turn.clickFoe(3);
    await flush();
    expect(sent).toEqual([{ kind: 'attack', actor_id: 1, action_name: 'Greataxe', target_id: 3, reckless: true }]);
  });
});

describe('keys while a call is in flight', () => {
  /** A send that answers only when told to. */
  function slowDeps() {
    const sent: WindowAction[] = [];
    const answers: Array<() => void> = [];
    let next: BattleState = fight();
    const d = deps({
      send: (_, body) => {
        sent.push(body);
        return new Promise<ActReply>((resolve) => answers.push(() => resolve(reply(next))));
      },
    });
    return { d, sent, answer: () => answers.shift()!(), setNext: (state: BattleState) => (next = state) };
  }

  it('applies a key that changes only the window at once', async () => {
    const slow = slowDeps();
    const turn = new TurnController(null, slow.d);
    turn.sync(fight(), 7);
    void turn.choose(button(turn, 'dodge'));
    expect(turn.busy).toBe(true);
    expect(turn.onKey(press('a'))).toBe(true);
    expect(turn.armed).toBe('Greataxe');
    turn.onKey(press('Tab'));
    expect(turn.targetId).not.toBeNull();
    turn.onKey(press('Escape'));
    expect(turn.armed).toBeNull();
    turn.onKey(press('m'));
    expect(turn.moveMode).toBe(true);
    slow.answer();
    await flush();
  });

  it('holds a sending key until the turn bar is free, then applies it once', async () => {
    const slow = slowDeps();
    const turn = new TurnController(null, slow.d);
    turn.sync(fight({ legal_actions: LEGAL.filter((a) => a.id !== 'dodge' && a.id !== 'help' && a.id !== 'shove' && a.id !== 'cast:Fireball') }), 7);
    void turn.choose({ id: 'dash', name: 'dash', text: 'Dash', hint: '', needs: { kind: 'use', fixed: { action_name: 'dash' }, fields: [] } });
    turn.onKey(press('a'));
    turn.onKey(press(' '));
    turn.onKey(press(' '));
    expect(slow.sent).toHaveLength(1);
    slow.answer();
    await flush();
    expect(slow.sent).toHaveLength(2);
    expect(slow.sent[1]).toMatchObject({ kind: 'attack', actor_id: 1, action_name: 'Greataxe' });
    slow.answer();
    await flush();
    expect(slow.sent).toHaveLength(2);
  });

  it('never applies a waiting key after the turn has passed to someone else', async () => {
    const slow = slowDeps();
    const combat = new CombatStore(false);
    combat.applySnapshot(fight());
    const turn = new TurnController(combat, slow.d);
    turn.sync(combat.state!, 7);
    void turn.choose(button(turn, 'dodge'));
    turn.onKey(press('e'));
    // The event that the turn passed arrives before the reply.
    combat.applySnapshot(fight({}, 3));
    turn.sync(combat.state!, 7);
    slow.answer();
    await flush();
    expect(slow.sent).toEqual([{ kind: 'use', actor_id: 1, action_name: 'dodge' }]);
  });

  /** Help pressed with "Do it" during Dodge's call, then Shove opened and filled before the reply. */
  function doItThenAnother(turn: TurnController): void {
    void turn.choose(button(turn, 'dodge'));
    void turn.choose(button(turn, 'help'));
    turn.pickCreature('target_id', 2);
    void turn.sendPicker();
    void turn.choose(button(turn, 'shove'));
    turn.pickCreature('target_id', 3);
    expect(turn.picker?.id).toBe('shove');
  }

  it('sends a "Do it" pressed during a call once, with the picker it was pressed on, never the one open by then', async () => {
    const slow = slowDeps();
    const turn = new TurnController(null, slow.d);
    turn.sync(fight(), 7);
    doItThenAnother(turn);
    expect(slow.sent).toHaveLength(1);
    slow.answer();
    await flush();
    expect(slow.sent).toEqual([
      { kind: 'use', actor_id: 1, action_name: 'dodge' },
      { kind: 'use', actor_id: 1, action_name: 'help', target_id: 2 },
    ]);
    slow.answer();
    await flush();
    expect(slow.sent).toHaveLength(2);
    // The second picker is the player's own work: it stays open with its picks, unsent.
    expect(turn.picker).toMatchObject({ id: 'shove', picks: { target_id: { kind: 'creature', id: 3 } } });
  });

  it('drops a waiting "Do it" when the turn has passed, and sends nothing in its place', async () => {
    const slow = slowDeps();
    const combat = new CombatStore(false);
    combat.applySnapshot(fight());
    const turn = new TurnController(combat, slow.d);
    turn.sync(combat.state!, 7);
    doItThenAnother(turn);
    combat.applySnapshot(fight({}, 3));
    turn.sync(combat.state!, 7);
    slow.answer();
    await flush();
    expect(slow.sent).toEqual([{ kind: 'use', actor_id: 1, action_name: 'dodge' }]);
  });

  it('drops a waiting "Do it" whose action is no longer legal, and sends nothing in its place', async () => {
    for (const legal of [LEGAL.filter((a) => a.id !== 'help'), LEGAL.map((a) => (a.id === 'help' ? { ...a, needs: { ...help, unavailable: 'Your action is spent.' } } : a))]) {
      const slow = slowDeps();
      const combat = new CombatStore(false);
      combat.applySnapshot(fight());
      const turn = new TurnController(combat, slow.d);
      turn.sync(combat.state!, 7);
      doItThenAnother(turn);
      // The event that Help is gone arrives before the reply.
      combat.applySnapshot(fight({ legal_actions: legal }));
      turn.sync(combat.state!, 7);
      slow.answer();
      await flush();
      expect(slow.sent).toEqual([{ kind: 'use', actor_id: 1, action_name: 'dodge' }]);
    }
  });

  it('drops a waiting turn-bar button with nothing to fill once its action is no longer legal', async () => {
    const slow = slowDeps();
    const combat = new CombatStore(false);
    combat.applySnapshot(fight());
    const turn = new TurnController(combat, slow.d);
    turn.sync(combat.state!, 7);
    void turn.choose({ id: 'dash', name: 'dash', text: 'Dash', hint: '', needs: { kind: 'use', fixed: { action_name: 'dash' }, fields: [] } });
    void turn.choose(button(turn, 'dodge'));
    combat.applySnapshot(fight({ legal_actions: LEGAL.filter((a) => a.id !== 'dodge') }));
    turn.sync(combat.state!, 7);
    slow.answer();
    await flush();
    expect(slow.sent).toEqual([{ kind: 'use', actor_id: 1, action_name: 'dash' }]);
  });
});

// --- the fight screen's loose ends ----------------------------------------------------------

describe('a foe’s hidden AC', () => {
  const hidden = combatant({ id: 9, name: 'Ogre', team: 'enemy', kind: 'monster', ac: null });

  it('prints no AC at all for a null', () => {
    const lines = tokenTooltip(hidden, { visibility: 'full' });
    expect(lines.some((line) => line.startsWith('AC'))).toBe(false);
    expect(lines.join(' ')).not.toContain('null');
    const { body } = render(CombatantCard, { props: { combatant: hidden, visibility: 'full', campaignId: 1 } });
    expect(body).not.toContain('null');
    expect(body).not.toMatch(/>AC</);
    expect(tokenTooltip({ ...hidden, ac: 15 }, { visibility: 'full' })).toContain('AC 15');
  });
});

describe('a map feature’s own cells', () => {
  const wall: MapFeature = { x: 2, y: 2, w: 3, h: 3, kind: 'wall', label: 'Old wall', cells: [{ x: 2, y: 2 }, { x: 3, y: 2 }, { x: 4, y: 2 }] };

  it('describes a cell as the feature only when the cell is one of its own', () => {
    expect(featureAt([wall], { x: 3, y: 2 })).toBe(0);
    expect(featureAt([wall], { x: 3, y: 3 })).toBe(-1);
    expect(featureNotes([wall])[0]!.name).toBe('Wall');
  });

  it('falls back to the bounds for a feature from an older server', () => {
    const { cells: _cells, ...old } = wall;
    expect(featureAt([old], { x: 3, y: 3 })).toBe(0);
    expect(featureAt([old], { x: 5, y: 3 })).toBe(-1);
  });
});

describe('watch mode', () => {
  const watched = (activeId = 1): BattleState => {
    const state = fight({}, activeId);
    return { ...state, encounter: { ...state.encounter, auto_party: true } };
  };

  it('says the engine plays both sides, and the fight’s keys do nothing', () => {
    const turn = new TurnController(null, deps());
    turn.sync(watched(), 7);
    expect(turn.watching).toBe(true);
    expect(turn.actor).toBeNull();
    expect(turn.canAct).toBe(false);
    for (const key of ['m', 'a', 'e', 'Tab', ' ', 'Escape']) expect(turn.onKey(press(key))).toBe(false);
    expect(strings.battle.turn.watchingShown('Bram')).toBe('The engine is playing both sides: showing Bram’s turn');
  });

  it('switches with one call, and takes the answer’s state', async () => {
    const sent: WindowAction[] = [];
    const combat = new CombatStore(false);
    combat.applySnapshot(fight());
    const turn = new TurnController(combat, deps({ send: async (_, body) => (sent.push(body), reply(watched())) }));
    turn.sync(combat.state!, 7);
    await turn.setWatch(true);
    expect(sent).toEqual([{ kind: 'watch', on: true }]);
    expect(combat.state?.encounter.auto_party).toBe(true);
    turn.sync(combat.state!, 7);
    expect(turn.watching).toBe(true);
    expect(turn.watchWanted).toBeNull();
  });

  it('shows the party’s turns one step at a time while it is on', () => {
    const event = (state: BattleState) => ({ tool: 'act', encounter_id: 5, log: [], state });
    expect(isBeat(fight(), event(fight()), 0)).toBe(false);
    expect(isBeat(watched(), event(watched()), 0)).toBe(true);
    expect(isBeat(fight(), event(watched()), 0)).toBe(true);
  });
});

describe('an ended fight', () => {
  const ended = (): BattleState => {
    const state = fight();
    return { ...state, encounter: { ...state.encounter, status: 'ended' } };
  };

  it('shades nothing as reachable and acts on no click', () => {
    const state = ended();
    expect(reachable(state.map, state.combatants, hero).size).toBeGreaterThan(0);
    expect(reachableShown(state, hero).size).toBe(0);
    expect(reachableShown(fight(), hero).size).toBeGreaterThan(0);
    const sent: WindowAction[] = [];
    const turn = new TurnController(null, deps({ send: async (_, body) => (sent.push(body), reply(state)) }));
    turn.sync(state, 7);
    turn.clickCell({ x: 3, y: 3 });
    turn.clickFoe(3);
    expect(turn.onKey(press('e'))).toBe(false);
    expect(sent).toEqual([]);
  });
});

describe('Undo beside a reaction card', () => {
  it('is not offered while a reaction card holds the fight', () => {
    const combat = new CombatStore(false);
    combat.applySnapshot(fight());
    const turn = new TurnController(combat, deps());
    const props = { battle: fight(), log: [], totals: new Map(), campaignId: 7, turn, keyless: true };
    expect(render(Battle, { props }).body).toContain(strings.battle.undo.ask);
    combat.holdBeatsForReaction(true, 'Elowen');
    expect(render(Battle, { props }).body).not.toContain(strings.battle.undo.ask);
  });
});
