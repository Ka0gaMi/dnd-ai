// FS1a package 12: harness v0's smoke - the scripted player plays the tutorial and the ambush to the end through the
// window's own routes on pinned dice, every invariant checked, and watches one fight; nothing is written to disk.
import { describe, expect, it } from 'vitest';
import { dmNotes, logTotals, shapeErrors, SHAPES, stateLeaks, targetNumbers } from '../scripts/playtest/v0-invariants.mjs';
import { CHECKS, runHarness, type CheckId, type FightResult, type HarnessOptions } from '../scripts/playtest/v0-play.mjs';
import { renderMarkdown, reportJson, type RunMeta } from '../scripts/playtest/v0-report.mjs';

const OPTIONS: Omit<HarnessOptions, 'scenarios' | 'diceSeed'> = { seeds: 1, watch: false, rounds: 30, waitMs: 15_000 };

const META: RunMeta = {
  started_at: '2026-12-15T00:00:00.000Z',
  player: 'harness-v0',
  scenario: 'tutorial',
  mode: 'scripted',
  seeds: 1,
  dice_seed: 1,
  rounds: 30,
  reactions: 'take attacks',
  command: 'test',
  git_branch: null,
  git_commit: null,
};

/** A fight's breaks in a line each, so a failing expectation names what broke. */
const broken = (fight: FightResult): string => fight.breaks.map((b) => `${b.check} (${b.turn}): ${b.detail} ${b.request ?? ''} ${b.reply ?? ''}`).join('\n');

/** What two runs on the same dice must agree on. */
const outcomeOf = (fight: FightResult) => ({
  outcome: fight.outcome,
  rounds: fight.rounds,
  seed: fight.battlefield_seed,
  party: fight.party.map((m) => [m.name, m.hp, m.alive, m.dropped]),
});

