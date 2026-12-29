# Glossary — QLD Electricity Plan Comparison Tool

The domain model for the tool. The purpose is a single computation: given a **Household**'s real **Interval** usage and a **Plan**'s **Tariff**, produce the **Bill** that plan *would have* charged — precisely enough to trust the ranking in the **Comparison**.

**Bold terms** are defined elsewhere in this glossary. A ⚠ **OPEN** tag marks a definition still being decided in the grilling; the linked ADR resolves it once accepted.

---

## Plan & Tariff

### Plan
A saved, user-authored record describing one retailer offer. Owns a **Tariff**, metadata (name, retailer), and a **Discount** definition. Persisted in browser local storage; import/export as JSON (see **Plan Export File**). Not the same as a **Bill** — a Plan is the *rule*, a Bill is the *result* of applying the rule to usage.

### Plan Export File
The JSON shape a **Plan** or the whole plan library is written to and read back from — the user's only backup path, since a Plan otherwise lives only in local storage ([ADR-0008](adr/0008-usage-persistence.md)). Always a versioned envelope on export — `{kind: "quokka-plan-library", schemaVersion, exportedAt, plans: Plan[]}` — with its own version number, independent of the storage schema version, so a storage-format bump can't invalidate an old backup file. Import is more permissive than export: it also accepts a bare `Plan[]` or a bare single `Plan` object (so a hand-authored fixture or a single-plan share works without wrapping). An imported **TOU** plan re-runs full **Band Coverage** validation — the same bar as the plan editor — including the documented inclusive-to-exclusive end transform (e.g. `20:59` → `21:00`) ([ADR-0001](adr/0001-tou-band-boundary-model.md)); a Gap, Overlap, or misaligned boundary blocks that plan from being imported rather than being silently accepted. Collisions against the existing library (by id, then by name+retailer) are surfaced per plan rather than silently overwritten ([ADR-0017](adr/0017-plan-export-format-and-import-conflicts.md)).

### Tariff
The rate structure inside a **Plan**: a **Supply Charge** component, a **Usage Charge** component (either flat or **TOU**), an optional **Controlled Load** rate, and a **Feed-in Rate**. Either `flat_rate` or `time_of_use`.

### Supply Charge
A fixed c/day cost independent of usage. The tool's *combined* supply charge = General + the **Controlled Load** daily charge for each mapped circuit. The controlled load charge is included **only if a register is mapped to Controlled Load** for this household ([ADR-0002](adr/0002-controlled-load-charges-require-circuit.md), [ADR-0019](adr/0019-one-controlled-load.md)), and only on a plan that offers controlled load.

### Usage Charge
The cost of imported energy. Flat: `kWh × rate`. **TOU**: sum over **TOU Bands**.

### TOU (Time-of-Use)
A **Tariff** whose usage rate depends on *when* energy was imported, defined as a set of **TOU Bands**.

### TOU Band
One rate that applies to a set of (day-of-week, time-of-day) slots: `{label, start_time, end_time, rate, days[]}`, where the span is **half-open `[start, end)`** with boundaries aligned to the register **Interval Length** ([ADR-0001](adr/0001-tou-band-boundary-model.md)). `days` is an explicit list of `MON`..`SUN` (not weekday/weekend shorthand), matching the CDR schema. Bands may wrap midnight. A CDR time-of-use import maps each `timeOfUse` window to one band, so a CDR rate with several windows becomes several bands with the same label; the CDR's inclusive ends (`20:59`) are normalised to exclusive ones (`21:00`) and reported to the user. A window that means all day (`21:00`–`20:59`, or identical times in the CDR) is imported as `00:00`–`24:00`.

### Band Coverage (invariant)
The rule that a valid **TOU** tariff's bands cover every moment of all 168 hours of the week exactly once — no **Gap**, no **Overlap**. Checked on the finite set of interval-length slots across the circular weekly timeline before a Plan can be saved ([ADR-0001](adr/0001-tou-band-boundary-model.md)).

