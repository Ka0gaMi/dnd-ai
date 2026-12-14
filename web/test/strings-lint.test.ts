// No new literal text in the window's markup: words the player reads live in src/shell/strings.
// Files that still hold some are a ratcheted baseline in test/fixtures/strings-baseline.json, which may only shrink.
import { readdirSync, readFileSync } from 'node:fs';
import { join, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse } from 'svelte/compiler';
import { describe, expect, it } from 'vitest';

const WEB = fileURLToPath(new URL('..', import.meta.url));
const BASELINE = fileURLToPath(new URL('./fixtures/strings-baseline.json', import.meta.url));

/** Attributes whose literal value the player reads or hears. */
const READ_ATTRIBUTES = new Set(['placeholder', 'title', 'aria-label', 'alt']);
const LETTER = /\p{L}/u;

type Counts = Record<string, number>;

interface AstNode {
  type?: string;
  data?: string;
  name?: string;
  value?: unknown;
  attributes?: AstNode[];
  [key: string]: unknown;
}

/** Template text nodes with letters, plus literal read-aloud attribute values, in one component's markup. */
function countLiterals(source: string): number {
  let count = 0;
  const visit = (value: unknown): void => {
    if (Array.isArray(value)) return value.forEach(visit);
    if (!value || typeof value !== 'object') return;
    const node = value as AstNode;
    if (node.type === 'Text' && LETTER.test(node.data ?? '')) count++;
    for (const attribute of node.attributes ?? []) {
      if (attribute.type !== 'Attribute' || !READ_ATTRIBUTES.has(attribute.name ?? '')) continue;
      const parts = Array.isArray(attribute.value) ? (attribute.value as AstNode[]) : [];
      if (parts.some((part) => part.type === 'Text' && LETTER.test(part.data ?? ''))) count++;
    }
    for (const [key, child] of Object.entries(node)) {
      if (key !== 'attributes' && key !== 'metadata') visit(child);
    }
  };
  visit(parse(source, { modern: true }).fragment);
  return count;
}

/** Every .svelte file under web/src with any literal text, keyed by its path from web/. */
function scan(): Counts {
  const counts: Counts = {};
  const files = (readdirSync(join(WEB, 'src'), { recursive: true }) as string[]).filter((f) => f.endsWith('.svelte'));
  for (const file of files.map((f) => f.split(sep).join('/')).sort()) {
    const count = countLiterals(readFileSync(join(WEB, 'src', file), 'utf8'));
    if (count > 0) counts[`src/${file}`] = count;
  }
  return counts;
}

/** Files whose count grew past the baseline, or new files with any. */
function grown(counts: Counts, baseline: Counts): string[] {
  return Object.entries(counts)
    .filter(([file, count]) => count > (baseline[file] ?? 0))
    .map(([file, count]) => `${file}: ${count} (baseline ${baseline[file] ?? 0})`);
}

/** Baseline entries above today's count: lower them so the ratchet holds. */
function stale(counts: Counts, baseline: Counts): string[] {
  return Object.entries(baseline)
    .filter(([file, count]) => (counts[file] ?? 0) < count)
    .map(([file, count]) => `${file}: ${counts[file] ?? 0} (baseline ${count})`);
}

describe('strings lint, its own rules', () => {
  it('counts template text and read-aloud attributes, not code or styles', () => {
    const source = `<script>const label = 'Not counted';</script>
<p title="Roll {n}" aria-label={label} class="big">Hello {name}</p>
{#if open}<Help alt="A map" />  {n} · {/if}
<input placeholder="Search" />
<style>p { content: 'x'; }</style>`;
    expect(countLiterals(source)).toBe(4);
  });

  it('fails a grown count and a new file with literal text, and asks a shrunk one to lower the baseline', () => {
    const baseline = { 'src/A.svelte': 3 };
    expect(grown({ 'src/A.svelte': 3 }, baseline)).toEqual([]);
    expect(grown({ 'src/A.svelte': 4 }, baseline)).toEqual(['src/A.svelte: 4 (baseline 3)']);
    expect(grown({ 'src/A.svelte': 3, 'src/B.svelte': 1 }, baseline)).toEqual(['src/B.svelte: 1 (baseline 0)']);
    expect(stale({ 'src/A.svelte': 2 }, baseline)).toEqual(['src/A.svelte: 2 (baseline 3)']);
    expect(stale({}, baseline)).toEqual(['src/A.svelte: 0 (baseline 3)']);
  });
});

describe('strings lint', () => {
  const counts = scan();
  const baseline = JSON.parse(readFileSync(BASELINE, 'utf8')) as Counts;

  it('finds no literal text beyond the baseline', () => {
    expect(grown(counts, baseline), 'Put the words in src/shell/strings; do not grow the baseline.').toEqual([]);
  });

  it('keeps the baseline as low as the code', () => {
    expect(stale(counts, baseline), 'Lower these in test/fixtures/strings-baseline.json.').toEqual([]);
  });
});
