import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import type { FetchFn } from './client';
import {
  DETAIL_CONCURRENCY,
  describeVersion,
  groupPlans,
  latestOnly,
  loadPlanList,
  loadPlanVersions,
  retryPlanVersions,
} from './planList';

function fixture(name: string): Record<string, unknown> {
  const url = new URL(`../../../fixtures/cdr/${name}.json`, import.meta.url);
  return JSON.parse(readFileSync(url, 'utf-8'));
}

const listed = [1, 2].flatMap(
  (page) => (fixture(`plan-list-page-${page}`).data as { plans: unknown[] }).plans,
);
const NOW = new Date('2026-12-29T00:00:00Z');

const id = (n: string) => `ORI00001${n}MRE1@EME`;

/** A fixture plan with `change` applied to its electricity contract. */
function detailBody(name: string, change?: (contract: Record<string, unknown>) => void) {
  const body = fixture(name);
  change?.((body.data as { electricityContract: Record<string, unknown> }).electricityContract);
  return body;
}

const labelOf = (body: Record<string, unknown>) =>
  describeVersion('ORI0000001MRE1@EME', { ok: true, body }).label;

describe('groupPlans', () => {
  it('lists Queensland household plans by distributor, then name', () => {
    expect(groupPlans(listed, NOW)).toEqual([
      {
        distributor: 'Energex',
        names: [
          { name: 'Example Both Areas Saver', planIds: [id('10')] },
          { name: 'Example Open To All', planIds: [id('11')] },
          { name: 'Example Saver', planIds: [id('01'), id('02'), id('03')] },
        ],
      },
      {
        distributor: 'Ergon',
        names: [
          { name: 'Example Both Areas Saver', planIds: [id('10')] },
          { name: 'Example Regional Saver', planIds: [id('04')] },
        ],
      },
    ]);
  });

  const base = {
    planId: 'ORI9999999MRE1@EME',
    displayName: 'Base',
    fuelType: 'ELECTRICITY',
    customerType: 'RESIDENTIAL',
    geography: { distributors: ['Energex'] },
  };

  it.each([
    ['a Victorian plan', { planId: 'ORI9999999MRE1@VEC' }],
    ['a business plan', { customerType: 'BUSINESS' }],
    ['a gas plan', { fuelType: 'GAS' }],
    ['an interstate plan', { geography: { distributors: ['Ausgrid'] } }],
    // Link import accepts this spelling; the dropdowns group by the exact name (ADR-0018).
    ['a distributor spelt another way', { geography: { distributors: ['Ergon Energy'] } }],
    ['a plan with no geography', { geography: undefined }],
    ['an ended plan', { effectiveTo: '2026-12-15T00:00:00.000Z' }],
    ['a plan not yet on sale', { effectiveFrom: '2027-01-01T00:00:00.000Z' }],
  ])('leaves out %s', (_name, change) => {
    expect(groupPlans([base], NOW)).toHaveLength(1);
    expect(groupPlans([{ ...base, ...change }], NOW)).toEqual([]);
  });

  it('keeps a plan whose dates cannot be read', () => {
    expect(groupPlans([{ ...base, effectiveTo: 'soon' }], NOW)).toHaveLength(1);
  });

  it('lists a plan with no name under its ID', () => {
    const [group] = groupPlans([{ ...base, displayName: undefined }], NOW);
    expect(group.names).toEqual([{ name: base.planId, planIds: [base.planId] }]);
  });

  it('skips entries that are not plans, and repeats of a plan', () => {
    const [group] = groupPlans([null, 'plan', [], {}, base, base], NOW);
    expect(group.names).toEqual([{ name: 'Base', planIds: [base.planId] }]);
  });
});

const listFetch = vi.fn<FetchFn>(async (url) => {
  const page = new URL(url).searchParams.get('page');
  return new Response(JSON.stringify(fixture(`plan-list-page-${page}`)));
});

describe('loadPlanList', () => {
  it('returns the grouped list with no warning', async () => {
    const result = await loadPlanList('origin', listFetch, undefined, NOW);
    expect(result).toEqual({ ok: true, groups: groupPlans(listed, NOW), warning: null });
  });

  it('warns when Energy Made Easy leaves plans out', async () => {
    const body = { data: { plans: [{ planId: 'A' }] }, meta: { totalRecords: 2, totalPages: 1 } };
    const result = await loadPlanList('origin', async () => new Response(JSON.stringify(body)));
    expect(result).toMatchObject({
      ok: true,
      warning: expect.stringContaining("did not send 1 of this retailer's plans"),
    });
  });

  it.each([
    ['a network failure', new TypeError('Failed to fetch'), 'internet connection'],
    ['a server error', new Response('', { status: 503 }), 'status 503'],
    ['an unreadable reply', new Response('<html>'), 'could not read'],
  ])('explains %s and keeps manual entry open', async (_name, response, text) => {
    const result = await loadPlanList('origin', async () => {
      if (response instanceof Error) throw response;
      return response;
    });
    if (result.ok) throw new Error('expected a failure');
    expect(result.message).toContain(text);
    expect(result.message).toContain('enter the plan manually');
  });

  it('refuses a brand path that is not in the table, without calling the network', async () => {
    const fetchFn = vi.fn<FetchFn>();
    expect(await loadPlanList('../evil', fetchFn)).toMatchObject({ ok: false });
    expect(fetchFn).not.toHaveBeenCalled();
  });
});

