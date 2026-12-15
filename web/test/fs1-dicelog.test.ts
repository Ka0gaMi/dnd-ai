// FS1a package 4: the dice log labels a fight's rolls by roller and kind, shows a foe's open roll with its
// dice and total, takes a combat event's rolls in without duplicates, and never shows a hidden or undone one.
import { describe, expect, it } from 'vitest';
import { render } from 'svelte/server';
import DiceLog from '../src/components/DiceLog.svelte';
import { applyCombatRolls, entryFromRow, mergeRolls, rollLabel, type FightRollRow } from '../src/lib/dicelog';
import { GameStore } from '../src/lib/store.svelte';
import type { BattleState, CombatLogEntry, GameEvent } from '../src/lib/types';

const row = (over: Partial<FightRollRow> = {}): FightRollRow => ({
  id: 7,
  event_id: null,
  expr: '1d20+4',
  groups: [{ value: 17, dice: [{ value: 17, modifiers: [] }] }, '+', 4],
  total: 21,
  purpose: 'Scimitar',
  dc: null,
  outcome: null,
  overridden: 0,
  ts: '2026-12-15T10:00:00.000Z',
  roll_type: 'attack',
  encounter_id: 5,
  combatant_id: 2,
  roller: 'Goblin Warrior',
  team: 'enemy',
  log_id: 40,
  ...over,
});

const state = (): BattleState =>
  ({
    encounter: { id: 5, status: 'active', round: 1, turn_index: 0, seed: 7, visibility: 'bars', outcome: null },
    map: { w: 2, h: 2, rows: ['..', '..'], features: [] },
    round: 1,
    turn_index: 0,
    combatants: [],
    active: null,
    legal_actions: [],
    effects: [],
    log_tail: [],
  }) as unknown as BattleState;

const logEntry = (over: Partial<CombatLogEntry> = {}): CombatLogEntry => ({
  id: 41,
  round: 1,
  actor_id: null,
  target_id: null,
  kind: 'attack',
  payload: null,
  text: '',
  ts: '2026-12-15T10:00:00.000Z',
  ...over,
});

const combatEvent = (rolls: FightRollRow[], log: CombatLogEntry[] = [], tool = 'attack'): GameEvent => ({
  campaign_id: 1,
  event_id: 90,
  kind: 'combat',
  text: 'Goblin Warrior attacks.',
  ts: '2026-12-15T10:00:00.000Z',
  payload: { tool, encounter_id: 5, log, state: state(), rolls },
});

describe('the dice log label', () => {
  it('names the roller and the kind of every fight roll', () => {
    const kinds: Array<[string, string]> = [
      ['attack', 'Goblin Warrior · attack'],
      ['save', 'Goblin Warrior · save'],
      ['check', 'Goblin Warrior · check'],
      ['damage', 'Goblin Warrior · damage'],
      ['healing', 'Goblin Warrior · healing'],
      ['initiative', 'Goblin Warrior · initiative'],
      ['death_save', 'Goblin Warrior · death save'],
      ['other', 'Goblin Warrior · other'],
    ];
    for (const [kind, label] of kinds) expect(rollLabel(entryFromRow(row({ roll_type: kind })))).toBe(label);
    expect(rollLabel(entryFromRow(row({ roller: 'Borg', team: 'party', roll_type: 'damage' })))).toBe('Borg · damage');
  });

  it("keeps a roll made outside a fight under its own purpose", () => {
    expect(rollLabel(entryFromRow(row({ roller: null, roll_type: 'check', encounter_id: null, purpose: 'Stealth check' })))).toBe(
      'Stealth check',
    );
  });
});

describe("a foe's open roll", () => {
  it('shows its dice, its total and what it was for, labelled by roller and kind, and calls its target an AC', () => {
    const { body } = render(DiceLog, { props: { rolls: [entryFromRow(row({ dc: 15 }))] } });
    expect(body).toContain('Goblin Warrior · attack');
    expect(body).toContain('Scimitar');
    expect(body).toMatch(/class="die num[^"]*"[^>]*>\s*17\s*</);
    expect(body).toMatch(/class="total num[^"]*"[^>]*>21</);
    expect(body).toContain('AC 15');
    expect(body).not.toContain('DC 15');
  });

  it('still calls the number a save is made against a DC', () => {
    const { body } = render(DiceLog, { props: { rolls: [entryFromRow(row({ roll_type: 'save', purpose: 'DEX save', dc: 13 }))] } });
    expect(body).toContain('Goblin Warrior · save');
    expect(body).toContain('DC 13');
  });
});

