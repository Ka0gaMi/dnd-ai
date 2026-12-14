import { describe, expect, it } from 'vitest';
import { createPrefs, PREFIX, PREFS, type PrefStorage } from '../src/shell/prefs';

function memory(seed: Record<string, string> = {}): PrefStorage & { map: Map<string, string> } {
  const map = new Map(Object.entries(seed));
  return {
    map,
    getItem: (key) => map.get(key) ?? null,
    setItem: (key, value) => void map.set(key, value),
    removeItem: (key) => void map.delete(key),
  };
}

const throwing: PrefStorage = {
  getItem: () => {
    throw new Error('SecurityError');
  },
  setItem: () => {
    throw new Error('QuotaExceededError');
  },
  removeItem: () => {
    throw new Error('SecurityError');
  },
};

describe('preferences', () => {
  it('reads the October keys under their old names and values', () => {
    const store = memory({ 'dnd-ai.theme': 'dark', 'dnd-ai.campaign': '7', 'dnd-ai.drawer-tab': 'codex' });
    const prefs = createPrefs(() => store);
    expect(prefs.read('theme')).toBe('dark');
    expect(prefs.read('campaign')).toBe(7);
    expect(prefs.read('drawerTab')).toBe('codex');
  });

  it('writes them back under the same names and values', () => {
    const store = memory();
    const prefs = createPrefs(() => store);
    prefs.write('theme', 'light');
    prefs.write('campaign', 12);
    prefs.write('drawerTab', 'world');
    expect(Object.fromEntries(store.map)).toEqual({ 'dnd-ai.theme': 'light', 'dnd-ai.campaign': '12', 'dnd-ai.drawer-tab': 'world' });
    prefs.write('campaign', null);
    expect(store.map.has('dnd-ai.campaign')).toBe(false);
  });

  it('keeps the panel keys outside the prefix under their stored names', () => {
    const store = memory({ 'dndai.glossary.open': 'false', 'dndai.glossary.tab': 'srd', 'dndai.dice.expanded': 'true' });
    const prefs = createPrefs(() => store);
    expect(prefs.read('glossaryOpen')).toBe(false);
    expect(prefs.read('glossaryTab')).toBe('srd');
    expect(prefs.read('diceExpanded')).toBe(true);
    expect(prefs.read('fightExpanded')).toBe(false);
    prefs.write('rhythmDismissed', true);
    expect(store.map.get('dndai.picker.rhythm_dismissed')).toBe('true');
  });

  it('gives every new key the one prefix', () => {
    const legacy = ['rhythmDismissed', 'diceExpanded', 'fightExpanded', 'glossaryOpen', 'glossaryTab'];
    for (const [key, pref] of Object.entries(PREFS)) {
      if (!legacy.includes(key)) expect(pref.name.startsWith(PREFIX), key).toBe(true);
    }
  });

  it('falls back to the default for an unknown stored value', () => {
    const store = memory({ 'dnd-ai.theme': 'sepia', 'dnd-ai.campaign': 'abc', 'dnd-ai.drawer-tab': 'inventory', 'dndai.glossary.open': 'maybe' });
    const prefs = createPrefs(() => store);
    expect(prefs.read('theme')).toBe('system');
    expect(prefs.read('campaign')).toBeNull();
    expect(prefs.read('drawerTab')).toBe('sheet');
    expect(prefs.read('glossaryOpen')).toBe(true);
  });

  it('never throws when storage throws on read or write, or is missing', () => {
    const broken = createPrefs(() => throwing);
    expect(broken.read('theme')).toBe('system');
    expect(() => broken.write('theme', 'dark')).not.toThrow();
    expect(() => broken.write('campaign', null)).not.toThrow();
    const keyed = broken.keyed();
    expect(keyed?.getItem('story-fold:1:events')).toBeNull();
    expect(() => keyed?.setItem('story-fold:1:events', '{}')).not.toThrow();

    const unreachable = createPrefs(() => {
      throw new Error('SecurityError');
    });
    expect(unreachable.read('glossaryOpen')).toBe(true);
    expect(() => unreachable.write('glossaryOpen', false)).not.toThrow();
    expect(unreachable.keyed()).toBeNull();

    const none = createPrefs(() => null);
    expect(none.read('drawerTab')).toBe('sheet');
    expect(none.keyed()).toBeNull();
  });

  it('passes the story folds their raw per-campaign keys', () => {
    const store = memory();
    const keyed = createPrefs(() => store).keyed();
    keyed?.setItem('story-fold:3:canon', '{"open":true,"seen":2}');
    expect(store.map.get('story-fold:3:canon')).toBe('{"open":true,"seen":2}');
    expect(keyed?.getItem('story-fold:3:canon')).toBe('{"open":true,"seen":2}');
  });
});