describe('describeVersion', () => {
  it('gives the rate, supply charge and ID of a single-rate plan', () => {
    expect(labelOf(detailBody('single-rate-plan'))).toBe(
      'Single rate 27.5 c/kWh, $1.10/day, 5 c/kWh feed-in, no controlled load, on sale from 1 July 2025, ORI0000001MRE1',
    );
  });

  it('gives the controlled load rate, which alone may tell two plans apart', () => {
    expect(labelOf(detailBody('controlled-load-feed-in-plan'))).toBe(
      'Single rate 27.5 c/kWh, $1.10/day, 6 c/kWh feed-in, 1 controlled load at 19.8 c/kWh plus 5.5 c/day, on sale from 1 July 2025, ORI0000001MRE1',
    );
  });

  it('gives every distinct controlled load rate', () => {
    const body = detailBody('controlled-load-feed-in-plan', (contract) => {
      const [first] = contract.controlledLoad as Record<string, unknown>[];
      const second = structuredClone(first) as { singleRate: { rates: { unitPrice: string }[] } };
      second.singleRate.rates[0].unitPrice = '0.1600';
      contract.controlledLoad = [first, second];
    });
    expect(labelOf(body)).toContain('2 controlled loads at 17.6 and 19.8 c/kWh');
  });

  it('says when a controlled load cannot be imported', () => {
    expect(labelOf(detailBody('controlled-load-feed-in-unsupported'))).toContain(
      '1 controlled load (not imported)',
    );
  });

  it('gives each time-of-use rate', () => {
    expect(labelOf(detailBody('tou-plan'))).toMatch(/^Time of use 22 \/ 33 \/ 44 c\/kWh, /);
  });

  it('counts a controlled load that is not a list, as the mapper does', () => {
    const body = detailBody('single-rate-plan', (contract) => {
      contract.controlledLoad = { displayName: 'Not a list' };
    });
    expect(labelOf(body)).toContain('1 controlled load (not imported)');
  });

  type Contract = Record<string, unknown>;
  const first = (value: unknown) => (value as Contract[])[0];
  const price = (value: unknown, unitPrice: string) => {
    first((value as Contract).rates).unitPrice = unitPrice;
  };

  it.each<[string, string, (contract: Contract) => void]>([
    [
      'one time-of-use rate',
      'tou-plan',
      (c) => price(first(first(c.tariffPeriod).timeOfUseRates), '0.4100'),
    ],
    [
      'the feed-in rate',
      'controlled-load-feed-in-plan',
      (c) => price(first(c.solarFeedInTariff).singleTariff, '0.0800'),
    ],
    [
      'the controlled load daily charge',
      'controlled-load-feed-in-plan',
      (c) => {
        (first(c.controlledLoad).singleRate as Contract).dailySupplyCharge = '0.0900';
      },
    ],
  ])('tells apart plans that differ only in %s', (_what, name, change) => {
    expect(labelOf(detailBody(name, change))).not.toBe(labelOf(detailBody(name)));
  });

  it('mentions demand charges', () => {
    const body = detailBody('tou-plan', (contract) => {
      const [period] = contract.tariffPeriod as Record<string, unknown>[];
      period.demandCharges = [{ displayName: 'Demand' }];
    });
    expect(labelOf(body)).toContain(', demand charges, ');
  });

  it('names incentives, which can be all that separates two versions', () => {
    const body = detailBody('single-rate-plan', (contract) => {
      contract.incentives = [{ displayName: 'Account Credit' }, { description: 'No name' }];
    });
    expect(labelOf(body)).toContain('incentives: Account Credit and unnamed, ');
  });

  it('calls an incentive unnamed when its name is not readable text', () => {
    const body = detailBody('single-rate-plan', (contract) => {
      contract.incentives = [
        { displayName: 'Account Credit' },
        { displayName: { en: 'Sign-up bonus' } },
        { displayName: ['Sign-up', 'bonus'] },
        { displayName: 50 },
      ];
    });
    expect(labelOf(body)).toContain('incentives: Account Credit and unnamed and unnamed and 50, ');
    expect(labelOf(body)).not.toContain('[object Object]');
  });

  it('gives each discount', () => {
    expect(labelOf(detailBody('discounts-percentage'))).toContain(
      '10% guaranteed discount, 5% conditional discount, ',
    );
  });

  it('gives the reason and the ID for a plan that cannot be imported', () => {
    const label = labelOf(detailBody('tou-plan-seasonal'));
    expect(label).toMatch(
      /^Cannot be imported: Seasonal rates: .*\)\. Other details: no controlled load, .*ORI0000001MRE1$/,
    );
  });

  it('gives every reason for a refusal, without the advice the review panel adds', () => {
    const label = labelOf(detailBody('refused-stepped-banded'));
    expect(label).toContain('Banded daily supply charge');
    expect(label).toContain('); Usage rates "Anytime" (stepped rates');
    expect(label).not.toContain('plan documents');
  });

  it('gives the reason and the ID when details did not load', () => {
    expect(describeVersion('ORI1@EME', { ok: false, kind: 'network' }).label).toBe(
      'Details not loaded: Energy Made Easy could not be reached. ORI1',
    );
  });
});

