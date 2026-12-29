import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import {
  CDR_HOST,
  MAX_LIST_PLANS,
  fetchPlanDetail,
  fetchPlanList,
  planDetailUrl,
  planListUrl,
  type FetchFn,
} from './client';

// Headers the gateway's preflight allows, plus what a browser adds on its own.
const ALLOWED_HEADERS = new Set([
  'x-v',
  'x-min-v',
  'cache-control',
  'x-fapi-interaction-id',
  // CORS-safelisted request headers
  'accept',
  'accept-language',
  'content-language',
]);

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status });
}

function stub(response: Response | Error) {
  const fn = vi.fn<FetchFn>(async () => {
    if (response instanceof Error) throw response;
    return response;
  });
  return fn;
}

describe('planDetailUrl', () => {
  it('builds the shared-host URL with the @ encoded exactly once', () => {
    expect(planDetailUrl('origin', 'ORI1133160MRE2@EME')).toBe(
      'https://cdr.energymadeeasy.gov.au/origin/cds-au/v1/energy/plans/ORI1133160MRE2%40EME',
    );
    expect(CDR_HOST).toBe('https://cdr.energymadeeasy.gov.au/');
  });
});

describe('fetchPlanDetail', () => {
  it('returns the parsed body on 200', async () => {
    const fn = stub(jsonResponse({ data: { planId: 'X' } }));
    const result = await fetchPlanDetail('agl', 'AGL1@EME', fn);
    expect(result).toEqual({ ok: true, body: { data: { planId: 'X' } } });
    expect(fn.mock.calls[0][0]).toContain('/agl/cds-au/v1/energy/plans/AGL1%40EME');
    expect(fn.mock.calls[0][0]).not.toContain('%2540');
  });

  it('sends x-v 3 and no header outside the allowed set', async () => {
    const fn = stub(jsonResponse({}));
    await fetchPlanDetail('origin', 'ORI1@EME', fn);
    const init = fn.mock.calls[0][1] as RequestInit;
    const headers = init.headers as Record<string, string>;
    expect(headers['x-v']).toBe('3');
    for (const name of Object.keys(headers)) {
      expect(ALLOWED_HEADERS.has(name.toLowerCase()), `unexpected header ${name}`).toBe(true);
    }
    expect(Object.keys(headers).map((h) => h.toLowerCase())).not.toContain('content-type');
    expect(init.method).toBe('GET');
    expect(init.body).toBeUndefined();
  });

  it('gives up after a timeout, which it reports as a network failure', async () => {
    const fn = stub(new DOMException('The operation timed out.', 'TimeoutError'));
    const result = await fetchPlanDetail('origin', 'ORI1@EME', fn);
    expect(result).toEqual({ ok: false, kind: 'network' });
    expect((fn.mock.calls[0][1] as RequestInit).signal).toBeInstanceOf(AbortSignal);
  });

  it('reports a thrown fetch (how a CORS block shows up) as network', async () => {
    const result = await fetchPlanDetail(
      'origin',
      'ORI1@EME',
      stub(new TypeError('Failed to fetch')),
    );
    expect(result).toEqual({ ok: false, kind: 'network' });
  });

  it('reports 404 as not-found', async () => {
    const result = await fetchPlanDetail(
      'origin',
      'ORI1@EME',
      stub(new Response('', { status: 404 })),
    );
    expect(result).toEqual({ ok: false, kind: 'not-found', status: 404 });
  });

  it('reports other non-OK statuses as http with the status', async () => {
    const result = await fetchPlanDetail(
      'origin',
      'ORI1@EME',
      stub(new Response('', { status: 503 })),
    );
    expect(result).toEqual({ ok: false, kind: 'http', status: 503 });
  });

  it('reports a non-JSON body as bad-body', async () => {
    const result = await fetchPlanDetail(
      'origin',
      'ORI1@EME',
      stub(new Response('<html>oops</html>', { status: 200 })),
    );
    expect(result).toMatchObject({ ok: false, kind: 'bad-body' });
  });

  it.each([[null], [[1, 2]], ['text'], [42]])(
    'reports JSON %j that is not an object as bad-body',
    async (body) => {
      const result = await fetchPlanDetail('origin', 'ORI1@EME', stub(jsonResponse(body)));
      expect(result).toMatchObject({ ok: false, kind: 'bad-body' });
    },
  );
});

