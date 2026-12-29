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
  /** The postcode of a pasted link, four digits, kept for the link back to the plan page. */
  postcode?: string;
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

/** The parameters of a link or a pasted query string; null when the input is neither. */
function queryOf(input: string): URLSearchParams | null {
  const start = input.indexOf('?');
  return start === -1 ? null : new URLSearchParams(input.slice(start + 1).split('#')[0]);
}

function extractRawId(input: string): string | null {
  const trimmed = input.trim();
  if (trimmed === '') return null;
  const query = queryOf(trimmed);
  // URLSearchParams decodes once.
  return query ? query.get('id') : trimmed;
}

/**
 * The plan's page on Energy Made Easy. Built from the normalised id and a fixed host, so pasted
 * text never becomes a link target. Without a postcode the page asks for one before it shows the
 * plan.
 */
export function emePlanUrl(emeId: string, postcode?: string): string {
  const url = `${PLAN_PAGE}?id=${encodeURIComponent(emeId)}`;
  return postcode ? `${url}&postcode=${encodeURIComponent(postcode)}` : url;
}

function linkFor(emeId: string, cdrPlanId: string): ParsedPlanLink {
  return { emeId, prefix: emeId.slice(0, PREFIX_LENGTH), cdrPlanId };
}

/**
 * The link for an ID taken from a retailer's plan list. It is the gateway's own ID, not typed
 * text, so it is kept exactly: `parsePlanLink` would change or refuse some of what a list can hold.
 */
export function listedPlanLink(cdrPlanId: string): ParsedPlanLink {
  const emeId = cdrPlanId.endsWith(SUFFIX) ? cdrPlanId.slice(0, -SUFFIX.length) : cdrPlanId;
  return linkFor(emeId, cdrPlanId);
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

  const postcode = queryOf(input.trim())?.get('postcode') ?? '';
  return {
    ok: true,
    link: {
      ...linkFor(id, `${id}${SUFFIX}`),
      ...(/^\d{4}$/.test(postcode) ? { postcode } : {}),
    },
  };
}