### Gap / Overlap _(failure modes)_
**Gap**: a time slot no **TOU Band** covers (usage there has no rate). **Overlap**: a slot two bands cover (usage there is double-rated). Both must be impossible to save.

### Controlled Load (CL)
A separately-metered circuit (e.g. hot water) on its own **Register**, billed at a flat rate regardless of time, with its own **Supply Charge**. A household may have more than one circuit (often network tariffs 31 and 33). Quokka has one Controlled Load category and one price for it: the kWh are summed, and the supply charge is billed once per circuit (each mapped register is a circuit). A plan whose controlled load rate is 0 does not offer it, so that usage is billed on the **Regular Tariff**. A CDR import uses the higher price if a plan's controlled load prices differ, and tells the user ([ADR-0019](adr/0019-one-controlled-load.md)).

### Regular Tariff
The **Usage Charge** a **Plan** applies to General usage: the flat rate, or the **TOU Band** for the time of use. Also used for **Controlled Load** usage on a plan that does not offer controlled load.

### Feed-in Rate
A single flat c/kWh credit applied to exported (**Generation**) energy. No TOU feed-in in V1. A CDR import takes it from the retailer's tariffs, using the published value with no GST added. Where they are stepped or time-varying it takes the lowest published rate and lists them all; where the lowest cannot be known it leaves 0. An hour of the week with no published rate counts as 0, so a time-varying feed-in that does not cover every hour imports as 0, and the review says why. Government schemes are flagged ([ADR-0019](adr/0019-one-controlled-load.md)).

### Discount
A reduction on a **Plan**, modelled as **guaranteed** (always applied) vs **conditional** (best-case only), each with its own components (default usage + supply, excluding the **Solar Credit**). Record shape: `{id, label, kind: guaranteed|conditional, percent, components: [usage|supply, ...]}` — `usage` means combined General + Controlled Load usage cost (the same combined-usage convention as the **Supply Charge**, ADR-0002). Multiple discounts on one Plan are additive, never compounded. Produces two **Bill** totals — guaranteed and best-case ([ADR-0007](adr/0007-discount-guaranteed-vs-conditional.md)).

### CDR Plan ID
The identifier the Consumer Data Right (CDR) energy API uses for a plan: the **Energy Made Easy (EME)** link `id` plus the source suffix `@EME`, for example `ORI1133160MRE2` becomes `ORI1133160MRE2@EME`. Get Generic Plan Detail returns 404 for the bare `id`. It is normalised to end in `@EME` first, then URL-encoded exactly once (`%40EME`), so it is never double-encoded ([ADR-0018](adr/0018-phase-2a-scope-and-sequencing.md)).

### Brand Path
The retailer segment of a CDR request URL, for example `origin` or `sumo-power`: `https://cdr.energymadeeasy.gov.au/<brand path>/cds-au/v1/energy/plans/<CDR Plan ID>`. It is not always the retailer's name. Quokka finds it from the first three characters of the plan ID (the plan ID prefix, `ORI` to `origin`) in a small committed lookup table; for an unknown prefix, the user picks the retailer from that table instead. The same brand path selects a retailer's plan list, `.../<brand path>/cds-au/v1/energy/plans`, when the user chooses a plan from dropdowns ([ADR-0018](adr/0018-phase-2a-scope-and-sequencing.md)).