function pageFixture(page: number): unknown {
  const url = new URL(`../../../fixtures/cdr/plan-list-page-${page}.json`, import.meta.url);
  return JSON.parse(readFileSync(url, 'utf-8'));
}

function listPage(ids: string[], totalRecords: number, totalPages: number): Response {
  const plans = ids.map((planId) => ({ planId }));
  return jsonResponse({ data: { plans }, meta: { totalRecords, totalPages } });
}

/** Answers each request from its `page` and `page-size` query values. */
function pagedStub(answer: (page: number, pageSize: number) => Response | Error) {
  return vi.fn<FetchFn>(async (url) => {
    const query = new URL(url).searchParams;
    const response = answer(Number(query.get('page')), Number(query.get('page-size')));
    if (response instanceof Error) throw response;
    return response;
  });
}

const idsOf = (result: Awaited<ReturnType<typeof fetchPlanList>>) =>
  result.ok ? result.plans.map((plan) => plan.planId) : result;

describe('planListUrl', () => {
  it('asks for current electricity plans of every type', () => {
    expect(planListUrl('red-energy', 2, 1000)).toBe(
      'https://cdr.energymadeeasy.gov.au/red-energy/cds-au/v1/energy/plans' +
        '?type=ALL&fuelType=ELECTRICITY&effective=CURRENT&page=2&page-size=1000',
    );
  });
});

