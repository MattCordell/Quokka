# ADR 0018: Phase 2a is on-demand single-plan import from the CDR API; hosting pending the CORS test

- **Status:** Proposed
- **Date:** 2026-12-08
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

Risk 9 decides whether Phase 2a stays fully static ([ADR-0013](0013-tech-stack.md)) or needs a small proxy. It is being tested in #69.

## Decision

**Scope.** Phase 2a is on-demand single-plan import (PRD §9.2). Phase 2b, the scheduled market-wide refresh and "best plan for me" (§9.1), stays deferred.

**Walking skeleton (first end-to-end slice):** paste an Energy Made Easy link → extract the plan `id` from the URL → find the retailer's base URI from a committed lookup table, using the plan ID's brand prefix → call Get Generic Plan Detail → map the response to a Quokka **Plan** (flat or TOU) → show it for review → save it to the existing plan library.

The skeleton rests on two assumptions that #69 must check against real plans before any ticket depends on them:

- **The EME link's `id` is the CDR `planId`.** If not, the link path needs another way to find the plan, and the dropdowns (below) become the first slice instead.
- **The plan ID's prefix identifies the retailer.** PRD §9.2 only says IDs "appear to be" prefixed with a brand code. If the prefix is unreliable, the fallback picker (layer 1) is the normal path, not a fallback.

**Layer onto the skeleton, in roughly this order:**

1. A retailer picker as a fallback when the brand-prefix lookup fails. It lists retailers from the committed base-URI table, so it needs no extra API call and doesn't wait on layer 2. Without it, a failed lookup is a dead end.
2. Retailer and plan dropdowns: pick a retailer, list its plans with Get Generic Plans, then fetch the chosen plan's detail.
3. Clearer flags for plan features Quokka can't represent.

**Rules every Phase 2a ticket must follow:**

- **Imported plans are ordinary Plans.** The calc engine gets no new path, and the golden calibration test does not change. The CDR-to-Plan mapper is a framework-agnostic TypeScript module (for example `src/lib/cdr/`), unit-tested against synthetic CDR JSON fixtures in `fixtures/` (ADR-0013 isolation rule).
- **Same validation as other plans.** Imported TOU plans must pass Band Coverage ([ADR-0001](0001-tou-band-boundary-model.md)), as manual and JSON-imported plans do ([ADR-0017](0017-plan-export-format-and-import-conflicts.md)).
- **Never auto-save.** The user reviews every imported plan before it is saved (PRD §9.2).
- **GST is adjusted field by field.** The GST treatment of each CDR field is taken from the Consumer Data Standards current at the time of the work, and kept in a mapping table in the code. Do not rely on the PRD for it (risk 8).
- **Flag what can't be represented.** Seasonal `tariffPeriod`s, stepped or banded rates, demand charges, and similar structures are shown to the user as "not imported, check the retailer's plan documents". They are never silently dropped (PRD §9.3).
- **Retailer base URIs** live in a small committed JSON file, refreshed by hand. Phase 2a adds no scheduled job.
- **Privacy:** the app sends only plan IDs and retailer queries to public, unauthenticated CDR endpoints. No household usage data leaves the browser. If a proxy is needed (see Hosting), those requests and the user's IP address also pass through it. The proxy must then be stateless: it forwards requests only, and stores and logs nothing beyond what the hosting platform logs by default. Those defaults must be documented when the proxy is added.

**Hosting: open until #69 reports.**

Each retailer hosts its own CDR base URI, so CORS support can differ from one retailer to the next. To settle the question, #69 must:

- test several QLD retailers, not just one;
- call from the deployed GitHub Pages origin;
- send the `x-v` version header the standard requires. It is a custom header, so it triggers a CORS preflight. A plain `fetch` without it can pass even when the real call would fail.

Then:

- **All tested retailers allow browser calls:** Phase 2a runs fully client-side, and ADR-0013 is unchanged.
- **Any tested retailer blocks them:** all CDR calls go through one small stateless proxy, for every retailer. One code path is simpler to test, and a retailer's CORS settings can change without notice. This changes ADR-0013's "static files only" position and must be recorded before any ticket depends on the proxy.

This ADR moves to Accepted when #69's result is added here.

## Consequences

- Tickets have a clear dependency order, and each layer can be demonstrated on its own.
- Calculation risk stays isolated: import changes only how a Plan is created, not how a Bill is calculated.
- Only tickets that make network calls wait for #69. The CDR-to-Plan mapper, its synthetic fixtures, and the GST mapping table don't depend on hosting and can start now.
- The GST mapping table becomes a maintained artefact. It must be re-checked when the Consumer Data Standards change.
- **Not doing in Phase 2a:** the market-wide crawl and snapshot, market-wide ranking, rate-limit handling for bulk calls, seasonal TOU support, and the legacy CSV parser (still deferred under ADR-0015).

## Alternatives considered

- **Approach A (market-wide crawl) first.** Bigger build: a scheduled job, a crawl of each retailer, snapshot publishing, and rate-limit handling. It also answers a different question ("what is the best plan out there?"), which is only worth asking once single-plan import and the comparison engine are proven. Rejected for now (PRD §9.4).
- **Build a proxy from the start.** Adds infrastructure that may not be needed. Rejected until #69 shows it is.
- **Save imported plans automatically.** Faster, but the user would act on numbers they never saw, and unsupported features could slip through unnoticed. Rejected (PRD §9.2).
