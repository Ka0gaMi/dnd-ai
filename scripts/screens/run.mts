// The screenshot gate (`npm run screens`): builds the window, photographs a fixed set of screens on a throwaway
// database, checks each for layout and legibility faults, and fails only on a finding the baseline does not hold.
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium, type Browser, type BrowserContext, type Page } from 'playwright-core';
import { openPendingReactions } from '../../src/combat/reactions.js';
import { openDb, type Db } from '../../src/db/connection.js';
import { startHttpServer } from '../../src/transport/http.js';
import { channelsFor, launchBrowser } from '../playtest/window.mjs';
import {
  barOverflow,
  compareWithBaseline,
  cutOff,
  ignorableConsole,
  lowContrast,
  measuredNothing,
  scrollsSideways,
  stable,
  svgLabelCut,
  textContrast,
  textOverflow,
  type BarMeasure,
  type BaselineEntry,
  type Finding,
  type Grouped,
  type Layer,
  type OverflowVerdict,
  type Rect,
  type TextBoxes,
} from './checks.mjs';
import { endByDrive, seedScreens, seedSkirmishes, type Seeded } from './seed.mjs';
import { runSmoke } from './smoke.mjs';

// The gate's server must never reach a paid image service, whatever the developer's shell holds.
for (const key of Object.keys(process.env)) if (key.startsWith('CLOUDFLARE_')) delete process.env[key];

const ROOT = fileURLToPath(new URL('../../', import.meta.url));
const PROBE = fileURLToPath(new URL('./probe.js', import.meta.url));
const BASELINE = fileURLToPath(new URL('./baseline.json', import.meta.url));

/** The owner's full desktop, half of it, and the small floor (owner, 2026-12-14). */
const SIZES = [
  { width: 2560, height: 1300 },
  { width: 1280, height: 1300 },
  { width: 1280, height: 720 },
] as const;
const THEMES = ['light', 'dark'] as const;
type Theme = (typeof THEMES)[number];

/** The top bar sweep: every width from 640 to 2560 in these steps. */
const SWEEP = { from: 640, to: 2560, step: 64 };

interface Screen {
  name: string;
  hash(seeded: Seeded, theme: Theme): string;
  /** Window preferences written before the page loads, beyond the theme. */
  prefs(seeded: Seeded): Record<string, string>;
  /** Shown once the screen has what it should show. */
  ready: string[];
  /** A desk screen: its stage, rail and drawer must each hold something. */
  desk: boolean;
  fullPage: boolean;
  /** Done through the server once the page is open and live, such as ending its fight; then `after` must show. */
  act?(db: Db, seeded: Seeded, theme: Theme): Promise<void>;
  after?: string[];
}

const DESK_READY = ['header.top .dot.live', 'header.top .place', 'aside.rail .member'];
/** A skirmish save's top bar names no place: it says what the save is instead. */
const SKIRMISH_READY = ['header.top .dot.live', 'aside.rail .member', 'main.stage .content'];

