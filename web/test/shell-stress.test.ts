// The gallery's stress entries found four breaks in the shell's own parts; these hold the fixes.
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { createRawSnippet } from 'svelte';
import { render } from 'svelte/server';
import { describe, expect, it } from 'vitest';
import { LONG_NAME, LONG_PLACE, stress } from '../src/gallery/fixtures/stress';
import CardFrame, { CARD_STACK_REM } from '../src/shell/CardFrame.svelte';
import { dockKeyHandler } from '../src/shell/Dock.svelte';
import PartyRail from '../src/shell/PartyRail.svelte';
import TopBar from '../src/shell/TopBar.svelte';

const source = (path: string): string => readFileSync(fileURLToPath(new URL(path, import.meta.url)), 'utf8');
const text = (html: string) => createRawSnippet(() => ({ render: () => html }));

describe('the card frame stacks when its own width is narrow', () => {
  it('queries the frame, not the window, at the stacking width', () => {
    const css = source('../src/shell/CardFrame.svelte');
    expect(css).toMatch(/\.cf-frame\s*\{\s*container: cardf \/ inline-size;/);
    expect(css).toContain(`@container cardf (max-width: ${CARD_STACK_REM}rem)`);
    expect(css).toMatch(/grid-template-areas: 'head' 'body' 'acts' 'why';/);
  });

  it('keeps the slots in their fixed order inside the queried frame', () => {
    const card = stress.card;
    const { body } = render(CardFrame, {
      props: {
        kind: card.kind,
        asker: card.asker,
        seconds: card.seconds,
        what: card.what,
        irreversible: true,
        odds: text(`<span>${card.odds}</span>`),
        stakes: text(`<span>${card.stakes}</span>`),
        actions: text('<button>A</button>'),
        why: text(`<span>${card.why}</span>`),
      },
    });
    expect(body.indexOf('class="cf-frame')).toBeLessThan(body.indexOf('class="cardf'));
    const order = ['data-slot="head"', 'data-slot="what"', 'data-slot="odds"', 'data-slot="stakes"', 'data-slot="badge"', 'data-slot="actions"', 'data-slot="why"'];
    const places = order.map((slot) => body.indexOf(slot));
    expect(places.every((place) => place >= 0)).toBe(true);
    expect([...places].sort((a, b) => a - b)).toEqual(places);
  });
});

describe('the top bar', () => {
  const props = { snapshot: stress.snapshot, status: 'live' as const, error: null, onsettings: () => undefined, onswitch: () => undefined, onnew: () => undefined };

  it('gives a cut place name its full text as its title', () => {
    const { body } = render(TopBar, { props });
    const row = body.slice(0, body.indexOf('measure-box'));
    expect(row).toMatch(new RegExp(`<b class="place[^"]*" title="${LONG_PLACE}">${LONG_PLACE}</b>`));
  });

  it('keeps the hidden measuring copy inside a box that clips it to the bar', () => {
    const { body } = render(TopBar, { props });
    expect(body).toMatch(/<div class="measure-box[^"]*" aria-hidden="true"><div class="row measure/);
    expect(source('../src/shell/TopBar.svelte')).toMatch(/\.measure-box \{\s*position: absolute;\s*inset: 0;\s*overflow: clip;/);
  });
});

describe('the party rail', () => {
  it('names each member in full as its title and its accessible name', () => {
    const { body } = render(PartyRail, { props: { pc: stress.snapshot.pc, companions: stress.snapshot.companions ?? [], onselect: () => undefined } });
    expect(body).toContain(`title="${LONG_NAME}"`);
    expect(body).toMatch(new RegExp(`aria-label="[^"]*${LONG_NAME}"`));
  });

  it('wraps a long name to two lines before it is cut', () => {
    const rule = /\.who b \{([^}]*)\}/.exec(source('../src/shell/PartyRail.svelte'))?.[1] ?? '';
    expect(rule).toContain('line-clamp: 2');
    expect(rule).not.toContain('nowrap');
  });
});

describe('a keyless dock', () => {
  it('listens on the window only when it is not keyless', () => {
    const handler = (): void => undefined;
    expect(dockKeyHandler(handler, false)).toBe(handler);
    expect(dockKeyHandler(handler, true)).toBeUndefined();
  });

  it('is what the gallery mounts, while the desk keeps its keys', () => {
    expect(source('../src/gallery/demos/ShellDemo.svelte')).toContain('<Dock {cards} keyless>');
    expect(source('../src/App.svelte')).toMatch(/<Dock cards=\{dockCards\} bind:this=\{dockView\}>/);
  });
});
