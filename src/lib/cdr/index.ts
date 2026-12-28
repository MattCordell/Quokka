/**
 * One call from pasted text to a reviewable Plan: parse the link, find the brand path, fetch
 * the plan, map it. Every failure carries a message fit to show the user; manual plan entry
 * stays available in every case (ADR-0018). Nothing here saves anything.
 */
import type { Plan } from '../plan/types';
import { lookupBrandPath } from './brandPaths';
import { fetchPlanDetail, type FetchFn } from './client';
import { parsePlanLink } from './link';
import { mapPlanDetail } from './mapper';

export type ImportFailureKind =
  | 'invalid-link'
  | 'unknown-retailer'
  | 'network'
  | 'not-found'
  | 'http'
  | 'bad-body'
  | 'unsupported'
  | 'unexpected';

export type EmeImportResult =
  | { ok: true; plan: Plan; notImported: string[]; adjustments: string[]; notes: string[] }
  | { ok: false; kind: ImportFailureKind; message: string };

const MANUAL = 'You can still enter the plan manually below.';

export async function importPlanFromEme(
  input: string,
  fetchFn?: FetchFn,
): Promise<EmeImportResult> {
  const parsed = parsePlanLink(input);
  if (!parsed.ok)
    return { ok: false, kind: 'invalid-link', message: `${parsed.message} ${MANUAL}` };
  const { link } = parsed;

  const brandPath = lookupBrandPath(link.prefix);
  if (brandPath === null) {
    return {
      ok: false,
      kind: 'unknown-retailer',
      message: `Retailer not recognised (plan ID starts with ${link.prefix}). ${MANUAL}`,
    };
  }

  const detail = await fetchPlanDetail(brandPath, link.cdrPlanId, fetchFn);
  if (!detail.ok) {
    switch (detail.kind) {
      case 'network':
        return {
          ok: false,
          kind: 'network',
          message: `Could not reach Energy Made Easy. Check your internet connection and try again. A blocked request looks the same. ${MANUAL}`,
        };
      case 'not-found':
        return {
          ok: false,
          kind: 'not-found',
          message: `Energy Made Easy has no plan with ID ${link.emeId}. The plan may have been withdrawn, or the link may be wrong. ${MANUAL}`,
        };
      case 'http':
        return {
          ok: false,
          kind: 'http',
          message: `Energy Made Easy answered with an error (status ${detail.status}). Try again later. ${MANUAL}`,
        };
      case 'bad-body':
        return {
          ok: false,
          kind: 'bad-body',
          message: `Energy Made Easy sent a reply Quokka could not read. ${MANUAL}`,
        };
    }
  }

  const mapped = mapPlanDetail(detail.body);
  if (!mapped.ok) {
    return { ok: false, kind: mapped.kind, message: `${mapped.message} ${MANUAL}` };
  }
  return mapped;
}
