# ADR 0011: Many registers may map to one usage category; their kWh are summed

- **Status:** Accepted
- **Date:** 2026-07-16
- **Deciders:** Matt Cordell; grilling session

## Context

**Register Mapping** (§6) assigns each **Register** to a **Usage Category** (General/Controlled Load/Generation/Ignore, [ADR-0019](0019-one-controlled-load.md)). Some meters split one logical load across multiple registers (e.g. two-phase supply with two General elements), so a one-to-one constraint would be wrong.

## Decision

A category may receive **multiple registers**; their interval values are **summed** per interval before pricing. `Ignore` absorbs any register the user does not want counted. A category may also receive zero registers (e.g. no controlled load — see [ADR-0002](0002-controlled-load-charges-require-circuit.md)).

## Consequences

- Controlled Load is the one category where the number of registers also matters: each is a circuit with its own supply charge ([ADR-0019](0019-one-controlled-load.md)).
- Handles multi-phase / multi-element meters correctly.
- Summing happens at the interval level, so **TOU** band assignment ([ADR-0001](0001-tou-band-boundary-model.md)) still operates on a single combined series per category.
- Registers summed into one category must share compatible **Interval Length** and **UOM**; a mismatch is a validation error worth surfacing at mapping time.

## Alternatives considered

- **Exactly one register per category.** Simpler validation but breaks split-load meters. Rejected.
