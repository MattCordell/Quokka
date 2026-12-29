/**
 * One call from pasted text to a reviewable Plan: parse the link, find the brand path, fetch
 * the plan, map it. Every failure carries a message fit to show the user; manual plan entry
 * stays available in every case (ADR-0018). Nothing here saves anything.
 */
import type { Plan } from '../plan/types';
import { isKnownBrandPath, lookupBrandPath } from './brandPaths';
import { fetchPlanDetail, type FetchFn } from './client';
import type { ImportFlag } from './flags';
import { emePlanUrl, listedPlanLink, parsePlanLink } from './link';
import { mapPlanDetail, type MapRefusal } from './mapper';

export { groupFlags, type ImportFlag } from './flags';

export type ImportFailureKind =
  | 'invalid-link'
  | 'unknown-retailer'
  | 'network'
  | 'not-found'
  | 'http'
  | 'bad-body'
  | 'unsupported'
  | 'unexpected';

/** A plan Quokka understands but cannot represent, with what the review panel shows for it. */
export type EmeRefusal = MapRefusal & { emeUrl: string };

export type EmeImportResult =
  | {
      ok: true;
      plan: Plan;
      notImported: ImportFlag[];
      adjustments: string[];
      notes: string[];
      emeUrl: string;
    }
  | EmeRefusal
  | { ok: false; kind: Exclude<ImportFailureKind, 'unsupported'>; message: string };

export const MANUAL = 'You can still enter the plan manually below.';

/** Where a brand path chosen by the user came from. */
export type BrandPathSource = 'retailer-picker' | 'plan-list';

/**
 * `chosenBrandPath` is the retailer the user picked, either after the prefix lookup failed or to
 * list that retailer's plans; it replaces the lookup. It goes into the request URL, so only a
 * brand path from the table is accepted. From a plan list, `input` is the listed plan ID.
 */
export async function importPlanFromEme(
  input: string,
  fetchFn?: FetchFn,
  chosenBrandPath?: string,
  source: BrandPathSource = 'retailer-picker',
): Promise<EmeImportResult> {
  const parsed =
    source === 'plan-list'
      ? ({ ok: true, link: listedPlanLink(input) } as const)
      : parsePlanLink(input);
  if (!parsed.ok)
    return { ok: false, kind: 'invalid-link', message: `${parsed.message} ${MANUAL}` };
  const { link } = parsed;

  const brandPath = chosenBrandPath ?? lookupBrandPath(link.prefix);
  if (brandPath === null || !isKnownBrandPath(brandPath)) {
    return {
      ok: false,
      kind: 'unknown-retailer',
      message: `Retailer not recognised (plan ID starts with ${link.prefix}). Choose your retailer to try again. ${MANUAL}`,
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
      case 'not-found': {
        // The plan came from this retailer's own list, so neither the link nor the choice is wrong.
        if (source === 'plan-list') {
          return {
            ok: false,
            kind: 'not-found',
            message: `Energy Made Easy lists plan ID ${link.emeId} but has no details for it. The plan may have just been withdrawn. ${MANUAL}`,
          };
        }
        // A wrong retailer also returns 404, so the API cannot say which mistake it was.
        const hint = chosenBrandPath
          ? ' It may also belong to a different retailer, so check your choice.'
          : '';
        return {
          ok: false,
          kind: 'not-found',
          message: `Energy Made Easy has no plan with ID ${link.emeId}. The plan may have been withdrawn, or the link may be wrong.${hint} ${MANUAL}`,
        };
      }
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
  const emeUrl = emePlanUrl(link.emeId, link.postcode);
  if (mapped.ok) return { ...mapped, emeUrl };
  const message = `${mapped.message} ${MANUAL}`;
  return mapped.kind === 'unsupported' ? { ...mapped, message, emeUrl } : { ...mapped, message };
}