describe('fetchPlanList', () => {
  it('reads every page by number, never following the links in a response', async () => {
    const fn = pagedStub((page) => jsonResponse(pageFixture(page)));
    const result = await fetchPlanList('origin', fn);
    expect(result).toMatchObject({ ok: true, missing: 0 });
    expect(idsOf(result)).toHaveLength(11);
    expect(fn.mock.calls.map((call) => call[0])).toEqual([
      planListUrl('origin', 1, 1000),
      planListUrl('origin', 2, 1000),
    ]);
  });

  it('sends x-v 1 and no header outside the allowed set', async () => {
    const fn = pagedStub((page) => jsonResponse(pageFixture(page)));
    await fetchPlanList('origin', fn);
    for (const [, init] of fn.mock.calls) {
      expect(init?.headers).toEqual({ 'x-v': '1' });
      expect(init?.method).toBe('GET');
      expect(init?.body).toBeUndefined();
    }
  });

  it('returns an empty list when the retailer has no plans', async () => {
    const result = await fetchPlanList(
      'origin',
      pagedStub(() => listPage([], 0, 0)),
    );
    expect(result).toEqual({ ok: true, plans: [], missing: 0 });
  });

  it.each([
    ['a network failure', new TypeError('Failed to fetch'), { kind: 'network' }],
    ['a server error', new Response('', { status: 500 }), { kind: 'http', status: 500 }],
    ['a reply that is not JSON', new Response('<html>'), { kind: 'bad-body' }],
    ['a reply with no plans array', jsonResponse({ meta: {} }), { kind: 'bad-body' }],
    ['an empty page', listPage([], 3, 2), { kind: 'bad-body' }],
  ])('fails the whole list when page 2 has %s', async (_name, second, expected) => {
    const fn = pagedStub((page) => (page === 1 ? listPage(['A'], 2, 2) : second));
    expect(await fetchPlanList('origin', fn)).toMatchObject({ ok: false, ...expected });
  });

  it.each([
    ['totalPages', { totalRecords: 1 }],
    ['totalRecords', { totalPages: 1 }],
  ])('rejects a page without %s, rather than assuming one page', async (_name, meta) => {
    const fn = pagedStub(() => jsonResponse({ data: { plans: [{ planId: 'A' }] }, meta }));
    expect(await fetchPlanList('origin', fn)).toMatchObject({ ok: false, kind: 'bad-body' });
  });

  it('refuses a page count far beyond any real list', async () => {
    const fn = pagedStub(() => listPage(['A'], 99_999, MAX_LIST_PLANS / 1000 + 1));
    expect(await fetchPlanList('origin', fn)).toEqual({ ok: false, kind: 'too-many-pages' });
    expect(fn).toHaveBeenCalledTimes(1);
  });

  it('allows the second reading as many plans as the first', async () => {
    // 19 pages of 1000, then 22 pages of 900: the same list, so neither is too long.
    const fn = pagedStub((_page, size) => listPage(['A'], 19_000, Math.ceil(19_000 / size)));
    expect(await fetchPlanList('origin', fn)).toMatchObject({ ok: true });
    expect(fn).toHaveBeenCalledTimes(19 + 22);
  });

  it('reads again with another page size when a plan is repeated across pages', async () => {
    // With pages of 1000, B is delivered twice and C never is.
    const fn = pagedStub((page, size) => {
      if (size === 1000) return listPage(page === 1 ? ['A', 'B'] : ['B'], 3, 2);
      return listPage(page === 1 ? ['A'] : ['C', 'B'], 3, 2);
    });
    const result = await fetchPlanList('origin', fn);
    expect(idsOf(result)).toEqual(['A', 'B', 'C']);
    expect(result).toMatchObject({ ok: true, missing: 0 });
    expect(fn).toHaveBeenCalledTimes(4);
  });

  it('counts against the higher total when a plan is published between readings', async () => {
    const fn = pagedStub((_page, size) =>
      size === 1000 ? listPage(['A', 'A'], 2, 1) : listPage(['A'], 3, 1),
    );
    expect(await fetchPlanList('origin', fn)).toMatchObject({ ok: true, missing: 2 });
  });

  it('counts the plans still missing after the second reading', async () => {
    const fn = pagedStub(() => listPage(['A', 'A'], 3, 1));
    expect(await fetchPlanList('origin', fn)).toMatchObject({ ok: true, missing: 2 });
  });

  it('fails the whole list when the second reading fails', async () => {
    const fn = pagedStub((_page, size) =>
      size === 1000 ? listPage(['A', 'A'], 2, 1) : new TypeError('Failed to fetch'),
    );
    expect(await fetchPlanList('origin', fn)).toEqual({ ok: false, kind: 'network' });
  });

  it('works in a browser without AbortSignal.any', async () => {
    const any = AbortSignal.any;
    Reflect.set(AbortSignal, 'any', undefined);
    try {
      const fn = pagedStub((page) => jsonResponse(pageFixture(page)));
      const result = await fetchPlanList('origin', fn, new AbortController().signal);
      expect(result).toMatchObject({ ok: true });
    } finally {
      Reflect.set(AbortSignal, 'any', any);
    }
  });

  it('starts a request already cancelled if the caller cancelled first', async () => {
    const controller = new AbortController();
    controller.abort();
    const fn = pagedStub((page) => jsonResponse(pageFixture(page)));
    await fetchPlanList('origin', fn, controller.signal);
    expect(fn.mock.calls[0][1]?.signal?.aborted).toBe(true);
  });

  it('passes a cancellation on to a request in flight', async () => {
    const controller = new AbortController();
    const fn = vi.fn<FetchFn>(
      (_url, init) =>
        new Promise((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => reject(new Error('aborted')));
        }),
    );
    const pending = fetchPlanList('origin', fn, controller.signal);
    controller.abort();
    expect(await pending).toEqual({ ok: false, kind: 'network' });
    expect(fn.mock.calls[0][1]?.signal?.aborted).toBe(true);
  });
});

describe('a request with a cancel signal', () => {
  it('stays cancellable while the reply body is being read', async () => {
    const controller = new AbortController();
    let abortedDuringRead: boolean | undefined;
    const fn: FetchFn = async (_url, init) => {
      const response = jsonResponse({});
      response.json = async () => {
        controller.abort();
        abortedDuringRead = init?.signal?.aborted;
        return {};
      };
      return response;
    };
    await fetchPlanDetail('origin', 'ORI1@EME', fn, controller.signal);
    expect(abortedDuringRead).toBe(true);
  });

  it.each([
    ['a good reply', () => jsonResponse({})],
    ['a 404', () => jsonResponse({}, 404)],
    ['an unreadable body', () => new Response('<html>')],
    ['a network failure', () => new TypeError('Failed to fetch')],
  ])('leaves no listener on the cancel signal after %s', async (_label, reply) => {
    const { signal } = new AbortController();
    const added = vi.spyOn(signal, 'addEventListener');
    const removed = vi.spyOn(signal, 'removeEventListener');
    await fetchPlanDetail('origin', 'ORI1@EME', stub(reply()), signal);
    expect(added).toHaveBeenCalledTimes(1);
    expect(removed.mock.calls.map(([, l]) => l)).toEqual(added.mock.calls.map(([, l]) => l));
  });
});
