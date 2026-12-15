<script lang="ts">
  import type { DeathChoice } from '../lib/fallen';
  import CardFrame from '../shell/CardFrame.svelte';
  import { strings } from '../shell/strings';

  let {
    name,
    fightOver,
    choices,
    onchoose,
    onkeep,
  }: {
    name: string;
    /** The fight has ended; while it runs the rest of the party fights on. */
    fightOver: boolean;
    /** What the server can honour now, in order. */
    choices: DeathChoice[];
    /** Runs one choice; a refusal it throws shows on the card. */
    onchoose: (choice: DeathChoice) => Promise<void>;
    /** Keeps the last words in the journal; a refusal it throws shows on the card. */
    onkeep: (text: string) => Promise<void>;
  } = $props();

  const words = strings.fightCards.death;
  const formId = $props.id();

  let said = $state('');
  let kept = $state(false);
  let busy = $state(false);
  let error = $state<string | null>(null);

  async function run(work: () => Promise<void>): Promise<boolean> {
    if (busy) return false;
    busy = true;
    error = null;
    try {
      await work();
      return true;
    } catch (failure) {
      error = failure instanceof Error ? failure.message : String(failure);
      return false;
    } finally {
      busy = false;
    }
  }

  async function keep(): Promise<void> {
    const text = said.trim();
    if (!text || kept) return;
    if (await run(() => onkeep(text))) kept = true;
  }
</script>

{#snippet body()}
  {#if !fightOver}<p class="note">{words.fightsOn}</p>{/if}
  <form
    id={formId}
    class="last"
    onsubmit={(event) => {
      event.preventDefault();
      void keep();
    }}
  >
    <label for="{formId}-text">{words.lastWords}</label>
    <input
      id="{formId}-text"
      type="text"
      maxlength="280"
      placeholder={words.lastWordsHint}
      bind:value={said}
      disabled={kept}
    />
    <button type="submit" disabled={busy || kept || said.trim() === ''}>{words.keep}</button>
  </form>
  {#if kept}<p class="note" role="status">{words.kept}</p>{/if}
  {#if error}<p class="chip bad refusal" role="alert">{error}</p>{/if}
{/snippet}

{#snippet actions()}
  <div class="buttons">
    {#each choices as choice (choice)}
      <button type="button" disabled={busy} onclick={() => run(() => onchoose(choice))}>{words[choice]}</button>
    {/each}
  </div>
{/snippet}

<!-- Not dismissible by accident: no key answers it, and only its own "fight on" puts it away while the fight runs. -->
<section class="death">
  <CardFrame kind={words.kind} what={words.what(name)} {body} {actions} />
</section>

<style>
  .note {
    margin: 0;
    font-size: var(--t-13);
    color: var(--ink-2);
  }

  .last {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 0.35rem 0.5rem;
    margin-top: 0.3rem;
  }

  .last label {
    font-weight: 600;
    font-size: var(--t-13);
  }

  .last input {
    flex: 1 1 14rem;
    min-width: 0;
    font: inherit;
    color: var(--ink);
    background: var(--surface);
    border: 1px solid var(--line-strong);
    border-radius: 6px;
    padding: 0.25rem 0.5rem;
  }

  .last input::placeholder {
    color: var(--ink-2);
  }

  button:disabled {
    cursor: not-allowed;
    opacity: 0.6;
  }

  .refusal {
    display: inline-block;
    margin: 0.3rem 0 0;
    white-space: normal;
    overflow-wrap: anywhere;
  }
</style>
