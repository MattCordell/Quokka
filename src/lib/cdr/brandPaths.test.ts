import { describe, expect, it } from 'vitest';
import table from './brand-paths.json';
import { lookupBrandPath } from './brandPaths';

describe('lookupBrandPath', () => {
  it.each([
    ['ORI', 'origin'],
    ['AGL', 'agl'],
    ['ENE', 'energyaustralia'],
    ['RED', 'red-energy'],
    ['ALI', 'alinta'],
    ['SUM', 'sumo-power'],
    ['AMB', 'amber'],
    ['GLO', 'globird'],
    ['DOD', 'dodo'],
  ])('maps %s to %s', (prefix, brandPath) => {
    expect(lookupBrandPath(prefix)).toBe(brandPath);
  });

  it('is case-insensitive', () => {
    expect(lookupBrandPath('sum')).toBe('sumo-power');
  });

  it('returns null for an unknown prefix', () => {
    expect(lookupBrandPath('XYZ')).toBeNull();
    expect(lookupBrandPath('')).toBeNull();
  });

  it('holds exactly the 9 retailers verified in #69 and #75, with unique prefixes', () => {
    expect(table).toHaveLength(9);
    expect(new Set(table.map((r) => r.prefix)).size).toBe(table.length);
  });

  it('stores brand paths only, not hosts (the host is one constant)', () => {
    for (const row of table) expect(row.brandPath).toMatch(/^[a-z-]+$/);
  });
});
