/**
 * Turns pasted Energy Made Easy (EME) input into a CDR plan ID (ADR-0018).
 *
 * The EME link's `id` is not quite the CDR `planId`: the CDR `planId` is the `id` plus the
 * source suffix `@EME`, and Get Generic Plan Detail returns 404 for the bare id. We normalise
 * to `@EME` first and encode exactly once, so `%2540EME` can never be produced.
 */

const SUFFIX = '@EME';
const PLAN_PAGE = 'https://www.energymadeeasy.gov.au/plan';
// Real EME ids look like ORI1133160MRE2. The prefix (first 3 chars) identifies the retailer.
const ID_PATTERN = /^[A-Z0-9]{4,}$/;
const PREFIX_LENGTH = 3;
const MAX_DECODE_PASSES = 3;

export interface ParsedPlanLink {
  /** The id as EME shows it, upper case, without the suffix. */
  emeId: string;
  /** Plan ID prefix; selects the brand path. */
  prefix: string;
  /** CDR plan ID, unencoded: `<emeId>@EME`. */
  cdrPlanId: string;
}

export type ParseLinkResult = { ok: true; link: ParsedPlanLink } | { ok: false; message: string };

/** Decodes until stable, so an id that was encoded once or twice both reach `@EME`. */
function decodeFully(value: string): string {
  let current = value;
  for (let pass = 0; pass < MAX_DECODE_PASSES; pass++) {
    let next: string;
    try {
      next = decodeURIComponent(current);
    } catch {
      return current; // malformed escape: leave as-is, the id pattern check rejects it
    }
    if (next === current) return current;
    current = next;
  }
  return current;
}

function extractRawId(input: string): string | null {
  const trimmed = input.trim();
  if (trimmed === '') return null;
  // A link, or a pasted query string: take the `id` parameter (URLSearchParams decodes once).
  if (trimmed.includes('?')) {
    const query = trimmed.slice(trimmed.indexOf('?') + 1).split('#')[0];
    return new URLSearchParams(query).get('id');
  }
  return trimmed;
}

/**
 * The plan's page on Energy Made Easy. Built from the normalised id and a fixed host, so pasted
 * text never becomes a link target.
 */
export function emePlanUrl(emeId: string): string {
  return `${PLAN_PAGE}?id=${encodeURIComponent(emeId)}`;
}

/** Normalised CDR plan ID for a bare id or an EME link. */
export function parsePlanLink(input: string): ParseLinkResult {
  const failure = {
    ok: false,
    message:
      'That does not look like an Energy Made Easy plan link or plan ID. ' +
      'Paste the full link from the plan page, or just the id (for example ORI1133160MRE2).',
  } as const;

  const raw = extractRawId(input);
  if (raw === null) return failure;

  let id = decodeFully(raw.trim()).toUpperCase();
  if (id.endsWith(SUFFIX)) id = id.slice(0, -SUFFIX.length);
  if (!ID_PATTERN.test(id)) return failure;

  return {
    ok: true,
    link: { emeId: id, prefix: id.slice(0, PREFIX_LENGTH), cdrPlanId: `${id}${SUFFIX}` },
  };
}
