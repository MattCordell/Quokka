import { describe, expect, it } from 'vitest';
import { migratePlan } from './migrate';
import { validatePlanShape } from './types';

/** A plan as version 1 saved and exported it, with separate CL1 and CL2 fields. */
function v1Plan(rates: [unknown, unknown], charges: [unknown, unknown] = [5, 5]) {
  return {
    id: 'p1',
    name: 'Old plan',
    retailer: 'Test Co',
    type: 'flat_rate',
    supply: { generalCentsPerDay: 100, cl1CentsPerDay: charges[0], cl2CentsPerDay: charges[1] },
    usage: { generalRateCentsPerKwh: 30 },
    controlledLoad: { cl1RateCentsPerKwh: rates[0], cl2RateCentsPerKwh: rates[1] },
    feedInRateCentsPerKwh: 5,
    discounts: [],
  };
}

describe('migratePlan (ADR-0019)', () => {
  it('moves equal values into the single fields without reporting anything', () => {
    const { plan, merged } = migratePlan(v1Plan([20, 20]));

    expect(plan).toMatchObject({
      supply: { generalCentsPerDay: 100, controlledLoadCentsPerDay: 5 },
      controlledLoad: { rateCentsPerKwh: 20 },
    });
    expect(Object.keys((plan as ReturnType<typeof v1Plan>).supply)).toEqual([
      'generalCentsPerDay',
      'controlledLoadCentsPerDay',
    ]);
    expect(Object.keys((plan as ReturnType<typeof v1Plan>).controlledLoad)).toEqual([
      'rateCentsPerKwh',
    ]);
    expect(merged).toEqual([]);
    expect(validatePlanShape(plan).ok).toBe(true);
  });

  it('keeps the higher rate and, separately, the higher supply charge', () => {
    const { plan, merged } = migratePlan(v1Plan([18, 22], [11, 5]));

    expect(plan).toMatchObject({
      supply: { controlledLoadCentsPerDay: 11 },
      controlledLoad: { rateCentsPerKwh: 22 },
    });
    expect(merged).toEqual([
      { field: 'rate', cl1: 18, cl2: 22, kept: 22 },
      { field: 'supply', cl1: 11, cl2: 5, kept: 11 },
    ]);
  });

  it('keeps a real rate entered beside a 0', () => {
    expect(migratePlan(v1Plan([0, 19])).plan).toMatchObject({
      controlledLoad: { rateCentsPerKwh: 19 },
    });
    expect(migratePlan(v1Plan([19, 0])).plan).toMatchObject({
      controlledLoad: { rateCentsPerKwh: 19 },
    });
  });

  it.each([
    ['a string', 'oops'],
    ['null', null],
    ['missing', undefined],
  ])('leaves a plan invalid when an old value is %s, rather than using 0', (_name, bad) => {
    for (const rates of [
      [bad, 20],
      [20, bad],
    ] as [unknown, unknown][]) {
      expect(validatePlanShape(migratePlan(v1Plan(rates)).plan).ok).toBe(false);
      expect(validatePlanShape(migratePlan(v1Plan([20, 20], rates)).plan).ok).toBe(false);
    }
  });

  it('returns a current plan, and anything that is not a plan, untouched', () => {
    const current = migratePlan(v1Plan([20, 20])).plan;
    expect(migratePlan(current).plan).toBe(current);
    for (const junk of [null, 'x', 3, []]) expect(migratePlan(junk).plan).toBe(junk);
  });

  it('does not overwrite a new field with an old one', () => {
    const mixed = {
      ...v1Plan([1, 2]),
      controlledLoad: { rateCentsPerKwh: 9, cl1RateCentsPerKwh: 1 },
    };
    expect(migratePlan(mixed).plan).toMatchObject({
      controlledLoad: { rateCentsPerKwh: 9, cl1RateCentsPerKwh: 1 },
    });
  });
});
