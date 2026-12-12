# 005 — Diagnostics (logging, Type column, render race) + ER connector elbow fix

This plan covers four fixes made together after the ER style match (plans/002–004)
was verified: three diagnostics/robustness fixes and one geometry fix reported by
the user.

## 1. Application logging ("Syntax error in text" left no trace)

**Problem.** A "Syntax error in text" banner appeared once and could not be
traced: mermaid's own message carries no source context, and nothing was written
to disk.

**Design.**
- Rust: `append_log` / `read_log` commands write timestamped lines to
  `<app_data_dir>/editor.log` (i.e. `%APPDATA%\com.phi.mermaid-editor\editor.log`;
  Tauri keys the data dir by the identifier `com.phi.mermaid-editor`, not the
  project name).
- Frontend: `src/lib/logger.ts` sends every render/read/save trace to the console
  AND that file, fire-and-forget (never breaks a render, safe outside Tauri).
- `describeSource` logs length, escaped head (300 chars) / tail (60 chars) and an
  explicit `bom=yes` marker, because `JSON.stringify` does NOT escape U+FEFF — a
  BOM is otherwise invisible in traces.

**Result.** `editor.log` now records open/loaded/render-start/render-ok for every
diagram; the 22-case battery plus byte-level checks ruled out editor corruption,
BOM, CRLF and config as the cause of the one-off error.

## 2. Home "Type" column always showed `?`

**Root cause.** `walk` in `src-tauri/src/lib.rs` never filled `diagram_type`, and
only accepted `.mmd`, so `notes/sample.mermaid` was not even listed.

**Fix.** `walk` reads each file and runs the same `detect_diagram_type` used by
the renderer; extension filter accepts `.mmd` AND `.mermaid`. The Rust test
`lists_and_cruds_files` was extended to assert both (`.mermaid` listing + type
detection). Verified live via CDP: Home shows Type `er` for both rows.

## 3. Stale render race ("Syntax error in text" sticking after the fix)

**Root cause.** `Preview.tsx` fired `mermaid.render` per debounced change with no
generation guard: a slow render of an older (broken) source could finish AFTER a
newer (fixed) render and overwrite the DOM + error banner with the stale result.

**Fix.** Monotonic `genRef` generation counter; `renderMermaid` takes an optional
`isCurrent` guard so a superseded render skips both the DOM write and the error
banner. Render-on-change only (no re-render of unchanged sources) was already in
place.

## 4. ER connector ran parallel to the box edges (user report)

**Report.** The ORDER↔LINE_ITEM connector "starts in parallel with the orders
edge where it connects and then end in parallel with the line_items where it
ends" — i.e. the first and last segments hug the box edges instead of leaving
perpendicular to them.

**Root cause.** `routeEdges` in `src/lib/er-shapes.ts` picked the elbow by aspect
ratio (`|dy| >= |dx|` → vertical-first). ORDER→LINE_ITEM is a wide-but-shallow
gap (120px across, 8px down), so it routed horizontal-first: run ALONG ORDER's
bottom edge, drop 8px, run ALONG LINE_ITEM's top edge.

**Fix.** The elbow direction must follow the ATTACHMENT direction, not the aspect
ratio:
- New `sameRank(ba, bb)` helper is the single source of truth for the rank test
  (|cy diff| < 1), shared by `attachPoints` and the routing decision so the two
  can never disagree.
- `routeEdges(s, e, vertical)` takes the attachment direction: bottom/top
  attachments get a vertical-first elbow at the mid-rank y; left/right get the
  horizontal mirror.
- Caller passes `vertical = !sameRank(ba, bb)`.

**Verification.**
- Unit tests: the diagonal test now expects the vertical-first elbow; a new
  regression test reproduces the exact ORDER↔LINE_ITEM geometry (dx=120, dy=8)
  and asserts first/last segments are vertical with the elbow at mid-gap y
  (radius clamped to 2 by the existing per-corner clamp). 21/21 vitest pass.
- Headless harness on `notes/sample.mermaid`:
  - ORDER→LINE_ITEM: `M58 181.875 … Q58 185.875 60 185.875 L176 185.875 Q178
    185.875 178 187.875 L178 189.875` — leaves ORDER bottom-centre vertically,
    elbows at y=185.875, arrives LINE_ITEM top-centre vertically.
  - PRODUCT→LINE_ITEM mirrors it; CUSTOMER→ORDER stays a straight vertical.

## Cleanup

- Removed debug artifacts `src/rendertest.ts` + `rendertest.html` (real-browser
  render debug page) and `crlf-test.mmd` from the app workspace.
- Vite watcher ignores `src-tauri/target/**` (cargo rewrites the DLL while Vite
  watches → EBUSY kills `tauri dev`).

## Test status

- `npx vitest run`: 21/21 pass (detect 7, debounce 2, logger 3, er-shapes 9).
- `cargo test --lib`: 7/7 pass (incl. `.mermaid` listing + type detection).
- `npm run build`: clean.