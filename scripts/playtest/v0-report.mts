// Harness v0's report: the numbers of a run per scenario and per fight, as report.md for a person and report.json for a diff.
import { CHECKS, verdictOf, type CheckId, type FightResult, type HarnessResult } from './v0-play.mjs';
import { spread, type Spread } from './v0-invariants.mjs';

export interface RunMeta {
  started_at: string;
  player: 'harness-v0';
  scenario: string;
  mode: 'scripted' | 'watch';
  seeds: number;
  dice_seed: number | null;
  rounds: number;
  reactions: 'take attacks' | 'flipped';
  command: string;
  git_branch: string | null;
  git_commit: string | null;
  totals?: Record<string, string | number | null>;
}

export interface MemberSummary {
  name: string;
  hp_left: Spread;
  hp_max: number;
  dropped_in: number;
}

export interface ScenarioSummary {
  scenario: string;
  fights: number;
  won: number;
  win_rate: number;
  outcomes: Record<string, number>;
  rounds: Spread;
  party_hp_left: Spread;
  party_hp_max: number;
  fights_with_a_drop: number;
  members: MemberSummary[];
  invariant_breaks: number;
}

const fightBreaks = (fight: FightResult): number => fight.breaks.length;

export function summarise(result: HarnessResult): ScenarioSummary[] {
  const scenarios = [...new Set(result.fights.map((f) => f.scenario))];
  return scenarios.map((scenario) => {
    const fights = result.fights.filter((f) => f.scenario === scenario);
    const outcomes: Record<string, number> = {};
    for (const f of fights) outcomes[f.outcome ?? 'none'] = (outcomes[f.outcome ?? 'none'] ?? 0) + 1;
    const names = [...new Set(fights.flatMap((f) => f.party.map((m) => m.name)))];
    const won = fights.filter((f) => f.won).length;
    return {
      scenario,
      fights: fights.length,
      won,
      win_rate: fights.length ? Math.round((won / fights.length) * 100) / 100 : 0,
      outcomes,
      rounds: spread(fights.map((f) => f.rounds)),
      party_hp_left: spread(fights.map((f) => f.party_hp_left)),
      party_hp_max: Math.max(0, ...fights.map((f) => f.party_hp_max)),
      fights_with_a_drop: fights.filter((f) => f.dropped.length > 0).length,
      members: names.map((name) => {
        const rows = fights.flatMap((f) => f.party.filter((m) => m.name === name));
        return {
          name,
          hp_left: spread(rows.map((m) => m.hp)),
          hp_max: Math.max(0, ...rows.map((m) => m.hp_max)),
          dropped_in: rows.filter((m) => m.dropped).length,
        };
      }),
      invariant_breaks: fights.reduce((sum, f) => sum + fightBreaks(f), 0),
    };
  });
}

/** The slowest reply of the run and its kind of call; the wait for the drive after a reply is not a reply. */
export function slowest(result: HarnessResult): string {
  const worst = Object.entries(result.timings)
    .filter(([kind]) => !kind.startsWith('settle'))
    .sort(([, a], [, b]) => b.max_ms - a.max_ms)[0];
  return worst ? `${worst[0]} ${worst[1].max_ms} ms` : '-';
}

/** The figures the index's harness table reads off meta.totals. */
export function indexTotals(result: HarnessResult): Record<string, string | number | null> {
  const fights = result.fights;
  const rounds = spread(fights.map((f) => f.rounds));
  const hp = spread(fights.map((f) => f.party_hp_left));
  return {
    fights: fights.length,
    won: fights.filter((f) => f.won).length,
    rounds_median: rounds.median,
    hp_left_median: hp.median,
    breaks: fights.reduce((sum, f) => sum + fightBreaks(f), 0),
    slowest: slowest(result),
    wall_ms: result.wall_ms,
  };
}

const range = (s: Spread): string => (s.n === 0 ? '-' : s.min === s.max ? `${s.min}` : `${s.min} / ${s.median} / ${s.max}`);
const cell = (text: unknown): string => String(text).replace(/\|/g, '\\|').replace(/\r?\n/g, ' ');

function checkCounts(fights: FightResult[], id: CheckId): string {
  const counts: Record<string, number> = {};
  for (const f of fights) counts[f.checks[id]] = (counts[f.checks[id]] ?? 0) + 1;
  return ['pass', 'fail', 'known failure', 'not checked']
    .filter((status) => counts[status])
    .map((status) => `${status} ${counts[status]}`)
    .join(', ');
}

