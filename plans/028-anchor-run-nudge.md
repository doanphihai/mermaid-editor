# Plan 028 — nudgeParallel must not slide anchor runs off their endpoints

## Problem

In `test_diagrams/big.mermaid`, the connector
`id_entity-flight_line-1_entity-deliverable-9_11` ("has") did not touch
`deliverable`: its endpoint floated in space, 72.2 px past the box's right corner.

Measured from the headless render (`tools/big.svg`):

- edge `_11` ended at `(1763.466, 3037.338)`;
- `deliverable#9`'s top edge spans x ∈ [1361.547, 1691.266] at y = 3037.338;
- the fan anchor for that side is x = 1608.8 (1361.5 + 247.3).

`routeOne` always terminates at the fan anchor `sidePoint(bb, side, fanOffset)`,
so the drift had to come from a post-routing pass. The resync pass runs *before*
`nudgeParallel` and never saw it; `nudgeParallel` did.

## Root cause

`nudgeParallel`'s SLIDE moves a violating segment by rewriting **both** of its
endpoints (`polys[i][ai][0] = x; polys[i][ai+1][0] = x`). When the segment is the
**last** segment of a polyline, that drags the polyline's endpoint with it.

For i11 the violating run was seg5 (x 1608.84 → 1763.47, along y = 3037.3):
21 px from j12's interior run at x = 1587.84, below `PARALLEL_MIN = 60`. The
slide moved it 154.6 px right, taking the endpoint from the fan anchor
(1608.8, 3037.3) to (1763.5, 3037.3) — off the box.

## Fix

Anchor runs are pinned. In `nudgeParallel` (src/lib/er-shapes.ts, ~line 2427):

1. A segment touching a polyline endpoint is an **anchor run**:
   `iFixed = polys[i].length >= 3 && (ai === 0 || ai === polys[i].length - 2)`
   (same for j). Anchor runs never slide.
2. When edge i's slide is skipped (capped by a box/reach, or the segment is an
   anchor run), the existing partner-edge fallback moves **j's** segment instead
   (`else if (!jFixed)` branch), in both the vertical and horizontal branches.
   The pair is symmetric, so a clear lane on j's side resolves the same violation.
3. The `length >= 3` guard preserves the legacy slide-both-endpoints behaviour
   for 2-point polylines, which existing unit tests pin.

For i11/j12: i11's anchor run (seg5) is pinned; j12's blocking run at x = 1587.84
is interior, so the partner-move fallback resolves the pair. Verified in the
headless render: edge `_11` now ends at `(1608.836, 3037.338)` — on
`deliverable`'s top edge, at the fan anchor.

## Known residual

The i11/j12 parallel gap stays at 21 px in big.mermaid
(`PARFIX DONE worst 21.00 (i11 j12)`): j12's lane is boxed in (edge3 on both
sides, a box below), so neither side finds a clear lane at the floor. That is a
pre-existing routing tightness now exposed by the pin — separate from the
detached-endpoint bug, which is fully fixed.

## Verification

- Regression test `nudgeParallel never slides an anchor run off its endpoint`
  (src/lib/er-shapes.test.ts): multi-segment polyline whose last segment violates
  the floor against a partner whose blocking run is interior — asserts the anchor
  run and endpoint are untouched, the partner's interior run moves to the floor,
  and the log records `PARFIX …-J` (not a slide of i's anchor run).
- Full suite: 120 tests / 9 files green; `tsc --noEmit` clean; `vite build` OK.
- Headless re-render of big.mermaid: edge `_11` endpoint at the fan anchor on the
  box edge (recipe: esbuild bundle + headless Edge dump-dom, `tools/big-*`).

## Docs

`doc/rendering-rules.md` R2.6 updated: anchor runs never slide; multi-segment
polylines resolve via the partner's interior run; 2-point polylines keep legacy
behaviour.