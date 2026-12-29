/**
 * Client for the CDR Get Generic Plans and Get Generic Plan Detail calls (ADR-0018). Calls the
 * AER's CDR gateway directly from the browser; there is no proxy.
 *
 * The gateway's CORS preflight allows only `x-v`, `x-min-v`, `Cache-Control` and
 * `x-fapi-interaction-id` (plus browser-safelisted headers). Any other header, such as
 * `Content-Type` on a GET, fails the preflight. The browser reports that failure, and a
 * plain CORS block, only as a generic network error, so `network` covers both.
 */

/** One shared host for every retailer; the brand path is the first path segment. */
export const CDR_HOST = 'https://cdr.energymadeeasy.gov.au/';

/** Get Generic Plan Detail version. Checked against CDS 1.36.0 (v2 was retired 3 Mar 2025). */
export const PLAN_DETAIL_VERSION = '3';

/** Get Generic Plans version. Checked against CDS 1.36.0 (the only version). */
export const PLAN_LIST_VERSION = '1';

/** A request that has not finished by now is reported as a network failure. */
export const REQUEST_TIMEOUT_MS = 20_000;

/** The largest page the CDS allow. */
export const PLAN_LIST_PAGE_SIZE = 1000;
/** Used for a second reading of an incomplete list, so the page boundaries fall elsewhere. */
export const PLAN_LIST_RETRY_PAGE_SIZE = 900;
/** The largest list seen is 4 pages; a response asking for far more is not believed. */
export const MAX_LIST_PLANS = 20_000;

export type CdrErrorKind = 'network' | 'not-found' | 'http' | 'bad-body';

export type CdrFailure = { ok: false; kind: CdrErrorKind; status?: number };

export type PlanDetailResult = { ok: true; body: Record<string, unknown> } | CdrFailure;

export type PlanListResult =
  | {
      ok: true;
      /** Each plan once, in the order first seen. Entries are not checked beyond `planId`. */
      plans: Record<string, unknown>[];
      /** How many plans the response counts but never delivered. */
      missing: number;
    }
  | CdrFailure
  | { ok: false; kind: 'too-many-pages' };

export type FetchFn = (input: string, init?: RequestInit) => Promise<Response>;

const defaultFetch: FetchFn = (input, init) => fetch(input, init);

export function planDetailUrl(brandPath: string, cdrPlanId: string): string {
  // cdrPlanId is already normalised to `...@EME`, so this is the only encode: `@` -> `%40`.
  return `${CDR_HOST}${brandPath}/cds-au/v1/energy/plans/${encodeURIComponent(cdrPlanId)}`;
}

/**
 * Every page URL is built here from a page number. `links.next` is never followed, so a response
 * cannot send the app to another host.
 */