### Distributor
The company that owns the poles and wires at a property: in Queensland, **Energex** (South East Queensland) or **Ergon** (regional Queensland). A retailer's plan is offered for one distributor or more, and Quokka groups a retailer's plan list by it ([ADR-0018](adr/0018-phase-2a-scope-and-sequencing.md)). Ergon Energy the retailer is not the same thing as Ergon the distributor. A CDR import refuses a plan whose distributors include neither (#101). Homes around Goondiwindi and Texas are on Essential Energy's network, so Quokka cannot import their plans.

### Import Flag
One feature of a CDR plan that Quokka cannot represent, such as a fee, a demand charge or an eligibility condition. It has a category and one line of wording: what it is, its published name, its amount if any, then why it was left out. The import review panel lists flags under "Can change your bill" or "Conditions to check". A plan that is refused also has flags that give the reasons. A flag is shown once, at import, and is not stored on the **Plan** ([ADR-0018](adr/0018-phase-2a-scope-and-sequencing.md)).

---

## Usage data

### Household
The single property whose usage is being analysed. One **NMI** in scope for V1; a multi-NMI file prompts the user to pick one and never merges properties ([ADR-0010](adr/0010-multi-nmi-file-handling.md)).

### NMI (National Meter Identifier)
The unique id of the connection point. Keys the remembered **Register Mapping**.

### Register / Channel
One measured data stream in a **NEM12** file, declared by a `200` record with a Register ID / NMI Suffix (e.g. `E1`, `E3`, `B1`), a meter serial, a **UOM**, and an **Interval Length**. Distinct from the tool's **Usage Category** — a register is what the *file* provides; a category is what the *tool* uses.

### Usage Category
The tool's internal role for a register: `General`, `Controlled Load`, `Generation`, or `Ignore`. Assigned by the user during **Register Mapping**. **Many registers may share a category** (kWh summed per interval); a category may also have none ([ADR-0011](adr/0011-register-mapping-cardinality.md)).

### Register Mapping
The user-confirmed assignment of each **Register** to a **Usage Category**, remembered per (NMI + Register ID) in local storage so re-imports don't re-prompt. The one-time light-touch confirmation that replaces the legacy shape-based heuristic.

### Generation
Exported energy (solar), on a `B`-suffix register. Credited via the **Feed-in Rate**. Solar export only — no forecasting, no battery modelling (hard out-of-scope).

### Interval
One usage reading covering a fixed slice of time (the **Interval Length**, e.g. 5 min) on one **Register**. The atomic unit the **TOU** engine assigns to a **TOU Band** — assignment is by the interval's whole slot, so it is robust to the labelling convention ([ADR-0001](adr/0001-tou-band-boundary-model.md)).
**Resolved** ([ADR-0016](adr/0016-nem12-interval-labelling.md)): confirmed empirically against the supplied `QB04603893_...` file — `values[0]` is the midnight-starting slot `[00:00, 00:05)`, not an off-by-one from the prior day.

### Interval Length
Minutes per **Interval**, declared per-register in the `200` record (5/15/30 in practice). N intervals per day = 1440 ÷ length.

### UOM (Unit of Measure)
The unit of interval values, declared in the `200` record (`kWh` in the sample). Energy units accepted (`Wh`/`MWh` converted to kWh); power/demand units (`kW`, `kVA`…) and unknowns are rejected with a clear error ([ADR-0012](adr/0012-uom-handling.md)).

### Quality Flag
Per-interval provenance: `A` actual, `S` substituted, `F` final substitute, `N` null, etc. Substituted values are summed as-is; **null is treated as 0 kWh**; any non-actual read in the selected period raises a visible warning ([ADR-0003](adr/0003-quality-flag-handling.md)). Carried through parsing (incl. `400`-record overrides) so the warning is date-range-aware.

### NEM12
The AEMO-mandated Meter Data File Format. **Primary** import format: registers are self-labelled, so no shape-guessing. Record types: `100` header, `200` register header, `300` daily interval row, `400` sub-day quality override, `900` footer.

### Legacy CSV _(fallback)_
The retailer-specific 30-min export with two *unlabelled* consumption streams. **Deferred to post-V1** ([ADR-0015](adr/0015-v1-scope-and-sequencing.md)) — if ever built, requires the shape-based heuristic + mandatory user confirmation to classify channels.

---

## Calculation

### Billing Period
The date range a **Bill** is computed over: custom range, "last quarter" (most recent 3 *full* calendar months, partial trailing month dropped — [ADR-0009](adr/0009-last-quarter-definition.md)), or "annual". Bounded by the range present in the imported data.

### Days in Period
The count that multiplies the **Supply Charge**: **calendar days in the selected range, inclusive of both endpoints** (`end − start + 1`); null/zero/estimated days still count ([ADR-0005](adr/0005-days-in-period.md)).

### Extrapolation
The normalisation "annual" applies so it is always a true 365-day figure regardless of the loaded span (which is **provider-dependent** — weeks to ~2 years). If the candidate window (most recent 365 calendar days, or the whole span if shorter) has full **Data Coverage**, no scaling is applied. Otherwise, scaling is computed from *actual coverage*, per dimension, not one blanket factor: each Usage Category's kWh scales by `ANNUAL_DAYS / daysWithData[category]` (a solar Generation register reading every day must not inherit a General meter's gap, or vice versa), and each TOU band's kWh scales by a per-day-of-week factor comparing how many times that specific day of the week was actually sampled against how many times it *truly occurs* in a real 365-day calendar year (six days at 52 occurrences, one at 53 — never the fractional average `365/7`, which would silently inflate a genuinely gapless full year). Labelled an *estimate*, with a **seasonal-bias** warning and, when any day of the week has zero samples, every time-of-use plan is excluded from the ranked comparison entirely rather than shown at an understated, not-comparable-to-flat total ([ADR-0006](adr/0006-annual-extrapolation.md)).