/** The policy as built, in the report's own words. */
export const POLICY = [
  'Every party turn (the player character and each companion alike): ask the aim preview for each legal `attack:` action against the nearest visible foes, nearest first.',
  'If an attack can hit with no long-range or Disadvantage penalty, make it; otherwise walk first (move previews pick the reachable cell nearest the nearest foe, one that provokes nothing if any) and then attack with whatever can hit; repeat while the turn allows attacks.',
  'Under half hit points, use a class feature whose hint says it regains hit points (Second Wind, Wholeness of Body); then end the turn.',
  'A roll card is answered by rolling; a reaction card takes its first option when that is an attack, else lets it go (the flag flips both). While watching, the engine answers every card and the harness only watches.',
  'At the start of every fight: a party member sent onto another creature\'s cell, which must be refused and cost nothing (the refusal check).',
  'Each party turn until one is undone: a one-cell step that provokes nothing, then an undo (the undo check); and once a fight, an attack the aim preview said is out of reach. Neither changes the fight.',
];

export function renderMarkdown(result: HarnessResult, meta: RunMeta): string {
  const summaries = summarise(result);
  const fights = result.fights;
  const breaks = fights.flatMap((f) => f.breaks.map((b) => ({ fight: f, b })));
  const lines: string[] = [];
  lines.push('# Harness v0 report', '');
  lines.push('Player: harness v0 (scripted policy over the action API, no model, no browser).', '');
  lines.push('| | |', '| --- | --- |');
  lines.push(`| Started | ${meta.started_at} |`);
  lines.push(`| Branch @ commit | ${meta.git_branch ?? '?'} @ ${meta.git_commit ?? '?'} |`);
  lines.push(`| Command | \`${cell(meta.command)}\` |`);
  lines.push(`| Scenarios | ${meta.scenario} |`);
  lines.push(`| Battlefields per scenario | ${meta.seeds} |`);
  lines.push(`| Dice | ${meta.dice_seed === null ? 'free' : `pinned, seed ${meta.dice_seed}`} |`);
  lines.push(`| Mode | ${meta.mode === 'watch' ? 'watch (the engine plays both sides)' : 'scripted player'} |`);
  lines.push(`| Round limit | ${meta.rounds} |`);
  lines.push(`| Reaction cards | ${meta.reactions} |`);
  lines.push(`| Wall time | ${(result.wall_ms / 1000).toFixed(1)} s |`);
  lines.push('');
  const failing = (Object.keys(CHECKS) as CheckId[]).filter((id) => fights.some((f) => f.checks[id] === 'fail' || f.checks[id] === 'known failure'));
  const verdict = verdictOf(result);
  lines.push(
    verdict.startsWith('every invariant held')
      ? `**Every invariant held** over ${fights.length} fights.`
      : failing.length > 0
        ? `**Invariants broken:** ${failing.map((id) => `\`${id}\``).join(', ')}; ${breaks.length} break(s) over ${fights.length} fights.`
        : `**${result.ok ? 'Every check that ran held' : 'Not every invariant was checked'}**, so this run does not say every invariant held.`,
    '',
    `Checks: ${verdict}.`,
    '',
  );

  lines.push('## Per scenario', '');
  lines.push('Rounds and party hit points left are min / median / max over the scenario\'s fights.', '');
  lines.push('| Scenario | Fights | Won | Win rate | Outcomes | Rounds | Party HP left | Fights with a drop | Breaks |');
  lines.push('| --- | --- | --- | --- | --- | --- | --- | --- | --- |');
  for (const s of summaries) {
    lines.push(
      `| ${s.scenario} | ${s.fights} | ${s.won} | ${Math.round(s.win_rate * 100)}% | ${Object.entries(s.outcomes)
        .map(([o, n]) => `${o} ${n}`)
        .join(', ')} | ${range(s.rounds)} | ${range(s.party_hp_left)} of ${s.party_hp_max} | ${s.fights_with_a_drop} | ${s.invariant_breaks} |`,
    );
  }
  lines.push('');
  for (const s of summaries) {
    lines.push(`**${s.scenario}**: ${s.members.map((m) => `${m.name} ${range(m.hp_left)} of ${m.hp_max} hp left, dropped in ${m.dropped_in} of ${s.fights}`).join('; ')}.`, '');
  }

  lines.push('## Fights', '');
  lines.push('| Scenario | # | Battlefield seed | Outcome | Rounds | HP left | Dropped | Cards raised / rolled / reactions taken / let go | Refusals expected / unexpected | Calls | Wall | Invariants |');
  lines.push('| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |');
  for (const f of fights) {
    const statuses = Object.values(f.checks);
    const tally = `${statuses.filter((s) => s === 'pass').length} pass, ${statuses.filter((s) => s === 'fail' || s === 'known failure').length} fail, ${statuses.filter((s) => s === 'not checked').length} not checked`;
    lines.push(
      `| ${f.scenario} | ${f.index + 1} | ${f.battlefield_seed} | ${f.outcome ?? 'none'}${f.abandoned ? ' (abandoned)' : ''}${f.stuck ? ' (stuck)' : ''} | ${f.rounds} | ${f.party
        .map((m) => `${m.name} ${m.hp}/${m.hp_max}`)
        .join(', ')} | ${f.dropped.join(', ') || '-'} | ${f.cards.raised} / ${f.cards.rolls} / ${f.cards.reactions_taken} / ${f.cards.reactions_let_go} | ${f.refusals.expected} / ${f.refusals.unexpected} | ${f.calls} | ${(f.wall_ms / 1000).toFixed(1)} s | ${tally} |`,
    );
  }
  lines.push('');

  lines.push('## Invariants', '');
  lines.push('| Check | What it asks | Fights |', '| --- | --- | --- |');
  for (const id of Object.keys(CHECKS) as CheckId[]) lines.push(`| \`${id}\` | ${CHECKS[id]} | ${checkCounts(fights, id)} |`);
  lines.push('');
  if (meta.mode === 'watch') {
    lines.push('In watch mode the engine plays the party too, so the undo check, which needs the player\'s own moves, is not run.', '');
  }
  if (breaks.length > 0) {
    lines.push('### Breaks', '');
    for (const { fight, b } of breaks) {
      lines.push(`- **${b.check}** in ${fight.scenario} #${fight.index + 1} (battlefield ${fight.battlefield_seed}), ${b.turn}: ${b.detail}`);
      if (b.request) lines.push(`  - request: \`${cell(b.request)}\``);
      if (b.reply) lines.push(`  - reply: \`${cell(b.reply)}\``);
    }
    lines.push('');
  }

  lines.push('## Reply times', '');
  lines.push('Wall-clock on this machine, server in-process. "settle" is the wait after a reply for the drive (the foes\' turns) to finish.', '');
  lines.push('| Call | Count | Median ms | 95th percentile ms | Worst ms |', '| --- | --- | --- | --- | --- |');
  for (const [kind, t] of Object.entries(result.timings)) lines.push(`| ${kind} | ${t.n} | ${t.median_ms} | ${t.p95_ms} | ${t.max_ms} |`);
  lines.push('');

  lines.push('## Refusals by reason', '');
  const reasons = Object.entries(result.refusals).sort(([, a], [, b]) => b - a);
  if (reasons.length === 0) lines.push('None.', '');
  else {
    lines.push('| Reason | Count |', '| --- | --- |');
    for (const [reason, n] of reasons) lines.push(`| ${cell(reason)} | ${n} |`);
    lines.push('');
  }

  lines.push('## Policy', '');
  for (const line of POLICY) lines.push(`- ${line}`);
  lines.push('');
  lines.push('## Not measured', '');
  lines.push('- No prose is graded: the window plays fights without a DM.');
  lines.push('- Only the scenarios above, with their own parties and foes; no custom foe lists, map sizes or practice classes.');
  lines.push('- The policy casts no spells and uses no feature but a self-heal, so the win rates are those of a first-time player, not of the party at its best.');
  lines.push('');
  return lines.join('\n');
}

/** The same numbers as report.md, for a machine: the run's figures, every fight and every break. */
export function reportJson(result: HarnessResult, meta: RunMeta): unknown {
  return {
    meta,
    ok: result.ok,
    scenarios: summarise(result),
    fights: result.fights,
    timings: result.timings,
    refusals: result.refusals,
    policy: POLICY,
  };
}