describe('harness v0', () => {
  it('plays the tutorial and the ambush to their end on pinned dice, every invariant checked and holding', async () => {
    const tutorial = await runHarness({ ...OPTIONS, scenarios: ['tutorial'], diceSeed: 1 });
    const ambush = await runHarness({ ...OPTIONS, scenarios: ['ambush'], diceSeed: 2 });
    for (const result of [tutorial, ambush]) {
      expect(result.fights).toHaveLength(1);
      const fight = result.fights[0]!;
      expect(fight.breaks, broken(fight)).toEqual([]);
      expect(['victory', 'defeat']).toContain(fight.outcome);
      expect(fight.abandoned).toBe(false);
      // Every check ran in a scripted fight, the undo and the refused attack included.
      for (const id of Object.keys(CHECKS) as CheckId[]) expect(fight.checks[id], id).toBe('pass');
      expect(fight.party_turns).toBeGreaterThan(0);
      expect(fight.cards.rolls).toBeGreaterThan(0);
      expect(fight.refusals.unexpected).toBe(0);
      expect(result.ok).toBe(true);
      // Every kind of call the policy makes was timed.
      for (const kind of ['act:attack', 'act:end_turn', 'preview:attack', 'roll:resolve', 'undo']) expect(result.timings[kind]?.n, kind).toBeGreaterThan(0);
    }
    expect(ambush.fights[0]!.party.map((m) => m.name).sort()).toEqual(['Bram', 'Sister Elowen']);

    const markdown = renderMarkdown(tutorial, META);
    expect(markdown).toContain('**Every invariant held** over 1 fights.');
    expect(markdown).toMatch(/\| tutorial \| 1 \| [01] \|/);
    expect(JSON.parse(JSON.stringify(reportJson(tutorial, META)))).toMatchObject({ ok: true, scenarios: [{ scenario: 'tutorial', fights: 1 }] });
  });

  it('repeats a fight exactly on the same dice seed', async () => {
    const first = await runHarness({ ...OPTIONS, scenarios: ['tutorial'], seeds: 2, diceSeed: 5 });
    const second = await runHarness({ ...OPTIONS, scenarios: ['tutorial'], seeds: 2, diceSeed: 5 });
    expect(second.fights.map(outcomeOf)).toEqual(first.fights.map(outcomeOf));
    // The second battlefield is a rematch on a new seed, drawn from the pinned dice as well.
    expect(first.fights[1]!.battlefield_seed).not.toBe(first.fights[0]!.battlefield_seed);
  });

  it('watches a whole fight played by the engine on both sides, with no card left to answer', async () => {
    const result = await runHarness({ ...OPTIONS, scenarios: ['tutorial'], diceSeed: 3, watch: true });
    const fight = result.fights[0]!;
    expect(fight.breaks, broken(fight)).toEqual([]);
    expect(['victory', 'defeat']).toContain(fight.outcome);
    expect(fight.party_turns).toBe(0);
    expect(fight.cards.rolls + fight.cards.reactions_taken + fight.cards.reactions_let_go).toBe(0);
    for (const id of ['replies', 'hidden', 'shapes', 'ends', 'cards_closed', 'lock_free', 'record', 'dice_log', 'engine_errors'] as CheckId[]) {
      expect(fight.checks[id], id).toBe('pass');
    }
    expect(fight.checks.undo).toBe('not checked');
    expect(result.ok).toBe(true);
  });

  it('names a reply that lost a key the window reads', () => {
    const reply = { action: 'move', log: [], state: { encounter: {}, map: {}, round: 1, combatants: [], active: null, legal_actions: [], effects: [] } };
    expect(shapeErrors(reply, SHAPES.actReply, 'reply')).toEqual([]);
    const { log: _log, ...noLog } = reply;
    expect(shapeErrors(noLog, SHAPES.actReply, 'reply')).toEqual(['reply.log is not array']);
    expect(shapeErrors({ ...reply.state, legal_actions: undefined }, SHAPES.state, 'state')).toEqual(['state.legal_actions is not array']);
    expect(shapeErrors({ reachable: 'yes', path: [], cost_ft: 5, provokes: [] }, SHAPES.movePreview, 'preview')).toEqual(['preview.reachable is not boolean']);
  });

  it('catches what the player must not see, so a quiet hidden check means something', () => {
    const state = {
      combatants: [
        { name: 'Bram', team: 'party', ac: 16 },
        { name: 'Goblin', team: 'enemy', ac: null },
      ],
      effects: [{ name: 'Hold Person', save_dc: null }],
      log_tail: [{ text: 'Bram attacks Goblin: 14 - hit.', payload: { roll: { total: 14 } } }],
    };
    expect(stateLeaks(state, 'state', true)).toEqual([]);
    const leaky = {
      ...state,
      combatants: [state.combatants[0], { name: 'Goblin', team: 'enemy', ac: 15 }],
      effects: [{ name: 'Hold Person', save_dc: 13 }],
      log_tail: [{ text: 'Bram attacks Goblin: 14 vs AC 15 - miss.', payload: { target_ac: 15, dm_note: 'call attack again' } }],
    };
    expect(stateLeaks(leaky, 'state', true)).toEqual([
      'state.log_tail[0].payload.dm_note',
      'state.combatants[Goblin].ac = 15',
      'state.effects[0].save_dc = 13',
      'state.log_tail[0].text: "Bram attacks Goblin: 14 vs AC 15 - miss."',
      'state.log_tail[0].payload.target_ac = 15',
    ]);
    // A table that shows numbers may show a foe's AC, never a dm_note.
    expect(stateLeaks(leaky, 'state', false)).toEqual(['state.log_tail[0].payload.dm_note']);
    expect(targetNumbers({ purpose: 'Wisdom save, needs 13', dc: null }, 'roll')).toEqual(['roll.purpose: "Wisdom save, needs 13"']);
    expect(dmNotes({ log: [{ payload: { dm_note: 'x' } }] }, 'reply')).toEqual(['reply.log[0].payload.dm_note']);
  });

  it("sums the fight log as the record does, leaving out what an undo took back", () => {
    const log = [
      { id: 1, kind: 'damage', actor_id: 2, target_id: 1, payload: { applied: 5 } },
      { id: 2, kind: 'damage', actor_id: 2, target_id: 1, payload: { applied: 7 } },
      { id: 3, kind: 'undo', actor_id: null, target_id: null, payload: { reverted_log_ids: { from: 2, to: 2 } } },
      { id: 4, kind: 'effect_tick', actor_id: 1, target_id: 2, payload: { result: { applied: 3 } } },
      { id: 5, kind: 'heal', actor_id: 1, target_id: 1, payload: { amount: 4 } },
    ];
    const totals = logTotals(log);
    expect(totals.get(1)).toEqual({ damage_dealt: 3, damage_taken: 5, healed: 4 });
    expect(totals.get(2)).toEqual({ damage_dealt: 5, damage_taken: 3, healed: 0 });
  });
});
