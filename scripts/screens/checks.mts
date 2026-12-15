// The screenshot gate's decisions, as pure functions over numbers and strings the browser probe measured.
// Nothing here touches a browser, so test/screens-checks.test.ts covers every rule without one.

/** WCAG AA for body text; the gate holds every run of text to it. */
export const MIN_CONTRAST = 4.5;

/** Sub-pixel layout rounding: a box this much too small is not a finding. */
export const TOLERANCE_PX = 1;

export type Check = 'console' | 'blank' | 'sideways-scroll' | 'cut-off' | 'contrast' | 'overflow' | 'bar-overflow' | 'runner' | 'smoke';

export interface Rgba {
  r: number;
  g: number;
  b: number;
  /** 0 to 1. */
  a: number;
}

/** Reads a CSS colour as the browser computes it (`rgb()`, `rgba()`, `color(srgb …)`), or a hex token; null when unknown. */
export function parseColor(text: string): Rgba | null {
  const value = text.trim().toLowerCase();
  if (value === 'transparent') return { r: 0, g: 0, b: 0, a: 0 };
  const hex = /^#([0-9a-f]{3}|[0-9a-f]{6})$/.exec(value);
  if (hex) {
    const digits = hex[1].length === 3 ? [...hex[1]].map((d) => d + d).join('') : hex[1];
    return { r: parseInt(digits.slice(0, 2), 16), g: parseInt(digits.slice(2, 4), 16), b: parseInt(digits.slice(4, 6), 16), a: 1 };
  }
  const alpha = (raw: string | undefined): number | null => {
    if (raw === undefined) return 1;
    const n = parseFloat(raw);
    if (Number.isNaN(n)) return null;
    return raw.endsWith('%') ? n / 100 : n;
  };
  const rgb = /^rgba?\(([^)]*)\)$/.exec(value);
  if (rgb) {
    const parts = rgb[1].split(/[\s,/]+/).filter((p) => p !== '');
    if (parts.length < 3 || parts.length > 4) return null;
    const [r, g, b] = parts.slice(0, 3).map((p) => (p.endsWith('%') ? (parseFloat(p) / 100) * 255 : parseFloat(p)));
    const a = alpha(parts[3]);
    if ([r, g, b].some(Number.isNaN) || a === null) return null;
    return { r, g, b, a };
  }
  const srgb = /^color\(srgb\s+([^)]*)\)$/.exec(value);
  if (srgb) {
    const [channels, rawAlpha] = srgb[1].split('/').map((p) => p.trim());
    const parts = channels.split(/\s+/).map(parseFloat);
    const a = alpha(rawAlpha);
    if (parts.length !== 3 || parts.some(Number.isNaN) || a === null) return null;
    return { r: parts[0] * 255, g: parts[1] * 255, b: parts[2] * 255, a };
  }
  return null;
}

/** Paints `top` over `bottom` (source-over). */
export function composite(top: Rgba, bottom: Rgba): Rgba {
  const a = top.a + bottom.a * (1 - top.a);
  if (a === 0) return { r: 0, g: 0, b: 0, a: 0 };
  const mix = (t: number, b: number): number => (t * top.a + b * bottom.a * (1 - top.a)) / a;
  return { r: mix(top.r, bottom.r), g: mix(top.g, bottom.g), b: mix(top.b, bottom.b), a };
}