export function planListUrl(brandPath: string, page: number, pageSize: number): string {
  const query = new URLSearchParams({
    type: 'ALL',
    fuelType: 'ELECTRICITY',
    effective: 'CURRENT',
    page: String(page),
    'page-size': String(pageSize),
  });
  return `${CDR_HOST}${brandPath}/cds-au/v1/energy/plans?${query}`;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * A signal that aborts on the request timeout or when the caller cancels. Not `AbortSignal.any`:
 * browsers the build still targets, such as Safari before 17.4, do not have it. Call `release`
 * once the reply has been read: one cancel signal serves many requests, so listeners would pile up.
 */
function requestSignal(cancel?: AbortSignal): { signal: AbortSignal; release: () => void } {
  const timeout = AbortSignal.timeout(REQUEST_TIMEOUT_MS);
  if (!cancel) return { signal: timeout, release: () => {} };
  const controller = new AbortController();
  const listeners = [cancel, timeout].map((source) => {
    const abort = () => controller.abort(source.reason);
    if (source.aborted) abort();
    else source.addEventListener('abort', abort, { once: true });
    return () => source.removeEventListener('abort', abort);
  });
  return { signal: controller.signal, release: () => listeners.forEach((remove) => remove()) };
}

/** One GET that returns a JSON object. `x-v` is the only header this client may send. */
async function getJson(
  url: string,
  version: string,
  fetchFn: FetchFn,
  cancel?: AbortSignal,
): Promise<PlanDetailResult> {
  const { signal, release } = requestSignal(cancel);
  try {
    return await readJson(url, version, fetchFn, signal);
  } finally {
    release();
  }
}

async function readJson(
  url: string,
  version: string,
  fetchFn: FetchFn,
  signal: AbortSignal,
): Promise<PlanDetailResult> {
  let response: Response;
  try {
    response = await fetchFn(url, { method: 'GET', headers: { 'x-v': version }, signal });
  } catch {
    return { ok: false, kind: 'network' };
  }

  if (response.status === 404) return { ok: false, kind: 'not-found', status: 404 };
  if (!response.ok) return { ok: false, kind: 'http', status: response.status };

  let body: unknown;
  try {
    body = await response.json();
  } catch {
    return { ok: false, kind: 'bad-body', status: response.status };
  }
  if (!isRecord(body)) return { ok: false, kind: 'bad-body', status: response.status };
  return { ok: true, body };
}

export async function fetchPlanDetail(
  brandPath: string,
  cdrPlanId: string,
  fetchFn: FetchFn = defaultFetch,
  signal?: AbortSignal,
): Promise<PlanDetailResult> {
  return getJson(planDetailUrl(brandPath, cdrPlanId), PLAN_DETAIL_VERSION, fetchFn, signal);
}

type ListPage =
  { ok: true; plans: unknown[]; totalRecords: number; totalPages: number } | CdrFailure;

function isCount(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0;
}

async function fetchListPage(
  brandPath: string,
  page: number,
  pageSize: number,
  fetchFn: FetchFn,
  signal?: AbortSignal,
): Promise<ListPage> {
  const url = planListUrl(brandPath, page, pageSize);
  const result = await getJson(url, PLAN_LIST_VERSION, fetchFn, signal);
  if (!result.ok) return result;

  const { data, meta } = result.body;
  const plans = isRecord(data) ? data.plans : undefined;
  const { totalRecords, totalPages } = isRecord(meta) ? meta : {};
  // An empty page of a list that counts plans is a broken reply, not an empty list.
  if (
    !Array.isArray(plans) ||
    !isCount(totalRecords) ||
    !isCount(totalPages) ||
    (plans.length === 0 && totalRecords > 0)
  ) {
    return { ok: false, kind: 'bad-body' };
  }
  return { ok: true, plans, totalRecords, totalPages };
}

type ListReading =
  | { ok: true; plans: unknown[]; totalRecords: number }
  | CdrFailure
  | { ok: false; kind: 'too-many-pages' };

/** Page 1, then the rest in parallel. Any failed page fails the whole reading. */
async function readAllPages(
  brandPath: string,
  pageSize: number,
  fetchFn: FetchFn,
  signal?: AbortSignal,
): Promise<ListReading> {
  const first = await fetchListPage(brandPath, 1, pageSize, fetchFn, signal);
  if (!first.ok) return first;
  // The limit is in plans, so that both page sizes accept the same lists.
  if (first.totalPages > Math.ceil(MAX_LIST_PLANS / pageSize)) {
    return { ok: false, kind: 'too-many-pages' };
  }

  const rest = await Promise.all(
    Array.from({ length: Math.max(0, first.totalPages - 1) }, (_, i) =>
      fetchListPage(brandPath, i + 2, pageSize, fetchFn, signal),
    ),
  );
  const plans = [...first.plans];
  for (const page of rest) {
    if (!page.ok) return page;
    plans.push(...page.plans);
  }
  return { ok: true, plans, totalRecords: first.totalRecords };
}

function addByPlanId(into: Map<string, Record<string, unknown>>, plans: unknown[]): void {
  for (const plan of plans) {
    if (isRecord(plan) && typeof plan.planId === 'string' && !into.has(plan.planId)) {
      into.set(plan.planId, plan);
    }
  }
}

/**
 * A retailer's whole current electricity plan list. The gateway orders plans by last update, so
 * tied times can repeat one plan across a page boundary and leave another out (ADR-0018). When
 * fewer distinct plans arrive than the response counts, the list is read once more with a
 * different page size and the two readings are combined.
 */
export async function fetchPlanList(
  brandPath: string,
  fetchFn: FetchFn = defaultFetch,
  signal?: AbortSignal,
): Promise<PlanListResult> {
  const plans = new Map<string, Record<string, unknown>>();

  const first = await readAllPages(brandPath, PLAN_LIST_PAGE_SIZE, fetchFn, signal);
  if (!first.ok) return first;
  addByPlanId(plans, first.plans);
  let counted = first.totalRecords;

  if (plans.size < counted) {
    const second = await readAllPages(brandPath, PLAN_LIST_RETRY_PAGE_SIZE, fetchFn, signal);
    if (!second.ok) return second;
    addByPlanId(plans, second.plans);
    // A plan can be published between the two readings.
    counted = Math.max(counted, second.totalRecords);
  }

  return {
    ok: true,
    plans: [...plans.values()],
    missing: Math.max(0, counted - plans.size),
  };
}