describe('rolls arriving on combat events', () => {
  it("puts the call's rolls on top, newest first, and never twice", () => {
    const store = new GameStore();
    store.setRolls([row({ id: 3, roll_type: 'initiative', purpose: 'Initiative', log_id: 10 })]);
    const attackRoll = row({ id: 7 });
    const damageRoll = row({ id: 8, roll_type: 'damage', purpose: 'Scimitar (slashing)', expr: '1d6+2', total: 5 });
    expect(store.apply({ type: 'event', event: combatEvent([attackRoll, damageRoll]) })).toBe('none');
    expect(store.rolls.map((entry) => entry.key)).toEqual(['r8', 'r7', 'r3']);
    // The same event again, and then the dice log refetched: still one line each.
    store.apply({ type: 'event', event: combatEvent([attackRoll, damageRoll]) });
    expect(store.rolls.map((entry) => entry.key)).toEqual(['r8', 'r7', 'r3']);
    store.setRolls([damageRoll, attackRoll, row({ id: 3, roll_type: 'initiative', purpose: 'Initiative', log_id: 10 })]);
    expect(store.rolls.map((entry) => entry.key)).toEqual(['r8', 'r7', 'r3']);
  });

  it("replaces a clicked roll's early entry with the fight's row, which knows it is an attack", () => {
    const store = new GameStore();
    store.apply({
      type: 'event',
      event: {
        campaign_id: 1,
        event_id: 55,
        kind: 'roll',
        text: 'Attack: Greatsword: 1d20+5: [12]+5 = 17',
        ts: '2026-12-15T10:00:00.000Z',
        payload: { expr: '1d20+5', total: 17 },
      },
    });
    expect(store.rolls.map((entry) => entry.key)).toEqual(['e55']);
    store.apply({
      type: 'event',
      event: combatEvent([row({ id: 12, event_id: 55, roller: 'Borg', team: 'party', purpose: 'Attack: Greatsword', total: 17 })]),
    });
    expect(store.rolls).toHaveLength(1);
    expect(rollLabel(store.rolls[0]!)).toBe('Borg · attack');
  });

  it('merges by key, keeping a listed entry where it stands', () => {
    const a = entryFromRow(row({ id: 1 }));
    const b = entryFromRow(row({ id: 2 }));
    const b2 = entryFromRow(row({ id: 2, total: 9 }));
    const c = entryFromRow(row({ id: 3 }));
    expect(mergeRolls([b, a], [b2, c], 50).map((entry) => [entry.key, entry.total])).toEqual([
      ['r3', 21],
      ['r2', 9],
      ['r1', 21],
    ]);
  });
});

describe('what the dice log never shows', () => {
  it('drops a hidden row and an undone one, whatever brings them', () => {
    const store = new GameStore();
    store.setRolls([row({ id: 1, hidden: true }), row({ id: 2, undone: true }), row({ id: 3 })]);
    expect(store.rolls.map((entry) => entry.key)).toEqual(['r3']);
    store.apply({ type: 'event', event: combatEvent([row({ id: 4, hidden: true }), row({ id: 5 })]) });
    expect(store.rolls.map((entry) => entry.key)).toEqual(['r5', 'r3']);
  });

  it("takes an undone call's rolls off the list when the undo's combat event arrives", () => {
    const store = new GameStore();
    store.setRolls([row({ id: 9, log_id: 52 }), row({ id: 8, log_id: 50 }), row({ id: 3, log_id: 12 }), row({ id: 2, roller: null, log_id: null })]);
    const undo = logEntry({ id: 53, kind: 'undo', payload: { tool: 'attack', reverted_log_ids: { from: 50, to: 52 } } });
    expect(store.apply({ type: 'event', event: combatEvent([], [undo], 'undo_last_combat_action') })).toBe('none');
    expect(store.rolls.map((entry) => entry.key)).toEqual(['r3', 'r2']);
  });

  it('leaves the list as it was for a combat event with no rolls and no undo', () => {
    const list = [entryFromRow(row())];
    expect(applyCombatRolls(list, { tool: 'move', encounter_id: 5, log: [logEntry()], state: state() }, 50)).toBe(list);
  });
});
