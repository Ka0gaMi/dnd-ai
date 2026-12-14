<script lang="ts">
  import type { Snippet } from 'svelte';
  import { DRAWER_TABS } from './drawer';
  import type { DrawerTab } from './prefs';
  import { strings } from './strings';

  let {
    open,
    tab,
    onselect,
    onopen,
    onfold,
    children,
  }: {
    /** Open beside the stage, or folded to a strip of ribbons. */
    open: boolean;
    tab: DrawerTab;
    onselect: (tab: DrawerTab) => void;
    /** A ribbon was chosen: open the drawer on that tab. */
    onopen: (tab: DrawerTab) => void;
    onfold: () => void;
    /** Every tab's pane, mounted whether the drawer is open or not, so a pane keeps its keys and its place. */
    children: Snippet;
  } = $props();

  const words = strings.desk.drawer;
</script>

<aside class="drawer" class:open aria-label={words.label}>
  {#if !open}
    <div class="ribbons">
      {#each DRAWER_TABS as option (option)}
        <button type="button" class="ribbon" aria-current={tab === option ? 'true' : undefined} onclick={() => onopen(option)}>
          {words.tabs[option]}
        </button>
      {/each}
    </div>
  {:else}
    <div class="head">
      <div class="tabs" role="tablist" aria-label={words.tabsLabel}>
        {#each DRAWER_TABS as option (option)}
          <button type="button" class="tab" role="tab" aria-selected={tab === option} onclick={() => onselect(option)}>
            {words.tabs[option]}
          </button>
        {/each}
      </div>
      <button type="button" class="fold" aria-label={words.fold} title={words.fold} onclick={onfold}>
        <svg viewBox="0 0 24 24" aria-hidden="true"><path d="m9 6 6 6-6 6" /></svg>
      </button>
    </div>
  {/if}
  <div class="body scroll" hidden={!open}>{@render children()}</div>
</aside>

<style>
  .drawer {
    display: flex;
    flex-direction: column;
    min-width: 0;
    min-height: 0;
    overflow: hidden;
    background: var(--surface-2);
    border-left: 1px solid var(--line);
    font-family: var(--font-ui);
  }

  .ribbons {
    display: flex;
    flex-direction: column;
    gap: 4px;
    padding: 0.6rem 5px;
    overflow-y: auto;
  }

  .ribbon {
    writing-mode: vertical-rl;
    padding: 0.6rem 0.2rem;
    font-size: 0.8rem;
    color: var(--ink-2);
    background: var(--surface);
    border: 1px solid var(--line);
    border-radius: 6px;
  }

  /* The last tab used is marked by a rule down its edge as well as its colour. */
  .ribbon[aria-current='true'] {
    color: var(--ink);
    border-left: 3px solid var(--accent);
  }

  .head {
    display: flex;
    align-items: end;
    gap: 0.3rem;
    flex: none;
    padding: 0.4rem 0.4rem 0 0.6rem;
    border-bottom: 1px solid var(--line);
  }

  .tabs {
    display: flex;
    flex-wrap: wrap;
    gap: 0.1rem;
    flex: 1;
    min-width: 0;
  }

  .tab {
    padding: 0.35rem 0.5rem;
    font-size: 0.86rem;
    color: var(--ink-2);
    background: none;
    border: 0;
    border-bottom: 2px solid transparent;
  }

  .tab[aria-selected='true'] {
    color: var(--ink);
    font-weight: 600;
    border-bottom-color: var(--accent);
  }

  .fold {
    display: grid;
    place-items: center;
    flex: none;
    width: 30px;
    height: 30px;
    margin-bottom: 0.25rem;
    padding: 0;
    color: var(--ink-2);
    border: 1px solid transparent;
    border-radius: 8px;
  }

  .fold:hover {
    border-color: var(--line);
    background: var(--surface);
  }

  .fold svg {
    width: 18px;
    height: 18px;
    fill: none;
    stroke: currentColor;
    stroke-width: 1.8;
    stroke-linecap: round;
    stroke-linejoin: round;
  }

  .body {
    flex: 1;
    min-height: 0;
    overflow-y: auto;
    padding: 0.8rem 0.9rem 2rem;
  }

  .body[hidden] {
    display: none;
  }
</style>
