# Plan 032 — Huge-diagram router budget (speed the ER post-pass)

## Problem

`tools/bench.mjs` on `samples/huge-sample.mermaid` (≈155 relationships, ≈68
entities) measures the whole post-pass at **16.0 s**, of which
`routeRelationships` alone is **15.7 s (98%)**. The router stats printed by the
bench attribute it to A*:

```
ASTAR calls=2109 pops=9633032 cells=39898562 segt=50262301
```

Two compounding causes:

1. **Call count ≈ 13·E.** Every sweep re-routes every edge: initial pass (E),
   three `refineRoutes` passes (3E), the side rip-up (3 alt sides × 2 ends),
   and `xminSweep` run **twice** with 3 alt sides × 2 ends each, plus accepts
   and resyncs.
2. **Pops per call ≈ 4.6k.** The huge-sample grids are ~19k cells, *below*
   `BIG_GRID_CELLS`, so the in-router `big` flag is false: the heuristic stays
   admissible (weight 1) and no expansion cap applies. Admissible A* on a
   19k-cell grid with soft edge penalties expands ~4.6k states per call.

GitHub renders the same file in ~1.3 s because it skips the post-pass entirely;
we keep the post-pass (it is what makes the layout ours) but give huge
diagrams a budget so the pass costs seconds, not tens of seconds.

## Rules (all gated by the diagram-scale `big` flag; small fixtures stay bit-identical)

- **R1 Greedy heuristic at diagram scale.** `astarRoute` gains a `greedy`
  parameter; `routeOne` passes the diagram-scale `big` flag. When greedy, the
  heuristic is weighted (`HEURISTIC_WEIGHT = 2.0`) even on grids smaller than
  `BIG_GRID_CELLS`. Weighted A* trades a little path optimality — which the
  refine/rip-up/xmin passes still reclaim — for far fewer expansions.
- **R2 Expansion cap at diagram scale.** Greedy calls stop at
  `MAX_EXPANSIONS_BIG = 8000` pops and fall back to the caller's blind elbow,
  the same escape hatch the grid-size cap already uses.
- **R3 Preference-ranked side alternatives.** The rip-up and `xminSweep` try
  only the top-3 ranked sides for an end that carries a side preference
  (`targetSideOrder` / `sourceSideOrder`), i.e. ≤2 alternatives instead of 3.
  A source end with no preference (not above its target) is skipped by the
  rip-up at diagram scale: its flips are preference-neutral and rarely win.
- **R4 Single xmin sweep at diagram scale.** `xminSweep` runs once, then one
  `refineRoutes` to let neighbours settle; the second sweep is small-fixture
  only. Resync and `nudgeParallel` keep their single big passes.

Expected: calls ≈ 8·E + accepts (~1.3k), pops/call ≈ 2–2.5k → routeRelationships
≈ 4 s (≈4× faster), layout quality guarded by the 136-test suite and the bench
SVGs.

## Verify

- `npx vitest run` (136 frontend tests) and `cargo test` (8) green.
- `npx tsc --noEmit` + `npx vite build` green.
- `node tools/bench.mjs`: routeRelationships well under the 15.7 s baseline;
  `ASTAR calls` ≈ 8·E; bench SVGs still show hops/fans/parallel floors.
- Cross-check `doc/rendering-rules.md` (new "Huge-diagram router budget"
  section) and commit; push to `origin/master`.
