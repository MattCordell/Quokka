/**
 * A flag is one thing in a CDR plan that Quokka cannot represent (#81, ADR-0018). All flag
 * wording follows one pattern, so the review panel only has to display it:
 *
 *   what it is "its published name": amount and other details (why it was left out)
 */
import { isPresent, isRecord, parseAmount, readableText, type Rec } from './values';

export type FlagCategory =
  | 'demand'
  | 'stepped'
  | 'banded-supply'
  | 'seasonal'
  | 'tariff'
  | 'controlled-load'
  | 'feed-in'
  | 'discount'
  | 'fee'
  | 'green-power'
  | 'incentive'
  | 'metering'
  | 'public-holiday'
  | 'price-change'
  | 'eligibility'
  | 'availability'
  | 'contract-term'
  | 'other';

export interface ImportFlag {
  category: FlagCategory;
  text: string;
}

export interface FlagGroup {
  heading: string;
  flags: ImportFlag[];
}

/** Flags about who can get the plan and for how long. Every other flag can change the bill. */
const CONDITION_CATEGORIES: ReadonlySet<FlagCategory> = new Set([
  'eligibility',
  'availability',
  'contract-term',
]);

/** The flags under their two headings, in order, leaving out an empty heading. */
export function groupFlags(flags: readonly ImportFlag[]): FlagGroup[] {
  return [
    {
      heading: 'Can change your bill',
      flags: flags.filter((f) => !CONDITION_CATEGORIES.has(f.category)),
    },
    {
      heading: 'Conditions to check',
      flags: flags.filter((f) => CONDITION_CATEGORIES.has(f.category)),
    },
  ].filter((group) => group.flags.length > 0);
}

interface FlagParts {
  what: string;
  name?: string;
  details?: readonly string[];
  why?: string;
}

export function flag(category: FlagCategory, parts: FlagParts): ImportFlag {
  const name = parts.name ? ` "${parts.name}"` : '';
  const details = (parts.details ?? []).filter((d) => d !== '').join(', ');
  const why = parts.why ? ` (${parts.why})` : '';
  return { category, text: `${parts.what}${name}${details ? `: ${details}` : ''}${why}` };
}

/** One flag for each key this code does not know, so no field vanishes. */
export function otherDetails(
  record: unknown,
  known: ReadonlySet<string>,
  level: string,
): ImportFlag[] {
  if (!isRecord(record)) return [];
  return Object.keys(record)
    .filter((key) => !known.has(key) && isPresent(record[key]))
    .map((key) => flag('other', { what: `Other ${level} detail`, details: [key] }));
}

/** "a", "a and b" or "a, b and c". */
export function listInWords(items: readonly string[]): string {
  if (items.length < 2) return items.join('');
  return `${items.slice(0, -1).join(', ')} and ${items[items.length - 1]}`;
}

/** "Energex network", or "Energex and Ergon networks". */
export function networkNames(names: readonly string[]): string {
  return `${listInWords(names)} network${names.length > 1 ? 's' : ''}`;
}

/** Drops repeats, for flags raised once per band or window. */
export function uniqueFlags(flags: readonly ImportFlag[]): ImportFlag[] {
  return [...new Map(flags.map((f) => [f.text, f])).values()];
}

/** Free text from the plan, quoted. A value that is not text is reported, never printed. */
export function quoted(value: unknown, what: string): string {
  if (!isPresent(value)) return '';
  const text = readableText(value);
  return text ? `"${text}"` : `${what} could not be read`;
}

/** " up to 10 kWh" for a published volume cap, or '' where there is none. */
export function capSuffix(volume: unknown, unit: string): string {
  if (!isPresent(volume)) return '';
  const text = readableText(volume);
  return ` up to ${text ? `${text} ${unit}` : 'a volume that could not be read'}`;
}

/** A dollar amount exactly as published. No GST is added: it is only shown, never billed. */
export function dollars(value: unknown): string {
  if (!isPresent(value)) return '';
  return parseAmount(value) === null ? 'amount could not be read' : `$${readableText(value)}`;
}

/** A dollar amount with what it is per; an unreadable amount takes no unit. */
export function priced(value: unknown, per: string): string {
  return parseAmount(value) === null ? dollars(value) : `${dollars(value)} ${per}`;
}

/** A CDS RateString is a fraction ("0.10" is 10%). One that cannot be a percentage is quoted. */
function asPercent(value: unknown, isPlausible: (rate: number) => boolean): string {
  if (!isPresent(value)) return '';
  const rate = parseAmount(value);
  if (rate === null) return 'rate could not be read';
  if (!isPlausible(rate)) return `rate published as "${readableText(value)}"`;
  return `${Number((rate * 100).toPrecision(12))}%`;
}

/** How much of something is included, so 1 means all of it. */
export function share(value: unknown): string {
  return asPercent(value, (rate) => rate <= 1);
}

/** The rate of a charge. 1 more likely means 1% than the whole, as with discounts (#78). */
export function chargeRate(value: unknown): string {
  return asPercent(value, (rate) => rate < 1);
}

const WORDS: Readonly<Record<string, string>> = {
  cc: 'credit card',
  dd: 'direct debit',
  cust: 'customer',
  fit: 'feed-in tariff',
};

/** 'LATE_PAYMENT' -> 'Late payment'. */
export function enumName(value: unknown): string {
  const words = readableText(value)
    .toLowerCase()
    .split('_')
    .map((word) => WORDS[word] ?? word)
    .join(' ');
  return words.charAt(0).toUpperCase() + words.slice(1);
}

const DURATION_UNITS: Readonly<Record<string, string>> = {
  D: 'day',
  W: 'week',
  M: 'month',
  Y: 'year',
};

/** An ISO 8601 duration such as P1M or P3M in words. Anything else is shown as published. */
export function frequency(value: unknown): string {
  if (!isPresent(value)) return '';
  const text = readableText(value);
  const match = /^P(\d+)([DWMY])$/.exec(text);
  if (!match) return text ? `every ${text}` : 'frequency could not be read';
  const count = Number(match[1]);
  const unit = DURATION_UNITS[match[2]];
  return count === 1 ? `per ${unit}` : `every ${count} ${unit}s`;
}

/** The strings in a CDR list, for showing. */
export function textList(value: unknown): string[] {
  return Array.isArray(value) ? value.map(readableText).filter((t) => t !== '') : [];
}

export function recordList(value: unknown): Rec[] {
  return Array.isArray(value) ? value.filter(isRecord) : [];
}
