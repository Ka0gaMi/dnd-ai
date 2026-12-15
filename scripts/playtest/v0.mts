// Harness v0 (`npm run playtest:v0`): plays whole skirmishes through the window's routes with a scripted policy, no model
// and no browser, checks the invariants on every reply and event, and publishes a report to <main checkout>/playtest-reports.
// Usage: npm run playtest:v0 -- [--scenario <id|all>] [--seeds <n>] [--dice-seed <n>] [--watch] [--rounds <limit>] [--flip-reactions] [--trace]
import { execFileSync } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { publishV0Run, reportsRoot } from './publish.mjs';
import { runHarness, SCENARIOS, type HarnessOptions } from './v0-play.mjs';
import { indexTotals, renderMarkdown, reportJson, slowest, summarise, type RunMeta } from './v0-report.mjs';

const REPO = fileURLToPath(new URL('../../', import.meta.url));

const git = (...args: string[]): string | null => {
  try {
    return execFileSync('git', args, { cwd: REPO, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim() || null;
  } catch {
    return null;
  }
};

const USAGE = 'usage: npm run playtest:v0 -- [--scenario <id|all>] [--seeds <n>] [--dice-seed <n>] [--watch] [--rounds <limit>] [--flip-reactions] [--trace]';

interface Args {
  scenario: string;
  seeds: number;
  diceSeed: number | null;
  watch: boolean;
  rounds: number;
  flip: boolean;
  trace: boolean;
}

export function parseArgs(argv: string[]): Args {
  const args: Args = { scenario: 'all', seeds: 1, diceSeed: null, watch: false, rounds: 30, flip: false, trace: false };
  const whole = (flag: string, value: string | undefined, min: number): number => {
    const n = Number(value);
    if (value === undefined || !Number.isInteger(n) || n < min) throw new Error(`${flag} takes a whole number of at least ${min}. ${USAGE}`);
    return n;
  };
  for (let i = 0; i < argv.length; i += 1) {
    const flag = argv[i]!;
    if (flag === '--scenario') args.scenario = argv[++i] ?? '';
    else if (flag === '--seeds') args.seeds = whole(flag, argv[++i], 1);
    else if (flag === '--dice-seed') args.diceSeed = whole(flag, argv[++i], 0);
    else if (flag === '--rounds') args.rounds = whole(flag, argv[++i], 1);
    else if (flag === '--watch') args.watch = true;
    else if (flag === '--flip-reactions') args.flip = true;
    else if (flag === '--trace') args.trace = true;
    else throw new Error(`unknown flag ${flag}. ${USAGE}`);
  }
  if (args.scenario !== 'all' && !(SCENARIOS as readonly string[]).includes(args.scenario)) {
    throw new Error(`no scenario "${args.scenario}"; pick all or one of ${SCENARIOS.join(', ')}.`);
  }
  return args;
}

/** Local time as the run folders are named: 20261215-101500. */
function stampOf(date: Date): string {
  const two = (n: number): string => String(n).padStart(2, '0');
  return `${date.getFullYear()}${two(date.getMonth() + 1)}${two(date.getDate())}-${two(date.getHours())}${two(date.getMinutes())}${two(date.getSeconds())}`;
}

async function main(argv: string[]): Promise<number> {
  const args = parseArgs(argv);
  const options: HarnessOptions = {
    scenarios: args.scenario === 'all' ? [...SCENARIOS] : [args.scenario],
    seeds: args.seeds,
    diceSeed: args.diceSeed,
    watch: args.watch,
    rounds: args.rounds,
    flipReactions: args.flip,
    progress: (line) => process.stdout.write(`${line}\n`),
    ...(args.trace ? { trace: (line: string) => process.stdout.write(`${line}\n`) } : {}),
  };
  const started = new Date();
  const result = await runHarness(options);
  const meta: RunMeta = {
    started_at: result.started_at,
    player: 'harness-v0',
    scenario: args.scenario,
    mode: args.watch ? 'watch' : 'scripted',
    seeds: args.seeds,
    dice_seed: args.diceSeed,
    rounds: args.rounds,
    reactions: args.flip ? 'flipped' : 'take attacks',
    command: `npm run playtest:v0 -- ${argv.join(' ')}`.trim(),
    git_branch: git('rev-parse', '--abbrev-ref', 'HEAD'),
    git_commit: git('rev-parse', '--short', 'HEAD'),
  };
  meta.totals = indexTotals(result);
  const root = reportsRoot();
  mkdirSync(root, { recursive: true });
  const out = publishV0Run({ stamp: stampOf(started), meta, markdown: renderMarkdown(result, meta), json: reportJson(result, meta) }, root);
  process.stdout.write('\n');
  for (const s of summarise(result)) {
    process.stdout.write(
      `${s.scenario}: won ${s.won} of ${s.fights}, rounds ${s.rounds.min}-${s.rounds.max}, party hp left ${s.party_hp_left.min}-${s.party_hp_left.max} of ${s.party_hp_max}, ${s.invariant_breaks} break(s)\n`,
    );
  }
  process.stdout.write(`slowest reply: ${slowest(result)}\n`);
  process.stdout.write(`${result.ok ? 'every invariant held' : 'INVARIANTS BROKEN, see the report'}\nreport: ${out}\n`);
  return result.ok ? 0 : 1;
}

if (process.argv[1]?.endsWith('v0.mts')) {
  main(process.argv.slice(2)).then(
    (code) => {
      process.exitCode = code;
    },
    (err: Error) => {
      console.error(err.message);
      process.exitCode = 2;
    },
  );
}
