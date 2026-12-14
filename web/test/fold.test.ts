import { describe, expect, it } from 'vitest';
import { barWidth, FOLD_STEPS, foldLevel, type FoldPart } from '../src/shell/fold';

/** Roughly today's bar: what never folds, then the four parts that fold, each with its width in both states. */
const FIXED = 520;
const TODAY: FoldPart[] = [
  { step: FOLD_STEPS.statusLabel, full: 110, folded: 0 },
  { step: FOLD_STEPS.weather, full: 120, folded: 20 },
  { step: FOLD_STEPS.sceneName, full: 260, folded: 0 },
  { step: FOLD_STEPS.campaignName, full: 230, folded: 0 },
];

describe('the top bar fold', () => {
  it('declares the approved order, lowest priority first', () => {
    expect(Object.entries(FOLD_STEPS).sort((a, b) => a[1] - b[1]).map(([name]) => name)).toEqual([
      'statusLabel',
      'feast',
      'weather',
      'sceneName',
      'troubles',
      'search',
      'campaignName',
      'timeControls',
    ]);
  });

  it('folds nothing when everything fits', () => {
    expect(foldLevel(FIXED, TODAY, barWidth(FIXED, TODAY, 0))).toBe(0);
    expect(foldLevel(FIXED, TODAY, 5000)).toBe(0);
  });

  it('folds one step at a time in the approved order, skipping steps with no part', () => {
    const full = barWidth(FIXED, TODAY, 0);
    expect(foldLevel(FIXED, TODAY, full - 1)).toBe(FOLD_STEPS.statusLabel);
    // The feast (2) is absent, so the next fold is the weather (3).
    expect(foldLevel(FIXED, TODAY, full - 111)).toBe(FOLD_STEPS.weather);
    expect(foldLevel(FIXED, TODAY, full - 211)).toBe(FOLD_STEPS.sceneName);
    // The troubles (5) and the search (6) are absent, so the next fold is the campaign name (7).
    expect(foldLevel(FIXED, TODAY, full - 471)).toBe(FOLD_STEPS.campaignName);
    const levels = new Set(Array.from({ length: 1000 }, (_, i) => foldLevel(FIXED, TODAY, 400 + i)));
    expect([...levels].sort((a, b) => a - b)).toEqual([0, 1, 3, 4, 7]);
  });

  it('folds every present step when even the smallest bar does not fit', () => {
    expect(foldLevel(FIXED, TODAY, 100)).toBe(FOLD_STEPS.campaignName);
    expect(foldLevel(FIXED, [], 100)).toBe(0);
  });

  it('honours a part arriving later at its own step', () => {
    const withSearch = [...TODAY, { step: FOLD_STEPS.search, full: 280, folded: 34 }];
    const full = barWidth(FIXED, withSearch, 0);
    const afterScene = barWidth(FIXED, withSearch, FOLD_STEPS.sceneName);
    expect(foldLevel(FIXED, withSearch, afterScene - 1)).toBe(FOLD_STEPS.search);
    expect(foldLevel(FIXED, withSearch, full)).toBe(0);
  });

  it('unfolds in the reverse order as the room grows', () => {
    const seen: number[] = [];
    for (let room = 3000; room >= 400; room -= 5) {
      const level = foldLevel(FIXED, TODAY, room);
      if (seen[seen.length - 1] !== level) seen.push(level);
    }
    expect(seen).toEqual([0, 1, 3, 4, 7]);
    const growing: number[] = [];
    for (let room = 400; room <= 3000; room += 5) {
      const level = foldLevel(FIXED, TODAY, room);
      if (growing[growing.length - 1] !== level) growing.push(level);
    }
    expect(growing).toEqual([7, 4, 3, 1, 0]);
  });

  // The bar's room is the window less its padding; the owner's screen is 2560 and they also use half of it.
  const PADDING = 29;
  const widths = [640, 720, 800, 960, 1024, 1100, 1180, 1240, 1280, 1366, 1440, 1600, 1920, 2560];
  it.each(widths)('fits the bar at a %i pixel window, with as few folds as fit', (width) => {
    const room = width - PADDING;
    const level = foldLevel(FIXED, TODAY, room);
    expect(barWidth(FIXED, TODAY, level)).toBeLessThanOrEqual(room);
    const lower = [0, 1, 3, 4, 7].filter((step) => step < level);
    for (const step of lower) expect(barWidth(FIXED, TODAY, step)).toBeGreaterThan(room);
  });

  it('folds at the widths the owner uses as expected', () => {
    expect(foldLevel(FIXED, TODAY, 2560 - PADDING)).toBe(0);
    expect(foldLevel(FIXED, TODAY, 1280 - PADDING)).toBe(0);
    expect(foldLevel(FIXED, TODAY, 960 - PADDING)).toBe(FOLD_STEPS.sceneName);
    expect(foldLevel(FIXED, TODAY, 640 - PADDING)).toBe(FOLD_STEPS.campaignName);
  });
});
