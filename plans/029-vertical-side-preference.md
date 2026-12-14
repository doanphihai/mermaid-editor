# Plan 029 — Vertical-link side preference (source bottom, target top)

## Problem

In `samples/huge-sample.mermaid`, the connector
`Person_Address ||--o{ Person_BusinessEntityAddress : "AddressID"` (edge i4,
`data-id="id_entity-Person_Address-0_entity-Person_BusinessEntityAddress-4_4"`)
renders wrong on both ends, even though A sits higher than BEA:

- A (Person_Address) box x ∈ [1232.3, 1544.4], y ∈ [3777.6, 4205.1], cy = 3991.4
- BEA (Person_BusinessEntityAddress) box x ∈ [876.0, 1234.5], y ∈ [4394.3, 4650.8], cy = 4522.5
- The connector exits from A's **top** (1304.4, 3777.6), runs up and along A's
  left side (x = 1222.3), and lands on BEA's **right** side midpoint
  (1234.5, 4522.5).

It should start from A's **bottom** and land on BEA's **top**.

## Root cause

The rip-up log (`?sidesdbg`) shows the two flips:

- `RIPUP ACCEPT p0 i4 e1 top->right 1658.3->1427.3` — the target flipped
  top→right: raw savings 231 > one-rank preference penalty 200, so the soft
  preference did not stop it.
- `XMIN ACCEPT p0 i4 e0 bottom->top cross 2->0 cost 1227.3->3752.1` — the source
  flipped bottom→top to save two crossings at +2524.8 raw cost, paying **nothing**:
  the plans/027 preference applies to the target end only (`prefOf` returns 0 for
  `end === 0`), and the `xminAccepts` `worse` gate likewise only covers the target.

The rank-based `attachSide` default was already correct (A above BEA → A bottom,
BEA top); the post-routing passes flipped both ends away from it without paying
for the vertical relation.

## Rule

For a link A → B with A located higher than B (`A.cy < B.cy`):

- the **source** prefers sides bottom, left, right, top in that order;
- the **target** prefers top first (facing side), then left, right, bottom.

A source that is NOT above its target keeps the rank default and pays no source
preference (the rule only covers A above B). Same-rank links are unchanged.

## Fix

`src/lib/er-shapes.ts`:

1. New exported pure helpers next to the plans/027 ones:
   - `sourceSideOrder(fromAbove)` → `["bottom","left","right","top"]` when the
     source is above its target, else `["top","left","right","bottom"]`;
     `sourceSideRank(side, fromAbove)` its 0-based rank.
   - `targetSideOrder(fromLeft, fromAbove = false)` / `targetSideRank(side,
     fromLeft, fromAbove = false)` gain an optional `fromAbove` flag: for a
     vertical link the target order is `["top","left","right","bottom"]`
     (facing top first, flanks, far side) regardless of `fromLeft`. The default
     keeps the plans/027 horizontal behaviour byte-for-byte.
2. Side rip-up and `xminSweep` compute `fromAbove = ba.cy < bb.cy` and extend
   `prefOf`:
   - end 1: `SIDE_PREF_PEN * targetSideRank(side, fromLeft, fromAbove)`;
   - end 0 when `fromAbove`: `SIDE_PREF_PEN * sourceSideRank(side, true)`;
   - otherwise 0 (unchanged).
3. The `xminSweep` `worse` gate extends to the source end: a source-end flip
   away from its vertical preference is gated by the penalty-adjusted cost,
   exactly like the target-end gate (plans/027).

The preference stays a **soft** penalty (`SIDE_PREF_PEN = 200` per rank) applied
where real geometry is available (side rip-up + xminSweep), never in
`arrangeCost` — same design as plans/027.

Effect on i4: the target's top→right flip becomes a two-rank downgrade
(rank 0 → 2, burden 400) and is refused (raw savings 231 < 400); the source's
bottom→top flip becomes a three-rank downgrade (burden 600) gated out by
`xminAccepts` (adj 4352.1 > 1227.3). Both ends stay on their facing sides.

## Verification

- Unit tests (src/lib/er-shapes.test.ts): pin `sourceSideOrder`/`sourceSideRank`
  and the vertical `targetSideOrder`/`targetSideRank`; a full-pipeline fixture
  with a source-above-target link asserts the polyline starts on the source's
  bottom edge and ends on the target's top edge.
- Full suite green; `tsc --noEmit` clean; `vite build` OK.
- Headless re-render of huge-sample (`tools/elk-full-*` recipe): edge i4 exits
  A's bottom and lands on BEA's top; crossings measured before/after.

## Docs

`doc/rendering-rules.md` R4.7 extended with the source-side vertical preference
and the vertical target order; the pipeline-order paragraph notes the gate now
covers source-end flips on vertical links.