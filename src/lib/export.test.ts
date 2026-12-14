// @vitest-environment jsdom
/// Unit tests for the pure export helpers (plan 030): svgSource must produce
/// a standalone-safe document, pngSize must scale the viewBox and fall back
/// sanely. No mermaid involved — export.ts imports only filedialog/tauri,
/// which these tests never reach.
import { describe, it, expect } from "vitest";
import { svgSource, pngSize } from "./export";

function makeSvg(attrs: Record<string, string> = {}, viewBox?: string): SVGSVGElement {
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  for (const [k, v] of Object.entries(attrs)) svg.setAttribute(k, v);
  if (viewBox) svg.setAttribute("viewBox", viewBox);
  document.body.appendChild(svg);
  return svg;
}

describe("svgSource", () => {
  it("adds xmlns and width/height from the viewBox when missing", () => {
    const svg = makeSvg({}, "0 0 640 480");
    const out = svgSource(svg);
    expect(out).toContain('xmlns="http://www.w3.org/2000/svg"');
    expect(svg.getAttribute("width")).toBe("640");
    expect(svg.getAttribute("height")).toBe("480");
  });

  it("keeps existing width/height and xmlns untouched", () => {
    const svg = makeSvg(
      { width: "100", height: "50", xmlns: "http://www.w3.org/2000/svg" },
      "0 0 640 480"
    );
    svgSource(svg);
    expect(svg.getAttribute("width")).toBe("100");
    expect(svg.getAttribute("height")).toBe("50");
    expect(svg.getAttribute("xmlns")).toBe("http://www.w3.org/2000/svg");
  });

  it("does not invent dimensions without a viewBox", () => {
    const svg = makeSvg();
    svgSource(svg);
    expect(svg.getAttribute("width")).toBeNull();
    expect(svg.getAttribute("height")).toBeNull();
  });
});

describe("pngSize", () => {
  it("scales the viewBox by the export scale", () => {
    const svg = makeSvg({}, "0 0 640 480");
    expect(pngSize(svg, 2)).toEqual({ w: 1280, h: 960 });
  });

  it("falls back to 1200×800 scaled when there is no viewBox or rect", () => {
    const svg = makeSvg();
    // jsdom reports a zero-size rect for detached-ish layout, so this hits
    // the fallback path.
    expect(pngSize(svg, 2)).toEqual({ w: 2400, h: 1600 });
  });
});