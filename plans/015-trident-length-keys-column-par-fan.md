# Plan 015 — 2× trident prongs, keys-column optimization, adaptive fan (PAR_PEN 12.0)

Three user-driven refinements on top of plan 014, plus the parallel-separation
regression the keys-column shrink exposed. All changes live in
`src/lib/er-shapes.ts` (pure string-in/string-out) except the trident geometry,
which is pinned by unit tests in `er-shapes.test.ts`.

## 1. Trident prongs 2× longer

User: *"make a 'trident' part twice time longer."* The `--o{` glyph rewritten in
plan 014 had 5-unit prongs; they now run 10 units so the crow's foot reads as a
proper three-prong fork at diagram scale.

- **End marker** (`zeroOrMoreEnd`): viewBox `0 0 23 18`, `refX=23` (tip-anchored,
  glyph trails behind the endpoint as in plan 014). Circle `cx=7 cy=9 r=6`
  (opaque, white-filled via the plan-014 ER_CSS rule). Hub at x=13, tip at x=23.
  Prongs: `M13,9 L23,9 M13,9 L23,4 M13,9 L23,14`.
- **Start marker** (`zeroOrMoreStart`): mirrored. `refX=0`, circle `cx=16`,
  hub x=10, tip x=0. Prongs: `M10,9 L0,9 M10,9 L0,4 M10,9 L0,14`.

Both trident unit tests in `er-shapes.test.ts` were updated to pin the new
geometry. Verified in a fresh headless render: `elk-p12b.svg` carries exactly the
above `refX`/`cx`/prong values for both markers.

## 2. `optimizeKeysColumn` — shrink the over-wide keys column

User: *"optimize the first column size, add margin for the text."* mermaid
centres the keys ("PK"/"FK") text in a wide, content-agnostic column, so it reads
as floating with no margin and wastes horizontal space. The new pass runs after
`fixEntityBoxes` and before `alignEntities` in the pipeline.

New constant `KEYS_MARGIN = 12.5` — the margin kept between the keys column's
box edge and its text, and between the text and the keys|name divider, matching
the inset the name/type columns already use.

Per entity:

1. Measure the widest keys `foreignObject` width `keysW` and the shared keys x.
2. Find the leftmost vertical divider `div1` (keys|name); `currentKeysW = div1 - x0`.
3. `desiredKeysW = keysW + 2 * KEYS_MARGIN`. Skip if the column is already tight.
4. `delta = currentKeysW - desiredKeysW`, clamped so the box stays ≥ `MIN_ENTITY_WIDTH`.
5. Apply: box right edge moves left by `delta` (left edge fixed); vertical
   dividers shift left by `delta` and horizontals re-span to the new right edge;
   name/type labels shift left by `delta` (their columns keep width + inset);
   keys labels re-anchor to `boxLeft + KEYS_MARGIN`.

`alignEntities` (the next pass) re-snaps the resulting centre shift, so columns
stay aligned across entities.

Verified via `col-dump3`: flight_chunk's keys column shrank 302 → 42.6px, box
681.8 → 422.4px, keys text re-anchored with a 12.5px left margin; plume_site and
the deliverable_* entities were already tight and were skipped.

Two regex gotchas fixed while writing the pass: the keys label regex must use
`[^>]*>` (not `">`) because mermaid emits `style=""` between the transform attr
and `<foreignObject`, and the literal `)` matching `translate(...)` must be
escaped as `\)` or tsc raises TS1508.

## 3. Adaptive `distributeOffsets` — the par-scan regression fix

The keys-column shrink regressed the plan-011 parallel-separation floor from 2
residuals to 7. Root cause: `optimizeKeysColumn` narrowed flight_chunk's box to
422.4px, and its 6 outgoing edges all attach to the bottom side. The default
fan (`SIDE_INSET_FRACTION = 0.25`) gave inset = 105.6, span = 211.2, step =
211.2/5 = **42.24px** — exactly the observed violation. The fix belongs in
`distributeOffsets`, not in `PAR_PEN`.

`distributeOffsets(n, sideLen)` now shrinks the corner inset toward
`cornerFloor = CORNER_RADIUS + 2` (= 10) when the default fan step would fall
below `PARALLEL_MIN`:

```
maxInset = (sideLen - (n - 1) * PARALLEL_MIN) / 2
if (inset > maxInset) inset = Math.max(cornerFloor, maxInset)
```

flight_chunk's bottom now fans at exactly 60px spacing (exit x: 1464.72 /
1524.72 / 1584.72 / … / 1764.72), so the parallel runs they seed meet the floor
by construction.

## 4. `PAR_PEN = 12.0` decision

With the adaptive fan in place, `PAR_PEN` was re-tuned:

- adaptive fan + `PAR_PEN = 6.0` → 8 violations (the wide fan moved crowding onto
  horizontal runs: chunk_wind y=2402.9 vs chunk_site y=2435.4 = 32.45px).
- adaptive fan + `PAR_PEN = 12.0` → 2 residuals (a 37.55px overlap-2px sliver and
  the 57.33px chunk_site case) = baseline level.

`PAR_PEN` is set to **12.0**. The two residuals are the pre-existing
chunk_site-hub case and a 2px-overlap sliver; both are accepted as baseline.

Trade-off kept: the plume↔flight_line edge is a 4-corner zigzag under the
distance-dominated `parallelPen` formula (4 corners beats the original 5–6).
Edge id `id_entity-flight_line-1_entity-plume-2_2`.

## Verification

