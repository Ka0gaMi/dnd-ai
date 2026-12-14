<script lang="ts">
  import { buildHash, type Crumb, type Route } from './router';
  import { strings } from './strings';

  let { crumbs, onnavigate }: { crumbs: Crumb[]; onnavigate: (route: Route) => void } = $props();

  /** A link the browser can still open elsewhere; a plain click stays in the window's own history. */
  function follow(event: MouseEvent, route: Route): void {
    if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    onnavigate(route);
  }
</script>

<nav class="trail" aria-label={strings.desk.trail.label}>
  <ol>
    {#each crumbs as crumb, index (index)}
      <li>
        {#if crumb.route}
          {@const route = crumb.route}
          <a href={buildHash(route)} onclick={(event) => follow(event, route)}>{crumb.label}</a>
        {:else}
          <span aria-current="page">{crumb.label}</span>
        {/if}
      </li>
    {/each}
  </ol>
</nav>

<style>
  .trail {
    flex: none;
    padding: 0.35rem 1.15rem;
    background: var(--surface);
    font-family: var(--font-ui);
    font-size: 0.8rem;
  }

  ol {
    display: flex;
    flex-wrap: wrap;
    gap: 0.3rem;
    margin: 0;
    padding: 0;
    list-style: none;
  }

  li + li::before {
    content: '›';
    margin-right: 0.3rem;
    color: var(--ink-3);
  }

  a {
    color: var(--ink-2);
  }

  [aria-current] {
    color: var(--ink);
    font-weight: 600;
  }
</style>
