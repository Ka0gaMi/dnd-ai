<script lang="ts">
  import type { StoryArc } from '../lib/types';
  import { strings } from './strings';

  let { recaps }: { recaps: StoryArc['recaps'] } = $props();

  const words = strings.desk.chronicle;
  /** The snapshot sends closed chapters oldest first; the Chronicle reads newest first, as the Story's timeline does. */
  const chapters = $derived([...recaps].reverse());
</script>

<section>
  <h2 class="section-title">{words.title}</h2>
  {#if chapters.length === 0}
    <p class="empty">{words.empty}</p>
  {:else}
    <ol class="chapters">
      {#each chapters as recap (recap.number)}
        <li>
          <span class="label num">{words.chapter(recap.number)}</span>
          <span class="title">{recap.title}</span>
          <p class="prose muted">{recap.summary ?? words.noSummary}</p>
        </li>
      {/each}
    </ol>
  {/if}
</section>

<style>
  .chapters {
    display: grid;
    gap: 0.9rem;
    margin: 0;
    padding: 0;
    list-style: none;
  }

  .title {
    margin-left: 0.5rem;
    font-family: var(--font-display);
    color: var(--accent);
  }

  .chapters p {
    margin: 0.2rem 0 0;
  }
</style>
