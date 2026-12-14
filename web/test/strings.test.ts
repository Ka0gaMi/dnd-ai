import { describe, expect, it } from 'vitest';
import { fill, plural, strings, type Strings } from '../src/shell/strings';

describe('strings table', () => {
  it('resolves a key', () => {
    expect(strings.shell.appName).toBe('DnD AI');
    expect(strings.shell.theme.dark).toBe('Dark');
  });

  it('interpolates named slots', () => {
    expect(strings.shell.windowTitle('Westmarch')).toBe('Westmarch · DnD AI');
    expect(fill('{who} rolls {n}', { who: 'Sera', n: 17 })).toBe('Sera rolls 17');
  });

  it('picks the plural form', () => {
    expect(strings.shell.newItems(1)).toBe('1 new item');
    expect(strings.shell.newItems(0)).toBe('0 new items');
    expect(strings.shell.newItems(3)).toBe('3 new items');
    expect(plural(2, { one: '{count} {kind}', other: '{count} {kind}s' }, { kind: 'goblin' })).toBe('2 goblins');
  });

  it('makes a wrong key or a missing slot a type error', () => {
    // @ts-expect-error a misspelt key does not compile
    expect(strings.shell.appNmae).toBeUndefined();
    // @ts-expect-error a missing area does not compile
    expect(strings.nowhere).toBeUndefined();
    // @ts-expect-error a template slot without a value does not compile
    expect(fill('{who} waits', {})).toBe('{who} waits');
  });

  it('types a second table key for key', () => {
    // @ts-expect-error a table missing a key is not a Strings table
    const partial: Strings = { shell: { appName: 'DnD AI' } };
    expect(partial.shell.appName).toBe('DnD AI');
  });
});
