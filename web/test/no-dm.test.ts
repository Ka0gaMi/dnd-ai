// The window never says "DM": the table runs itself, and the chat is named as the chat.
// Checks template text, attribute values and string literals under src; comments and identifiers do not count.
import { readdirSync, readFileSync } from 'node:fs';
import { join, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse } from 'svelte/compiler';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';

const SRC = fileURLToPath(new URL('../src', import.meta.url));
const DM = /\bDM\b/;

interface AstNode {
  type?: string;
  data?: string;
  value?: unknown;
  [key: string]: unknown;
}

/** Template text, attribute values and string literals in a component, markup and script alike. */
function svelteTexts(source: string): string[] {
  const texts: string[] = [];
  const visit = (value: unknown): void => {
    if (Array.isArray(value)) return value.forEach(visit);
    if (!value || typeof value !== 'object') return;
    const node = value as AstNode;
    if (node.type === 'Text' && typeof node.data === 'string') texts.push(node.data);
    if (node.type === 'Literal' && typeof node.value === 'string') texts.push(node.value);
    if (node.type === 'TemplateElement') texts.push((node.value as { cooked?: string; raw: string }).cooked ?? (node.value as { raw: string }).raw);
    for (const [key, child] of Object.entries(node)) {
      if (key === 'css' || key === 'metadata' || key === 'leadingComments' || key === 'trailingComments' || node.type === 'Comment') continue;
      visit(child);
    }
  };
  const ast = parse(source, { modern: true });
  visit(ast.fragment);
  visit(ast.instance);
  visit(ast.module);
  return texts;
}

/** String and template literal text in a TypeScript module. */
function tsTexts(file: string, source: string): string[] {
  const texts: string[] = [];
  const visit = (node: ts.Node): void => {
    if (ts.isStringLiteralLike(node) || ts.isTemplateLiteralToken(node)) texts.push(node.text);
    ts.forEachChild(node, visit);
  };
  visit(ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true));
  return texts;
}

/** Every "DM" a player could read under src, as `file: text`. */
function scan(): string[] {
  const found: string[] = [];
  const files = (readdirSync(SRC, { recursive: true }) as string[]).map((f) => f.split(sep).join('/')).sort();
  for (const file of files) {
    const isSvelte = file.endsWith('.svelte');
    if (!isSvelte && !file.endsWith('.ts')) continue;
    const source = readFileSync(join(SRC, file), 'utf8');
    const texts = isSvelte ? svelteTexts(source) : tsTexts(file, source);
    for (const text of texts) if (DM.test(text)) found.push(`${file}: ${text.trim()}`);
  }
  return found;
}

describe('no DM, its own rules', () => {
  it('reads text, attributes and literals, never comments or identifiers', () => {
    const component = `<script lang="ts">
  // The DM said so.
  const awaitingDm = true;
  const a = 'The DM one';
  const b = \`DM \${awaitingDm}\`;
</script>
<!-- The DM's corner -->
<p title="DM title">Ask the DM {awaitingDm ? 'DM yes' : 'no'}</p>
<style>/* DM */ p { color: red; }</style>`;
    expect(svelteTexts(component).filter((t) => DM.test(t))).toEqual(['DM title', 'Ask the DM ', 'DM yes', 'The DM one', 'DM ']);
    const module = `/** The DM's table. */\nconst awaitingDm = 'DM here';\nconst t = \`x \${awaitingDm} DM\`;\n// DM`;
    expect(tsTexts('a.ts', module).filter((t) => DM.test(t))).toEqual(['DM here', ' DM']);
  });
});

describe('no DM', () => {
  it('finds no "DM" anywhere the player reads', () => {
    expect(scan()).toEqual([]);
  });
});
