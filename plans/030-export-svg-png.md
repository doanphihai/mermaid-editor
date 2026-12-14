# Plan 030 — Export to SVG and PNG (native save, 2× PNG, opaque background)

## Problem

The toolbar already has "Export SVG" / "Export PNG" buttons, but the
implementation (`exportSvg` in `src/lib/mermaid.ts`) is a placeholder-grade
blob download with four real gaps:

1. **No native save dialog.** It clicks an `<a download>` anchor. Inside the
   Tauri webview that is not a reliable save path (no "Save as…" dialog, file
   lands in the default download dir or is silently dropped). The app already
   ships `@tauri-apps/plugin-dialog` (used for Open…), which has `save()`.
2. **PNG is 1× and transparent.** Canvas size comes from `img.naturalWidth`
   (often the CSS-clamped size) with an arbitrary 1200×800 fallback, and the
   PNG has no background — it looks broken on dark-themed viewers because the
   preview background (`--bg` #FBFAF7) is not painted.
3. **SVG serialization is not standalone-safe.** mermaid's SVG can lack
   `xmlns` and explicit `width`/`height`; opened outside the app it may not
   render or may scale to the viewport.
4. **No error surfacing.** `exportSvg` returns silently when there is no SVG
   and rejects unhandled on image-load failure; the toolbar button does not
   catch.

## Design

New module `src/lib/export.ts` (no mermaid import, so it is unit-testable):

- `EXPORT_SCALE = 2` — PNG rendered at 2× for crisp text.
- `EXPORT_BG = "#FBFAF7"` — matches `--bg`; PNG is filled with it first.
- `svgSource(svg)` — `XMLSerializer` output, plus: ensure `xmlns`, and set
  explicit `width`/`height` attributes from the `viewBox` when missing.
- `pngSize(svg, scale)` — `{w, h}` from `viewBox` (preferred), else
  `getBoundingClientRect`, else 1200×800 fallback; multiplied by `scale`.
- `svgBlob(el)` / `pngBlob(el)` — build the Blob from `.preview-body`'s svg.
- `downloadBlob(blob, name)` — browser fallback (moved from mermaid.ts).
- `exportDiagram(el, asPng, name)` — orchestration:
  - build blob;
  - if running in Tauri (`window.__TAURI_INTERNALS__` present):
    `pickSaveFile(defaultName, filter)` → `saveExport(path, bytes)`;
  - else fall back to `downloadBlob`.
  - throws on missing svg / image-load failure so the caller can log.

Supporting changes:

- `src/lib/filedialog.ts`: `pickSaveFile(defaultName, ext)` using dialog
  `save()`; `null` on cancel (same never-throws contract as `pickMermaidFile`).
- `src/lib/tauri.ts`: `saveExport(path, data: number[])` → `save_export`.
- `src-tauri/src/lib.rs`: `#[tauri::command] fn save_export(path: String,
  data: Vec<u8>) -> Result<(), String>` writing raw bytes; registered in
  `generate_handler!`.
- `src/lib/mermaid.ts`: remove `exportSvg` + `downloadBlob` (superseded).
- `src/components/Editor.tsx`: `doExport` calls `exportDiagram(...)` and
  catches into `log`.

## Tests

- `src/lib/export.test.ts` (new): `svgSource` adds xmlns + width/height from
  viewBox and leaves existing attrs alone; `pngSize` scales viewBox and falls
  back to 1200×800.
- `src/components/Editor.test.tsx`: mock `../lib/export` (exportDiagram);
  clicking Export SVG/PNG calls it with the `.preview-body` element, the right
  flag and the diagram name.

## Verification

`npx tsc --noEmit`, `npm test`, `npm run build`; commit (no big.mermaid
artifacts).

## Post-implementation fix

First real run of Export PNG failed in the app log with
`SecurityError: Failed to execute 'toBlob' … Tainted canvases may not be
exported`. Cause: in the Tauri webview (WebView2) an SVG drawn to canvas from
a `blob:` URL taints the canvas. Fix in `pngBlob`: load the SVG via a
`data:image/svg+xml;charset=utf-8,` + `encodeURIComponent(source)` URL instead
of `URL.createObjectURL` — data URLs are same-origin and never taint.

## Out of scope

- Font embedding in SVG (JetBrains Mono stays a `font-family` reference;
  documented limitation).
- Export of the Home screen or multiple diagrams at once.