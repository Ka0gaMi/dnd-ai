<script module lang="ts">
  /** The window-level key handler a dock listens with: none for a keyless dock, such as each of the gallery's. */
  export function dockKeyHandler<T>(handler: T, keyless: boolean): T | undefined {
    return keyless ? undefined : handler;
  }
</script>

<script lang="ts">
  import type { Snippet } from 'svelte';
  import CardFrame from './CardFrame.svelte';
  import {
    dockTakesEnter,
    enterGuarded,
    heldCard,
    keySource,
    modalOpen,
    orderCards,
    releaseActionFocus,
    revealFocus,
    shellKeyIgnored,
    CARD_PRIORITY,
    type DockCard,
  } from './dock';
  import { strings } from './strings';

  let {
    cards,
    card,
    keyless = false,
  }: {
    cards: DockCard[];
    /** Draws the first card in full; the dock knows only its kind and its place. */
    card: Snippet<[DockCard]>;
    /** Mounted without the window's Enter handler, so several docks can share one page. */
    keyless?: boolean;
  } = $props();

  const words = strings.desk.dock;

  let root: HTMLElement | undefined = $state();

  const ordered = $derived(orderCards(cards, CARD_PRIORITY, heldCard(cards)));
  const first = $derived(ordered[0] ?? null);

  /** The front card's key and when it came to the front; Enter waits out the guard after a change. */
  let frontKey: string | null = null;
  let frontSince = 0;

  $effect(() => {
    const key = first?.key ?? null;
    if (key === frontKey) return;
    frontKey = key;
    frontSince = performance.now();
    // The card arrived by itself: an action of it must not already hold the keyboard.
    const active = document.activeElement;
    if (root && active instanceof HTMLElement && root.contains(active)) {
      releaseActionFocus(active, root.querySelector<HTMLElement>('[data-dock-first] .cardf'));
    }
  });

  /** The first card's first action, or null when it has none or it is not available now. */
  function firstAction(): HTMLElement | null {
    const action = root?.querySelector<HTMLElement>('[data-dock-first] [data-slot="actions"] :is(button, a[href])');
    if (!action || action.hidden || (action instanceof HTMLButtonElement && action.disabled)) return null;
    return action;
  }

  /** The bell's errand: the first card into view, and the keyboard on a roll's first action or on the card itself. */
  export function reveal(): void {
    const target = root?.querySelector<HTMLElement>('[data-dock-first]');
    if (!target || !first) return;
    // The player asked for this card, so Enter on it is not guarded.
    frontSince = Number.NEGATIVE_INFINITY;
    const reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    target.scrollIntoView({ block: 'nearest', behavior: reduce ? 'auto' : 'smooth' });
    revealFocus(first.enter, firstAction(), target.querySelector<HTMLElement>('.cardf'))?.focus({ preventScroll: true });
  }

  /** The one Enter handler for every card: it presses the first card's first action, and nothing else. */
  function onkeydown(event: KeyboardEvent): void {
    if (!first || event.key !== 'Enter') return;
    const target = event.target instanceof HTMLElement ? event.target : null;
    if (shellKeyIgnored({ repeat: event.repeat, source: keySource(target), modalOpen: modalOpen(document) })) return;
    if (!event.isComposing && enterGuarded(performance.now() - frontSince)) {
      // Inside the dock a guarded Enter must not click a focused action natively either.
      if (target && root?.contains(target)) event.preventDefault();
      return;
    }
    const press = {
      key: event.key,
      modified: event.ctrlKey || event.altKey || event.metaKey || event.shiftKey,
      composing: event.isComposing,
      handled: event.defaultPrevented,
      source: keySource(target),
      cardTakesEnter: first.enter,
    };
    if (!dockTakesEnter(press)) return;
    const action = firstAction();
    if (!action) return;
    event.preventDefault();
    action.click();
  }
</script>

<svelte:window onkeydown={dockKeyHandler(onkeydown, keyless)} />

<!-- A new card at the front is announced politely, whatever its kind. -->
<p class="announce" aria-live="polite">{first ? words.arrived(first.label, first.what) : ''}</p>

{#if first}
  <div class="queue" bind:this={root}>
    <div class="first" data-dock-first data-dock-quiet={first.quiet ? '' : undefined}>{@render card(first)}</div>
    {#if ordered.length > 1}
      <ol class="behind" aria-label={words.behind}>
        {#each ordered.slice(1) as waiting (waiting.key)}
          <li><CardFrame compact kind={waiting.label} what={waiting.what} /></li>
        {/each}
      </ol>
    {/if}
  </div>
{/if}

<style>
  /* The stage's reading measure, so a card's actions stay beside its sentence on a wide window. */
  .queue {
    max-width: 75rem;
    display: grid;
    gap: 0.4rem;
  }

  .announce {
    position: absolute;
    width: 1px;
    height: 1px;
    margin: -1px;
    padding: 0;
    overflow: hidden;
    clip: rect(0 0 0 0);
    white-space: nowrap;
    border: 0;
  }

  .behind {
    display: grid;
    gap: 0.25rem;
    margin: 0;
    padding: 0;
    list-style: none;
  }
</style>
