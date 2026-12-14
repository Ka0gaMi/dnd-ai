// Every panel that exists today is mounted somewhere in the desk: reachable by imports from App.svelte.
import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { render } from 'svelte/server';
import { describe, expect, it } from 'vitest';
import type { Snapshot } from '../src/lib/types';
import { closeCompanionSheet, companionSheet, openCompanionSheet } from '../src/lib/companionSheet.svelte';
import type { KeyTarget } from '../src/shell/dock';
import PartyRail, { openMember, railMembers } from '../src/shell/PartyRail.svelte';
import { tabForKey, type TabKey } from '../src/shell/Stage.svelte';
import TopBar from '../src/shell/TopBar.svelte';

const SRC = fileURLToPath(new URL('../src', import.meta.url));
const COMPONENTS = join(SRC, 'components');

/** Every .svelte file reachable from `entry` through its relative component imports. */
function reachable(entry: string): Set<string> {
  const seen = new Set<string>();
  const visit = (file: string): void => {
    if (seen.has(file)) return;
    seen.add(file);
    const source = readFileSync(file, 'utf8');
    for (const match of source.matchAll(/import\s+\w+(?:\s*,\s*\{[^}]*\})?\s+from\s+'(\.[^']+\.svelte)'/g)) {
      visit(resolve(dirname(file), match[1]));
    }
  };
  visit(entry);
  return seen;
}

describe('the desk hosts every panel', () => {
  const mounted = reachable(join(SRC, 'App.svelte'));

  it('mounts every component under src/components, directly or inside one the shell mounts', () => {
    const missing = readdirSync(COMPONENTS)
      .filter((file) => file.endsWith('.svelte'))
      .filter((file) => !mounted.has(join(COMPONENTS, file)));
    expect(missing).toEqual([]);
  });

  it('keeps each of the panels the October triptych and header showed', () => {
    const panels = [
      'Battle', 'CampaignPicker', 'CharacterSheet', 'Codex', 'CompanionSheet', 'Companions', 'DecisionDialog', 'DiceLog',
      'EncounterSummary', 'Glossary', 'Help', 'Journal', 'LevelUp', 'Library', 'Lightbox', 'NewStory', 'Now', 'Objectives',
      'PlayProfile', 'RegionMapPanel', 'RollPrompt', 'Settings', 'Story', 'WorldPanel', 'Entity', 'TownMap',
    ];
    for (const panel of panels) expect(mounted.has(join(COMPONENTS, `${panel}.svelte`)), panel).toBe(true);
  });
});

const snapshot = (extra: Partial<Snapshot> = {}): Snapshot =>
  ({
    campaign: { id: 1, name: 'The Ashen Road', story_shape: 'heroic', premise: null },
    session: { id: 1, number: 3, started_at: '2026-12-01T10:00:00.000Z' },
    current_scene: { id: 1, title: 'Smoke on the Mill Road', summary: null, location_name: 'Westmarch' },
    previous_scene: null,
    now: {
      year: 1031, month: 10, day: 14, hour: 9, minute: 0, month_name: 'Leaf-fall',
      date_text: '14 Leaf-fall 1031', time_of_day: 'mid-morning', season: 'autumn', weather: 'light rain',
    },
    pc: { id: 1, name: 'Sera', hp_current: 38, hp_max: 44, conditions: ['Poisoned'] },
    companions: [
      { id: 2, name: 'Borin', role: 'companion', class: 'Fighter', creature: null, level: 5, hp_current: 24, hp_max: 52, temp_hp: 0, ac: 18, status: 'active', conditions: null, inspiration: 0 },
    ],
    ...extra,
  }) as Snapshot;

describe('the top bar', () => {
  const bar = (snap: Snapshot | null, status: 'live' | 'connecting' | 'offline' = 'live'): string =>
    render(TopBar, { props: { snapshot: snap, status, error: null, onsettings: () => undefined, onswitch: () => undefined, onnew: () => undefined } }).body;

  it('shows the crest, the place, the scene, the date, the weather, the status and the gear', () => {
    const body = bar(snapshot());
    for (const text of ['Campaign menu', 'The Ashen Road', 'Westmarch', 'Smoke on the Mill Road', '14 Leaf-fall 1031', 'light rain', 'Live', 'Settings']) {
      expect(body, text).toContain(text);
    }
  });

  it('gives the status a word as well as its dot', () => {
    expect(bar(snapshot(), 'connecting')).toContain('aria-label="Connecting…"');
    expect(bar(snapshot(), 'offline')).toContain('aria-label="Reconnecting…"');
  });

  it('keeps the place when the scene has no title yet, and says so when there is neither', () => {
    expect(bar(snapshot({ current_scene: { id: 1, title: null, summary: null, location_name: 'Redham' } }))).toContain('Redham');
    expect(bar(snapshot({ current_scene: null }))).toContain('No scene yet');
  });
});

describe('the party rail', () => {
  it('lists the player character first, then each companion, with hit points and conditions', () => {
    const members = railMembers(snapshot().pc, snapshot().companions ?? []);
    expect(members.map((m) => [m.name, m.you, m.hp, m.max, m.conditions])).toEqual([
      ['Sera', true, 38, 44, ['Poisoned']],
      ['Borin', false, 24, 52, []],
    ]);
    const body = render(PartyRail, { props: { pc: snapshot().pc, companions: snapshot().companions ?? [], onselect: () => undefined } }).body;
    expect(body).toContain('Open the sheet of Sera');
    expect(body).toContain('Poisoned');
    expect(body).toContain('24 / 52');
  });

  it('is empty before there is a party', () => {
    expect(railMembers(null, [])).toEqual([]);
  });

  it("opens a companion's own sheet from its button, and the player character's in the drawer", () => {
    const [you, borin] = railMembers(snapshot().pc, snapshot().companions ?? []);
    let drawer = 0;
    const open = { own: () => void (drawer += 1), companion: openCompanionSheet };
    closeCompanionSheet();
    openMember(borin!, open);
    expect(companionSheet.id).toBe(2);
    expect(drawer).toBe(0);
    closeCompanionSheet();
    openMember(you!, open);
    expect(drawer).toBe(1);
    expect(companionSheet.id).toBeNull();
  });
});

describe('the stage tab keys', () => {
  const target = (tagName: string, editable = false): KeyTarget => ({
    tagName,
    isContentEditable: editable,
    hasAttribute: () => false,
    getAttribute: () => null,
  });
  const key = (extra: Partial<TabKey> = {}) => tabForKey({ key: '2', modified: false, repeat: false, target: target('BODY'), modalOpen: false, ...extra });

  it('picks a tab with 1 to 3 and nothing with another key', () => {
    expect(key({ key: '1' })).toBe('scene');
    expect(key()).toBe('map');
    expect(key({ key: '3' })).toBe('chronicle');
    expect(key({ key: '4' })).toBeNull();
    expect(key({ key: 'a' })).toBeNull();
  });

  it('does nothing behind an open modal dialog, from editable text, on repeat, from a form field or with a modifier', () => {
    expect(key({ modalOpen: true })).toBeNull();
    expect(key({ target: target('DIV', true) })).toBeNull();
    expect(key({ repeat: true })).toBeNull();
    expect(key({ target: target('INPUT') })).toBeNull();
    expect(key({ target: target('TEXTAREA') })).toBeNull();
    expect(key({ target: target('SELECT') })).toBeNull();
    expect(key({ modified: true })).toBeNull();
  });
});
