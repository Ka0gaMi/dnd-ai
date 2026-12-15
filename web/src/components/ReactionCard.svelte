<script lang="ts">
  import type { ReactionStore } from '../lib/reactions.svelte';
  import CardFrame from '../shell/CardFrame.svelte';
  import { strings } from '../shell/strings';

  let { reactions }: { reactions: ReactionStore } = $props();

  const words = strings.fightCards.reaction;
  const card = $derived(reactions.current);
</script>

{#if card}
  {#snippet body()}
    <ul class="options" aria-label={words.options}>
      {#each card.options as option (option.id)}
        <li>
          <button
            type="button"
            class="option"
            class:pass={option.id === 'pass'}
            disabled={reactions.busy}
            onclick={() => reactions.answer(option.id)}
          >
            <span class="opt-name">{option.label}</span>
            <span class="does">{option.does}</span>
          </button>
        </li>
      {/each}
    </ul>
    {#if reactions.busy}<p class="note">{words.sending}</p>{/if}
    {#if reactions.error}<p class="chip bad refusal" role="alert">{reactions.error}</p>{/if}
  {/snippet}

  <!-- A reaction is a decision: it never takes Enter, and has no timer; the fight waits for it. -->
  <section class="reaction">
    <CardFrame kind={words.kind} asker={words.who(card.reactor_name)} what={card.trigger} {body} />
  </section>
{/if}

<style>
  /* As many columns as fit, so six options stay two rows high on a wide stage and the map above stays in view. */
  .options {
    display: grid;
    grid-template-columns: repeat(auto-fill, minmax(min(100%, 16rem), 1fr));
    gap: 0.35rem;
    margin: 0.15rem 0 0;
    padding: 0;
    list-style: none;
  }

  .options li {
    display: flex;
    min-width: 0;
  }

  .option {
    display: grid;
    align-content: start;
    gap: 0.05rem;
    width: 100%;
    min-width: 0;
    padding: 0.25rem 0.6rem;
    text-align: left;
    border-radius: 8px;
    overflow-wrap: anywhere;
  }

  .option:not(.pass) {
    border-color: var(--accent);
  }

  .option .opt-name {
    font-weight: 600;
  }

  .option .does {
    font-size: var(--t-12);
    line-height: 1.3;
    color: var(--ink-2);
  }

  .option:disabled {
    cursor: not-allowed;
    opacity: 0.6;
  }

  .note {
    margin: 0.3rem 0 0;
    font-size: var(--t-13);
    color: var(--ink-2);
  }

  .refusal {
    display: inline-block;
    margin: 0.3rem 0 0;
    white-space: normal;
    overflow-wrap: anywhere;
  }
</style>
