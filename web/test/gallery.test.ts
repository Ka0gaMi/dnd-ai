// The gallery at #/gallery: every component has its entries, the fixtures hold the stress cases, and requests never leave.
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { render } from 'svelte/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import Gallery from '../src/gallery/Gallery.svelte';
import { empty, EMPTY_ID, LONG_NAME, LONG_PLACE, stress, STRESS_ID } from '../src/gallery/fixtures/stress';
import { westmarch, WESTMARCH_ID } from '../src/gallery/fixtures/westmarch';
import { buildEntries, EXEMPTIONS, GROUPS } from '../src/gallery/registry';
import { answer, installStandIn } from '../src/gallery/standin';
import * as api from '../src/lib/api';
import { getTimeline } from '../src/lib/timeline';
import { getWorld } from '../src/lib/world';

const SRC = fileURLToPath(new URL('../src', import.meta.url));

/** Every component file the gallery owes an entry, as "components/Battle.svelte". */
const componentFiles = (): string[] =>
  ['components', 'shell'].flatMap((dir) =>
    readdirSync(join(SRC, dir))
      .filter((file) => file.endsWith('.svelte'))
      .map((file) => `${dir}/${file}`),
  );

describe('the gallery registry', () => {
  const entries = buildEntries('2026-12-14T12:00:00.000Z');
  const listed = [...entries.map((entry) => entry.file), ...EXEMPTIONS.map((exemption) => exemption.file)];

  it('lists every component under src/components and src/shell, once', () => {
    expect([...listed].sort()).toEqual(componentFiles().sort());
    expect(new Set(listed).size).toBe(listed.length);
  });

  it('gives every listed component a normal entry and at least one stress entry, in a known group', () => {
    for (const entry of entries) {
      expect(entry.normal.variant, entry.file).toBe('normal');
      expect(entry.stress.length, entry.file).toBeGreaterThan(0);
      expect(entry.stress.every((demo) => demo.variant !== 'normal'), entry.file).toBe(true);
      expect(GROUPS).toContain(entry.group);
    }
    for (const exemption of EXEMPTIONS) expect(exemption.reason.trim(), exemption.file).not.toBe('');
  });

  it('would fail a component added without an entry', () => {
    const files = [...componentFiles(), 'components/Unlisted.svelte'];
    expect(files.filter((file) => !listed.includes(file))).toEqual(['components/Unlisted.svelte']);
  });
});

describe('the gallery fixtures', () => {
  const FIXTURES = fileURLToPath(new URL('../src/gallery/fixtures', import.meta.url));

  it('are typed data with no cast to any or unknown', () => {
    for (const file of readdirSync(FIXTURES)) {
      const source = readFileSync(join(FIXTURES, file), 'utf8');
      expect(source, file).not.toMatch(/\bas\s+(any|unknown)\b|<any>|:\s*any\b/);
    }
  });

  it('seat the playtest party in Westmarch, with a fight, a roll and a decision waiting', () => {
    expect(westmarch.snapshot.pc?.name).toBe('Bram');
    expect(westmarch.snapshot.companions?.map((member) => member.name)).toEqual(['Sister Elowen']);
    expect(westmarch.codex.map((item) => item.kind)).toEqual(expect.arrayContaining(['place', 'npc', 'faction']));
    expect(westmarch.pendingRolls).toHaveLength(1);
    expect(westmarch.decisions).toHaveLength(1);
    expect(westmarch.battle.combatants.map((c) => c.name)).toEqual(expect.arrayContaining(['Goblin Boss', 'Wolf 1']));
  });

  it('push the stress set to what breaks layouts', () => {
    const snapshot = stress.snapshot;
    expect(LONG_NAME.length).toBeGreaterThanOrEqual(40);
    expect(snapshot.pc?.name).toBe(LONG_NAME);
    expect(LONG_PLACE.split(',').length).toBeGreaterThanOrEqual(3);
    expect(1 + (snapshot.companions?.length ?? 0)).toBe(6);
    expect(Math.max(...stress.battle.combatants.map((c) => c.conditions.length))).toBeGreaterThanOrEqual(12);
    expect(snapshot.pc?.conditions?.length).toBeGreaterThanOrEqual(12);
    expect(snapshot.pc?.hp_max).toBeGreaterThanOrEqual(1000);
    expect(stress.battle.combatants).toHaveLength(16);
    const roll = stress.pendingRolls[0]!;
    expect(roll.purpose.length).toBeGreaterThan(100);
    expect(roll.expr.split(/[+-]/).length).toBeGreaterThanOrEqual(6);
    const decision = stress.decisions[0]!;
    expect('report' in decision.payload && 'verdict' in decision.payload.report && decision.payload.report.verdict).toBe('over_budget');
    expect(snapshot.pc?.portrait_path).toBeNull();
  });

  it('keep an empty world for every empty state and the cut-off cases', () => {
    const snapshot = empty.snapshot;
    expect(snapshot.pc).toBeNull();
    expect(snapshot.current_scene).toBeNull();
    expect(snapshot.now).toBeUndefined();
    const lists = [
      empty.campaigns, empty.combatLog, empty.rolls, empty.pendingRolls, empty.decisions, empty.glossary, empty.rumours,
      empty.codex, empty.entities, empty.sheets, empty.battle.combatants, snapshot.open_quests, snapshot.companions ?? [],
      snapshot.journal ?? [], snapshot.story?.threads ?? [], snapshot.story?.recaps ?? [], empty.library.campaign,
    ];
    for (const list of lists) expect(list).toHaveLength(0);
  });

  it('never name the DM role, nor carry a secret field', () => {
    for (const world of [westmarch, stress, empty]) {
      const text = JSON.stringify(world);
      expect(text).not.toMatch(/\bDM\b/);
      expect(world.snapshot.story?.outline.secret_notes ?? null).toBeNull();
      expect(world.snapshot.story?.threads.some((thread) => thread.hidden) ?? false).toBe(false);
      expect(world.snapshot.story?.clues.some((clue) => clue.hidden) ?? false).toBe(false);
      expect(world.entities.some((entity) => 'hidden_notes' in entity)).toBe(false);
      expect(world.rumours.filter((rumour) => !rumour.resolved).some((rumour) => 'truth' in rumour)).toBe(false);
    }
  });
});

