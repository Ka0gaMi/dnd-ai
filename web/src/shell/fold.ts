/** The top bar's fold steps, lowest priority first (owner, 2026-12-14); a part declares its step from here. */
export const FOLD_STEPS = {
  statusLabel: 1,
  feast: 2,
  weather: 3,
  sceneName: 4,
  troubles: 5,
  search: 6,
  campaignName: 7,
  timeControls: 8,
} as const;

/** The parts of the bar that never fold at any width; their widths make up `fixed`. */
export const NEVER_FOLD = ['crest', 'place', 'date', 'status', 'bell', 'settings'] as const;

export type FoldStep = (typeof FOLD_STEPS)[keyof typeof FOLD_STEPS];

/** One foldable part of the bar: its step and its width unfolded and folded. */
export interface FoldPart {
  step: number;
  full: number;
  folded: number;
}

/** The bar's width when every part at `level` or below is folded; `fixed` holds the parts that never fold. */
export function barWidth(fixed: number, parts: readonly FoldPart[], level: number): number {
  return parts.reduce((sum, part) => sum + (part.step <= level ? part.folded : part.full), fixed);
}

/**
 * The fewest steps folded for the bar to fit in `room`: 0 when it all fits, else the highest step that must fold.
 * Steps with no part present are skipped; when nothing fits, every present step folds.
 */
export function foldLevel(fixed: number, parts: readonly FoldPart[], room: number): number {
  const levels = [0, ...new Set(parts.map((part) => part.step))].sort((a, b) => a - b);
  for (const level of levels) {
    if (barWidth(fixed, parts, level) <= room) return level;
  }
  return levels[levels.length - 1];
}
