import { createRawSnippet } from 'svelte';
import { render } from 'svelte/server';
import { describe, expect, it } from 'vitest';
import Drawer from '../src/shell/Drawer.svelte';
import { chooseDrawerOpen, DRAWER_AUTO_OPEN_PX, DRAWER_TABS, drawerOpen } from '../src/shell/drawer';
import { createPrefs, type PrefStorage } from '../src/shell/prefs';

function memory(seed: Record<string, string> = {}): PrefStorage {
  const map = new Map(Object.entries(seed));
  return { getItem: (k) => map.get(k) ?? null, setItem: (k, v) => void map.set(k, v), removeItem: (k) => void map.delete(k) };
}

describe('the reference drawer', () => {
  it('opens by itself at 1,600 pixels and wider, and is ribbons below', () => {
    expect(DRAWER_AUTO_OPEN_PX).toBe(1600);
    for (const width of [640, 1280, 1440, 1599]) expect(drawerOpen('auto', width), String(width)).toBe(false);
    for (const width of [1600, 1920, 2560]) expect(drawerOpen('auto', width), String(width)).toBe(true);
  });

  it("keeps the player's own choice over the width", () => {
    for (const width of [640, 1280, 1600, 2560]) {
      expect(drawerOpen('open', width)).toBe(true);
      expect(drawerOpen('ribbons', width)).toBe(false);
    }
  });

  it('remembers the choice through the preferences, and starts on "auto"', () => {
    const storage = memory();
    const prefs = createPrefs(() => storage);
    expect(prefs.read('drawer')).toBe('auto');
    expect(prefs.read('drawerTab')).toBe('sheet');
    chooseDrawerOpen(prefs, false);
    expect(drawerOpen(prefs.read('drawer'), 2560)).toBe(false);
    chooseDrawerOpen(prefs, true);
    expect(drawerOpen(prefs.read('drawer'), 640)).toBe(true);
    expect(createPrefs(() => memory({ 'dnd-ai.drawer': 'sideways' })).read('drawer')).toBe('auto');
  });

  it('shows a ribbon per tab when folded and the tabs when open, its panes mounted either way', () => {
    const props = { tab: 'codex' as const, onselect: () => undefined, onopen: () => undefined, onfold: () => undefined };
    const folded = render(Drawer, { props: { ...props, open: false, children: paneSnippet } }).body;
    expect(folded.match(/class="ribbon[ "]/g)).toHaveLength(DRAWER_TABS.length);
    expect(folded).toContain('pane-marker');
    const open = render(Drawer, { props: { ...props, open: true, children: paneSnippet } }).body;
    expect(open).not.toMatch(/class="ribbon[ "]/);
    expect(open.match(/role="tab"/g)).toHaveLength(DRAWER_TABS.length);
    expect(open).toMatch(/aria-selected="true"[^>]*>\s*Codex/);
    expect(open).toContain('pane-marker');
  });
});

/** A stand-in pane, so the test can see the drawer's body is rendered. */
const paneSnippet = createRawSnippet(() => ({ render: () => '<p class="pane-marker"></p>' }));
