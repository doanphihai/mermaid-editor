/// Pure geometry helpers for the editor viewport: split-pane dragging and
/// cursor-anchored preview zoom. Kept free of DOM/React so they are trivially
/// unit-testable (see viewport.test.ts).

/// Split-pane bounds, as a percentage of the split container's width.
export const MIN_SPLIT_PCT = 15;
export const MAX_SPLIT_PCT = 85;

/// Zoom bounds — same range as the preview toolbar buttons. The max is high
/// (1600%) so huge diagrams like huge-sample can be zoomed in until the
/// entity text is comfortably readable.
export const MIN_ZOOM = 0.25;
export const MAX_ZOOM = 16;

/// Exponential wheel sensitivity. One 100px wheel notch (deltaY = ±100)
/// changes zoom by a factor of exp(±0.15) ≈ ±16%.
export const ZOOM_WHEEL_SENSITIVITY = 0.0015;

/// Clamp a split percentage into [MIN_SPLIT_PCT, MAX_SPLIT_PCT]; NaN-safe.
export function clampSplitPct(pct: number): number {
  if (Number.isNaN(pct)) return 50;
  return Math.min(MAX_SPLIT_PCT, Math.max(MIN_SPLIT_PCT, pct));
}

/// Clamp a zoom factor into [MIN_ZOOM, MAX_ZOOM]; NaN-safe.
export function clampZoom(z: number): number {
  if (Number.isNaN(z)) return 1;
  return Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, z));
}

/// Result of a cursor-anchored zoom step.
export interface ZoomResult {
  /// The new zoom factor (already clamped).
  zoom: number;
  /// Scroll offsets that keep the content point under the cursor fixed.
  scrollX: number;
  scrollY: number;
}

/// Compute the next zoom + scroll offsets so the content point under
/// (ox, oy) — viewport-relative cursor coordinates — stays under the cursor
/// after the zoom change. `scrollX/scrollY` are the container's current
/// scroll offsets; `zoom` the current zoom factor.
///
/// Content coordinate of the cursor: c = scroll + o. After zooming by
/// k = z'/z the same content point sits at c*k, so the scroll must become
/// c*k − o to keep it under the cursor.
export function zoomAt(
  zoom: number,
  deltaY: number,
  ox: number,
  oy: number,
  scrollX: number,
  scrollY: number
): ZoomResult {
  const next = clampZoom(zoom * Math.exp(-deltaY * ZOOM_WHEEL_SENSITIVITY));
  const k = next / zoom;
  return {
    zoom: next,
    scrollX: (scrollX + ox) * k - ox,
    scrollY: (scrollY + oy) * k - oy,
  };
}