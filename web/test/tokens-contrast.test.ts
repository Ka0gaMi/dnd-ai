// Every text token must reach WCAG AA (4.5:1) on every surface it sits on, in both themes.
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const CSS = readFileSync(fileURLToPath(new URL('../src/app.css', import.meta.url)), 'utf8');

/** The body of the first block opened after `selector`, braces matched. */
function block(css: string, selector: string): string {
  const at = css.indexOf(selector);
  if (at < 0) throw new Error(`no ${selector} in app.css`);
  const open = css.indexOf('{', at);
  let depth = 0;
  for (let i = open; i < css.length; i++) {
    if (css[i] === '{') depth++;
    else if (css[i] === '}' && --depth === 0) return css.slice(open + 1, i);
  }
  throw new Error(`unclosed ${selector}`);
}

function declarations(body: string): Map<string, string> {
  const found = new Map<string, string>();
  for (const match of body.matchAll(/(--[\w-]+)\s*:\s*([^;]+);/g)) found.set(match[1], match[2].trim());
  return found;
}

const base = declarations(block(CSS, ':root {'));
const darkMedia = block(block(CSS, '@media (prefers-color-scheme: dark)'), ":root:not([data-theme='light'])");
const darkForced = block(CSS, ":root[data-theme='dark']");
const THEMES = {
  light: base,
  dark: new Map([...base, ...declarations(darkForced)]),
};

/** A token's colour, following `var()` aliases. */
function colour(theme: Map<string, string>, name: string, depth = 0): string {
  const value = theme.get(name);
  if (value === undefined || depth > 5) throw new Error(`${name} is not defined`);
  const alias = /^var\((--[\w-]+)\)$/.exec(value);
  if (alias) return colour(theme, alias[1], depth + 1);
  if (!/^#[0-9a-f]{6}$/i.test(value)) throw new Error(`${name} is not a #rrggbb colour: ${value}`);
  return value;
}

function luminance(hex: string): number {
  const n = Number.parseInt(hex.slice(1), 16);
  const [r, g, b] = [n >> 16, (n >> 8) & 255, n & 255].map((c) => {
    const s = c / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function contrast(a: string, b: string): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

const TEXT = ['--ink', '--ink-2', '--ink-3', '--accent', '--party', '--enemy', '--good', '--warn', '--bad', '--react'];
const OLD_TEXT = ['--ink-muted', '--ink-faint', '--info'];
const SURFACES = ['--surface', '--surface-2', '--bg', '--ground', '--surface-raised'];
const PAIRS = [
  ['--on-accent', '--accent'],
  ['--accent', '--accent-bg'],
  ['--react', '--react-bg'],
  ['--accent', '--accent-soft'],
];

describe('token contrast', () => {
  it('measures the old dark --ink-faint on --surface as a failure', () => {
    expect(contrast('#6f675c', '#201e25')).toBeLessThan(4.5);
    expect(contrast('#000000', '#ffffff')).toBeCloseTo(21, 5);
  });

  it('defines the same dark palette for the OS preference and for data-theme', () => {
    expect([...declarations(darkMedia)]).toEqual([...declarations(darkForced)]);
  });

  for (const [name, theme] of Object.entries(THEMES)) {
    it(`reaches 4.5:1 for every text token on every surface in ${name}`, () => {
      const failing: string[] = [];
      for (const text of [...TEXT, ...OLD_TEXT]) {
        for (const surface of SURFACES) {
          const ratio = contrast(colour(theme, text), colour(theme, surface));
          if (ratio < 4.5) failing.push(`${text} on ${surface}: ${ratio.toFixed(2)}`);
        }
      }
      for (const [text, surface] of PAIRS) {
        const ratio = contrast(colour(theme, text), colour(theme, surface));
        if (ratio < 4.5) failing.push(`${text} on ${surface}: ${ratio.toFixed(2)}`);
      }
      expect(failing).toEqual([]);
    });
  }
});
