# Test fixtures — all synthetic, safe to commit

Everything in this folder is **fabricated** — fake NMIs (`6407000000`+), fake meter
serials, made-up usage. It exists so tests run on committable data instead of the
**real** household export, which is git-ignored (see [`/.gitignore`](../.gitignore)).

> Never copy real NEM12/CSV data or the Origin PDFs into this folder. The repo is
> public; real interval data exposes the NMI, meter serials, and occupancy patterns.

Regenerate the CSVs with:

```
node fixtures/generate-fixtures.mjs
```

The generator is deterministic (no clock, no randomness) — re-running yields
byte-identical files. Format details it encodes were verified against a real Origin
NEM12 export during the design grilling (see [ADR-0001](../docs/adr/0001-tou-band-boundary-model.md),
[ADR-0003](../docs/adr/0003-quality-flag-handling.md), [glossary](../docs/glossary.md)).

## Contents

| File | Purpose | Key properties |
|---|---|---|
| `nem12/nem12-golden.csv` | **Golden oracle** for the calc engine + calibration test | 30-min, 2 clean weekdays, 3 registers (E1/B1/E3), round numbers |
| `nem12/nem12-quality-mixed.csv` | Parser stress: 5-min + estimated reads | 5-min (288/day), 3 days, one `V` day with `400` `F19` ranges, solar shape |
| `nem12/nem12-multi-nmi.csv` | ADR-0010 (must prompt to pick one NMI) | two NMIs in one file |
| `legacy-csv/legacy-sample.csv` | Deferred fallback format reference (ADR-0015) | long format, 30-min, 2 *unlabelled* Consumption + 1 Feed In per interval, reverse-chronological, `+10:00` |
| `plans/flat-plan.json` | Demo flat-rate plan | matches golden expected results |
| `plans/tou-plan.json` | Demo TOU plan | 3 bands covering all 168h, half-open, midnight-wrapping off-peak |
| `plans/flat-plan-discounted.json` | Demo flat plan + discounts (ADR-0007) | same rates as `flat-plan.json`; guaranteed 10% (usage+supply) + conditional 5% (usage) |
| `mapping/golden-register-mapping.json` | Register→category for the golden file | E1→General, B1→Generation, E3→Controlled Load |
| `expected/golden-bills.json` | Hand-computed expected bills | flat **$19.90**, TOU **$22.20**, discounted flat guaranteed **$17.87** / best-case **$16.96** — the assertion oracle |
| `cdr/single-rate-plan.json` | Synthetic CDR Get Generic Plan Detail response (CDS 1.36.0 shape) for the single-rate import (#74, [ADR-0018](../docs/adr/0018-phase-2a-scope-and-sequencing.md)) | Fake plan ID `ORI0000001MRE1@EME`, one `singleRate` tariff period: **$0.25/kWh** and **$1.00/day**, both GST-exclusive, so the mapper must give **27.5 c/kWh** and **110 c/day**. Also carries a **$0.05/kWh** retailer feed-in tariff, which imports as **5 c/kWh** (no GST added, #77), and fees, green power and eligibility items that must each be flagged, with their name and amount (#81) |
| `cdr/tou-plan.json` | Synthetic CDR response for the clean time-of-use import (#76, [ADR-0018](../docs/adr/0018-phase-2a-scope-and-sequencing.md)) | Fake plan ID `ORI0000002MRE1@EME`, `TIME_OF_USE`, one whole-year `timeOfUseRates` period. Peak **$0.40** weekdays 16:00-21:00, Shoulder **$0.30** (weekdays 07:00-16:00 and 21:00-22:00, weekends 07:00-22:00), Off-peak **$0.20** 22:00-07:00 daily (wraps midnight). Covers all 168 weekly hours exactly once, so the mapper must give **44 / 33 / 22 c/kWh** and no Gap or Overlap |
| `cdr/tou-plan-inclusive-ends.json` | The same plan with inclusive ends, as live CDR responses publish them (#76) | Fake plan ID `ORI0000003MRE1@EME`. Ends are `20:59`, `15:59`, `21:59`, `23:59` and `06:59`; the mapper must normalise them (ADR-0001) to the clean plan's bands, report each change, and pass Band Coverage. Off-peak is split into `22:00-23:59` and `00:00-06:59` windows, so `23:59` must become `24:00` |
| `cdr/tou-plan-coverage-gap.json` | The clean plan with the weekday Shoulder window `21:00-22:00` removed (#76) | Fake plan ID `ORI0000004MRE1@EME`. The mapper still returns the plan; `analyzeCoverage` must report a Gap on each weekday for `21:00-22:00` so the editor blocks saving |
| `cdr/tou-plan-seasonal.json` | Seasonal time-of-use plan (#76) | Fake plan ID `ORI0000005MRE1@EME`. Two date-ranged `tariffPeriod`s (Summer `11-01` to `03-31`, Winter `04-01` to `10-31`); the mapper must refuse it as seasonal, not import one season |
| `cdr/controlled-load-feed-in-plan.json` | Synthetic CDR response with a controlled load and a solar feed-in tariff (#77) | Fake plan ID `ORI0000006MRE1@EME`, `SINGLE_RATE_CONT_LOAD`. One controlled load at **$0.18/kWh** and **$0.05/day**, both GST-exclusive, so the plan must get **19.8 c/kWh** and **5.5 c/day**. One retailer feed-in at **$0.06/kWh**, used as published: **6 c/kWh** |
| `cdr/controlled-load-feed-in-unsupported.json` | Controlled load and feed-in that Quokka cannot represent (#77) | Fake plan ID `ORI0000007MRE1@EME`. A time-of-use controlled load, a stepped feed-in published as two retailer tariffs, and a government feed-in scheme. The plan still imports, with controlled load at 0 (so priced on the regular tariff) and flagged, feed-in at **3 c/kWh** (the lowest step, #91) and the government scheme flagged |
| `cdr/discounts-percentage.json` | Synthetic CDR response with two percentage discounts (#78) | Fake plan ID `ORI0000008MRE1@EME`. A `GUARANTEED` `percentOfBill` of **0.10** must become a guaranteed **10%** discount on usage and supply. A `CONDITIONAL` `percentOfUse` of **0.05** must become a conditional **5%** discount on usage only, with a review note |
| `cdr/discounts-fixed-amount.json` | A discount that Quokka cannot represent (#78) | Fake plan ID `ORI0000009MRE1@EME`. One `fixedAmount` discount of **$100.00**. The plan still imports with no discounts, and the discount is listed as "not imported" with its amount |
| `cdr/single-rate-many-flags.json` | A plan that imports with many flags (#81) | Fake plan ID `ORI0000010MRE1@EME`, `SINGLE_RATE_CONT_LOAD`. Imports at **27.5 c/kWh** and **110 c/day**, and flags demand charges, a stepped controlled load, a fixed-amount discount, an amount fee and a percentage fee, a metering charge, price variation, a one-year term, eligibility, area, meter type and closing date |
| `cdr/refused-stepped-banded.json` | A plan refused for more than one reason (#81) | Fake plan ID `ORI0000011MRE1@EME`. Stepped usage rates and a banded daily supply charge, so the refusal must name both. Its fee and area are still flagged |
| `cdr/tou-plan-interstate.json` | The clean time-of-use plan moved to New South Wales (#101) | Fake plan ID `ORI0000012MRE1@EME`, `Ausgrid` network, postcode 2000, `LOCAL` time. The mapper must refuse it because of its network, and still list its area |
| `cdr/plan-list-page-1.json` | Synthetic CDR Get Generic Plans response, page 1 of 2 (#80) | Fake plan IDs `ORI0000101MRE1` to `ORI0000107MRE1`. Three Energex plans share the name `Example Saver`; one Ergon plan. One `@VEC` plan, one business plan and one interstate (`Ausgrid`) plan must be filtered out. The `@VEC` plan is otherwise a Queensland plan, so only its suffix removes it |
| `cdr/plan-list-page-2.json` | Page 2 of the same list | `ORI0000108MRE1` ended on 2025-12-15 and `ORI0000109MRE1` starts in 2099, so both are filtered out. `ORI0000110MRE1` covers both distributors; `ORI0000111MRE1` has no `customerType`, which the CDS define as open to all |

## The golden scenario (why the numbers are what they are)

Two weekdays (1–2 Jul 2025), 30-min intervals. Over the 2-day period:

- **General (E1):** 0.5 kWh/interval, except the peak window `[16:00, 21:00)` = 1.0 kWh
  → **20 kWh peak + 38 kWh off-peak = 58 kWh**
- **Controlled load (E3):** 0.5 kWh in `[00:00, 02:00)` → **4 kWh**
- **Generation (B1):** 0.5 kWh in `[10:00, 14:00)` → **8 kWh**

| Plan | Supply | General | Controlled load | Solar credit | **Total** |
|---|---|---|---|---|---|
| Flat (30c, supply 100+5c/day) | 210c | 1740c | 80c | −40c | **$19.90** |
| TOU (peak 50c / off-peak 25c, supply 110+5c/day) | 230c | 1950c | 80c | −40c | **$22.20** |

These exercise the load-bearing rules: half-open TOU band assignment ([ADR-0001](../docs/adr/0001-tou-band-boundary-model.md)),
controlled load charges only when a controlled load register is mapped ([ADR-0002](../docs/adr/0002-controlled-load-charges-require-circuit.md)),
inclusive day count ([ADR-0005](../docs/adr/0005-days-in-period.md)), and solar credit subtraction.

`plans/flat-plan-discounted.json` reuses the same golden usage and identical rates as
`flat-plan.json` (supply 210c, general usage 1740c, controlled load 80c, solar credit −40c — pre-discount
total 1990c) plus a guaranteed 10% discount on usage+supply and a conditional 5% discount on
usage only (ADR-0007):

- Guaranteed base = supply 210 + usage 1820 = 2030 → 10% = 203c → guaranteed total 1990 − 203 = **$17.87**
- Conditional base = usage only 1820 → 5% = 91c → best-case total 1990 − 203 − 91 = **$16.96**

This one plan covers both discount kinds, both component variants (`usage` alone vs
`usage`+`supply`), the solar-credit exclusion (the 40c credit sits outside both discount bases),
and the two-total split.
