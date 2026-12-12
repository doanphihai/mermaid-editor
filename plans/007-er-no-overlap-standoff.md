# 007 — ER: no overlap + standoff between entities and connectors

## Problem

The current router (`routeEdges` in `src/lib/er-shapes.ts`) builds a blind
Z-shaped elbow between the two attachment points. That elbow's corridor is
chosen purely from the midpoint of the gap, so it can cut straight through
other entity boxes, and the line can skim along a box edge. The requirement:

- Entities and connectors must **never overlap** (a line must not cross or run
  inside any entity box).
- Connectors must keep a **visible standoff distance** from entity boxes so a
  viewer is not confused about what the line touches.

## Decision: obstacle-aware A* routing on a clearance-expanded grid

Keep the pure string-in/string-out pipeline. Replace the blind elbow with a
router that treats every entity box as a rectangular obstacle, expanded by a
standoff margin, and searches for an orthogonal path with A*.

### Geometry

- `STANDOFF = 16` — the corridor of a connector stays at least 16px away from
  every entity box it does **not** attach to.
- `ENDPOINT_CLEAR = 2` — the two boxes a connector **does** attach to are
  expanded by only 2px, so the line still lands on their border (the attachment
  point and its crow's-foot marker touch the box) while the rest of the line
  stays just clear of them.
- Each endpoint gets a short **perpendicular stub** of length
  `stub = min(STANDOFF, max(4, gap * 0.4))` pointing outward from its box edge,
  where `gap` is the distance between the two attachment points along the
  attachment axis. The stub guarantees the line leaves the box perpendicular to
  the edge and gives a visible standoff; the `gap * 0.4` clamp keeps the stubs
  from overshooting each other in a narrow rank gap (the wide-but-shallow
  ORDER→LINE_ITEM case, 8px gap, still routes cleanly).

### Routing

- Obstacles = every entity box inflated by `STANDOFF`, except the two endpoint
  boxes which are inflated by `ENDPOINT_CLEAR`.
- Candidate coordinates: the inflated obstacle edges plus the stub endpoints,
  plus midpoints between adjacent sorted candidates. This is a small grid
  (~50×50 for `big`), so A* is cheap.
- A cell is free unless it lies strictly inside an inflated obstacle
  (epsilon 0.01). The stub endpoints are forced free.
- Moves are the 4 grid directions. Cost = segment length + `TURN_PENALTY` (8)
  per direction change (prefers few elbows) + a small bias
  (`0.02 * dist(midpoint, line(s',e'))`) that pulls the corridor toward the
  direct line so elbows land near the middle of the gap.
- Heuristic = Manhattan distance. Deterministic tie-breaking (f, then h, then
  index).
- If A* finds no path (degenerate layout), fall back to the old blind elbow so
  we never emit an empty line.

### Post-processing unchanged

The final polyline still goes through `buildPath` (rounded elbows + hop arcs),
`repositionEdgeLabels`, `scaleMarkers`, `liftEdgesAboveNodes`,
`normalizeViewBox`. Hop detection still runs pairwise on the final polylines.

## Tests

- Straight-line tests (different-rank aligned, same-rank aligned) must still
  produce the exact old `d` strings (stubs + straight corridor collapse to the
  original segment).
- The wide-but-shallow regression (8px gap) keeps its exact old `d` string:
  `stub = max(4, 8*0.4) = 4` puts the stub tip exactly on the old elbow y, and
  the corner-radius clamp reproduces the old output byte-for-byte.
- The diagonal elbow test's expected `d` changes (the corridor y is now chosen
  by the router); update to the actual output.
