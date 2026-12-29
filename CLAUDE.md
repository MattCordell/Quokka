# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## What this is

Quokka is a static, client-side tool for comparing QLD electricity retail plans against a
household's own NEM12 interval usage data. Svelte 5 + TypeScript + Vite, zero backend,
deployed to GitHub Pages on every merge to `main`. The repo is public, so real usage data
(NMIs, meter serials, interval readings) must never be committed — see Data & privacy below.

The V1 feature set is built on top of the up-front design work (PRD, ADRs, glossary,
fixtures):

- `src/lib/` holds the framework-agnostic logic: `nem12/` (parser), `mapping/` (Register
  Mapping), `calc/` (billing engine, flat and TOU tariffs, discounts, billing periods,
  calibration, golden test), `compare/` (plan ranking), `plan/` (plan types, Band Coverage,
  JSON import/export), `usage/` (usage shape), and `storage/` (local-storage persistence).
- `src/screens/` holds the Svelte screens (Usage, Plans, Calibration, Compare), and
  `src/components/` the charts and badges they use.

## Commands

```
npm install
npm run dev            # dev server, served under /Quokka/ base path
npm run check           # svelte-check + tsc, no emit
npm run lint            # eslint
npm run format:check     # prettier --check (use npm run format to write)
npm run test             # vitest run
npm run build            # production build to dist/
npm run preview          # serve production build — open http://localhost:4173/Quokka/
```

Run a single test file: `npx vitest run src/path/to/file.test.ts`.

On Windows, open the repo with an uppercase drive letter (`C:\Repos\Quokka`). From a
lowercase `c:\` path, every Vitest suite fails with "Cannot read properties of undefined
(reading 'config')" even though the tests are fine.

CI (`.github/workflows/ci.yml`) runs check, lint, format:check, and test on every push/PR,
then builds and deploys `dist/` to Pages on merge to `main`. All four checks must pass
before requesting review.

## Architecture

### Domain model first

The entire app computes one thing: given a **Household**'s real **Interval** usage and a
**Plan**'s **Tariff**, produce the **Bill** that plan would have charged. Read
[docs/glossary.md](docs/glossary.md) before touching calc logic — it defines Plan, Tariff,
TOU Band, Register, Usage Category, Billing Period, and how they relate. Get the vocabulary
wrong and the code will encode the wrong model.

### ADRs are binding, not advisory

[docs/adr/](docs/adr/) contains accepted decisions the implementation must honour — not
suggestions. Before implementing anything touching parsing, tariff calculation, or billing
periods, check whether an ADR already settles the question:

- **0001** TOU band boundaries are half-open `[start, end)`, aligned to register interval length
- **0002** Controlled-load charges apply only if the household has that CL circuit mapped
- **0003** Sum interval values as-is (null = 0); warn on non-actual reads in a period
- **0004** Round only the final bill total; negative (net-credit) totals are allowed
- **0005** Days-in-period = calendar days inclusive of both endpoints
- **0006** Annual extrapolation scales per-band kWh + day-count; flags seasonal bias
- **0007** Discounts model guaranteed vs conditional, producing two bill totals
- **0008** Usage persisted in local storage, keyed by NMI
- **0009** "Last quarter" = most recent 3 full calendar months, partial trailing month dropped
- **0010** Multi-NMI file prompts selection; properties are never merged
- **0011** Many registers may map to one Usage Category; kWh summed
- **0012** Accept energy UOMs (Wh/MWh converted to kWh); reject power units
- **0013** Stack is TS + Vite + Svelte; calc engine must be a framework-agnostic `.ts` module
- **0014** Charting via LayerChart (Svelte-native), bundled locally, not CDN
- **0015** V1 walking skeleton: NEM12 import -> Register Mapping -> flat-rate Plan -> Bill total. Legacy CSV parser and all CDR API integration are deferred post-V1.
- **0016** NEM12 interval labelling: `values[0]` is the slot starting at midnight, `[00:00, 00:00 + interval)`
- **0017** Plan export writes a versioned envelope; import also accepts a bare Plan or `Plan[]`, and handles id/name conflicts
- **0018** Phase 2a = on-demand single-plan import from the CDR API; imported plans are
  ordinary Plans, reviewed before save; browser calls the CDR API directly (no proxy, #69); CDR
  `planId` = EME link `id` + `@EME`
- **0019** One Controlled Load category; supply charge per mapped register; a $0 rate prices that
  usage on the regular tariff; import takes the lowest feed-in rate

If implementation reveals an ADR should change, raise a new ADR or amend the existing one
(status `Superseded`) — don't silently diverge.

### Calc engine isolation

The calc engine (billing math, tariff application) must stay a standalone, framework-agnostic
TypeScript module with no Svelte imports, so it's unit-testable in isolation (ADR-0013). Any
change touching it must keep the **golden calibration test** passing —
[fixtures/expected/golden-bills.json](fixtures/expected/golden-bills.json) is the acceptance
gate for the whole calc engine (ADR-0015), not just whichever ticket touches it.

### UI styling

UI work uses the design tokens and shared classes in [src/app.css](src/app.css), never hard-coded
colours, so light and dark themes stay in step.

### Fixtures are the test oracle

[fixtures/](fixtures/) holds synthetic NEM12/plan/mapping data with hand-computed expected
bills — see [fixtures/README.md](fixtures/README.md) for what each file exercises and why the
golden numbers are what they are. Regenerate CSVs via `node fixtures/generate-fixtures.mjs`
(deterministic, no clock/randomness — reruns are byte-identical). Never copy real NEM12/CSV
data or the Origin PDFs into `fixtures/`; add new synthetic fixtures instead if a ticket needs
new test data.

### Vite base path

The app is built with `base: '/Quokka/'` (vite.config.ts) to match its GitHub Pages URL. The
dev server redirects bare `/` there automatically; `npm run preview` requires opening
`http://localhost:4173/Quokka/` explicitly.

## Data & privacy (this repo is public)

- Never commit anything under `Example Files/` or `docs/*.pdf`, or any real NMI, meter
  serial, or usage figures — they're git-ignored. New test data belongs in `fixtures/` as
  synthetic data, not real exports.
- Before pushing, skim `git status`/`git diff` for anything that looks like it came from real
  data, even if the filename looks innocuous.

## Workflow (see CONTRIBUTING.md for full detail)

- Every change starts from a tracking issue; one branch per issue (`issue-<number>-<slug>`);
  never commit directly to `main`.
- Conventional commit messages with a body explaining _why_.
- PRs stay scoped to one issue (tickets are cut as vertical slices) and must pass CI.
- Run `/code-review` over the diff before merge (solo-maintained repo — self-review stands in
  for a second reviewer). Merge bar: no major defects (wrong calc/money math, breaks the
  golden calibration test, violates an accepted ADR, leaks real usage data, breaks CI).
- Update [docs/glossary.md](docs/glossary.md) if a change introduces or renames a domain term.
- For UI-affecting changes, actually run the app and exercise the change before calling it done.
