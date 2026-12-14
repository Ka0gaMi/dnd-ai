import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { chromium, type Browser, type BrowserType, type Page } from 'playwright-core';

export const BROWSER_CHANNELS = ['msedge', 'chrome'] as const;

/** The channel order for a platform: Chrome first on Linux, where CI runners ship it, else `BROWSER_CHANNELS`. */
export const channelsFor = (platform: string): readonly string[] =>
  platform === 'linux' ? ['chrome', 'msedge'] : BROWSER_CHANNELS;

/** The roll card's first action in the dock (Roll, or Accept on a preview); the dice editor's Accept is not in `.buttons`. */
const ROLL_BUTTON = 'section.prompt .buttons button.go:not([disabled])';

/** The homebrew decision dialog's Accept; Reject and Edit carry no `go` class, and Accept edited sits in a form, not `.buttons`. */
export const DECISION_ACCEPT = 'section.decision .buttons button.go:not([disabled])';

/** Only the built app renders this once a campaign is open; without web/dist the server answers a bare "Not found". */
export const APP_SELECTOR = 'main.stage';

const VIEWPORT = { width: 1400, height: 900 };
/** Keeps one runaway pane from making a giant image. */
const MAX_SHOT_HEIGHT = 5000;
// The desk scrolls inside its rail, stage and drawer rather than the page, so a shot needs the viewport as tall as the tallest of them.
const TALLEST_COLUMN = `Math.ceil(Math.max(0, ...Array.from(document.querySelectorAll('.scroll'), (c) => c.getBoundingClientRect().top + c.scrollHeight)))`;

export const screenshotName = (n: number, label: string): string =>
  `${String(n).padStart(2, '0')}-${label.replace(/[^A-Za-z0-9_-]+/g, '-').replace(/^-+|-+$/g, '') || 'shot'}.png`;

/** Launches the first installed browser channel, headless unless `headed`. */
export async function launchBrowser(
  launcher: Pick<BrowserType, 'launch'>,
  headed: boolean,
  channels: readonly string[] = BROWSER_CHANNELS,
): Promise<Browser> {
  const failures: string[] = [];
  for (const channel of channels) {
    try {
      return await launcher.launch({ channel, headless: !headed });
    } catch (error) {
      failures.push(`${channel}: ${error instanceof Error ? error.message.split('\n')[0] : String(error)}`);
    }
  }
  throw new Error(`No installed browser found (${failures.join('; ')})`);
}

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/** Clicks the first button the selector finds and returns its text, or null when none is showing. */
export async function pressButton(page: Pick<Page, 'locator'>, selector: string): Promise<string | null> {
  const button = page.locator(selector).first();
  if (!(await button.isVisible())) return null;
  const text = (await button.textContent())?.trim() ?? '';
  await button.click({ timeout: 2000 });
  return text;
}

/** Throws, quoting what the page shows instead, unless the real app renders within `timeoutMs`. */
export async function assertRendered(page: Pick<Page, 'waitForSelector' | 'innerText'>, timeoutMs = 15_000): Promise<void> {
  try {
    await page.waitForSelector(APP_SELECTOR, { timeout: timeoutMs });
  } catch {
    const shown = (await page.innerText('body').catch(() => '')).replace(/\s+/g, ' ').trim().slice(0, 120);
    throw new Error(`the companion app did not render (no ${APP_SELECTOR} within ${timeoutMs / 1000} s); the page shows "${shown}"`);
  }
}

async function waitHealthy(base: string): Promise<void> {
  for (let tries = 0; tries < 120; tries += 1) {
    try {
      if ((await fetch(`${base}/healthz`)).ok) return;
    } catch {
      /* not listening yet */
    }
    await sleep(500);
  }
  throw new Error(`The window at ${base} never answered /healthz`);
}

export async function startWindow(opts: {
  port: number;
  campaignId: number | null;
  outDir: string;
  answerRolls: boolean;
  /** Accepts every homebrew decision the dialog shows, as the player would by clicking Accept. */
  answerDecisions?: boolean;
}): Promise<{ setCampaign(id: number): Promise<void>; screenshot(label: string): Promise<string>; close(): Promise<void> }> {
  const base = `http://127.0.0.1:${opts.port}`;
  const urlFor = (id: number | null): string => (id === null ? `${base}/` : `${base}/?campaign=${id}`);
  mkdirSync(opts.outDir, { recursive: true });
  const browser = await launchBrowser(chromium, process.env.PLAYTEST_HEADED === '1');
  let closed = false;
  let shots = 0;
  try {
    const context = await browser.newContext({ viewport: VIEWPORT });
    const page: Page = await context.newPage();
    const goto = async (id: number | null): Promise<void> => {
      await waitHealthy(base);
      await page.goto(urlFor(id), { waitUntil: 'domcontentloaded' });
    };
    await goto(opts.campaignId);
    if (opts.campaignId !== null) await assertRendered(page);

    const watcher = opts.answerRolls || opts.answerDecisions
      ? (async () => {
          while (!closed) {
            try {
              const text = opts.answerRolls ? await pressButton(page, ROLL_BUTTON) : null;
              if (text !== null) console.log(`[${new Date().toISOString()}] playtest window: clicked "${text}" on the roll card`);
            } catch {
              /* the card moved on or the page is navigating; look again */
            }
            try {
              // Accept only: the scenarios that propose homebrew want it taken, and nothing tests a decline yet.
              const text = opts.answerDecisions ? await pressButton(page, DECISION_ACCEPT) : null;
              if (text !== null) console.log(`[${new Date().toISOString()}] playtest window: harness clicked "${text}" on the homebrew decision`);
            } catch {
              /* the dialog moved on or the page is navigating; look again */
            }
            await sleep(300);
          }
        })()
      : Promise.resolve();

    return {
      async setCampaign(id) {
        await goto(id);
        await assertRendered(page);
      },
      async screenshot(label) {
        shots += 1;
        const path = join(opts.outDir, screenshotName(shots, label));
        const height = await page.evaluate<number>(TALLEST_COLUMN);
        await page.setViewportSize({ width: VIEWPORT.width, height: Math.min(Math.max(height, VIEWPORT.height), MAX_SHOT_HEIGHT) });
        try {
          await page.screenshot({ path, fullPage: true, timeout: 15_000 });
        } finally {
          await page.setViewportSize(VIEWPORT);
        }
        return path;
      },
      async close() {
        if (closed) return;
        closed = true;
        await watcher;
        await Promise.race([browser.close(), new Promise((resolve) => setTimeout(resolve, 10_000).unref())]); // Edge can take a long time to exit; do not hang the run on it
      },
    };
  } catch (error) {
    closed = true;
    await browser.close();
    throw error;
  }
}
