# 004 — ER shape fixes, round 2: midpoint attachment, rounded elbows, default entity size, viewBox

## Bug report

User reported three remaining discrepancies after plans/003:

1. "The connectors are still wrong: their end should not connect to the corner
   of the entities." → relationship endpoints still land at box corners /
   inside boxes instead of at the edge midpoints where the reference puts the
   crow's-foot markers.
2. "Their corner should not be straight but round." → the elbow corners of
   orthogonal connectors are sharp 90° turns; the reference has rounded elbows.
3. "The entity size is also weird while the size to fit to the content, they
   should have a default size." → entities shrink-wrap their content with no
   floor; the reference boxes have a comfortable default size with extra bottom
   whitespace.

Plus a fourth, found during analysis: mermaid emits a clipped `viewBox` (and a
`max-width` style) from a wrong measurement, cropping the diagram.

## Reference material

- `notes/sample.mermaid` — 4-entity ER sample (CUSTOMER→ORDER→LINE_ITEM,
  PRODUCT→LINE_ITEM, typed attributes) supplied by the user so no OCR is needed.
- `screenshots/Rendering/ER2.png`, `ER4.png` — authoritative style/layout
  targets (grayscale, fully opaque).
- `notes/ER-Render1` — a 1095-byte FILE containing only a `<canvas>` element:
  the reference renderer is canvas-based, not mermaid SVG, so the PNG crops are
  the style source of truth.

## Reference measurements

- Corner radius ≈ 9–10 device px at 1.5× DPR ≈ 6 CSS px → radius **6** in
  mermaid local units (same value plans/003 used for box corners).
- Connectors: straight orthogonal lines attached at edge **midpoints**, crow's-
  foot markers right at the edges, labels on white backgrounds.
- Default box size: ER2 box is 310×138 device px ≈ **207×92** CSS px, with
  visible bottom whitespace below the last attribute row.

## Root causes

1. **Attachment**: plans/003 orthogonalized lines but kept mermaid's endpoints,
   which are computed from mermaid's own (pre-fix) geometry and can land at
   corners or inside boxes once boxes are resized.
2. **Elbows**: plans/003 emitted sharp `L` corners.
3. **Default size**: mermaid's `minEntityWidth`/`minEntityHeight` config only
   affects the NO-attribute branch of `erBox`; for attribute-bearing entities
   `node.width`/`node.height` stay unset, so the `max()` floor is a no-op. The
   minimum must therefore be enforced in post-processing, not via config.
4. **viewBox**: mermaid's ER `draw` calls `setupViewPortForSVG(svg, padding,
   "erDiagram", useMaxWidth)` with a wrong measurement, producing a clipped
   viewBox + `max-width` style.

None of these are exposed as options, so all four fixes live in SVG
post-processing.

## Decision

Rewrite `src/lib/er-shapes.ts` (still pure string→string, still ER-only via the
`/\berDiagram\b/` guard) with four passes, in order:

1. **`fixEntityBoxes`** — per `g.node`: compute the local bbox of the
   `g.outer-path` paths; enforce the 207×92 minimum with the **top edge fixed**
   (growth downward, because erBox content is top-anchored and the reference
   shows bottom whitespace); rewrite BOTH outer-path `d`s to the same rounded
   rect (radius 6); re-span the dividers — horizontal name divider to the full
   new width, vertical column separator down to the new bottom — while
   **preserving the `<g class="divider">` wrapper** (invisible `stroke="none"`
   fill path untouched, only the visible rough.js stroke rewritten).
2. **`attachEdgesAtMidpoints`** — build a map of box key `NAME#idx` → global
   bbox from the (already-fixed) node groups; for each `relationshipLine`,
   parse both entity ids out of `data-id`, then **rank-based** attachment:
   same rank (|cy diff| < 1) → left/right edge midpoints; different ranks →
   bottom/top edge midpoints. (Nearest-midpoint snapping was unreliable once
   boxes are resized — an old inside-box endpoint could end up closest to the
   wrong edge.) Markers move with the endpoints automatically (`orient="auto"`).
3. **`routeEdges` + `roundedPolyline`** — orthogonal routing (vertical-first
   elbow when ranks differ, straight line when aligned) with **Q-arc rounded
   corners**, radius clamped per corner (`rr = min(r, li/2, lo/2)`) so short
   middle segments don't produce overlapping double-back arcs.
4. **`normalizeViewBox`** — union of all node global bbox corners, relLine `d`
   points and finite translates; pad 8; replace `viewBox` and set
   `max-width: none`.

Order matters: boxes are fixed first so attachment sees final geometry.

## Wiring

- `src/lib/mermaid.ts`: unchanged (`el.innerHTML = applyErShapeFixes(svg)`).
- `tools/er-render.mjs`: imports the same `.ts` module directly (Node 24 strips
  types), so harness and app share one source of truth.

## Verification (2026-12-12)

- `npx vitest run` — **17/17** pass (11 existing detect/debounce + 8 new in
  `src/lib/er-shapes.test.ts`: no-op for non-ER; 207×92 growth top-anchored;
  both outer paths collapsed to one rounded rect; dividers re-spanned with
  wrappers preserved and fill paths untouched; straight vertical/horizontal
  midpoint attachment; rounded elbow with clamped Q radius; viewBox
  recomputed + `max-width: none`).
- `cargo test --lib` — 7/7 (unchanged).
- `npm run build` — clean (`✓ built`).
- Headless harness on `notes/sample.mermaid` — boxes 207×92 rounded (r=6);
  relationship endpoints on edge midpoints; elbows rounded with clamped radius;
  viewBox `-70.5 -26.75 480 316.625` with `max-width: none`; **12/12** divider
  groups preserved, horizontals span ±103.5, vertical separator runs to the new
  bottom (y 63.875).