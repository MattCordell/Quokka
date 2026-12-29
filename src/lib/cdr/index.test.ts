import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { importPlanFromEme } from './index';
import type { FetchFn } from './client';

function fixtureText(name: string): string {
  return readFileSync(new URL(`../../../fixtures/cdr/${name}`, import.meta.url), 'utf-8');
}

function respond(response: Response | Error) {
  return vi.fn<FetchFn>(async () => {
    if (response instanceof Error) throw response;
    return response;
  });
}

describe('importPlanFromEme', () => {
  it('imports a single-rate plan from a link, calling the right URL', async () => {
    const fetchFn = respond(new Response(fixtureText('single-rate-plan.json'), { status: 200 }));
    const result = await importPlanFromEme(
      'https://www.energymadeeasy.gov.au/plan?id=ORI0000001MRE1',
      fetchFn,
    );
    expect(fetchFn.mock.calls[0][0]).toBe(
      'https://cdr.energymadeeasy.gov.au/origin/cds-au/v1/energy/plans/ORI0000001MRE1%40EME',
    );
    if (!result.ok) throw new Error(result.message);
    expect(result.plan.usage.generalRateCentsPerKwh).toBe(27.5);
    expect(result.notImported.length).toBeGreaterThan(0);
  });

  it('shows "retailer not recognised" for an unknown prefix, without calling the network', async () => {
    const fetchFn = respond(new Response('{}'));
    const result = await importPlanFromEme('XYZ1234567MRE1', fetchFn);
    expect(result).toMatchObject({ ok: false, kind: 'unknown-retailer' });
    if (!result.ok) {
      expect(result.message).toContain('Retailer not recognised');
      expect(result.message).toContain('Choose your retailer');
      expect(result.message).toContain('enter the plan manually');
    }
    expect(fetchFn).not.toHaveBeenCalled();
  });

  it('rejects text that is not a link or id, without calling the network', async () => {
    const fetchFn = respond(new Response('{}'));
    expect(await importPlanFromEme('not a link', fetchFn)).toMatchObject({
      ok: false,
      kind: 'invalid-link',
    });
    expect(fetchFn).not.toHaveBeenCalled();
  });

  it.each([
    ['a network failure', new TypeError('Failed to fetch'), 'network'],
    ['a 404', new Response('', { status: 404 }), 'not-found'],
    ['a 500', new Response('', { status: 500 }), 'http'],
    ['a non-JSON body', new Response('<html>', { status: 200 }), 'bad-body'],
    ['an unexpected JSON body', new Response('{"hello":1}', { status: 200 }), 'unexpected'],
  ] as const)(
    'gives a clear message for %s and keeps manual entry open',
    async (_n, response, kind) => {
      const result = await importPlanFromEme('ORI0000001MRE1', respond(response));
      expect(result).toMatchObject({ ok: false, kind });
      if (!result.ok) {
        expect(result.message.length).toBeGreaterThan(20);
        expect(result.message).toContain('enter the plan manually');
      }
    },
  );

  describe('with a retailer chosen by the user', () => {
    // A prefix that no row in the brand-path table has.
    const UNKNOWN_ID = 'XYZ1234567MRE1';

    it('calls that retailer and returns the plan', async () => {
      const fetchFn = respond(new Response(fixtureText('single-rate-plan.json'), { status: 200 }));
      const result = await importPlanFromEme(UNKNOWN_ID, fetchFn, 'ovo-energy');
      expect(fetchFn.mock.calls[0][0]).toBe(
        'https://cdr.energymadeeasy.gov.au/ovo-energy/cds-au/v1/energy/plans/XYZ1234567MRE1%40EME',
      );
      if (!result.ok) throw new Error(result.message);
      expect(result.plan.usage.generalRateCentsPerKwh).toBe(27.5);
    });

    it('uses the chosen retailer even when the prefix is recognised', async () => {
      const fetchFn = respond(new Response(fixtureText('single-rate-plan.json'), { status: 200 }));
      await importPlanFromEme('ORI0000001MRE1', fetchFn, 'agl');
      expect(fetchFn.mock.calls[0][0]).toContain('/agl/');
    });

    it.each(['', 'not-a-retailer', '../origin', 'AGL'])(
      'refuses the brand path "%s", which is not in the table, without calling the network',
      async (brandPath) => {
        const fetchFn = respond(new Response('{}'));
        const result = await importPlanFromEme(UNKNOWN_ID, fetchFn, brandPath);
        expect(result).toMatchObject({ ok: false, kind: 'unknown-retailer' });
        expect(fetchFn).not.toHaveBeenCalled();
      },
    );

    it('says after a 404 that the plan may belong to a different retailer', async () => {
      const result = await importPlanFromEme(
        UNKNOWN_ID,
        respond(new Response('', { status: 404 })),
        'agl',
      );
      expect(result).toMatchObject({ ok: false, kind: 'not-found' });
      if (!result.ok) {
        expect(result.message).toContain('different retailer');
        expect(result.message).toContain('enter the plan manually');
      }
    });

    it('does not suggest a different retailer when the prefix picked the retailer', async () => {
      const result = await importPlanFromEme(
        'ORI0000001MRE1',
        respond(new Response('', { status: 404 })),
      );
      if (result.ok) throw new Error('expected a failure');
      expect(result.message).not.toContain('different retailer');
    });

    it.each([
      ['a network failure', new TypeError('Failed to fetch'), 'network'],
      ['a 500', new Response('', { status: 500 }), 'http'],
      ['a non-JSON body', new Response('<html>', { status: 200 }), 'bad-body'],
      ['an unexpected JSON body', new Response('{"hello":1}', { status: 200 }), 'unexpected'],
    ] as const)('gives the usual message for %s', async (_n, response, kind) => {
      const result = await importPlanFromEme(UNKNOWN_ID, respond(response), 'agl');
      expect(result).toMatchObject({ ok: false, kind });
      if (!result.ok) expect(result.message).toContain('enter the plan manually');
    });
  });

  it('imports a time-of-use plan as a TouPlan', async () => {
    const result = await importPlanFromEme(
      'ORI0000002MRE1',
      respond(new Response(fixtureText('tou-plan.json'), { status: 200 })),
    );
    if (!result.ok) throw new Error(result.message);
    expect(result.plan.type).toBe('time_of_use');
    expect(result.adjustments).toEqual([]);
  });

  it('reports the inclusive-end adjustments on a time-of-use import', async () => {
    const result = await importPlanFromEme(
      'ORI0000003MRE1',
      respond(new Response(fixtureText('tou-plan-inclusive-ends.json'), { status: 200 })),
    );
    if (!result.ok) throw new Error(result.message);
    expect(result.adjustments.length).toBeGreaterThan(0);
  });

  it('refuses a seasonal time-of-use plan and points to manual entry', async () => {
    const result = await importPlanFromEme(
      'ORI0000005MRE1',
      respond(new Response(fixtureText('tou-plan-seasonal.json'), { status: 200 })),
    );
    expect(result).toMatchObject({ ok: false, kind: 'unsupported' });
    if (!result.ok) expect(result.message).toContain('enter the plan manually');
  });
});