### Data Coverage
Per **Usage Category**, the count of distinct in-period days with *any* reading at all on that category's mapped registers, regardless of quality flag — a coverage count, not a quality count. Not the same thing as the **non-actual day count** below: a day can have full coverage (a reading exists) yet still be non-actual (the reading is an estimate/substitute), and a day can be missing entirely (no coverage) without ever being flagged non-actual. Kept per-category, not unioned, so a fully-covered register can't mask a gap in a different one. Compared against **Days in Period** to disclose a shortfall, and against 365 to decide **Extrapolation**.

### Bill
The computed result for one **Plan** over one **Billing Period**: `Supply + Usage + Controlled Load − Solar Credit`, then **Discount** applied. The Controlled Load line says when it was priced on the **Regular Tariff**, and shows the circuit count when there is more than one. All rates GST-inclusive. Components computed at full precision; **only the two totals are rounded** to the cent (independently, from the full-precision pre-discount base — never one total minus a rounded discount), and a **net-credit total may be negative** ([ADR-0004](adr/0004-rounding-and-bill-sign.md)). A Bill also carries a **non-actual day count**: the number of distinct in-period days where any counted register resolved to a non-actual (estimated/substituted) quality flag, deduped across registers ([ADR-0003](adr/0003-quality-flag-handling.md)); and, when priced under **Extrapolation**, the General category's scaling factor and sampled-day count, so a projected figure can always be told apart from a measured one — this describes the category-level projection only, not necessarily the (different, per-day-of-week) factor actually applied to a TOU bill's bands.

### Solar Credit
`Generation kWh × Feed-in Rate`, subtracted from the **Bill**.

### Calibration Check
A sanity test: run one real **Bill** (manually entered totals) through the flat-rate engine and show calculated vs actual $ and % variance, to prove the arithmetic before trusting interval-based **Comparisons**.

### Comparison
The ranked table of all **Plans**' **Bills** for one **Billing Period**, with per-component breakdown, the cheapest highlighted, and a usage-shape chart showing *why* — the tool's differentiator.

---

## Out of scope (V1) — named so they stay named

Gas / dual-fuel · 100% GreenPower modelling · seasonal (date-ranged) TOU · multi-property / multi-user · solar/battery forecasting · retailer web scraping. CDR API import is **Phase 2** (see PRD §9), not V1.