describe('loadPlanVersions', () => {
  const ids = Array.from({ length: 10 }, (_, i) => `ORI${i}@EME`);

  it(`fetches at most ${DETAIL_CONCURRENCY} at a time and reports progress`, async () => {
    let running = 0;
    let most = 0;
    const fetchFn = vi.fn<FetchFn>(async () => {
      most = Math.max(most, ++running);
      await new Promise((resolve) => setTimeout(resolve, 1));
      running--;
      return new Response(JSON.stringify(fixture('single-rate-plan')));
    });
    const onProgress = vi.fn();
    const versions = await loadPlanVersions('origin', ids, { fetchFn, onProgress });
    expect(most).toBe(DETAIL_CONCURRENCY);
    expect(versions.map((v) => v.planId)).toEqual(ids);
    expect(onProgress).toHaveBeenLastCalledWith(10);
    for (const [, init] of fetchFn.mock.calls) expect(init?.headers).toEqual({ 'x-v': '3' });
  });

  it('keeps a plan whose details fail, after the ones that loaded', async () => {
    const fetchFn: FetchFn = async (url) =>
      url.includes('ORI0%40EME')
        ? new Response('', { status: 500 })
        : new Response(JSON.stringify(fixture('single-rate-plan')));
    const versions = await loadPlanVersions('origin', ids.slice(0, 2), { fetchFn });
    expect(versions.map((v) => v.planId)).toEqual(['ORI1@EME', 'ORI0@EME']);
    expect(versions[1].label).toContain('Details not loaded');
    expect(versions.map((v) => v.loaded)).toEqual([true, false]);
  });

  it('starts no more requests once cancelled', async () => {
    const controller = new AbortController();
    const fetchFn = vi.fn<FetchFn>(async () => {
      controller.abort();
      throw new DOMException('Aborted', 'AbortError');
    });
    await loadPlanVersions('origin', ids, { fetchFn, signal: controller.signal });
    expect(fetchFn).toHaveBeenCalledTimes(1);
  });
});

describe('retryPlanVersions', () => {
  const ids = ['ORI0@EME', 'ORI1@EME', 'ORI2@EME'];
  const good = () => new Response(JSON.stringify(fixture('single-rate-plan')));
  const failing =
    (...down: string[]): FetchFn =>
    async (url) =>
      down.some((bad) => url.includes(bad)) ? new Response('', { status: 500 }) : good();

  it('fetches only the versions that failed, and keeps the others', async () => {
    const current = await loadPlanVersions('origin', ids, { fetchFn: failing('ORI0', 'ORI2') });
    const fetchFn = vi.fn<FetchFn>(failing('ORI2'));
    const onProgress = vi.fn();
    const versions = await retryPlanVersions('origin', current, { fetchFn, onProgress });
    expect(fetchFn.mock.calls.map(([url]) => url.split('/').at(-1)).sort()).toEqual([
      'ORI0%40EME',
      'ORI2%40EME',
    ]);
    expect(onProgress).toHaveBeenLastCalledWith(2);
    // Loadable versions come first again once one recovers.
    expect(versions.map((v) => [v.planId, v.loaded])).toEqual([
      ['ORI0@EME', true],
      ['ORI1@EME', true],
      ['ORI2@EME', false],
    ]);
  });

  it('keeps every version when the retry is cancelled', async () => {
    const current = await loadPlanVersions('origin', ids, { fetchFn: failing(...ids) });
    const controller = new AbortController();
    controller.abort();
    const versions = await retryPlanVersions('origin', current, {
      fetchFn: failing(),
      signal: controller.signal,
    });
    expect(versions).toEqual(current);
  });
});

describe('latestOnly', () => {
  it('cancels the earlier request when a new one starts', () => {
    const requests = latestOnly();
    const first = requests.start();
    const second = requests.start();
    expect(first.aborted).toBe(true);
    expect(second.aborted).toBe(false);
    requests.cancel();
    expect(second.aborted).toBe(true);
  });
});
