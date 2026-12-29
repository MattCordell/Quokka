import { describe, expect, it } from 'vitest';
import table from './brand-paths.json';
import { listRetailers, lookupBrandPath } from './brandPaths';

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
    ['1ST', '1st-energy'],
    ['COV', 'covau'],
    ['DIA', 'diamond'],
    ['ELU', 'energy-locals-urban'],
    ['ENG', 'engie'],
    ['ERC', 'erc-energy'],
    ['ERG', 'ergon'],
    ['FEA', 'flipped'],
    ['FP1', 'flow-power'],
    ['FXP', 'future-x'],
    ['KOG', 'kogan'],
    ['MOM', 'momentum'],
    ['NTR', 'nectr'],
    ['NEX', 'next-business'],
    ['OVO', 'ovo-energy'],
    ['PSH', 'powershop'],
    ['SLV', 'silver-asset'],
    ['TAN', 'tango'],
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

  it('holds exactly the 27 retailers confirmed for #69, #75 and #79, with no duplicates', () => {
    expect(table).toHaveLength(27);
    expect(new Set(table.map((r) => r.prefix)).size).toBe(table.length);
    expect(new Set(table.map((r) => r.brandPath)).size).toBe(table.length);
    expect(new Set(table.map((r) => r.name)).size).toBe(table.length);
  });

  it('stores brand paths only, not hosts (the host is one constant)', () => {
    for (const row of table) expect(row.brandPath).toMatch(/^[a-z0-9-]+$/);
  });
});

describe('listRetailers', () => {
  it('lists every retailer with a display name', () => {
    const retailers = listRetailers();
    expect(retailers).toHaveLength(table.length);
    for (const r of retailers) expect(r.name.trim()).not.toBe('');
  });

  it('sorts by display name, ignoring case', () => {
    const names = listRetailers().map((r) => r.name);
    expect(names.slice(0, 4)).toEqual(['1st Energy', 'AGL', 'Alinta Energy', 'Amber Electric']);
    expect(names.indexOf('ENGIE')).toBeLessThan(names.indexOf('ERC Energy'));
    expect(names.indexOf('ERC Energy')).toBeLessThan(names.indexOf('Ergon Energy'));
    expect(names.at(-1)).toBe('Tango Energy');
  });

  it('returns a copy, so a caller cannot reorder the table', () => {
    listRetailers().reverse();
    expect(listRetailers()[0].name).toBe('1st Energy');
  });
});
