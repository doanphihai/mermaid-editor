/// Unit tests for ER shape post-processing (plans/003, plans/004).
///
/// Fixtures mimic the markup mermaid 11.17 emits for ER diagrams:
///  - each entity is a `<g class="node" id="…-entity-NAME-idx" transform="translate(x,y)">`
///    containing a `<g class="outer-path">` (fill path + border path, both the
///    same sharp rect) plus `<g class="divider">` groups (invisible fill path +
///    visible rough.js stroke path),
///  - relationship lines are `<path class="relationshipLine" data-id="id_entity-A-i_entity-B-j_n">`.
///
/// The post-processor (src/lib/er-shapes.ts) must:
///  1. be a no-op for non-ER diagrams,
///  2. grow small boxes to a 207x92 minimum, top edge fixed (growth downward),
///  3. round every box corner (radius 6) on both outer-path paths,
///  4. re-span dividers to the new extents (horizontals full width, vertical
///     column separator down to the new bottom),
///  5. snap relationship endpoints to edge midpoints (rank-based), round elbows
///     with the elbow direction following the attachment direction,
///  6. recompute the viewBox and drop the clipping max-width.
import { describe, it, expect } from "vitest";
import { applyErShapeFixes } from "./er-shapes";

/// A sharp rect used for both the fill and border path of a small entity box
/// (150 x 56.25 local units) — smaller than the 207x92 minimum, so it must grow.
const SMALL_BOX = "M-75 -28.125 L75 -28.125 L75 28.125 L-75 28.125 Z";

/// One entity node group. `dividers` adds the horizontal name divider and the
/// vertical column separator so divider re-spanning can be asserted.
function node(id: string, tx: number, ty: number, dividers = false): string {
  const div = dividers
    ? `<g class="divider"><path d="M-75 -9.375 L75 -9.375" stroke="none" fill="#ffffff"/><path d="M-75 -9.375 L75 -9.375" stroke="#1a1a1a"/></g>` +
      `<g class="divider"><path d="M-50 -9.375 L-50 28.125" stroke="none" fill="#ffffff"/><path d="M-50 -9.375 L-50 28.125" stroke="#1a1a1a"/></g>`
    : "";
  return (
    `<g class="node" id="${id}" transform="translate(${tx},${ty})">` +
    `<g class="outer-path">` +
    `<path d="${SMALL_BOX}" fill="#ffffff" stroke="none"/>` +
    `<path d="${SMALL_BOX}" stroke="#1a1a1a" fill="none"/>` +
    `</g>${div}</g>`
  );
}

/// Two entities on different ranks sharing a centre x (vertical attachment) plus
/// one on the same rank to the right (horizontal attachment). The first node
/// carries dividers.
const ER_SVG =
  `<svg class="erDiagram" viewBox="0 0 200 200" style="max-width:200px">` +
  node("er-entity-CUSTOMER-0", 100, 50, true) +
  node("er-entity-ORDER-1", 100, 250) +
  node("er-entity-PRODUCT-2", 400, 50) +
  `<path class="relationshipLine" data-id="id_entity-CUSTOMER-0_entity-ORDER-1_0" d="M100,78 L100,222" stroke="#333" fill="none"/>` +
  `<path class="relationshipLine" data-id="id_entity-CUSTOMER-0_entity-PRODUCT-2_1" d="M175,50 L325,50" stroke="#333" fill="none"/>` +
  `</svg>`;

