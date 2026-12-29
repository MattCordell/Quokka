/**
 * Framework-agnostic on-device persistence (ADR-0008). Storage is dependency-injected
 * (defaults to globalThis.localStorage) so this module unit-tests without a DOM.
 *
 * Key namespaces are kept separate so "clear my usage data" can be surgical:
 *   quokka:usage:<NMI>   - envelope over NmiData
 *   quokka:mapping:<NMI> - envelope over RegisterMapping
 *   quokka:plans:v2      - envelope over the whole Plan[] library; clearAllUsage never touches it
 *   quokka:plans         - the library as version 1 left it; read only until v2 exists
 */
import type { NmiData } from '../nem12';
import type { RegisterMapping } from '../mapping/types';
import { isValidPlan, type Plan } from '../plan/types';
import { migratePlan } from '../plan/migrate';

export const SCHEMA_VERSION = 2;
/** Version 1 had two controlled load categories and two sets of plan fields (ADR-0019). */
const UPGRADABLE_VERSION = 1;

interface Envelope<T> {
  schemaVersion: number;
  savedAt: string;
  data: T;
}

export type SaveResult = { ok: true } | { ok: false; reason: 'quota' | 'error'; message: string };

const USAGE_PREFIX = 'quokka:usage:';
const MAPPING_PREFIX = 'quokka:mapping:';
/**
 * Plans moved to a new key with version 2. A tab still running the old build reads version 2 as
 * empty, and its next save would replace the whole library; on its own key it cannot (ADR-0019).
 */
const PLANS_KEY = 'quokka:plans:v2';
const V1_PLANS_KEY = 'quokka:plans';

function defaultStorage(): Storage {
  return globalThis.localStorage;
}

function save<T>(key: string, data: T, storage: Storage): SaveResult {
  const envelope: Envelope<T> = {
    schemaVersion: SCHEMA_VERSION,
    savedAt: new Date().toISOString(),
    data,
  };
  try {
    storage.setItem(key, JSON.stringify(envelope));
    return { ok: true };
  } catch (e) {
    const name = e instanceof Error ? e.name : '';
    if (name === 'QuotaExceededError') {
      return {
        ok: false,
        reason: 'quota',
        message: 'Storage quota exceeded; usage was not saved.',
      };
    }
    return { ok: false, reason: 'error', message: e instanceof Error ? e.message : String(e) };
  }
}

// Corrupt JSON or an unknown schemaVersion is treated as absent, never thrown. Version 1 data is
// upgraded in memory on every read, and written back as version 2 the next time it is saved.
function load<T>(key: string, storage: Storage, upgrade: (data: unknown) => unknown): T | null {
  const raw = storage.getItem(key);
  if (raw === null) return null;
  try {
    const parsed = JSON.parse(raw) as Envelope<T>;
    if (parsed.schemaVersion === SCHEMA_VERSION) return parsed.data;
    if (parsed.schemaVersion === UPGRADABLE_VERSION) return upgrade(parsed.data) as T;
    return null;
  } catch {
    return null;
  }
}

/** Usage is stored as parsed NEM12 data, which did not change between versions 1 and 2. */
const unchanged = (data: unknown): unknown => data;

function upgradeMapping(data: unknown): unknown {
  const mapping = data as { nmi: string; registers: Record<string, string> };
  const registers = Object.fromEntries(
    Object.entries(mapping.registers).map(([registerId, category]) => [
      registerId,
      category === 'CL1' || category === 'CL2' ? 'ControlledLoad' : category,
    ]),
  );
  return { ...mapping, registers };
}

function upgradePlans(data: unknown): unknown {
  return Array.isArray(data) ? data.map((plan) => migratePlan(plan).plan) : data;
}

export function saveUsage(usage: NmiData, storage: Storage = defaultStorage()): SaveResult {
  return save(`${USAGE_PREFIX}${usage.nmi}`, usage, storage);
}

export function loadUsage(nmi: string, storage: Storage = defaultStorage()): NmiData | null {
  return load<NmiData>(`${USAGE_PREFIX}${nmi}`, storage, unchanged);
}

export function saveMapping(
  mapping: RegisterMapping,
  storage: Storage = defaultStorage(),
): SaveResult {
  return save(`${MAPPING_PREFIX}${mapping.nmi}`, mapping, storage);
}

export function loadMapping(
  nmi: string,
  storage: Storage = defaultStorage(),
): RegisterMapping | null {
  return load<RegisterMapping>(`${MAPPING_PREFIX}${nmi}`, storage, upgradeMapping);
}

export function listStoredNmis(storage: Storage = defaultStorage()): string[] {
  const nmis = new Set<string>();
  for (let i = 0; i < storage.length; i++) {
    const key = storage.key(i);
    if (key?.startsWith(USAGE_PREFIX)) nmis.add(key.slice(USAGE_PREFIX.length));
  }
  return [...nmis];
}

export function savePlans(plans: Plan[], storage: Storage = defaultStorage()): SaveResult {
  return save(PLANS_KEY, plans, storage);
}

// Absent, corrupt, or unknown-version storage resolves to [] (not null) — a plan library is
// naturally a possibly-empty collection, so callers can iterate without a null check. Entries
// that don't pass isValidPlan (e.g. hand-edited localStorage with a non-numeric rate) are
// dropped rather than risking a NaN bill. Deliberately NOT filtered here: a TOU plan whose
// Band Coverage is invalid (but otherwise shape-valid). Dropping it silently on load would
// make an authored plan vanish from Plans.svelte with no way to view/edit/delete it, and purge
// it from storage on the next save — worse than the problem it would solve. Callers that price
// bills (Compare.svelte) are responsible for excluding and surfacing invalid-coverage TOU plans
// instead; the calc engine itself refuses to price one (calc/tou.ts throws CalcError).
export function loadPlans(storage: Storage = defaultStorage()): Plan[] {
  const key = storage.getItem(PLANS_KEY) === null ? V1_PLANS_KEY : PLANS_KEY;
  const plans = load<Plan[]>(key, storage, upgradePlans) ?? [];
  return Array.isArray(plans) ? plans.filter(isValidPlan) : [];
}

export function clearAllUsage(
  opts: { includeMapping?: boolean } = {},
  storage: Storage = defaultStorage(),
): void {
  const includeMapping = opts.includeMapping ?? true;
  const keysToRemove: string[] = [];
  for (let i = 0; i < storage.length; i++) {
    const key = storage.key(i);
    if (!key) continue;
    if (key.startsWith(USAGE_PREFIX) || (includeMapping && key.startsWith(MAPPING_PREFIX))) {
      keysToRemove.push(key);
    }
  }
  for (const key of keysToRemove) storage.removeItem(key);
}
