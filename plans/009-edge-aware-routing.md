# Plan 009 — Better connector routing: rip-up & reroute with edge-aware A*

## Problem (measured on `big`, full-pipeline ELK render)

`connector-metrics.mjs` on `tools/elk-full.svg`:

| metric | value |
|---|---|
| edges | 19 |
| total bends | 120 (6.3 / edge) |
| total length | 19739 px |
| edge–edge crossings | **24** |
| collinear overlap | **1018 px** |
| standoff < 15.5 | 0 |

`probe-cross.mjs` shows the 24 crossings are mostly **at segment endpoints**
(endDist ≈ 0–3 px): one edge's path passes exactly through another edge's
attachment point or corner. Only ~3 crossings are "clean mid-segment" ones that
currently get a hop. So the visual defects are:

1. **Endpoint piercing** — a line runs through another line's endpoint/corner.
2. **Collinear overlap** — parallel edges stacked on the same axis (1018 px).
3. **Un-hopped crossings** — the rest render as plain X intersections.

Root cause: `astarRoute` only avoids **boxes**. It has no awareness of the other
already-routed edges, so it happily routes through them.

## Decision

Adopt **rip-up & reroute with edge-aware A*** (classic VLSI global-routing
improvement loop), kept inside the existing pure string-in/string-out
`er-shapes.ts` architecture:

1. **Edge-aware A\*.** `astarRoute` gains an optional `obstacles: Pt[][]`
   (the polylines of the other edges). Penalties are evaluated **geometrically
   per step**, not by expanding the grid, so the grid stays small and the linear
   -scan open list stays fast:
   - proper segment crossing with an obstacle → `CROSS_PEN`
   - collinear overlap with an obstacle → `OVERLAP_PEN · overlapLen`
   - step midpoint within `EDGE_CLEAR` of an obstacle → `NEAR_PEN · stepLen`
   Boxes remain **hard** obstacles (standoff preserved); edges are **soft**.
2. **Rip-up & reroute.** After the initial per-edge routing, run up to
   `REFINE_PASSES` (6) passes. For each edge, rip up its polyline and re-route
   it against the *current* polylines of all other edges. Accept the new route
   only if its full-polyline `routeCost` improves. Stop early when a pass yields
   no improvement (converges well before the cap: 6 passes measure identical to
   3).
3. `routeCost(P, obs) = length + TURN_PENALTY·bends + CROSS_PEN·crossings +
   END_ON_PEN·endpointPiercings + OVERLAP_PEN·overlapPx`. Endpoint piercings =
   an obstacle endpoint lying within 2 px of a segment of P (the actionable
   case, since P's own endpoints are fixed stub tips).

Everything downstream (stub clamping, corridor escape, hops, label reposition,
marker scaling) is unchanged; refinement happens after `polys` is built and
before hops are computed, so remaining genuine crossings still get hops.

## Constants

```
EDGE_CLEAR   = 6     // soft clearance band around another edge
CROSS_PEN    = 300   // a crossing is visually worse than a detour
END_ON_PEN   = 150   // running through another edge's endpoint
OVERLAP_PEN  = 0.8   // per px of collinear overlap
NEAR_PEN     = 0.15  // per px inside the clearance band
REFINE_PASSES = 6    // rip-up & reroute cap (converges early; 6 == 3 measured)
```

`END_ON_PEN = 400` was tried and produced identical metrics to 150, so it was
reverted. `OVERLAP_PEN = 2` was also tried: it did **not** remove the residual
26px near-collinear overlap (it is structurally forced, not a cheap fix) and it
cost bends 132→144, length +800, hops 1→2 — reverted to 0.8.

## Regression fix: corners inside the marker zone

The first version of edge-aware routing regressed the corner-in-marker-zone
fix: `simplifyPoly` can drop the first stub waypoint `s2` when it is collinear,
so A* was free to step *back* toward the box from a stub tip, putting the first
elbow ~10px from the endpoint (inside the crow's-foot marker zone).

Fix: `astarRoute` gains a `keepOut: { c: Pt; r: number }[]` parameter — one disk
per attachment endpoint. No A* step may land strictly inside a disk
(`hypot < r - GRID_EPS` skips the cell). The call site passes disks of radius
`ko = min(stub, END_STUB - 4)` centred on each endpoint `s`/`e`, so the keep-out
just clears the marker zone (geom-check flags corners within 12px of an
endpoint) without over-constraining the router near the attachment. Stub tips
sit exactly on the disk boundary and stay reachable.

## Results (measured on `big`, full-pipeline ELK render)

| metric | before | after |
|---|---|---|
| edge–edge crossings | 24 | **12** |
| collinear overlap | 1018 px | **0** |
| total bends | 120 | 132 |
| total length | 19739 | 19717 |
| hops | 3 | 1 |
| standoff violations | 0 | 0 |
| corner conflicts (<12px) | 0 | 0 (min 13.5px) |
| plume_site nearest | 121 px | 121 px |

The remaining 12 crossings are mostly endpoint-adjacent (endDist ~1.5–8px on one
side) near fixed attachment stubs — removing them costs more than the penalty
allows. `verify-overlap.mjs` shows the same pad=2 endpoint-touch class as before
(44 artifacts, no new real overlaps).

## Expected effect

- Crossings 24 → single digits (endpoint piercings eliminated first).
- Collinear overlap 1018 px → near zero.
- Bends/length: neutral-to-better (TURN_PENALTY + length still in the cost).
- Standoff: unchanged (boxes still hard).

## Verification

- `connector-metrics.mjs` on the re-rendered `elk-full.svg`: crossings ↓,
  overlap ↓, standoff still 0.
- `geom-check.mjs`: 0 standoff violations, 0 corner conflicts.
- `verify-overlap.mjs`: same pad=2 endpoint-touch class, no new real overlaps.
- `tsc --noEmit` clean; `vitest` 42/42 green.
- Visual spot-check of the rendered SVG (hop count should rise as crossings
  become clean mid-segment ones).

## Rollout

Implement in `src/lib/er-shapes.ts` (`astarRoute` + a new `refineRoutes` +
`routeCost`), rebuild the harness bundle, re-run the headless render, verify,
commit.