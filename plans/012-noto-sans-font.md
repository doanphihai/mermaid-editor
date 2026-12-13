# Plan 012 — Noto Sans typography + mermaid theme-reset fix

User request: *"use the Noto Sans font to render texts."* Applies to **both** the
rendered diagram text and the app UI, and must work **offline** in Tauri.

## Change 1 — bundle Noto Sans locally

`@fontsource/noto-sans@5.3.1` (offline-safe; no Google Fonts CDN dependency).

- `src/main.tsx`: import `400.css`, `500.css`, `700.css` before `styles.css`.
  400 = body/diagram text, 500 = medium, 700 = entity names & headers.
- `src/styles.css`: body font is now `"Noto Sans", "Segoe UI", system-ui, sans-serif`.
- `src/lib/er-theme.ts`: `ER_THEME_VARIABLES` gains `fontFamily: '"Noto Sans", sans-serif'`
  so mermaid emits `#mmd-N{font-family:"Noto Sans",sans-serif;…}` on the SVG.

## Change 2 — theme-reset bug (pre-existing, found while wiring the font)

mermaid's `initialize()` **resets siteConfig to defaults** and merges only *that*
call's options (verified in `node_modules/mermaid/dist/chunks/mermaid.core/chunk-DU6HZSFF.mjs`,
`setSiteConfig` / `saveConfigFromInitialize`). The per-render
`mermaid.initialize({ layout })` in `renderMermaid` was therefore wiping the
`themeVariables` set by `init()` — **the grayscale ER theme had never actually
applied**.

Fix: new `mermaidConfig(layout)` helper in `src/lib/mermaid.ts` returns the full
config (themeVariables + top-level `fontFamily`); both `init()` and the per-render
call use it.

Two font hooks are required because mermaid emits them from different places:

- top-level `config.fontFamily` → CSS custom property `--mermaid-font-family`
  (used by the trebuchet fallback chain);
- `themeVariables.fontFamily` → the `#mmd-N{font-family:…}` rule on the SVG root.

Setting only one leaks trebuchet through the other.

## Verification

Harness re-rendered (`tools/elk-full.svg`, Noto Sans + grayscale):

- 0 × trebuchet, 0 × default purple (`#ECECFF` / `#9370DB`).
- `#mmd-1{font-family:"Noto Sans",sans-serif;…}` present.
- `--mermaid-font-family:"Noto Sans",sans-serif` present.
- entity fill `#ffffff`, stroke `#1a1a1a` present.
- Green `#2e7d32` entity stroke is **expected**: `classDef core stroke:#2e7d32`
  at `notes/big-er.mermaid` line 247 (reference render uses the same color).

Font metrics differ from trebuchet, so the full geometry suite was re-run against
the new SVG (viewBox `-481.812 -661.25 3009.762 5419.25`):

- `gap-all.mjs` → exit 0 (min h-gap 216.0, min v-gap 121.0).
- `geom-check.mjs` → exit 0 (0 corner/standoff violations).
- `verify-overlap.mjs` pad=16 → exit 0 (pad=2 flags = expected endpoint attachments).
- `edge-pairs.mjs` → min 8.00 px = hop-arc crossings (by design), same coords as
  the plan-011 baseline.
- `gap-scan.mjs` → all pairs above floors; `<==` flags are boundary artifacts.
- Documented pinned cases survive: plume↔flight_line still the 4-corner zigzag;
  the 47.38 px pinned pair unchanged.
- `vitest` → 42/42. `tsc --noEmit` → clean.