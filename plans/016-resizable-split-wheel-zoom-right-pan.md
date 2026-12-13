# Plan 016 — Resizable split, wheel zoom, right-click pan

## Request

1. The editor/preview divider must be draggable to resize the panes.
2. Mouse scrolling (wheel) on the preview panel changes the zoom level.
3. The user can grab and pan the preview panel by holding right click.

## Design

### 1. Resizable split (`Editor.tsx`, `styles.css`)

- The 1px `.divider` becomes a 6px `.split-divider` hit area (renamed so it can
  never collide with mermaid's own `<g class="divider">` inside rendered SVGs)
  with a centred 1px visual line, `cursor: col-resize`, accent-coloured on
  hover/drag.
- `Editor` holds `splitPct` state (default 50). The code pane gets
  `flex: none; width: <pct>%`; the preview pane keeps `flex: 1`.
- Pointer-captured drag on the divider: `pointerdown` captures, `pointermove`
  computes pct from the `.split` bounding rect, clamped to
  `[MIN_SPLIT_PCT=15, MAX_SPLIT_PCT=85]`; `pointerup/cancel` releases.
- While dragging, `.split.dragging .pane { pointer-events: none; user-select:
  none; }` so CodeMirror/preview cannot steal the pointer or select text.
- DECISION: no localStorage persistence — the request is interactive resize
  only; keeping the split in component state avoids a storage schema decision.

### 2. Wheel zoom (`Preview.tsx`, `src/lib/viewport.ts`)

- Pure helpers in `src/lib/viewport.ts` (unit-tested):
  - `clampSplitPct`, `clampZoom`, constants `MIN_ZOOM=0.25`, `MAX_ZOOM=4`
    (same range as the existing toolbar buttons),
    `ZOOM_WHEEL_SENSITIVITY=0.0015` (one 100px notch ≈ 16% zoom).
  - `zoomAt(zoom, deltaY, ox, oy, scrollX, scrollY)` — cursor-anchored zoom:
    returns the next zoom plus the scroll offsets that keep the content point
    under the cursor fixed (`scroll' = (scroll + o) * k − o`, `k = z'/z`).
- The wheel listener is attached natively with `{ passive: false }` (React's
  synthetic `onWheel` is passive at the root, so `preventDefault` would not
  stick) and calls `preventDefault` so the pane never page-scrolls.
- Zoom state lives in a ref + state pair; the scroll correction is applied in
  `useLayoutEffect` after the transform re-render, from a pending ref.
- DECISION: plain wheel = zoom (no Ctrl required), per the request; scrolling
  the diagram is then done by right-click pan (feature 3). Toolbar +/− buttons
  keep working and stay in sync via the same `applyZoom` helper.

### 3. Right-click pan (`Preview.tsx`, `styles.css`)

- On `.preview-scroll`: `pointerdown` with `button === 2` records the start
  client position and current scroll, captures the pointer, and sets a
  `panning` flag; `pointermove` scrolls by the inverse delta; `pointerup` /
  `pointercancel` ends it. `onContextMenu` is prevented so no menu flashes.
- `.preview-scroll.panning { cursor: grabbing; }`.
- `setPointerCapture` is wrapped in try/catch (jsdom and some webview builds
  throw for unknown pointer ids).

## Tests

- `src/lib/viewport.test.ts`: clamp bounds, NaN guards, `zoomAt` anchoring
  math (cursor point invariant), sensitivity direction (deltaY<0 zooms in).
- `src/components/Preview.test.tsx` (jsdom, `renderMermaid` mocked):
  wheel event raises zoom and adjusts `scrollLeft/scrollTop` per the anchor
  math; right-button drag pans by the inverse delta; context menu prevented.

## Verify

- `npx vitest run`, `npx tsc --noEmit`, `npx vite build`.
- Manual in the running app: drag divider (clamps at 15%/85%), wheel over the
  preview zooms around the cursor, right-drag pans, no context menu.

## Results

- `npx vitest run` 57/57 pass (8 new `viewport` unit tests + 6 new `Preview`
  jsdom interaction tests: wheel-up/down anchoring, preventDefault, right-drag
  pan math, left-drag ignored, context menu suppressed). One initial failure:
  the NaN guard used `!Number.isFinite`, which also caught ±Infinity; switched
  to `Number.isNaN` so infinities clamp to the bounds as expected.
- `npx tsc --noEmit` clean; `npx vite build` clean.
- Vite HMR applied Editor/Preview/styles updates to the running app.