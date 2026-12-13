# Plan 027 — Target-endpoint side preference (directional rule)

## Problem

Connector `id_entity-Person_BusinessEntity-3_entity-Person_Person-24_26` runs
left→right (source `Person_BusinessEntity` at translate 5869,270; target
`Person_Person` at translate 6231,709) but attaches to `Person_Person`'s **right**
edge (x = 6398.446). The **left** edge (x = 5991.93) is far shorter and faces the
source. The side search (`rearrangeSides` → rip-up → `xminSweep`) only minimises
crossings / length / bends, so it can land on the non-facing side whenever that
happens to remove a crossing.

## Rule (user)

For a connector's **TARGET** endpoint only (the source keeps its rank side):

- link runs **left→right** (source centre x < target centre x): prefer sides in
  the order **top, left, right, bottom**.
- link runs **right→left** (source centre x > target centre x): prefer sides in
  the order **top, right, left, bottom**.

The facing side (left for left→right, right for right→left) beats the far side and
bottom; top is always the most preferred.

## Decision

Implement the rule as a **preference penalty** on the target endpoint, not a hard
constraint, so crossings (P0) can still override it:

1. `targetSideOrder(ba, bb)` returns the ordered preference list for the link
   direction; `targetSideRank(side, ba, bb)` is the 0-based rank (0 = best).
2. `SIDE_PREF_PEN = 60` per rank step. Scaled so the facing side beats the far
   side and bottom (a target-below link's rank default `bottom` is rank 3, so
   flipping to `top`/`left` pays 120–180), while `top` (rank 0) only wins when it
   does not add bends/length the penalty cannot cover.
3. Fold the penalty into the three side searches:
   - `arrangeCost` (drives `rearrangeSides`): add
     `SIDE_PREF_PEN * targetSideRank(targetSide)` for the target endpoint.
   - side rip-up: compare `routeCost + SIDE_PREF_PEN * rank` (target only) so a
     flip to a more-preferred side is accepted on a smaller routeCost win.
   - `xminSweep`: keep "crossings strictly decrease" as the primary test, but
     break ties on `routeCost + SIDE_PREF_PEN * rank` instead of raw routeCost.

## Implementation

- `src/lib/er-shapes.ts`:
  - const `SIDE_PREF_PEN = 60` next to `SIDE_FLIP_PEN`.
  - exported `targetSideOrder`, `targetSideRank`.
  - `arrangeCost`: target-endpoint preference term.
  - rip-up loop + `xminSweep`: effective-cost comparison (target only).
- `src/lib/er-shapes.test.ts`: unit tests for `targetSideOrder`/`targetSideRank`,
  an `arrangeCost` preference comparison, and a `rearrangeSides` flip test
  (target-below link flips its bottom default to the preferred top).
- `doc/rendering-rules.md`: record the rule.

## Verify

- `tsc --noEmit` clean; full vitest suite green.
- Headless huge-sample re-render; probe edge
  `…BusinessEntity-3_entity-Person_Person-24_26` now attaches to `Person_Person`'s
  left (or top) side, not right.
- Quality scan: crossings / sub-floor parallel runs must not regress badly.
- Commit.