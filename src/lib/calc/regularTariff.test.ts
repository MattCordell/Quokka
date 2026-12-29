/**
 * ADR-0019: a $0 controlled load usage rate means the plan does not offer controlled load, so
 * that usage is billed on the regular tariff and no controlled load supply charge applies.
 */
import { describe, expect, it } from 'vitest';
import { computeFlatBill } from './flat';
import { aggregateWeek, computeTouBill, needsControlledLoadWeek, priceTouBill } from './tou';
import { aggregateUsage } from './aggregate';
import { computeCalibration } from './calibration';
import {
  ANNUAL_DAYS,
  expectedDaysByDow,
  missingDaysOfWeek,
  scaleCategoryUsage,
  scaleWeek,
} from './billingPeriod';
import { CalcError } from './types';
import type { NmiData, Register } from '../nem12';
import type { RegisterMapping } from '../mapping/types';
import type { FlatPlan, TouPlan } from '../plan/types';

/** A half-hourly register reading `kwhPerSlot` all day on each date. */
function register(registerId: string, dates: string[], kwhPerSlot: number): Register {
  return {
    nmi: '6407000000',
    registerId,
    nmiSuffix: registerId,
    meterSerial: 'METER01',
    uom: 'kWh',
    intervalLength: 30,
    intervalsPerDay: 48,
    days: dates.map((date) => ({
      date,
      values: new Array(48).fill(kwhPerSlot),
      quality: new Array(48).fill('A'),
    })),
    totalKwh: 0,
  };
}

function nmiData(...registers: Register[]): NmiData {
  return {
    nmi: '6407000000',
    registers,
    firstDate: '20250701',
    lastDate: '20250702',
    dayCount: 2,
  };
}

const TUE = '20250701';
const WED = '20250702';
const period = { start: '2025-07-01', end: '2025-07-01' };

// E1 General 24 kWh a day, E3 controlled load 12 kWh a day.
const usage = nmiData(register('E1', [TUE], 0.5), register('E3', [TUE], 0.25));
const mapping: RegisterMapping = {
  nmi: '6407000000',
  registers: { E1: 'General', E3: 'ControlledLoad' },
};

const base = {
  id: 'p',
  name: 'Plan',
  retailer: 'Test Co',
  supply: { generalCentsPerDay: 100, controlledLoadCentsPerDay: 7 },
  controlledLoad: { rateCentsPerKwh: 0 },
  feedInRateCentsPerKwh: 0,
  discounts: [],
};

function flatPlan(overrides: Partial<FlatPlan> = {}): FlatPlan {
  return { ...base, type: 'flat_rate', usage: { generalRateCentsPerKwh: 30 }, ...overrides };
}

const ALL_DAYS = ['MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT', 'SUN'] as const;

function touPlan(overrides: Partial<TouPlan> = {}): TouPlan {
  return {
    ...base,
    type: 'time_of_use',
    touBands: [
      {
        label: 'Peak',
        startTime: '16:00',
        endTime: '21:00',
        rateCentsPerKwh: 50,
        days: [...ALL_DAYS],
      },
      {
        label: 'Off-peak',
        startTime: '21:00',
        endTime: '16:00',
        rateCentsPerKwh: 25,
        days: [...ALL_DAYS],
      },
    ],
    ...overrides,
  };
}

describe('a $0 controlled load rate on a flat plan', () => {
  it('prices the usage at the general rate, on its own line, with no supply charge', () => {
    const bill = computeFlatBill(flatPlan(), usage, mapping, period);

    expect(bill.controlledLoadApplicable).toBe(true);
    expect(bill.controlledLoadPricing).toBe('regularTariff');
    expect(bill.controlledLoadCents).toBe(12 * 30);
    expect(bill.controlledLoadBands).toBeUndefined();
    expect(bill.generalUsageCents).toBe(24 * 30);
    expect(bill.supplyCents).toBe(100);
    expect(bill.guaranteedTotalCents).toBe(100 + 24 * 30 + 12 * 30);
  });

  it('counts the fallback cost as usage for discounts (ADR-0007)', () => {
    const plan = flatPlan({
      discounts: [{ id: 'd', label: '', kind: 'guaranteed', percent: 10, components: ['usage'] }],
    });

    const bill = computeFlatBill(plan, usage, mapping, period);

    expect(bill.discountLines[0].baseCents).toBe(36 * 30);
  });

  it('still uses the controlled load rate when only the supply charge is $0', () => {
    const plan = flatPlan({
      supply: { generalCentsPerDay: 100, controlledLoadCentsPerDay: 0 },
      controlledLoad: { rateCentsPerKwh: 20 },
    });

    const bill = computeFlatBill(plan, usage, mapping, period);

    expect(bill.controlledLoadPricing).toBe('controlledLoadRate');
    expect(bill.controlledLoadCents).toBe(12 * 20);
    expect(bill.supplyCents).toBe(100);
  });

  it('is not marked as regular tariff when no register is mapped (ADR-0002)', () => {
    const bill = computeFlatBill(
      flatPlan(),
      usage,
      { ...mapping, registers: { E1: 'General', E3: 'Ignore' } },
      period,
    );

    expect(bill.controlledLoadApplicable).toBe(false);
    expect(bill.controlledLoadPricing).toBe('controlledLoadRate');
    expect(bill.controlledLoadCents).toBe(0);
  });

  it('applies to a manually entered bill too', () => {
    const { bill } = computeCalibration(flatPlan(), {
      period,
      generalKwh: 24,
      controlledLoadKwh: 12,
      controlledLoadCircuits: 2,
      feedInKwh: 0,
      actualCents: 1180,
    });

    expect(bill.controlledLoadPricing).toBe('regularTariff');
    expect(bill.controlledLoadCents).toBe(360);
    expect(bill.supplyCents).toBe(100);
    expect(bill.guaranteedTotalCents).toBe(1180);
  });
});

