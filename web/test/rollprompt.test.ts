import { describe, expect, it } from 'vitest';
import { render } from 'svelte/server';
import RollPrompt from '../src/components/RollPrompt.svelte';
import {
  RollPromptStore,
  awaitingPlayer,
  editedTotal,
  expressionDice,
  keptDice,
  modifierBreakdown,
  modifierText,
  rollContext,
  rollLabel,
  secondsLeft,
  stepLabel,
} from '../src/lib/rollprompt.svelte';
import type { PendingRoll, RollResult } from '../src/lib/types';

const pending = (id = 1): PendingRoll => ({
  id,
  campaign_id: 1,
  expr: '1d20+5',
  purpose: 'Stealth check',
  dc: 12,
  roll_type: 'check',
  advantage: 'none',
  created_at: '2026-09-11T10:00:00.000Z',
  resolved_at: null,
});

const rolled = (total: number, natural: number | null = null): RollResult => ({
  id: 7,
  purpose: 'Stealth check',
  expr: '1d20+5',
  total,
  output: `1d20+5: [${total - 5}]+5 = ${total}`,
  groups: [{ value: total - 5, dice: [{ value: total - 5, modifiers: [] }] }],
  natural_d20: natural,
  natural,
  dc: 12,
  outcome: total >= 12 ? 'success' : 'failure',
});

