/** The names inside `{braces}` in a message template. */
export type Slots<T extends string> = T extends `${string}{${infer Name}}${infer Rest}` ? Name | Slots<Rest> : never;

type Values<T extends string> = Record<Slots<T>, string | number>;

/** Fills each `{name}` in a template from `values`; a slot without a value is left as written. */
export function fill<T extends string>(template: T, values: Values<T>): string {
  return fillSlots(template, values);
}

function fillSlots(template: string, values: Record<string, string | number>): string {
  return template.replace(/\{(\w+)\}/g, (slot, name: string) => (Object.hasOwn(values, name) ? String(values[name]) : slot));
}

/** The plural forms one message needs in English; a second language adds the categories it uses. */
export interface PluralForms {
  one: string;
  other: string;
}

const rules = new Intl.PluralRules('en');

/** Picks the form for `count` and fills its slots, `{count}` included. */
export function plural(count: number, forms: PluralForms, values: Record<string, string | number> = {}): string {
  const form = rules.select(count) === 'one' ? forms.one : forms.other;
  return fillSlots(form, { ...values, count });
}