const SCREENS: Screen[] = [
  { name: 'gallery', hash: () => '#/gallery', prefs: () => ({}), ready: ['.gallery article.entry'], desk: false, fullPage: true },
  { name: 'shelf', hash: () => '#/', prefs: () => ({}), ready: ['main .card >> nth=1'], desk: false, fullPage: false },
  { name: 'scene', hash: (s) => `#/c/${s.town}/scene`, prefs: () => ({}), ready: DESK_READY, desk: true, fullPage: false },
  {
    name: 'fight',
    hash: (s) => `#/c/${s.fight}/scene`,
    prefs: () => ({}),
    ready: [...DESK_READY, 'main.stage .fight', 'section.dock section.prompt'],
    desk: true,
    fullPage: false,
  },
  {
    name: 'skirmish',
    hash: () => '#/skirmish',
    prefs: () => ({}),
    ready: ['main.skirmish .cards .card', 'main.skirmish section.shelf li.saved'],
    desk: false,
    fullPage: false,
  },
  {
    name: 'skirmish-turn',
    hash: (s) => `#/c/${s.turn}/scene`,
    prefs: () => ({}),
    ready: [...SKIRMISH_READY, 'section.turnbar .economy', 'section.dock section.tip'],
    desk: true,
    fullPage: false,
  },
  {
    name: 'skirmish-reaction',
    hash: (s) => `#/c/${s.reaction}/scene`,
    prefs: () => ({}),
    ready: [...SKIRMISH_READY, 'section.turnbar .status .line', 'section.dock section.reaction'],
    desk: true,
    fullPage: false,
  },
  {
    name: 'skirmish-victory',
    hash: (s, theme) => `#/c/${s.victory[theme]}/scene`,
    prefs: () => ({}),
    ready: [...SKIRMISH_READY, 'section.turnbar'],
    desk: true,
    fullPage: false,
    act: (db, s, theme) => endByDrive(db, s.victory[theme]),
    after: ['section.closing:not([data-reading])'],
  },
  {
    name: 'skirmish-defeat',
    hash: (s, theme) => `#/c/${s.defeat[theme]}/scene`,
    prefs: () => ({}),
    ready: [...SKIRMISH_READY, 'section.turnbar'],
    desk: true,
    fullPage: false,
    act: (db, s, theme) => endByDrive(db, s.defeat[theme]),
    after: ['section.closing:not([data-reading])'],
  },
  {
    name: 'drawer-sheet',
    hash: (s) => `#/c/${s.town}/scene`,
    prefs: () => ({ 'dnd-ai.drawer': 'open', 'dnd-ai.drawer-tab': 'sheet' }),
    ready: [...DESK_READY, 'aside.drawer.open .body .pane:not([hidden]) section'],
    desk: true,
    fullPage: false,
  },
  {
    name: 'settings',
    hash: () => '#/settings',
    prefs: (s) => ({ 'dnd-ai.campaign': String(s.town) }),
    ready: [...DESK_READY, 'main.stage .content .panel'],
    desk: true,
    fullPage: false,
  },
];

interface Measure {
  page: { scrollWidth: number; clientWidth: number; wide: string[] };
  regions: Array<{ name: string; present: boolean; text: number; pictures: number }>;
  buttons: Array<{ entry: string | null; region: string; label: string; text: string; content: number; box: number; readable: boolean }>;
  texts: Array<{ entry: string | null; region: string; label: string; text: string; color: string; layers: Layer[] }>;
  skipped: { hidden: number; svg: number; disabled: number };
  overflow: {
    html: Array<{ entry: string | null; region: string; label: string; text: string; rect: Rect } & Pick<TextBoxes, 'box' | 'clip'>>;
    svg: Array<{ entry: string | null; region: string; label: string; text: string; rect: Rect; viewport: Rect }>;
    inButton: number;
  };
}

const skips = { checked: 0, image: 0, gradient: 0, unparsed: 0, svg: 0, disabled: 0 };
const overflowCounts: Record<OverflowVerdict | 'svg-inside' | 'svg-cut' | 'in-button', number> = {
  inside: 0,
  spill: 0,
  clipped: 0,
  'readable-title': 0,
  'readable-scroll': 0,
  'svg-inside': 0,
  'svg-cut': 0,
  'in-button': 0,
};

