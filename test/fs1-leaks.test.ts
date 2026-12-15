// FS1 leaks: an unidentified item's +N on the player's roll card, the AC a card is rolled against, a
// monster's hit points in a feature's log line, roll purposes that name a DC, a second drop-to-zero hook,
// the outcome a hidden-DC preview must not tell, and the playtest leak scan's DC and dm_note extractors.
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Client, InMemoryTransport } from '@modelcontextprotocol/client';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import WebSocket from 'ws';
import { writeReport } from '../scripts/playtest/report.mjs';
import { addCombatant, applyEffect, attack, startEncounter, useAction } from '../src/combat/engine.js';
import type { BattleMap } from '../src/combat/map.js';
import { getCombatant, listCombatants, type Combatant } from '../src/combat/state.js';
import { bus, type GameEvent } from '../src/core/bus.js';
import { createCampaign, rollAndRecord } from '../src/core/campaign.js';
import { addItem, createCharacter, grantFeature, grantInspiration } from '../src/core/character.js';
import { createPendingRoll, type PendingRollRow } from '../src/core/rolls.js';
import { addJournalEntry } from '../src/core/story.js';
import { updateSettings } from '../src/core/settings.js';
import { openDb, type Db } from '../src/db/connection.js';
import { createGameServer } from '../src/mcp/server.js';
import { findClass, findSpecies, skillChoiceGroups, spellsForClass } from '../src/srd/lookup.js';
import { HOST, startHttpServer } from '../src/transport/http.js';

let db: Db;
let base: string;
let wsUrl: string;
let stop: () => Promise<void>;
const realRandom = Math.random;

beforeAll(async () => {
  db = openDb(':memory:');
  const started = await startHttpServer(db, { port: 0, secret: 'fs1leaks0123456789abcdef01234567' });
  base = `http://${HOST}:${started.port}`;
  wsUrl = `ws://${HOST}:${started.port}/ws`;
  stop = started.close;
});

afterAll(async () => {
  await stop();
});

beforeEach(() => {
  Math.random = () => 0.5;
});

afterEach(() => {
  Math.random = realRandom;
});

/** One thing the player's window read, as text. */
interface Seen {
  surface: string;
  text: string;
  json: unknown;
}

async function call(method: string, url: string, body?: unknown): Promise<Seen & { status: number }> {
  const res = await fetch(`${base}${url}`, {
    method,
    ...(body === undefined ? {} : { headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }),
  });
  const text = await res.text();
  let json: unknown = null;
  try {
    json = JSON.parse(text);
  } catch {
    json = null;
  }
  return { surface: `${method} ${url}`, status: res.status, text, json };
}

/**
 * The player's socket: everything it is sent from the subscription on, the snapshot first. Closing it
 * subscribes again and waits for that snapshot, so every event sent before it has arrived.
 */
async function playerSocket(campaignId: number): Promise<{ seen: Seen[]; close: () => Promise<void> }> {
  const seen: Seen[] = [];
  const socket = new WebSocket(wsUrl);
  let snapshotArrived: () => void = () => undefined;
  const subscribe = (): Promise<void> =>
    new Promise<void>((resolve) => {
      snapshotArrived = resolve;
      socket.send(JSON.stringify({ type: 'subscribe', campaignId }));
    });
  socket.on('message', (raw) => {
    const text = String(raw);
    const message = JSON.parse(text) as { type: string };
    seen.push({ surface: `ws ${message.type}`, text, json: message });
    if (message.type === 'snapshot') snapshotArrived();
  });
  await new Promise<void>((resolve, reject) => {
    socket.once('error', reject);
    socket.once('open', () => resolve());
  });
  await subscribe();
  return {
    seen,
    close: async () => {
      await subscribe();
      socket.close();
    },
  };
}

const BORG = {
  name: 'Borg',
  species: 'Dwarf',
  class: 'Fighter',
  background: 'Soldier',
  ability_method: 'standard_array' as const,
  abilities: { str: 15, dex: 10, con: 14, int: 8, wis: 12, cha: 13 },
  ability_bonuses: { str: 2, con: 1 },
  skill_choices: ['athletics', 'perception'],
};

