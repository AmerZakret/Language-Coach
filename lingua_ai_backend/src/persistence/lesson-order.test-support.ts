// Semantic differential assertions only: no assumption about Mongo natural order.
import { strict as assert } from 'node:assert';
type Summary = {
  id: string;
  level?: string | null;
  order?: number | null;
  [key: string]: unknown;
};
const weights = new Map([
  ['Beginner', 1],
  ['Elementary', 2],
  ['Pre-Intermediate', 3],
]);
export function catalogSignature(value: unknown) {
  assert.ok(Array.isArray(value));
  const groups: { key: [number, number]; members: Summary[] }[] = [];
  for (const item of value as Summary[]) {
    assert.equal(typeof item.id, 'string');
    const key: [number, number] = [
      weights.get(item.level ?? '') ?? 99,
      item.order || 0,
    ];
    const previous = groups.at(-1);
    if (previous)
      assert.ok(
        key[0] > previous.key[0] ||
          (key[0] === previous.key[0] && key[1] >= previous.key[1]),
        'Supported lesson keys must be ordered',
      );
    if (previous && previous.key[0] === key[0] && previous.key[1] === key[1])
      previous.members.push(item);
    else groups.push({ key, members: [item] });
  }
  for (const group of groups)
    group.members.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  return groups;
}
export function assertCatalogSemanticParity(actual: unknown, source: unknown) {
  assert.deepEqual(catalogSignature(actual), catalogSignature(source));
}
