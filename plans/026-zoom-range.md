# Plan 026 — Zoom range for huge diagrams

## Problem

huge-sample renders in ~10s now, but the diagram is very large and the preview
zoom caps at 400% (`MAX_ZOOM = 4` in `src/lib/viewport.ts`). At 400% the entity
text is still too small to read comfortably; the user cannot zoom in enough.

## Decision

1. Raise `MAX_ZOOM` from 4 to **16** (1600%). SVG is vector, so scaling is
   crisp at any factor; the only cost is a larger scrollable area, which the
   scroll container already handles.
2. Make the toolbar −/+ buttons **multiplicative** (×1.25 / ÷1.25) instead of
   additive ±0.25. Additive steps would need 48 clicks to go 400% → 1600% and
   feel wrong at both ends of the range; multiplicative matches the wheel's
   exponential behaviour and gives a consistent feel at every zoom level.
3. Keep `MIN_ZOOM = 0.25` and the wheel sensitivity unchanged.

## Implementation

- `src/lib/viewport.ts`: `MAX_ZOOM = 16`.
- `src/components/Preview.tsx`: toolbar buttons call
  `applyZoom(zoom * 1.25)` / `applyZoom(zoom / 1.25)`.
- `src/lib/viewport.test.ts`: the clamp test used `clampZoom(10)` expecting
  `MAX_ZOOM`; with the new max that must become `clampZoom(MAX_ZOOM + 1)`.

## Verify

- `tsc --noEmit` clean; full vitest suite green.
- Manual: open huge-sample, wheel-zoom past 400% up to 1600%, text readable;
  toolbar +/− steps feel consistent.