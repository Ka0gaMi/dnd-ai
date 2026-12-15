// The screenshot gate's smoke: one real turn of a seeded window-run fight, played by keys alone in a browser.
// It moves one cell and, while the move's reply is held back, readies and makes an attack that must be sent once
// the reply lands; it answers the roll cards with Enter, ends the turn, watches the other side's steps shown one after
// the other with Skip offered, waits for the turn to come back, then opens a picker for an action that needs a
// creature, picks it by Tab and Space and sends it with Space on "Do it".
import type { Browser, Page } from 'playwright-core';
import type { Finding } from './checks.mjs';

const TURN = 'section.turnbar';
/** The turn bar while a call of its own is in flight. */
const BUSY = `${TURN}[data-busy]`;
/** How long the move's reply is held back, so keys can be pressed after its event and before its reply. */
const HOLD_MS = 1_500;
const ROLL = 'section.dock section.prompt .buttons button.go:not([disabled])';
/** The dock ignores Enter this long after a card comes to the front by itself (ENTER_GUARD_MS is 500). */
const AFTER_GUARD_MS = 700;

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/** Answers every roll card that comes up with Enter, until none has come for `quietMs`; returns how many. */
async function answerRolls(page: Page, quietMs: number): Promise<number> {
  let answered = 0;
  for (;;) {
    try {
      await page.locator(ROLL).first().waitFor({ state: 'visible', timeout: quietMs });
    } catch {
      return answered;
    }
    await sleep(AFTER_GUARD_MS);
    await page.keyboard.press('Enter');
    // The card shows its result, then leaves on its own.
    await page.locator(ROLL).first().waitFor({ state: 'hidden', timeout: 5_000 });
    answered += 1;
  }
}

/** Records, every frame, what the turn bar and the newest fight-log line show, and whether Skip is offered. */
const WATCH = `(() => {
  const seen = [];
  window.__smoke = seen;
  let last = '';
  const look = () => {
    const who = document.querySelector('${TURN} .who')?.textContent?.trim() ?? '';
    // The fight log is the stage's last list; the initiative bar's comes first.
    const log = [...document.querySelectorAll('main.stage .content ol')].at(-1);
    const line = log?.querySelector('li')?.textContent?.replace(/\\s+/g, ' ').trim() ?? '';
    const skip = document.querySelector('${TURN} button.skip[aria-label]') !== null;
    const now = who + ' | ' + line;
    if (now !== last) seen.push({ at: performance.now(), who, line, skip });
    last = now;
    requestAnimationFrame(look);
  };
  requestAnimationFrame(look);
})()`;

interface Seen {
  at: number;
  who: string;
  line: string;
  skip: boolean;
}