/** Turns one measurement into findings for one screen at one size and theme. */
function judge(screen: Screen, m: Measure, seen: string): Finding[] {
  const out: Finding[] = [];
  const at = (entry: string | null): string => (entry === null ? screen.name : `gallery: ${entry}`);
  const region = (r: string): string => (r ? `${r}: ` : '');
  if (scrollsSideways(m.page.scrollWidth, m.page.clientWidth)) {
    out.push({ where: screen.name, check: 'sideways-scroll', what: 'the page is wider than the window', seen, detail: `${m.page.scrollWidth}px in ${m.page.clientWidth}px; ${m.page.wide.join('; ')}` });
  }
  if (screen.desk) {
    for (const r of m.regions) {
      if (!r.present) out.push({ where: screen.name, check: 'blank', what: `the ${r.name} is missing`, seen });
      else if (r.text === 0 && r.pictures === 0) out.push({ where: screen.name, check: 'blank', what: `the ${r.name} is empty`, seen });
    }
  }
  for (const b of m.buttons) {
    if (!cutOff(b.content, b.box, b.readable)) continue;
    out.push({ where: at(b.entry), check: 'cut-off', what: `${region(b.region)}${b.label} "${stable(b.text, 40)}"`, seen, detail: `${b.content}px of text in ${b.box}px` });
  }
  let rated = 0;
  for (const t of m.texts) {
    const result = textContrast(t.color, t.layers);
    if ('skipped' in result) {
      skips[result.skipped] += 1;
      continue;
    }
    skips.checked += 1;
    rated += 1;
    if (!lowContrast(result.ratio)) continue;
    out.push({ where: at(t.entry), check: 'contrast', what: `${region(t.region)}${t.label}`, seen, detail: `"${stable(t.text, 40)}" at ${result.ratio.toFixed(2)}:1` });
  }
  for (const t of m.overflow.html) {
    const verdict = textOverflow({ text: t.rect, box: t.box, clip: t.clip });
    overflowCounts[verdict] += 1;
    if (verdict !== 'spill' && verdict !== 'clipped') continue;
    const edge = verdict === 'spill' ? t.box!.rect : t.clip!.rect;
    const by = Math.round(Math.max(edge.left - t.rect.left, t.rect.right - edge.right));
    out.push({ where: at(t.entry), check: 'overflow', what: `${region(t.region)}${t.label}`, seen, detail: `${verdict} by ${by}px: "${t.text.slice(0, 40)}"` });
  }
  for (const t of m.overflow.svg) {
    const cut = svgLabelCut(t.rect, t.viewport);
    overflowCounts[cut ? 'svg-cut' : 'svg-inside'] += 1;
    if (cut) out.push({ where: at(t.entry), check: 'overflow', what: `${region(t.region)}${t.label}`, seen, detail: `svg label cut: "${t.text.slice(0, 40)}"` });
  }
  overflowCounts['in-button'] += m.overflow.inButton;
  for (const what of measuredNothing({ contrast: rated, overflow: m.overflow.html.length + m.overflow.svg.length })) {
    out.push({ where: screen.name, check: 'runner', what, seen });
  }
  skips.svg += m.skipped.svg;
  skips.disabled += m.skipped.disabled;
  return out;
}

/** The gate's own lines; the in-process server logs every request through console.log, which the gate silences. */
const say = (text: string): void => void process.stdout.write(`${text}\n`);
console.log = () => undefined;

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/** Two frames and a pause, so a resize's observers and the re-render they cause have landed. */
async function settle(page: Page, ms: number): Promise<void> {
  await page.evaluate('new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)))');
  await sleep(ms);
}

// Resolves true once the window has the asked size and the page's width, height and top bar (its fold) read the same
// for three frames in a row; false after about 2 s without that.
const LAYOUT_STILL = `([width, height]) => new Promise((done) => {
  const look = () => JSON.stringify([innerWidth, innerHeight, document.documentElement.scrollWidth, document.documentElement.scrollHeight, window.__screens.bar()]);
  let last = '', same = 0, frames = 0;
  const tick = () => {
    const now = look();
    same = now === last && innerWidth === width && innerHeight === height ? same + 1 : 0;
    last = now;
    frames += 1;
    if (same >= 2) done(true); else if (frames > 120) done(false); else requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
})`;

/** Resizes, waits for the layout itself to stand still, then keeps `floor` ms as a fixed minimum; returns false if it never stood still. */
async function resizeAndSettle(page: Page, size: { width: number; height: number }, floor: number): Promise<boolean> {
  await page.setViewportSize(size);
  const still = await page.evaluate<boolean>(`(${LAYOUT_STILL})([${size.width}, ${size.height}])`).catch(() => false);
  await sleep(floor);
  return still;
}

async function openContext(browser: Browser, theme: Theme, size: { width: number; height: number }, prefs: Record<string, string>): Promise<BrowserContext> {
  const context = await browser.newContext({ viewport: size, colorScheme: theme, reducedMotion: 'reduce' });
  const stored = { 'dnd-ai.theme': theme, ...prefs };
  await context.addInitScript(`try { for (const [k, v] of Object.entries(${JSON.stringify(stored)})) localStorage.setItem(k, v); } catch {}`);
  await context.addInitScript({ path: PROBE });
  return context;
}

function git(...args: string[]): string {
  try {
    return execFileSync('git', args, { cwd: ROOT, encoding: 'utf8' }).trim();
  } catch {
    return 'unknown';
  }
}

