// The roll card and the decision card drawn through the one card frame: every phase keeps its content and its actions.
import { readFileSync } from 'node:fs';
import { render } from 'svelte/server';
import { describe, expect, it } from 'vitest';
import DecisionDialog, { answerDecision, answerEdited } from '../src/components/DecisionDialog.svelte';
import RollPrompt from '../src/components/RollPrompt.svelte';
import { ApiError } from '../src/lib/api';
import { buildDecisionEdit, DecisionStore, type DecisionResult, type PendingDecision } from '../src/lib/decisions.svelte';
import type { PowerReport } from '../src/lib/progression';
import { RollPromptStore } from '../src/lib/rollprompt.svelte';
import type { DcDisclosure } from '../src/lib/settings';
import type { PendingRoll, RollResult } from '../src/lib/types';

/** The markup of one slot of the frame. */
const slot = (body: string, name: string): string => {
  const at = body.indexOf(`data-slot="${name}"`);
  if (at < 0) return '';
  const close = { head: '</header>', what: '</p>', odds: '</dd>', actions: '</footer>', why: '</details>' }[name] ?? '</div>';
  return body.slice(at, body.indexOf(close, at));
};

const buttons = (html: string): string[] => [...html.matchAll(/<button[^>]*>([\s\S]*?)<\/button>/g)].map((m) => m[1]!.replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim());

