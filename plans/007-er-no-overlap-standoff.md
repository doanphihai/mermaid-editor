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
