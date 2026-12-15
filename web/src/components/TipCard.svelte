<script lang="ts">
  import type { TipId } from '../lib/tips';
  import CardFrame from '../shell/CardFrame.svelte';
  import { keySource, modalOpen, shellKeyIgnored } from '../shell/dock';
  import { strings } from '../shell/strings';

  let {
    tip,
    ondismiss,
    onoff,
    keyless = false,
  }: {
    tip: TipId;
    /** "Got it", or Escape while the tip is at the front. */
    ondismiss: () => void;
    /** "No more tips": every tip is off. */
    onoff: () => void;
    /** Mounted without the window's Escape handler, as each gallery entry is. */
    keyless?: boolean;
  } = $props();

  const words = strings.fightCards.tip;
  const said = $derived(words.list[tip]);

  /** Escape lets the tip go, unless the fight already spent the key on cancelling something. */
  function onkeydown(event: KeyboardEvent): void {
    if (event.key !== 'Escape') return;
    const target = event.target instanceof HTMLElement ? event.target : null;
    if (shellKeyIgnored({ repeat: event.repeat, source: keySource(target), modalOpen: modalOpen(document) })) return;
    // Every other handler has run by the next task, so a key the fight took is seen as taken.
    setTimeout(() => {
      if (!event.defaultPrevented) ondismiss();
    }, 0);
  }
</script>

<svelte:window onkeydown={keyless ? undefined : onkeydown} />

{#snippet body()}
  <p class="text">{said.text}</p>
{/snippet}

{#snippet actions()}
  <div class="buttons">
    <button type="button" class="go" onclick={ondismiss}>{words.gotIt} <span class="kbd" aria-hidden="true">{words.key}</span></button>
    <button type="button" onclick={onoff}>{words.off}</button>
  </div>
{/snippet}

<section class="tip">
  <CardFrame kind={words.kind} what={said.title} {body} {actions} />
</section>

<style>
  .text {
    margin: 0;
    font-size: var(--t-15);
    line-height: 1.4;
    color: var(--ink-2);
    overflow-wrap: anywhere;
  }

  .go {
    color: var(--accent);
    border-color: var(--accent);
    font-weight: 600;
  }

  .kbd {
    margin-left: 0.3rem;
    font: 500 0.7rem/1 var(--font-num);
    color: var(--ink-2);
    border: 1px solid var(--line-strong);
    border-bottom-width: 2px;
    border-radius: 4px;
    padding: 0.1rem 0.25rem;
  }
</style>
