// FS1a package 12: harness v0's smoke - the scripted player plays the tutorial and the ambush to the end through the
// window's own routes on pinned dice, every invariant checked, and watches one fight; nothing is written to disk.
import { describe, expect, it } from 'vitest';
import { dmNotes, logTotals, shapeErrors, SHAPES, stateLeaks, targetNumbers } from '../scripts/playtest/v0-invariants.mjs';
import type { Reply } from '../scripts/playtest/v0-client.mjs';
import {
  CHECKS,
  FIGHT_DEPENDENT,
  judge,
  MUST_RUN,
  runHarness,
  SCENARIOS,
  verdictOf,
  type CheckId,
  type FightResult,
  type HarnessOptions,
} from '../scripts/playtest/v0-play.mjs';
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

  it('sorts every check into those that must run in every fight and those that depend on the fight', () => {
    const all = Object.keys(CHECKS).sort();
    expect([...MUST_RUN, ...FIGHT_DEPENDENT].sort()).toEqual(all);
    expect(MUST_RUN).toContain('refusal_atomic');
    expect(MUST_RUN).toContain('record');
    expect(MUST_RUN).toContain('undo');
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

const ALL = Object.keys(CHECKS) as CheckId[];

/** A fight as the run's verdict reads it: which checks ran, their statuses and breaks. */
function stubFight(scenario: string, unchecked: CheckId[] = [], failed: CheckId[] = []): FightResult {
  return {
    scenario,
    ran: ALL.filter((id) => !unchecked.includes(id) && !failed.includes(id)),
    checks: Object.fromEntries(ALL.map((id) => [id, failed.includes(id) ? 'fail' : unchecked.includes(id) ? 'not checked' : 'pass'])),
    breaks: failed.map((check) => ({ check, turn: 'end', detail: 'stub' })),
  } as unknown as FightResult;
}

const refuse = (error = 'faked refusal'): Reply => ({ status: 409, body: { error }, ms: 0 });

describe('harness v0 says what it did not check', () => {
  it('a run of all five scenarios in which a fight-dependent check never ran is not ok and names it; a one-scenario run names it and stays ok', () => {
    const wide = judge(
      SCENARIOS.map((s) => stubFight(s, ['dice_log'])),
      { scenarios: [...SCENARIOS], watch: false },
    );
    expect(wide.ok).toBe(false);
    expect(wide.coverage.never_ran).toEqual(['dice_log']);
    const wideLine = verdictOf({ fights: SCENARIOS.map((s) => stubFight(s, ['dice_log'])), ...wide });
    expect(wideLine).toContain('never ran: dice_log');
    expect(wideLine).not.toContain('every invariant held');

    const narrow = judge([stubFight('tutorial', ['dice_log'])], { scenarios: ['tutorial'], watch: false });
    expect(narrow.ok).toBe(true);
    expect(narrow.coverage.never_ran).toEqual(['dice_log']);
    const narrowLine = verdictOf({ fights: [stubFight('tutorial', ['dice_log'])], ...narrow });
    expect(narrowLine).toContain('never ran: dice_log');
    expect(narrowLine).not.toContain('every invariant held');
  });

  it('the summary line says "every invariant held" only when every check ran in every fight', () => {
    const line = (fights: FightResult[], watch = false): string => verdictOf({ fights, ...judge(fights, { scenarios: fights.map((f) => f.scenario), watch }) });
    expect(line([stubFight('tutorial'), stubFight('ambush')])).toBe('every invariant held: 11 of 11 checks ran over 2 fights');
    // Ran in one fight only: held where it ran, and said so.
    const partial = line([stubFight('tutorial'), stubFight('ambush', ['dice_log'])]);
    expect(partial).toBe('every check that ran held: 11 of 11 checks ran over 2 fights; only in some: dice_log in 1 of 2');
    expect(line([stubFight('tutorial', ['dice_log'])])).not.toContain('every invariant held');
    expect(line([stubFight('tutorial', ['undo'])], true)).toBe('every check that ran held: 10 of 11 checks ran over 1 fight; not made in watch mode: undo');
    expect(line([stubFight('tutorial', [], ['record'])])).toMatch(/^INVARIANTS BROKEN \(record\)/);
    expect(line([])).not.toContain('every invariant held');
  });

  it('makes one deliberate refused call in every fight of all five scenarios, refused and costing nothing', async () => {
    const result = await runHarness({ ...OPTIONS, scenarios: [...SCENARIOS], diceSeed: 276 });
    expect(result.fights.map((f) => f.scenario)).toEqual([...SCENARIOS]);
    for (const fight of result.fights) {
      expect(fight.deliberate_refusal?.status, fight.scenario).toBe(409);
      expect(fight.checks.refusal_atomic, `${fight.scenario}\n${broken(fight)}`).toBe('pass');
      expect(fight.ran, fight.scenario).toContain('refusal_atomic');
    }
  }, 240_000);

  it('a route that lets the deliberate refusal change something fails the refusal check', async () => {
    const result = await runHarness({
      ...OPTIONS,
      scenarios: ['tutorial'],
      diceSeed: 1,
      fakeRoute: (request, db) => {
        if (request.kind !== 'act:move (deliberate refusal)') return null;
        db.prepare('UPDATE combatant SET hp_current = hp_current - 1 WHERE id = ?').run((request.body as { actor_id: number }).actor_id);
        return refuse();
      },
    });
    const fight = result.fights[0]!;
    expect(fight.checks.refusal_atomic).toBe('fail');
    expect(fight.breaks.find((b) => b.check === 'refusal_atomic')?.detail).toMatch(/changed the fight/);
    expect(result.ok).toBe(false);
  });

  it('a fight in which a must-run check did not run is a break, and the run is not ok', async () => {
    // Every undo step refused: the undo never runs although the party had its turns.
    const result = await runHarness({ ...OPTIONS, scenarios: ['tutorial'], diceSeed: 1, fakeRoute: (request) => (request.kind === 'act:move (undo check)' ? refuse() : null) });
    const fight = result.fights[0]!;
    expect(fight.party_turns).toBeGreaterThan(0);
    expect(fight.checks.undo).toBe('fail');
    expect(fight.breaks.find((b) => b.check === 'undo')?.detail).toMatch(/did not run in this fight/);
    expect(result.ok).toBe(false);
    expect(verdictOf(result)).not.toContain('every invariant held');
  });

  it('retries the undo on a later turn when its first step is refused', async () => {
    let refused = 0;
    const result = await runHarness({
      ...OPTIONS,
      scenarios: ['tutorial'],
      diceSeed: 1,
      fakeRoute: (request) => (request.kind === 'act:move (undo check)' && refused++ === 0 ? refuse() : null),
    });
    const fight = result.fights[0]!;
    expect(refused).toBeGreaterThan(1);
    expect(fight.undo_tries).toBeGreaterThanOrEqual(2);
    expect(fight.checks.undo, broken(fight)).toBe('pass');
    // The faked refusal is the only break: the policy expected that step to be taken.
    expect(fight.breaks.map((b) => b.check)).toEqual(['replies']);
  });

  it('a fight log the record check cannot read is a break, not a skipped check', async () => {
    const result = await runHarness({
      ...OPTIONS,
      scenarios: ['tutorial'],
      diceSeed: 1,
      fakeRoute: (request) => (request.kind === 'get:combat-log' ? { status: 500, body: { error: 'faked failure' }, ms: 0 } : null),
    });
    const fight = result.fights[0]!;
    expect(fight.checks.record).toBe('fail');
    expect(fight.breaks.find((b) => b.check === 'record')?.detail).toMatch(/could not be read/);
    expect(result.ok).toBe(false);
  });
});