function outFolder(): { dir: string; branch: string; commit: string; date: string } {
  const date = new Date().toLocaleDateString('sv-SE');
  const branch = process.env.GITHUB_HEAD_REF || process.env.GITHUB_REF_NAME || git('rev-parse', '--abbrev-ref', 'HEAD');
  const commit = git('rev-parse', '--short=7', 'HEAD');
  const safe = branch.replace(/[^A-Za-z0-9._-]+/g, '-');
  return { dir: join(ROOT, 'visual-changelog', `${date}-${safe}-${commit}`), branch, commit, date };
}

function line(g: Grouped): string {
  const details = g.details.length > 0 ? `; ${g.details.join(' | ')}` : '';
  return `- **${g.where}** · ${g.check} · ${g.what} (seen at ${g.seen.join(', ')}${details})`;
}

/** One theme's pass: every screen at every size, then the top bar sweep, into this pass's own lists. */
async function themePass(
  browser: Browser,
  base: string,
  db: Db,
  seeded: Seeded,
  theme: Theme,
  dir: string,
  into: { findings: Finding[]; pictures: string[]; restless: number },
): Promise<void> {
  const { findings, pictures } = into;
  for (const screen of SCREENS) {
    const context = await openContext(browser, theme, SIZES[0], screen.prefs(seeded));
    const page = await context.newPage();
    let seen = `${SIZES[0].width}x${SIZES[0].height} ${theme}`;
    page.on('console', (message) => {
      if (message.type() !== 'error' || ignorableConsole(message.text(), message.location().url)) return;
      // A failed load names its address; any other message names none, since bundle names change with every build.
      const url = message.location().url;
      const where = url && message.text().startsWith('Failed to load resource') ? ` (${stable(new URL(url).pathname, 40)})` : '';
      findings.push({ where: screen.name, check: 'console', what: stable(message.text()) + where, seen });
    });
    page.on('pageerror', (error) => findings.push({ where: screen.name, check: 'console', what: `uncaught: ${stable(error.message)}`, seen }));
    try {
      await page.goto(base + screen.hash(seeded, theme), { waitUntil: 'load' });
      const waitFor = async (selectors: string[]): Promise<void> => {
        for (const selector of selectors) {
          try {
            await page.locator(selector).first().waitFor({ state: 'attached', timeout: 15_000 });
          } catch {
            findings.push({ where: screen.name, check: 'runner', what: `never showed ${selector}`, seen });
          }
        }
      };
      await waitFor(screen.ready);
      if (screen.act) {
        await screen.act(db, seeded, theme);
        await waitFor(screen.after ?? []);
      }
      await page.evaluate('document.fonts.ready.then(() => true)');
      await settle(page, 800);
      for (const size of SIZES) {
        seen = `${size.width}x${size.height} ${theme}`;
        if (!(await resizeAndSettle(page, size, 400))) into.restless += 1;
        findings.push(...judge(screen, await page.evaluate<Measure>('window.__screens.measure()'), seen));
        const file = `${screen.name}-${size.width}x${size.height}-${theme}.png`;
        await page.screenshot({ path: join(dir, file), fullPage: screen.fullPage, timeout: 60_000 });
        pictures.push(file);
      }
      say(`screens: ${screen.name} ${theme} done`);
    } finally {
      await context.close();
    }
  }

  // The top bar must fold to fit at every width, not just the three photographed.
  const sweep = SCREENS.find((s) => s.name === 'fight')!;
  const context = await openContext(browser, theme, { width: SWEEP.to, height: 720 }, {});
  try {
    const page = await context.newPage();
    await page.goto(base + sweep.hash(seeded, theme), { waitUntil: 'load' });
    await page.locator('header.top .place').first().waitFor({ state: 'attached', timeout: 15_000 });
    await page.evaluate('document.fonts.ready.then(() => true)');
    await settle(page, 500);
    for (let width = SWEEP.from; width <= SWEEP.to; width += SWEEP.step) {
      if (!(await resizeAndSettle(page, { width, height: 720 }, 120))) into.restless += 1;
      const bar = await page.evaluate<BarMeasure | null>('window.__screens.bar()');
      const problems = bar === null ? ['the bar is missing'] : barOverflow(bar);
      for (const problem of problems) {
        findings.push({ where: 'top bar sweep', check: 'bar-overflow', what: stable(problem), seen: `${width}px ${theme}`, detail: problem });
      }
    }
    say(`screens: top bar sweep ${theme} done`);
  } finally {
    await context.close();
  }
}

