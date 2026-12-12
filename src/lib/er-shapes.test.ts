/// Unit tests for ER shape post-processing (plans/003).
///
/// Fixtures mimic the exact markup mermaid 11.17 emits for ER diagrams:
///  - entity boxes are `<g class="outer-path">` with a fill path (sharp rect)
///    and a border path (collinear cubics),
///  - relationship lines are `<path class="relationshipLine">` basis beziers.
import { describe, it, expect } from "vitest";
import { applyErShapeFixes } from "./er-shapes";

const ER_SVG = `<svg class="erDiagram" viewBox="0 0 200 200">
<g class="outer-path" transform="translate(100,50)">
<path d="M-75 -37.5 L75 -37.5 L75 37.5 L-75 37.5" fill="#ffffff" stroke="none"/>
<path d="M-75 -37.5 C-75 -37.5 -75 -37.5 -75 -12.5 C-75 12.5 -75 12.5 -75 37.5 C-75 37.5 0 37.5 0 37.5 C0 37.5 75 37.5 75 37.5 C75 37.5 75 12.5 75 12.5 C75 -12.5 75 -12.5 75 -37.5 C75 -37.5 0 -37.5 0 -37.5 C0 -37.5 -75 -37.5 -75 -37.5" stroke="#1a1a1a" fill="none" stroke-width="1.3"/>
</g>
<g class="divider"><path d="M-75 -12.5 L75 -12.5" stroke="#1a1a1a"/></g>
<path class="relationshipLine" d="M58,28L58,34.667C58,41.333,58,48,58,54.667L58,108" stroke="#333333" fill="none"/>
</svg>`;

describe("applyErShapeFixes", () => {
  it("is a no-op for non-ER diagrams", () => {
    const svg = `<svg class="flowchart"><g class="outer-path"><path d="M0 0 L10 0 L10 10 L0 10 Z"/></g></svg>`;
    expect(applyErShapeFixes(svg)).toBe(svg);
  });

  it("rounds entity box corners on both fill and border paths", () => {
    const out = applyErShapeFixes(ER_SVG);
    // Both paths in the outer-path group must become the same rounded rect.
    const ds = [...out.matchAll(/<path[^>]*\bd="([^"]*)"/g)].map((m) => m[1]);
    const outer = ds.filter((d) => d.includes("Q"));
    expect(outer.length).toBe(2);
    expect(outer[0]).toBe(outer[1]);
    // Radius 6: corners inset by 6 from the -75/-37.5 box edges.
    expect(outer[0]).toContain("M-69 -37.5");
    expect(outer[0]).toContain("Q75 -37.5 75 -31.5");
    expect(outer[0]).toContain("Q-75 37.5 -75 31.5");
    expect(outer[0].endsWith("Z")).toBe(true);
  });

  it("preserves the entity box bounding box", () => {
    const out = applyErShapeFixes(ER_SVG);
    const d = /<g class="outer-path"[\s\S]*?<path[^>]*\bd="([^"]*)"/.exec(out)![1];
    const nums = d.match(/-?\d+(\.\d+)?/g)!.map(Number);
    expect(Math.min(...nums)).toBe(-75);
    expect(Math.max(...nums)).toBe(75);
  });

  it("straightens aligned relationship lines to a single segment", () => {
    const out = applyErShapeFixes(ER_SVG);
    const d = /class="relationshipLine"[^>]*\bd="([^"]*)"/.exec(out)![1];
    expect(d).toBe("M58 28 L58 108");
  });

  it("routes offset relationship lines as a right-angle elbow", () => {
    const svg = ER_SVG.replace(
      'd="M58,28L58,34.667C58,41.333,58,48,58,54.667L58,108"',
      'd="M10,10L10,20C10,30,50,30,50,40L50,50"'
    );
    const out = applyErShapeFixes(svg);
    const d = /class="relationshipLine"[^>]*\bd="([^"]*)"/.exec(out)![1];
    // Vertical-first elbow at the midpoint y=30.
    expect(d).toBe("M10 10 L10 30 L50 30 L50 50");
  });

  it("leaves dividers and other paths untouched", () => {
    const out = applyErShapeFixes(ER_SVG);
    expect(out).toContain('d="M-75 -12.5 L75 -12.5"');
  });
});