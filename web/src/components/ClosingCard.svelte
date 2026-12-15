<script lang="ts">
  import type { ClosingChoice, ClosingWords } from '../lib/closing';
  import { strings } from '../shell/strings';

  let {
    said,
    choices,
    onchoose,
  }: {
    said: ClosingWords;
    /** What the server allows now, in order. */
    choices: ClosingChoice[];
    /** Runs one choice; a refusal it throws shows in place. */
    onchoose: (choice: ClosingChoice) => Promise<void>;
  } = $props();

  const words = strings.fightCards.closing;
  const headingId = $props.id();

  let busy = $state<ClosingChoice | null>(null);
  let error = $state<string | null>(null);

  const again = $derived(choices.filter((choice) => choice === 'same' || choice === 'new'));
  const rest = $derived(choices.filter((choice) => choice === 'rewind' || choice === 'back'));

  async function choose(choice: ClosingChoice): Promise<void> {
    if (busy) return;
    busy = choice;
    error = null;
    try {
      await onchoose(choice);
    } catch (failure) {
      error = failure instanceof Error ? failure.message : String(failure);
    } finally {
      busy = null;
    }
  }

  const label = (choice: ClosingChoice): string => {
    if (busy === choice) return choice === 'rewind' ? words.rewinding : words.starting;
    return { same: words.sameField, new: words.newField, rewind: words.rewind, back: words.back }[choice];
  };
</script>

<!-- In the stage, not a dialog: the fight stays on show below it. -->
<section class="closing" aria-labelledby={headingId} data-reading={said.reading ? '' : undefined}>
  <div class="head" aria-live="polite">
    <p class="eyebrow">{words.label}</p>
    <h2 id={headingId}>{said.heading}</h2>
  </div>
  <div class="lines">
    {#each said.lines as line, i (i)}<p>{line}</p>{/each}
    {#if said.reading}<p class="muted">{words.reading}</p>{/if}
  </div>
  <div class="choices">
    {#if again.length > 0}
      <div class="again" role="group" aria-label={words.again}>
        <span class="group-name">{words.again}</span>
        {#each again as choice (choice)}
          <button type="button" class:go={choice === 'same'} disabled={busy !== null} onclick={() => choose(choice)}>{label(choice)}</button>
        {/each}
      </div>
    {/if}
    {#each rest as choice (choice)}
      <button type="button" disabled={busy !== null} onclick={() => choose(choice)}>{label(choice)}</button>
    {/each}
  </div>
  {#if error}<p class="chip bad refusal" role="alert">{error}</p>{/if}
</section>

<style>
  .closing {
    display: grid;
    gap: 0.5rem;
    padding: 0.8rem 1rem;
    background: var(--surface);
    border: 1px solid var(--line-strong);
    border-left: 4px solid var(--accent);
    border-radius: 10px;
    box-shadow: var(--shadow);
    font-family: var(--font-ui);
  }

  .eyebrow {
    margin: 0;
    font: 600 0.72rem/1.2 var(--font-ui);
    letter-spacing: 0.08em;
    text-transform: uppercase;
    color: var(--ink-3);
  }

  h2 {
    margin: 0.1rem 0 0;
    font: 600 1.5rem/1.2 var(--font-display);
    color: var(--ink);
    overflow-wrap: anywhere;
  }

  .lines {
    display: grid;
    gap: 0.15rem;
  }

  .lines p {
    margin: 0;
    font-size: var(--t-15);
    line-height: 1.4;
    overflow-wrap: anywhere;
  }

  .muted {
    color: var(--ink-2);
  }

  .choices,
  .again {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 0.4rem 0.6rem;
  }

  .again {
    padding-right: 0.6rem;
    border-right: 1px solid var(--line);
  }

  .group-name {
    font-weight: 600;
    font-size: var(--t-13);
  }

  button {
    max-width: 100%;
    border-radius: 6px;
    overflow-wrap: anywhere;
  }

  .go {
    color: var(--accent);
    border-color: var(--accent);
    font-weight: 600;
  }

  button:disabled {
    cursor: not-allowed;
    opacity: 0.6;
  }

  .refusal {
    justify-self: start;
    margin: 0;
    white-space: normal;
    overflow-wrap: anywhere;
  }
</style>
