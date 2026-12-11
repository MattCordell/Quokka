/**
 * Get Generic Plan Detail client (ADR-0018). Calls the AER's CDR gateway directly from the
 * browser; there is no proxy.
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

/** A request that has not finished by now is reported as a network failure. */
export const REQUEST_TIMEOUT_MS = 20_000;

/** The only headers this client may send. Tests assert on this exact set. */
export const REQUEST_HEADERS: Readonly<Record<string, string>> = { 'x-v': PLAN_DETAIL_VERSION };

export type PlanDetailErrorKind = 'network' | 'not-found' | 'http' | 'bad-body';

export type PlanDetailResult =
  | { ok: true; body: Record<string, unknown> }
  | { ok: false; kind: PlanDetailErrorKind; status?: number };

export type FetchFn = (input: string, init?: RequestInit) => Promise<Response>;

export function planDetailUrl(brandPath: string, cdrPlanId: string): string {
  // cdrPlanId is already normalised to `...@EME`, so this is the only encode: `@` -> `%40`.
  return `${CDR_HOST}${brandPath}/cds-au/v1/energy/plans/${encodeURIComponent(cdrPlanId)}`;
}

export async function fetchPlanDetail(
  brandPath: string,
  cdrPlanId: string,
  fetchFn: FetchFn = (input, init) => fetch(input, init),
): Promise<PlanDetailResult> {
  let response: Response;
  try {
    response = await fetchFn(planDetailUrl(brandPath, cdrPlanId), {
      method: 'GET',
      headers: { ...REQUEST_HEADERS },
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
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
  if (typeof body !== 'object' || body === null || Array.isArray(body)) {
    return { ok: false, kind: 'bad-body', status: response.status };
  }
  return { ok: true, body: body as Record<string, unknown> };
}
