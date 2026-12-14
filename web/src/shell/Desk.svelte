<script lang="ts">
  import type { Snippet } from 'svelte';

  let {
    drawerOpen,
    top,
    rail,
    stage,
    drawer,
  }: {
    drawerOpen: boolean;
    top: Snippet;
    rail: Snippet;
    stage: Snippet;
    drawer: Snippet;
  } = $props();
</script>

<!-- The desk (window note §3.1): the top bar across, then the party rail, the stage and the reference drawer. -->
<div class="desk" class:drawer-open={drawerOpen}>
  <div class="top">{@render top()}</div>
  {@render rail()}
  {@render stage()}
  {@render drawer()}
</div>

<style>
  .desk {
    --rail-w: 14.5rem;
    --drawer-w: 46px;
    display: grid;
    grid-template-columns: var(--rail-w) minmax(0, 1fr) var(--drawer-w);
    grid-template-rows: auto minmax(0, 1fr);
    height: 100dvh;
    overflow: hidden;
    background: var(--bg);
    color: var(--ink);
  }

  .desk.drawer-open {
    --drawer-w: min(24rem, 40vw);
  }

  .top {
    grid-column: 1 / -1;
    min-width: 0;
  }

  @media (max-width: 1360px) {
    .desk {
      --rail-w: 12.75rem;
    }

    .desk.drawer-open {
      --drawer-w: min(21rem, 40vw);
    }
  }

  @media (max-width: 1000px) {
    .desk {
      --rail-w: 5.5rem;
    }
  }
</style>
