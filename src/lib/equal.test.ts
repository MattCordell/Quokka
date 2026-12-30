import { describe, expect, it } from 'vitest';
import { isSameValue } from './equal';

describe('isSameValue', () => {
  it('ignores the order of object keys, at any depth', () => {
    const a = { name: 'x', supply: { general: 1, controlled: 2 } };
    const b = { supply: { controlled: 2, general: 1 }, name: 'x' };

    expect(isSameValue(a, b)).toBe(true);
  });

  it.each<[string, unknown, unknown]>([
    ['a nested value', { a: { b: 1 } }, { a: { b: 2 } }],
    ['an extra key', { a: 1 }, { a: 1, b: 2 }],
    ['a missing key', { a: 1, b: 2 }, { a: 1 }],
    ['a different key with no value', { a: undefined }, { b: undefined }],
    ['array order', ['MON', 'TUE'], ['TUE', 'MON']],
    ['array length', ['MON'], ['MON', 'TUE']],
    ['an array and an object', [1], { 0: 1 }],
    ['null and an object', null, {}],
    ['a number and a string', 1, '1'],
  ])('tells apart %s', (_what, a, b) => {
    expect(isSameValue(a, b)).toBe(false);
    expect(isSameValue(b, a)).toBe(false);
  });
});