async function main(): Promise<number> {
  const started = Date.now();
  if (!process.argv.includes('--no-build')) {
    say('screens: building the window');
    // One command string: Windows needs a shell to find npm, and a shell must not be handed separate arguments.
    const built = spawnSync('npm --prefix web run build', { cwd: ROOT, stdio: 'inherit', shell: true });
    if (built.status !== 0) throw new Error('the window did not build (npm --prefix web run build)');
  }
  const out = outFolder();
  rmSync(out.dir, { recursive: true, force: true });
  mkdirSync(out.dir, { recursive: true });

  const temp = mkdtempSync(join(tmpdir(), 'dnd-screens-'));
  process.env.DND_AI_PORTRAITS_DIR = join(temp, 'portraits');
  const db = openDb(join(temp, 'screens.sqlite'));
  let server: { port: number; close(): Promise<void> } | null = null;
  let browser: Browser | null = null;
  const findings: Finding[] = [];
  const pictures: string[] = [];
  try {
    const stories = await seedScreens(db);
    server = await startHttpServer(db, { port: 0, secret: 'screens0123456789abcdef0123456789' });
    const seeded: Seeded = { ...stories, ...(await seedSkirmishes(db)) };
    const base = `http://127.0.0.1:${server.port}/`;
    browser = await launchBrowser(chromium, false, channelsFor(process.platform));
    const open = browser;

    // The smoke plays a real turn before any picture: a break here fails the gate as a finding.
    const smoke = await runSmoke(open, base, seeded.smoke).catch((error: unknown) => ({
      findings: [{ where: 'smoke', check: 'smoke', what: stable(error instanceof Error ? error.message : String(error), 200), seen: 'run' }] as Finding[],
      summary: 'did not finish',
    }));
    findings.push(...smoke.findings);
    say(`screens: smoke ${smoke.findings.length === 0 ? 'pass' : 'FAIL'}: ${smoke.summary}`);

    // Each theme keeps its own lists, joined in theme order after, so the report does not depend on how the passes interleave.
    const passes = THEMES.map(() => ({ findings: [] as Finding[], pictures: [] as string[], restless: 0 }));
    const run = (i: number): Promise<void> =>
      themePass(open, base, db, seeded, THEMES[i], out.dir, passes[i]).catch((error: unknown) => {
        passes[i].findings.push({ where: 'gate', check: 'runner', what: stable(error instanceof Error ? error.message : String(error), 200), seen: 'run' });
      });
    if (process.argv.includes('--serial')) {
      for (let i = 0; i < THEMES.length; i += 1) await run(i);
    } else {
      await Promise.all(THEMES.map((_, i) => run(i)));
    }
    for (const [i, pass] of passes.entries()) {
      findings.push(...pass.findings);
      pictures.push(...pass.pictures);
      if (pass.restless > 0) say(`screens: ${THEMES[i]}: the layout never stood still after ${pass.restless} resize(s); measured after the fixed wait`);
    }
    pictures.sort();

    // The fight's waiting roll is only looked at; a pass that answered it would have changed what the other photographed.
    const waiting = db.prepare('SELECT COUNT(*) AS n FROM pending_roll WHERE campaign_id = ? AND resolved_at IS NULL').get(seeded.fight) as { n: number };
    if (waiting.n !== 1) findings.push({ where: 'fight', check: 'runner', what: 'the waiting roll was answered during the run', seen: 'run' });
    // The reaction card is only looked at too.
    if (openPendingReactions(db, seeded.reaction).length !== 1) {
      findings.push({ where: 'skirmish-reaction', check: 'runner', what: 'the open reaction card was answered during the run', seen: 'run' });
    }
  } catch (error) {
    findings.push({ where: 'gate', check: 'runner', what: stable(error instanceof Error ? error.message : String(error), 200), seen: 'run' });
  } finally {
    if (browser) await Promise.race([browser.close(), sleep(10_000)]);
    if (server) await server.close();
    db.close();
    // Best-effort: a folder Windows still holds open must not stop the report or change the verdict.
    try {
      rmSync(temp, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    } catch (error) {
      say(`screens: could not delete ${temp} (${error instanceof Error ? error.message : String(error)})`);
    }
  }

  const baseline = JSON.parse(readFileSync(BASELINE, 'utf8')) as BaselineEntry[];
  const verdict = compareWithBaseline(findings, baseline);
  const seconds = Math.round((Date.now() - started) / 1000);
  const summary = verdict.passed
    ? `pass: nothing new (${verdict.known.length} known findings held by the baseline)`
    : `FAIL: ${verdict.fresh.length} new finding(s), ${verdict.stale.length} baseline entr${verdict.stale.length === 1 ? 'y' : 'ies'} no longer seen`;
  const baselinePath = relative(ROOT, BASELINE).replace(/\\/g, '/');

  writeFileSync(
    join(out.dir, 'report.json'),
    `${JSON.stringify(
      {
        verdict: verdict.passed ? 'pass' : 'fail',
        commit: out.commit,
        branch: out.branch,
        date: out.date,
        seconds,
        screens: SCREENS.map((s) => s.name),
        sizes: SIZES.map((s) => `${s.width}x${s.height}`),
        themes: THEMES,
        pictures,
        new: verdict.fresh,
        known: verdict.known,
        stale: verdict.stale,
        contrast: skips,
        overflow: overflowCounts,
      },
      null,
      2,
    )}\n`,
  );
  const md = [
    `# Screenshot gate: ${out.date}, ${out.branch} at ${out.commit}`,
    '',
    `**${summary}.** ${pictures.length} pictures in ${seconds} s.`,
    '',
    `Screens: ${SCREENS.map((s) => s.name).join(', ')}. Sizes: ${SIZES.map((s) => `${s.width}x${s.height}`).join(', ')}. Themes: ${THEMES.join(', ')}.`,
    '',
    `## New findings (${verdict.fresh.length})`,
    '',
    ...(verdict.fresh.length > 0 ? verdict.fresh.map(line) : ['None.']),
    '',
    `## Baseline entries no longer seen (${verdict.stale.length})`,
    '',
    ...(verdict.stale.length > 0 ? [`Delete these from ${baselinePath}:`, '', ...verdict.stale.map((e) => `- **${e.where}** · ${e.check} · ${e.what}`)] : ['None.']),
    '',
    `## Known findings, held by the baseline (${verdict.known.length})`,
    '',
    ...(verdict.known.length > 0 ? verdict.known.map(line) : ['None.']),
    '',
    '## Text the contrast check measured and skipped',
    '',
    `Measured: ${skips.checked}. Over a picture: ${skips.image}. Over a gradient: ${skips.gradient}. SVG text: ${skips.svg}. Disabled: ${skips.disabled}. Unreadable colour: ${skips.unparsed}.`,
    '',
    '## Text the overflow check measured',
    '',
    `HTML text inside its box: ${overflowCounts.inside}. Spilled: ${overflowCounts.spill}. Clipped: ${overflowCounts.clipped}. Clipped but titled: ${overflowCounts['readable-title']}. Clipped by a box that scrolls: ${overflowCounts['readable-scroll']}. In a button (check 4's): ${overflowCounts['in-button']}. SVG labels inside: ${overflowCounts['svg-inside']}. Cut: ${overflowCounts['svg-cut']}.`,
    '',
  ].join('\n');
  writeFileSync(join(out.dir, 'report.md'), md);

  for (const g of verdict.fresh) say(`NEW ${g.key}  [${g.seen.join(', ')}]${g.details.length > 0 ? `  ${g.details[0]}` : ''}`);
  if (verdict.stale.length > 0) {
    say(`These baseline entries no longer occur; delete them from ${baselinePath}:`);
    for (const e of verdict.stale) say(`STALE ${e.where} | ${e.check} | ${e.what}`);
  }
  say(`screens: ${relative(ROOT, out.dir).replace(/\\/g, '/')}`);
  say(`screens: ${summary}; ${pictures.length} pictures in ${seconds} s`);
  return verdict.passed ? 0 : 1;
}

main().then(
  (code) => process.exit(code),
  (error) => {
    console.error(error);
    process.exit(2);
  },
);
