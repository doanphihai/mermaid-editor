# Plan 013 — JetBrains Mono typography + STANDOFF box-side clearance

Two changes, done together because the font switch re-baselines all ER geometry
and immediately exposed the box-side hug the connector fix targets.

## Change 1 — JetBrains Mono (replaces Noto Sans from plan 012)

User request: *"Change to use JetBrains Mono as text font."* Applies to both the
rendered diagram text and the app UI, offline-safe in Tauri.

- `@fontsource/jetbrains-mono` replaces `@fontsource/noto-sans` (uninstalled).
- `src/main.tsx`: import `400.css`, `500.css`, `700.css`.
- `src/styles.css`: body font `"JetBrains Mono", "Cascadia Code", Consolas, monospace`.
- `src/lib/er-theme.ts`: `ER_THEME_VARIABLES.fontFamily = '"JetBrains Mono", monospace'`.
- `src/lib/mermaid.ts`: `mermaidConfig` top-level `fontFamily` also set to
  `"JetBrains Mono", monospace` (mermaid emits `--mermaid-font-family` from the
  top-level config, not themeVariables — both hooks must be set, per plan 012).

JetBrains Mono is monospace, so the CSS fallback is `monospace` (not `sans-serif`).
The headless harness does not load the real font (font-load races mermaid text
measurement); the monospace fallback is an acceptable faithful proxy.

**Re-baseline:** the font change alters text metrics → entity box sizes → all ER
geometry. Rebuilt `tools/elk-full-page.js`, re-rendered headless Edge, extracted
`tools/elk-full.svg` (SVG emits `font-family:"JetBrains Mono",monospace`).

## Change 2 — STANDOFF 16 → 28 (no connector hugs a box side)

User-confirmed violation: a connector's middle segment runs flush along a box
side it does not attach to (the original flight_chunk→plume up chunk_site's left
edge). Boxes are HARD obstacles in `astarRoute` — non-attached boxes inflated by
`STANDOFF`, attached by `ENDPOINT_CLEAR` (2px). The hug sat exactly at the
STANDOFF floor, so a soft penalty alone could not push it further; the fix is to
raise `STANDOFF`, which drives both the A* obstacle inflation and the
`clearCorridors` box-nudge.

- `src/lib/er-shapes.ts`: `STANDOFF = 28` (was 16).
- No unit test pinned the old value; `verify-overlap.mjs` now reads its pad from
  argv so it can check the new floor.

**Result on the re-baselined SVG:** the two 16px and one 17px hugs are gone;
every non-attached box clearance is now ≥28px (the new floor). No geometry
regressions — see verification below.

## Verification (on the STANDOFF=28 re-render)

- `gap-all.mjs` PASS: horizontal flight_chunk↔observable_site 216.0px, vertical
  plume↔plume_site 126.3px (targets ≥216 / ≥121).
- `geom-check.mjs` clean: 0 corners within 12px of an endpoint, global min corner
  dist 14.5, 0 standoff<16 violations, plume_site nearest 126px.
- `hug-scan.mjs`: tightest non-attached hug is now 28px (was 16px).
- `par-scan.mjs` (plan-011 60px parallel floor): improved from 6 accepted
  residuals to 2 (39.98px, 51.35px — minor chunk_site-hub cases).
- `edge-pairs.mjs`: only 8px hop-arc crossings (by design) and shared-endpoint
  convergences.
- `vitest run`: 42/42 pass (30 in er-shapes.test.ts).
- `tsc --noEmit`: clean. `vite build`: succeeds, bundles jetbrains-mono
  400/500/700 woff2, no Noto Sans remains.