- `npx vitest run` → 45/45 pass (43 prior + 2 new `optimizeKeysColumn` cases).
- `npx tsc --noEmit` → clean.
- `npx vite build` → clean (jetbrains-mono 400/500/700 woff2 bundled).
- Geometry suite on `tools/elk-p12b.svg` (adaptive fan + PAR_PEN 12.0):
  - `gap-all` PASS (216.0 / 121.0px).
  - `geom-check` clean (1 accepted endpoint straddle at 11.7px; 0 standoff<16).
  - `hug-scan` tightest 28.00px (= STANDOFF floor).
  - `verify-overlap` pad=16 → 38 pad=2 endpoint-attachment flags (baseline).
  - `par-scan` 2 residuals = baseline level.

## Files

- `src/lib/er-shapes.ts` — trident 2×, `KEYS_MARGIN`, `optimizeKeysColumn`,
  adaptive `distributeOffsets`, `PAR_PEN = 12.0`.
- `src/lib/er-shapes.test.ts` — trident geometry pinned to 2×; new
  `optimizeKeysColumn` describe block (shrink + no-op-when-tight).
- `.gitignore` — ignore plan-015 debug renders (`tools/elk-*.svg`,
  `tools/elk-*-dom.html`, `tools/elk-*-err.txt`).

## Addendum: row-rect re-span (stripes follow the box)

Bug: after `optimizeKeysColumn` shrank an entity's right edge, the alternating
`row-rect-odd`/`row-rect-even` attribute-row stripes kept mermaid's native
full-box width, so they bled past the new right edge and left the keys column
uncovered. `rowrect-scan.mjs` on `tools/elk-p12b.svg` showed negative
`rightGap` on every shrunk entity (flight_chunk -131.95, plume/observable_site
-114.36, flight_line/chunk_site/deliverable -79.17, pp_line_view/pp_chunk_view/
chunk_wind -52.78).

Root cause: mermaid's `erBox` draws every attribute-row stripe with the SAME x
and width as the box (`rc.rectangle(x, .., w, ..)`), so stripes natively span
the full box. Any pass that resizes the box must carry the stripes along.

Fix: shared helper `respanRowRects(inner, x0, x1)` rewrites every row-rect
group's two paths (invisible fill + visible stroke) to a straight rectangle at
the new box x-range, keeping each row's own y-band. Wired into:

- `fixEntityBoxes` (after the divider re-span) with `[nx0, nx1]` — also
  fixes the pre-existing `-4.5` residual on plume_site/deliverable_chunk/
  deliverable_plume, where the box was shrunk below mermaid's native width.
- `optimizeKeysColumn` step 5 with `[x0, newBoxR]` — replaces the inline
  version.

Verification (`tools/elk-rr.svg`):

- `rowrect-scan`: all 13 entities `leftGap = rightGap = 0` (stripes match
  every box exactly, including the three former `-4.5` cases).
- Geometry suite unchanged from the plan-015 baseline: `gap-all` PASS
  (216.0/121.0), `par-scan` 2 residuals, `hug-scan` tightest 28.00px,
  `verify-overlap` 38 pad=2 endpoint flags, `geom-check` clean.
- `npx vitest run` 46/46 pass (new row-rect assertion in the
  `optimizeKeysColumn` describe block); `npx tsc --noEmit` clean;
  `npx vite build` clean.

## Addendum — phantom divider fills (4-column bug) and title geometry

Two further visual bugs found after the row-rect fix:

**1. Entities rendered 4 columns instead of 3.** Each `<g class="divider">`
holds TWO paths: the visible stroke at the correct x plus an invisible rough.js
fill (`stroke="none"`) left at mermaid's NATIVE x. The `classDef core` override
(`stroke:#2e7d32 !important`) strokes the fill too, so a fill left at the native
x draws as a PHANTOM column divider inside the (differently-sized) box —
flight_chunk's fills sat at native x=-38.89 (splitting the type column into a
4th column) and x=170.84 (outside the box). The old re-span code in both
`fixEntityBoxes` and `optimizeKeysColumn` skipped `stroke="none"` paths.

Fix: shared helper `respanDividers(inner, x0, x1, y0, y1, shiftX = 0)` derives
the true position/orientation from the visible stroke path, then rewrites BOTH
fill and visible paths as clean straight lines there. Wired into
`fixEntityBoxes` (`[nx0, nx1]`) and `optimizeKeysColumn` (`[x0, newBoxR]`,
`-delta`). Test fixtures moved their fill paths to distinct native extents so
the tests catch the phantom bug.

**2. Vertical dividers crossed the title; the title sat right of centre.**
`respanDividers` originally spanned verticals across the FULL box height, but
mermaid's native column separators start at the horizontal line under the
entity name — so the verticals drew through the title. And `optimizeKeysColumn`
shrinks the box's RIGHT edge while mermaid centres the title at the ORIGINAL
centre (local x=0), leaving the title right of the new centre.

Fixes:

- `respanDividers` now finds the topmost horizontal divider (the title
  separator) and spans verticals from there down to the box bottom.
- `optimizeKeysColumn` step 6 re-centres the title on the shrunk box:
  `x = (x0 + newBoxR)/2 - foW/2`.

Verification (`tools/elk-full.svg`): `title-div-check` — all 13 entities have
`titleCx == boxCx` and every vertical divider top exactly at the title-divider
y. Geometry suite unchanged from the plan-015 baseline: `gap-all` PASS
(216.0/121.0), `par-scan` 2 residuals (37.55px + 57.33px = baseline),
`hug-scan` tightest 28.00px, `geom-check` clean, `rowrect-scan` all gaps 0.
`npx vitest run` 48/48 pass (updated divider expectations + new title-recentre
test); `npx tsc --noEmit` clean; `npx vite build` clean.