describe('a $0 controlled load rate on a TOU plan', () => {
  it('prices the usage by the band for the time it was used', () => {
    const bill = computeTouBill(touPlan(), usage, mapping, period);

    // 0.25 kWh a slot: 10 slots of peak (2.5 kWh), 38 of off-peak (9.5 kWh).
    expect(bill.controlledLoadBands).toEqual([
      { label: 'Peak', kwh: 2.5, rateCentsPerKwh: 50, cents: 125 },
      { label: 'Off-peak', kwh: 9.5, rateCentsPerKwh: 25, cents: 237.5 },
    ]);
    expect(bill.controlledLoadCents).toBe(362.5);
    expect(bill.controlledLoadPricing).toBe('regularTariff');
    // General stays on its own line and bands.
    expect(bill.bands?.map((b) => b.kwh)).toEqual([5, 19]);
    expect(bill.generalUsageCents).toBe(725);
    expect(bill.supplyCents).toBe(100);
  });

  it('totals the same as the usage mapped to General', () => {
    const asGeneral = computeTouBill(
      touPlan(),
      usage,
      { ...mapping, registers: { E1: 'General', E3: 'General' } },
      period,
    );

    const bill = computeTouBill(touPlan(), usage, mapping, period);

    expect(bill.preDiscountCents).toBe(asGeneral.preDiscountCents);
  });

  it('refuses to price without the Controlled Load week rather than billing it as free', () => {
    const agg = aggregateUsage(usage, mapping, period);
    const general = aggregateWeek(usage, mapping, period, 'General').week;

    expect(needsControlledLoadWeek(touPlan(), agg)).toBe(true);
    expect(() => priceTouBill(touPlan(), agg, general, 1, period)).toThrow(CalcError);
  });

  it('needs no Controlled Load week when the plan has a rate, even for an 18-minute meter', () => {
    const odd: Register = {
      ...register('E3', [TUE], 0.25),
      intervalLength: 18,
      intervalsPerDay: 80,
    };
    const oddUsage = nmiData(register('E1', [TUE], 0.5), odd);
    const withRate = touPlan({ controlledLoad: { rateCentsPerKwh: 20 } });

    expect(() => computeTouBill(withRate, oddUsage, mapping, period)).not.toThrow();
    expect(() => computeTouBill(touPlan(), oddUsage, mapping, period)).toThrow(CalcError);
  });

  it('scales each day of the week from its own samples in an annual estimate (ADR-0006)', () => {
    // Controlled load ran on the Tuesday and Wednesday; General only needs to exist.
    const twoDays = nmiData(register('E1', [TUE, WED], 0.5), register('E3', [TUE, WED], 0.25));
    const annual = { start: '2025-07-01', end: '2025-07-02' };
    const { week, daysByDow } = aggregateWeek(twoDays, mapping, annual, 'ControlledLoad');
    const expected = expectedDaysByDow(annual);

    const bill = priceTouBill(
      touPlan(),
      scaleCategoryUsage(aggregateUsage(twoDays, mapping, annual)),
      scaleWeek(aggregateWeek(twoDays, mapping, annual, 'General').week, daysByDow, expected),
      ANNUAL_DAYS,
      annual,
      null,
      scaleWeek(week, daysByDow, expected),
    );

    const days = expected.TUE + expected.WED;
    expect(bill.controlledLoadCents).toBeCloseTo(days * 362.5, 6);
    expect(missingDaysOfWeek(daysByDow)).toEqual(['MON', 'THU', 'FRI', 'SAT', 'SUN']);
  });
});
