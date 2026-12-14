<script module lang="ts">
  /** Below this frame width, in rem, the card stacks instead of setting head, body and actions side by side. */
  export const CARD_STACK_REM = 40;
</script>

<script lang="ts">
  import type { Snippet } from 'svelte';
  import { capActions } from './dock';
  import { strings } from './strings';

  let {
    kind,
    asker = null,
    seconds = null,
    what,
    odds,
    stakes,
    notices,
    irreversible = false,
    body,
    actions,
    why,
    compact = false,
    enter = false,
  }: {
    /** What kind of card this is, in the player's words. */
    kind: string;
    /** Who asks, where someone does. */
    asker?: string | null;
    /** The seconds left on the timer, where one runs. */
    seconds?: number | null;
    /** The card's one sentence. */
    what: string;
    odds?: Snippet;
    stakes?: Snippet;
    notices?: Snippet;
    irreversible?: boolean;
    /** Room under the slots for what they cannot hold, such as a form or a report. */
    body?: Snippet;
    /** At most three; the first is the one Enter presses where the card takes Enter. */
    actions?: Snippet;
    /** The engine's cause, as a disclosure the player opens. */
    why?: Snippet;
    /** One line in the queue behind the first card: the head and the sentence only. */
    compact?: boolean;
    /** The card's first action takes Enter, so the frame shows the hint. */
    enter?: boolean;
  } = $props();

  const words = strings.card;
  const soon = $derived(seconds !== null && seconds <= 10);

  /** Hides any action past the third, however the card's actions change. */
  function capped(footer: HTMLElement): () => void {
    const run = (): void => {
      if (capActions(footer.querySelectorAll<HTMLElement>('button, a[href]')) > 0) console.error('A card offered more than three actions.');
    };
    run();
    const observer = new MutationObserver(run);
    observer.observe(footer, { childList: true, subtree: true });
    return () => observer.disconnect();
  }
</script>

