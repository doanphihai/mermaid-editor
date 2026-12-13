# Plan 020 — Connector shape fixes: alignment, side rip-up, crossing sweep, parallel floor

## Complaints (from the user, on the plan-019 output)

1. **`chunk_site` ↔ `observable_site` crossing is avoidable.** The two
   connectors crossing there share no forced geometry; the side assignment just
   landed badly.
2. **A weird turn overlaps `chunk_site`'s top side.** `_7`
   (flight_chunk → chunk_site) entered through the top and jogged along it.
3. **`deliverable` → `deliverable_view` should enter the top, not the right.**
   `_17` entered deliverable_view's right side with a Z-jog.

Baseline after plan 019: **13 crossings** (all hop-arced), one sub-floor
parallel run (`_11` vertical at x=1960.044 vs `_15` at x=1903.559 → 56.49 px
< the 60 px floor).

## Design

All changes are in `src/lib/er-shapes.ts`, inside `routeRelationships` (which
re-reads the final grouped boxes, locks sides via `rearrangeSides`, routes with
the A* router, then refines). Four mechanisms, in pipeline order:

### 1. Lone-connector alignment in `fanOffsets` (fixes complaint 3)

`attachSide` stores the **counterpart's cross coordinate** in `cross`, but
`fanOffsets` ignored it for single-connector sides and used
`distributeOffsets(1, …)` = the midpoint, forcing a Z-jog whenever the
partner's centre line differs from the box centre. Now, when a side carries
exactly one connector, the anchor aims at the counterpart's cross coordinate,
clamped into `[cornerFloor, sideLen − cornerFloor]` (cornerFloor =
CORNER_RADIUS + 2 = 10) so it never sits on a rounded corner; an out-of-range
partner falls back to the midpoint. Multi-connector sides keep the
`distributeOffsets` fan unchanged.

Result: `_17` drops straight into deliverable_view's top at x=1430.129 with 0
real corners. Complaint 3 resolved.

### 2. `refineSides` rip-up (fixes complaint 2, crossings 13 → 7)

`rearrangeSides` optimises a **blind proxy** (`arrangeProxy` uses a mid-gap
elbow, no A*), so it can converge to a side assignment the real router then
renders badly. After `refineRoutes`, a rip-up loop (`SIDE_RIPUP_PASSES = 8`)
tries, for each edge and each endpoint, every alternative side (keeping
`cross`): recompute the fan offsets (`fanOffsets`, closure `offs` changed
`const` → `let`), re-route that edge with the **real** A* router against the
other edges' polylines, and accept the flip only when `routeCost` improves.
The real router is the side search; the proxy search is only the seed.

Result: crossings 13 → 7; `_7` enters chunk_site's **right** side at
y=2544.273 (complaint 2 fixed).

### 3. XMIN crossing-minimisation sweep (crossings 7 → 2, fixes complaint 1)

`routeCost` weights length and bends above crossings, so a flip that removes a
crossing but adds length can be rejected by the rip-up. A dedicated sweep
(`XMIN_PASSES = 8`) uses **real geometry** as the acceptance criterion:
`countTrueCrossings(polys)` counts proper segment-segment intersections over
all edge pairs; an endpoint's side flips only when the real crossing count
strictly decreases (ties broken by `routeCost`), re-routing with the real A*
router. The sweep runs **before and after** a final `refineRoutes`.

Result: crossings 7 → 2 (pairs `_5`×`_11` and `_11`×`_15`, both hop-arced).
Complaint 1 resolved: the `_8`×`_10` crossing is gone; `_8` now runs
M848.431 2199.5 → down 2253.5 → left 649.988 → down 2437.398.

### 4. `nudgeParallel` parallel-floor post-pass (par residual → 0)