/** WCAG relative luminance of an opaque colour. */
export function luminance(color: Rgba): number {
  const channel = (c: number): number => {
    const s = c / 255;
    return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * channel(color.r) + 0.7152 * channel(color.g) + 0.0722 * channel(color.b);
}

/** The WCAG contrast ratio of two opaque colours, 1 to 21. */
export function contrastRatio(a: Rgba, b: Rgba): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

/** One box from a run of text up to the page: its background, whether it paints a picture, and its opacity. */
export interface Layer {
  background: string;
  /** A `background-image` on this box: a gradient, a picture, or none. */
  image: 'none' | 'gradient' | 'image';
  /** An img, canvas or video inside this box lies under the text. */
  media: boolean;
  opacity: number;
}

export type ContrastResult = { ratio: number; fg: Rgba; bg: Rgba } | { skipped: 'image' | 'gradient' | 'unparsed' };

/**
 * The text's colour against what is actually behind it: walks `layers` (the text's own box first) to the first opaque
 * background, compositing the translucent ones; text over a picture, a canvas or a gradient is skipped, not guessed.
 */
export function textContrast(color: string, layers: readonly Layer[]): ContrastResult {
  const fg = parseColor(color);
  if (!fg) return { skipped: 'unparsed' };
  const stack: Rgba[] = [];
  let opacity = 1;
  for (const layer of layers) {
    if (layer.media) return { skipped: 'image' };
    if (layer.image !== 'none') return { skipped: layer.image };
    const background = parseColor(layer.background);
    if (!background) return { skipped: 'unparsed' };
    opacity *= layer.opacity;
    stack.push(background);
    if (background.a >= 1) break;
  }
  // With no opaque box at all the browser's canvas is white.
  let bg: Rgba = { r: 255, g: 255, b: 255, a: 1 };
  for (const layer of [...stack].reverse()) bg = composite(layer, bg);
  const shown = composite({ ...fg, a: fg.a * opacity }, bg);
  return { ratio: contrastRatio(shown, bg), fg: shown, bg };
}

/** True when a contrast ratio is under the gate's floor. */
export const lowContrast = (ratio: number): boolean => ratio < MIN_CONTRAST;

/** The page scrolls sideways: its content is wider than the window. */
export const scrollsSideways = (scrollWidth: number, clientWidth: number): boolean => scrollWidth > clientWidth + TOLERANCE_PX;

/** A button's text is cut off: its content is wider than the box, and no title gives a way to read it whole. */
export const cutOff = (contentWidth: number, boxWidth: number, readable: boolean): boolean =>
  !readable && contentWidth > boxWidth + TOLERANCE_PX;

export interface Rect {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

/** True when `inner` pokes out of `outer` sideways (or, with `vertical`, also above or below) by more than the tolerance. */
export function pokesOut(inner: Rect, outer: Rect, vertical = false): boolean {
  const x = inner.left < outer.left - TOLERANCE_PX || inner.right > outer.right + TOLERANCE_PX;
  const y = vertical && (inner.top < outer.top - TOLERANCE_PX || inner.bottom > outer.bottom + TOLERANCE_PX);
  return x || y;
}

/** A run of HTML text and the boxes around it, as the probe measured them; depth counts ancestors up from the text's own element (0). */
export interface TextBoxes {
  text: Rect;
  /** The nearest box with a visible border or its own background. */
  box: { rect: Rect; depth: number } | null;
  /** The nearest box that clips the text sideways (its padding box), whether it scrolls, and whether it or the text carries a title. */
  clip: { rect: Rect; depth: number; scrolls: boolean; titled: boolean } | null;
}

export type OverflowVerdict = 'inside' | 'spill' | 'clipped' | 'readable-title' | 'readable-scroll';

/**
 * Whether HTML text spills out of its box (drawn past a border or background) or is clipped sideways with no way to read it
 * whole; a title on the text or the clipping box, or a clipping box the reader can scroll, is such a way.
 */
export function textOverflow(m: TextBoxes): OverflowVerdict {
  const spills = m.box !== null && pokesOut(m.text, m.box.rect);
  const clipped = m.clip !== null && pokesOut(m.text, m.clip.rect);
  // The nearer of the two decides: a spill shows before any outer clip, and an inner clip hides any outer spill.
  if (spills && (!clipped || m.box!.depth < m.clip!.depth)) return 'spill';
  if (!clipped) return 'inside';
  if (m.clip!.scrolls) return 'readable-scroll';
  if (m.clip!.titled) return 'readable-title';
  return 'clipped';
}

/** An SVG label cut by the edge of the svg viewport that clips it, on either axis. */
export const svgLabelCut = (text: Rect, viewport: Rect): boolean => pokesOut(text, viewport, true);

/** What the probe reads off the top bar at one window width. */
export interface BarMeasure {
  headerScroll: number;
  headerClient: number;
  rowScroll: number;
  rowClient: number;
  rowLeft: number;
  rowRight: number;
  parts: Array<{ name: string; left: number; right: number }>;
}

/** Every way the top bar overflows at one width: wider content than the bar, or a part that pokes out of its row. */
export function barOverflow(m: BarMeasure): string[] {
  const found: string[] = [];
  if (m.headerScroll > m.headerClient + TOLERANCE_PX) found.push(`the bar is ${m.headerScroll - m.headerClient}px wider than the window`);
  if (m.rowScroll > m.rowClient + TOLERANCE_PX) found.push(`its row holds ${m.rowScroll - m.rowClient}px more than it shows`);
  for (const part of m.parts) {
    if (part.right > m.rowRight + TOLERANCE_PX || part.left < m.rowLeft - TOLERANCE_PX) found.push(`${part.name} sits outside the row`);
  }
  return found;
}

/** What one measurement measured: text the contrast check rated, and text the overflow check placed in its box. */
export interface MeasuredCounts {
  contrast: number;
  overflow: number;
}

/** The checks that measured no text in one measurement: a probe that matched nothing must fail the gate, not pass it quietly. */
export function measuredNothing(counts: MeasuredCounts): string[] {
  const empty: string[] = [];
  if (counts.contrast <= 0) empty.push('measured nothing: the contrast check rated no text');
  if (counts.overflow <= 0) empty.push('measured nothing: the overflow check placed no text');
  return empty;
}

/** A console message that is noise, not a fault: the browser asking for a favicon the app does not ship. */
export function ignorableConsole(text: string, url: string): boolean {
  return /\/favicon\.ico(?:$|\?)/.test(url) && /404|not found/i.test(text);
}

/** A description stable across runs: numbers become `#`, the server's origin and port drop out, and it is cut short. */
export function stable(text: string, max = 80): string {
  const plain = text
    .replace(/https?:\/\/(?:127\.0\.0\.1|localhost):\d+/g, '')
    .replace(/\d+/g, '#')
    .replace(/\s+/g, ' ')
    .trim();
  return plain.length > max ? `${plain.slice(0, max - 1)}…` : plain;
}

/** One thing the gate saw, at one screen, size and theme. */
export interface Finding {
  /** The screen ("scene"), or a gallery entry ("gallery: CharacterSheet (long)"). */
  where: string;
  check: Check;
  /** A short stable description: no size, theme, pixel position or count. */
  what: string;
  /** The size and theme it was seen at, as "1280x720 dark"; not part of the key. */
  seen: string;
  /** Free detail for the report (a ratio, a width); not part of the key. */
  detail?: string;
}

export type BaselineEntry = Pick<Finding, 'where' | 'check' | 'what'>;

/** The baseline key: screen or entry, check and description; size and theme never enter it. */
export const findingKey = (f: BaselineEntry): string => `${f.where} | ${f.check} | ${f.what}`;

export interface Grouped extends BaselineEntry {
  key: string;
  seen: string[];
  details: string[];
}

export interface Verdict {
  fresh: Grouped[];
  known: Grouped[];
  /** Baseline entries no run saw: fixed or gone, so they must be deleted. */
  stale: BaselineEntry[];
  passed: boolean;
}

/** Groups findings by key and splits them against the baseline; the gate passes only with nothing new and nothing stale. */
export function compareWithBaseline(findings: readonly Finding[], baseline: readonly BaselineEntry[]): Verdict {
  const groups = new Map<string, Grouped>();
  for (const f of findings) {
    const key = findingKey(f);
    const group = groups.get(key) ?? { where: f.where, check: f.check, what: f.what, key, seen: [], details: [] };
    if (!group.seen.includes(f.seen)) group.seen.push(f.seen);
    if (f.detail !== undefined && !group.details.includes(f.detail) && group.details.length < 5) group.details.push(f.detail);
    groups.set(key, group);
  }
  const known = new Set(baseline.map(findingKey));
  const all = [...groups.values()].sort((a, b) => a.key.localeCompare(b.key));
  const fresh = all.filter((g) => !known.has(g.key));
  const stale = baseline.filter((entry) => !groups.has(findingKey(entry)));
  return { fresh, known: all.filter((g) => known.has(g.key)), stale, passed: fresh.length === 0 && stale.length === 0 };
}
