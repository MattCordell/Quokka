/**
 * The plan dropdowns (ADR-0018 layer 2): narrows a retailer's plan list to Queensland households,
 * groups it by distributor and plan name, and labels plans that share a name. Framework-agnostic
 * (ADR-0013): no Svelte or DOM imports.
 */
import { listRetailers } from './brandPaths';
import {
  fetchPlanDetail,
  fetchPlanList,
  type CdrErrorKind,
  type FetchFn,
  type PlanDetailResult,
} from './client';
import { MANUAL } from './index';
import { mapControlledLoad, mapPlanDetail } from './mapper';
import { entryList } from './values';

/** The two Queensland distributors, spelt as Energy Made Easy publishes them. */
export const DISTRIBUTORS = ['Energex', 'Ergon'] as const;
export type Distributor = (typeof DISTRIBUTORS)[number];

export interface PlanNameGroup {
  name: string;
  /** CDR plan IDs that share this name within one distributor. Never empty. */
  planIds: string[];
}

export interface DistributorGroup {
  distributor: Distributor;
  names: PlanNameGroup[];
}

export type PlanListLoad =
  { ok: true; groups: DistributorGroup[]; warning: string | null } | { ok: false; message: string };

export interface PlanVersion {
  /** CDR plan ID, `<id>@EME`. */
  planId: string;
  label: string;
  /** False when the details did not load, so loading them again may help. */
  loaded: boolean;
}

/** How many plan details are requested at once. */
export const DETAIL_CONCURRENCY = 4;

const SUFFIX = '@EME';

type Rec = Record<string, unknown>;

