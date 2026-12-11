import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { validatePlanShape } from '../plan/types';
import {
  CDS_VERSION,
  FIELD_DAILY_SUPPLY_CHARGE,
  FIELD_SINGLE_RATE_UNIT_PRICE,
  GST_MAPPING,
  dollarsToInclusiveCents,
} from './gst';
import { mapPlanDetail } from './mapper';

// Fixtures are edited as loose JSON to build variants, so `any` is deliberate here.
/* eslint-disable @typescript-eslint/no-explicit-any */
function readFixture(name: string): any {
  return JSON.parse(
    readFileSync(new URL(`../../../fixtures/cdr/${name}`, import.meta.url), 'utf-8'),
  );
}

/** Fresh single-rate response with the extras stripped, to build variants from. */
function minimalSingleRate(): any {
  const body = readFixture('single-rate-plan.json');
  const c = body.data.electricityContract;
  for (const key of ['solarFeedInTariff', 'fees', 'greenPowerCharges', 'eligibility'])
    delete c[key];
  return body;
}

describe('GST mapping table', () => {
  it('has one row per field the mapper reads, each citing the CDS version', () => {
    const fields = GST_MAPPING.map((r) => r.cdrField);
    expect(new Set(fields).size).toBe(fields.length);
    expect(fields).toContain(FIELD_DAILY_SUPPLY_CHARGE);
    expect(fields).toContain(FIELD_SINGLE_RATE_UNIT_PRICE);
    for (const row of GST_MAPPING) {
      expect(row.cdsVersion).toBe(CDS_VERSION);
      expect(row.source).not.toBe('');
    }
  });

  it('applies GST per row: exclusive fields x1.1, no rounding to whole cents', () => {
    expect(dollarsToInclusiveCents(FIELD_SINGLE_RATE_UNIT_PRICE, 0.25)).toBe(27.5);
    expect(dollarsToInclusiveCents(FIELD_DAILY_SUPPLY_CHARGE, 1)).toBe(110);
    // 0.2416 * 1.1 * 100 = 26.576 (kept to the thousandth of a cent, and free of float noise)
    expect(dollarsToInclusiveCents(FIELD_SINGLE_RATE_UNIT_PRICE, 0.2416)).toBe(26.576);
    expect(dollarsToInclusiveCents(FIELD_DAILY_SUPPLY_CHARGE, 1.6583)).toBe(182.413);
  });

  it('throws for a field with no row, so a new field cannot skip the GST decision', () => {
    expect(() => dollarsToInclusiveCents('electricityContract.somethingNew', 1)).toThrow();
  });
});

