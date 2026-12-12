# Plan 002 — ER Diagram Rendering Match

## Goal
Make ER diagrams render **exactly** like the reference PNGs in `screenshots/Rendering/`
(Connectors1, Connectors2, ER1, ER2, ER4), using the HTML fragment in
`notes/ER-Render1` as the structural reference.

## Reference analysis (authoritative targets)
The reference renders are canvas-based (1.5× DPR backing store), so pixel colours
sampled from the PNGs are the ground truth. All are pure grayscale on white.

| Element | Reference value | Source |
|---|---|---|
| Entity box fill | `#FFFFFF` (white) | ER2/ER4 interior |
| Entity box border / text | `#1A1A1A` (26,26,26) | ER2 border + label pixels |
| Relationship line / marker | `#333333` (51) core, `#5F5F5F` AA shoulder | ER2 vertical connector |
| Relationship label background | `#FFFFFF` | ER2 label area |
| Horizontal attribute-row separators | **none** | ER2 attribute area scan |
| Header rule (under entity name) | present, `#1A1A1A` | ER2 y=88 |
| Vertical column separators | present, `#1A1A1A` core | ER2 x=146, x=261 |

Scan method: PIL row/column dark-pixel density (`er-analyze.py`, `er-rowscan.py`,
`er-vlines.py`). ER2 attribute area (y 88–177, x 68–377) contains exactly one
horizontal line — the header rule at y=88 — and two vertical column separators
at x=146 / x=261. No inter-row horizontal rules exist.

## Approach
mermaid drives ER styling from **generic theme variables**, not ER-specific ones
(verified in `node_modules/mermaid/dist/chunks/mermaid.esm/erDiagram-6YDDKGIG.mjs`,
`getStyles` ~1498–1583):

- `.entityBox` → `fill: mainBkg`, `stroke: nodeBorder`
- `.relationshipLine` / `.marker` → `stroke: lineColor`
- labels → `textColor` / `edgeLabelBackground` / `erEdgeLabelBackground`
- `.relationshipLabelBox` → `tertiaryColor`

So the match is achieved by setting `themeVariables` at `mermaid.initialize`
(`ER_THEME_VARIABLES` in `src/lib/er-theme.ts`), applied to **all** diagram types
so every diagram stays in the same grayscale language.

Theme variables cannot express *structure*, so a small CSS override
(`ER_CSS`, also in `src/lib/er-theme.ts`) handles the one structural difference:

- mermaid draws each attribute row as a stroked rectangle
  (`.row-rect-odd` / `.row-rect-even`, all four sides). The top/bottom edges of
  consecutive rows are the horizontal row separators.
- The reference has **no** row separators but **does** keep the header rule and
  vertical column separators (those live in `.divider` groups) and the box
  outline (`.outer-path`).
- Therefore: hide `.row-rect-odd` / `.row-rect-even`, scoped to `.erDiagram`
  (the class mermaid puts on the ER svg root) so other diagram types are
  untouched. `.divider` and `.outer-path` are left intact.

## Wiring
- `src/lib/er-theme.ts` — `ER_THEME_VARIABLES` + `ER_CSS` (single source of truth).
- `src/lib/mermaid.ts` — `init()` passes `themeVariables: ER_THEME_VARIABLES` and
  injects `ER_CSS` once as `<style id="mermaid-er-overrides">`.
- `tools/er-render.mjs` — headless jsdom harness that renders ER and prints the
  SVG; mirrors the same theme + CSS for offline verification.

## Verification
1. `node tools/er-render.mjs` → SVG contains `.entityBox{fill:#ffffff;stroke:#1a1a1a;}`,
   `.relationshipLine{stroke:#333333;}`, `.row-rect-odd`/`.row-rect-even` groups
   (hidden by CSS), and `.divider` groups (header rule + column separators kept).
2. `cargo test --lib`, `npx vitest run`, `npm run build` all green.
3. Visual: rendered ER compared against `screenshots/Rendering/ER2.png` /
   `ER4.png` — box fill/border/text, connector colour, and absence of row
   separators match.