describe("applyErShapeFixes", () => {
  it("is a no-op for non-ER diagrams", () => {
    const svg = `<svg class="flowchart"><g class="node"><g class="outer-path"><path d="${SMALL_BOX}"/></g></g></svg>`;
    expect(applyErShapeFixes(svg)).toBe(svg);
  });

  it("grows a small box to the 207x92 minimum, top edge fixed", () => {
    const out = applyErShapeFixes(ER_SVG);
    const d = /<g class="outer-path"[\s\S]*?<path[^>]*\bd="([^"]*)"/.exec(out)![1];
    // Top edge stays at the original y0 = -28.125 (top-anchored growth).
    expect(d).toContain("M-97.5 -28.125");
    // New half-width 103.5 (= 207/2) and new bottom 63.875 (= -28.125 + 92).
    expect(d).toContain("Q103.5 -28.125 103.5 -22.125");
    expect(d).toContain("L103.5 57.875");
    expect(d).toContain("Q103.5 63.875 97.5 63.875");
    expect(d.endsWith("Z")).toBe(true);
  });

  it("rounds both outer-path paths to the same rounded rect", () => {
    const out = applyErShapeFixes(ER_SVG);
    const body = /<g class="outer-path">([\s\S]*?)<\/g>/.exec(out)![1];
    const ds = [...body.matchAll(/\bd="([^"]*)"/g)].map((m) => m[1]);
    expect(ds.length).toBe(2);
    expect(ds[0]).toBe(ds[1]); // fill and border collapse to one shape
    expect(ds[0]).toContain("Q"); // rounded corners present
  });

  it("re-spans dividers to the new box extents", () => {
    const out = applyErShapeFixes(ER_SVG);
    // Horizontal name divider spans the full new width (-103.5 .. 103.5).
    expect(out).toContain('d="M-103.5 -9.375 L103.5 -9.375"');
    // Vertical column separator runs down to the new bottom (63.875).
    expect(out).toContain('d="M-50 -9.375 L-50 63.875"');
    // The invisible fill paths (stroke="none") are left at their old extents.
    expect(out).toContain('d="M-75 -9.375 L75 -9.375" stroke="none"');
  });

  it("snaps a different-rank relationship to a straight vertical midpoint line", () => {
    const out = applyErShapeFixes(ER_SVG);
    const d = /data-id="id_entity-CUSTOMER-0_entity-ORDER-1_0"[^>]*\bd="([^"]*)"/.exec(out)![1];
    // CUSTOMER bottom-centre (100, 113.875) -> ORDER top-centre (100, 221.875).
    expect(d).toBe("M100 113.875 L100 221.875");
  });

  it("snaps a same-rank relationship to a straight horizontal midpoint line", () => {
    const out = applyErShapeFixes(ER_SVG);
    const d = /data-id="id_entity-CUSTOMER-0_entity-PRODUCT-2_1"[^>]*\bd="([^"]*)"/.exec(out)![1];
    // CUSTOMER right-centre (203.5, 67.875) -> PRODUCT left-centre (296.5, 67.875).
    expect(d).toBe("M203.5 67.875 L296.5 67.875");
  });

  it("rounds the elbow of a diagonal (different rank, different x) relationship", () => {
    const svg =
      `<svg class="erDiagram" viewBox="0 0 200 200">` +
      node("er-entity-A-0", 100, 50) +
      node("er-entity-D-1", 250, 250) +
      `<path class="relationshipLine" data-id="id_entity-A-0_entity-D-1_0" d="M100,78 L250,222" stroke="#333" fill="none"/>` +
      `</svg>`;
    const out = applyErShapeFixes(svg);
    const d = /data-id="id_entity-A-0_entity-D-1_0"[^>]*\bd="([^"]*)"/.exec(out)![1];
    // Different ranks -> vertical attachment -> vertical-first elbow at the
    // mid-rank y (167.875), both corners rounded with radius 6.
    expect(d).toBe(
      "M100 113.875 L100 161.875 Q100 167.875 106 167.875 L244 167.875 Q250 167.875 250 173.875 L250 221.875"
    );
  });

  it("routes a wide-but-shallow different-rank gap vertically, not along the box edges", () => {
    // Regression for the ORDER->LINE_ITEM case: 120px across, only 8px down.
    // Routing by aspect ratio ran the line horizontally ALONG both box edges
    // (parallel start/end segments skimming the boxes). The elbow direction must
    // follow the attachment direction: bottom/top attachments leave/arrive
    // vertically, with the elbow in the middle of the rank gap.
    const svg =
      `<svg class="erDiagram" viewBox="0 0 200 200">` +
      node("er-entity-A-0", 100, 50) +
      node("er-entity-B-1", 220, 150) +
      `<path class="relationshipLine" data-id="id_entity-A-0_entity-B-1_0" d="M100,78 L220,140" stroke="#333" fill="none"/>` +
      `</svg>`;
    const out = applyErShapeFixes(svg);
    const d = /data-id="id_entity-A-0_entity-B-1_0"[^>]*\bd="([^"]*)"/.exec(out)![1];
    // A bottom-centre (100, 113.875) -> B top-centre (220, 121.875); elbow at
    // mid-y 117.875 with radius clamped to 2 (segments are only 4px long).
    expect(d).toBe(
      "M100 113.875 L100 115.875 Q100 117.875 102 117.875 L218 117.875 Q220 117.875 220 119.875 L220 121.875"
    );
  });

  it("recomputes the viewBox from real content and drops max-width", () => {
    const out = applyErShapeFixes(ER_SVG);
    // Content spans x -3.5..503.5, y 21.875..313.875; pad 8 -> -11.5 13.875 523 308.
    expect(out).toContain('viewBox="-11.5 13.875 523 308"');
    expect(out).toContain("max-width: none");
    expect(out).not.toContain("max-width:200px");
  });
});