describe('roll prompt', () => {
  it('queues what the DM is waiting on, newest last, without duplicates', () => {
    const prompt = new RollPromptStore();
    prompt.add(pending(1));
    prompt.add(pending(1));
    prompt.add(pending(2));
    prompt.setOpen([pending(2), pending(3), { ...pending(4), resolved_at: '2026-09-11T10:01:00.000Z' }]);
    expect(prompt.queue.map((row) => row.id)).toEqual([1, 2, 3]);
    expect(prompt.current?.id).toBe(1);
  });

  it('shows the cards in the order they were asked for, one at a time', () => {
    const prompt = new RollPromptStore();
    prompt.add(pending(7));
    prompt.setOpen([pending(5), pending(6)]);
    prompt.add(pending(2));
    expect(prompt.queue.map((row) => row.id)).toEqual([2, 5, 6, 7]);
    expect(prompt.current?.id).toBe(2);

    prompt.showResult(rolled(11));
    prompt.dismiss();
    expect(prompt.current?.id).toBe(5);
    expect(prompt.phase).toBe('waiting');
  });

  it("replaces the waiting card with the server's boosted roll", () => {
    const prompt = new RollPromptStore();
    prompt.add(pending());
    prompt.updateCurrent({
      ...pending(),
      expr: '1d20+7',
      advantage: 'advantage',
      boosts_available: [],
      boosts_chosen: ['homebrew:focus'],
    });
    expect(prompt.current).toMatchObject({
      expr: '1d20+7',
      advantage: 'advantage',
      boosts_chosen: ['homebrew:focus'],
    });

    prompt.updateCurrent({ ...pending(2), expr: '1d20+9' });
    expect(prompt.current?.expr).toBe('1d20+7');
  });

  it('clears the busy flag once a chosen boost has landed on the card', () => {
    const prompt = new RollPromptStore();
    prompt.add(pending());
    prompt.start();
    expect(prompt.busy).toBe(true);
    prompt.boosted({
      ...pending(),
      expr: '1d20+5',
      boosts_available: [],
      boosts_chosen: ['homebrew:focus'],
    });
    expect(prompt.busy).toBe(false);
    expect(prompt.current?.boosts_chosen).toEqual(['homebrew:focus']);
  });

  it('goes from the ask to the result and collapses into the ledger', () => {
    const prompt = new RollPromptStore();
    prompt.add(pending());
    expect(prompt.phase).toBe('waiting');
    prompt.start();
    expect(prompt.busy).toBe(true);
    prompt.showResult(rolled(17));
    expect(prompt.phase).toBe('resolved');
    expect(prompt.result?.total).toBe(17);
    expect(prompt.busy).toBe(false);

    prompt.dismiss();
    expect(prompt.current).toBeNull();
    expect(prompt.phase).toBe('waiting');
    expect(prompt.result).toBeNull();
  });

  it('shows the previewed dice in cheat mode and keeps them ready to edit', () => {
    const prompt = new RollPromptStore();
    prompt.add(pending());
    prompt.start();
    prompt.showPreview(rolled(25, 20));
    expect(prompt.phase).toBe('preview');
    expect(prompt.edit).toEqual(['20']);

    prompt.editResult();
    expect(prompt.phase).toBe('editing');
    prompt.showResult(rolled(30, 20));
    expect(prompt.phase).toBe('resolved');
    expect(prompt.result?.total).toBe(30);
  });

  it('takes a result set without rolling at all, one box per die', () => {
    const prompt = new RollPromptStore();
    prompt.add(pending());
    prompt.editResult();
    expect(prompt.phase).toBe('editing');
    expect(prompt.edit).toEqual(['']);
    expect(prompt.editableDice).toEqual([20]);
  });

  it('names the fight step the server tagged the card with', () => {
    const prompt = new RollPromptStore();
    prompt.add({
      ...pending(),
      purpose: 'Attack: Longsword vs AC 15',
      context_json: JSON.stringify({ encounter_id: 3, tool: 'attack', step: 'attack', actor_id: 9, target_id: 11 }),
    });
    expect(prompt.context).toEqual({
      encounter_id: 3,
      tool: 'attack',
      step: 'attack',
      actor_id: 9,
      target_id: 11,
    });
    expect(stepLabel(prompt.context!.step)).toBe('Attack');
    expect(stepLabel('death_save')).toBe('Death save');
    expect(stepLabel('check')).toBe('Ability check');

    expect(rollContext(pending())).toBeNull();
    expect(rollContext({ ...pending(), context_json: 'not json' })).toBeNull();
    expect(rollContext({ ...pending(), context_json: '{"step":"nonsense"}' })).toBeNull();
  });

  it('calls a contest the engine rolls an ability check, never a save', () => {
    const contest = { encounter_id: 3, tool: 'grapple', step: 'check' as const, actor_id: 9, target_id: 11 };
    expect(rollLabel({ ...pending(), roll_type: 'save', purpose: 'Grapple contest' }, contest)).toBe(
      'Ability check',
    );
    expect(rollLabel(pending(), contest)).toBe('Stealth check');
    expect(rollLabel({ ...pending(), roll_type: 'save', purpose: 'DEX save' }, null)).toBe('save');
  });

  it('asks for every die of a damage roll and works its total out live', () => {
    const prompt = new RollPromptStore();
    prompt.add({ ...pending(), expr: '2d6+3', purpose: 'Damage: 2d6+3 (slashing)', dc: null, roll_type: 'damage' });
    prompt.editResult();
    expect(prompt.editableDice).toEqual([6, 6]);
    expect(prompt.edit).toEqual(['', '']);

    expect(editedTotal('2d6+3', ['6', '6'])).toBe(15);
    expect(editedTotal('2d6+3', ['6', ''])).toBeNull();
    expect(editedTotal('2d6+3', ['7', '6'])).toBeNull();
    expect(modifierText('2d6+3')).toBe('+3');
    expect(modifierText('2d6')).toBe('');
    expect(expressionDice('1d20+5')).toEqual([20]);
    expect(expressionDice('4d6kh3')).toBeNull();
  });

  it('spells out the sheet parts behind a flat modifier, and nothing when there are none', () => {
    expect(
      modifierBreakdown([
        { label: 'Strength', value: 3 },
        { label: 'Exhaustion 2', value: -4 },
      ]),
    ).toBe('Strength +3 · Exhaustion 2 -4');
    expect(modifierBreakdown([])).toBeNull();
    expect(modifierBreakdown(undefined)).toBeNull();
  });

  it('hangs the breakdown off the card, and leaves a loose roll untouched', () => {
    const show = (prompt: RollPromptStore, cheat = false): string =>
      render(RollPrompt, { props: { prompt, cheat, timeoutS: 60, onresolved: () => undefined } }).body;

    const composed = new RollPromptStore();
    composed.add({
      ...pending(),
      expr: '1d20-1',
      modifier_parts: [
        { label: 'Strength', value: 3 },
        { label: 'Exhaustion 2', value: -4 },
      ],
    });
    const withParts = show(composed);
    expect(withParts).toContain('class="help ');
    expect(withParts).toContain('>1d20-1</button>');

    composed.editResult();
    expect(show(composed, true)).toContain('class="help ');

    const loose = new RollPromptStore();
    loose.add(pending());
    expect(show(loose)).not.toContain('class="help ');
  });

  it('lists the dice notes under the expression, and stays quiet when there are none', () => {
    const show = (prompt: RollPromptStore): string =>
      render(RollPrompt, { props: { prompt, cheat: false, timeoutS: 60, onresolved: () => undefined } }).body;

    const noted = new RollPromptStore();
    noted.add({
      ...pending(),
      dice_notes: ['2d10 at level 6', 'Doubled on a critical hit: 2d10 becomes 4d10'],
    });
    const body = show(noted);
    expect(body).toContain('2d10 at level 6 · Doubled on a critical hit: 2d10 becomes 4d10');
    expect(body).toMatch(/<p class="muted[^"]*">2d10 at level 6 ·/);

    const plain = new RollPromptStore();
    plain.add(pending());
    expect(show(plain)).not.toContain('Doubled on a critical hit');
  });

  it('starts the boxes from the dice the preview kept, not the pool it rolled', () => {
    const pool = {
      ...rolled(17),
      expr: '3d20kh1+5',
      groups: [
        {
          value: 12,
          dice: [
            { value: 12, modifiers: [] },
            { value: 4, modifiers: ['drop'] },
            { value: 2, modifiers: ['drop'] },
          ],
        },
        '+',
        5,
      ],
    } as RollResult;
    expect(keptDice(pool.groups)).toEqual(['12']);
  });

  it('treats a 409 as rolled without the player', () => {
    const prompt = new RollPromptStore();
    prompt.add(pending());
    prompt.start();
    prompt.resolvedElsewhere();
    expect(prompt.phase).toBe('resolved');
    expect(prompt.result).toBeNull();
    expect(prompt.note).toBe('Rolled without you.');
    prompt.dismiss();
    expect(prompt.note).toBeNull();
  });

  it('keeps the card up when the call fails', () => {
    const prompt = new RollPromptStore();
    prompt.add(pending());
    prompt.start();
    prompt.fail('offline');
    expect(prompt.phase).toBe('waiting');
    expect(prompt.error).toBe('offline');
    expect(prompt.busy).toBe(false);
  });

  it('says the card is awaiting the player for as long as it needs an answer, and no longer', () => {
    const prompt = new RollPromptStore();
    expect(prompt.awaiting).toBe(false);
    expect(awaitingPlayer('waiting')).toBe(true);
    expect(awaitingPlayer('editing')).toBe(true);
    expect(awaitingPlayer('preview')).toBe(true);
    expect(awaitingPlayer('resolved')).toBe(false);

    prompt.add(pending());
    expect(prompt.awaiting).toBe(true);
    prompt.start();
    expect(prompt.awaiting).toBe(true);

    prompt.showPreview(rolled(17, 20));
    expect(prompt.awaiting).toBe(true);
    prompt.editResult();
    expect(prompt.awaiting).toBe(true);

    prompt.showResult(rolled(17));
    expect(prompt.awaiting).toBe(false);
    prompt.dismiss();
    expect(prompt.awaiting).toBe(false);
  });

  it('clears the reminder when the roll resolves elsewhere, and takes the next card up', () => {
    const prompt = new RollPromptStore();
    prompt.add(pending(1));
    prompt.add(pending(2));
    prompt.start();
    prompt.resolvedElsewhere();
    expect(prompt.awaiting).toBe(false);

    prompt.dismiss();
    expect(prompt.current?.id).toBe(2);
    expect(prompt.awaiting).toBe(true);
  });

  it('counts down to the moment the server rolls it anyway', () => {
    const roll = pending();
    const start = Date.parse(roll.created_at);
    expect(secondsLeft(roll, 45, start)).toBe(45);
    expect(secondsLeft(roll, 45, start + 30_000)).toBe(15);
    expect(secondsLeft(roll, 45, start + 60_000)).toBe(0);
    expect(secondsLeft({ ...roll, created_at: 'never' }, 45, start)).toBe(45);
  });
});