`parallelPen` is distance-dominated, so a router-chosen elbow landing a few px
short of PARALLEL_MIN survives the rip-up/XMIN sweeps (which only flip sides).
A hard-rect re-route (`parFixSweep`) was tried first and **rejected** by
diagnostics: it removed the violation but raised crossings 2 → 5 and cost
+1670. Replaced by a minimal **segment nudge**: for each sub-floor parallel
pair, move the offending segment of edge `i` just past the floor
(`PARALLEL_MIN − dist + 0.01`, direction away from the partner), keeping the
rest of the polyline intact (adjacent segments merely grow/shrink, staying
axis-aligned). Accept only when the new lane is clear of every box's standoff
zone — **except the segment's own attached boxes**, detected by `onBoxEdge`
(attached boxes use ENDPOINT_CLEAR, not STANDOFF, so the router legitimately
enters their zone at the attachment) — and clear of every other edge's parallel
run. `PAR_FIX_PASSES = 6`; monotone (each nudge removes one violation and is
clear-checked, so it cannot create a new one).

Result: `_11` vertical moved x=1960.044 → 1963.569, giving 60.01 px from
`_15`; par-scan reports **0 violations**; crossings stay 2.

### Extraction for unit tests

The three new mechanisms were extracted from `routeRelationships` closures as
module-level exported pure functions (behaviour-preserving; `routeRelationships`
calls them):

- `countTrueCrossings(polys)` — the XMIN crossing counter.
- `worstParallelGap(A, B)` — the final par report measure (was `parViol`).
- `nudgeParallel(polys, boxes, log)` — the whole parNudge pass incl.
  `onBoxEdge`/`colClear`/`rowClear`/`PAR_FIX_PASSES`. The `PARFIX COLBLOCK`
  diagnostic log is kept (it fires only on rejected nudges and is asserted by a
  test).

## Verification

- Unit tests (`src/lib/er-shapes.test.ts`,
  `describe("plans/020 attachment alignment + parallel floor")`, 9 new tests):
  lone-connector aim (offsets measured from the side start), corner clamp,
  midpoint fallback, multi-connector fan unchanged; `countTrueCrossings`
  (X=1, rail=2, parallel=0); `worstParallelGap` (sub-floor, at-floor=∞,
  no-overlap=∞, horizontal twin); `nudgeParallel` (clear nudge to floor,
  attached-box skip, blocked lane rejected). Suite: 52 tests in this file.
- Headless re-render of `notes/big-er.mermaid` → `tools/elk-full.svg`
  (329711 bytes, identical before/after the extraction): par-scan **0
  violations**, cross-count **2** (both hop-arced), gap-all PASS (216/121),
  geom-check clean (0 corner/standoff violations). `PARFIX NUDGE p0 i11 seg0 x
  1960.04->1963.57 (was 56.49 from j15)` + `PARFIX DONE worst none`.
- `tsc --noEmit`, `vitest run`, `vite build` clean.

## Result

Implemented and verified. Crossings **13 → 7 → 2** (2 hop arcs), all three
complaints resolved:

- complaint 1: `_8`×`_10` crossing gone (XMIN sweep).
- complaint 2: `_7` enters chunk_site's right side at y=2544.273 (refineSides).
- complaint 3: `_17` straight top entry at x=1430.129, 0 corners (fanOffsets
  alignment).

Par residual: **0 violations** (was 1 at 56.49 px). The 2 remaining crossings
(`_5`×`_11`, `_11`×`_15`) are hop-arced and below the Miro reference's 9 on 15
connectors.

Experiments run and rejected during the work: `PAR_PEN` 12 → 20 (crossings
2 → 3, par unchanged); grid-lane option C (crossings 2 → 5); `parFixSweep`
hard-rect re-route (crossings 2 → 5, cost +1670). All reverted.

## Addendum — JetBrains Mono in the harness + parallel-floor slide/partner-fallback

### Font change (extends plan 013 to the headless harness)

The app renders text in JetBrains Mono (`src/main.tsx` loads
`@fontsource/jetbrains-mono/{400,500,700}.css`; `er-theme.ts` / `mermaid.ts`
set `fontFamily`). The harness now loads the same fonts: three `<link>` tags in
`tools/elk-full-page.html` and an explicit `document.fonts.load('14px "JetBrains
Mono"')` await in `tools/elk-full-page.ts` — the font loads lazily with
`font-display: swap`, so `fonts.ready` alone rendered with fallback metrics
(a `font-check.html` probe reports `check:false` with only `fonts.ready`,
`check:true` after the explicit load).

