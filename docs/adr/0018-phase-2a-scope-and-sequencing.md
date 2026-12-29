# ADR 0018: Phase 2a is on-demand single-plan import from the CDR API; browser calls only, no proxy

- **Status:** Accepted
- **Date:** 2026-12-10
- **Deciders:** Matt Cordell

## Context

V1 is complete: every slice in [ADR-0015](0015-v1-scope-and-sequencing.md) has shipped. Plans are still entered by hand (PRD §5.1, §7.1), which means copying numbers off a retailer's plan page.

PRD §9 designs two ways to pull plan data from the Consumer Data Right (CDR) API:

- **Approach A (§9.1):** a scheduled crawl of the whole QLD market, published as a static snapshot, so the app can say "the best plan for you".
- **Approach B (§9.2):** fetch one plan on demand, chosen by the user, and load it into the plan editor.

§9.4 recommends building B first, as Phase 2a. The PRD also leaves three risks open for Phase 2 (§10):

- **Risk 8:** CDR fields are not all GST-inclusive, unlike Quokka's internal convention.
- **Risk 9:** nobody has checked that the energy plan endpoints allow browser calls (CORS).
- **Risk 10:** CDR rate limits are unknown. This only matters for Approach A's crawl.

Risk 9 decides whether Phase 2a stays fully static ([ADR-0013](0013-tech-stack.md)) or needs a small proxy. It was tested in #69 (result below): the endpoints allow browser calls, so no proxy is needed.

## Decision

**Scope.** Phase 2a is on-demand single-plan import (PRD §9.2). Phase 2b, the scheduled market-wide refresh and "best plan for me" (§9.1), stays deferred.

**Walking skeleton (first end-to-end slice):** paste an Energy Made Easy link → extract the plan `id` from the URL → find the retailer's brand path from a committed lookup table, using the plan ID's brand prefix → normalise the `id` to end in `@EME` and URL-encode it once (`%40EME`) to get the CDR `planId` → call Get Generic Plan Detail → map the response to a Quokka **Plan** (flat or TOU) → show it for review → save it to the existing plan library.

The skeleton rested on two assumptions. #69 checked both against 9 real QLD plans from 6 retailers (postcode 4122, single rate and time of use):

- **The EME link's `id` is not quite the CDR `planId`.** The CDR `planId` is the EME `id` plus the source suffix `@EME`, for example `ORI1157128MRE2` becomes `ORI1157128MRE2@EME`. Get Generic Plan Detail returns 404 for the bare `id`. The skeleton appends the suffix, so the link path works and the dropdowns do not need to come first. Normalise, then encode once: an `id` that already ends in `@EME` or `%40EME` is decoded to `@EME` first, so it is never encoded twice (`%2540EME` returns 404).
- **For QLD plans, the plan ID prefix identifies the retailer.** This was checked against the full Get Generic Plans list for Origin, AGL, EnergyAustralia, Red Energy, Alinta and Sumo: every `@EME` plan had one prefix per retailer. Amber, GloBird and Dodo were first tested on the detail endpoint only; #75 later checked their prefixes (`AMB`, `GLO`, `DOD`) against their full plan lists and confirmed one prefix each on `@EME` ([#75 results comment](https://github.com/MattCordell/Quokka/issues/75#issuecomment-7661904205)). It is not one-to-one in general: Victorian (`@VEC`) plans use other prefixes for some retailers (Origin `OR2`, AGL `AGD`, EnergyAustralia `TRU`, Sumo `SPA`). The lookup table therefore stores the brand path explicitly, because it is not always the brand name (Sumo is `sumo-power`). Each row holds a prefix, a brand path and a display name; the host `https://cdr.energymadeeasy.gov.au/` is one constant in code, not repeated per row. An unknown prefix still falls through to the retailer picker (layer 1).