/** A sandbox where the player rolls nothing until a test says so, so the fight opens at test speed. */
function campaign(name: string): { campaignId: number; pcId: number } {
  const campaignId = createCampaign(db, { name, story_shape: 'sandbox', settings: { player_rolls: 'none' } }).campaign_id;
  const pcId = createCharacter(db, { campaign_id: campaignId, ...BORG }).character!.id;
  return { campaignId, pcId };
}

/** A goblin beside Borg on an open field, with hit points to spare, and Borg's turn. */
async function goblinBeside(campaignId: number): Promise<{ pc: Combatant; goblin: Combatant; encounterId: number }> {
  const encounterId = (
    await startEncounter(db, { campaign_id: campaignId, seed: 7, terrain: 'road', size: 'small', enemies: [{ creature: 'Goblin Warrior' }] })
  ).encounter_id;
  const map: BattleMap = { w: 20, h: 10, rows: Array.from({ length: 10 }, () => '.'.repeat(20)), features: [] };
  db.prepare('UPDATE encounter SET map_json = ? WHERE id = ?').run(JSON.stringify(map), encounterId);
  const pc = listCombatants(db, encounterId).find((c) => c.kind === 'pc')!;
  const goblin = listCombatants(db, encounterId).find((c) => c.team === 'enemy')!;
  db.prepare('UPDATE combatant SET x = 5, y = 5, action_used = 0, reaction_used = 0 WHERE id = ?').run(pc.id);
  db.prepare('UPDATE combatant SET x = 6, y = 5, hp_max = 200, hp_current = 200, reaction_used = 0 WHERE id = ?').run(goblin.id);
  const order = listCombatants(db, encounterId).findIndex((c) => c.id === pc.id);
  db.prepare('UPDATE encounter SET turn_index = ? WHERE id = ?').run(order, encounterId);
  return { pc: getCombatant(db, encounterId, pc.id), goblin: getCombatant(db, encounterId, goblin.id), encounterId };
}

type Answer = 'cheat' | 'inspire' | 'plain';

/**
 * Clicks every card the player is pushed, the way the window does: reads the open cards, previews when
 * the table lets it, then accepts (cheat mode setting the dice it was shown) or spends Heroic Inspiration.
 */
function answerCards(campaignId: number, answer: Answer): { seen: Seen[]; cards: PendingRollRow[]; stop: () => void } {
  const seen: Seen[] = [];
  const cards: PendingRollRow[] = [];
  const handled = new Set<number>();
  const unsubscribe = bus.subscribe((event: GameEvent) => {
    if (event.campaign_id !== campaignId || event.kind !== 'pending_roll') return;
    seen.push({ surface: 'bus pending_roll', text: JSON.stringify(event), json: event });
    const row = event.payload as PendingRollRow;
    if (handled.has(row.id)) return;
    handled.add(row.id);
    cards.push(row);
    void (async () => {
      seen.push(await call('GET', `/api/campaigns/${campaignId}/pending-rolls`));
      const d20 = /^1?d20/.test(row.expr) && row.roll_type !== 'damage';
      if (answer === 'cheat' || (answer === 'inspire' && d20)) {
        const preview = await call('POST', `/api/rolls/${row.id}/preview`);
        seen.push(preview, await call('GET', `/api/campaigns/${campaignId}/pending-rolls`));
        if (answer === 'inspire') {
          seen.push(await call('POST', `/api/rolls/${row.id}/inspire`));
          return;
        }
        // Cheat mode's editor: the dice the preview showed, one box per die of the card's own expression.
        const groups = (preview.json as { groups: Array<{ dice?: Array<{ value: number; modifiers: string[] }> }> }).groups;
        const dice = groups.flatMap((group) =>
          (group.dice ?? []).filter((die) => !die.modifiers.some((m) => m.startsWith('drop'))).map((die) => die.value),
        );
        seen.push(await call('POST', `/api/rolls/${row.id}/resolve`, { override: { dice } }));
        return;
      }
      seen.push(await call('POST', `/api/rolls/${row.id}/resolve`));
    })();
  });
  return { seen, cards, stop: unsubscribe };
}

/** Every roll surface the player reads after the fact: the dice log, the fight log and a fresh snapshot. */
async function afterwards(campaignId: number): Promise<Seen[]> {
  const socket = await playerSocket(campaignId);
  await socket.close();
  return [
    await call('GET', `/api/campaigns/${campaignId}/rolls?limit=200`),
    await call('GET', `/api/campaigns/${campaignId}/combat-log`),
    ...socket.seen,
  ];
}