- New: a connector whose blind elbow would cross a third box must route around
  it (assert no segment intersects the third box's inflated rect).
- New: every emitted segment keeps ≥ `ENDPOINT_CLEAR` from its endpoint boxes
  and ≥ `STANDOFF` from all other boxes.

## Verification

- `npx vitest run` green.
- `node tools/er-render.mjs big.mmd` → no segment intersects any entity box;
  min distance to a non-endpoint box ≥ STANDOFF.
- `cargo test --lib`, `npm run build`.
- Live CDP check on `big`.

## Revision: move entities to open corridors (user direction)

The A* router alone leaves residual STANDOFF violations on `big` (10 headless,
8 live): the corridor between two attached boxes is simply too narrow for a
third box to stay clear of, and no amount of clever drawing fixes a zero-width
corridor. New primary mechanism: **move the entities** so the connector has
room, bounded so nothing drifts far.

### `clearCorridors` pass

- Runs after `separateBoxes`, before `routeRelationships`, interleaved with
  `separateBoxes` for up to `CORRIDOR_PASSES = 4` sweeps (a nudge can create a
  box-box overlap; the next sweep re-settles it).
- Recomputes, exactly as `routeRelationships` does, each relationship's attach
  sides + distributed fan offsets, then builds the **natural polyline**
  `[s, s2, …elbow, e2, e]` (perpendicular stubs + the simple `routeEdges`
  elbow). This is the path the connector "wants" to take.
- For every non-endpoint box the polyline passes within `STANDOFF` of, compute
  the minimum axis-aligned shift that un-blocks it (penetration into the box
  inflated by STANDOFF, least-penetrated axis, direction away from the line),
  and apply it to that box's translate. Endpoint boxes never move.
- **Bounded:** each box may accumulate at most `MAX_NUDGE = 160` px of total
  displacement per axis; a box at its cap is left alone and its residual
  violation is left to the A* router / blind-elbow fallback. This is the
  "do not overuse it" guard — entities nudge, they do not migrate.
- Deterministic: fixed sweep order, no randomness.

Pipeline becomes: `fixEntityBoxes → separateBoxes → (clearCorridors →
separateBoxes) ×4 → routeRelationships → …`. Routing/labels are computed from
the final boxes afterwards, so fans and label positions stay correct.

## Verification (clearCorridors)

- Headless `big`: no box-box overlaps; pad=16 STANDOFF violations reduced and
  the remaining ones are residual cases the A* router/fallback absorbs.
- Live `big` (CDP, real text measurement): **0** pad=16 violations and no
  box-box overlaps — `plume`/`deliverable_plume` overlap resolved.
- `npx vitest run` 33/33, `cargo test --lib` 7/7, `npm run build` ✓.

## Addendum: strip per-attribute notes from the source

Decision: notes (the trailing `"..."` comment on an attribute line, e.g.
`text chunk_id PK "line#chunk"`) are documentation, not schema, and they widen
every row they attach to. `stripErNotes` (src/lib/er-shapes.ts) removes them
from the SOURCE before mermaid renders, so boxes stay tight and note text never
appears. It only touches attribute lines (`type name …`) inside entity blocks,
leaving relationship labels (`: "has"`) and `%%` comments intact. Wired into
`renderMermaid` (ER-guarded) and the headless harness. Verified: live `big`
shows attribute names but zero note strings.

## Rendering polish: stub, markers, PK column, nudge bound

Four user-reported defects, each fixed in `src/lib/er-shapes.ts`:

1. **Elbow corners crowding the head/tail markers.** The stub (start→first
   corner) could be as short as 4px, so a rounded elbow sat inside the marker
   zone at the line ends. Fix: `END_STUB = 18` and the stub formula at both
   sites (`clearCorridors`, `routeRelationships`) becomes
   `max(4, min(END_STUB, gap * 0.5))` — a longer stub when the gap allows,
   clamped to half the gap so facing stubs never cross in narrow ranks.
2. **Connector head rendered wrong once edges were lifted above nodes.** With
   `liftEdgesAboveNodes` the misplaced head glyph became visible. Root cause:
   mermaid's markers anchor at `refX` but the glyph body is not centred on it.
   Fix: `scaleMarkers` now measures each marker's path x-extent
   (`pathXExtent`/`markerGlyphExtent`) and rewrites `refX` to the glyph max-x
   for End markers and min-x for Start markers (refY untouched), so the tip sits
   exactly on the box edge and the glyph extends backward away from the box —
   matching the Miro reference (`notes/big-er-rendered.svg`). All 8 live
   markers re-anchored: onlyOne 0→9, zeroOrOne 18→9, oneOrMore 18→0,
   zeroOrMore 18→0 (Start) / 39→57 (End).
3. **PK not in the first attribute column.** Mermaid emits per-row label groups
   ordered type | name | keys | comment with constant per-entity x. Fix:
   `swapTypeKeysInEntity` + `reorderAttributeColumns` (first pipeline pass)
   swap the type↔keys x values, preserving the x set so dividers/box geometry
   are untouched. Live `plume_site`: keys −95.4 < name −41.0 < type 53.8.
4. **`plume_site` over-moved by corridor clearing.** `MAX_NUDGE` 160→96 so a
   box cannot drift as far; live `plume_site` now sits 1037px from its nearest
   neighbour instead of migrating away from the cluster.

## Verification (polish)

- `npx vitest run` 39/39 (27 in `er-shapes.test.ts`, incl. new marker-extent and
  PK-column tests); `cargo test --lib` 7/7; `npm run build` ✓.
- Live `big` (CDP, real text measurement), clean geometry check:
  - **0** real direction-change corners within 12px of an endpoint; global min
    corner-to-endpoint distance 15.2px (was 8.0/16.0) — elbows clear the markers.
  - **0** Euclidean standoff violations < 15.5px from any non-endpoint box.
  - `plume_site` nearest neighbour 1037px — no longer over-moved.
  - Head raster (zeroOrMoreEnd at plume top edge): tip on the box edge, glyph
    fanning backward along the line, no overshoot into the box.
- Note: `verify-overlap.mjs` still reports 5 "pad=16" hits on live `big`; these
  are corner artefacts of its rectangle `inBox` test — each point is inside the
  16px-expanded rect but at Euclidean distance ≥ 16 (16.0–19.3px), so the
  standoff requirement is met. The Euclidean check above is authoritative.

## Compaction: content-sized boxes, drop the empty comment column

**Problem.** The reference (`notes/big-er-rendered.svg`) is content-sized: its
entity rects come in widths 240/284/301/371 (histogram 20/4/2/10), not a fixed
slot, and attribute cells are clipped to their content. The live render instead
(a) kept mermaid's wide padded native width and (b) reserved a per-column
`attribute-comment` slot even though every comment label is empty (notes are
stripped at source by `stripErNotes`), so boxes carried dead width on the right.

**Decision.** Two post-process passes in `er-shapes.ts`:

1. `dropEmptyCommentLabels(svg)` — removes only the empty (width-0 / no-text)
   `attribute-comment` label groups; real notes survive. Runs after
   `reorderAttributeColumns`, before `fixEntityBoxes`.
2. `fixEntityBoxes` now **shrinks** each box to its content extent plus
   `ENTITY_PAD` (8px): `halfW = max(MIN_ENTITY_WIDTH/2, -ext[0]+PAD,
   ext[1]+PAD)` where `ext = labelExtentX(inner)` brackets every label
   foreignObject. The content extent already brackets the vertical dividers, so
   nothing is clipped. This replaces the old grow-to-native-width behaviour.

**Result (live `big`, real Edge geometry).** All 13 entities' `type` column fits
(e.g. `flight_chunk` `geography_polygon` = 137px inside boxR 304); comment
labels gone (0 per group); boxes hug content. Geometry stays clean:

- `geom-check.mjs`: **0** corners within 12px of an endpoint (min 15.2px),
  **0** standoff < 16 violations, `plume_site` nearest 1024px.
- `verify-overlap.mjs`: 45 hits, all pad=2 endpoint touches / pad=16 corner
  artefacts — no real box-box overlaps.
- `npx vitest run` 42/42 (30 in `er-shapes.test.ts`, incl. new
  `dropEmptyCommentLabels` describe).

**Reference-parity note.** The reference is a Miro export with a left-edge origin
(title at x=76.5 in a 371-wide box) and tighter column gaps than mermaid's
defaults; exact width parity is not the target — compactness and content-fit
are. Boxes are now content-sized on the content side; the residual left slack on
the widest entity comes from mermaid's fixed column spacing, not dead padding.
