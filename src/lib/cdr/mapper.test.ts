import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { computeFlatBill } from '../calc';
import { parseNem12 } from '../nem12';
import { analyzeCoverage } from '../plan/coverage';
import { validatePlanShape, type TouPlan } from '../plan/types';
import {
  CDS_VERSION,
  FIELD_CL_DAILY_SUPPLY_CHARGE,
  FIELD_CL_UNIT_PRICE,
  FIELD_DAILY_SUPPLY_CHARGE,
  FIELD_DISCOUNT_FIXED_AMOUNT,
  FIELD_DISCOUNT_PERCENT_OF_BILL_RATE,
  FIELD_DISCOUNT_PERCENT_OF_USE_RATE,
  FIELD_DISCOUNT_THRESHOLD_RATE,
  FIELD_DISCOUNT_THRESHOLD_USAGE_AMOUNT,
  FIELD_FEED_IN_TIME_VARYING_UNIT_PRICE,
  FIELD_FEED_IN_UNIT_PRICE,
  FIELD_SINGLE_RATE_UNIT_PRICE,
  FIELD_TOU_UNIT_PRICE,
  GST_MAPPING,
  dollarsToInclusiveCents,
  gstWording,
  FIELD_DEMAND_CHARGE_AMOUNT,
  FIELD_FEE_AMOUNT,
  FIELD_FEE_RATE,
  FIELD_GENERAL_UNIT_PRICE,
  FIELD_GREEN_TIER_AMOUNT,
  FIELD_GREEN_TIER_PERCENT,
  FIELD_GREEN_TIER_RATE,
  FIELD_INTRINSIC_GREEN_PERCENT,
  FIELD_METERING_MAXIMUM,
  FIELD_METERING_MINIMUM,
} from './gst';
import { groupFlags, type ImportFlag } from './flags';
import { mapPlanDetail } from './mapper';

// Fixtures are edited as loose JSON to build variants, so `any` is deliberate here.
/* eslint-disable @typescript-eslint/no-explicit-any */
function readFixture(name: string): any {
  return JSON.parse(
    readFileSync(new URL(`../../../fixtures/cdr/${name}`, import.meta.url), 'utf-8'),
  );
}

/** The flag every full fixture carries, because CDR plans are limited to an area. */
const AREA = 'Plan area: ENERGEX network, only postcodes 4000 (Quokka does not check your address)';

/** The wording of each flag, for tests that are not about its category. */
const texts = (flags: readonly ImportFlag[]) => flags.map((f) => f.text);

/** Values that are present but are not text: an object, and a list that would print as text. */
const UNREADABLE_VALUES = [{ value: '2027-06-30' }, ['2027-06-30']];

const UNREADABLE_END = 'has an end date that could not be read. Check that it is still current.';

/** Fresh single-rate response with the extras stripped, to build variants from. */
function minimalSingleRate(): any {
  const body = readFixture('single-rate-plan.json');
  const c = body.data.electricityContract;
  for (const key of ['solarFeedInTariff', 'fees', 'greenPowerCharges', 'eligibility'])
    delete c[key];
  delete body.data.geography;
  return body;
}

