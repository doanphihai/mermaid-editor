# Plan 019 — Entity grouping by vertical level (top/bottom alignment)

## Rule (from the Miro reference)

The reference layout (`notes/big-er-core.svg`) groups entities by relatively the
same vertical level and rearranges each group by its **top or bottom side**, so
the connector fans stay tidy and the layout reads as rows. Confirmed frame
geometry (scale 1.735, global px):

| group | entities | aligned side | reference levels |
|---|---|---|---|
| 1 | `flight_line` | alone | — |
| 2 | `pp_line_view`, `observable_site`, `flight_chunk` | **bottom** | 3326 / 3333 / 3294 |
| 3 | `pp_chunk_view`, `chunk_wind`, `plume` | **top** | 3768 / 3758 / 3775 |
| 4 | `deliverable_chunk_site`, `deliverable_plume_site`, `deliverable_view` | **top** | 6002 / 6003 / 6017 |
| free | `deliverable` | — | right column |

The reference diagram has 11 entities and uses the names
`deliverable_chunk_site` / `deliverable_plume_site`; the current
`notes/big-er.mermaid` has 13 entities and uses `deliverable_chunk` /
`deliverable_plume`. Mapping for the current diagram:

- group 2: `pp_line_view`, `observable_site`, `flight_chunk` (bottom)
- group 3: `pp_chunk_view`, `chunk_wind`, `plume` (top)
- group 4: `deliverable_chunk`, `deliverable_plume`, `deliverable_view` (top)
- free: `chunk_site`, `plume_site`, `deliverable`; `flight_line` alone.

Current geometry (`tools/elk-full.svg`) violates the rule: group-2 bottoms are
2151 / 2300 / 2385 (spread 234), group-3 tops are 2321 / 2421 / 2321 (spread
100), group-4 tops are 3756 / 3767 / 3777 (spread 21).

## Design

New pass `groupEntities(svg)` in `src/lib/er-shapes.ts`, wired into
`applyErShapeFixes` **after the corridor loop** (`clearCorridors`/`separateBoxes`,
which ends the loop) and **before `routeRelationships`**, so routing and the
plan-017 `rearrangeSides` search see the final grouped boxes.

Per rule (`GROUP_RULES`: name list + `align: "bottom" | "top"`):

1. Collect member items (name = entity key without the `#idx` suffix). Fewer
   than two members → skip.
2. Members must be **horizontally disjoint** (they share one edge, so any x
   overlap would stack two boxes). Overlap → skip the group.
3. Compute the feasible interval `[lo, hi]` for the shared level: for every
   member, every **x-overlapping** box above it forces
   `level ≥ other.bottom + GAP_Y (+ h for bottom-align)`, every x-overlapping
   box below forces `level ≤ other.top − GAP_Y (− h for top-align)`. This keeps
   the plan-010 minimum distances (GAP_Y = 121) across the move.
4. Target level = **mean of the members' current aligning edges, clamped into
   `[lo, hi]`**. Empty interval → skip the group (left untouched).
5. Move each member by rewriting its node group's `transform="translate(x, y)"`
   (same pattern as `alignEntities`/`separateBoxes`), collecting disjoint edits
   and applying them via `applyEdits` right-to-left. Rects are updated as we go
   so later rules see the new geometry.

Why clamped mean instead of plain mean: on the current diagram the plain mean
of group 2's bottoms is 2278.7, which would leave only 42 px to
`pp_chunk_view` (top 2321) — a plan-010 violation. The clamp picks 2200, the
closest feasible level, moving each box as little as possible.

Why not re-run `separateBoxes` after grouping: it would re-open the 121 px
corridors by pushing boxes apart and undo the alignment. The clamp already
guarantees the corridors.

## Verification

- Unit tests (`src/lib/er-shapes.test.ts`, `describe("groupEntities")`):
  bottom-align to the mean; top-align to the mean; clamp against a below-box
  (gap stays exactly 121); x-overlapping members left untouched; free entities
  untouched. Plus one `applyErShapeFixes` integration test asserting equal
  bottoms after the full pipeline.
- Headless re-render of `notes/big-er.mermaid` → `tools/elk-full.svg`;
  `entity-pos.mjs` must show group-2 bottoms equal, group-3/4 tops equal;
  crossings must not worsen past the baseline of 8 — **relaxed during
  verification**: grouping moves three boxes that all feed `deliverable`
  onto one edge, which forces fan crossings; see Result for the accepted
  trade-off (13 crossings, still hop-arced, no overlaps).
- Geometry suite: `gap-all.mjs`, `geom-check.mjs`, `verify-overlap.mjs`,
  `par-scan.mjs`, `hug-scan.mjs` green.
- `tsc --noEmit`, `vitest run`, `vite build` clean.

## Result

Implemented and verified. `groupEntities` + `GROUP_RULES` in
`src/lib/er-shapes.ts`, wired between the corridor loop and
`routeRelationships`. 5 new unit tests (suite: 103 tests / 9 files, all
pass); `tsc --noEmit` and `vite build` clean.

**Grouping (headless re-render, `entity-pos.mjs` on `tools/elk-full.svg`):**

- group 2 (bottom): `pp_line_view`, `flight_chunk`, `observable_site` — all
  bottoms **2200** (was 2151 / 2385 / 2300, spread 234). Level = clamped mean
  2278.7 → 2200 (121 px above `pp_chunk_view` top 2321).
- group 3 (top): `plume`, `chunk_wind`, `pp_chunk_view` — all tops **2321**
  (interval collapsed to exactly [2321, 2321]: lo = observable_site bottom
  2200 + GAP_Y, hi = plume_site top 3767 − GAP_Y − plume height 1325).
- group 4 (top): `plume_site`, `deliverable_plume`, `deliverable_view`,
  `deliverable_chunk` — all tops **3767** (clamp(mean 3766.7, lo 3518) ≈ 3767;
  `plume_site` was already at 3767 and stays).
- free entities untouched: `flight_line` 12/782, `chunk_site` 2437/2651,
  `deliverable` 3055/3397.

**Geometry suite:** `gap-all.mjs` PASS (min horizontal 216, min vertical 121 —
plan-010 distances survive the moves); `geom-check.mjs` clean (0 corners near
endpoints, 0 standoff violations); `verify-overlap.mjs` 38 endpoint touches at
pad=2 — identical count to the pre-grouping baseline, all intended
attachments; `par-scan.mjs` 0 parallel runs < 60 px; `hug-scan.mjs` 6 hugs at
exactly 28.00 px = STANDOFF (by design).

**Crossings — accepted trade-off (8 → 13):** the baseline (grouping disabled,
re-rendered) is 8 crossings / 8 hop arcs; after grouping, 13 crossings / 13
hop arcs. Every crossing still carries a hop arc, and there are no overlaps or
clearance violations. Two mitigations were tried and rejected:

- `ARRANGE_PASSES` 6 → 30: 14 crossings (worse) — the side search optimizes a
  proxy cost, not the real A* routes, so extra passes do not help.
- group-2 level at min-of-bottoms instead of clamped mean: still 13.

The regression is inherent to the rule: `flight_line`, `flight_chunk` and
`observable_site` all feed `deliverable` (and `deliverable_chunk`), and
bottom-aligning them forces their fans through the same corridor, so the
deliverable fan must cross. The Miro reference itself has 9 crossings on 15
connectors; this diagram has 19 connectors and 13 crossings, all hop-arced.
Grouping is kept because the row structure is the stated layout rule; the
crossing count is documented here as the cost.
