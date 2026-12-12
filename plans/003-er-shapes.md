# 003 — ER shape fixes: rounded entity corners + orthogonal connectors

## Bug report

User reported two discrepancies between the app's ER output and the reference
renders in `screenshots/Rendering/`:

1. "The entities are round rectangles." → app entity boxes have **sharp**
   corners; the reference has rounded corners.
2. "The connectors are not curved but orthogonal." → app relationship lines are
   `curve: "basis"` beziers; the reference uses straight, orthogonal segments.

## Reference measurements (from pixel traces)

- **Corners**: ER2's top-left corner arc spans ~10px at the 1.5× DPR backing
  store ≈ 6.7 CSS px → radius **6** in mermaid local units.
- **Connectors**: ER2's relationship line is a straight vertical at x=222–223
  with crow's-foot markers; Connectors1/2 are straight vertical lines ending in
  three-prong crow's-feet. No elbows or curves anywhere in the reference crops.

## Root cause

mermaid v11.17.2's ER renderer (`erDiagram-*.mjs`):

- hard-codes `curve: "basis"` for relationship lines (line ~1391),
- exposes **no** corner-radius / `rx` option for entity boxes (no `rx`,
  `radius`, or `corner` matches in the chunk).

Neither is reachable via `themeVariables` or config, so both fixes must be
SVG post-processing.

## Decision

Add `src/lib/er-shapes.ts` — a pure string→string module — applied to mermaid's
output inside `renderMermaid()` before `innerHTML` assignment:

1. **`roundEntityCorners`**: for every `<g class="outer-path">` (the entity
   box group), compute the shared bounding box of its fill + border paths and
   rewrite both to the same rounded-rect path (radius 6, clamped to half the
   box size). Fill/stroke attributes are preserved.
2. **`orthogonalizeEdges`**: for every `<path class="...relationshipLine">`,
   take first/last coordinates and replace the bezier with axis-aligned
   segments: a single `L` when endpoints share an axis, else a right-angle
   elbow (vertical-first, since ER flows top-to-bottom; horizontal-first when
   the horizontal delta dominates). Endpoints — and therefore the crow's-foot
   markers — are unchanged.

Safety: the whole pass is skipped unless the SVG root carries the `erDiagram`
class, because `.outer-path` is also used by flowchart nodes and other diagram
types. Dividers (header rule, column separators) and markers are untouched.

## Wiring

- `src/lib/mermaid.ts`: `el.innerHTML = applyErShapeFixes(svg)`.
- `tools/er-render.mjs`: imports the same `.ts` module directly (Node 24 strips
  the types), so the harness and app share one source of truth — no manual
  sync for this change (unlike the er-theme constants, which stay duplicated).

## Verification (2026-12-12)

- `npx vitest run` — **15/15** pass (9 existing + 6 new in
  `src/lib/er-shapes.test.ts`: no-op for non-ER, both box paths rounded with
  identical `d`, bbox preserved, aligned lines straightened, offset lines
  elbowed, dividers untouched).
- `cargo test --lib` — 7/7 (unchanged).
- `npm run build` — clean (`✓ built in 12.26s`).
- Headless harness (`node tools/er-render.mjs`) — exit 0; output SVG shows
  **3/3** entity groups rewritten to rounded rects and both relationship lines
  as straight `M.. L..` segments (no `C` commands); 9 divider groups intact.