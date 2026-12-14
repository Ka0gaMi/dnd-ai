<script lang="ts">
  import Entity from '../components/Entity.svelte';
  import { getEntity } from '../lib/api';
  import { pageKindOf, type Route } from './router';

  let {
    campaignId,
    entityId,
    version,
    showSecrets,
    onnavigate,
    onback,
  }: {
    campaignId: number;
    entityId: number;
    version: number;
    showSecrets: boolean;
    onnavigate: (route: Route) => void;
    onback: () => void;
  } = $props();

  /** A name on the page opens that entry's own page; its kind comes from the same entry the page reads. */
  function pick(id: number): void {
    getEntity(campaignId, id)
      .then((entity) => pageKindOf(entity.kind))
      .catch(() => 'entry' as const)
      .then((kind) => onnavigate({ name: 'page', campaign: campaignId, kind, id }));
  }
</script>

<section class="page">
  <Entity {campaignId} {entityId} {version} {showSecrets} onpick={pick} {onback} />
</section>