describe('importPlanFromEme: the review panel', () => {
  const plan = (name: string) => respond(new Response(fixtureText(name), { status: 200 }));

  it('links an imported plan to its page, built from the id and not from the pasted text', async () => {
    const result = await importPlanFromEme(
      'javascript:alert(1)//?id=ori0000010mre1%40eme&postcode=4000',
      plan('single-rate-many-flags.json'),
    );
    if (!result.ok) throw new Error(result.message);
    expect(result.emeUrl).toBe(
      'https://www.energymadeeasy.gov.au/plan?id=ORI0000010MRE1&postcode=4000',
    );
  });

  it('carries the reasons, flags and link of a refused plan', async () => {
    const result = await importPlanFromEme('ORI0000011MRE1', plan('refused-stepped-banded.json'));
    if (result.ok || result.kind !== 'unsupported') throw new Error('expected a refusal');
    expect(result.reasons.map((r) => r.category)).toEqual(['banded-supply', 'stepped']);
    expect(result.notImported.map((f) => f.category)).toEqual(['fee', 'availability']);
    expect(result.planName).toBe('Example Stepped Saver');
    expect(result.emeUrl).toBe('https://www.energymadeeasy.gov.au/plan?id=ORI0000011MRE1');
    expect(result.message).toContain('enter the plan manually');
  });
  it('refuses an interstate plan, keeping its link and manual entry', async () => {
    const result = await importPlanFromEme(
      'https://www.energymadeeasy.gov.au/plan?id=ORI0000012MRE1&postcode=2000',
      plan('tou-plan-interstate.json'),
    );
    if (result.ok || result.kind !== 'unsupported') throw new Error('expected a refusal');
    expect(result.reasons.map((r) => r.category)).toEqual(['availability']);
    expect(result.message).toContain('Ausgrid network (Quokka compares Queensland plans');
    expect(result.message).toContain('enter the plan manually');
    expect(result.emeUrl).toBe(
      'https://www.energymadeeasy.gov.au/plan?id=ORI0000012MRE1&postcode=2000',
    );
  });
});

describe('importPlanFromEme from a plan list', () => {
  // Typed text is upper-cased and checked; an ID the list gave must reach the gateway unchanged.
  it.each(['ORI0000001mre1@EME', 'ORI-0000001.MRE1@EME'])(
    'asks for the listed ID %s exactly as given',
    async (planId) => {
      const fetchFn = respond(new Response(fixtureText('single-rate-plan.json'), { status: 200 }));
      const result = await importPlanFromEme(planId, fetchFn, 'origin', 'plan-list');
      expect(result).toMatchObject({ ok: true });
      expect(fetchFn.mock.calls[0][0]).toBe(
        `https://cdr.energymadeeasy.gov.au/origin/cds-au/v1/energy/plans/${planId.replace('@', '%40')}`,
      );
    },
  );

  it('does not suggest a wrong retailer or link when the listed plan is gone', async () => {
    const result = await importPlanFromEme(
      'ORI0000001MRE1@EME',
      async () => new Response('', { status: 404 }),
      'origin',
      'plan-list',
    );
    if (result.ok) throw new Error('expected a failure');
    expect(result.message).toContain('lists plan ID ORI0000001MRE1 but has no details');
    expect(result.message).not.toContain('different retailer');
    expect(result.message).not.toContain('link');
    expect(result.message).toContain('enter the plan manually');
  });
});
