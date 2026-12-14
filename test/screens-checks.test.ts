import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { channelsFor, BROWSER_CHANNELS } from '../scripts/playtest/window.mjs';
import {
  barOverflow,
  compareWithBaseline,
  contrastRatio,
  cutOff,
  findingKey,
  ignorableConsole,
  lowContrast,
  measuredNothing,
  parseColor,
  scrollsSideways,
  stable,
  svgLabelCut,
  textContrast,
  textOverflow,
  type BarMeasure,
  type BaselineEntry,
  type Finding,
  type Layer,
  type Rect,
  type TextBoxes,
} from '../scripts/screens/checks.mjs';

const color = (text: string) => {
  const parsed = parseColor(text);
  if (!parsed) throw new Error(`unparsed ${text}`);
  return parsed;
};
const layer = (background: string, extra: Partial<Layer> = {}): Layer => ({ background, image: 'none', media: false, opacity: 1, ...extra });

const MID_GREY_ON_BLACK = contrastRatio({ r: 127.5, g: 127.5, b: 127.5, a: 1 }, { r: 0, g: 0, b: 0, a: 1 });

/** The tokens of one theme block in web/src/app.css, as name → hex. */
function tokens(block: 'light' | 'dark'): Record<string, string> {
  const css = readFileSync(new URL('../web/src/app.css', import.meta.url), 'utf8');
  const start = block === 'light' ? css.indexOf(':root {') : css.indexOf(":root[data-theme='dark'] {");
  const body = css.slice(start, css.indexOf('}', start));
  return Object.fromEntries([...body.matchAll(/--([a-z0-9-]+):\s*(#[0-9a-f]{3,6});/gi)].map((m) => [m[1], m[2]]));
}

describe('screens: contrast arithmetic', () => {
  it('reads the colours a browser computes and the tokens write', () => {
    expect(parseColor('rgb(34, 32, 27)')).toEqual({ r: 34, g: 32, b: 27, a: 1 });
    expect(parseColor('rgba(0, 0, 0, 0)')).toEqual({ r: 0, g: 0, b: 0, a: 0 });
    expect(parseColor('rgb(10 20 30 / 50%)')).toEqual({ r: 10, g: 20, b: 30, a: 0.5 });
    expect(parseColor('color(srgb 1 0.5 0 / 0.25)')).toEqual({ r: 255, g: 127.5, b: 0, a: 0.25 });
    expect(parseColor('#fff')).toEqual({ r: 255, g: 255, b: 255, a: 1 });
    expect(parseColor('transparent')?.a).toBe(0);
    expect(parseColor('oklch(0.5 0.1 40)')).toBeNull();
  });

  it('puts black on white at 21:1 and a colour on itself at 1:1', () => {
    expect(contrastRatio(color('#000'), color('#fff'))).toBeCloseTo(21, 5);
    expect(contrastRatio(color('#4f483d'), color('#4f483d'))).toBe(1);
  });

  it("keeps each theme's faintest ink above 4.5:1 on its surfaces", () => {
    for (const theme of ['light', 'dark'] as const) {
      const t = tokens(theme);
      for (const ground of ['surface', 'bg', 'surface-2']) {
        const ratio = contrastRatio(color(t['ink-3']), color(t[ground]));
        expect(lowContrast(ratio), `${theme} --ink-3 on --${ground}: ${ratio.toFixed(2)}`).toBe(false);
      }
    }
  });

  it('fails a known pale pair under 4.5:1', () => {
    const ratio = contrastRatio(color('#999999'), color('#ffffff'));
    expect(ratio).toBeCloseTo(2.85, 2);
    expect(lowContrast(ratio)).toBe(true);
    expect(lowContrast(4.5)).toBe(false);
  });

  it('walks up to the first opaque background, compositing the translucent ones', () => {
    const result = textContrast('rgb(0, 0, 0)', [layer('rgba(0, 0, 0, 0)'), layer('rgba(255, 255, 255, 0.5)'), layer('rgb(0, 0, 0)'), layer('rgb(255, 255, 255)')]);
    if ('skipped' in result) throw new Error('skipped');
    // Half white over black is mid grey; the white below the black never shows.
    expect(result.bg.r).toBeCloseTo(127.5, 5);
    expect(result.ratio).toBeCloseTo(MID_GREY_ON_BLACK, 5);
  });

  it('fades the text with the opacity of the boxes it sits in', () => {
    const result = textContrast('rgb(0, 0, 0)', [layer('rgba(0, 0, 0, 0)', { opacity: 0.3 }), layer('rgb(255, 255, 255)')]);
    if ('skipped' in result) throw new Error('skipped');
    expect(lowContrast(result.ratio)).toBe(true);
  });

  it('skips text over a picture, a canvas or a gradient instead of guessing', () => {
    expect(textContrast('rgb(0, 0, 0)', [layer('rgba(0, 0, 0, 0)', { media: true }), layer('#fff')])).toEqual({ skipped: 'image' });
    expect(textContrast('rgb(0, 0, 0)', [layer('rgba(0, 0, 0, 0)', { image: 'gradient' })])).toEqual({ skipped: 'gradient' });
    expect(textContrast('rgb(0, 0, 0)', [layer('rgba(0, 0, 0, 0)', { image: 'image' })])).toEqual({ skipped: 'image' });
    expect(textContrast('lab(50 0 0)', [layer('#fff')])).toEqual({ skipped: 'unparsed' });
  });

  it('falls back to the white canvas when no box is opaque', () => {
    const result = textContrast('rgb(0, 0, 0)', [layer('rgba(0, 0, 0, 0)')]);
    expect('ratio' in result && result.ratio).toBeCloseTo(21, 5);
  });
});

describe('screens: overflow and cut-off predicates', () => {
  it('flags sideways scroll only past a pixel of rounding', () => {
    expect(scrollsSideways(1280, 1280)).toBe(false);
    expect(scrollsSideways(1281, 1280)).toBe(false);
    expect(scrollsSideways(1290, 1280)).toBe(true);
  });

  it('flags text wider than its button unless a title lets it be read', () => {
    expect(cutOff(120, 120, false)).toBe(false);
    expect(cutOff(121, 120, false)).toBe(false);
    expect(cutOff(180, 120, false)).toBe(true);
    expect(cutOff(180, 120, true)).toBe(false);
  });

  it('finds a top bar wider than the window, a row holding more than it shows, and a part outside the row', () => {
    const fits: BarMeasure = { headerScroll: 800, headerClient: 800, rowScroll: 770, rowClient: 770, rowLeft: 15, rowRight: 785, parts: [{ name: 'button.gear', left: 750, right: 784 }] };
    expect(barOverflow(fits)).toEqual([]);
    expect(barOverflow({ ...fits, headerScroll: 860 })).toEqual(['the bar is 60px wider than the window']);
    expect(barOverflow({ ...fits, rowScroll: 830 })).toEqual(['its row holds 60px more than it shows']);
    expect(barOverflow({ ...fits, parts: [{ name: 'button.gear', left: 790, right: 824 }] })).toEqual(['button.gear sits outside the row']);
  });

  it('ignores only the favicon 404 among console errors', () => {
    expect(ignorableConsole('Failed to load resource: the server responded with a status of 404 (Not Found)', 'http://127.0.0.1:5000/favicon.ico')).toBe(true);
    expect(ignorableConsole('Failed to load resource: the server responded with a status of 404 (Not Found)', 'http://127.0.0.1:5000/api/x')).toBe(false);
    expect(ignorableConsole('TypeError: x is undefined', 'http://127.0.0.1:5000/favicon.ico')).toBe(false);
  });

  it('describes things without numbers, origins or ports', () => {
    expect(stable('status of 404 at http://127.0.0.1:51234/api/campaigns/12')).toBe('status of # at /api/campaigns/#');
    expect(stable('x'.repeat(100), 10)).toBe(`${'x'.repeat(9)}…`);
  });
});

describe('screens: text overflowing its box', () => {
  const rect = (left: number, right: number, top = 0, bottom = 20): Rect => ({ left, top, right, bottom });
  const tile = { rect: rect(0, 80), depth: 1 };
  const sample = (text: Rect, extra: Partial<TextBoxes> = {}): TextBoxes => ({ text, box: tile, clip: null, ...extra });

  it('passes text inside its box, within a pixel of rounding', () => {
    expect(textOverflow(sample(rect(4, 76)))).toBe('inside');
    expect(textOverflow(sample(rect(-1, 81)))).toBe('inside');
    expect(textOverflow({ text: rect(0, 500), box: null, clip: null })).toBe('inside');
  });

  it('finds text drawn past the border of its tile', () => {
    expect(textOverflow(sample(rect(4, 130)))).toBe('spill');
  });

  it('finds clipped text unless a title or a scrollable box lets it be read', () => {
    const clip = { rect: rect(0, 80), depth: 0, scrolls: false, titled: false };
    expect(textOverflow(sample(rect(4, 130), { box: null, clip }))).toBe('clipped');
    expect(textOverflow(sample(rect(4, 130), { box: null, clip: { ...clip, titled: true } }))).toBe('readable-title');
    expect(textOverflow(sample(rect(4, 130), { box: null, clip: { ...clip, scrolls: true } }))).toBe('readable-scroll');
  });

  it('lets the nearer box decide between a spill and a clip', () => {
    const outerClip = { rect: rect(0, 200), depth: 3, scrolls: false, titled: false };
    expect(textOverflow(sample(rect(4, 230), { clip: outerClip }))).toBe('spill');
    const innerClip = { rect: rect(0, 60), depth: 0, scrolls: false, titled: true };
    expect(textOverflow(sample(rect(4, 130), { clip: innerClip }))).toBe('readable-title');
  });

  it('finds an SVG label cut by its viewport on either axis', () => {
    const viewport = rect(0, 300, 0, 200);
    expect(svgLabelCut(rect(10, 120, 50, 60), viewport)).toBe(false);
    expect(svgLabelCut(rect(250, 340, 50, 60), viewport)).toBe(true);
    expect(svgLabelCut(rect(10, 120, 195, 210), viewport)).toBe(true);
  });
});

describe('screens: a measurement that measured nothing', () => {
  it('names each check that rated or placed no text, so a probe that matched nothing fails the gate', () => {
    expect(measuredNothing({ contrast: 120, overflow: 340 })).toEqual([]);
    expect(measuredNothing({ contrast: 0, overflow: 340 })).toEqual(['measured nothing: the contrast check rated no text']);
    expect(measuredNothing({ contrast: 5, overflow: 0 })).toEqual(['measured nothing: the overflow check placed no text']);
    expect(measuredNothing({ contrast: 0, overflow: 0 })).toHaveLength(2);
  });

  it('is a runner finding the baseline does not hold, so the gate fails', () => {
    const findings: Finding[] = measuredNothing({ contrast: 0, overflow: 9 }).map((what) => ({ where: 'scene', check: 'runner', what, seen: '1280x720 dark' }));
    const verdict = compareWithBaseline(findings, []);
    expect(verdict.passed).toBe(false);
    expect(verdict.fresh.map((g) => g.what)).toEqual(['measured nothing: the contrast check rated no text']);
  });
});

describe('screens: the baseline', () => {
  const finding = (seen: string, what = 'rail: span.muted'): Finding => ({ where: 'scene', check: 'contrast', what, seen, detail: '3.9:1' });
  const known: BaselineEntry = { where: 'scene', check: 'contrast', what: 'rail: span.muted' };

  it('passes a finding the baseline holds', () => {
    const verdict = compareWithBaseline([finding('1280x720 dark')], [known]);
    expect(verdict).toMatchObject({ passed: true, fresh: [], stale: [] });
    expect(verdict.known).toHaveLength(1);
  });

  it('fails a new finding', () => {
    const verdict = compareWithBaseline([finding('1280x720 dark'), finding('1280x720 dark', 'stage: p.line')], [known]);
    expect(verdict.passed).toBe(false);
    expect(verdict.fresh.map((g) => g.key)).toEqual(['scene | contrast | stage: p.line']);
  });

  it('fails a baseline entry that no longer occurs, naming it', () => {
    const verdict = compareWithBaseline([], [known]);
    expect(verdict.passed).toBe(false);
    expect(verdict.stale).toEqual([known]);
  });

  it('keys by screen, check and description, never by size or theme', () => {
    expect(findingKey(finding('2560x1300 light'))).toBe(findingKey(finding('1280x720 dark')));
    const verdict = compareWithBaseline([finding('2560x1300 light'), finding('1280x720 dark'), finding('1280x720 dark')], [known]);
    expect(verdict.passed).toBe(true);
    expect(verdict.known).toEqual([expect.objectContaining({ key: 'scene | contrast | rail: span.muted', seen: ['2560x1300 light', '1280x720 dark'] })]);
  });
});

describe('screens: the committed baseline', () => {
  it('holds only well-formed, unique entries', () => {
    const baseline = JSON.parse(readFileSync(new URL('../scripts/screens/baseline.json', import.meta.url), 'utf8')) as BaselineEntry[];
    const checks = ['console', 'blank', 'sideways-scroll', 'cut-off', 'contrast', 'overflow', 'bar-overflow'];
    for (const entry of baseline) {
      expect(Object.keys(entry).sort()).toEqual(['check', 'what', 'where']);
      expect(checks).toContain(entry.check);
    }
    expect(new Set(baseline.map(findingKey)).size).toBe(baseline.length);
  });
});

describe('screens: browser channels', () => {
  it('tries Chrome first on Linux and keeps Edge first everywhere else', () => {
    expect(channelsFor('linux')).toEqual(['chrome', 'msedge']);
    expect(channelsFor('win32')).toEqual(BROWSER_CHANNELS);
    expect(channelsFor('darwin')).toEqual(BROWSER_CHANNELS);
  });
});