describe('mapPlanDetail: single rate', () => {
  it('maps name, retailer, usage rate and supply charge to a GST-inclusive FlatPlan', () => {
    const result = mapPlanDetail(readFixture('single-rate-plan.json'));
    if (!result.ok) throw new Error(result.message);
    expect(result.plan).toMatchObject({
      type: 'flat_rate',
      name: 'Example Single Rate Saver',
      retailer: 'Example Retailer',
      supply: { generalCentsPerDay: 110, cl1CentsPerDay: 0, cl2CentsPerDay: 0 },
      usage: { generalRateCentsPerKwh: 27.5 },
      controlledLoad: { cl1RateCentsPerKwh: 0, cl2RateCentsPerKwh: 0 },
      feedInRateCentsPerKwh: 0,
      discounts: [],
    });
  });

  it('produces a plan that passes validatePlanShape', () => {
    const result = mapPlanDetail(readFixture('single-rate-plan.json'));
    if (!result.ok) throw new Error(result.message);
    expect(validatePlanShape(result.plan)).toEqual({ ok: true, issues: [] });
  });

  it('lists every part it did not map, and none it did', () => {
    const result = mapPlanDetail(readFixture('single-rate-plan.json'));
    if (!result.ok) throw new Error(result.message);
    expect(result.notImported).toEqual([
      'Solar feed-in tariff (feed-in rate left at 0)',
      'Fees such as payment processing or late payment',
      'Green power charges',
      'Eligibility conditions',
    ]);
  });

  it('lists nothing when there is nothing extra', () => {
    const result = mapPlanDetail(minimalSingleRate());
    if (!result.ok) throw new Error(result.message);
    expect(result.notImported).toEqual([]);
  });

  it('lists controlled load, discounts, incentives and metering charges when present', () => {
    const body = minimalSingleRate();
    body.data.electricityContract.pricingModel = 'SINGLE_RATE_CONT_LOAD';
    body.data.electricityContract.controlledLoad = [{ displayName: 'CL1' }];
    body.data.electricityContract.discounts = [{ type: 'CONDITIONAL' }];
    body.data.electricityContract.incentives = [{ displayName: 'Credit' }];
    body.data.meteringCharges = [{ displayName: 'Meter' }];
    const result = mapPlanDetail(body);
    if (!result.ok) throw new Error(result.message);
    expect(result.notImported).toEqual(
      expect.arrayContaining([
        'Controlled load rates and supply charges (CL1/CL2 left at 0)',
        'Discounts (none added)',
        'Incentives such as sign-up credits',
        'Metering charges',
      ]),
    );
  });

  it('flags a field this code does not know about instead of dropping it', () => {
    const body = minimalSingleRate();
    body.data.electricityContract.brandNewThing = { x: 1 };
    body.data.surprise = ['y'];
    const result = mapPlanDetail(body);
    if (!result.ok) throw new Error(result.message);
    expect(result.notImported).toContain('Other contract detail: brandNewThing');
    expect(result.notImported).toContain('Other plan detail: surprise');
  });

  it('flags unknown fields on the tariff period, single rate and rate too', () => {
    const body = minimalSingleRate();
    const period = body.data.electricityContract.tariffPeriod[0];
    period.extraDailyCharge = '0.5000';
    period.singleRate.surcharge = '0.0100';
    period.singleRate.rates[0].peakUnitPrice = '0.3000';
    const result = mapPlanDetail(body);
    if (!result.ok) throw new Error(result.message);
    expect(result.notImported).toEqual([
      'Other tariff period detail: extraDailyCharge',
      'Other single rate detail: surcharge',
      'Other rate detail: peakUnitPrice',
    ]);
  });

  it('does not flag the descriptive fields a real response carries at those levels', () => {
    const body = minimalSingleRate();
    const period = body.data.electricityContract.tariffPeriod[0];
    period.type = 'OTHER';
    period.timeZone = 'AEST';
    period.singleRate.rates[0].measureUnit = 'KWH';
    const result = mapPlanDetail(body);
    if (!result.ok) throw new Error(result.message);
    expect(result.notImported).toEqual([]);
  });

  it('accepts a whole-year period written 03-01 to 02-28', () => {
    const body = minimalSingleRate();
    const period = body.data.electricityContract.tariffPeriod[0];
    period.startDate = '03-01';
    period.endDate = '02-28';
    expect(mapPlanDetail(body).ok).toBe(true);
    period.endDate = '02-29';
    expect(mapPlanDetail(body).ok).toBe(true);
  });

  it('does not list empty arrays', () => {
    const body = minimalSingleRate();
    body.data.electricityContract.discounts = [];
    body.data.electricityContract.fees = [];
    const result = mapPlanDetail(body);
    if (!result.ok) throw new Error(result.message);
    expect(result.notImported).toEqual([]);
  });

  it('accepts a tariff period with no dates', () => {
    const body = minimalSingleRate();
    const period = body.data.electricityContract.tariffPeriod[0];
    delete period.startDate;
    delete period.endDate;
    expect(mapPlanDetail(body).ok).toBe(true);
  });

  it('accepts a calendar-year period (01-01 to 12-31)', () => {
    const body = minimalSingleRate();
    const period = body.data.electricityContract.tariffPeriod[0];
    period.startDate = '01-01';
    period.endDate = '12-31';
    expect(mapPlanDetail(body).ok).toBe(true);
  });

  it('treats a missing brand name or display name as empty text, not a failure', () => {
    const body = minimalSingleRate();
    delete body.data.brandName;
    delete body.data.displayName;
    const result = mapPlanDetail(body);
    if (!result.ok) throw new Error(result.message);
    expect(result.plan.name).toBe('');
    expect(result.plan.retailer).toBe('');
  });
});