{#if compact}
  <article class="cardf compact">
    <header class="cf-head" data-slot="head"><b>{kind}</b></header>
    <p class="cf-what" data-slot="what">{what}</p>
  </article>
{:else}
  <!-- The frame's own width decides its layout: too narrow for three columns, it stacks (see CARD_STACK_REM). -->
  <div class="cf-frame">
    <article class="cardf" tabindex="-1">
      <header class="cf-head" data-slot="head">
        <b>{kind}</b>
        {#if asker}<span class="cf-asker">{asker}</span>{/if}
        {#if seconds !== null}
          <span class="cf-timer num" class:soon role="timer" aria-label={words.secondsLabel(seconds)}>{words.seconds(seconds)}</span>
        {/if}
      </header>
      <div class="cf-body">
        <p class="cf-what" data-slot="what">{what}</p>
        {#if odds || stakes || notices}
          <dl class="cf-slots">
            {#if odds}<div data-slot="odds"><dt>{words.odds}</dt><dd>{@render odds()}</dd></div>{/if}
            {#if stakes}<div data-slot="stakes"><dt>{words.stakes}</dt><dd>{@render stakes()}</dd></div>{/if}
            {#if notices}<div data-slot="notices"><dt>{words.notices}</dt><dd>{@render notices()}</dd></div>{/if}
          </dl>
        {/if}
        {#if irreversible}
          <p class="cf-badge" data-slot="badge"><span class="chip bad">{words.irreversible}</span></p>
        {/if}
        {#if body}<div class="cf-more">{@render body()}</div>{/if}
      </div>
      {#if actions}
        <footer class="cf-acts" data-slot="actions" {@attach capped}>
          {@render actions()}
          {#if enter}<span class="cf-enter kbd" aria-hidden="true">{words.enter}</span>{/if}
        </footer>
      {/if}
      {#if why}
        <details class="cf-why" data-slot="why">
          <summary>{words.why}</summary>
          <div class="cf-why-body">{@render why()}</div>
        </details>
      {/if}
    </article>
  </div>
{/if}

<style>
  .cf-frame {
    container: cardf / inline-size;
  }

  .cardf {
    display: grid;
    grid-template-columns: auto minmax(0, 1fr) auto;
    grid-template-areas:
      'head body acts'
      'head why acts';
    grid-template-rows: auto 1fr;
    overflow: hidden;
    background: var(--surface);
    border-radius: 12px;
    box-shadow: var(--shadow), 0 0 0 1px var(--line-strong);
    font-family: var(--font-ui);
  }

  .cf-head {
    grid-area: head;
    display: flex;
    flex-direction: column;
    justify-content: center;
    gap: 0.15rem;
    min-width: 104px;
    max-width: 11rem;
    padding: 0.6rem 0.8rem;
    overflow-wrap: anywhere;
    background: var(--accent);
    color: var(--on-accent);
    font-size: 0.8rem;
  }

  .cf-head b {
    font-size: 0.92rem;
  }

  /* The timer is a ringed number; near the end it fills and thickens, not only changes colour. */
  .cf-timer {
    align-self: flex-start;
    padding: 0 0.35rem;
    border: 1px solid currentColor;
    border-radius: 999px;
  }

  .cf-timer.soon {
    color: var(--bad);
    background: var(--surface);
    border-width: 2px;
    font-weight: 600;
  }

  .cf-body {
    grid-area: body;
    display: grid;
    gap: 0.35rem;
    align-content: start;
    min-width: 0;
    padding: 0.55rem 0.9rem;
  }

  .cf-what {
    margin: 0;
    font-size: 1.02rem;
    font-weight: 600;
    line-height: 1.3;
    overflow-wrap: anywhere;
  }

  .cf-slots {
    display: flex;
    flex-wrap: wrap;
    gap: 0.2rem 1.1rem;
    margin: 0;
    font-size: 0.82rem;
  }

  .cf-slots div {
    display: flex;
    align-items: baseline;
    gap: 0.4rem;
    min-width: 0;
  }

  .cf-slots dt {
    font: 600 0.68rem/1.9 var(--font-ui);
    letter-spacing: 0.07em;
    text-transform: uppercase;
    color: var(--ink-3);
    white-space: nowrap;
  }

  .cf-slots dd {
    display: flex;
    flex-wrap: wrap;
    align-items: baseline;
    gap: 0.4rem;
    margin: 0;
    color: var(--ink-2);
  }

  .cf-badge {
    margin: 0;
  }

  .cf-more {
    min-width: 0;
  }

  .cf-acts {
    grid-area: acts;
    display: grid;
    grid-template-columns: minmax(0, 1fr) auto;
    align-content: center;
    gap: 0.35rem;
    padding: 0.55rem 0.8rem;
    border-left: 1px solid var(--line);
  }

  .cf-acts > :global(:not(.cf-enter)) {
    display: flex;
    flex-direction: column;
    align-items: stretch;
    gap: 0.35rem;
  }

  .cf-acts :global(button) {
    border-radius: 8px;
    padding: 0.3rem 0.8rem;
    white-space: nowrap;
  }

  /* The hint sits beside the first action, the one Enter presses. */
  .cf-enter {
    grid-column: 2;
    grid-row: 1;
    align-self: start;
    margin-top: 0.4rem;
  }

  /* Narrower than 40rem (CARD_STACK_REM): head on top, then what and the slots, the actions in a wrapping row, then why. */
  @container cardf (max-width: 40rem) {
    .cardf {
      grid-template-columns: minmax(0, 1fr);
      grid-template-areas: 'head' 'body' 'acts' 'why';
      grid-template-rows: auto;
    }

    .cf-head {
      flex-direction: row;
      flex-wrap: wrap;
      align-items: baseline;
      justify-content: flex-start;
      gap: 0.2rem 0.6rem;
      max-width: none;
      padding: 0.45rem 0.8rem;
    }

    .cf-acts {
      display: flex;
      flex-wrap: wrap;
      align-items: flex-start;
      border-left: none;
      border-top: 1px solid var(--line);
    }

    .cf-acts > :global(:not(.cf-enter)) {
      flex-direction: row;
      flex-wrap: wrap;
      min-width: 0;
      max-width: 100%;
    }

    .cf-acts :global(button) {
      max-width: 100%;
      white-space: normal;
      overflow-wrap: anywhere;
      text-align: left;
    }

    .cf-enter {
      margin-top: 0.3rem;
    }
  }

  .kbd {
    font: 500 0.7rem/1 var(--font-num);
    color: var(--ink-2);
    background: var(--surface);
    border: 1px solid var(--line-strong);
    border-bottom-width: 2px;
    border-radius: 4px;
    padding: 0.12rem 0.3rem;
  }

  .cf-why {
    grid-area: why;
    padding: 0 0.9rem 0.5rem;
    font-size: 0.82rem;
    color: var(--ink-2);
  }

  .cf-why summary {
    font: 600 0.68rem/1.9 var(--font-ui);
    letter-spacing: 0.07em;
    text-transform: uppercase;
    color: var(--ink-3);
    width: max-content;
  }

  .cardf.compact {
    display: flex;
    align-items: stretch;
    border-radius: 8px;
    box-shadow: 0 0 0 1px var(--line);
  }

  .compact .cf-head {
    min-width: 104px;
    padding: 0.2rem 0.8rem;
    background: var(--surface-2);
    color: var(--ink-2);
    border-right: 1px solid var(--line);
  }

  .compact .cf-head b {
    font-size: 0.8rem;
  }

  .compact .cf-what {
    flex: 1;
    min-width: 0;
    padding: 0.2rem 0.8rem;
    font-size: 0.85rem;
    font-weight: 500;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
</style>