function isRecord(value: unknown): value is Rec {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** A date that cannot be read does not hide a plan. */
function timeOf(value: unknown): number | null {
  const time = typeof value === 'string' ? Date.parse(value) : Number.NaN;
  return Number.isNaN(time) ? null : time;
}

/**
 * True for an electricity plan open to households that is on sale at `now`. The request asks for
 * current electricity plans, but the gateway has returned ended ones (ADR-0018).
 */
function isOnSale(plan: Rec, now: Date): boolean {
  if (plan.fuelType !== undefined && plan.fuelType !== 'ELECTRICITY') return false;
  // The CDS define an absent customerType as open to all customers.
  if (plan.customerType !== undefined && plan.customerType !== 'RESIDENTIAL') return false;
  const from = timeOf(plan.effectiveFrom);
  const to = timeOf(plan.effectiveTo);
  return (from === null || from <= now.getTime()) && (to === null || to >= now.getTime());
}

function distributorsOf(plan: Rec): Distributor[] {
  const listed = isRecord(plan.geography) ? plan.geography.distributors : undefined;
  if (!Array.isArray(listed)) return [];
  const names = new Set(listed.map((d) => String(d).trim().toLowerCase()));
  return DISTRIBUTORS.filter((d) => names.has(d.toLowerCase()));
}

const compareText = (a: string, b: string) => a.localeCompare(b, 'en-AU', { numeric: true });

/** Queensland `@EME` plans from a Get Generic Plans reply, grouped for the two dropdowns. */
export function groupPlans(plans: readonly unknown[], now: Date): DistributorGroup[] {
  const byDistributor = new Map(DISTRIBUTORS.map((d) => [d, new Map<string, Set<string>>()]));

  for (const plan of plans) {
    if (!isRecord(plan)) continue;
    const { planId, displayName } = plan;
    if (typeof planId !== 'string' || !planId.endsWith(SUFFIX) || !isOnSale(plan, now)) continue;
    // displayName is optional; an unnamed plan is listed under its ID rather than lost.
    const name = (typeof displayName === 'string' && displayName.trim()) || planId;
    for (const distributor of distributorsOf(plan)) {
      const names = byDistributor.get(distributor)!;
      names.set(name, (names.get(name) ?? new Set()).add(planId));
    }
  }

  return DISTRIBUTORS.map((distributor) => ({
    distributor,
    names: [...byDistributor.get(distributor)!]
      .map(([name, ids]) => ({ name, planIds: [...ids].sort(compareText) }))
      .sort((a, b) => compareText(a.name, b.name)),
  })).filter((group) => group.names.length > 0);
}

function retailerName(brandPath: string): string | undefined {
  return listRetailers().find((r) => r.brandPath === brandPath)?.name;
}

function listFailureMessage(kind: CdrErrorKind | 'too-many-pages', status?: number): string {
  switch (kind) {
    case 'network':
      return `Could not reach Energy Made Easy. Check your internet connection and try again. A blocked request looks the same. ${MANUAL}`;
    case 'not-found':
    case 'http':
      return `Energy Made Easy answered with an error (status ${status}). Try again later. ${MANUAL}`;
    case 'bad-body':
      return `Energy Made Easy sent a reply Quokka could not read. ${MANUAL}`;
    case 'too-many-pages':
      return `This retailer's plan list is larger than Quokka can read. Import your plan by its link instead. ${MANUAL}`;
  }
}

/** The Queensland plan list of a retailer in the table, or a message fit to show the user. */
export async function loadPlanList(
  brandPath: string,
  fetchFn?: FetchFn,
  signal?: AbortSignal,
  now: Date = new Date(),
): Promise<PlanListLoad> {
  // The brand path goes into the request URL, so only one from the table is accepted.
  if (retailerName(brandPath) === undefined) {
    return { ok: false, message: `That retailer is not recognised. ${MANUAL}` };
  }
  const result = await fetchPlanList(brandPath, fetchFn, signal);
  if (!result.ok) {
    const status = 'status' in result ? result.status : undefined;
    return { ok: false, message: listFailureMessage(result.kind, status) };
  }
  const { missing } = result;
  return {
    ok: true,
    groups: groupPlans(result.plans, now),
    warning:
      missing === 0
        ? null
        : `Energy Made Easy did not send ${missing} of this retailer's plans, so this list may be incomplete. If you cannot find yours, import it by its link.`,
  };
}

const UNLOADED_REASON: Record<CdrErrorKind, string> = {
  network: 'Energy Made Easy could not be reached',
  'not-found': 'Energy Made Easy has no details for this plan',
  http: 'Energy Made Easy answered with an error',
  'bad-body': 'the reply could not be read',
};

const formatCents = (cents: number) => String(Number(cents.toFixed(2)));

function controlledLoadSummary(contract: Rec): string {
  // The mapper's rule: something other than a list is one controlled load it cannot read.
  const count = entryList(contract.controlledLoad).length;
  if (count === 0) return 'no controlled load';
  const loads = count === 1 ? '1 controlled load' : `${count} controlled loads`;
  const mapped = mapControlledLoad(contract.controlledLoad);
  const rates = [...new Set(mapped.usedRatesCentsPerKwh)].sort((a, b) => a - b).map(formatCents);
  if (rates.length === 0) return `${loads} (not imported)`;
  const daily =
    mapped.supplyCentsPerDay > 0 ? ` plus ${formatCents(mapped.supplyCentsPerDay)} c/day` : '';
  return `${loads} at ${rates.join(' and ')} c/kWh${daily}`;
}

function hasDemandCharges(contract: Rec): boolean {
  const periods = Array.isArray(contract.tariffPeriod) ? contract.tariffPeriod : [];
  return periods.some(
    (p) =>
      isRecord(p) &&
      (p.rateBlockUType === 'demandCharges' ||
        (Array.isArray(p.demandCharges) && p.demandCharges.length > 0)),
  );
}

function incentiveSummary(contract: Rec): string[] {
  const list = Array.isArray(contract.incentives) ? contract.incentives : [];
  if (list.length === 0) return [];
  const names = list.map((i) => (isRecord(i) && String(i.displayName ?? '').trim()) || 'unnamed');
  return [`${list.length === 1 ? 'incentive' : 'incentives'}: ${names.join(' and ')}`];
}

/** A plan can be republished while the older one is still on sale, so the start date matters. */
function onSaleFrom(value: unknown): string[] {
  const time = timeOf(value);
  if (time === null) return [];
  const date = new Date(time).toLocaleDateString('en-AU', {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    timeZone: 'Australia/Brisbane',
  });
  return [`on sale from ${date}`];
}

/**
 * What tells one plan from another of the same name. Prices include GST, as imported. A plan that
 * cannot be imported still gets the facts the response gives, so the user can tell which it is.
 */
export function describeVersion(planId: string, detail: PlanDetailResult): PlanVersion {
  const id = planId.endsWith(SUFFIX) ? planId.slice(0, -SUFFIX.length) : planId;
  if (!detail.ok) {
    const label = `Details not loaded: ${UNLOADED_REASON[detail.kind]}. ${id}`;
    return { planId, label, loaded: false };
  }
  const mapped = mapPlanDetail(detail.body);
  const data = isRecord(detail.body.data) ? detail.body.data : {};
  const contract = isRecord(data.electricityContract) ? data.electricityContract : null;
  const facts = contract
    ? [
        controlledLoadSummary(contract),
        ...(hasDemandCharges(contract) ? ['demand charges'] : []),
        ...incentiveSummary(contract),
        ...onSaleFrom(data.effectiveFrom),
      ]
    : [];

  if (!mapped.ok) {
    // A refusal's message ends with advice the review panel gives; its reasons are enough here.
    const why =
      mapped.kind === 'unsupported'
        ? `${mapped.reasons.map((r) => r.text).join('; ')}.`
        : mapped.message;
    const label = `Cannot be imported: ${why} Other details: ${[...facts, id].join(', ')}`;
    return { planId, label, loaded: true };
  }

  const { plan } = mapped;
  const usage =
    plan.type === 'flat_rate'
      ? `Single rate ${formatCents(plan.usage.generalRateCentsPerKwh)}`
      : `Time of use ${[...new Set(plan.touBands.map((b) => b.rateCentsPerKwh))]
          .sort((a, b) => a - b)
          .map(formatCents)
          .join(' / ')}`;
  // Every price the import fills in appears here, so versions that differ in price read apart.
  const parts = [
    `${usage} c/kWh`,
    `$${(plan.supply.generalCentsPerDay / 100).toFixed(2)}/day`,
    ...(plan.feedInRateCentsPerKwh > 0
      ? [`${formatCents(plan.feedInRateCentsPerKwh)} c/kWh feed-in`]
      : []),
    ...plan.discounts.map((d) => `${d.percent}% ${d.kind} discount`),
    ...facts,
    id,
  ];
  return { planId, label: parts.join(', '), loaded: true };
}

export interface LoadVersionsOptions {
  fetchFn?: FetchFn;
  signal?: AbortSignal;
  /** Called after each plan's details arrive or fail. */
  onProgress?: (done: number) => void;
}

/** Loadable versions first, then by label. */
const compareVersions = (a: PlanVersion, b: PlanVersion) =>
  Number(b.loaded) - Number(a.loaded) || compareText(a.label, b.label);

/**
 * Describes every plan in a same-named group, fetching at most `DETAIL_CONCURRENCY` details at a
 * time. A plan whose details fail to load is still returned, with the reason. Loadable plans come
 * first. Returns early, with what it has, if the signal is aborted.
 */
export async function loadPlanVersions(
  brandPath: string,
  planIds: readonly string[],
  { fetchFn, signal, onProgress }: LoadVersionsOptions = {},
): Promise<PlanVersion[]> {
  const found: PlanVersion[] = [];
  let next = 0;

  async function worker() {
    while (next < planIds.length && !signal?.aborted) {
      const planId = planIds[next++];
      const detail = await fetchPlanDetail(brandPath, planId, fetchFn, signal);
      found.push(describeVersion(planId, detail));
      onProgress?.(found.length);
    }
  }
  await Promise.all(Array.from({ length: DETAIL_CONCURRENCY }, worker));

  return found.sort(compareVersions);
}

/** Fetches again only the versions whose details did not load, and keeps the rest as they are. */
export async function retryPlanVersions(
  brandPath: string,
  current: readonly PlanVersion[],
  options: LoadVersionsOptions = {},
): Promise<PlanVersion[]> {
  const failed = current.filter((v) => !v.loaded).map((v) => v.planId);
  const retried = await loadPlanVersions(brandPath, failed, options);
  const byId = new Map(retried.map((v) => [v.planId, v]));
  return current.map((v) => byId.get(v.planId) ?? v).sort(compareVersions);
}

/**
 * Keeps only the newest of a series of requests: starting one cancels the one before, so a late
 * reply for an earlier choice is never used.
 */
export function latestOnly(): { start: () => AbortSignal; cancel: () => void } {
  let current: AbortController | null = null;
  return {
    start() {
      current?.abort();
      current = new AbortController();
      return current.signal;
    },
    cancel() {
      current?.abort();
      current = null;
    },
  };
}