describe('GST mapping table', () => {
  it('has one row per field the mapper reads, each citing the CDS version', () => {
    const fields = GST_MAPPING.map((r) => r.cdrField);
    expect(new Set(fields).size).toBe(fields.length);
    expect(fields).toContain(FIELD_DAILY_SUPPLY_CHARGE);
    expect(fields).toContain(FIELD_SINGLE_RATE_UNIT_PRICE);
    expect(fields).toContain(FIELD_TOU_UNIT_PRICE);
    expect(fields).toContain(FIELD_CL_UNIT_PRICE);
    expect(fields).toContain(FIELD_CL_DAILY_SUPPLY_CHARGE);
    expect(fields).toContain(FIELD_FEED_IN_UNIT_PRICE);
    expect(fields).toContain(FIELD_FEED_IN_TIME_VARYING_UNIT_PRICE);
    expect(fields).toContain(FIELD_DISCOUNT_PERCENT_OF_BILL_RATE);
    expect(fields).toContain(FIELD_DISCOUNT_PERCENT_OF_USE_RATE);
    expect(fields).toContain(FIELD_DISCOUNT_FIXED_AMOUNT);
    expect(fields).toContain(FIELD_DISCOUNT_THRESHOLD_RATE);
    expect(fields).toContain(FIELD_DISCOUNT_THRESHOLD_USAGE_AMOUNT);
    expect(fields).toContain(FIELD_DEMAND_CHARGE_AMOUNT);
    expect(fields).toContain(FIELD_FEE_AMOUNT);
    expect(fields).toContain(FIELD_FEE_RATE);
    expect(fields).toContain(FIELD_GENERAL_UNIT_PRICE);
    expect(fields).toContain(FIELD_GREEN_TIER_AMOUNT);
    expect(fields).toContain(FIELD_GREEN_TIER_PERCENT);
    expect(fields).toContain(FIELD_GREEN_TIER_RATE);
    expect(fields).toContain(FIELD_INTRINSIC_GREEN_PERCENT);
    expect(fields).toContain(FIELD_METERING_MAXIMUM);
    expect(fields).toContain(FIELD_METERING_MINIMUM);
    for (const row of GST_MAPPING) {
      expect(row.cdsVersion).toBe(CDS_VERSION);
      expect(row.source).not.toBe('');
    }
  });

  it('applies GST per row: exclusive fields x1.1, no rounding to whole cents', () => {
    expect(dollarsToInclusiveCents(FIELD_SINGLE_RATE_UNIT_PRICE, 0.25)).toBe(27.5);
    expect(dollarsToInclusiveCents(FIELD_DAILY_SUPPLY_CHARGE, 1)).toBe(110);
    expect(dollarsToInclusiveCents(FIELD_TOU_UNIT_PRICE, 0.4)).toBe(44);
    // 0.2416 * 1.1 * 100 = 26.576 (kept to the thousandth of a cent, and free of float noise)
    expect(dollarsToInclusiveCents(FIELD_SINGLE_RATE_UNIT_PRICE, 0.2416)).toBe(26.576);
    expect(dollarsToInclusiveCents(FIELD_DAILY_SUPPLY_CHARGE, 1.6583)).toBe(182.413);
  });

  it('uses the feed-in price as published, with no GST added', () => {
    expect(dollarsToInclusiveCents(FIELD_FEED_IN_UNIT_PRICE, 0.03)).toBe(3);
    expect(dollarsToInclusiveCents(FIELD_FEED_IN_TIME_VARYING_UNIT_PRICE, 0.03)).toBe(3);
  });

  it('words GST beside a shown amount only where the CDS state it', () => {
    expect(gstWording(FIELD_DEMAND_CHARGE_AMOUNT)).toBe(' excl. GST');
    expect(gstWording(FIELD_GENERAL_UNIT_PRICE)).toBe(' incl. GST');
    expect(gstWording(FIELD_FEE_AMOUNT)).toBe('');
  });

  it('refuses to convert a percentage rate as if it were dollars', () => {
    for (const field of [
      FIELD_DISCOUNT_PERCENT_OF_BILL_RATE,
      FIELD_DISCOUNT_PERCENT_OF_USE_RATE,
      FIELD_DISCOUNT_THRESHOLD_RATE,
    ]) {
      expect(() => dollarsToInclusiveCents(field, 0.1)).toThrow('not a dollar amount');
    }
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
      supply: { generalCentsPerDay: 110, controlledLoadCentsPerDay: 0 },
      usage: { generalRateCentsPerKwh: 27.5 },
      controlledLoad: { rateCentsPerKwh: 0 },
      feedInRateCentsPerKwh: 5,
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
    expect(texts(result.notImported)).toEqual([
      'Fee "Payment processing": $0.5000, fixed fee (not included in bills)',
      'Green power charge "GreenPower 100%": charged per day, scheme GREENPOWER, 100% green costs $0.1000 (not included in bills)',
      'Eligibility condition "Other": "Synthetic eligibility rule." (Quokka cannot check whether you qualify)',
      AREA,
    ]);
  });

  it('lists nothing when there is nothing extra', () => {
    const result = mapPlanDetail(minimalSingleRate());
    if (!result.ok) throw new Error(result.message);
    expect(texts(result.notImported)).toEqual([]);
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
    expect(texts(result.notImported)).toEqual(
      expect.arrayContaining([
        'Controlled load "CL1" (rate structure not recognised)',
        'Discount "Discount 1" (calculation method not recognised)',
        'Incentive "Credit" (not included in bills)',
        'Metering charge "Meter" (not included in bills)',
      ]),
    );
  });

  it('flags a field this code does not know about instead of dropping it', () => {
    const body = minimalSingleRate();
    body.data.electricityContract.brandNewThing = { x: 1 };
    body.data.surprise = ['y'];
    const result = mapPlanDetail(body);
    if (!result.ok) throw new Error(result.message);
    expect(texts(result.notImported)).toContain('Other contract detail: brandNewThing');
    expect(texts(result.notImported)).toContain('Other plan detail: surprise');
  });

  it('flags unknown fields on the tariff period, single rate and rate too', () => {
    const body = minimalSingleRate();
    const period = body.data.electricityContract.tariffPeriod[0];
    period.extraDailyCharge = '0.5000';
    period.singleRate.surcharge = '0.0100';
    period.singleRate.rates[0].peakUnitPrice = '0.3000';
    const result = mapPlanDetail(body);
    if (!result.ok) throw new Error(result.message);
    expect(texts(result.notImported)).toEqual([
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
    expect(texts(result.notImported)).toEqual([]);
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
    expect(texts(result.notImported)).toEqual([]);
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
  it('rejects a time-of-use pricing model whose tariff period is a single rate', () => {
    const body = minimalSingleRate();
    body.data.electricityContract.pricingModel = 'TIME_OF_USE_CONT_LOAD';
    expect(mapPlanDetail(body)).toMatchObject({ ok: false, kind: 'unexpected' });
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

function mapTou(body: unknown): { plan: TouPlan; notImported: string[]; adjustments: string[] } {
  const result = mapPlanDetail(body);
  if (!result.ok) throw new Error(result.message);
  if (result.plan.type !== 'time_of_use') throw new Error('expected a time_of_use plan');
  return { ...result, plan: result.plan, notImported: texts(result.notImported) };
}

const WEEKDAYS = ['MON', 'TUE', 'WED', 'THU', 'FRI'];
const WEEKEND = ['SAT', 'SUN'];
const ALL_DAYS = [...WEEKDAYS, ...WEEKEND];

/** The clean fixture's bands, one TouBand per CDR time window, GST-inclusive. */
const CLEAN_BANDS = [
  { label: 'Peak', startTime: '16:00', endTime: '21:00', rateCentsPerKwh: 44, days: WEEKDAYS },
  { label: 'Shoulder', startTime: '07:00', endTime: '16:00', rateCentsPerKwh: 33, days: WEEKDAYS },
  { label: 'Shoulder', startTime: '21:00', endTime: '22:00', rateCentsPerKwh: 33, days: WEEKDAYS },
  { label: 'Shoulder', startTime: '07:00', endTime: '22:00', rateCentsPerKwh: 33, days: WEEKEND },
  { label: 'Off-peak', startTime: '22:00', endTime: '07:00', rateCentsPerKwh: 22, days: ALL_DAYS },
];

describe('mapPlanDetail: time of use', () => {
  it('maps the clean plan to a TouPlan with GST-inclusive bands and supply charge', () => {
    const { plan, notImported, adjustments } = mapTou(readFixture('tou-plan.json'));
    expect(plan).toMatchObject({
      id: 'ORI0000002MRE1@EME',
      type: 'time_of_use',
      name: 'Example Time Of Use Saver',
      retailer: 'Example Retailer',
      supply: { generalCentsPerDay: 132, controlledLoadCentsPerDay: 0 },
      controlledLoad: { rateCentsPerKwh: 0 },
      feedInRateCentsPerKwh: 0,
      discounts: [],
    });
    expect(plan.touBands).toEqual(CLEAN_BANDS);
    expect(notImported).toEqual([]);
    expect(adjustments).toEqual([]);
  });

  it('passes validatePlanShape and covers all 168 hours exactly once', () => {
    const { plan } = mapTou(readFixture('tou-plan.json'));
    expect(validatePlanShape(plan)).toEqual({ ok: true, issues: [] });
    expect(analyzeCoverage(plan.touBands, 30).ok).toBe(true);
  });

  it('normalises inclusive ends (20:59, 23:59) to exclusive ends and reports each one', () => {
    const { plan, adjustments } = mapTou(readFixture('tou-plan-inclusive-ends.json'));
    expect(plan.touBands.map((b) => [b.label, b.startTime, b.endTime])).toEqual([
      ['Peak', '16:00', '21:00'],
      ['Shoulder', '07:00', '16:00'],
      ['Shoulder', '21:00', '22:00'],
      ['Shoulder', '07:00', '22:00'],
      ['Off-peak', '22:00', '24:00'],
      ['Off-peak', '00:00', '07:00'],
    ]);
    expect(adjustments).toHaveLength(6);
    expect(adjustments[0]).toBe(
      'Peak 16:00 to 20:59: 20:59 is the last minute covered, so the end was changed to 21:00.',
    );
    expect(adjustments).toContain(
      'Off-peak 22:00 to 23:59: 23:59 is the last minute covered, so the end was changed to 24:00.',
    );
    expect(analyzeCoverage(plan.touBands, 30).ok).toBe(true);
  });

  it('leaves an end already on a grid mark alone', () => {
    const body = readFixture('tou-plan.json');
    const { adjustments, plan } = mapTou(body);
    expect(adjustments).toEqual([]);
    expect(plan.touBands[0].endTime).toBe('21:00');
  });

  it('returns a plan with a coverage Gap so the editor can name it and block saving', () => {
    const { plan } = mapTou(readFixture('tou-plan-coverage-gap.json'));
    const coverage = analyzeCoverage(plan.touBands, 30);
    expect(coverage.ok).toBe(false);
    expect(coverage.overlaps).toEqual([]);
    expect(coverage.gaps).toEqual(WEEKDAYS.map((day) => ({ day, range: '21:00-22:00' })));
  });

  it('returns a plan with an Overlap rather than refusing it', () => {
    const body = readFixture('tou-plan.json');
    // Off-peak now starts at 21:00, overlapping the weekday Shoulder window 21:00-22:00.
    body.data.electricityContract.tariffPeriod[0].timeOfUseRates[2].timeOfUse[0].startTime =
      '21:00';
    const { plan } = mapTou(body);
    const coverage = analyzeCoverage(plan.touBands, 30);
    expect(coverage.gaps).toEqual([]);
    expect(coverage.overlaps.length).toBeGreaterThan(0);
  });

  it('refuses a seasonal plan with two date-ranged tariff periods', () => {
    const result = mapPlanDetail(readFixture('tou-plan-seasonal.json'));
    expect(result).toMatchObject({ ok: false, kind: 'unsupported' });
    if (!result.ok) {
      expect(result.message).toContain('more than one tariff period');
      expect(result.message).toContain("retailer's plan documents");
    }
  });

  it('refuses a single tariff period that covers only part of the year', () => {
    const body = readFixture('tou-plan.json');
    Object.assign(body.data.electricityContract.tariffPeriod[0], {
      startDate: '11-01',
      endDate: '03-31',
    });
    const result = mapPlanDetail(body);
    expect(result).toMatchObject({ ok: false, kind: 'unsupported' });
    if (!result.ok) expect(result.message).toContain('seasonal');
  });

  it.each([
    ['two rates', (r: any) => r.rates.push({ unitPrice: '0.5000' })],
    ['a volume', (r: any) => (r.rates[0].volume = 1000)],
  ])('refuses a band with stepped rates (%s) and names the band', (_name, mutate) => {
    const body = readFixture('tou-plan.json');
    mutate(body.data.electricityContract.tariffPeriod[0].timeOfUseRates[0]);
    const result = mapPlanDetail(body);
    expect(result).toMatchObject({ ok: false, kind: 'unsupported' });
    if (!result.ok) {
      expect(result.message).toContain('"Peak"');
      expect(result.message).toContain('stepped');
    }
  });

  it('accepts HHMM times as well as HH:MM, and "2400" as an end', () => {
    const body = readFixture('tou-plan.json');
    const rates = body.data.electricityContract.tariffPeriod[0].timeOfUseRates;
    rates[0].timeOfUse[0].startTime = '1600';
    rates[0].timeOfUse[0].endTime = '2059';
    rates[2].timeOfUse[0].endTime = '0700';
    const { plan, adjustments } = mapTou(body);
    expect(plan.touBands[0]).toMatchObject({ startTime: '16:00', endTime: '21:00' });
    expect(plan.touBands[4]).toMatchObject({ startTime: '22:00', endTime: '07:00' });
    expect(adjustments).toHaveLength(1);

    rates[2].timeOfUse[0].startTime = '00:00';
    rates[2].timeOfUse[0].endTime = '2400';
    expect(mapTou(body).plan.touBands[4].endTime).toBe('24:00');
  });

  it.each(['16:00+10:00', '16:00Z', '4pm', '25:00', '16:60', '16:00:30', ''])(
    'refuses a start time it cannot read (%j) instead of guessing',
    (bad) => {
      const body = readFixture('tou-plan.json');
      body.data.electricityContract.tariffPeriod[0].timeOfUseRates[0].timeOfUse[0].startTime = bad;
      expect(mapPlanDetail(body)).toMatchObject({ ok: false, kind: 'unexpected' });
    },
  );

  it('refuses 24:00 as a start time', () => {
    const body = readFixture('tou-plan.json');
    body.data.electricityContract.tariffPeriod[0].timeOfUseRates[0].timeOfUse[0].startTime =
      '24:00';
    expect(mapPlanDetail(body)).toMatchObject({ ok: false, kind: 'unexpected' });
  });

  it.each(['startTime', 'endTime', 'days'])('refuses a time window with no %s', (key) => {
    const body = readFixture('tou-plan.json');
    delete body.data.electricityContract.tariffPeriod[0].timeOfUseRates[0].timeOfUse[0][key];
    expect(mapPlanDetail(body)).toMatchObject({ ok: false, kind: 'unexpected' });
  });

  it('refuses a day Quokka does not know', () => {
    const body = readFixture('tou-plan.json');
    body.data.electricityContract.tariffPeriod[0].timeOfUseRates[0].timeOfUse[0].days = [
      'MON',
      'XMAS',
    ];
    expect(mapPlanDetail(body)).toMatchObject({ ok: false, kind: 'unexpected' });
  });

  it("drops PUBLIC_HOLIDAYS from a band's days and lists it as not imported", () => {
    const body = readFixture('tou-plan.json');
    body.data.electricityContract.tariffPeriod[0].timeOfUseRates[0].timeOfUse[0].days.push(
      'PUBLIC_HOLIDAYS',
    );
    const { plan, notImported } = mapTou(body);
    expect(plan.touBands[0].days).toEqual(WEEKDAYS);
    expect(notImported).toHaveLength(1);
    expect(notImported[0]).toContain('Public holiday rates "Peak"');
    expect(validatePlanShape(plan).ok).toBe(true);
  });

  it('skips a window that applies on public holidays only, and still lists it', () => {
    const body = readFixture('tou-plan.json');
    body.data.electricityContract.tariffPeriod[0].timeOfUseRates[0].timeOfUse.push({
      days: ['PUBLIC_HOLIDAYS'],
      startTime: '00:00',
      endTime: '24:00',
    });
    const { plan, notImported } = mapTou(body);
    expect(plan.touBands).toEqual(CLEAN_BANDS);
    expect(notImported[0]).toContain('Public holiday rates');
  });

  it('refuses a plan whose windows are all public-holiday-only', () => {
    const body = readFixture('tou-plan.json');
    body.data.electricityContract.tariffPeriod[0].timeOfUseRates = [
      {
        displayName: 'Holiday',
        type: 'PEAK',
        rates: [{ unitPrice: '0.5' }],
        timeOfUse: [{ days: ['PUBLIC_HOLIDAYS'], startTime: '00:00', endTime: '24:00' }],
      },
    ];
    expect(mapPlanDetail(body)).toMatchObject({ ok: false, kind: 'unexpected' });
  });

  it('labels a band from displayName, falling back to type, then to its position', () => {
    const body = readFixture('tou-plan.json');
    const rates = body.data.electricityContract.tariffPeriod[0].timeOfUseRates;
    delete rates[0].displayName;
    rates[1].displayName = '   ';
    delete rates[1].type;
    const { plan } = mapTou(body);
    expect(plan.touBands[0].label).toBe('PEAK');
    expect(plan.touBands[1].label).toBe('Band 2');
    expect(plan.touBands[4].label).toBe('Off-peak');
  });

  it('refuses a band with a missing, non-numeric or non-kWh rate', () => {
    for (const mutate of [
      (r: any) => delete r.rates,
      (r: any) => (r.rates = []),
      (r: any) => (r.rates[0].unitPrice = 'abc'),
      (r: any) => delete r.rates[0].unitPrice,
      (r: any) => (r.rates[0].measureUnit = 'KVA'),
    ]) {
      const body = readFixture('tou-plan.json');
      mutate(body.data.electricityContract.tariffPeriod[0].timeOfUseRates[0]);
      expect(mapPlanDetail(body)).toMatchObject({ ok: false, kind: 'unexpected' });
    }
  });

  it('refuses a missing or empty list of rates or time windows', () => {
    for (const mutate of [
      (p: any) => delete p.timeOfUseRates,
      (p: any) => (p.timeOfUseRates = []),
      (p: any) => (p.timeOfUseRates[0].timeOfUse = []),
      (p: any) => delete p.timeOfUseRates[0].timeOfUse,
    ]) {
      const body = readFixture('tou-plan.json');
      mutate(body.data.electricityContract.tariffPeriod[0]);
      expect(mapPlanDetail(body)).toMatchObject({ ok: false, kind: 'unexpected' });
    }
  });

  it('refuses demand charges and a banded supply charge', () => {
    const demand = readFixture('tou-plan.json');
    demand.data.electricityContract.tariffPeriod[0].rateBlockUType = 'demandCharges';
    expect(mapPlanDetail(demand)).toMatchObject({ ok: false, kind: 'unsupported' });

    const banded = readFixture('tou-plan.json');
    banded.data.electricityContract.tariffPeriod[0].dailySupplyChargeType = 'BAND';
    expect(mapPlanDetail(banded)).toMatchObject({ ok: false, kind: 'unsupported' });
  });

  it('refuses a missing supply charge', () => {
    const body = readFixture('tou-plan.json');
    delete body.data.electricityContract.tariffPeriod[0].dailySupplyCharge;
    expect(mapPlanDetail(body)).toMatchObject({ ok: false, kind: 'unexpected' });
  });

  it('says the pricing model and rate structure disagree, when they do', () => {
    const body = readFixture('tou-plan.json');
    body.data.electricityContract.pricingModel = 'SINGLE_RATE';
    const result = mapPlanDetail(body);
    expect(result).toMatchObject({ ok: false, kind: 'unexpected' });
    if (!result.ok) {
      expect(result.message).toContain('SINGLE_RATE');
      expect(result.message).toContain('timeOfUseRates');
      expect(result.message).toContain('does not match');
    }
  });

  it('keeps the "not supported" message for a pricing model Quokka does not handle', () => {
    const body = readFixture('tou-plan.json');
    body.data.electricityContract.pricingModel = 'FLEXIBLE';
    const result = mapPlanDetail(body);
    expect(result).toMatchObject({ ok: false, kind: 'unsupported' });
    if (!result.ok) expect(result.message).toContain('pricing model is not supported');
  });

  it('lists controlled load, demand charges and a stray single-rate block as not imported', () => {
    const body = readFixture('tou-plan.json');
    const contract = body.data.electricityContract;
    contract.pricingModel = 'TIME_OF_USE_CONT_LOAD';
    contract.controlledLoad = [{ displayName: 'CL1' }];
    contract.tariffPeriod[0].demandCharges = [{ displayName: 'Demand' }];
    contract.tariffPeriod[0].singleRate = { displayName: 'Stray', rates: [{ unitPrice: '1' }] };
    const { notImported } = mapTou(body);
    expect(notImported).toEqual(
      expect.arrayContaining([
        'Controlled load "CL1" (rate structure not recognised)',
        'Demand charge "Demand" (Quokka cannot price demand charges)',
        'Other tariff period detail: singleRate',
      ]),
    );
  });

  it('flags unknown fields at the rate, rate-entry and time-window levels', () => {
    const body = readFixture('tou-plan.json');
    const entry = body.data.electricityContract.tariffPeriod[0].timeOfUseRates[0];
    entry.surcharge = '0.01';
    entry.rates[0].rebate = '0.02';
    entry.timeOfUse[0].additionalInfo = 'Not on public holidays';
    const { notImported } = mapTou(body);
    expect(notImported).toEqual(
      expect.arrayContaining([
        'Other time-of-use rate detail: surcharge',
        'Other rate detail: rebate',
        'Other time window detail: additionalInfo',
      ]),
    );
  });

  it('does not repeat a not-imported note for a field on every window', () => {
    const body = readFixture('tou-plan.json');
    const shoulder = body.data.electricityContract.tariffPeriod[0].timeOfUseRates[1];
    for (const w of shoulder.timeOfUse) w.additionalInfo = 'x';
    const { notImported } = mapTou(body);
    expect(notImported.filter((n) => n.includes('additionalInfo'))).toHaveLength(1);
  });

  it('lists one adjustment for windows with the same label and times', () => {
    const body = readFixture('tou-plan-inclusive-ends.json');
    const shoulder = body.data.electricityContract.tariffPeriod[0].timeOfUseRates[1];
    shoulder.timeOfUse.push({ ...shoulder.timeOfUse[2], days: ['SAT'] }); // same times, other days
    const { adjustments } = mapTou(body);
    expect(adjustments).toHaveLength(6);
    expect(new Set(adjustments).size).toBe(adjustments.length);
  });

  /** The clean fixture with one window, on the Peak rate, as the whole tariff. */
  function singleWindow(startTime: string, endTime: string, days = ALL_DAYS) {
    const body = readFixture('tou-plan.json');
    const [peak] = body.data.electricityContract.tariffPeriod[0].timeOfUseRates;
    peak.timeOfUse = [{ days, startTime, endTime }];
    body.data.electricityContract.tariffPeriod[0].timeOfUseRates = [peak];
    return body;
  }

  it.each([
    ['21:00', '20:59'],
    ['00:00', '00:00'],
    ['21:00', '21:00'],
  ])('maps a %s-%s window to one all-day band and says so', (start, end) => {
    const { plan, adjustments } = mapTou(singleWindow(start, end));
    expect(plan.touBands).toEqual([
      {
        label: 'Peak',
        startTime: '00:00',
        endTime: '24:00',
        rateCentsPerKwh: 44,
        days: ALL_DAYS,
      },
    ]);
    expect(adjustments).toEqual([
      `Peak ${start} to ${end}: this means all day, so it was imported as 00:00 to 24:00.`,
    ]);
    expect(analyzeCoverage(plan.touBands, 30).ok).toBe(true);
  });

  it('keeps an all-day window to the days it lists', () => {
    const { plan } = mapTou(singleWindow('21:00', '20:59', WEEKEND));
    expect(plan.touBands).toMatchObject([{ startTime: '00:00', endTime: '24:00', days: WEEKEND }]);
    expect(analyzeCoverage(plan.touBands, 30).gaps).toEqual(
      WEEKDAYS.map((day) => ({ day, range: '00:00-24:00' })),
    );
  });

  it('leaves a misaligned end for Band Coverage to flag instead of rounding it', () => {
    const body = readFixture('tou-plan.json');
    body.data.electricityContract.tariffPeriod[0].timeOfUseRates[0].timeOfUse[0].endTime = '20:45';
    const { plan, adjustments } = mapTou(body);
    expect(plan.touBands[0].endTime).toBe('20:45');
    expect(adjustments).toEqual([]);
    expect(analyzeCoverage(plan.touBands, 30).misaligned).toEqual(['Peak']);
  });

  it('keeps every flat plan result free of adjustments', () => {
    const result = mapPlanDetail(readFixture('single-rate-plan.json'));
    if (!result.ok) throw new Error(result.message);
    expect(result.adjustments).toEqual([]);
  });
});

/** A CDR controlled load entry with one rate, as live responses publish it. */
function cl(name: string, unitPrice: string, dailySupplyCharge?: string): any {
  return {
    displayName: name,
    rateBlockUType: 'singleRate',
    singleRate: {
      displayName: name,
      ...(dailySupplyCharge === undefined ? {} : { dailySupplyCharge }),
      rates: [{ unitPrice, measureUnit: 'KWH' }],
    },
  };
}

function mapOk(body: unknown) {
  const result = mapPlanDetail(body);
  if (!result.ok) throw new Error(result.message);
  return { ...result, notImported: texts(result.notImported) };
}

function withControlledLoad(entries: unknown): any {
  const body = minimalSingleRate();
  body.data.electricityContract.pricingModel = 'SINGLE_RATE_CONT_LOAD';
  body.data.electricityContract.controlledLoad = entries;
  return body;
}

const CL_NOTE = (rate: number, supply: number) =>
  `A controlled load rate of ${rate} c/kWh and supply charge of ${supply} c/day were filled in. The supply charge is billed once for each controlled load circuit. If your current bill shows a different controlled load tariff, check these values and edit them.`;
const NO_CL_NOTE =
  'This plan lists no controlled load, so controlled load usage will be priced on the regular tariff.';
const UNUSABLE_CL_NOTE =
  'Quokka could not use this plan\'s controlled load (see "Not imported"), so controlled load usage will be priced on the regular tariff. If you know its rate and supply charge, enter them.';

describe('mapPlanDetail: controlled load', () => {
  it('fills the controlled load fields, GST-inclusive, and says so', () => {
    const result = mapOk(readFixture('controlled-load-feed-in-plan.json'));
    expect(result.plan.controlledLoad).toEqual({
      rateCentsPerKwh: 19.8,
    });
    expect(result.plan.supply).toEqual({
      generalCentsPerDay: 110,
      controlledLoadCentsPerDay: 5.5,
    });
    expect(result.notes).toEqual([CL_NOTE(19.8, 5.5)]);
    expect(validatePlanShape(result.plan)).toEqual({ ok: true, issues: [] });
  });

  it('says usage will be priced on the regular tariff when the plan lists none', () => {
    for (const none of [undefined, []]) {
      const result = mapOk(withControlledLoad(none));
      expect(result.notes).toEqual([NO_CL_NOTE]);
      expect(result.notImported).toEqual([]);
      expect(result.plan.controlledLoad.rateCentsPerKwh).toBe(0);
    }
  });

  it('reads a published rate of 0 as not offered', () => {
    const result = mapOk(withControlledLoad([cl('CL1', '0.0000', '0.0500')]));
    expect(result.plan.controlledLoad.rateCentsPerKwh).toBe(0);
    expect(result.notes).toEqual([
      'This plan publishes a controlled load rate of 0, which Quokka reads as not offered, so controlled load usage will be priced on the regular tariff.',
    ]);
  });

  it('gives one note for two controlled loads with equal prices', () => {
    const result = mapOk(
      withControlledLoad([cl('Tariff 31', '0.2000', '0'), cl('Tariff 33', '0.2000', '0')]),
    );
    expect(result.plan.controlledLoad.rateCentsPerKwh).toBe(22);
    expect(result.notes).toEqual([CL_NOTE(22, 0)]);
  });

  it('uses the higher rate and the higher supply charge, and lists every published price', () => {
    const result = mapOk(
      withControlledLoad([
        cl('Tariff 31', '0.1800', '0.1000'),
        cl('Tariff 33', '0.2000', '0.0500'),
      ]),
    );
    expect(result.plan.controlledLoad).toEqual({
      rateCentsPerKwh: 22,
    });
    expect(result.plan.supply.controlledLoadCentsPerDay).toBe(11);
    expect(result.notes).toEqual([
      CL_NOTE(22, 11),
      'The plan publishes different controlled load prices, so the higher rate and the higher supply charge were each used, even if they come from different tariffs. Published, including GST: "Tariff 31" 19.8 c/kWh and 11 c/day; "Tariff 33" 22 c/kWh and 5.5 c/day.',
    ]);
  });

  it('treats a missing supply charge as 0', () => {
    const result = mapOk(withControlledLoad([cl('CL1', '0.2000')]));
    expect(result.plan.supply.controlledLoadCentsPerDay).toBe(0);
    expect(result.plan.controlledLoad.rateCentsPerKwh).toBe(22);
    expect(result.notImported).toEqual([]);
  });

  it.each([
    ['time-of-use rates', (e: any) => (e.rateBlockUType = 'timeOfUseRates')],
    ['rate structure not recognised', (e: any) => (e.rateBlockUType = 'somethingElse')],
    ['rate structure not recognised', (e: any) => delete e.singleRate],
    ['stepped rates', (e: any) => e.singleRate.rates.push({ unitPrice: '0.3' })],
    ['stepped rates', (e: any) => (e.singleRate.rates[0].volume = 10)],
    ['not priced per kWh', (e: any) => (e.singleRate.rates[0].measureUnit = 'DAYS')],
    ['the rate could not be read', (e: any) => (e.singleRate.rates = [])],
    ['the rate could not be read', (e: any) => (e.singleRate.rates[0].unitPrice = 'abc')],
    ['the daily supply charge could not be read', (e: any) => (e.singleRate.dailySupplyCharge = 1)],
  ])('flags a controlled load it cannot use (%s) without failing the import', (reason, mutate) => {
    const entry = cl('Hot water', '0.2000', '0.0500');
    mutate(entry);
    const result = mapOk(withControlledLoad([entry]));
    expect(result.plan.controlledLoad).toEqual({ rateCentsPerKwh: 0 });
    expect(result.plan.supply.controlledLoadCentsPerDay).toBe(0);
    expect(result.notes).toEqual([UNUSABLE_CL_NOTE]);
    expect(result.notImported).toHaveLength(1);
    expect(result.notImported[0]).toMatch(/^Controlled load "Hot water"[:(\s]/);
    expect(result.notImported[0].endsWith(`(${reason})`)).toBe(true);
  });

  it('shows what a controlled load it cannot use charges, with GST as the CDS state it', () => {
    const timeOfUse = {
      displayName: 'Night',
      rateBlockUType: 'timeOfUseRates',
      timeOfUseRates: [
        { displayName: 'Overnight', dailySupplyCharge: '0.0500', rates: [{ unitPrice: '0.1500' }] },
      ],
    };
    const daily = cl('Hot water', '0.2000', '0.0500');
    daily.singleRate.rates[0].measureUnit = 'DAYS';
    const unreadable = cl('Pool', 'abc');
    expect(mapOk(withControlledLoad([timeOfUse, daily, unreadable])).notImported).toEqual([
      'Controlled load "Night": $0.1500 per kWh excl. GST, supply charge $0.0500 per day excl. GST (time-of-use rates)',
      'Controlled load "Hot water": $0.2000 per day excl. GST, supply charge $0.0500 per day excl. GST (not priced per kWh)',
      'Controlled load "Pool": amount could not be read (the rate could not be read)',
    ]);
  });

  it('still imports a usable controlled load beside an unusable one, and says one was left out', () => {
    const stepped = cl('Stepped', '0.9000');
    stepped.singleRate.rates[0].volume = 10;
    const result = mapOk(withControlledLoad([stepped, cl('Plain', '0.2000', '0.0500')]));
    expect(result.plan.controlledLoad.rateCentsPerKwh).toBe(22);
    expect(result.notes).toEqual([
      CL_NOTE(22, 5.5),
      'Another controlled load on this plan could not be used (see "Not imported"). If that one is yours, enter its rate and supply charge.',
    ]);
    expect(result.notImported).toEqual([
      'Controlled load "Stepped": $0.9000 per kWh excl. GST up to 10 kWh (stepped rates)',
    ]);
  });

  it.each([
    ['not a list', { displayName: 'CL1' }],
    ['a list of junk', ['junk']],
  ])('flags controlled load data that is %s', (_name, value) => {
    const result = mapOk(withControlledLoad(value));
    expect(result.notImported).toEqual(['Controlled load "Controlled load 1" (could not be read)']);
    expect(result.notes).toEqual([UNUSABLE_CL_NOTE]);
  });

  it('flags unknown fields inside a controlled load it imports', () => {
    const entry = cl('CL1', '0.2000');
    entry.surcharge = '0.01';
    entry.singleRate.rebate = '0.01';
    entry.singleRate.rates[0].peakUnitPrice = '0.3';
    const result = mapOk(withControlledLoad([entry]));
    expect(result.notImported).toEqual([
      'Other controlled load detail: surcharge',
      'Other controlled load single rate detail: rebate',
      'Other controlled load rate detail: peakUnitPrice',
    ]);
  });

  it('notes a stated end date, but not the open-ended one', () => {
    const entry = cl('CL1', '0.2000');
    entry.startDate = '2025-07-01';
    entry.endDate = '2027-06-30';
    const result = mapOk(withControlledLoad([entry]));
    expect(result.plan.controlledLoad.rateCentsPerKwh).toBe(22);
    expect(result.notes).toContain(
      'The controlled load price "CL1" is published as ending on 2027-06-30. Check that it is still current.',
    );
    entry.endDate = '9999-12-31';
    expect(mapOk(withControlledLoad([entry])).notes).toEqual([CL_NOTE(22, 0)]);
  });

  it.each(UNREADABLE_VALUES)('says so when the end date is %o', (endDate) => {
    const entry = cl('CL1', '0.2000');
    entry.endDate = endDate;
    const result = mapOk(withControlledLoad([entry]));
    expect(result.plan.controlledLoad.rateCentsPerKwh).toBe(22);
    expect(result.notes).toEqual([
      CL_NOTE(22, 0),
      `The controlled load price "CL1" ${UNREADABLE_END}`,
    ]);
  });

  it('imports controlled load into a time-of-use plan too', () => {
    const body = readFixture('tou-plan.json');
    body.data.electricityContract.pricingModel = 'TIME_OF_USE_CONT_LOAD';
    body.data.electricityContract.controlledLoad = [cl('CL1', '0.2000', '0.0500')];
    const result = mapOk(body);
    expect(result.plan.type).toBe('time_of_use');
    expect(result.notes).toEqual([CL_NOTE(22, 5.5)]);
  });
});

/** A CDR feed-in entry with one flat rate. */
function fit(name: string, unitPrice: string, payerType = 'RETAILER'): any {
  return {
    displayName: name,
    scheme: 'OTHER',
    payerType,
    tariffUType: 'singleTariff',
    singleTariff: { rates: [{ unitPrice, measureUnit: 'KWH' }] },
  };
}

function withFeedIn(entries: unknown): any {
  const body = minimalSingleRate();
  body.data.electricityContract.solarFeedInTariff = entries;
  return body;
}

const FEED_IN_LEFT = 'Solar feed-in tariff (feed-in rate left at 0)';

describe('mapPlanDetail: solar feed-in', () => {
  it("imports the retailer's single rate as published", () => {
    const result = mapOk(readFixture('controlled-load-feed-in-plan.json'));
    expect(result.plan.feedInRateCentsPerKwh).toBe(6);
    expect(result.notImported).toEqual([AREA]);
  });

  it('adds no flag when the plan lists no feed-in tariff', () => {
    for (const none of [undefined, []]) {
      const result = mapOk(withFeedIn(none));
      expect(result.plan.feedInRateCentsPerKwh).toBe(0);
      expect(result.notImported).toEqual([]);
    }
  });

  it('flags a government tariff separately and still imports the retailer rate', () => {
    const result = mapOk(
      withFeedIn([fit('Solar Bonus', '0.4400', 'GOVERNMENT'), fit('Standard', '0.0500')]),
    );
    expect(result.plan.feedInRateCentsPerKwh).toBe(5);
    expect(result.notImported).toEqual([
      'Government solar feed-in tariff "Solar Bonus": $0.4400 per kWh (not added to the feed-in rate)',
    ]);
  });

  it('leaves the rate at 0 when only a government tariff is listed', () => {
    const result = mapOk(withFeedIn([fit('Solar Bonus', '0.4400', 'GOVERNMENT')]));
    expect(result.plan.feedInRateCentsPerKwh).toBe(0);
    expect(result.notImported).toEqual([
      'Government solar feed-in tariff "Solar Bonus": $0.4400 per kWh (not added to the feed-in rate)',
      FEED_IN_LEFT,
    ]);
  });

  const LOWEST = (lowest: number, published: string) =>
    `This plan's feed-in is stepped or time-varying, so the lowest published rate (${lowest} c/kWh) was filled in, to avoid overstating the solar credit. Published: ${published}.`;

  /** A time-varying retailer tariff with one window per price. */
  function timeVarying(name: string, ...prices: string[]): any {
    return {
      displayName: name,
      scheme: 'OTHER',
      payerType: 'RETAILER',
      tariffUType: 'timeVaryingTariffs',
      timeVaryingTariffs: prices.map((unitPrice, i) => ({
        displayName: `Window ${i + 1}`,
        rates: [{ unitPrice }],
        timeVariations: [{ days: ALL_DAYS }],
      })),
    };
  }

  it('takes the lowest step of a stepped feed-in published as two tariffs', () => {
    const result = mapOk(readFixture('controlled-load-feed-in-unsupported.json'));
    expect(result.plan.feedInRateCentsPerKwh).toBe(3);
    expect(result.plan.controlledLoad).toEqual({ rateCentsPerKwh: 0 });
    expect(result.plan.supply.controlledLoadCentsPerDay).toBe(0);
    expect(result.notes).toEqual([
      UNUSABLE_CL_NOTE,
      LOWEST(3, '"First units feed-in" 10 c/kWh up to 10 kWh; "Remaining feed-in" 3 c/kWh'),
    ]);
    expect(result.notImported).toEqual([
      'Controlled load "Flexible hot water": $0.1500 per kWh excl. GST, supply charge $0.0500 per day excl. GST (time-of-use rates)',
      'Government solar feed-in tariff "Example government scheme": $0.4400 per kWh (not added to the feed-in rate)',
      AREA,
    ]);
    expect(validatePlanShape(result.plan)).toEqual({ ok: true, issues: [] });
  });

  it('takes the lowest step of a stepped feed-in published as one tariff', () => {
    const entry = fit('Standard', '0.1000');
    entry.singleTariff.rates[0].volume = 10;
    entry.singleTariff.rates.push({ unitPrice: '0.0300' });
    const result = mapOk(withFeedIn([entry]));
    expect(result.plan.feedInRateCentsPerKwh).toBe(3);
    expect(result.notes).toEqual([
      NO_CL_NOTE,
      LOWEST(3, '"Standard" 10 c/kWh up to 10 kWh; "Standard" 3 c/kWh'),
    ]);
  });

  it.each(UNREADABLE_VALUES)('says so when a step is capped at %o', (volume) => {
    const entry = fit('Standard', '0.1000');
    entry.singleTariff.rates[0].volume = volume;
    entry.singleTariff.rates.push({ unitPrice: '0.0300' });
    const result = mapOk(withFeedIn([entry]));
    expect(result.plan.feedInRateCentsPerKwh).toBe(3);
    expect(result.notes).toEqual([
      NO_CL_NOTE,
      LOWEST(3, '"Standard" 10 c/kWh up to a volume that could not be read; "Standard" 3 c/kWh'),
    ]);
  });

  it('still counts a cap it cannot read as a cap', () => {
    const entry = fit('Standard', '0.1000');
    entry.singleTariff.rates[0].volume = { kWh: 10 };
    const result = mapOk(withFeedIn([entry]));
    expect(result.plan.feedInRateCentsPerKwh).toBe(0);
    expect(result.notImported).toEqual([
      'Solar feed-in tariff "Standard": $0.1000 per kWh up to a volume that could not be read (only capped rates, so the price above the cap is unknown)',
      FEED_IN_LEFT,
    ]);
  });

  /** One window with no name of its own, so it is named after its type. */
  function unnamedWindow(type: unknown): any {
    const entry = timeVarying('Solar', '0.0800');
    const window = entry.timeVaryingTariffs[0];
    delete window.displayName;
    window.type = type;
    return entry;
  }

  it.each([...UNREADABLE_VALUES, '', '  ', undefined])(
    'numbers an unnamed window whose type is %o',
    (type) => {
      const result = mapOk(withFeedIn([unnamedWindow(type)]));
      expect(result.notes).toEqual([NO_CL_NOTE, LOWEST(8, '"Solar (window 1)" 8 c/kWh')]);
    },
  );

  it('names an unnamed window after a readable type', () => {
    const result = mapOk(withFeedIn([unnamedWindow('PEAK')]));
    expect(result.notes).toEqual([NO_CL_NOTE, LOWEST(8, '"Solar (PEAK)" 8 c/kWh')]);
  });

  it('takes the lowest window of a time-varying feed-in, which may be 0', () => {
    const result = mapOk(withFeedIn([timeVarying('Solar', '0.0800', '0.0000')]));
    expect(result.plan.feedInRateCentsPerKwh).toBe(0);
    expect(result.notImported).toEqual([]);
    expect(result.notes).toEqual([
      NO_CL_NOTE,
      LOWEST(0, '"Solar (Window 1)" 8 c/kWh; "Solar (Window 2)" 0 c/kWh'),
    ]);
  });

  it('lists the rate of a time-varying feed-in with a single window', () => {
    const result = mapOk(withFeedIn([timeVarying('Solar', '0.0800')]));
    expect(result.plan.feedInRateCentsPerKwh).toBe(8);
    expect(result.notes).toEqual([NO_CL_NOTE, LOWEST(8, '"Solar (Window 1)" 8 c/kWh')]);
  });

  it('reads two time-varying tariffs on the same hours as steps of one price', () => {
    const first = timeVarying('Solar', '0.1000');
    first.timeVaryingTariffs[0].rates[0].volume = 30;
    const rest = timeVarying('Solar', '0.0600');

    const result = mapOk(withFeedIn([first, rest]));

    expect(result.plan.feedInRateCentsPerKwh).toBe(6);
    expect(result.notImported).toEqual([]);
    expect(result.notes).toEqual([
      NO_CL_NOTE,
      LOWEST(6, '"Solar (Window 1)" 10 c/kWh up to 30 kWh; "Solar (Window 1)" 6 c/kWh'),
    ]);
  });

  describe('which time-varying rates are steps of each other', () => {
    const at = (startTime?: string, endTime?: string, days: unknown = ALL_DAYS) => ({
      days,
      startTime,
      endTime,
    });
    const HOLIDAYS = ['PUBLIC_HOLIDAYS'];

    /** A 10 c step capped at 30 kWh and a 6 c uncapped step, each at its own times. */
    function steps(cappedAt: unknown[], uncappedAt: unknown[]) {
      const capped = timeVarying('Solar', '0.1000');
      capped.timeVaryingTariffs[0].rates[0].volume = 30;
      capped.timeVaryingTariffs[0].timeVariations = cappedAt;
      const uncapped = timeVarying('Solar', '0.0600');
      uncapped.timeVaryingTariffs[0].timeVariations = uncappedAt;
      return mapOk(withFeedIn([capped, uncapped]));
    }
    const leftAtZeroBecause = (why: string) => [
      expect.stringContaining(`${why}, so the price above the cap is unknown`),
      FEED_IN_LEFT,
    ];
    const ONLY_CAPPED = leftAtZeroBecause('only capped rates');
    const UNREAD_TIMES = leftAtZeroBecause('Quokka could not read when some rates apply');

    it('gathers an all-day step with no times and one written 00:00 to 23:59', () => {
      const result = steps([at()], [at('00:00', '23:59')]);

      expect(result.plan.feedInRateCentsPerKwh).toBe(6);
      expect(result.notImported).toEqual([]);
      expect(result.notes).toEqual([
        NO_CL_NOTE,
        LOWEST(6, '"Solar (Window 1)" 10 c/kWh up to 30 kWh; "Solar (Window 1)" 6 c/kWh'),
      ]);
    });

    it.each([
      ['an inclusive or exclusive end', [at('16:00', '20:59')], [at('16:00', '21:00')]],
      ['the time format', [at('0900', '1700')], [at('09:00', '17:00:00')]],
      ['equal start and end times', [at('09:00', '09:00')], [at()]],
      [
        'the order of days, or repeated days',
        [at('16:00', '21:00', ['SUN', 'MON', 'SUN'])],
        [at('16:00', '21:00', ['MON', 'SUN'])],
      ],
      [
        'the order of windows',
        [at('06:00', '09:00'), at('16:00', '21:00')],
        [at('16:00', '21:00'), at('06:00', '09:00')],
      ],
      ['a split in the day', [at('00:00', '11:59'), at('12:00', '23:59')], [at()]],
      [
        'a split in the week',
        [at(undefined, undefined, WEEKDAYS), at(undefined, undefined, WEEKEND)],
        [at()],
      ],
      ['overlapping windows', [at('09:00', '15:00'), at('12:00', '17:00')], [at('09:00', '17:00')]],
      [
        'how a window over midnight is written',
        [at('22:00', '06:00')],
        [at('00:00', '06:00'), at('22:00', '24:00')],
      ],
      [
        'public holidays',
        [at('16:00', '21:00', [...ALL_DAYS, ...HOLIDAYS])],
        [at('16:00', '21:00')],
      ],
      [
        'nothing, for public holidays only',
        [at('16:00', '20:59', HOLIDAYS)],
        [at('16:00', '21:00', HOLIDAYS)],
      ],
    ])('gathers steps that differ only in %s', (_name, cappedAt, uncappedAt) => {
      // Some of these times leave hours with no rate, so the rate filled in is not the test.
      expect(steps(cappedAt, uncappedAt).notImported).toEqual([]);
    });

    it.each([
      ['one minute', [at('16:00', '21:00')], [at('16:01', '21:00')]],
      ['one day', [at()], [at(undefined, undefined, ALL_DAYS.slice(0, 6))]],
      ['one window being wider', [at('16:00', '21:00')], [at()]],
      [
        'their times on public holidays only',
        [at('16:00', '21:00', HOLIDAYS)],
        [at('00:00', '02:00', HOLIDAYS)],
      ],
      ['being for public holidays only', [at(undefined, undefined, HOLIDAYS)], [at()]],
    ])('does not gather steps whose hours differ by %s', (_name, cappedAt, uncappedAt) => {
      const result = steps(cappedAt, uncappedAt);

      expect(result.plan.feedInRateCentsPerKwh).toBe(0);
      expect(result.notImported).toEqual(ONLY_CAPPED);
    });

    it.each([
      ['a time', [at('4pm', '9pm')]],
      ['a day', [at('16:00', '21:00', ['FUNDAY'])]],
    ])('does not gather steps with %s it cannot read, even when both write it', (_name, both) => {
      const result = steps(both, both);

      expect(result.plan.feedInRateCentsPerKwh).toBe(0);
      // The plan does publish an uncapped rate, so the reason is the times, not the caps.
      expect(result.notImported).toEqual(UNREAD_TIMES);
    });

    it.each([
      ['capped', [at('4pm', '9pm')], [at('16:00', '21:00')]],
      ['uncapped', [at('16:00', '21:00')], [at('4pm', '9pm')]],
    ])('gives unread times as the reason when only the %s step has them', (_name, a, b) => {
      const result = steps(a, b);

      expect(result.plan.feedInRateCentsPerKwh).toBe(0);
      expect(result.notImported).toEqual(UNREAD_TIMES);
    });

    it('does not blame unread times when only single tariffs are capped', () => {
      const capped = fit('Capped', '0.1000');
      capped.singleTariff.rates[0].volume = 30;
      const unread = timeVarying('Solar', '0.0600');
      unread.timeVaryingTariffs[0].timeVariations = [at('4pm', '9pm')];

      // Single tariffs need no times to be gathered, so the unread ones could not be a partner.
      expect(mapOk(withFeedIn([capped, unread])).notImported).toEqual(ONLY_CAPPED);
    });

    it('leaves the rate at 0 for an unread capped step, even beside a single tariff', () => {
      const unread = timeVarying('Solar', '0.1000');
      unread.timeVaryingTariffs[0].rates[0].volume = 30;
      unread.timeVaryingTariffs[0].timeVariations = [at('4pm', '9pm')];

      const result = mapOk(withFeedIn([unread, fit('Anytime', '0.0500')]));

      expect(result.plan.feedInRateCentsPerKwh).toBe(0);
    });

    it('does not gather a single tariff and an all-week time-varying one', () => {
      const capped = fit('Capped', '0.1000');
      capped.singleTariff.rates[0].volume = 30;

      const result = mapOk(withFeedIn([capped, timeVarying('Solar', '0.0600')]));

      expect(result.plan.feedInRateCentsPerKwh).toBe(0);
      expect(result.notImported).toEqual(ONLY_CAPPED);
    });
  });

  it('does not let an uncapped rate at other hours stand in for a capped one', () => {
    const capped = timeVarying('Solar', '0.1000');
    capped.timeVaryingTariffs[0].rates[0].volume = 30;
    const otherHours = timeVarying('Solar', '0.0600');
    otherHours.timeVaryingTariffs[0].timeVariations = [{ days: ['TUE'] }];

    expect(mapOk(withFeedIn([capped, otherHours])).plan.feedInRateCentsPerKwh).toBe(0);
  });

  it.each([
    ['no time variations', undefined],
    ['an empty list of them', []],
    ['no days in them', [{}]],
  ])('does not read two tariffs with %s as steps of each other', (_name, timeVariations) => {
    const capped = timeVarying('Solar', '0.1000');
    capped.timeVaryingTariffs[0].rates[0].volume = 30;
    capped.timeVaryingTariffs[0].timeVariations = timeVariations;
    const uncapped = timeVarying('Solar', '0.0600');
    uncapped.timeVaryingTariffs[0].timeVariations = timeVariations;

    expect(mapOk(withFeedIn([capped, uncapped])).plan.feedInRateCentsPerKwh).toBe(0);
  });

  describe('coverage of the week by time-varying rates', () => {
    /** A time-varying tariff priced at 8 c whose one rate applies at the given times. */
    function during(...timeVariations: unknown[]): any {
      const entry = timeVarying('Solar', '0.0800');
      entry.timeVaryingTariffs[0].timeVariations = timeVariations;
      return entry;
    }
    const at = (startTime?: unknown, endTime?: unknown, days: unknown = ALL_DAYS) => ({
      days,
      ...(startTime === undefined ? {} : { startTime }),
      ...(endTime === undefined ? {} : { endTime }),
    });
    const PUBLISHED = '"Solar (Window 1)" 8 c/kWh';
    const ZERO = 'so 0 c/kWh was filled in, to avoid overstating the solar credit';
    const GAP_NOTE = (when: string, published = PUBLISHED) =>
      `This plan publishes no feed-in rate at these times: ${when}. Export then may earn nothing, ${ZERO}. Published: ${published}.`;
    const UNREADABLE_NOTE = (published = PUBLISHED) =>
      `Quokka could not read when this plan's feed-in rates apply. Some hours may have none, ${ZERO}. Published: ${published}.`;

    function feedInOf(...entries: unknown[]) {
      const result = mapOk(withFeedIn(entries));
      return { rate: result.plan.feedInRateCentsPerKwh, note: result.notes[1] };
    }

    it('uses 0 and names the hours with no rate', () => {
      const result = mapOk(withFeedIn([during(at('16:00', '20:59'))]));
      expect(result.plan.feedInRateCentsPerKwh).toBe(0);
      expect(result.notes).toEqual([NO_CL_NOTE, GAP_NOTE('00:00-16:00 and 21:00-24:00 every day')]);
      expect(result.notImported).toEqual([]);
    });

    it.each([
      ['one day is missing', [at('00:00', '23:59', ALL_DAYS.slice(0, 6))], 'all day Sunday'],
      [
        'only weekdays are listed',
        [at(undefined, undefined, WEEKDAYS)],
        'all day Saturday and Sunday',
      ],
      [
        'only the weekend is listed',
        [at(undefined, undefined, WEEKEND)],
        'all day Monday to Friday',
      ],
      [
        'weekdays and the weekend differ',
        [at('07:00', '23:59', WEEKDAYS), at('09:00', '23:59', WEEKEND)],
        '00:00-07:00 Monday to Friday; 00:00-09:00 Saturday and Sunday',
      ],
      [
        'the missing days are apart',
        [at(undefined, undefined, ['TUE', 'THU', 'SAT', 'SUN'])],
        'all day Monday, Wednesday and Friday',
      ],
      [
        'one minute is missing',
        [at('00:00', '11:59'), at('12:01', '23:59')],
        '12:00-12:01 every day',
      ],
    ])('finds the gap when %s', (_name, windows, when) => {
      expect(feedInOf(during(...windows))).toEqual({ rate: 0, note: GAP_NOTE(when) });
    });

    it.each([
      ['inclusive ends', [at('00:00', '15:59'), at('16:00', '20:59'), at('21:00', '23:59')]],
      ['exclusive ends', [at('00:00', '16:00'), at('16:00', '24:00')]],
      ['a boundary off the half hour', [at('00:00', '17:45'), at('17:45', '23:59')]],
      ['a window that crosses midnight', [at('16:00', '20:59'), at('21:00', '15:59')]],
      ['an end of midnight written 00:00', [at('00:00', '15:59'), at('16:00', '00:00')]],
      ['equal start and end times', [at('06:00', '06:00')]],
      ['an end one minute before the start', [at('21:00', '20:59')]],
      ['overlapping windows', [at('00:00', '23:59'), at('10:00', '13:59')]],
      ['no times at all', [at()]],
      ['no start time, then no end time', [at(undefined, '11:59'), at('12:00')]],
    ])('keeps the lowest rate for %s', (_name, windows) => {
      expect(feedInOf(during(...windows))).toEqual({ rate: 8, note: LOWEST(8, PUBLISHED) });
    });

    it('reads a missing start as midnight and a missing end as the end of the day', () => {
      expect(feedInOf(during(at(undefined, '11:59'))).note).toBe(GAP_NOTE('12:00-24:00 every day'));
      expect(feedInOf(during(at('12:00'))).note).toBe(GAP_NOTE('00:00-12:00 every day'));
    });

    it.each([
      ['no time variations', []],
      ['a time variation that is not an object', ['junk']],
      ['no days', [{ startTime: '00:00', endTime: '23:59' }]],
      ['an empty list of days', [at(undefined, undefined, [])]],
      ['an unknown day', [at(undefined, undefined, ['MON', 'XYZ'])]],
      ['an unreadable start', [at('4pm', '23:59')]],
      ['an unreadable end', [at('00:00', '25:00')]],
      ['one unreadable window beside a full week', [at(), at('4pm')]],
    ])('uses 0 for %s, whose hours cannot be read', (_name, windows) => {
      expect(feedInOf(during(...windows))).toEqual({ rate: 0, note: UNREADABLE_NOTE() });
    });

    it('does not count a public-holiday-only window, or call it unreadable', () => {
      const holidays = at('00:00', '23:59', ['PUBLIC_HOLIDAYS']);
      expect(feedInOf(during(at(), holidays))).toEqual({ rate: 8, note: LOWEST(8, PUBLISHED) });
      expect(feedInOf(during(holidays))).toEqual({ rate: 0, note: GAP_NOTE('all day every day') });
    });

    it('adds together the hours of separate tariffs', () => {
      const morning = during(at('00:00', '11:59'));
      const rest = during(at('12:00', '23:59'));
      expect(feedInOf(morning, rest).rate).toBe(8);
    });

    it('uses 0 when one tariff cannot be read, although another covers the week', () => {
      expect(feedInOf(during(at()), during(at('4pm')))).toEqual({
        rate: 0,
        note: UNREADABLE_NOTE(`${PUBLISHED}; ${PUBLISHED}`),
      });
    });

    it('counts a single tariff as covering every hour', () => {
      for (const windows of [[at('16:00', '20:59')], []]) {
        expect(feedInOf(during(...windows), fit('Standard', '0.0900'))).toEqual({
          rate: 8,
          note: LOWEST(8, `${PUBLISHED}; "Standard" 9 c/kWh`),
        });
      }
    });

    it('keeps the usual note when the lowest published rate is already 0', () => {
      const entry = timeVarying('Solar', '0.0800', '0.0000');
      for (const window of entry.timeVaryingTariffs) window.timeVariations = [at('16:00', '20:59')];
      expect(feedInOf(entry)).toEqual({
        rate: 0,
        note: LOWEST(0, '"Solar (Window 1)" 8 c/kWh; "Solar (Window 2)" 0 c/kWh'),
      });
    });
  });

  it('still keeps government tariffs out of the lowest rate', () => {
    const result = mapOk(
      withFeedIn([
        fit('Solar Bonus', '0.0100', 'GOVERNMENT'),
        fit('A', '0.0600'),
        fit('B', '0.0500'),
      ]),
    );
    expect(result.plan.feedInRateCentsPerKwh).toBe(5);
  });

  it.each([
    ['rate structure not recognised', (e: any) => (e.tariffUType = 'timeVaryingTariffs')],
    ['rate structure not recognised', (e: any) => (e.tariffUType = 'somethingElse')],
    ['rate structure not recognised', (e: any) => delete e.singleTariff],
    ['not priced per kWh', (e: any) => (e.singleTariff.rates[0].measureUnit = 'DAYS')],
    ['the rate could not be read', (e: any) => (e.singleTariff.rates = [])],
    ['the rate could not be read', (e: any) => (e.singleTariff.rates[0].unitPrice = 'abc')],
  ])('leaves the rate at 0 when any retailer rate is unusable (%s)', (reason, mutate) => {
    const entry = fit('Odd', '0.0500');
    mutate(entry);
    // Beside a readable tariff too: the lowest rate is then unknown.
    for (const entries of [[entry], [fit('Standard', '0.0600'), entry]]) {
      const result = mapOk(withFeedIn(entries));
      expect(result.plan.feedInRateCentsPerKwh).toBe(0);
      expect(result.notImported).toHaveLength(2);
      expect(result.notImported[0]).toMatch(/^Solar feed-in tariff "Odd"[:(\s]/);
      expect(result.notImported[0].endsWith(`(${reason})`)).toBe(true);
      expect(result.notImported[1]).toBe(FEED_IN_LEFT);
    }
  });

  it.each([
    [
      'a single capped tariff',
      () => {
        const entry = fit('Standard', '0.0500');
        entry.singleTariff.rates[0].volume = 10;
        return entry;
      },
      '"Standard": $0.0500 per kWh up to 10 kWh',
    ],
    [
      'a time window with only a capped rate',
      () => {
        const entry = timeVarying('Solar', '0.0500', '0.0800');
        entry.timeVaryingTariffs[0].rates[0].volume = 10;
        entry.timeVaryingTariffs[1].timeVariations = [{ days: ['TUE'] }];
        return entry;
      },
      '"Solar (Window 1)", "Solar (Window 2)": $0.0500 per kWh up to 10 kWh, $0.0800 per kWh',
    ],
  ])('leaves the rate at 0 for %s, whose excess has no price', (_name, make, names) => {
    const result = mapOk(withFeedIn([make()]));
    expect(result.plan.feedInRateCentsPerKwh).toBe(0);
    expect(result.notImported).toEqual([
      `Solar feed-in tariff ${names} (only capped rates, so the price above the cap is unknown)`,
      FEED_IN_LEFT,
    ]);
  });

  it.each([
    ['not a list', { displayName: 'x' }],
    ['a list of junk', ['junk']],
  ])('flags feed-in data that is %s', (_name, value) => {
    expect(mapOk(withFeedIn(value)).notImported).toEqual([
      'Solar feed-in tariff "Feed-in 1" (could not be read)',
      FEED_IN_LEFT,
    ]);
  });

  it('does not treat an unrecognised payer as the retailer', () => {
    const result = mapOk(withFeedIn([fit('Odd', '0.0500', 'NEIGHBOUR')]));
    expect(result.plan.feedInRateCentsPerKwh).toBe(0);
    expect(result.notImported).toEqual([
      'Solar feed-in tariff "Odd": $0.0500 per kWh (payer not recognised)',
      FEED_IN_LEFT,
    ]);
  });

  it('flags unknown fields inside a feed-in tariff it imports', () => {
    const entry = fit('Standard', '0.0500');
    entry.cap = '10';
    entry.singleTariff.dailyCap = '10';
    entry.singleTariff.rates[0].bonus = '0.01';
    const result = mapOk(withFeedIn([entry]));
    expect(result.plan.feedInRateCentsPerKwh).toBe(5);
    expect(result.notImported).toEqual([
      'Other solar feed-in detail: cap',
      'Other solar feed-in single tariff detail: dailyCap',
      'Other solar feed-in rate detail: bonus',
    ]);
  });

  it('notes a stated end date on the feed-in rate', () => {
    const entry = fit('Standard', '0.0500');
    entry.endDate = '2027-06-30';
    expect(mapOk(withFeedIn([entry])).notes).toEqual([
      NO_CL_NOTE,
      'The feed-in rate "Standard" is published as ending on 2027-06-30. Check that it is still current.',
    ]);
    entry.endDate = '9999-12-31';
    expect(mapOk(withFeedIn([entry])).notes).toEqual([NO_CL_NOTE]);
  });

  it.each(UNREADABLE_VALUES)('says so when the end date is %o', (endDate) => {
    const entry = fit('Standard', '0.0500');
    entry.endDate = endDate;
    const result = mapOk(withFeedIn([entry]));
    expect(result.plan.feedInRateCentsPerKwh).toBe(5);
    expect(result.notes).toEqual([NO_CL_NOTE, `The feed-in rate "Standard" ${UNREADABLE_END}`]);
  });
});

/** A CDR percentage discount entry. */
function discount(
  name: string,
  rate: unknown,
  { type = 'GUARANTEED', method = 'percentOfBill' } = {},
): any {
  return { displayName: name, type, methodUType: method, [method]: { rate } };
}

function withDiscounts(entries: unknown): any {
  const body = minimalSingleRate();
  body.data.electricityContract.discounts = entries;
  return body;
}

/** The discounts without their random ids. */
function discountsOf(body: unknown) {
  return mapOk(body).plan.discounts.map(({ label, kind, percent, components }) => ({
    label,
    kind,
    percent,
    components,
  }));
}

const CONDITIONAL_NOTE = (name: string, percent: number, ...details: string[]) =>
  [
    `The discount "${name}" (${percent}%) is conditional, so it counts only in the best-case total.`,
    ...details,
    'If you will not qualify, remove it.',
  ].join(' ');
const GUARANTEED_NOTE = (name: string, percent: number, ...details: string[]) =>
  [
    `The discount "${name}" (${percent}%) is published as guaranteed, so it counts in every total.`,
    ...details,
    'If it is limited or has a condition you will not meet, change or remove it.',
  ].join(' ');
const NO_CONDITION =
  "The plan does not say what the condition is. Check the retailer's plan documents.";

describe('mapPlanDetail: discounts', () => {
  it('imports a guaranteed bill discount and a conditional usage discount', () => {
    const body = readFixture('discounts-percentage.json');
    const result = mapOk(body);
    expect(discountsOf(body)).toEqual([
      {
        label: 'Example guaranteed discount',
        kind: 'guaranteed',
        percent: 10,
        components: ['usage', 'supply'],
      },
      {
        label: 'Example pay on time discount',
        kind: 'conditional',
        percent: 5,
        components: ['usage'],
      },
    ]);
    expect(new Set(result.plan.discounts.map((d) => d.id)).size).toBe(2);
    expect(result.notes).toEqual([
      NO_CL_NOTE,
      GUARANTEED_NOTE(
        'Example guaranteed discount',
        10,
        'The plan says: "10% off the whole bill."',
      ),
      CONDITIONAL_NOTE(
        'Example pay on time discount',
        5,
        'The condition is: pay on time.',
        'The plan says: "5% off usage charges when the bill is paid by the due date."',
      ),
    ]);
    expect(result.notImported).toEqual([]);
    expect(validatePlanShape(result.plan)).toEqual({ ok: true, issues: [] });
  });

  it('lists a fixed-amount discount with its amount, and still imports the plan', () => {
    const result = mapOk(readFixture('discounts-fixed-amount.json'));
    expect(result.plan.discounts).toEqual([]);
    expect(result.notImported).toEqual([
      'Discount "Example annual credit" (a fixed amount of $100.00, which Quokka cannot apply)',
    ]);
  });

  it('gives a best-case total below the guaranteed total when the plan is priced', () => {
    const { plan } = mapOk(readFixture('discounts-percentage.json'));
    if (plan.type !== 'flat_rate') throw new Error('expected a flat_rate plan');
    const usage = parseNem12(
      readFileSync(new URL('../../../fixtures/nem12/nem12-golden.csv', import.meta.url), 'utf-8'),
    ).nmis[0];
    const mapping = JSON.parse(
      readFileSync(
        new URL('../../../fixtures/mapping/golden-register-mapping.json', import.meta.url),
        'utf-8',
      ),
    );
    const bill = computeFlatBill(plan, usage, mapping, { start: '2025-07-01', end: '2025-07-02' });
    expect(bill.guaranteedDiscountCents).toBeGreaterThan(0);
    expect(bill.bestCaseTotalCents).toBeLessThan(bill.guaranteedTotalCents);
  });

  it.each([
    ['0.07', 7],
    ['0.10', 10],
    ['0.12345', 12.345],
    ['0.99', 99],
  ])('reads the rate %s as %d percent', (rate, percent) => {
    expect(discountsOf(withDiscounts([discount('D', rate)]))[0].percent).toBe(percent);
  });

  // "1" is 100% by the CDS, but a retailer meaning 1% would make the plan look free.
  it.each([undefined, '', 'abc', '0', '-0.1', '1', '1.0000', '1.5', '10', 0.1])(
    'does not import a rate it cannot read (%j)',
    (rate) => {
      const result = mapOk(withDiscounts([discount('D', rate)]));
      expect(result.plan.discounts).toEqual([]);
      expect(result.notImported).toEqual(['Discount "D" (the rate could not be read)']);
    },
  );

  it('does not import a discount whose method block is missing', () => {
    const entry = discount('D', '0.1');
    delete entry.percentOfBill;
    expect(mapOk(withDiscounts([entry])).notImported).toEqual([
      'Discount "D" (the rate could not be read)',
    ]);
  });

  it.each([['OTHER'], ['SOMETHING_NEW'], [undefined]])(
    'does not import a discount of type %s',
    (type) => {
      const entry = discount('D', '0.1');
      entry.type = type;
      const result = mapOk(withDiscounts([entry]));
      expect(result.plan.discounts).toEqual([]);
      expect(result.notImported).toEqual([
        'Discount "D": 10% (Quokka cannot tell whether it always applies)',
      ]);
    },
  );

  it.each([['OTHER'], [undefined]])(
    'imports a conditional discount with category %s and quotes its description',
    (category) => {
      const entry = discount('Loyalty', '0.03', { type: 'CONDITIONAL' });
      entry.category = category;
      entry.description = ' For members of the example club. ';
      const result = mapOk(withDiscounts([entry]));
      expect(result.plan.discounts[0].kind).toBe('conditional');
      expect(result.notes).toContain(
        CONDITIONAL_NOTE('Loyalty', 3, 'The plan says: "For members of the example club."'),
      );
    },
  );

  it('ends the sentence when the description has no full stop', () => {
    const entry = discount('D', '0.03', { type: 'CONDITIONAL' });
    entry.description = 'For members of the example club';
    expect(mapOk(withDiscounts([entry])).notes).toContain(
      CONDITIONAL_NOTE('D', 3, 'The plan says: "For members of the example club".'),
    );
  });

  it('says so when a conditional discount does not state its condition', () => {
    const result = mapOk(withDiscounts([discount('D', '0.03', { type: 'CONDITIONAL' })]));
    expect(result.notes).toContain(CONDITIONAL_NOTE('D', 3, NO_CONDITION));
  });

  it('quotes what limits a guaranteed discount, and says nothing when it publishes nothing', () => {
    const entry = discount('D', '0.1');
    expect(mapOk(withDiscounts([entry])).notes).toEqual([NO_CL_NOTE]);
    entry.category = 'DIRECT_DEBIT';
    entry.description = 'First 12 months only';
    expect(mapOk(withDiscounts([entry])).notes).toEqual([
      NO_CL_NOTE,
      GUARANTEED_NOTE(
        'D',
        10,
        'The condition is: pay by direct debit.',
        'The plan says: "First 12 months only".',
      ),
    ]);
  });

  it('follows the type, not the category', () => {
    const debit = discount('Debit', '0.01', { type: 'CONDITIONAL' });
    debit.category = 'DIRECT_DEBIT';
    const sure = discount('Sure', '0.02');
    sure.category = 'PAY_ON_TIME';
    expect(discountsOf(withDiscounts([debit, sure])).map((d) => d.kind)).toEqual([
      'conditional',
      'guaranteed',
    ]);
  });

  it('imports two conditional discounts on one plan, each with its own note', () => {
    const result = mapOk(
      withDiscounts([
        discount('A', '0.02', { type: 'CONDITIONAL' }),
        discount('B', '0.01', { type: 'CONDITIONAL' }),
      ]),
    );
    expect(result.plan.discounts.map((d) => d.percent)).toEqual([2, 1]);
    expect(result.notes).toEqual([
      NO_CL_NOTE,
      CONDITIONAL_NOTE('A', 2, NO_CONDITION),
      CONDITIONAL_NOTE('B', 1, NO_CONDITION),
    ]);
  });

  it('imports the supported discount beside an unsupported one', () => {
    const result = mapOk(
      withDiscounts([
        {
          displayName: 'Credit',
          type: 'GUARANTEED',
          methodUType: 'fixedAmount',
          fixedAmount: { amount: '365.00' },
        },
        discount('Ten', '0.1'),
      ]),
    );
    expect(result.plan.discounts.map((d) => d.label)).toEqual(['Ten']);
    expect(result.notImported).toEqual([
      'Discount "Credit" (a fixed amount of $365.00, which Quokka cannot apply)',
    ]);
  });

  it.each([
    [{ amount: 'abc' }, 'a fixed amount, which Quokka cannot apply'],
    [undefined, 'a fixed amount, which Quokka cannot apply'],
  ])('lists a fixed amount it cannot read (%j) without quoting it', (fixedAmount, reason) => {
    const entry = { displayName: 'C', type: 'OTHER', methodUType: 'fixedAmount', fixedAmount };
    expect(mapOk(withDiscounts([entry])).notImported).toEqual([`Discount "C" (${reason})`]);
  });

  it.each([
    [
      { rate: '0.15', usageAmount: '1000' },
      '15% above a usage threshold of 1000, which Quokka cannot apply',
    ],
    [undefined, 'a percentage above a usage threshold, which Quokka cannot apply'],
    [
      { rate: '0.15', usageAmount: { value: 1000 } },
      '15% above a usage threshold, which Quokka cannot apply',
    ],
    [
      { rate: '0.15', usageAmount: ['1000'] },
      '15% above a usage threshold, which Quokka cannot apply',
    ],
    [
      { rate: '0.15', usageAmount: 'lots' },
      '15% above a usage threshold, which Quokka cannot apply',
    ],
  ])('lists an over-threshold discount (%j)', (percentOverThreshold, reason) => {
    const entry = {
      displayName: 'T',
      type: 'GUARANTEED',
      methodUType: 'percentOverThreshold',
      percentOverThreshold,
    };
    const result = mapOk(withDiscounts([entry]));
    expect(result.plan.discounts).toEqual([]);
    expect(result.notImported).toEqual([`Discount "T" (${reason})`]);
  });

  it('lists every unsupported discount, even when two read the same', () => {
    const credit = {
      displayName: 'Credit',
      type: 'GUARANTEED',
      methodUType: 'fixedAmount',
      fixedAmount: { amount: '50.00' },
    };
    expect(mapOk(withDiscounts([credit, credit])).notImported).toHaveLength(2);
  });

  it.each(['toString', '__proto__', undefined])(
    'does not mistake the method %j for one it knows',
    (method) => {
      const entry = { displayName: 'D', type: 'GUARANTEED', methodUType: method };
      expect(mapOk(withDiscounts([entry])).notImported).toEqual([
        'Discount "D" (calculation method not recognised)',
      ]);
    },
  );

  it.each([
    ['not a list', { displayName: 'x' }],
    ['a list of junk', ['junk']],
  ])('flags discount data that is %s', (_name, value) => {
    const result = mapOk(withDiscounts(value));
    expect(result.plan.discounts).toEqual([]);
    expect(result.notImported).toEqual(['Discount "Discount 1" (could not be read)']);
  });

  it('flags unknown fields, and another method block, on a discount it imports', () => {
    const entry = discount('D', '0.1');
    entry.cap = '100';
    entry.fixedAmount = { amount: '5.00' };
    entry.percentOfBill.minimum = '1';
    const result = mapOk(withDiscounts([entry]));
    expect(result.plan.discounts).toHaveLength(1);
    expect(result.notImported).toEqual([
      'Other discount detail: cap',
      'Other discount detail: fixedAmount',
      'Other discount rate detail: minimum',
    ]);
  });

  it('notes a stated end date on a discount', () => {
    const entry = discount('D', '0.1');
    entry.endDate = '2027-06-30';
    expect(mapOk(withDiscounts([entry])).notes).toEqual([
      NO_CL_NOTE,
      'The discount "D" is published as ending on 2027-06-30. Check that it is still current.',
    ]);
  });

  it.each(UNREADABLE_VALUES)('says so when the end date of a discount is %o', (endDate) => {
    const entry = discount('D', '0.1');
    entry.endDate = endDate;
    expect(mapOk(withDiscounts([entry])).notes).toEqual([
      NO_CL_NOTE,
      `The discount "D" ${UNREADABLE_END}`,
    ]);
  });

  it('imports discounts into a time-of-use plan too', () => {
    const body = readFixture('tou-plan.json');
    body.data.electricityContract.discounts = [discount('D', '0.1')];
    const result = mapOk(body);
    expect(result.plan.type).toBe('time_of_use');
    expect(result.plan.discounts).toHaveLength(1);
    expect(validatePlanShape(result.plan)).toEqual({ ok: true, issues: [] });
  });
});

/** Refusals carry every reason and every other flag (#81). */
function mapRefused(body: unknown) {
  const result = mapPlanDetail(body);
  if (result.ok || result.kind !== 'unsupported') throw new Error('expected an unsupported plan');
  return { ...result, reasons: texts(result.reasons), notImported: texts(result.notImported) };
}

describe('the review flags of an imported plan', () => {
  const imported = () => mapPlanDetail(readFixture('single-rate-many-flags.json'));

  it('names each item with its published amount and frequency, in one pattern', () => {
    const result = imported();
    if (!result.ok) throw new Error(result.message);
    expect(texts(result.notImported)).toEqual([
      'Controlled load "Example hot water": $0.1500 per kWh excl. GST up to 100 kWh, $0.2000 per kWh excl. GST (stepped rates)',
      'Discount "Example welcome credit" (a fixed amount of $50.00, which Quokka cannot apply)',
      'Fee "Late payment": $12.00, fixed fee (not included in bills)',
      'Fee "Credit card processing": 1.5% of the bill (not included in bills)',
      'Eligibility condition "Senior card": "Synthetic seniors rule." (Quokka cannot check whether you qualify)',
      'Metering charge "Example meter charge": $20.00 to $40.00, per year (not included in bills)',
      'Price changes: prices are variable, "Synthetic prices may change after 30 days\' notice." (Quokka uses the prices published today)',
      'Contract term: 1 year',
      AREA,
      'Meter types: Type 4 (Quokka does not know your meter type)',
      'Plan closes to new customers: 2027-06-30',
      'Demand charge "Example summer demand": $0.1500 per kW excl. GST, charged per month, measured per day, 16:00 to 21:00 on MON TUE WED THU FRI (Quokka cannot price demand charges)',
    ]);
  });

  it('puts what can change the bill apart from the conditions to check', () => {
    const result = imported();
    if (!result.ok) throw new Error(result.message);
    const groups = groupFlags(result.notImported);
    expect(groups.map((g) => [g.heading, g.flags.map((f) => f.category)])).toEqual([
      [
        'Can change your bill',
        ['controlled-load', 'discount', 'fee', 'fee', 'metering', 'price-change', 'demand'],
      ],
      [
        'Conditions to check',
        ['eligibility', 'contract-term', 'availability', 'availability', 'availability'],
      ],
    ]);
  });

  it('leaves out a heading with no flags', () => {
    expect(groupFlags([])).toEqual([]);
    expect(groupFlags([{ category: 'fee', text: 'x' }]).map((g) => g.heading)).toEqual([
      'Can change your bill',
    ]);
  });

  it.each([
    ['green power', 'intrinsicGreenPower', { greenPercentage: '0.10' }, ': 10% ('],
    ['a benefit period', 'benefitPeriod', 'First 12 months', 'Benefit period: "First 12 months"'],
    ['expiry terms', 'onExpiryDescription', 'Rates revert.', 'When the term ends: "Rates revert."'],
    [
      'fee text',
      'additionalFeeInformation',
      'See terms.',
      'Additional fee information: "See terms."',
    ],
  ])('flags %s', (_what, key, value, expected) => {
    const body = minimalSingleRate();
    body.data.electricityContract[key] = value;
    expect(mapOk(body).notImported.join('\n')).toContain(expected);
  });

  it('flags a general unit price with the GST the CDS state', () => {
    const body = minimalSingleRate();
    body.data.electricityContract.tariffPeriod[0].singleRate.generalUnitPrice = '0.3000';
    expect(mapOk(body).notImported).toEqual([
      'General unit price: $0.3000 per kWh incl. GST (it applies above an included amount, which Quokka cannot price)',
    ]);
  });

  it('flags a business plan, and says nothing for an ongoing contract at fixed prices', () => {
    const body = minimalSingleRate();
    body.data.electricityContract.termType = 'ONGOING';
    body.data.electricityContract.isFixed = true;
    expect(mapOk(body).notImported).toEqual([]);
    body.data.customerType = 'BUSINESS';
    expect(mapOk(body).notImported).toEqual([
      'Customer type: Business (the plan is not offered to households)',
    ]);
  });

  it('reads the CDR open end date as no closing date', () => {
    const body = minimalSingleRate();
    for (const open of ['9999-12-31', '9999-12-31T00:00:00Z']) {
      body.data.effectiveTo = open;
      expect(mapOk(body).notImported).toEqual([]);
    }
  });

  it('puts no unit after a price it cannot read', () => {
    const body = minimalSingleRate();
    const period = body.data.electricityContract.tariffPeriod[0];
    period.singleRate.generalUnitPrice = 'abc';
    period.demandCharges = [{ displayName: 'D', amount: 0.2 }];
    expect(mapOk(body).notImported).toEqual([
      'Demand charge "D": amount could not be read (Quokka cannot price demand charges)',
      'General unit price: amount could not be read (it applies above an included amount, which Quokka cannot price)',
    ]);
  });

  it('never prints a value that is not text', () => {
    const body = minimalSingleRate();
    const contract = body.data.electricityContract;
    body.data.effectiveTo = { at: 'x' };
    body.data.geography = 'QLD';
    contract.fees = [{ type: {}, term: {}, amount: {}, rate: [1], description: { a: 1 } }];
    contract.fees.push({ type: 'OTHER', term: 'FIXED', amount: { value: 1 } });
    contract.benefitPeriod = { months: 12 };
    contract.meterTypes = { a: 1 };
    contract.variation = ['x'];
    const all = mapOk(body).notImported.join('\n');
    expect(all).not.toContain('[object Object]');
    expect(all).toContain('amount could not be read');
  });

  it.each([
    [undefined, 'per kWh'],
    ['KWH', 'per kWh'],
    ['KW', 'per kW'],
    ['KVA', 'per kVA'],
    ['KVAR', 'per kvar'],
    ['KVARH', 'per kvarh'],
    ['DAYS', 'per day'],
    ['METER', 'per meter'],
    ['MONTH', 'per month'],
    ['NEW_UNIT', 'per NEW_UNIT'],
    [{ a: 1 }, 'per unreadable unit'],
  ])('writes the demand unit %o as "%s"', (measureUnit, expected) => {
    const body = minimalSingleRate();
    body.data.electricityContract.tariffPeriod[0].demandCharges = [
      { displayName: 'D', amount: '0.2', measureUnit },
    ];
    expect(mapOk(body).notImported).toEqual([
      `Demand charge "D": $0.2 ${expected} excl. GST (Quokka cannot price demand charges)`,
    ]);
  });

  it('says that a demand limit could not be read, instead of leaving it blank', () => {
    const body = minimalSingleRate();
    body.data.electricityContract.tariffPeriod[0].demandCharges = [
      { displayName: 'D', minDemand: { a: 1 }, maxDemand: ['x'] },
    ];
    expect(mapOk(body).notImported).toEqual([
      'Demand charge "D": minimum demand could not be read, maximum demand could not be read (Quokka cannot price demand charges)',
    ]);
  });

  it('says that a green power scheme could not be read, instead of leaving it blank', () => {
    const body = minimalSingleRate();
    body.data.electricityContract.greenPowerCharges = [{ displayName: 'G', scheme: { a: 1 } }];
    expect(mapOk(body).notImported).toEqual([
      'Green power charge "G": scheme could not be read (not included in bills)',
    ]);
  });

  it('flags an unknown key among the links, so a later CDS field does not vanish', () => {
    const body = minimalSingleRate();
    body.data.additionalInformation = { overviewUri: 'https://example.test', exitFee: '50' };
    expect(mapOk(body).notImported).toEqual(['Other additional information detail: exitFee']);
  });

  it('says a fee rate is a share of the bill only where its term says so', () => {
    const body = minimalSingleRate();
    body.data.electricityContract.fees = [
      { type: 'CC_PROCESSING', term: 'FIXED', rate: '0.015' },
      { type: 'CC_PROCESSING', term: 'PERCENT_OF_BILL', rate: '0.015' },
    ];
    expect(mapOk(body).notImported).toEqual([
      'Fee "Credit card processing": 1.5%, fixed fee (not included in bills)',
      'Fee "Credit card processing": 1.5% of the bill (not included in bills)',
    ]);
  });

  it('quotes a charge rate of 1 as published, as discounts do, but reads a share of 1 as 100%', () => {
    const body = minimalSingleRate();
    const contract = body.data.electricityContract;
    contract.fees = [{ type: 'OTHER', term: 'PERCENT_OF_BILL', rate: '1' }];
    contract.greenPowerCharges = [
      { displayName: 'G', tiers: [{ percentGreen: '1', rate: '1.0' }] },
    ];
    contract.intrinsicGreenPower = { greenPercentage: '1' };
    expect(mapOk(body).notImported).toEqual([
      'Fee "Other": rate published as "1" (not included in bills)',
      'Green power charge "G": 100% green costs rate published as "1.0" (not included in bills)',
      'Green power included in the plan: 100% (Quokka does not show green power)',
    ]);
  });

  it('flags an unreadable item and an unreadable list instead of dropping them', () => {
    const body = minimalSingleRate();
    body.data.electricityContract.fees = ['junk'];
    body.data.electricityContract.incentives = { displayName: 'not a list' };
    expect(mapOk(body).notImported).toEqual([
      'Incentive 1 (could not be read)',
      'Fee 1 (could not be read)',
    ]);
  });

  it('quotes a green power share that is not a CDS fraction, without turning it into 10000%', () => {
    const body = minimalSingleRate();
    body.data.electricityContract.greenPowerCharges = [
      { displayName: 'G', tiers: [{ percentGreen: '100.00', amount: '0.1' }] },
    ];
    expect(mapOk(body).notImported).toEqual([
      'Green power charge "G": rate published as "100.00" green costs $0.1 (not included in bills)',
    ]);
  });

  it('flags unknown fields inside the items it lists', () => {
    const body = minimalSingleRate();
    const contract = body.data.electricityContract;
    contract.fees = [{ type: 'OTHER', surcharge: '1' }];
    contract.greenPowerCharges = [{ displayName: 'G', tiers: [{ floor: '1' }] }];
    contract.tariffPeriod[0].demandCharges = [{ displayName: 'D', ratchet: true }];
    body.data.geography = { distributors: ['ENERGEX'], includedSuburbs: ['x'] };
    expect(mapOk(body).notImported).toEqual(
      expect.arrayContaining([
        'Other fee detail: surcharge',
        'Other green power tier detail: floor',
        'Other demand charge detail: ratchet',
        'Other plan area detail: includedSuburbs',
      ]),
    );
  });

  it('lists only the first few postcodes of a long list', () => {
    const body = minimalSingleRate();
    body.data.geography = {
      distributors: ['ENERGEX'],
      excludedPostcodes: Array.from({ length: 25 }, (_, i) => String(4000 + i)),
    };
    expect(mapOk(body).notImported).toEqual([
      'Plan area: ENERGEX network, not postcodes 4000 4001 4002 4003 4004 4005 4006 4007 4008 4009 and 15 more (Quokka does not check your address)',
    ]);
  });
});

describe('volume caps in published prices', () => {
  const capped = (volume: unknown) => ({
    scheme: 'OTHER',
    payerType: 'GOVERNMENT',
    displayName: 'Cap',
    tariffUType: 'singleTariff',
    singleTariff: { rates: [{ unitPrice: '0.1', measureUnit: 'KVARH', volume }] },
  });

  it('writes a feed-in cap in the unit of its rate', () => {
    const body = minimalSingleRate();
    body.data.electricityContract.solarFeedInTariff = [capped(10)];
    expect(mapOk(body).notImported.join('\n')).toContain('$0.1 per kvarh up to 10 kvarh');
  });

  it('says that a cap could not be read, instead of leaving it blank', () => {
    const body = minimalSingleRate();
    body.data.electricityContract.solarFeedInTariff = [capped({ a: 1 })];
    expect(mapOk(body).notImported.join('\n')).toContain(
      '$0.1 per kvarh up to a volume that could not be read',
    );
  });

  it('keeps a controlled load cap in kWh, as the CDS state', () => {
    const body = minimalSingleRate();
    body.data.electricityContract.controlledLoad = [
      {
        displayName: 'Hot water',
        rateBlockUType: 'singleRate',
        singleRate: {
          dailySupplyCharge: '0.0500',
          rates: [{ unitPrice: '0.2', measureUnit: 'DAYS', volume: 10 }],
        },
      },
    ];
    expect(mapOk(body).notImported.join('\n')).toContain('$0.2 per day excl. GST up to 10 kWh');
  });
});

describe('the review flags of a refused plan', () => {
  it('lists every reason, and the other flags, not only the first problem', () => {
    const result = mapRefused(readFixture('refused-stepped-banded.json'));
    expect(result.planName).toBe('Example Stepped Saver');
    expect(result.reasons).toEqual([
      'Banded daily supply charge (the supply charge changes with usage, and Quokka holds one charge per day)',
      'Usage rates "Anytime" (stepped rates: the price changes with the amount used, which Quokka cannot price)',
    ]);
    expect(result.notImported).toEqual([
      'Fee "Disconnect move out": $25.00, fixed fee (not included in bills)',
      AREA,
    ]);
    expect(result.message).toContain("Check the retailer's plan documents.");
  });

  it('names a demand tariff period as demand charges, not as a season', () => {
    const body = minimalSingleRate();
    const periods = body.data.electricityContract.tariffPeriod;
    periods.push({
      displayName: 'Demand',
      startDate: '11-01',
      endDate: '03-31',
      rateBlockUType: 'demandCharges',
      demandCharges: [{ displayName: 'Summer peak', amount: '0.2' }],
    });
    const result = mapRefused(body);
    expect(result.reasons).toEqual([
      'Demand tariff period "Demand" (Quokka cannot price demand charges)',
    ]);
    expect(result.notImported).toEqual([
      'Demand charge "Summer peak": $0.2 per kWh excl. GST (Quokka cannot price demand charges)',
    ]);
  });

  it('refuses a plan with only a demand tariff', () => {
    const body = minimalSingleRate();
    body.data.electricityContract.tariffPeriod[0] = {
      displayName: 'Demand only',
      startDate: '07-01',
      endDate: '06-30',
      rateBlockUType: 'demandCharges',
    };
    expect(mapRefused(body).reasons).toEqual([
      'Demand tariff period "Demand only" (Quokka cannot price demand charges)',
    ]);
  });

  it('tells seasonal periods from several whole-year periods', () => {
    expect(mapRefused(readFixture('tou-plan-seasonal.json')).reasons).toEqual([
      'Seasonal rates: "Summer" and "Winter" (the plan has more than one tariff period, and Quokka prices one set of rates all year)',
    ]);
    const body = minimalSingleRate();
    const periods = body.data.electricityContract.tariffPeriod;
    periods.push(structuredClone(periods[0]));
    expect(mapRefused(body).reasons[0]).toContain('Several tariff periods');
  });

  it('names a pricing model, a rate structure and a gas plan', () => {
    const flexible = minimalSingleRate();
    flexible.data.electricityContract.pricingModel = 'FLEXIBLE';
    flexible.data.electricityContract.tariffPeriod[0].rateBlockUType = 'other';
    expect(mapRefused(flexible).reasons).toEqual([
      'Pricing model "FLEXIBLE" (this pricing model is not supported, for example flexible or quota pricing)',
      'Tariff period "Usage" (the rate structure "other" is not supported)',
    ]);
    const gas = minimalSingleRate();
    gas.data.fuelType = 'GAS';
    expect(mapRefused(gas).reasons).toEqual(['Gas plan (Quokka compares electricity plans only)']);
  });

  it('says so when a tariff period has no rate structure', () => {
    const body = minimalSingleRate();
    delete body.data.electricityContract.tariffPeriod[0].rateBlockUType;
    expect(mapRefused(body).reasons).toEqual([
      'Tariff period "Usage" (its rate structure could not be read)',
    ]);
  });

  it('does not say a feed-in rate was left at 0, because nothing was filled in', () => {
    const body = readFixture('tou-plan-seasonal.json');
    body.data.electricityContract.solarFeedInTariff = [fit('Bonus', '0.4400', 'GOVERNMENT')];
    expect(mapRefused(body).notImported).not.toContain(FEED_IN_LEFT);
  });
});

describe('plans outside Queensland (#101)', () => {
  const outside = (networks: string) =>
    `Plan area: ${networks} (Quokka compares Queensland plans on the Energex and Ergon networks only)`;
  const UNREAD = 'Plan area: distributor could not be read (Quokka does not check your address)';

  const forDistributors = (distributors: unknown) => {
    const body = minimalSingleRate();
    body.data.geography = { distributors };
    return body;
  };

  it('refuses a single-rate plan and names its distributor', () => {
    const result = mapRefused(forDistributors(['Ausgrid']));
    expect(result.reasons).toEqual([outside('Ausgrid network')]);
    expect(result.message).toBe(
      `${outside('Ausgrid network')}. Check the retailer's plan documents.`,
    );
  });

  it('refuses a time-of-use plan, and still lists its area', () => {
    const result = mapRefused(readFixture('tou-plan-interstate.json'));
    expect(result.reasons).toEqual([outside('Ausgrid network')]);
    // No "does not check your address" here: the reason above has just turned the plan down.
    expect(result.notImported).toContain('Plan area: Ausgrid network, only postcodes 2000');
  });

  it('names every distributor the plan lists, the same way in the reason and the flag', () => {
    const essential = [
      'Essential Energy',
      'Essential Energy Standard',
      'Essential Energy Far West',
    ];
    const named =
      'Essential Energy, Essential Energy Standard and Essential Energy Far West networks';
    const result = mapRefused(forDistributors(essential));
    expect(result.reasons).toEqual([outside(named)]);
    expect(result.notImported).toEqual([`Plan area: ${named}`]);
  });

  it('puts the area first among several reasons, and keeps the other flags', () => {
    const body = readFixture('refused-stepped-banded.json');
    body.data.geography.distributors = ['Ausgrid'];
    const result = mapRefused(body);
    expect(result.reasons).toHaveLength(3);
    expect(result.reasons[0]).toBe(outside('Ausgrid network'));
    expect(result.notImported).toContain(
      'Fee "Disconnect move out": $25.00, fixed fee (not included in bills)',
    );
  });

  it.each([['Energex'], ['ENERGEX'], ['Ergon'], [' ergon ']])(
    'imports a plan for %j, in any letter case',
    (name) => {
      mapOk(forDistributors([name]));
    },
  );

  it.each([['Ergon Energy'], ['Energex Limited'], ['ERGON ENERGY NETWORK']])(
    'does not refuse %j, because the name starts with a Queensland distributor',
    (name) => {
      expect(mapOk(forDistributors(['Ausgrid', name])).plan.type).toBe('flat_rate');
      expect(mapOk(forDistributors([name])).notImported).toEqual([
        `Plan area: ${name} network (Quokka does not check your address)`,
      ]);
    },
  );

  it('refuses a name that only begins with the same letters', () => {
    expect(mapRefused(forDistributors(['Ergonomic Power'])).reasons).toEqual([
      outside('Ergonomic Power network'),
    ]);
  });

  it('keeps the single error line for a malformed interstate response', () => {
    const body = forDistributors(['Ausgrid']);
    delete body.data.electricityContract;
    expect(mapPlanDetail(body)).toMatchObject({ ok: false, kind: 'unexpected' });
  });

  it('imports a plan that lists a Queensland distributor beside an interstate one', () => {
    mapOk(forDistributors(['Essential', 'Energex']));
  });

  it('imports a plan with no geography, which the CDS say is not limited by area', () => {
    expect(mapOk(minimalSingleRate()).notImported).toEqual([]);
  });

  it.each([
    ['an empty list', []],
    ['no list', undefined],
    ['a value that is not a list', 'Ausgrid'],
    ['entries that are not text', [{ name: 'Ausgrid' }]],
    ['blank text', ['  ']],
  ])('imports a plan with %s of distributors, and says it could not be read', (_n, listed) => {
    const body = forDistributors(listed);
    body.data.geography.includedPostcodes = ['4000'];
    expect(mapOk(body).notImported).toEqual([
      'Plan area: distributor could not be read, only postcodes 4000 (Quokka does not check your address)',
    ]);
  });

  it('says the distributor could not be read when the geography is empty', () => {
    const body = minimalSingleRate();
    body.data.geography = {};
    expect(mapOk(body).notImported).toEqual([UNREAD]);
  });
});