The prefix-to-brand-path seed data (the three rows marked unverified there were confirmed in #75) is in the [#69 results comment](https://github.com/MattCordell/Quokka/issues/69#issuecomment-7574796331).

**Layer onto the skeleton, in roughly this order:**

1. A retailer picker as a fallback when the brand-prefix lookup fails. It lists retailers from the committed brand-path table, so it needs no extra API call and doesn't wait on layer 2. Without it, a failed lookup is a dead end. The user's choice is not saved, so the table stays the only source of prefix mappings. A wrong choice returns the same 404 as a withdrawn plan, so the message says it may be either.
2. Retailer and plan dropdowns: pick a retailer, list its plans with Get Generic Plans, then fetch the chosen plan's detail.
   - **The browser does the narrowing (#80).** The API has no filter for customer type, state or distributor. `effective=CURRENT` has returned ended plans, so `effectiveFrom` and `effectiveTo` are checked too. Only `@EME` plans open to residential customers on Energex or Ergon are listed.
   - **Grouped by distributor, then plan name (#80).** Choosing the **Distributor** replaces a postcode filter, because the two areas share some postcodes.
   - **A details step for same-named plans (#80).** Many plans share a name, and the list response does not say how they differ. Quokka fetches the details of that group, at most four at a time, and labels each version. Every version stays visible, including one that cannot be imported or loaded.
   - **The list is checked for completeness (#80).** Pages are ordered by last update, and tied times can repeat one plan and omit another across a page boundary (seen on Red Energy, 2026-12-29). If fewer distinct plans arrive than the response counts, Quokka reads the list again with another page size, and says so if plans are still missing. A failed page fails the whole list.
3. Clearer flags for plan features Quokka can't represent.

**Rules every Phase 2a ticket must follow:**

- **Imported plans are ordinary Plans.** The calc engine gets no new path, and the golden calibration test does not change. The CDR-to-Plan mapper is a framework-agnostic TypeScript module (for example `src/lib/cdr/`), unit-tested against synthetic CDR JSON fixtures in `fixtures/` (ADR-0013 isolation rule).
- **Same validation as other plans.** Imported TOU plans must pass Band Coverage ([ADR-0001](0001-tou-band-boundary-model.md)), as manual and JSON-imported plans do ([ADR-0017](0017-plan-export-format-and-import-conflicts.md)).
- **Never auto-save.** The user reviews every imported plan before it is saved (PRD §9.2).
- **GST is adjusted field by field.** The GST treatment of each CDR field is taken from the Consumer Data Standards current at the time of the work, and kept in a mapping table in the code. Do not rely on the PRD for it (risk 8).
- **Flag what can't be represented.** Seasonal `tariffPeriod`s, stepped or banded rates, demand charges, and similar structures are shown to the user as "not imported, check the retailer's plan documents". They are never silently dropped (PRD §9.3).
- **Retailer brand paths** (prefix to brand path, for example `SUM` to `sumo-power`) live in a small committed JSON file, refreshed by hand. Phase 2a adds no scheduled job.
- **The table covers every retailer selling residential QLD electricity on EME (#79).** A retailer is included if it has at least one `@EME`, non-business electricity plan for Energex or Ergon. A picker listing only some retailers would not help the others. That gave 27 retailers on 2026-12-29; the method and evidence are in the [#79 plan comment](https://github.com/MattCordell/Quokka/issues/79#issuecomment-8169991042).
- **Privacy:** the app sends only plan IDs and retailer queries to public, unauthenticated CDR endpoints, directly from the browser to the AER's host. No household usage data leaves the browser. The user's IP address is visible to that host, as with any web request.
- **Send the `x-v` header, send only headers the gateway allows, and handle a network failure.** Get Generic Plans uses `x-v: 1` and Get Generic Plan Detail uses `x-v: 3` at the time of #69; check the Consumer Data Standards when building. The preflight allows only `x-v`, `x-min-v`, `Cache-Control` and `x-fapi-interaction-id`, so a request may carry those plus the browser's safelisted headers and nothing else. Any other header (for example `Content-Type: application/json` on a GET, or a custom tracing header) fails the preflight. A blocked or failed call, including one blocked by an extra header, must show a clear message and leave manual plan entry available, because the browser reports a CORS failure only as a generic network error.

**Hosting: browser calls only, no proxy.** #69 called both endpoints from the deployed GitHub Pages origin (`https://mattcordell.github.io/Quokka/`) in a real browser (Microsoft Edge 158), sending `x-v` so that a preflight was triggered. Evidence and per-retailer tables are in the [#69 results comment](https://github.com/MattCordell/Quokka/issues/69#issuecomment-7574796331).

- All retailers tested (Origin, AGL, EnergyAustralia, Red Energy, Alinta, Sumo, plus Amber, GloBird and Dodo on the detail endpoint) returned 200 and a body the page's JavaScript could read.
- Every preflight captured (6 retailers, both endpoints) returned 204 with `Access-Control-Allow-Origin: *` and `Access-Control-Allow-Headers: x-v,x-min-v,Cache-Control,x-fapi-interaction-id`.
- **Every retailer shares one host**, `https://cdr.energymadeeasy.gov.au/{brand}/`. The earlier assumption that each retailer hosts its own base URI was wrong. CORS is therefore set once, by the AER's gateway, and does not vary by retailer.

**Decision:** Phase 2a runs fully client-side. ADR-0013 is unchanged: the app stays static files only, with no proxy. The earlier rule is kept as a trigger: if the AER's gateway stops allowing browser calls, a stateless forwarding proxy for every retailer is the fallback, and that change must be recorded here and in ADR-0013 before any ticket depends on it.

## Consequences

- Tickets have a clear dependency order, and each layer can be demonstrated on its own.
- Calculation risk stays isolated: import changes only how a Plan is created, not how a Bill is calculated.
- No ticket waits on hosting any more. The CDR-to-Plan mapper, its synthetic fixtures, the GST mapping table and the network calls can all be built now.
- Phase 2a depends on the AER gateway's CORS policy (`Access-Control-Allow-Origin: *`) and on one shared host. If either changes, imports fail and the proxy fallback above applies.
- The GST mapping table becomes a maintained artefact. It must be re-checked when the Consumer Data Standards change.
- Live TOU responses checked for #76 (Origin, AGL, Dodo, Sumo) publish `HH:MM` times with inclusive ends (`20:59`, `23:59`) and windows that wrap midnight, so the ADR-0001 end normalisation runs on essentially every imported TOU plan. The import lists each change for the user. `PUBLIC_HOLIDAYS` in a band's `days` is not modelled; it is dropped from the band and listed as not imported.
- **Identical CDR window times mean all day (#85).** A CDR window such as `00:00`–`00:00` or `21:00`–`21:00` is imported as `00:00`–`24:00`, and the import says so, because a retailer would not publish a rate that never applies. This rule is for CDR imports only. In Quokka's own JSON format, equal times cover nothing ([ADR-0001](0001-tou-band-boundary-model.md)), and expanding them could create an Overlap that blocks restoring a backup.
- **One controlled load rate (#77, amended by #91).** The import writes the one controlled load rate and supply charge, using the higher of each if a plan's prices differ, and tells the user. When a plan lists no controlled load, or only ones Quokka cannot represent, it says that usage will be priced on the regular tariff ([ADR-0019](0019-one-controlled-load.md)).
- **Lowest feed-in rate (#91).** Stepped or time-varying retailer feed-in imports as the lowest published rate, with every rate listed for review. An hour with no published rate counts as 0 (#95) ([ADR-0019](0019-one-controlled-load.md)).
- **Feed-in is used as published (#77), a departure from the CDS wording.** CDS 1.36.0 says the feed-in `unitPrice` is exclusive of GST, but the import adds none. A household feed-in credit normally carries no GST, and retailers describe the published value inconsistently ("inclusive of GST if any" or "excl. GST"). Adding 10% would overstate the credit. The GST mapping table records this.
- **Discounts (#78).** `percentOfBill` imports as a discount on usage and supply, and `percentOfUse` as a discount on usage only ([ADR-0007](0007-discount-guaranteed-vs-conditional.md)). The CDS `type` alone decides the kind: `GUARANTEED` is guaranteed and `CONDITIONAL` is conditional, even for a `category` such as direct debit that might in practice always apply. This never overstates the guaranteed total. A conditional discount whose condition is unclear is still imported, with a note that quotes it. Fixed-amount, over-threshold, `OTHER`-type and unreadable discounts are listed as not imported. A percentage rate of 1 (100%) or more counts as unreadable, because it is far more likely to be a wrongly written 1% and would make the plan look free.
- **The review panel (#81).** Layer 3 shows every flag in one panel, in plain view above the form, with a link to the plan's Energy Made Easy page. The link is built from the plan ID, with the postcode of the pasted link if it had one: without a postcode the page asks for one before it shows the plan. Three rules apply:
  - **A refused plan stays refused.** It shows the same panel, listing every reason Quokka can name, the plan's other flags and the link. The form is not touched. A malformed response, network error or bad link keeps a single error line. A gas plan is the exception: it shows only that reason and the link, because its other features do not matter to an electricity comparison.
  - **Cost and access fields are flagged.** Anything that can change the price, or who can get the plan, produces a flag. Purely descriptive fields are on a committed list in the mapper, each with a reason. A field on neither list is still flagged as "other".
  - **Each item is itemised** with its published name, amount and frequency. Amounts are shown as published, and GST is mentioned only where the Consumer Data Standards state it.
- **A plan for another network is refused (#101).** A plan that names its distributors, none of them Energex or Ergon, cannot be imported. Queensland has no daylight saving, so another state's local-time windows could be priced at the wrong hours. A warning would be lost once the plan was saved, and Compare would then rank it like any other. On 2026-12-29 every retailer in the table spelt the two Queensland names as `Energex` and `Ergon` in its plan list, and no `@EME` plan mixed them with others.
  - **Refusing is looser than listing.** A name that starts with `Energex` or `Ergon` as a whole word, such as `Ergon Energy`, is not refused, because a refusal blocks the import. No retailer published such a name in that check, so the dropdowns still group by the exact names.
  - **No geography means no limit.** CDS 1.36.0 says a plan without `geography` is not limited by area, so it imports.
  - **An unreadable distributor is flagged, not refused.** The dropdowns are stricter and leave such a plan out, because they group plans by distributor.
  - **Some Queensland homes are refused too.** Homes around Goondiwindi and Texas are on Essential Energy's network ([Queensland Government](https://www.business.qld.gov.au/running-business/environment/energy-pricing/electricity-prices)). Many Essential Energy plans list those postcodes beside New South Wales ones, and Quokka does not check postcodes. Those households enter their plan by hand.
- **Not doing in Phase 2a:** the market-wide crawl and snapshot, market-wide ranking, rate-limit handling for bulk calls, seasonal TOU support, and the legacy CSV parser (still deferred under ADR-0015).

## Alternatives considered

- **Approach A (market-wide crawl) first.** Bigger build: a scheduled job, a crawl of each retailer, snapshot publishing, and rate-limit handling. It also answers a different question ("what is the best plan out there?"), which is only worth asking once single-plan import and the comparison engine are proven. Rejected for now (PRD §9.4).
- **Build a proxy from the start.** Adds infrastructure that is not needed: #69 showed that browser calls work. Rejected.
- **Save imported plans automatically.** Faster, but the user would act on numbers they never saw, and unsupported features could slip through unnoticed. Rejected (PRD §9.2).