describe('the request stand-in', () => {
  const realFetch = globalThis.fetch;
  afterEach(() => {
    globalThis.fetch = realFetch;
  });

  /** Every request the window's components make, with fixture ids, so a new api call without an answer fails here. */
  const CALLS: Record<string, () => Promise<unknown>> = {
    getCampaigns: () => api.getCampaigns(true),
    getGlossary: () => api.getGlossary(WESTMARCH_ID),
    getRolls: () => api.getRolls(WESTMARCH_ID),
    getCombatLog: () => api.getCombatLog(WESTMARCH_ID),
    restoreCampaign: () => api.restoreCampaign(WESTMARCH_ID),
    deleteCampaign: () => api.deleteCampaign(WESTMARCH_ID),
    getRegion: () => api.getRegion(WESTMARCH_ID),
    postRegion: () => api.postRegion(WESTMARCH_ID, { mode: 'generate' }),
    getRegionMap: () => api.getRegionMap(STRESS_ID),
    getSettings: () => api.getSettings(WESTMARCH_ID),
    patchSettings: () => api.patchSettings(WESTMARCH_ID, { cheat_mode: true }),
    getPendingRolls: () => api.getPendingRolls(WESTMARCH_ID),
    previewRoll: () => api.previewRoll(westmarch.pendingRolls[0]!.id),
    resolveRoll: () => api.resolveRoll(stress.pendingRolls[0]!.id),
    boostRoll: () => api.boostRoll(stress.pendingRolls[0]!.id, 'b1'),
    inspireRoll: () => api.inspireRoll(westmarch.pendingRolls[0]!.id),
    getCompanionSheet: () => api.getCompanionSheet(westmarch.sheets[0]!.id!),
    setOverrides: () => api.setOverrides(westmarch.snapshot.pc!.id!, { ac: 19 }),
    undoCombat: () => api.undoCombat(WESTMARCH_ID),
    rewindCampaign: () => api.rewindCampaign(WESTMARCH_ID),
    getRumoursInScope: () => api.getRumoursInScope(WESTMARCH_ID, 'region'),
    getJournal: () => api.getJournal(WESTMARCH_ID),
    addJournalEntry: () => api.addJournalEntry(WESTMARCH_ID, 'A note.'),
    getCodex: () => api.getCodex(EMPTY_ID),
    getEntity: () => api.getEntity(WESTMARCH_ID, westmarch.pageEntityId),
    getEntityTree: () => api.getEntityTree(WESTMARCH_ID, westmarch.pageEntityId),
    getTownMap: () => api.getTownMap(STRESS_ID, 101),
    getBuildings: () => api.getBuildings(WESTMARCH_ID, 101),
    getLevelUp: () => api.getLevelUp(stress.levelUp.character_id),
    applyLevelUp: () => api.applyLevelUp(westmarch.levelUp.character_id, { choices: { hp: 'average' } }),
    getDecisions: () => api.getDecisions(WESTMARCH_ID),
    resolveDecision: () => api.resolveDecision(westmarch.decisions[0]!.id, 'accept'),
    getSpellDetails: () => api.getSpellDetails(['Bless', 'Fireball']),
    getLibrary: () => api.getLibrary(STRESS_ID),
    saveToLibrary: () => api.saveToLibrary(westmarch.library.campaign[0]!.id),
    getPlayProfile: () => api.getPlayProfile(WESTMARCH_ID, westmarch.snapshot.pc!.id),
    getTactics: () => api.getTactics(WESTMARCH_ID, 1, 3),
    getPortraitStatus: () => api.getPortraitStatus(),
    getCreaturePortrait: () => api.getCreaturePortrait(WESTMARCH_ID, 'Goblin').catch(() => 'no portrait'),
    uploadCharacterPortrait: () => api.uploadCharacterPortrait(1, new File(['x'], 'face.png', { type: 'image/png' })),
    uploadCreaturePortrait: () => api.uploadCreaturePortrait(WESTMARCH_ID, 'Goblin', new File(['x'], 'face.png', { type: 'image/png' })),
    getPresets: () => api.getPresets(),
    getCharacterOptions: () => api.getCharacterOptions({ class: 'Fighter' }, WESTMARCH_ID),
    createCampaign: () => api.createCampaign({ name: 'X', story_shape: 'sandbox' } as Parameters<typeof api.createCampaign>[0]),
    createCharacter: () => api.createCharacter(WESTMARCH_ID, {} as Parameters<typeof api.createCharacter>[1]),
    getWorld: () => getWorld(WESTMARCH_ID),
    getTimeline: () => getTimeline(WESTMARCH_ID, 101),
  };

  it('has a call for every request function the api module exports', () => {
    const exported = Object.entries(api)
      .filter(([, value]) => typeof value === 'function' && value !== api.ApiError)
      .map(([name]) => name);
    expect(exported.filter((name) => !(name in CALLS))).toEqual([]);
  });

  it('answers every one of them from fixtures and passes nothing to the network', async () => {
    const network = vi.fn(realFetch);
    globalThis.fetch = network;
    const restore = installStandIn(globalThis);
    const failed: string[] = [];
    for (const [name, call] of Object.entries(CALLS)) await call().catch(() => failed.push(name));
    expect(failed).toEqual([]);
    expect(network).not.toHaveBeenCalled();
    restore();
    expect(globalThis.fetch).toBe(network);
  });

  it('answers from the right world, and with the fixture itself', async () => {
    const restore = installStandIn(globalThis);
    expect(await api.getCodex(WESTMARCH_ID)).toEqual({ entities: westmarch.codex });
    expect(await api.getCodex(STRESS_ID)).toEqual({ entities: stress.codex });
    expect(await api.getRegionMap(EMPTY_ID)).toBeNull();
    expect(await api.getLevelUp(westmarch.levelUp.character_id)).toEqual(westmarch.levelUp);
    restore();
  });

  it('hands any other address to the real fetch, and puts it back on restore', async () => {
    const network = vi.fn(() => Promise.resolve(new Response('ok')));
    const scope = { fetch: network as typeof fetch };
    const restore = installStandIn(scope);
    expect(scope.fetch).not.toBe(network);
    await scope.fetch('/assets/font.woff2');
    expect(network).toHaveBeenCalledWith('/assets/font.woff2', undefined);
    await scope.fetch('/api/campaigns/9001/nowhere');
    expect(network).toHaveBeenCalledTimes(1);
    restore();
    expect(scope.fetch).toBe(network);
  });

  it('answers an unknown /api/ address with a 404, not the network', () => {
    expect(answer('GET', '/api/nowhere')?.status).toBe(404);
    expect(answer('GET', '/assets/x.js')).toBeNull();
  });
});

describe('the gallery page', () => {
  it('stands the fetch stand-in up as it mounts and restores fetch when it goes', () => {
    const original = globalThis.fetch;
    const assigned: Array<typeof fetch> = [];
    let current = original;
    Object.defineProperty(globalThis, 'fetch', {
      configurable: true,
      get: () => current,
      set: (next: typeof fetch) => {
        assigned.push(next);
        current = next;
      },
    });
    try {
      // On the server a component is destroyed as soon as it has rendered, so both ends run here.
      const { body } = render(Gallery, { props: { onleave: () => undefined } });
      expect(body).toContain('class="gallery');
      expect(assigned).toHaveLength(2);
      expect(assigned[0]).not.toBe(original);
      expect(assigned[1]).toBe(original);
      expect(globalThis.fetch).toBe(original);
    } finally {
      Object.defineProperty(globalThis, 'fetch', { configurable: true, writable: true, value: original });
    }
  });

  it('renders every entry on the server without throwing', () => {
    for (const entry of buildEntries('2026-12-14T12:00:00.000Z')) {
      for (const shown of [entry.normal, ...entry.stress]) {
        expect(() => render(shown.component, { props: shown.props }), `${entry.file} ${shown.variant}`).not.toThrow();
      }
    }
  });
});
