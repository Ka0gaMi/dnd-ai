<script module lang="ts">
  /** The window-level key handler a dock listens with: none for a keyless dock, such as each of the gallery's. */
  export function dockKeyHandler<T>(handler: T, keyless: boolean): T | undefined {
    return keyless ? undefined : handler;
  }
</script>

<script lang="ts">
  import type { Snippet } from 'svelte';
  import CardFrame from './CardFrame.svelte';
  import { dockTakesEnter, keySource, orderCards, type DockCard } from './dock';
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

  const ordered = $derived(orderCards(cards));
  const first = $derived(ordered[0] ?? null);

  /** The first card's first action, or null when it has none or it is not available now. */
  function firstAction(): HTMLElement | null {
    const action = root?.querySelector<HTMLElement>('[data-dock-first] [data-slot="actions"] :is(button, a[href])');
    if (!action || action.hidden || (action instanceof HTMLButtonElement && action.disabled)) return null;
    return action;
  }

  /** The bell's errand: the first card into view, and the keyboard on its first action or on the card itself. */
  export function reveal(): void {
    const target = root?.querySelector<HTMLElement>('[data-dock-first]');
    if (!target) return;
    const reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    target.scrollIntoView({ block: 'nearest', behavior: reduce ? 'auto' : 'smooth' });
    (firstAction() ?? target.querySelector<HTMLElement>('.cardf'))?.focus({ preventScroll: true });
  }

  /** The one Enter handler for every card: it presses the first card's first action, and nothing else. */
  function onkeydown(event: KeyboardEvent): void {
    if (!first) return;
    const target = event.target instanceof HTMLElement ? event.target : null;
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

{#if first}
  <div class="queue" bind:this={root}>
    <div class="first" data-dock-first>{@render card(first)}</div>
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

  .behind {
    display: grid;
    gap: 0.25rem;
    margin: 0;
    padding: 0;
    list-style: none;
  }
</style>
