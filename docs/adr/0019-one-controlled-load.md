# ADR 0019: One controlled load, priced on the regular tariff when a plan does not offer it

- **Status:** Accepted (amended 2026-12-29)
- **Date:** 2026-12-29
- **Deciders:** Matt Cordell

## Amendment (2026-12-29): feed-in hours with no published rate (#95)

The CDR import now checks that a time-varying feed-in covers every hour of the week. **An hour with
no published rate counts as 0 c.** The lowest rate is then 0, so the import fills in 0 and says which
days and times have no rate.

- **Unreadable hours also give 0.** Missing or unknown days, or a time Quokka cannot read, give 0,
  and the note says so. This applies even when the windows Quokka can read cover the whole week. A
  gap could then be ruled out, but the rule stays simple: Quokka does not fill in a rate from times
  it has only partly read.
- **A missing time is not unreadable.** The Consumer Data Standards make both feed-in times optional:
  an absent start means the start of the day, and an absent end means the end of it. Usage rates
  require both.
- **A single tariff covers every hour.** A time-varying tariff beside one needs no check, even if
  its times cannot be read.
- **Overlapping windows are normal.** Capped and uncapped steps share hours.
- **The check uses a one-minute grid.** A feed-in time need not fall on the half hour. Inclusive ends
  are still recognised as for usage rates, on the 30-minute grid.

In a sample of 21 Energex plans with time-varying retailer feed-in, the 4 with uncovered hours also
listed a 0 c rate, so no imported rate changes for them.

## Amendment (2026-12-29): which feed-in steps share hours (#103)

Steps of a time-varying feed-in are gathered when they **cover the same hours of the week**, however
those hours are written. Matching the published text left a capped step alone when its partner wrote
the same hours another way, and the import then filled in 0.

- **The hours must match exactly.** A capped step inside a wider uncapped window is still alone.
- **Inclusive ends are recognised only on the half hour,** as elsewhere. An end of `20:44` and an
  end of `20:45` therefore differ, and steps that differ only in this are not gathered.
- **Unreadable hours gather with nothing,** even when two steps write them the same way. A capped
  step with unreadable hours therefore leaves the rate at 0, even beside a single tariff, and the
  import gives the unread times as the reason. It does the same when the uncapped step of a
  time-varying feed-in is the unread one.
- **Public holidays are ignored,** as in the check for hours with no rate. A step for public
  holidays only is gathered with other such steps at the same times of day.

## Context

Quokka had two controlled load categories, CL1 and CL2, with two sets of plan fields and bill lines.
Retailers price them as one thing. In a sample of residential Energex plans, the two prices differed
by 0 to about 0.4 c/kWh including GST, and both daily supply charges were $0 ([#77 plan
comment](https://github.com/MattCordell/Quokka/issues/77#issuecomment-8167622786)). The CDR import
already wrote one value to both fields (#77).

CL1 and CL2 are still separate network tariffs, so a household can have both circuits.

Two related problems came out of #77. A plan with no controlled load priced that usage as free, which
made it look cheaper than it is. A plan with several feed-in rates imported 0.

## Decision

**One category.** The Usage Category is Controlled Load. A Plan has one controlled load usage rate
and one daily supply charge, and a Bill has one controlled load line.

**Circuits.** Each register mapped to Controlled Load is one circuit, identified by its register ID.
Only registers with data in the period are counted, but never fewer than one: a gap in the data does
not remove the supply charge of a mapped circuit. The kWh of all circuits are summed and priced at
the one rate. The daily supply charge is billed **once per circuit**: `charge x days x circuits`. The
Bill shows the count when it is more than one.
Manual bill entry has a "number of controlled load circuits" input (a whole number, default 1).

**A $0 usage rate means "not offered".** That usage is billed on the regular tariff: the general rate
on a flat plan, or the time-of-use band for when the power was used. No controlled load supply charge
applies, even if one is entered. A $0 **supply charge** with a non-zero rate is normal, and the usage
is priced at the controlled load rate. The cost stays on the controlled load line, marked as priced on
the regular tariff, and counts as usage for discounts ([ADR-0007](0007-discount-guaranteed-vs-conditional.md)).

**Never understate a time-of-use bill.** A TOU plan that needs the controlled load weekly profile is
left out of the Comparison, with the reason, when that profile is unusable: an interval length that
does not divide 30 minutes, or in Annual mode a day of the week with no controlled load data.

**Old data.** Saved plans, Register Mappings and plan files with CL1 and CL2 are migrated, not
dropped. Where the two values differ, the higher rate and, separately, the higher supply charge are
kept. A value that is not a number leaves the plan invalid, as before, and never becomes 0. Storage
and plan-file import share one plan migration function. The storage version is 2 and reads version 1.
The export version is 2 and imports versions 1 and 2.

The plan library moves to a new storage key, and the version 1 key is read only until the new one
exists. A tab still running the old build reads version 2 data as empty, so saving from it would
otherwise replace the whole library.

**Several feed-in rates.** When a plan publishes more than one retailer feed-in rate (stepped or
time-varying), the CDR import fills in the lowest, which may be 0, and lists every rate for review.
The rate stays 0 when the lowest cannot be known:

- any retailer rate is unreadable or not priced per kWh, or
- every step of a price has a volume cap, so units above the cap have no published price.

A stepped feed-in is published as one tariff per step, so steps are gathered across tariffs: all the
single tariffs, or the time-varying ones that cover the same hours. Government tariffs stay excluded.

## Consequences

- **Two registers on one old category** now pay two supply charges. A household with two registers
  both mapped to CL1 paid one before.
- **A split or replaced meter counts twice.** A circuit split over two registers, or a meter replaced
  under a new register ID inside the period, is charged once per register. The count on the Bill is
  the clue.
- **Coverage gaps can be hidden.** Missing days are counted per category. A gap in one circuit no
  longer shows if the other has data that day, and Annual can then under-project it. Two General
  registers already behave this way.
- **A new interval-length warning** appears if a former CL1 and CL2 have different interval lengths.
  The kWh total is still right.
- **The upgrade is one-way.** An older build cannot read version 2 data. It still sees the version 1
  plan library, and changes made to that after the upgrade do not reach this build. A Register Mapping
  keeps its key, so an old tab can overwrite one; the user maps the registers again.
- **A saved plan is not told apart.** Quokka does not say on screen that a saved plan's two values
  were reduced to one. A plan-file import does say so.
- **A publishing slip can zero the rate.** A feed-in whose times leave even one minute uncovered
  imports as 0, although the retailer probably pays for it. The note names the minute and lists every
  published rate, so the user can enter the right one. An inclusive end off the half hour, such as
  `17:44`, is not recognised as inclusive, so it leaves such a minute uncovered.
- **The feed-in credit can be understated** for a household whose export mostly earns a higher step or
  time window.
- This ADR replaces the CL1 and CL2 wording in ADR-0002, 0006, 0007, 0011, 0017 and 0018.

## Alternatives considered

- **Keep CL1 and CL2.** Two sets of fields for one price, and every screen shows both.
- **Bill the supply charge once, whatever the circuit count.** Retailers charge per controlled load
  tariff, so this would understate a two-circuit household.
- **Let the user enter the circuit count for interval data.** The Register Mapping already says which
  registers are controlled load. Deferred unless split meters turn out to be common.
- **Keep $0 as free.** A plan without controlled load would rank ahead of plans that price it.
- **Feed-in: keep 0.** It never overstates the credit, but it affected 18 of 179 sampled plans, all
  with non-zero published rates.
- **Feed-in: use an average or the first step.** Either can overstate the credit.