/**
 * The player's copy without the tokens' own AC: the window shows a foe's AC by its visibility dial, not
 * by dc_disclosure, so the battle state carries it by design and only a roll's surfaces are read here.
 */
function withoutTokenAc(seen: Seen[]): Seen[] {
  const strip = (value: unknown): void => {
    if (Array.isArray(value)) value.forEach(strip);
    else if (value && typeof value === 'object') {
      const object = value as Record<string, unknown>;
      // A battle-state token: it has a map marker and a hit point fraction beside its AC.
      if ('marker' in object && 'hp_fraction' in object) delete object.ac;
      Object.values(object).forEach(strip);
    }
  };
  return seen.map((one) => {
    if (one.json === null) return one;
    const json = structuredClone(one.json);
    strip(json);
    return { ...one, json, text: JSON.stringify(json) };
  });
}

const leaking = (seen: Seen[], pattern: RegExp): string[] =>
  seen.filter((one) => pattern.test(one.text)).map((one) => `${one.surface}: ${one.text.match(pattern)![0]}`);

const replyText = (result: unknown): string =>
  (result as { content: Array<{ text: string }> }).content.map((part) => part.text).join('\n');

/** The DM's own tools, for the homebrew path: what an invented item is given is what the DM wrote. */
async function dmClient(): Promise<Client> {
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: 'fs1-leaks', version: '0.0.0' });
  await Promise.all([createGameServer(db).connect(serverTransport), client.connect(clientTransport)]);
  return client;
}

// Borg swings +5 and deals +3 on his own; a +7 blade makes that +12 and +10, numbers no card may print.
const TRUE_NUMBERS = /1d20\+12\b|\]\+12\b|1d\d+\+10\b|\]\+10\b/;

describe('B1: an unidentified weapon on the player roll card', () => {
  for (const answer of ['cheat', 'inspire'] as const) {
    it(`masks its +N on every surface of the attack and damage cards (${answer})`, async () => {
      const { campaignId, pcId } = campaign(`B1 ${answer}`);
      addItem(db, { campaign_id: campaignId, name: 'Zqxfangq', magic: { rarity: 'rare', base: 'Longsword', bonus: 7 }, unidentified: true, equipped: true });
      const { pc, goblin } = await goblinBeside(campaignId);
      updateSettings(db, campaignId, { player_rolls: 'all', cheat_mode: answer === 'cheat' });
      if (answer === 'inspire') grantInspiration(db, { campaign_id: campaignId, character_id: pcId });
      const socket = await playerSocket(campaignId);
      const clicker = answerCards(campaignId, answer);
      let swing;
      try {
        swing = await attack(db, { campaign_id: campaignId, attacker_id: pc.id, target_id: goblin.id, action_name: 'Zqxfangq' });
      } finally {
        clicker.stop();
        await socket.close();
      }
      const seen = [...clicker.seen, ...socket.seen, ...(await afterwards(campaignId))];
      expect(clicker.cards.map((card) => card.roll_type)).toContain('attack');
      // The engine rolled the true expression: the DM's total is the d20 plus the whole +12.
      expect(swing.roll.total - (swing.roll.natural ?? 0)).toBe(12);
      expect(leaking(seen, TRUE_NUMBERS)).toEqual([]);
      // The card the player clicked says "+?" where the hidden +7 went.
      expect(clicker.cards.find((card) => card.roll_type === 'attack')!.expr).toBe('1d20+5 +?');
    });
  }

  it('masks a homebrew unidentified blade and an unidentified item clause bonus the DM invented', async () => {
    const { campaignId } = campaign('B1 homebrew');
    const client = await dmClient();
    try {
      for (const args of [
        { name: 'Zqxwyrmq', magic: { rarity: 'very_rare', base: 'Longsword', bonus: 3 } },
        {
          name: 'Zqxsignetq',
          magic: {
            rarity: 'rare',
            mechanics: { clauses: [{ when: 'roll', if: { kind: 'attack' }, do: [{ kind: 'bonus', to: 'attack', amount: 3 }] }] },
          },
        },
      ]) {
        const added = await client.callTool({
          name: 'inventory',
          arguments: { op: 'add', campaign_id: campaignId, unidentified: true, equipped: true, ...args },
        });
        expect((added as { isError?: boolean }).isError, replyText(added)).toBeFalsy();
      }
      const { pc, goblin } = await goblinBeside(campaignId);
      updateSettings(db, campaignId, { player_rolls: 'all', cheat_mode: true });
      const clicker = answerCards(campaignId, 'cheat');
      const swing = await client
        .callTool({ name: 'attack', arguments: { campaign_id: campaignId, attacker_id: pc.id, target_id: goblin.id, action_name: 'Zqxwyrmq' } })
        .finally(() => clicker.stop());
      const seen = [...clicker.seen, ...(await afterwards(campaignId))];
      expect((swing as { isError?: boolean }).isError, replyText(swing)).toBeFalsy();
      // +5 of Borg's own, +3 from the blade and +3 from the signet: the engine rolled +11, the player knows +5.
      const logged = db
        .prepare("SELECT payload_json, text FROM combat_log WHERE kind = 'attack' ORDER BY id DESC LIMIT 1")
        .get() as { payload_json: string; text: string };
      // The DM's own line names the signet's number, so the check on the player's copy below bites.
      expect(logged.text).toMatch(/\+3 to attack/);
      const roll = (JSON.parse(logged.payload_json) as { roll: { total: number; natural: number } }).roll;
      expect(roll.total - roll.natural).toBe(11);
      expect(clicker.cards.find((card) => card.roll_type === 'attack')!.expr).toBe('1d20+5 +?');
      expect(leaking(seen, /1d20\+(11|8)\b|\]\+(11|8)\b|1d\d+\+6\b|\]\+6\b|\+3 to attack/)).toEqual([]);
      expect(leaking(seen, /zqxwyrmq|zqxsignetq/i)).toEqual([]);
    } finally {
      await client.close();
    }
  });
});

