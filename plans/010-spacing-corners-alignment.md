# Plan 010 — Spacing, corner-minimisation, stub length, alignment, parallel clearance

Five user-reported defects, each mapped to a concrete change in
`src/lib/er-shapes.ts`. All changes stay inside the pure string-in/string-out
pipeline; the headless `elk-full` harness is the verification target.

## 1. Minimum distance between entities (axis-specific)

Measured on the current `tools/elk-full.svg`:

| pair | horizontal gap | vertical gap |
|---|---|---|
| `plume` ↔ `plume_site` | 0 px | **121 px** |
| `flight_chunk` ↔ `observable_site` | **216 px** | 0 px |

The user wants these to become the global minimums:

- **vertical** min gap between any two entities = **121 px**
- **horizontal** min gap between any two entities = **216 px**

Change: replace the single `BOX_GAP = 24` with axis-specific `GAP_X = 216` and
`GAP_Y = 121`. `separateBoxes` already picks an axis per pair; it now uses
`GAP_X` for x-axis separations and `GAP_Y` for y-axis ones.

## 2. Always minimise corners (bends)

`TURN_PENALTY` (cost per direction change, in both `astarRoute` and `routeCost`)
is raised **8 → 40** so the router and the rip-up & reroute loop strongly prefer
fewer elbows. Measured bends must drop.

## 3. Head/tail → next corner distance ×3

The perpendicular stub is the distance from an endpoint to its first corner.
`END_STUB` is raised **18 → 54** (3×). The `gap * 0.5` clamp still protects
narrow gaps. The keep-out disk is decoupled from the stub so it keeps clearing
only the marker zone: new `KEEP_OUT = 14`, `ko = min(stub, KEEP_OUT)`.

## 4. Always try to align entities

New `alignEntities` pass (runs after `fixEntityBoxes`, before `separateBoxes`):

- **Columns:** cluster boxes whose centre-x are within `ALIGN_TOL = 24` px; snap
  each cluster's centre-x to its mean (move horizontally).
- **Rows:** cluster boxes whose centre-y are within `ALIGN_TOL` px; snap each
  cluster's centre-y to its mean (move vertically).

`separateBoxes` runs right after to re-open any gap the snapping closed.

## 5. Parallel connectors ×2 clearance

`EDGE_CLEAR` (soft clearance band around another routed edge) is raised
**6 → 12**, doubling the minimum gap the router keeps between parallel lines.

## Constants after

```
GAP_X      = 216   // min horizontal entity gap
GAP_Y      = 121   // min vertical entity gap
TURN_PENALTY = 40  // per bend (minimise corners)
END_STUB   = 54    // head/tail -> first corner (3x)
KEEP_OUT   = 14    // marker-zone keep-out radius
ALIGN_TOL  = 24    // centre proximity that counts as "aligned"
EDGE_CLEAR = 12    // parallel-line clearance (2x)
```

## Verification

- `connector-metrics.mjs`: bends ↓, parallel overlap/crossings not worse.
- `geom-check.mjs`: 0 standoff, 0 corner conflicts, min corner dist ≥ stub.
- `gap.mjs`: min vertical gap ≥ 121, min horizontal gap ≥ 216 across all pairs.
- Alignment: count of near-aligned centre pairs rises.
- `tsc --noEmit` clean; `vitest` green.