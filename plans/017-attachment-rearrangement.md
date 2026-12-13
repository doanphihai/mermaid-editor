# Plan 017 — Attachment-point rearrangement to minimise crossed connectors

User request: *"Minimize number of crossed connectors, by rearrange the connection
points before making any connectors to an entity. Check `notes\big-er-core.svg` to
see how it arranges the entities to have minimum crossed connections."*

## Baseline (measured)

- **Current render** (`tools/elk-full.svg`): 19 relationship lines, **14 true
  crossings** across 13 pairs, all hidden under 13 hop arcs (`cross-count.mjs`).
- **Miro reference** (`notes\big-er-core.svg`): 15 unique connectors (the SVG body
  is duplicated background+foreground; deduped), **9 true crossings**
  (`core-cross6.mjs`, frame transforms applied).

The reference reaches fewer crossings by *placing entities* so connectors run in
long vertical/horizontal corridors. Our entity positions are fixed by ELK +
`alignEntities` + `separateBoxes`, so the lever we control is the **attachment
points**: which edge of each entity a connector lands on, and where along that
edge.

## Root cause

`attachSide` is purely rank-based: same rank → left/right at the other centre y;
different ranks → bottom/top at the other centre x. `distributeOffsets` then fans a
side's connectors ordered by that cross coordinate. Crossings therefore come from
**side choice** (two connectors forced onto edges that make them cross a shared
corridor) and **fan order**. The router (`astarRoute` + `refineRoutes`) only avoids
*boxes* hard and *edges* soft — it cannot move an attachment to a different edge.

## Change — `rearrangeSides` pre-pass

A coordinate-descent search over each endpoint's **side**, run in
`routeRelationships` *before* the fan-out pass, so the fan and router consume the
chosen sides unchanged.

- **Proxy polyline** per relationship: box-edge midpoint → perpendicular stub →
  single elbow (`routeEdges`) → stub → other midpoint. Cheap (4–5 points), no A*.
- **Cost** = `CROSS_PEN·crossings` + `TURN_PENALTY·bends` + `0.01·length` +
  `PAR_PEN·parallelPen` + `SIDE_FLIP_PEN` per endpoint that deviates from its
  rank-based default (keeps the ELK rank layout as the strong prior).
- **Search**: start from `attachSide`; repeatedly, for every endpoint try all four
  sides, keep the single best improving move; stop when a pass improves nothing or
  after `ARRANGE_PASSES` passes. Deterministic, O(passes·R·8·cost).
- The chosen sides replace `attachSide`'s output; fan ordering, stubs, A*, hop arcs
  and label repositioning are untouched.

New constant: **`SIDE_FLIP_PEN = 40`**, **`ARRANGE_PASSES = 6`**.

## Verification

- `cross-count.mjs` on a fresh headless render → crossings must drop below 14.
- `gap-all.mjs`, `geom-check.mjs`, `verify-overlap.mjs` stay green (attachment
  changes must not break the gap/standoff/overlap rules).
- `vitest` → new unit tests for `rearrangeSides` (flip accepted when it removes a
  crossing; no flip when it adds one) plus the existing suite green.
- `tsc --noEmit`, `vite build` clean.