describe('B2: an unidentified item save bonus', () => {
  it('is masked on the save card the player clicks and on their sheet (homebrew item)', async () => {
    const { campaignId, pcId } = campaign('B2');
    const client = await dmClient();
    try {
      const added = await client.callTool({
        name: 'inventory',
        arguments: {
          op: 'add',
          campaign_id: campaignId,
          name: 'Zqxmantleq',
          unidentified: true,
          equipped: true,
          magic: {
            rarity: 'rare',
            mechanics: { ac_bonus: 1, clauses: [{ when: 'roll', if: { kind: 'save' }, do: [{ kind: 'bonus', to: 'save', amount: 7 }] }] },
          },
        },
      });
      expect((added as { isError?: boolean }).isError, replyText(added)).toBeFalsy();
      const { pc, goblin } = await goblinBeside(campaignId);
      updateSettings(db, campaignId, { player_rolls: 'd20_only', cheat_mode: true });
      const clicker = answerCards(campaignId, 'cheat');
      const blast = await client
        .callTool({
          name: 'use_action',
          arguments: {
            campaign_id: campaignId,
            actor_id: goblin.id,
            action_name: 'Scorching Blast',
            target_id: pc.id,
            damage_expr: '2d6',
            damage_type: 'fire',
            save_ability: 'wis',
            save_dc: 12,
            half_on_save: true,
            out_of_turn: true,
            reason: 'a reaction the fiction called for',
          },
        })
        .finally(() => clicker.stop());
      expect((blast as { isError?: boolean }).isError, replyText(blast)).toBeFalsy();
      const sheet = await call('GET', `/api/characters/${pcId}/sheet`);
      const seen = [...clicker.seen, sheet, ...(await afterwards(campaignId))];
      const card = clicker.cards.find((one) => one.roll_type === 'save')!;
      // Borg's WIS save is +1; the mantle's +7 makes it +8, which the player reads as "+1 +?".
      expect(card.expr).toBe('1d20+1 +?');
      const dmSave = db.prepare("SELECT payload_json FROM combat_log WHERE kind = 'save' ORDER BY id DESC LIMIT 1").get() as {
        payload_json: string;
      };
      expect(dmSave.payload_json).toMatch(/"bonus":8\b.*\+7 to save/);
      // The fight log's save line too: its bonus without the mantle's +7, and its note without the number.
      expect(leaking(seen, /1d20\+8\b|\]\+8\b|\+7 to sav|"bonus":8\b/i)).toEqual([]);
      expect(leaking([sheet], /zqxmantleq|save[^"]*\+7/i)).toEqual([]);
    } finally {
      await client.close();
    }
  });
});

describe('B3a: the target AC on the player attack card', () => {
  it('is on no surface of the roll while dc_disclosure is hidden', async () => {
    const { campaignId } = campaign('B3a');
    const { pc, goblin } = await goblinBeside(campaignId);
    // An AC longer than any run of digits a timestamp or an id carries, so any trace of it is the leak.
    db.prepare('UPDATE combatant SET ac = 73177 WHERE id = ?').run(goblin.id);
    updateSettings(db, campaignId, { player_rolls: 'all', cheat_mode: true });
    const socket = await playerSocket(campaignId);
    const clicker = answerCards(campaignId, 'cheat');
    try {
      await attack(db, { campaign_id: campaignId, attacker_id: pc.id, target_id: goblin.id, action_name: 'Greatsword' });
    } finally {
      clicker.stop();
      await socket.close();
    }
    const seen = [...clicker.seen, ...socket.seen, ...(await afterwards(campaignId))];
    expect(clicker.cards.map((card) => card.roll_type)).toEqual(['attack']);
    expect(leaking(withoutTokenAc(seen), /73177/)).toEqual([]);
  });
});

describe('B3b: a monster hit points in a feature fight-log line', () => {
  it('Sneak Attack and Hunter-style riders print no foe hit points in the player copy', async () => {
    const campaignId = createCampaign(db, { name: 'B3b', story_shape: 'sandbox', settings: { player_rolls: 'none' } }).campaign_id;
    createCharacter(db, {
      campaign_id: campaignId,
      name: 'Vex',
      species: 'Human',
      class: 'Rogue',
      background: 'Criminal',
      ability_method: 'standard_array',
      abilities: { str: 10, dex: 15, con: 14, int: 12, wis: 13, cha: 8 },
      ability_bonuses: { dex: 2, con: 1 },
      skill_choices: skillPicks('Rogue'),
    });
    const { pc, goblin } = await goblinBeside(campaignId);
    const socket = await playerSocket(campaignId);
    try {
      await attack(db, {
        campaign_id: campaignId,
        attacker_id: pc.id,
        target_id: goblin.id,
        action_name: 'Dagger',
        advantage: 'advantage',
        roll: { total: 30, natural: 15 },
      });
    } finally {
      await socket.close();
    }
    const seen = [...socket.seen, ...(await afterwards(campaignId))];
    const log = (seen.find((one) => one.surface.endsWith('/combat-log'))!.json as Array<{ kind: string; text: string }>);
    expect(log.some((entry) => entry.kind === 'feature_damage' || /Sneak Attack/.test(entry.text))).toBe(true);
    expect(leaking(seen, /\d+\/200 HP|\b200\b HP/)).toEqual([]);
  });
});

describe('B4: a roll purpose that names its DC', () => {
  it('is cut from the roll event the player reads while DCs are hidden, and kept when they are shown', async () => {
    const { campaignId } = campaign('B4');
    const socket = await playerSocket(campaignId);
    try {
      rollAndRecord(db, { campaign_id: campaignId, expr: '1d20+3', purpose: 'Climb the bell tower (DC 4817)', dc: 4817 });
      rollAndRecord(db, { campaign_id: campaignId, expr: '1d20+3', purpose: 'Leap the gap, needs 4818', dc: 4818 });
    } finally {
      await socket.close();
    }
    const seen = [...socket.seen, ...(await afterwards(campaignId))];
    expect(leaking(seen, /481[78]/)).toEqual([]);

    updateSettings(db, campaignId, { dc_disclosure: 'shown' });
    const shown = await playerSocket(campaignId);
    try {
      rollAndRecord(db, { campaign_id: campaignId, expr: '1d20+3', purpose: 'Swim the moat (DC 4819)', dc: 4819 });
    } finally {
      await shown.close();
    }
    expect(leaking(shown.seen, /4819/).length).toBeGreaterThan(0);
  });
});

/** The first legal pick of every skill group a Human of this class is asked for. */
function skillPicks(cls: string): string[] {
  const picks: string[] = [];
  for (const group of skillChoiceGroups(findClass(cls), findSpecies('Human'))) {
    picks.push(...group.from.filter((option) => !picks.includes(option)).slice(0, group.choose));
  }
  return picks;
}

describe('B5: a creature already at 0 hit points', () => {
  /** Borg at 0 HP with a Fiend warlock on the goblin's side standing 10 ft off. */
  async function downedBorgBesideMord(failures: number): Promise<{ campaignId: number; pc: Combatant; goblin: Combatant; mord: () => Combatant }> {
    const { campaignId, pcId } = campaign(`B5 ${failures}`);
    const mordId = createCharacter(db, {
      campaign_id: campaignId,
      name: 'Mord',
      species: 'Human',
      class: 'Warlock',
      background: 'Acolyte',
      ability_method: 'standard_array',
      abilities: { str: 8, dex: 14, con: 13, int: 10, wis: 12, cha: 15 },
      ability_bonuses: { cha: 2, wis: 1 },
      skill_choices: skillPicks('Warlock'),
      cantrips: spellsForClass(findClass('Warlock').index, 0).slice(0, 2),
      spells: spellsForClass(findClass('Warlock').index, 1).slice(0, 2),
      is_pc: false,
      role: 'npc',
    }).character!.id;
    grantFeature(db, {
      campaign_id: campaignId,
      character_id: mordId,
      name: "Dark One's Blessing",
      text: 'Dropping an enemy to 0 HP pays temporary hit points.',
      source: 'homebrew',
    });
    const { pc, goblin, encounterId } = await goblinBeside(campaignId);
    await addCombatant(db, { campaign_id: campaignId, character_id: mordId, team: 'enemy' });
    const mordRow = listCombatants(db, encounterId).find((c) => c.character_id === mordId)!;
    db.prepare('UPDATE combatant SET x = 7, y = 5, temp_hp = 0 WHERE id = ?').run(mordRow.id);
    db.prepare('UPDATE character SET temp_hp = 0 WHERE id = ?').run(mordId);
    db.prepare("UPDATE character SET hp_current = 0, conditions_json = '[\"unconscious\",\"prone\"]', death_saves_json = ? WHERE id = ?").run(
      JSON.stringify({ successes: 0, failures }),
      pcId,
    );
    db.prepare("UPDATE combatant SET hp_current = 0, conditions_json = '[\"unconscious\",\"prone\"]', death_saves_json = ? WHERE id = ?").run(
      JSON.stringify({ successes: 0, failures }),
      pc.id,
    );
    const order = listCombatants(db, encounterId).findIndex((c) => c.id === goblin.id);
    db.prepare('UPDATE encounter SET turn_index = ? WHERE id = ?').run(order, encounterId);
    return { campaignId, pc, goblin, mord: () => getCombatant(db, encounterId, mordRow.id) };
  }

  it('pays no Dark One\'s Blessing when a downed character is hurt again', async () => {
    const { campaignId, pc, goblin, mord } = await downedBorgBesideMord(0);
    await useAction(db, {
      campaign_id: campaignId,
      actor_id: goblin.id,
      action_name: 'Scorching Blast',
      target_id: pc.id,
      damage_expr: '1d4',
      damage_type: 'fire',
      save_ability: 'dex',
      save_dc: 12,
    });
    expect(mord().temp_hp).toBe(0);
  });

  it('pays no Dark One\'s Blessing when a downed character dies of the next blow', async () => {
    const { campaignId, pc, goblin, mord } = await downedBorgBesideMord(2);
    const blow = await attack(db, {
      campaign_id: campaignId,
      attacker_id: goblin.id,
      target_id: pc.id,
      action_name: 'Scimitar',
      roll: { total: 30, natural: 15 },
    });
    expect(blow.log.some((entry: { kind: string }) => entry.kind === 'kill')).toBe(true);
    expect(mord().temp_hp).toBe(0);
  });
});

describe('B7: a previewed roll while the number is hidden', () => {
  /** A Perception card against DC 2 (so any roll succeeds), with Borg holding Heroic Inspiration. */
  async function previewed(settings: { cheat_mode: boolean; dc_disclosure: 'hidden' | 'shown' }) {
    const { campaignId, pcId } = campaign(`B7 ${JSON.stringify(settings)}`);
    updateSettings(db, campaignId, settings);
    grantInspiration(db, { campaign_id: campaignId, character_id: pcId });
    const card = createPendingRoll(db, { campaign_id: campaignId, expr: '1d20+3', purpose: 'Perception check', dc: 2, roll_type: 'check' });
    const reply = await call('POST', `/api/rolls/${card.id}/preview`);
    const open = await call('GET', `/api/campaigns/${campaignId}/pending-rolls`);
    const stored = JSON.parse((open.json as PendingRollRow[])[0]!.preview_json!) as { total: number; outcome: string | null };
    return { reply: reply.json as { total: number; outcome: string | null; groups: unknown[] }, stored };
  }

  it('shows the dice and the total but no outcome with Heroic Inspiration, cheat mode off and DCs hidden', async () => {
    const { reply, stored } = await previewed({ cheat_mode: false, dc_disclosure: 'hidden' });
    expect(reply.total).toBeGreaterThan(3);
    expect(reply.groups.length).toBeGreaterThan(0);
    expect(reply.outcome).toBeNull();
    expect(stored.outcome).toBeNull();
  });

  it('tells the outcome under cheat mode', async () => {
    const { reply, stored } = await previewed({ cheat_mode: true, dc_disclosure: 'hidden' });
    expect(reply.outcome).toBe('success');
    expect(stored.outcome).toBe('success');
  });

  it('tells the outcome when the table shows DCs', async () => {
    const { reply, stored } = await previewed({ cheat_mode: false, dc_disclosure: 'shown' });
    expect(reply.outcome).toBe('success');
    expect(stored.outcome).toBe('success');
  });
});

describe('B6: the playtest leak scan', () => {
  it('reads every DC field and the dm_note off a run, and catches a dm_note copied where the player reads it', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'dnd-fs1-scan-'));
    try {
      const file = join(dir, 'game.sqlite');
      const run = openDb(file);
      const id = createCampaign(run, { name: 'Scan', story_shape: 'sandbox', settings: { player_rolls: 'none' } }).campaign_id;
      createCharacter(run, { campaign_id: id, ...BORG });
      const encounterId = (
        await startEncounter(run, { campaign_id: id, seed: 7, terrain: 'road', size: 'small', enemies: [{ creature: 'Goblin Warrior' }] })
      ).encounter_id;
      const pc = listCombatants(run, encounterId).find((c) => c.kind === 'pc')!;
      const goblin = listCombatants(run, encounterId).find((c) => c.team === 'enemy')!;
      applyEffect(run, { campaign_id: id, target_id: goblin.id, name: 'Tolling daze', kind: 'buff', save_ability: 'wis', save_dc: 14, ends: 'save' });
      const order = listCombatants(run, encounterId).findIndex((c) => c.id === pc.id);
      run.prepare('UPDATE encounter SET turn_index = ? WHERE id = ?').run(order, encounterId);
      await useAction(run, { campaign_id: id, actor_id: pc.id, action_name: 'ready', trigger: 'the goblin moves', readied_action: 'Greatsword' });
      createPendingRoll(run, { campaign_id: id, expr: '1d20+3', purpose: 'Perception check', dc: 13, roll_type: 'check' });
      rollAndRecord(run, { campaign_id: id, expr: '1d20+1', purpose: 'Athletics check', dc: 12 });
      const note = (
        run.prepare("SELECT json_extract(payload_json, '$.dm_note') AS note FROM combat_log WHERE json_extract(payload_json, '$.dm_note') IS NOT NULL").get() as {
          note: string;
        }
      ).note;
      // The DM copies the exact call into the player's journal: the scan must find it there.
      addJournalEntry(run, { campaign_id: id, text: note });
      run.close();
      writeFileSync(join(dir, 'meta.json'), JSON.stringify({ campaign_id: id, db_path: file }));
      const { reportPath, leaks } = await writeReport(dir);
      const report = readFileSync(reportPath, 'utf8');
      for (const field of ['effect_save_dc', 'pending_roll_dc', 'roll_dc', 'dm_note']) {
        expect(report, field).toMatch(new RegExp(`\\| ${field} \\| [^|]+ \\| 1 \\|`));
        expect(report, field).not.toMatch(new RegExp(`\\| ${field} \\|[^\\n]*no extractor`));
      }
      expect(report).toMatch(/\| dm_note \| [^|]+ \| 1 \| 1 \| 0 \| 1 \|/);
      expect(report).toContain('- **dm_note**: ');
      expect(leaks).toBeGreaterThanOrEqual(1);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