/** Plays the smoke on the seeded fight; every problem is a finding, and the summary says what was done. */
export async function runSmoke(browser: Browser, base: string, campaignId: number): Promise<{ findings: Finding[]; summary: string }> {
  // Normal motion, so each step of the other side holds the screen for its full pause.
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 }, colorScheme: 'light', reducedMotion: 'no-preference' });
  const findings: Finding[] = [];
  const done: string[] = [];
  const fail = (what: string): never => {
    throw new Error(`${what} (after: ${done.join(', ') || 'nothing'})`);
  };
  try {
    const page = await context.newPage();
    page.on('pageerror', (error) => findings.push({ where: 'smoke', check: 'console', what: `uncaught: ${error.message.slice(0, 120)}`, seen: 'smoke' }));
    await page.goto(`${base}#/c/${campaignId}/scene`, { waitUntil: 'load' });
    await page.locator('header.top .dot.live').first().waitFor({ state: 'attached', timeout: 15_000 });
    await page.locator(`${TURN} .economy`).waitFor({ state: 'visible', timeout: 15_000 }).catch(() => fail('the player’s turn never showed'));

    // Every act call the window sends, by kind; the move's reply is held back a moment once it has been answered.
    const acts: string[] = [];
    let held = false;
    await page.route('**/api/campaigns/*/combat/act', async (route) => {
      const kind = String((route.request().postDataJSON() as { kind?: unknown } | null)?.kind ?? '');
      acts.push(kind);
      if (kind !== 'move' || held) return route.continue();
      held = true;
      const response = await route.fetch();
      await sleep(HOLD_MS);
      await route.fulfill({ response });
    });

    const movement = async (): Promise<string> => (await page.locator(`${TURN} .move`).textContent()) ?? '';
    const before = await movement();
    await page.keyboard.press('m');
    await page.keyboard.press('ArrowRight');
    await page.keyboard.press('m');
    await page
      .waitForFunction((was) => document.querySelector('section.turnbar .move')?.textContent !== was, before, { timeout: 10_000 })
      .catch(() => fail('moving one cell by M, an arrow and M changed nothing'));
    done.push('moved one cell');

    // The move shows as soon as its event arrives, while its reply is still held: no wait is needed before the next
    // keys, because A works at once and Space, a sending key, waits for the reply and is then applied exactly once.
    if (!(await page.locator(BUSY).isVisible())) fail('the move’s reply had landed before its event showed, so no key could be pressed in between');
    await page.keyboard.press('a');
    await page.locator(`${TURN} .act[aria-pressed="true"]`).waitFor({ state: 'visible', timeout: 5_000 }).catch(() => fail('A readied no attack'));
    done.push('readied an attack');

    await page.keyboard.press(' ');
    await page.keyboard.press(' ');
    if (!(await page.locator(BUSY).isVisible())) fail('the move’s reply landed before Space was pressed, so the held key went untested');
    const rolls = await answerRolls(page, 5_000);
    if (rolls === 0) fail('Space made no attack, or its roll card never came');
    await page.unroute('**/api/campaigns/*/combat/act');
    const attacks = acts.slice(acts.indexOf('move') + 1).filter((kind) => kind !== 'move');
    if (attacks.length !== 1 || attacks[0] !== 'attack') fail(`Space pressed twice before the move’s reply sent ${JSON.stringify(attacks)}, not one attack`);
    done.push(`Space pressed before the move’s reply made exactly one attack, answered ${rolls} roll card${rolls === 1 ? '' : 's'} with Enter`);

    await page.evaluate(WATCH);
    await page.locator(`${TURN} .go:not(:disabled)`).first().waitFor({ state: 'visible', timeout: 5_000 }).catch(() => fail('the turn bar stayed locked after the attack'));
    await page.keyboard.press('e');
    // Part of the turn is unused, so the turn bar asks once: Shift+Tab reaches "End the turn anyway", and Enter presses it.
    const nudge = page.locator(`${TURN} .nudge`);
    if (await nudge.waitFor({ state: 'visible', timeout: 2_000 }).then(() => true, () => false)) {
      await page.keyboard.press('Shift+Tab');
      await page.keyboard.press('Enter');
      done.push('ended the turn past the nudge');
    } else {
      done.push('ended the turn');
    }

    // The other side plays; a roll card it raises for the party (a save) is answered too.
    const back = page.locator(`${TURN} .economy`);
    await page.locator(`${TURN} button.skip[aria-label]`).waitFor({ state: 'visible', timeout: 10_000 }).catch(() => fail('Skip was never offered'));
    let more = 0;
    for (let tries = 0; tries < 40 && !(await back.isVisible()); tries += 1) more += await answerRolls(page, 500);
    await back.waitFor({ state: 'visible', timeout: 5_000 }).catch(() => fail('the turn never came back'));
    if (more > 0) done.push(`answered ${more} more roll card${more === 1 ? '' : 's'}`);

    const seen = (await page.evaluate('window.__smoke')) as Seen[];
    const shown = seen.filter((entry) => entry.skip && entry.line !== '');
    const lines = new Set(shown.map((entry) => entry.line));
    if (lines.size < 2) fail(`only ${lines.size} step(s) of the other side were shown with Skip offered`);
    const spread = shown.at(-1)!.at - shown[0]!.at;
    if (spread < 300) fail(`the other side’s steps all landed within ${Math.round(spread)} ms, not one after the other`);
    done.push(`saw ${lines.size} steps of the other side one after the other with Skip offered`, 'the turn came back');

    // An action that needs a creature (not an attack, whose quick path is above): opened, picked and sent by keys alone.
    const needing = page.locator(`${TURN} .act[data-needs~="creature"]:not([aria-disabled="true"]):not([aria-pressed])`).first();
    await needing.waitFor({ state: 'visible', timeout: 5_000 }).catch(() => fail('no action that needs a creature was offered'));
    const what = ((await needing.textContent()) ?? '').trim();
    await needing.focus();
    await page.keyboard.press(' ');
    const picker = page.locator(`${TURN} section.picker`);
    await page.locator(`${TURN} section.picker:focus`).waitFor({ state: 'visible', timeout: 3_000 }).catch(() => fail(`Space on ${what} opened no picker with the keyboard in it`));
    await page.keyboard.press('Tab');
    await page.keyboard.press(' ');
    await page.locator(`${TURN} section.picker button.go:focus:not(:disabled)`).waitFor({ state: 'visible', timeout: 3_000 }).catch(() => fail(`Tab and Space picked no creature for ${what}`));
    await page.keyboard.press(' ');
    await answerRolls(page, 2_000);
    await picker.waitFor({ state: 'hidden', timeout: 10_000 }).catch(async () => fail(`"Do it" did not send ${what}: ${((await picker.locator('.error').textContent().catch(() => '')) ?? '').trim()}`));
    done.push(`opened ${what}’s picker, picked a creature by Tab and Space and sent it`);
    return { findings, summary: done.join(', ') };
  } catch (error) {
    findings.push({ where: 'smoke', check: 'smoke', what: error instanceof Error ? error.message : String(error), seen: 'smoke' });
    return { findings, summary: done.join(', ') || 'nothing' };
  } finally {
    await context.close();
  }
}