describe('the roll card through the frame', () => {
  const asked = (extra: Partial<PendingRoll> = {}): PendingRoll => ({
    id: 1,
    campaign_id: 1,
    expr: '1d20+5',
    purpose: 'Stealth check',
    dc: 12,
    roll_type: 'check',
    advantage: 'none',
    created_at: new Date().toISOString(),
    resolved_at: null,
    ...extra,
  });

  const rolled = (total: number, natural: number | null = null): RollResult => ({
    id: 7,
    purpose: 'Stealth check',
    expr: '1d20+5',
    total,
    output: '',
    groups: [{ value: total - 5, dice: [{ value: total - 5, modifiers: [] }] }],
    natural_d20: natural,
    natural,
    dc: 12,
    outcome: total >= 12 ? 'success' : 'failure',
  });

  const shown = (prompt: RollPromptStore, extra: { cheat?: boolean; inspiration?: boolean; dcDisclosure?: DcDisclosure } = {}): string =>
    render(RollPrompt, { props: { prompt, cheat: false, timeoutS: 60, onresolved: () => undefined, ...extra } }).body;

  const store = (extra: Partial<PendingRoll> = {}): RollPromptStore => {
    const prompt = new RollPromptStore();
    prompt.add(asked(extra));
    return prompt;
  };

  it('asks: the head, the sentence, the dice in the odds and Roll first', () => {
    const body = shown(store());
    expect(body).toContain('<section class="prompt');
    expect(slot(body, 'head')).toContain('Time to roll');
    expect(slot(body, 'head')).toMatch(/\b(59|60)s</);
    expect(slot(body, 'what')).toContain('Stealth check');
    expect(slot(body, 'odds')).toContain('1d20+5');
    expect(buttons(slot(body, 'actions'))).toEqual(['Roll']);
    expect(slot(body, 'actions')).toContain('cf-enter');
    expect(slot(body, 'actions')).toMatch(/<div class="buttons[^"]*">\s*<button[^>]*class="go/);
  });

  it('offers Set result in cheat mode, and lists homebrew boosts in the body', () => {
    expect(buttons(slot(shown(store(), { cheat: true }), 'actions'))).toEqual(['Roll', 'Set result…']);
    const boosted = shown(store({ boosts_available: [{ id: 'homebrew:focus', name: 'Focus', describe: '+2 to the roll', uses_left: 1 }] } as Partial<PendingRoll>));
    expect(boosted).toContain('Available homebrew boosts');
    expect(boosted).toContain('1 left');
    expect(buttons(slot(boosted, 'actions'))).toEqual(['Roll']);
  });

  it('previews: the dice in the body, not sent yet, and Accept, the reroll and Change as the three actions', () => {
    const prompt = store();
    prompt.showPreview(rolled(25, 20));
    const body = shown(prompt, { cheat: true, inspiration: true });
    expect(body).toContain('Natural 20');
    expect(body).toContain('not sent yet');
    expect(body).toMatch(/class="total[^"]*">25</);
    expect(slot(body, 'head')).toMatch(/\b(59|60)s</);
    expect(buttons(slot(body, 'actions'))).toEqual(['Accept', 'Reroll with Heroic Inspiration ★', 'Change']);
    expect(buttons(slot(shown(prompt), 'actions'))).toEqual(['Accept']);
  });

  it('edits: the dice boxes in the body, tied to Accept and Cancel in the actions', () => {
    const prompt = store();
    prompt.editResult();
    const body = shown(prompt, { cheat: true });
    const form = /<form id="([^"]+)" class="edit/.exec(body);
    expect(form).not.toBeNull();
    expect(body).toContain('aria-label="d20"');
    expect(body).toContain('= ?');
    const actions = slot(body, 'actions');
    expect(buttons(actions)).toEqual(['Accept', 'Cancel']);
    expect(actions).toContain(`form="${form![1]}"`);
    expect(actions).toMatch(/type="submit"[^>]*class="go/);
    expect(actions).not.toContain('class="buttons');
  });

  it('shows the result with no actions once it is resolved', () => {
    const prompt = store();
    prompt.showResult(rolled(17));
    const body = shown(prompt);
    expect(body).toMatch(/class="total[^"]*">17</);
    expect(body).toContain('Success');
    expect(slot(body, 'actions')).toBe('');
    expect(body).not.toContain('role="timer"');
  });

  it('says so when the roll was resolved elsewhere, and shows an error on the card', () => {
    const elsewhere = store();
    elsewhere.resolvedElsewhere();
    const body = shown(elsewhere);
    expect(body).toContain('Rolled without you.');
    expect(slot(body, 'actions')).toBe('');

    const failed = store();
    failed.fail('offline');
    const broken = shown(failed);
    expect(broken).toMatch(/<p class="chip bad[^"]*">offline</);
    expect(buttons(slot(broken, 'actions'))).toEqual(['Roll']);
  });

  it('shows the target number exactly when dc_disclosure shows it, as AC on an attack', () => {
    expect(slot(shown(store(), { dcDisclosure: 'shown' }), 'odds')).toContain('DC 12');
    expect(shown(store(), { dcDisclosure: 'hidden' })).not.toContain('DC 12');
    expect(shown(store())).not.toContain('DC 12');
    expect(shown(store({ dc: null }), { dcDisclosure: 'shown' })).not.toContain('DC ');
    const attack = shown(store({ roll_type: 'attack', purpose: 'Attack: Greatsword' }), { dcDisclosure: 'shown' });
    expect(slot(attack, 'odds')).toContain('AC 12');
    expect(shown(store({ roll_type: 'attack' }), { dcDisclosure: 'hidden' })).not.toContain('AC 12');
  });

  it('keeps the dice notes behind the Why disclosure, and leaves it out when there are none', () => {
    const noted = shown(store({ dice_notes: ['2d10 at level 6'] }));
    expect(slot(noted, 'why')).toContain('2d10 at level 6');
    expect(shown(store())).not.toContain('data-slot="why"');
  });

  it('never offers more than three actions in any phase', () => {
    const prompt = store();
    const phases: Array<() => void> = [() => undefined, () => prompt.showPreview(rolled(25, 20)), () => prompt.editResult(), () => prompt.showResult(rolled(17))];
    for (const step of phases) {
      step();
      expect(buttons(slot(shown(prompt, { cheat: true, inspiration: true }), 'actions')).length).toBeLessThanOrEqual(3);
    }
  });
});