Real font metrics changed the layout and exposed a regression: crossings 2 → 3
and par 0 → 2. Root cause: `_11`'s vertical (x=1808.297) is trapped in a
corridor between `_12` (x=1779.219) and `_15` (x=1854.971), with `_5`
(x=1930.724) and the inflated `deliverable` / `pp_chunk_view` walls around it.

### `nudgeParallel`: slide + mirror + partner fallback, gated by `edgeParClear`

The plain segment nudge could not escape the corridor (both slide directions
were box-capped). `nudgeParallel` gained, in order:

- **Slide** — on `blocked === 2` (another edge's parallel run directly ahead),
  slide monotonically `x = blk + dir*PARALLEL_MIN` up to `SLIDE_STEPS = 8`
  jumps / `SLIDE_REACH = 4*PARALLEL_MIN`.
- **Mirror fallback** — if the `dir` slide is box-capped, retry from the
  segment's current position in `-dir`.
- **Partner fallback** — when both slides of edge `i` fail, slide the partner
  edge `j`'s violating segment instead (`colBlock`/`rowBlock` already exclude
  `self` and skip attached-box zones).
- **Gate `edgeParClear(j)`** — a vertical nudge drags the adjacent horizontal
  runs along with it, which `colBlock` does not validate. A partner move is
  accepted only if the moved edge stays PARALLEL_MIN-clear of every other edge
  over overlapping spans (orientation-normalised on both axes); otherwise the
  move is reverted. This prevented a 0.00 px collinear overlap (`_3`×`_12`) the
  ungated `_12` move introduced. (The revert had to capture the original
  coordinate first: `c`/`d` are references into `polys[j]`, so assigning
  `polys[j][bi][0] = xj` mutates `c[0]` before the revert reads it.)

### Result (post-font, gated)

- `_15` partner-moved x=1854.97 → 1868.31 (60.01 px from `_11`, clear of `_5`
  and the boxes) — **kept**.
- `_12` partner-move **reverted** by the gate (it would drag `_3`'s horizontal
  into a 0.00 px overlap).
- par-scan: **1 violation** (`_11`×`_12` 29.08 px, 10 px overlap). The corridor
  is locked: moving `_11` right to clear `_12` lands 29.09 px from `_15`;
  moving `_12` left to clear `_11` lands 44.8 px from `_3`. No single-segment
  move reaches the floor without creating a new sub-floor pair —
  **corridor-infeasible** for segment nudges; reaching 0 would need cascading
  box/route changes.
- cross-count: **3** (all hop-arced): `_5`×`_11`, `_11`×`_15`, and the new
  `_10`×`_18` (observable_site→plume_site vertical x=379.148 bridged by a hop
  arc on `_18`'s horizontal at y=3673.75). All three are designed bridges, not
  raw overlaps, and below the Miro reference's 9.
- Suite: **113 tests / 9 files** green; `tsc --noEmit`, `vite build` clean.

### `_10`×`_18` crossing — side-flip local optimum (experiment, rejected)

The post-font `_10`×`_18` crossing is the only one not present pre-font, so it
was worth one more attempt. Hypothesis: flip `_18`'s e0 (plume side) from
`bottom` to `left` so its final horizontal enters `deliverable_plume` at
y≈3895, below `_10`'s vertical end (y=3822.875), removing the crossing.

Tested by forcing `arranged[18][0].side = "left"` before fan-out and
re-rendering. Result: crossings **3 → 4**. The `_10`×`_18` crossing is indeed
removed, but the left-exit route sweeps across `_13`'s corridor and introduces
a new `_7`×`_13` crossing (flight_chunk→chunk_site × observable_site→
deliverable); par unchanged at 1. Net regression, so the flip is rejected.

This matches the XMIN sweep's own verdict: it already tried all four sides for
both `_10` (i10 flipped bottom→left, top→right, right→top across passes) and
`_18`, and accepted none that reduced the count below 3. The 3-crossing state
is a genuine side-flip local optimum; the `_10`×`_18` hop bridge is the
cheapest of the three and is kept.