/**
 * Readers for CDR JSON, which may not match its own schema. Shared by the mapper and the
 * wording of its flags, so both treat a missing or odd value the same way.
 */
export type Rec = Record<string, unknown>;

/** The end date the CDR uses for "no end". */
export const OPEN_END_DATE = '9999-12-31';

export function isRecord(value: unknown): value is Rec {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function isPresent(value: unknown): boolean {
  if (value === undefined || value === null) return false;
  if (Array.isArray(value)) return value.length > 0;
  if (isRecord(value)) return Object.keys(value).length > 0;
  if (typeof value === 'string') return value.trim() !== '';
  return true;
}

/** An AmountString is a decimal string such as "0.2416". */
export function parseAmount(value: unknown): number | null {
  if (typeof value !== 'string' || value.trim() === '') return null;
  const n = Number(value);
  return Number.isFinite(n) && n >= 0 ? n : null;
}

/** Text fit to show the user. Objects and lists give '', never "[object Object]". */
export function readableText(value: unknown): string {
  if (typeof value === 'string') return value.trim();
  if (typeof value === 'boolean') return String(value);
  return typeof value === 'number' && Number.isFinite(value) ? String(value) : '';
}

export function entryName(entry: unknown, fallback: string): string {
  const name = isRecord(entry) ? entry.displayName : undefined;
  return (typeof name === 'string' && name.trim()) || fallback;
}

/** A CDR list that is present but not a list becomes one unreadable entry, so it is flagged. */
export function entryList(value: unknown): unknown[] {
  if (Array.isArray(value)) return value;
  return isPresent(value) ? [null] : [];
}