describe('the countdown on the card', () => {
  /** A card asked for a moment ago, so the rendered countdown is the full minute the tests ask for. */
  const justAsked = (id = 1): PendingRoll => ({ ...pending(id), created_at: new Date().toISOString() });

  const shown = (prompt: RollPromptStore, timeoutS = 60): string =>
    render(RollPrompt, { props: { prompt, cheat: false, timeoutS, onresolved: () => undefined } }).body;

  /** Only the card's head, where the frame keeps the timer. */
  const headOf = (body: string): string => /<header class="cf-head[^"]*"[^>]*>([\s\S]*?)<\/header>/.exec(body)?.[1] ?? '';

  const counting = /\b(59|60)s</;

  it('has no fixed strip any more: the dock keeps the card in view', () => {
    const prompt = new RollPromptStore();
    prompt.add(justAsked());
    const body = shown(prompt);
    expect(body).not.toContain('class="waiting');
    expect(body).not.toContain('Waiting on your roll');
    expect(body).not.toContain('Show the roll');
  });

  it('counts down while the card is still the plain ask', () => {
    const prompt = new RollPromptStore();
    prompt.add(justAsked());
    const head = headOf(shown(prompt));
    expect(head).toContain('Time to roll');
    expect(head).toMatch(counting);
  });

  it('keeps counting down through the preview and the edit form, where the card still awaits the player', () => {
    const prompt = new RollPromptStore();
    prompt.add(justAsked());

    prompt.showPreview(rolled(17, 20));
    expect(headOf(shown(prompt))).toMatch(counting);

    prompt.editResult();
    expect(headOf(shown(prompt))).toMatch(counting);
  });

  it('takes the clock down once the roll is resolved', () => {
    const prompt = new RollPromptStore();
    prompt.add(justAsked());
    prompt.showResult(rolled(17));
    const body = shown(prompt);
    expect(headOf(body)).toContain('Time to roll');
    expect(headOf(body)).not.toMatch(counting);
    expect(body).not.toContain('role="timer"');
  });

  it('clears the clock when the server rolled it, and re-arms it for the next card', () => {
    const prompt = new RollPromptStore();
    prompt.add(justAsked(1));
    prompt.add(justAsked(2));
    prompt.start();
    prompt.resolvedElsewhere();
    const cleared = shown(prompt);
    expect(cleared).toContain('Rolled without you.');
    expect(headOf(cleared)).not.toMatch(counting);

    prompt.dismiss();
    const next = shown(prompt);
    expect(headOf(next)).toMatch(counting);
    expect(next).toContain('Stealth check');
  });
});
