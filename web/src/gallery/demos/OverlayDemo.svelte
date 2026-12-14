<script lang="ts">
  import { strings } from '../../shell/strings';
  import { openOverlay, type OverlayRequest } from '../overlays.svelte';

  /** One of the dialogs the gallery mounts once: this entry only opens it on its own fixture. */
  let { request }: { request: OverlayRequest } = $props();

  const words = strings.gallery.overlay;
</script>

<div class="overlay">
  <p>{words.note}</p>
  <button type="button" onclick={() => openOverlay(request)}>{words.open}</button>
</div>

<style>
  .overlay {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 0.6rem;
    padding: 0.75rem;
    color: var(--ink-2);
    font-family: var(--font-ui);
    font-size: 0.85rem;
  }

  p {
    margin: 0;
  }
</style>
