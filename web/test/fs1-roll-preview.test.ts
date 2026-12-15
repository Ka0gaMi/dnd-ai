// The roll card's preview while the number is hidden: dice and total, never success or failure, unless cheat
// mode is on or the table shows DCs. And a card whose expression hides an unidentified item's "+?".
import { describe, expect, it } from 'vitest';
import { render } from 'svelte/server';
import RollPrompt from '../src/components/RollPrompt.svelte';
import {
  RollPromptStore,
  editedTotal,
  expressionDice,
  hasUnknownBonus,
  modifierText,
  outcomeShown,
} from '../src/lib/rollprompt.svelte';
import type { DcDisclosure } from '../src/lib/settings';
import { strings } from '../src/shell/strings';
import type { PendingRoll, RollResult } from '../src/lib/types';

const card = (expr = '1d20+3'): PendingRoll => ({
  id: 1,
  campaign_id: 1,
  expr,
  purpose: 'Perception check',
  dc: null,
  roll_type: 'check',
  advantage: 'none',
  created_at: new Date().toISOString(),
  resolved_at: null,
});

/** What a preview answers with; the outcome is set as if the server had told it, to prove the card holds it back itself. */
const previewed: RollResult = {
  id: null,
  purpose: 'Perception check',
  expr: '1d20+3',
  total: 17,
  output: '1d20+3: [14]+3 = 17',
  groups: [{ value: 14, dice: [{ value: 14, modifiers: [] }] }, '+', 3],
  natural_d20: 14,
  natural: null,
  dc: null,
  outcome: 'success',
};

function previewCard(settings: { cheat: boolean; dcDisclosure: DcDisclosure }): string {
  const prompt = new RollPromptStore();
  prompt.add(card());
  prompt.showPreview(previewed);
  return render(RollPrompt, {
    props: { prompt, cheat: settings.cheat, inspiration: true, dcDisclosure: settings.dcDisclosure, timeoutS: 60, onresolved: () => undefined },
  }).body;
}

describe('a previewed roll while the number is hidden', () => {
  it('shows the dice, the total and the reroll, but no outcome, with Heroic Inspiration and cheat mode off', () => {
    const body = previewCard({ cheat: false, dcDisclosure: 'hidden' });
    expect(body).toContain('>14<');
    expect(body).toContain('17');
    expect(body).toContain(strings.roll.inspire);
    expect(body).not.toContain('Success');
    expect(body).not.toContain('Failure');
  });

  it('shows the outcome under cheat mode', () => {
    expect(previewCard({ cheat: true, dcDisclosure: 'hidden' })).toContain('Success');
  });

  it('shows the outcome when the table shows DCs', () => {
    expect(previewCard({ cheat: false, dcDisclosure: 'shown' })).toContain('Success');
  });

  it('tells the outcome once the roll stands, whatever the settings', () => {
    expect(outcomeShown('resolved', false, 'hidden')).toBe(true);
    expect(outcomeShown('preview', false, 'hidden')).toBe(false);
  });
});

describe('a card that hides an unidentified item bonus', () => {
  it('still lets cheat mode set its dice, and says the total has a part the player does not know', () => {
    const masked = '1d20+5 +? +1d4';
    expect(hasUnknownBonus(masked)).toBe(true);
    expect(expressionDice(masked)).toEqual([20, 4]);
    expect(modifierText(masked)).toBe('+5 +?');
    expect(editedTotal(masked, ['10', '2'])).toBe(17);
    expect(modifierText('1d20 +?')).toBe('+?');

    const prompt = new RollPromptStore();
    prompt.add(card('1d20+5 +?'));
    prompt.editResult();
    prompt.edit = ['10'];
    const body = render(RollPrompt, {
      props: { prompt, cheat: true, dcDisclosure: 'hidden', timeoutS: 60, onresolved: () => undefined },
    }).body;
    expect(body).toContain(strings.roll.die(20));
    expect(body).toContain(strings.roll.totalUnknown(15));
  });
});
