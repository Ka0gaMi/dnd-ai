// The three dialogs the window opens over everything: the gallery mounts one of each, as the app does, and opens them on request.
import { openCompanionSheet } from '../lib/companionSheet.svelte';
import { applyAnswer } from '../lib/levelup.svelte';
import { open as openLightbox } from '../lib/lightbox.svelte';

/** Whose level-up the gallery's one LevelUp reads, and a bump that makes it fetch again. */
export const overlays = $state<{ levelUpFor: number | null; levelUpVersion: number }>({ levelUpFor: null, levelUpVersion: 0 });

export type OverlayKind = 'levelUp' | 'companion' | 'lightbox';

export interface OverlayRequest {
  kind: OverlayKind;
  /** The character the level-up or the companion sheet is for. */
  characterId?: number;
  /** The lightbox's picture and caption. */
  src?: string;
  caption?: string;
}

/** Opens one dialog; a level-up forgets the one it showed last, so the same window may open again. */
export function openOverlay(request: OverlayRequest): void {
  if (request.kind === 'levelUp') {
    applyAnswer(null);
    overlays.levelUpFor = request.characterId ?? null;
    overlays.levelUpVersion += 1;
  } else if (request.kind === 'companion') {
    openCompanionSheet(request.characterId ?? 0);
  } else if (request.src) {
    openLightbox(request.src, request.caption ?? '');
  }
}