describe('the decision card through the frame', () => {
  const report: PowerReport = { budget_used: 0.5, budget_allowed: 1, items: [], verdict: 'within', text: 'Power budget: 0.5 of 1.' };

  const asked = (): PendingDecision => ({
    id: 4,
    campaign_id: 1,
    kind: 'homebrew_feature',
    payload: { name: 'Trapwright', text: 'You rig a trap in a minute flat.', mechanics: { to_hit: 1 }, report, character_id: 4 },
    created_at: new Date().toISOString(),
    resolved_at: null,
  });

  const result = (decision: DecisionResult['decision']): DecisionResult => ({
    decision,
    summary: `Player chose ${decision}.`,
    applied: decision !== 'reject',
    name: 'Trapwright',
    power_label: 'within',
  });

  const store = (): DecisionStore => {
    const decisions = new DecisionStore();
    decisions.add(asked());
    return decisions;
  };

  const shown = (decisions: DecisionStore): string =>
    render(DecisionDialog, { props: { decisions, timeoutS: 60, onresolved: () => undefined } }).body;

  /** Records what the card sent the server. */
  const recorder = () => {
    const calls: unknown[][] = [];
    const resolve = (async (...args: unknown[]) => {
      calls.push(args);
      return result(args[1] as DecisionResult['decision']);
    }) as never;
    return { calls, resolve };
  };

  it('asks: the title as its sentence, the proposal and its power report in the body, and Accept, Reject, Edit', () => {
    const body = shown(store());
    expect(body).toContain('<section class="decision');
    expect(slot(body, 'head')).toContain('Decision');
    expect(slot(body, 'head')).toMatch(/\b(59|60)s</);
    expect(slot(body, 'what')).toContain('Proposed for you: Trapwright');
    expect(body).toContain('You rig a trap in a minute flat.');
    expect(body).toContain('Power budget');
    expect(buttons(slot(body, 'actions'))).toEqual(['Accept', 'Reject', 'Edit']);
    // Enter answers rolls only (owner, 2026-12-14): a decision is answered by a click or a focused button.
    expect(slot(body, 'actions')).not.toContain('cf-enter');
    expect(slot(body, 'actions')).toMatch(/<div class="buttons[^"]*">\s*<button[^>]*class="go/);
  });

  it('wires Accept, Reject and Edit to what they called before', () => {
    const source = readFileSync(new URL('../src/components/DecisionDialog.svelte', import.meta.url), 'utf8');
    expect(source).toMatch(/class="go"[^\n]*onclick=\{\(\) => answer\('accept'\)\}>\{words\.accept\}/);
    expect(source).toMatch(/onclick=\{\(\) => answer\('reject'\)\}>\{words\.reject\}/);
    expect(source).toMatch(/onclick=\{\(\) => decisions\.startEdit\(\)\}>\{words\.edit\}/);
    expect(source).toMatch(/onsubmit=\{\(event\) => \{\s*event\.preventDefault\(\);\s*acceptEdited\(\);/);
  });

  it('accepts and rejects through the server, and asks for a fresh snapshot', async () => {
    for (const choice of ['accept', 'reject'] as const) {
      const decisions = store();
      const { calls, resolve } = recorder();
      let refreshed = 0;
      await answerDecision(decisions, choice, () => (refreshed += 1), resolve);
      expect(calls).toEqual([[4, choice]]);
      expect(decisions.phase).toBe('answered');
      expect(decisions.note).toBe(`Player chose ${choice}.`);
      expect(refreshed).toBe(1);
    }
  });

  it('sends the edited numbers, priced again by the server', async () => {
    const decisions = store();
    decisions.startEdit();
    const editing = shown(decisions);
    const form = /<form id="([^"]+)" class="edit/.exec(editing);
    expect(form).not.toBeNull();
    expect(buttons(slot(editing, 'actions'))).toEqual(['Accept edited', 'Cancel']);
    expect(slot(editing, 'actions')).toContain(`form="${form![1]}"`);

    const key = Object.keys(decisions.edit)[0]!;
    decisions.edit[key] = '2';
    const { calls, resolve } = recorder();
    await answerEdited(decisions, () => undefined, resolve);
    const expected = buildDecisionEdit(asked(), { [key]: '2' });
    expect('edits' in expected).toBe(true);
    expect(calls).toEqual([[4, 'edit', (expected as { edits: unknown }).edits]]);
    expect(decisions.phase).toBe('answered');
  });

  it('marks a card answered elsewhere, keeps a failed one up, and sends nothing while busy', async () => {
    const elsewhere = store();
    await answerDecision(elsewhere, 'accept', () => undefined, (async () => {
      throw new ApiError('already', 409);
    }) as never);
    expect(elsewhere.note).toBe('Already answered.');
    expect(buttons(slot(shown(elsewhere), 'actions'))).toEqual(['Close']);

    const failed = store();
    await answerDecision(failed, 'reject', () => undefined, (async () => {
      throw new Error('offline');
    }) as never);
    expect(failed.phase).toBe('asking');
    expect(failed.error).toBe('offline');

    const busy = store();
    busy.start();
    const { calls, resolve } = recorder();
    await answerDecision(busy, 'accept', () => undefined, resolve);
    expect(calls).toEqual([]);
  });

  it('keeps its timeout note and stops its clock when the game moves on', () => {
    const decisions = store();
    decisions.markTimedOut();
    const body = shown(decisions);
    expect(body).toContain('The game stopped waiting and moved on. Your answer still counts.');
    expect(body).not.toContain('role="timer"');
    expect(buttons(slot(body, 'actions'))).toEqual(['Accept', 'Reject', 'Edit']);
  });
});