describe('mapPlanDetail: plans it rejects', () => {
  it('rejects time-of-use with the "not yet supported" message', () => {
    const result = mapPlanDetail(readFixture('tou-plan.json'));
    expect(result).toEqual({
      ok: false,
      kind: 'time-of-use',
      message: 'Time-of-use import is not yet supported.',
    });
  });

  it('rejects TOU even when only the pricing model says so', () => {
    const body = minimalSingleRate();
    body.data.electricityContract.pricingModel = 'TIME_OF_USE_CONT_LOAD';
    expect(mapPlanDetail(body)).toMatchObject({ ok: false, kind: 'time-of-use' });
  });

  it('rejects more than one tariff period (seasonal)', () => {
    const body = minimalSingleRate();
    const periods = body.data.electricityContract.tariffPeriod;
    periods.push(structuredClone(periods[0]));
    expect(mapPlanDetail(body)).toMatchObject({ ok: false, kind: 'unsupported' });
  });

  it('rejects a single period that covers only part of the year', () => {
    const body = minimalSingleRate();
    const period = body.data.electricityContract.tariffPeriod[0];
    period.startDate = '11-01';
    period.endDate = '03-31';
    expect(mapPlanDetail(body)).toMatchObject({ ok: false, kind: 'unsupported' });
  });

  it('rejects stepped rates (more than one rate, or a rate with a volume)', () => {
    const many = minimalSingleRate();
    many.data.electricityContract.tariffPeriod[0].singleRate.rates = [
      { unitPrice: '0.2000', volume: 10 },
      { unitPrice: '0.3000' },
    ];
    expect(mapPlanDetail(many)).toMatchObject({ ok: false, kind: 'unsupported' });

    const volume = minimalSingleRate();
    volume.data.electricityContract.tariffPeriod[0].singleRate.rates = [
      { unitPrice: '0.2000', volume: 10 },
    ];
    expect(mapPlanDetail(volume)).toMatchObject({ ok: false, kind: 'unsupported' });
  });

  it('rejects demand charges, banded supply charges, and flexible pricing', () => {
    const demand = minimalSingleRate();
    demand.data.electricityContract.tariffPeriod[0].rateBlockUType = 'demandCharges';
    expect(mapPlanDetail(demand)).toMatchObject({ ok: false, kind: 'unsupported' });

    const banded = minimalSingleRate();
    banded.data.electricityContract.tariffPeriod[0].dailySupplyChargeType = 'BAND';
    expect(mapPlanDetail(banded)).toMatchObject({ ok: false, kind: 'unsupported' });

    const flexible = minimalSingleRate();
    flexible.data.electricityContract.pricingModel = 'FLEXIBLE';
    expect(mapPlanDetail(flexible)).toMatchObject({ ok: false, kind: 'unsupported' });
  });

  it('rejects gas-only plans', () => {
    const body = minimalSingleRate();
    body.data.fuelType = 'GAS';
    expect(mapPlanDetail(body)).toMatchObject({ ok: false, kind: 'unsupported' });
  });

  it('rejects a rate not priced per kWh', () => {
    const body = minimalSingleRate();
    body.data.electricityContract.tariffPeriod[0].singleRate.rates[0].measureUnit = 'DAYS';
    expect(mapPlanDetail(body)).toMatchObject({ ok: false, kind: 'unexpected' });
  });

  it.each([
    ['null', null],
    ['an array', []],
    ['no data', {}],
    ['data without a contract', { data: { fuelType: 'ELECTRICITY' } }],
    ['an empty tariff period list', { data: { electricityContract: { tariffPeriod: [] } } }],
  ])('rejects %s as unexpected', (_label, body) => {
    expect(mapPlanDetail(body)).toMatchObject({ ok: false, kind: 'unexpected' });
  });

  it.each([
    ['unitPrice', '0.2500', 'abc'],
    ['unitPrice', '0.2500', ''],
    ['unitPrice', '0.2500', '-0.1'],
    ['unitPrice', '0.2500', undefined],
  ])('rejects a bad %s value (%j -> %j)', (_field, _good, bad) => {
    const body = minimalSingleRate();
    body.data.electricityContract.tariffPeriod[0].singleRate.rates[0].unitPrice = bad;
    expect(mapPlanDetail(body)).toMatchObject({ ok: false, kind: 'unexpected' });
  });

  it('rejects a bad daily supply charge', () => {
    for (const bad of ['abc', undefined, 1.5 /* number, not an AmountString */]) {
      const body = minimalSingleRate();
      body.data.electricityContract.tariffPeriod[0].dailySupplyCharge = bad;
      expect(mapPlanDetail(body)).toMatchObject({ ok: false, kind: 'unexpected' });
    }
  });
});
