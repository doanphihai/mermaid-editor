# 006 — ER connector distribution + line jumps

## Problem

On `big.mmd` (13 entities, 19 relationships) mermaid's ER output stacks every
connector on an entity side at the **edge midpoint**, and connectors that cross
do nothing to show it. Concretely:

- `flight_chunk` bottom edge: 6 connectors all leave from `M733 343` (rel 1,3,5,7,12,15).
- `flight_line` bottom edge: 4 connectors all leave from `M853 186.75` (rel 0,2,4,11).
- `deliverable` top: 3 arrive at `L1343 143`; bottom: 3 leave from `M1343 293`.
- `plume`, `pp_chunk_view`, `chunk_site`, `plume_site`, `deliverable_chunk`,
  `deliverable_plume` each have 2 connectors stacked at one edge midpoint.
- Many connectors cross (e.g. rel 1 sweeps up across rel 2/4) with no visual cue.

Result: a tangle of overlapping segments at a few points, hard to trace.

## Goal

1. **Distribute** multiple connectors on the same entity side across different
   points along that side (not all at the midpoint), ordered so the fan looks
   tidy and crossings are minimised.
2. **Line jumps**: where two connectors cross, draw a small semicircular "hop"
   (bridge) on one of them so the crossing reads clearly.

## Design

Both live in `src/lib/er-shapes.ts` (pure string-in/string-out, unit-tested),
inside the existing `applyErShapeFixes` pass. `attachEdgesAtMidpoints` is
replaced by `routeRelationships`, which does:

1. Build the entity `GBox` map (unchanged).
2. For every `relationshipLine`, parse both endpoint entity keys and decide the
   attachment **side** of each box:
   - different ranks (`!sameRank`) → vertical: `bottom`/`top`;
   - same rank → horizontal: `right`/`left`.
   (`attachSide` is the single source of truth; it also returns a *cross*
   coordinate — the other box's centre x for vertical, centre y for horizontal —
   used to order the fan.)
3. Group endpoints by `(entityKey, side)`. Within a group, sort by the cross
   coordinate and spread the endpoints along the side with
   `distributeOffsets(n, sideLen)`:
   - `n == 1` → midpoint (unchanged behaviour, so single-connector sides are
     identical to before);
   - `n > 1` → evenly spaced between a corner inset and the far inset, where
     `inset = min(sideLen * SIDE_INSET_FRACTION, sideLen/2 - CORNER_RADIUS - 2)`
     so points never sit on a rounded corner.
4. Compute each relationship's start/end points with `sidePoint(box, side, off)`
   and route with the existing `routeEdges` (elbow direction still follows the
   attachment direction).
5. **Crossings**: for every pair of relationship polylines, find proper
   segment–segment intersections (`segIntersect`). At each crossing the
   higher-index relationship (later in document order) gets a **hop**; earlier
   lines stay continuous. Intersections within `HOP_RADIUS + CORNER_RADIUS + 2`
   of a segment end are skipped (no hops on top of boxes/crow's-feet).
6. Emit each path with `buildPath(pts, hops, r)`, which walks the polyline,
   inserts a semicircular `A`-arc at each hop (splitting the segment into
   `L P1  A…  P2`), and rounds every interior corner exactly as
   `roundedPolyline` did (so single-connector, hop-free output is byte-for-byte
   unchanged — existing tests still pass).

### Hop geometry

At a hop on segment direction `u`, the arc runs from `P - u*r` to `P + u*r`
(`r = HOP_RADIUS`). The bulge normal `n` is `u` rotated −90°, flipped to point
"up" (negative y), or right for vertical lines; the SVG `sweep` flag is chosen
from `cross(u, n)` so the arc bulges toward `n`. Verified: a rightward line hops
upward, a downward line hops rightward.

## Constants

- `HOP_RADIUS = 6` — matches the elbow/corner radius so hops read as part of the
  same line language.
- `SIDE_INSET_FRACTION = 0.15` — corner margin for the fan.

## Tests (src/lib/er-shapes.test.ts)

- Two connectors on one side of an entity land at **different** points (not the
  midpoint), ordered by the other endpoint's coordinate.
- A single connector still lands at the midpoint (no regression).
- A crossing pair produces an `A`-arc hop on the higher-index line and leaves the
  lower-index line untouched.
- Hop-free output is unchanged (existing midpoint/elbow/viewBox tests).

## Verification

- `npx vitest run` (all er-shapes tests + rest).
- `node tools/er-render.mjs big.mmd` → inspect: fans spread, hops present.
- `cargo test --lib`, `npm run build`.
- Live CDP check on the running app with `big.mmd` open.

## Arrowhead decision (markers vs LineHead symbols)

The reference (`notes/big-er-rendered.svg`) draws cardinality glyphs as `<use>`
references to `<defs>` LineHead symbols (`LineHeadERDOnlyOne2`,
`LineHeadERDManySmall2`, `LineHeadERDZero2`, `LineHeadERDOneSmall2`), stroked
`#333333` at width 2 with round caps/joins. mermaid instead emits `<marker>`
elements (`er-onlyOne`, `er-zeroOrMore`, …) whose glyphs are visually
equivalent line-art.

Decision: keep mermaid's `<marker>` glyphs (no glyph surgery) and restyle them
via ER_CSS:

- `.erDiagram .marker { stroke-width: 2 !important; }` — mermaid's own rule is
  `#mmd-N .marker { stroke-width:1 }`; the per-diagram id (specificity 1,1,0)
  beats a static selector and changes per render, so `!important` is required.
  The markers live inside `svg.erDiagram > defs`, so the `.erDiagram` scope
  reaches them, and stroke-width/caps inherit from `.marker` to its inner path.
- `.erDiagram .marker path { stroke-linecap: round; stroke-linejoin: round; }`
  to match the reference's round-capped LineHead strokes.

The same `!important` rationale applies to the `.relationshipLine`
stroke-width: 2px rule added in this plan.

## Verification results (final)

- `npx vitest run`: 25/25 pass (13 er-shapes incl. distribution/hop
  regressions).
- `cargo test --lib`: 7/7 pass.
- `npm run build`: ✓ built in 8.24s.
- Headless `node tools/er-render.mjs big.mmd`: 19 relationship paths, 13
  entity nodes, 16 hop arcs — topology matches `big.mmd`.
- Live CDP on `big`: 19 relationship lines, line stroke-width 2px, marker
  stroke-width 2px, round caps/joins, 14 hop arcs visible.
- Committed as `3be195e`.