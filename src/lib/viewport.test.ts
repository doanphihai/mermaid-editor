import { describe, it, expect } from "vitest";
import {
  MIN_SPLIT_PCT,
  MAX_SPLIT_PCT,
  MIN_ZOOM,
  MAX_ZOOM,
  clampSplitPct,
  clampZoom,
  zoomAt,
} from "./viewport";

describe("clampSplitPct", () => {
  it("passes through values inside the bounds", () => {
    expect(clampSplitPct(50)).toBe(50);
    expect(clampSplitPct(MIN_SPLIT_PCT)).toBe(MIN_SPLIT_PCT);
    expect(clampSplitPct(MAX_SPLIT_PCT)).toBe(MAX_SPLIT_PCT);
  });
  it("clamps to the bounds", () => {
    expect(clampSplitPct(5)).toBe(MIN_SPLIT_PCT);
    expect(clampSplitPct(120)).toBe(MAX_SPLIT_PCT);
    expect(clampSplitPct(-Infinity)).toBe(MIN_SPLIT_PCT);
    expect(clampSplitPct(Infinity)).toBe(MAX_SPLIT_PCT);
  });
  it("is NaN-safe", () => {
    expect(clampSplitPct(NaN)).toBe(50);
  });
});

describe("clampZoom", () => {
  it("clamps to [MIN_ZOOM, MAX_ZOOM]", () => {
    expect(clampZoom(0.01)).toBe(MIN_ZOOM);
    expect(clampZoom(MAX_ZOOM + 1)).toBe(MAX_ZOOM);
    expect(clampZoom(1.5)).toBe(1.5);
  });
  it("is NaN-safe", () => {
    expect(clampZoom(NaN)).toBe(1);
  });
});

describe("zoomAt", () => {
  it("zooms in on negative deltaY and out on positive", () => {
    const up = zoomAt(1, -100, 0, 0, 0, 0);
    const down = zoomAt(1, 100, 0, 0, 0, 0);
    expect(up.zoom).toBeGreaterThan(1);
    expect(down.zoom).toBeLessThan(1);
  });

  it("keeps the content point under the cursor fixed", () => {
    // Cursor at viewport (300, 200) with the container scrolled to (50, 25).
    // Content point under it: (350, 225). After zooming, that content point
    // must still map to viewport (300, 200).
    const res = zoomAt(1.5, -120, 300, 200, 50, 25);
    const k = res.zoom / 1.5;
    const cx = 50 + 300;
    const cy = 25 + 200;
    // Content point maps back to the cursor after the new scroll:
    expect(res.scrollX + 300).toBeCloseTo(cx * k, 6);
    expect(res.scrollY + 200).toBeCloseTo(cy * k, 6);
  });

  it("is a no-op zoom-wise at the clamp bounds", () => {
    const atMax = zoomAt(MAX_ZOOM, -100, 10, 10, 0, 0);
    expect(atMax.zoom).toBe(MAX_ZOOM);
    const atMin = zoomAt(MIN_ZOOM, 100, 10, 10, 0, 0);
    expect(atMin.zoom).toBe(MIN_ZOOM);
  });

  it("scales scroll by the zoom ratio (cursor at origin, no scroll)", () => {
    // o = 0 → scroll' = scroll * k. With scroll (100, 40) and k > 1 the
    // scroll grows proportionally.
    const res = zoomAt(1, -100, 0, 0, 100, 40);
    const k = res.zoom;
    expect(res.scrollX).toBeCloseTo(100 * k, 6);
    expect(res.scrollY).toBeCloseTo(40 * k, 6);
  });
});