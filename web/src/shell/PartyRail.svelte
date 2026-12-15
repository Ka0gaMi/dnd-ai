<script module lang="ts">
  import type { PartyMember, Pc } from '../lib/types';

  export interface RailMember {
    key: string;
    /** The character's id, where the snapshot carries one; a companion's opens its sheet. */
    id: number | null;
    name: string | null;
    you: boolean;
    portrait: string | null;
    hp: number | null;
    max: number | null;
    conditions: string[];
    /** The sheet's status, where it has one: "dead" once a character has died. */
    status: string | null;
  }

  /** The party as the rail shows it: the player character first, then each companion, from the snapshot alone. */
  export function railMembers(pc: Pc | null, companions: PartyMember[]): RailMember[] {
    const list = (value: string[] | null | undefined): string[] => (Array.isArray(value) ? value : []);
    const members: RailMember[] = [];
    if (pc) {
      members.push({
        key: 'pc',
        id: pc.id ?? null,
        name: pc.name ?? null,
        you: true,
        portrait: pc.portrait_path ?? null,
        hp: pc.hp_current ?? null,
        max: pc.hp_max ?? null,
        conditions: list(pc.conditions),
        status: pc.status ?? null,
      });
    }
    for (const member of companions) {
      members.push({
        key: `companion-${member.id}`,
        id: member.id,
        name: member.name,
        you: false,
        portrait: member.portrait_path ?? null,
        hp: member.hp_current,
        max: member.hp_max,
        conditions: list(member.conditions),
        status: member.status ?? null,
      });
    }
    return members;
  }

  /** The rail's errand for a member: the player character's own sheet in the drawer, a companion's sheet by its id. */
  export function openMember(member: RailMember, open: { own: () => void; companion: (id: number) => void }): void {
    if (member.you) open.own();
    else if (member.id !== null) open.companion(member.id);
  }
</script>

<script lang="ts">
  import { railState } from '../lib/fallen';
  import { strings } from './strings';

  let {
    pc,
    companions,
    onselect,
  }: {
    pc: Pc | null;
    companions: PartyMember[];
    /** A member was chosen: the desk opens that member's sheet. */
    onselect: (member: RailMember) => void;
  } = $props();

  const words = strings.desk.rail;
  const members = $derived(railMembers(pc, companions));

  const percent = (member: RailMember): number =>
    member.max ? Math.max(0, Math.min(100, ((member.hp ?? 0) / member.max) * 100)) : 0;
</script>

<aside class="rail scroll" aria-label={words.label}>
  <h2 class="eyebrow">{words.label}</h2>
  {#each members as member (member.key)}
    {@const name = member.name ?? words.noName}
    {@const fill = percent(member)}
    {@const fallen = railState(member)}
    <button type="button" class="member" class:you={member.you} aria-label={words.open(name)} title={name} onclick={() => onselect(member)}>
      {#if member.portrait}
        <img class="face" src={member.portrait} alt="" width="36" height="36" />
      {:else}
        <span class="face monogram" aria-hidden="true">{name.slice(0, 1)}</span>
      {/if}
      <span class="who">
        <b>{name}</b>
        {#if member.you}<span class="you-word">{words.you}</span>{/if}
      </span>
      <span class="hp">
        <span class="eyebrow">{words.hp}</span>
        <span class="num">{member.hp ?? '—'} / {member.max ?? '—'}</span>
      </span>
      {#if fallen}<span class="fallen chip bad">{fallen === 'dead' ? words.dead : words.down}</span>{/if}
      <span class="bar" aria-hidden="true"><i style="width: {fill}%" class:low={fill < 50}></i></span>
      {#if member.conditions.length > 0}
        <span class="conditions">
          {#each member.conditions as condition (condition)}
            <span class="chip bad">{condition}</span>
          {/each}
        </span>
      {/if}
    </button>
  {/each}
</aside>

<style>
  .rail {
    display: flex;
    flex-direction: column;
    gap: 0.5rem;
    min-height: 0;
    overflow: auto;
    padding: 0.7rem 0.6rem;
    background: var(--surface-2);
    border-right: 1px solid var(--line);
    font-family: var(--font-ui);
  }

  .eyebrow {
    margin: 0 0.2rem;
    font: 600 0.72rem/1.2 var(--font-ui);
    letter-spacing: 0.08em;
    text-transform: uppercase;
    color: var(--ink-3);
  }

  .member {
    display: grid;
    grid-template-columns: 36px minmax(0, 1fr);
    gap: 0.25rem 0.55rem;
    width: 100%;
    padding: 0.5rem;
    text-align: left;
    color: var(--ink);
    background: var(--surface);
    border: 1px solid var(--line);
    border-radius: 10px;
  }

  .member:hover {
    color: var(--ink);
    border-color: var(--accent);
  }

  .member.you {
    border-color: var(--accent);
    box-shadow: inset 3px 0 0 var(--accent);
  }

  .face {
    width: 36px;
    height: 36px;
    border-radius: 50%;
    object-fit: cover;
    box-shadow: 0 0 0 1px var(--line-strong);
  }

  .monogram {
    display: grid;
    place-items: center;
    font: 600 1rem var(--font-prose);
    color: var(--ink-2);
    background: var(--bg);
  }

  .who {
    display: flex;
    flex-direction: column;
    justify-content: center;
    min-width: 0;
  }

  /* A long name wraps to a second line before it is cut; the button's title and label carry it whole. */
  .who b {
    display: -webkit-box;
    -webkit-box-orient: vertical;
    -webkit-line-clamp: 2;
    line-clamp: 2;
    overflow: hidden;
    overflow-wrap: anywhere;
  }

  .you-word {
    font-size: 0.75rem;
    color: var(--ink-3);
  }

  .hp {
    grid-column: 1 / -1;
    display: flex;
    justify-content: space-between;
    font-size: 0.78rem;
  }

  .hp .eyebrow {
    margin: 0;
  }

  .bar {
    grid-column: 1 / -1;
    height: 6px;
    border-radius: 3px;
    background: var(--surface-2);
    overflow: hidden;
  }

  .bar i {
    display: block;
    height: 100%;
    background: var(--good);
  }

  .bar i.low {
    background: var(--warn);
  }

  /* Down or dead, said in a word beside the bar so colour is never the only sign. */
  .fallen {
    grid-column: 1 / -1;
    justify-self: start;
    font-weight: 600;
  }

  .conditions {
    grid-column: 1 / -1;
    display: flex;
    flex-wrap: wrap;
    gap: 0.25rem;
  }

  /* A narrow window keeps each face, its hit points and its conditions; the name stays as the button's own label. */
  @media (max-width: 1000px) {
    .rail {
      padding: 0.6rem 0.35rem;
    }

    .member {
      grid-template-columns: 1fr;
      justify-items: center;
      padding: 0.4rem 0.3rem;
    }

    .who,
    .hp .eyebrow {
      display: none;
    }

    .hp {
      flex-wrap: wrap;
      justify-content: center;
      font-size: 0.68rem;
    }

    .member {
      min-width: 0;
    }

    .conditions .chip {
      display: block;
      max-width: 100%;
      overflow: hidden;
      text-overflow: ellipsis;
    }
  }
</style>
