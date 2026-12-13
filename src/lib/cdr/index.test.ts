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
    if (!result.ok) expect(result.message).toContain('Retailer not recognised');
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
