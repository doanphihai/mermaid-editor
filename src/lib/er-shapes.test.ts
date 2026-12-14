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
///  3. round every box corner (radius 8) on both outer-path paths,
///  4. re-span dividers to the new extents (horizontals full width, vertical
///     column separator down to the new bottom),
///  5. snap relationship endpoints to edge midpoints (rank-based), round elbows
///     with the elbow direction following the attachment direction,
///  6. recompute the viewBox and drop the clipping max-width,
///  7. pin crow's-foot markers to a fixed size (viewBox + userSpaceOnUse),
///  8. re-centre edge labels on the final path's midpoint,
///  9. move the nodes group in front of edgePaths so boxes paint below lines.
import { describe, it, expect } from "vitest";
import {
  applyErShapeFixes,
  stripErNotes,
  rearrangeSides,
  arrangeCost,
  arrangeProxy,
  fanOffsets,
  groupEntities,
  countTrueCrossings,
  worstParallelGap,
  nudgeParallel,
  targetSideOrder,
  targetSideRank,
  sourceSideOrder,
  sourceSideRank,
  xminAccepts,
  type Side,
  type GBox,
} from "./er-shapes";

/// A sharp rect used for both the fill and border path of a small entity box
/// (150 x 56.25 local units) — smaller than the 207x92 minimum, so it must grow.
const SMALL_BOX = "M-75 -28.125 L75 -28.125 L75 28.125 L-75 28.125 Z";

/// One entity node group. `dividers` adds the horizontal name divider and the
/// vertical column separator so divider re-spanning can be asserted.
function node(id: string, tx: number, ty: number, dividers = false): string {
  const div = dividers
    ? // The invisible fill paths sit at mermaid's NATIVE extents (different from
      // the visible strokes' native positions here, mirroring real mermaid where
      // rough.js fills are laid out independently) — they must be re-spanned too.
      `<g class="divider"><path d="M-30 -9.375 L30 -9.375" stroke="none" fill="#ffffff"/><path d="M-75 -9.375 L75 -9.375" stroke="#1a1a1a"/></g>` +
      `<g class="divider"><path d="M-12 -9.375 L-12 28.125" stroke="none" fill="#ffffff"/><path d="M-50 -9.375 L-50 28.125" stroke="#1a1a1a"/></g>`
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
/// carries dividers. The boxes are spaced so the plan-010 minimum gaps (GAP_Y=121
/// vertical, GAP_X=216 horizontal) are already satisfied: 207-wide boxes 423 apart
/// horizontally leave exactly 216, and 92-tall boxes 213 apart vertically leave
/// exactly 121. separateBoxes therefore moves nothing and the centre-x alignment
/// (and the straight midpoint routes it implies) is preserved.
const ER_SVG =
  `<svg class="erDiagram" viewBox="0 0 200 200" style="max-width:200px">` +
  node("er-entity-CUSTOMER-0", 100, 50, true) +
  node("er-entity-ORDER-1", 100, 263) +
  node("er-entity-PRODUCT-2", 523, 50) +
  `<path class="relationshipLine" data-id="id_entity-CUSTOMER-0_entity-ORDER-1_0" d="M100,114 L100,235" stroke="#333" fill="none"/>` +
  `<path class="relationshipLine" data-id="id_entity-CUSTOMER-0_entity-PRODUCT-2_1" d="M204,68 L420,68" stroke="#333" fill="none"/>` +
  `</svg>`;

describe("applyErShapeFixes", () => {
  it("is a no-op for non-ER diagrams", () => {
    const svg = `<svg class="flowchart"><g class="node"><g class="outer-path"><path d="${SMALL_BOX}"/></g></g></svg>`;
    expect(applyErShapeFixes(svg)).toBe(svg);
  });

  it("grows a small box to the 207x92 minimum, top edge fixed", () => {
    const out = applyErShapeFixes(ER_SVG);
    const d = /<g class="outer-path"[\s\S]*?<path[^>]*\bd="([^"]*)"/.exec(out)![1];
    // Top edge stays at the original y0 = -28.125 (top-anchored growth). The
    // M point is x0 + radius = -103.5 + 8 = -95.5.
    expect(d).toContain("M-95.5 -28.125");
    // New half-width 103.5 (= 207/2) and new bottom 63.875 (= -28.125 + 92).
    // Straight edge runs from y0+r to y1-r = 55.875.
    expect(d).toContain("Q103.5 -28.125 103.5 -20.125");
    expect(d).toContain("L103.5 55.875");
    expect(d).toContain("Q103.5 63.875 95.5 63.875");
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
    // Vertical column separator runs from the title divider (y=-9.375) down to
    // the new box bottom (63.875) — not from the box top, which would cross the title.
    expect(out).toContain('d="M-50 -9.375 L-50 63.875"');
  });

  it("re-spans the invisible divider fill paths too (no phantom dividers)", () => {
    const out = applyErShapeFixes(ER_SVG);
    // The rough.js fill paths start at mermaid's native extents (-30..30 and
    // x=-12); a classDef stroke override paints them, so they must land exactly
    // on the visible dividers, not inside the resized box as phantom columns.
    const fills = [...out.matchAll(/<g class="divider"[^>]*>([\s\S]*?)<\/g>/g)]
      .flatMap((g) => [...g[1].matchAll(/<path\b[^>]*>/g)].map((m) => m[0]))
      .filter((tag) => /stroke="none"/.test(tag))
      .map((tag) => / d="([^"]*)"/.exec(tag)![1]);
    expect(fills).toContain('M-103.5 -9.375 L103.5 -9.375');
    expect(fills).toContain("M-50 -9.375 L-50 63.875");
    expect(fills.some((d) => d.includes("-30") || d.includes("-12 "))).toBe(false);
  });

  it("snaps a different-rank relationship to a straight vertical midpoint line", () => {
    const out = applyErShapeFixes(ER_SVG);
    const d = /data-id="id_entity-CUSTOMER-0_entity-ORDER-1_0"[^>]*\bd="([^"]*)"/.exec(out)![1];
    // CUSTOMER bottom-centre (100, 113.875) -> ORDER top-centre (100, 234.875).
    expect(d).toBe("M100 113.875 L100 234.875");
  });

  it("snaps a same-rank relationship to a straight horizontal midpoint line", () => {
    const out = applyErShapeFixes(ER_SVG);
    const d = /data-id="id_entity-CUSTOMER-0_entity-PRODUCT-2_1"[^>]*\bd="([^"]*)"/.exec(out)![1];
    // CUSTOMER right-centre (203.5, 67.875) -> PRODUCT left-centre (419.5, 67.875).
    expect(d).toBe("M203.5 67.875 L419.5 67.875");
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
    // Different ranks -> vertical attachment. The obstacle-aware router (plans/007)
    // leaves A's bottom-centre vertically and, because D sits far below, turns
    // horizontally at the elbow y (161.375) before dropping onto D's top-centre.
    // The plan-010 GAP_Y=121 opens the rank gap to exactly 121 (A bottom 107.375,
    // D top 228.375) and the longer END_STUB pushes the elbow well clear of both
    // marker zones. Both corners rounded with radius 8; the line never crosses a box.
    expect(d).toBe(
      "M100 107.375 L100 153.375 Q100 161.375 108 161.375 L242 161.375 Q250 161.375 250 169.375 L250 228.375"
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
    // The two boxes start 8px apart vertically; the separation pass opens that to
    // the plan-010 GAP_Y (121), then the router leaves A's bottom-centre and B's
    // top-centre vertically, the two stubs meeting at the elbow y (124.375) in the
    // middle of the rank gap. Both corners rounded with radius 8 and clear of the
    // marker zones; the line never crosses either box.
    expect(d).toBe(
      "M100 57.375 L100 116.375 Q100 124.375 108 124.375 L212 124.375 Q220 124.375 220 132.375 L220 178.375"
    );
  });

  it("recomputes the viewBox from real content and drops max-width", () => {
    const out = applyErShapeFixes(ER_SVG);
    // Content spans x -3.5..626.5, y 21.875..326.875; pad 8 -> -11.5 13.875 646 321.
    expect(out).toContain('viewBox="-11.5 13.875 646 321"');
    expect(out).toContain("max-width: none");
    expect(out).not.toContain("max-width:200px");
  });
});

describe("distributed attachment + line jumps", () => {
  /// A at top; B and C both below it on a lower rank, so both attach to A's
  /// bottom edge. B is left of C, so B's endpoint must fan to the left of C's.
  const FAN_SVG =
    `<svg class="erDiagram" viewBox="0 0 600 400">` +
    node("er-entity-A-0", 300, 50) +
    node("er-entity-B-1", 200, 300) +
    node("er-entity-C-2", 400, 300) +
    `<path class="relationshipLine" data-id="id_entity-A-0_entity-B-1_0" d="M300,114 L200,236" stroke="#333" fill="none"/>` +
    `<path class="relationshipLine" data-id="id_entity-A-0_entity-C-2_1" d="M300,114 L400,236" stroke="#333" fill="none"/>` +
    `</svg>`;

  it("fans two connectors on one edge to different points, ordered by target", () => {
    const out = applyErShapeFixes(FAN_SVG);
    const d0 = /data-id="id_entity-A-0_entity-B-1_0"[^>]*\bd="([^"]*)"/.exec(out)![1];
    const d1 = /data-id="id_entity-A-0_entity-C-2_1"[^>]*\bd="([^"]*)"/.exec(out)![1];
    const x0 = parseFloat(/^M([-\d.]+)/.exec(d0)![1]);
    const x1 = parseFloat(/^M([-\d.]+)/.exec(d1)![1]);
    // Not stacked at the midpoint (A.cx = 300) and not at each other.
    expect(x0).not.toBe(300);
    expect(x1).not.toBe(300);
    expect(x0).not.toBe(x1);
    // Ordered by the target's cross coordinate: B (cx 200) left of C (cx 400).
    expect(x0).toBeLessThan(x1);
  });

  it("keeps a single connector at the edge midpoint", () => {
    const out = applyErShapeFixes(ER_SVG);
    const d = /data-id="id_entity-CUSTOMER-0_entity-ORDER-1_0"[^>]*\bd="([^"]*)"/.exec(out)![1];
    // CUSTOMER bottom midpoint is x=100 (its centre x); unchanged from before.
    expect(d.startsWith("M100 ")).toBe(true);
  });

  /// A vertical connector (A above B, x=150) crossed by a horizontal one
  /// (C left, D right, y=200). The horizontal line is later in document order,
  /// so it carries the hop; the vertical line stays continuous.
  const CROSS_SVG =
    `<svg class="erDiagram" viewBox="0 0 400 400">` +
    node("er-entity-A-0", 150, 50) +
    node("er-entity-B-1", 150, 300) +
    node("er-entity-C-2", 0, 200) +
    node("er-entity-D-3", 300, 200) +
    `<path class="relationshipLine" data-id="id_entity-A-0_entity-B-1_0" d="M150,114 L150,236" stroke="#333" fill="none"/>` +
    `<path class="relationshipLine" data-id="id_entity-C-2_entity-D-3_1" d="M104,200 L196,200" stroke="#333" fill="none"/>` +
    `</svg>`;

  it("draws a hop arc on the later line where two connectors cross", () => {
    const out = applyErShapeFixes(CROSS_SVG);
    const dHop = /data-id="id_entity-C-2_entity-D-3_1"[^>]*\bd="([^"]*)"/.exec(out)![1];
    const dFlat = /data-id="id_entity-A-0_entity-B-1_0"[^>]*\bd="([^"]*)"/.exec(out)![1];
    // The higher-index (horizontal) line lifts over the crossing with a
    // semicircular arc bulging upward (sweep 1 for a rightward run).
    expect(dHop).toContain("A8 8 0 0 1");
    // The lower-index (vertical) line is untouched — no hop.
    expect(dFlat).not.toContain("A");
  });

  it("adds no hop where connectors do not cross", () => {
    const out = applyErShapeFixes(FAN_SVG);
    const d0 = /data-id="id_entity-A-0_entity-B-1_0"[^>]*\bd="([^"]*)"/.exec(out)![1];
    const d1 = /data-id="id_entity-A-0_entity-C-2_1"[^>]*\bd="([^"]*)"/.exec(out)![1];
    expect(d0).not.toContain("A");
    expect(d1).not.toContain("A");
  });
});

describe("marker size, label placement, paint order", () => {
  /// mermaid's crow's-foot marker: no viewBox, default markerUnits=strokeWidth,
  /// so on our 2px lines an 18x18 marker renders 36px wide.
  const MARKER_SVG =
    `<svg class="erDiagram" viewBox="0 0 100 100"><defs>` +
    `<marker id="er-x_onlyOneStart" class="marker onlyOne er" refX="0" refY="9" markerWidth="18" markerHeight="18" orient="auto">` +
    `<path d="M21,18 Q39,0 57,18 Q39,36 21,18"></path></marker>` +
    `</defs></svg>`;

  it("pins markers to a fixed size via viewBox + userSpaceOnUse", () => {
    const out = applyErShapeFixes(MARKER_SVG);
    const tag = /<marker\b[^>]*>/.exec(out)![0];
    // viewBox equal to the nominal size keeps the glyph content fitting.
    expect(tag).toContain('viewBox="0 0 18 18"');
    // Fixed pixel size (18 * 0.75), independent of stroke width.
    expect(tag).toContain('markerWidth="13.5"');
    expect(tag).toContain('markerHeight="13.5"');
    expect(tag).toContain('markerUnits="userSpaceOnUse"');
    // refY is preserved; refX is re-anchored from the glyph extent (see below).
    expect(tag).toContain('refY="9"');
  });

  /// Head anchoring: mermaid's default refX lets the glyph straddle the line
  /// endpoint, so once edges are lifted above nodes the overhang paints on the
  /// entity box. scaleMarkers rewrites refX from the glyph's horizontal extent —
  /// End → maxX (tip on the anchor, body trails back), Start → minX (near edge on
  /// the anchor, body runs forward) — matching the reference render's origin-
  /// anchored head paths.
  const HEAD_SVG =
    `<svg class="erDiagram" viewBox="0 0 100 100"><defs>` +
    `<marker id="er_a_onlyOneEnd" refX="18" refY="9" markerWidth="18" markerHeight="18" orient="auto">` +
    `<path d="M3,0 L3,18 M9,0 L9,18"></path></marker>` +
    `<marker id="er_a_onlyOneStart" refX="0" refY="9" markerWidth="18" markerHeight="18" orient="auto">` +
    `<path d="M9,0 L9,18 M15,0 L15,18"></path></marker>` +
    `</defs></svg>`;

  it("anchors an End marker's tip on the endpoint (refX = glyph maxX)", () => {
    const out = applyErShapeFixes(HEAD_SVG);
    const tag = /<marker id="er_a_onlyOneEnd"[^>]*>/.exec(out)![0];
    // Glyph spans x 3..9; End → refX = maxX = 9.
    expect(tag).toContain('refX="9"');
  });

  it("anchors a Start marker's near edge on the endpoint (refX = glyph minX)", () => {
    const out = applyErShapeFixes(HEAD_SVG);
    const tag = /<marker id="er_a_onlyOneStart"[^>]*>/.exec(out)![0];
    // Glyph spans x 9..15; Start → refX = minX = 9.
    expect(tag).toContain('refX="9"');
  });

  it("redraws zeroOrMoreEnd as a tip-anchored trident (plans/014)", () => {
    const svg =
      `<svg class="erDiagram" viewBox="0 0 100 100"><defs>` +
      `<marker id="er_a_zeroOrMoreEnd" refX="39" refY="18" markerWidth="57" markerHeight="36" orient="auto">` +
      `<circle fill="white" cx="9" cy="18" r="6"></circle>` +
      `<path d="M21,18 Q39,0 57,18 Q39,36 21,18"></path></marker>` +
      `</defs></svg>`;
    const out = applyErShapeFixes(svg);
    const tag = /<marker id="er_a_zeroOrMoreEnd"[^>]*>[\s\S]*?<\/marker>/.exec(out)![0];
    // Compact 23-unit glyph; refX at the trident tip so the glyph trails behind
    // the endpoint and the line reaches the circle.
    expect(tag).toContain('refX="23"');
    expect(tag).toContain('markerWidth="23"');
    expect(tag).toContain('viewBox="0 0 23 18"');
    // Circle cx=7 r=6 → spans x 1..13; prongs fan from the circle edge (13) to
    // the tip (23) — 10 units long (2x the original 5).
    expect(tag).toContain('cx="7"');
    expect(tag).toContain('d="M13,9 L23,9 M13,9 L23,4 M13,9 L23,14"');
  });

  it("redraws zeroOrMoreStart as a mirrored tip-anchored trident (plans/014)", () => {
    const svg =
      `<svg class="erDiagram" viewBox="0 0 100 100"><defs>` +
      `<marker id="er_a_zeroOrMoreStart" refX="18" refY="18" markerWidth="57" markerHeight="36" orient="auto">` +
      `<circle fill="white" cx="48" cy="18" r="6"></circle>` +
      `<path d="M0,18 Q18,0 36,18 Q18,36 0,18"></path></marker>` +
      `</defs></svg>`;
    const out = applyErShapeFixes(svg);
    const tag = /<marker id="er_a_zeroOrMoreStart"[^>]*>[\s\S]*?<\/marker>/.exec(out)![0];
    // Mirror of End: refX=0 (tip at the start vertex), circle cx=16, prongs fan
    // from the circle edge (10) back to the tip (0) — 10 units long.
    expect(tag).toContain('refX="0"');
    expect(tag).toContain('cx="16"');
    expect(tag).toContain('d="M10,9 L0,9 M10,9 L0,4 M10,9 L0,14"');
  });

  it("redraws oneOrMoreEnd as a trident WITHOUT the circle (plans/021)", () => {
    const svg =
      `<svg class="erDiagram" viewBox="0 0 100 100"><defs>` +
      `<marker id="er_a_oneOrMoreEnd" refX="45" refY="18" markerWidth="33.75" markerHeight="27" orient="auto">` +
      `<path d="M3,9 L3,27 M9,18 Q27,0 45,18 Q27,36 9,18"></path></marker>` +
      `</defs></svg>`;
    const out = applyErShapeFixes(svg);
    const tag = /<marker id="er_a_oneOrMoreEnd"[^>]*>[\s\S]*?<\/marker>/.exec(out)![0];
    // Same compact tip-anchored trident as zeroOrMoreEnd, but no circle.
    expect(tag).toContain('refX="23"');
    expect(tag).toContain('viewBox="0 0 23 18"');
    expect(tag).toContain('d="M13,9 L23,9 M13,9 L23,4 M13,9 L23,14"');
    expect(tag).not.toContain('<circle');
  });

  it("redraws oneOrMoreStart as a mirrored circle-less trident (plans/021)", () => {
    const svg =
      `<svg class="erDiagram" viewBox="0 0 100 100"><defs>` +
      `<marker id="er_a_oneOrMoreStart" refX="12" refY="18" markerWidth="33.75" markerHeight="27" orient="auto">` +
      `<path d="M0,9 L0,27 M6,18 Q24,0 42,18 Q24,36 6,18"></path></marker>` +
      `</defs></svg>`;
    const out = applyErShapeFixes(svg);
    const tag = /<marker id="er_a_oneOrMoreStart"[^>]*>[\s\S]*?<\/marker>/.exec(out)![0];
    expect(tag).toContain('refX="0"');
    expect(tag).toContain('d="M10,9 L0,9 M10,9 L0,4 M10,9 L0,14"');
    expect(tag).not.toContain('<circle');
  });

  /// An edge label whose transform drifted (mermaid positions labels on the
  /// ORIGINAL curve; our rerouting rewrites it) plus a broken translate.
  const LABEL_SVG =
    `<svg class="erDiagram" viewBox="0 0 200 200">` +
    node("er-entity-CUSTOMER-0", 100, 50) +
    node("er-entity-ORDER-1", 100, 250) +
    `<path class="relationshipLine" data-id="id_entity-CUSTOMER-0_entity-ORDER-1_0" d="M100,78 L100,222" stroke="#333" fill="none"/>` +
    `<g class="edgeLabel" transform="translate(undefined, NaN)"><g class="label" data-id="id_entity-CUSTOMER-0_entity-ORDER-1_0" transform="translate(0, 0)"><foreignObject width="0" height="0"><div><p>has</p></div></foreignObject></g></g>` +
    `</svg>`;

  it("re-centres an edge label on the final path's midpoint", () => {
    const out = applyErShapeFixes(LABEL_SVG);
    const tag = /<g class="edgeLabel"[^>]*>/.exec(out)![0];
    // Final path is the vertical line x=100 from y 113.875 to 221.875; its
    // half-length midpoint is (100, 167.875).
    expect(tag).toContain('transform="translate(100, 167.875)"');
    expect(tag).not.toContain("NaN");
  });

  it("matches labels to paths by document order when data-id is missing", () => {
    const svg = LABEL_SVG.replace(' data-id="id_entity-CUSTOMER-0_entity-ORDER-1_0" transform="translate(0, 0)"', ' transform="translate(0, 0)"');
    const out = applyErShapeFixes(svg);
    const tag = /<g class="edgeLabel"[^>]*>/.exec(out)![0];
    expect(tag).toContain('transform="translate(100, 167.875)"');
  });

  /// mermaid emits root children as clusters, edgePaths, edgeLabels, nodes — so
  /// the white boxes paint over the connectors. The reference paints boxes first.
  const ORDER_SVG =
    `<svg class="erDiagram" viewBox="0 0 200 200"><g class="root">` +
    `<g class="clusters"></g>` +
    `<g class="edgePaths"><path class="relationshipLine" data-id="r0" d="M100 0 L100 100"/></g>` +
    `<g class="edgeLabels"><g class="edgeLabel"><g class="label" data-id="r0"></g></g></g>` +
    `<g class="nodes">` + node("er-entity-A-0", 100, 50) + `</g>` +
    `</g></svg>`;

  it("paints entity boxes below the connectors", () => {
    const out = applyErShapeFixes(ORDER_SVG);
    const nd = out.indexOf('<g class="node"');
    const ep = out.indexOf('<g class="edgePaths"');
    expect(nd).toBeGreaterThan(-1);
    expect(ep).toBeGreaterThan(-1);
    expect(nd).toBeLessThan(ep); // nodes group moved in front of edgePaths
    // The nodes group still appears exactly once (moved, not duplicated).
    expect(out.match(/<g class="node"/g)!.length).toBe(1);
  });

  it("leaves paint order alone when nodes already precede edgePaths", () => {
    const svg =
      `<svg class="erDiagram" viewBox="0 0 200 200"><g class="root">` +
      `<g class="clusters"></g>` +
      `<g class="nodes">` + node("er-entity-A-0", 100, 50) + `</g>` +
      `<g class="edgePaths"><path class="relationshipLine" data-id="r0" d="M100 0 L100 100"/></g>` +
      `<g class="edgeLabels"><g class="edgeLabel"><g class="label" data-id="r0"></g></g></g>` +
      `</g></svg>`;
    const out = applyErShapeFixes(svg);
    // liftEdgesAboveNodes must not move anything: nodes stay before edgePaths.
    expect(out.indexOf('<g class="node"')).toBeLessThan(out.indexOf('<g class="edgePaths"'));
  });
});

/// The attribute columns must render key-first: mermaid lays them out
/// `type | name | keys | comment`, but the requirement is `keys | name | type |
/// comment`. reorderAttributeColumns swaps the constant type/keys x positions
/// inside each entity group, leaving name/comment and the divider regions alone.
describe("attribute column reorder (PK first)", () => {
  /// One entity with a single attribute row. type sits at x=-50, keys at x=60.
  function entityWithAttrs(id: string, tx: number, ty: number): string {
    return (
      `<g class="node default core" id="${id}" transform="translate(${tx},${ty})">` +
      `<g class="outer-path">` +
      `<path d="${SMALL_BOX}" fill="#ffffff" stroke="none"/>` +
      `<path d="${SMALL_BOX}" stroke="#1a1a1a" fill="none"/>` +
      `</g>` +
      `<g class="label attribute-type" transform="translate(-50,10)"><p>text</p></g>` +
      `<g class="label attribute-name" transform="translate(0,10)"><p>id</p></g>` +
      `<g class="label attribute-keys" transform="translate(60,10)"><p>PK</p></g>` +
      `<g class="label attribute-comment" transform="translate(90,10)"><p></p></g>` +
      `</g>`
    );
  }
  const ATTR_SVG =
    `<svg class="erDiagram" viewBox="0 0 200 200">` +
    entityWithAttrs("er-entity-A-0", 100, 100) +
    `</svg>`;

  const xOf = (svg: string, col: string): number =>
    parseFloat(
      new RegExp(`class="label attribute-${col}" transform="translate\\(([-\\d.]+),`).exec(svg)![1]
    );

  it("moves the keys column to the type column's x (key renders first)", () => {
    const out = applyErShapeFixes(ATTR_SVG);
    // type was at -50, keys at 60; after the swap type→60, keys→-50.
    expect(xOf(out, "type")).toBe(60);
    expect(xOf(out, "keys")).toBe(-50);
  });

  it("leaves the name column untouched", () => {
    const out = applyErShapeFixes(ATTR_SVG);
    expect(xOf(out, "name")).toBe(0);
  });

  it("drops the empty comment column label", () => {
    // The fixture's comment label is empty (<p></p>), so dropEmptyCommentLabels
    // removes it; the keys|name|type content is what sizes the box.
    const out = applyErShapeFixes(ATTR_SVG);
    expect(out).not.toContain("attribute-comment");
  });

  it("is a no-op when an entity has no attribute columns", () => {
    // A plain entity (no attribute-* labels) must be unchanged by the pass.
    const svg =
      `<svg class="erDiagram" viewBox="0 0 200 200">` +
      `<g class="node" id="er-entity-B-0" transform="translate(50,50)">` +
      `<g class="outer-path"><path d="${SMALL_BOX}" fill="#fff" stroke="none"/>` +
      `<path d="${SMALL_BOX}" stroke="#1a1a1a" fill="none"/></g></g></svg>`;
    expect(applyErShapeFixes(svg)).toContain('id="er-entity-B-0"');
  });
});

/// optimizeKeysColumn shrinks the leftmost (keys) column to its content width
/// plus 2*KEYS_MARGIN and re-anchors the keys text at boxLeft + KEYS_MARGIN
/// (plans/015). It runs after fixEntityBoxes, so it sees the grown box and the
/// straight-line dividers; it moves the box's right edge, the dividers and the
/// name/type labels left by `delta` and re-anchors the keys labels.
describe("optimizeKeysColumn", () => {
  /// One entity whose keys column is over-wide. Post-reorder the keys label sits
  /// at x=-50 (width 40), the keys|name divider at x=20, name at x=40 and type at
  /// x=200; the label extent makes the box 496 wide (x0=-248), so the keys column
  /// is 268px around a 40px glyph — far above the 65px (40 + 2*12.5) it should be.
  const KC_SVG =
    `<svg class="erDiagram" viewBox="0 0 600 200">` +
    `<g class="node default core" id="er-entity-KC-0" transform="translate(0,0)">` +
    `<g class="outer-path"><path d="${SMALL_BOX}" fill="#ffffff" stroke="none"/>` +
    `<path d="${SMALL_BOX}" stroke="#1a1a1a" fill="none"/></g>` +
    // Fill paths at mermaid's native extents (distinct from the visible strokes)
    // — they must be re-spanned onto the dividers, not left as phantom lines.
    `<g class="divider"><path d="M-30 -9.375 L30 -9.375" stroke="none" fill="#ffffff"/>` +
    `<path d="M-75 -9.375 L75 -9.375" stroke="#1a1a1a"/></g>` +
    `<g class="divider"><path d="M-12 -9.375 L-12 28.125" stroke="none" fill="#ffffff"/>` +
    `<path d="M20 -9.375 L20 28.125" stroke="#1a1a1a"/></g>` +
    `<g style="" class="row-rect-odd"><path d="M-200 -9.375 L200 -9.375 L200 9.375 L-200 9.375" stroke="none" fill="#ffffff"/>` +
    `<path d="M-200 -9.375 L200 -9.375 L200 9.375 L-200 9.375" stroke="#1a1a1a" stroke-width="3" fill="none"/></g>` +
    // Title centred at local x=0 (mermaid's native anchor) — must be re-centred
    // on the shrunk box.
    `<g class="label name" transform="translate(-50,-20)" style=""><foreignObject width="100" height="10"><div><span class="nodeLabel">KC</span></div></foreignObject></g>` +
    `<g class="label attribute-type" transform="translate(-50,10)" style=""><foreignObject width="40" height="10"><div><span class="nodeLabel">int</span></div></foreignObject></g>` +
    `<g class="label attribute-name" transform="translate(40,10)" style=""><foreignObject width="40" height="10"><div><span class="nodeLabel">id</span></div></foreignObject></g>` +
    `<g class="label attribute-keys" transform="translate(200,10)" style=""><foreignObject width="40" height="10"><div><span class="nodeLabel">PK</span></div></foreignObject></g>` +
    `</g></svg>`;

  const xOf = (svg: string, col: string): number =>
    parseFloat(
      new RegExp(`class="label attribute-${col}" transform="translate\\(([-\\d.]+),`).exec(svg)![1]
    );

  it("shrinks the box, dividers and name/type labels by the keys-column excess", () => {
    const out = applyErShapeFixes(KC_SVG);
    // delta = currentKeysW - desiredKeysW = 268 - 65 = 203.
    // Keys re-anchored to boxLeft + KEYS_MARGIN = -248 + 12.5.
    expect(xOf(out, "keys")).toBe(-235.5);
    // Name/type shift left by delta: 40-203 and 200-203.
    expect(xOf(out, "name")).toBe(-163);
    expect(xOf(out, "type")).toBe(-3);
    // The keys|name divider moves left by delta: 20-203, running from the title
    // divider (y=-9.375) down to the box bottom (63.875).
    expect(out).toContain("M-183 -9.375 L-183 63.875");
    // Horizontal divider re-spans to the new right edge (248-203=45).
    expect(out).toContain("M-248 -9.375 L45 -9.375");
    // The invisible fill paths (native extents -30..30 and x=-12) land exactly
    // on the visible dividers — a classDef stroke override would otherwise paint
    // them as phantom columns.
    const fills = [...out.matchAll(/<g class="divider"[^>]*>([\s\S]*?)<\/g>/g)]
      .flatMap((g) => [...g[1].matchAll(/<path\b[^>]*>/g)].map((m) => m[0]))
      .filter((tag) => /stroke="none"/.test(tag))
      .map((tag) => / d="([^"]*)"/.exec(tag)![1]);
    expect(fills).toContain("M-183 -9.375 L-183 63.875");
    expect(fills).toContain("M-248 -9.375 L45 -9.375");
    expect(fills.some((d) => d.includes("-30") || d.startsWith("M-12 "))).toBe(false);
  });

  it("re-centres the title on the shrunk box", () => {
    const out = applyErShapeFixes(KC_SVG);
    // The title is natively centred at local x=0 (translate -50 for width 100);
    // after the right edge moves to 45 the box centre is (-248+45)/2 = -101.5,
    // so the title's left edge must land at -101.5 - 50 = -151.5.
    const tx = parseFloat(
      /class="label name" transform="translate\(([-\d.]+),/.exec(out)![1]
    );
    expect(tx).toBe(-151.5);
  });

  it("re-spans the attribute-row stripes to the shrunk box width", () => {
    const out = applyErShapeFixes(KC_SVG);
    // The row-rect natively spans [-200, 200]; after the keys-column shrink it
    // must match the box x-range [-248, 45], keeping the row's y-band
    // [-9.375, 9.375]. Both the invisible fill and the visible stroke are
    // rewritten to the same rectangle.
    expect(out).toContain("M-248 -9.375 L45 -9.375 L45 9.375 L-248 9.375 Z");
    // No stripe may keep the native ±200 extent.
    expect(out).not.toContain("L200 -9.375");
  });

  it("is a no-op when the keys column is already tight", () => {
    // Divider at x=-200 puts the keys column at 48px, under the 65px target, so
    // nothing moves and the keys label stays at its post-reorder x (-50).
    const svg = KC_SVG.replace(
      'd="M20 -9.375 L20 28.125" stroke="#1a1a1a"',
      'd="M-200 -9.375 L-200 28.125" stroke="#1a1a1a"'
    );
    const out = applyErShapeFixes(svg);
    expect(xOf(out, "keys")).toBe(-50);
  });
});

/// dropEmptyCommentLabels removes only the empty (width-0 / no-text) comment
/// column labels mermaid leaves behind after stripErNotes; real notes survive.
describe("dropEmptyCommentLabels", () => {
  const box =
    `<g class="outer-path"><path d="${SMALL_BOX}" fill="#fff" stroke="none"/>` +
    `<path d="${SMALL_BOX}" stroke="#1a1a1a" fill="none"/></g>`;
  const wrap = (inner: string) =>
    `<svg class="erDiagram" viewBox="0 0 200 200">` +
    `<g class="node default core" id="er-entity-C-0" transform="translate(100,100)">` +
    box + inner + `</g></svg>`;

  it("removes an empty comment label", () => {
    const out = applyErShapeFixes(
      wrap(`<g class="label attribute-comment" transform="translate(90,10)" style=""><foreignObject width="0" height="0"><div><span class="nodeLabel "></span></div></foreignObject></g>`)
    );
    expect(out).not.toContain("attribute-comment");
  });

  it("keeps a comment label that has text", () => {
    const out = applyErShapeFixes(
      wrap(`<g class="label attribute-comment" transform="translate(90,10)" style=""><foreignObject width="40" height="10"><div><span class="nodeLabel ">note</span></div></foreignObject></g>`)
    );
    expect(out).toContain("attribute-comment");
  });
});

/// stripErNotes removes per-attribute notes from the SOURCE so mermaid never
/// renders them and boxes stay tight. Only attribute lines inside entity
/// blocks are touched.
describe("stripErNotes", () => {
  it("strips trailing notes from attribute lines inside entity blocks", () => {
    const src = [
      "erDiagram",
      "  flight_chunk {",
      '    text chunk_id PK "line#chunk"',
      "    text line_id FK",
      '    timestamptz observed_on "observation.START_TIME, stored as UTC"',
      "  }",
    ].join("\n");
    const out = stripErNotes(src);
    expect(out).not.toContain("line#chunk");
    expect(out).not.toContain("observation.START_TIME");
    // Keys and names survive.
    expect(out).toContain("text chunk_id PK");
    expect(out).toContain("text line_id FK");
  });

  it("leaves relationship labels and comments untouched", () => {
    const src = [
      "erDiagram",
      '  A ||--o{ B : "has"',
      "  %% a %% comment",
      "  A {",
      "    int id",
      "  }",
    ].join("\n");
    const out = stripErNotes(src);
    expect(out).toContain(': "has"');
    expect(out).toContain("%% a %% comment");
    expect(out).toContain("int id");
  });

  it("does not strip a fully-quoted attribute name (no note present)", () => {
    const src = ['erDiagram', "  A {", '    text "my name"', "  }"].join("\n");
    const out = stripErNotes(src);
    expect(out).toContain('"my name"');
  });
});

/// rearrangeSides (plans/017) searches endpoint sides to minimise crossed
/// connectors. These tests drive it directly with synthetic boxes: a layout whose
/// rank-default sides produce a crossing must come back with a strictly lower
/// arrangeCost, and a layout with no crossings must be left untouched.
describe("rearrangeSides", () => {
  const box = (x0: number, y0: number, x1: number, y1: number): GBox => ({
    x0, y0, x1, y1, cx: (x0 + x1) / 2, cy: (y0 + y1) / 2,
  });

  /// Count proper segment-segment crossings between the proxy polylines of a
  /// sides assignment (mirrors how arrangeCost scores crossings).
  const crossings = (
    boxes: Map<string, GBox>,
    rels: { ids: [string, string] }[],
    sides: ({ side: Side; cross: number } | null)[][]
  ): number => {
    const offs = fanOffsets(boxes, rels, sides);
    const polys = sides.map((pr, i) => {
      const sa = pr[0], sb = pr[1];
      if (!sa || !sb) return [];
      return arrangeProxy(
        boxes.get(rels[i].ids[0])!, boxes.get(rels[i].ids[1])!, sa.side, sb.side,
        offs.get(`${i}|0`) ?? 0, offs.get(`${i}|1`) ?? 0
      );
    });
    let n = 0;
    for (let i = 0; i < polys.length; i++)
      for (let j = i + 1; j < polys.length; j++)
        for (let k = 0; k + 1 < polys[i].length; k++)
          for (let l = 0; l + 1 < polys[j].length; l++) {
            const a = polys[i][k], b = polys[i][k + 1], c = polys[j][l], d = polys[j][l + 1];
            const d1x = b[0] - a[0], d1y = b[1] - a[1], d2x = d[0] - c[0], d2y = d[1] - c[1];
            const den = d1x * d2y - d1y * d2x;
            if (Math.abs(den) < 1e-9) continue;
            const t = ((c[0] - a[0]) * d2y - (c[1] - a[1]) * d2x) / den;
            const u = ((c[0] - a[0]) * d1y - (c[1] - a[1]) * d1x) / den;
            if (t >= 0 && t <= 1 && u >= 0 && u <= 1) n++;
          }
    return n;
  };

  it("reduces crossings when a side flip removes them", () => {
    // Four boxes in a 2x2 grid; the two rank-default connectors A->D and B->C are
    // the diagonals of that grid, so with the rank-based sides their blind elbows
    // share the middle corridor and cross twice. Flipping A's endpoint to the top
    // re-routes that diagonal above the grid and removes both crossings, so the
    // search must come back with a strictly lower arrangeCost and fewer crossings.
    const boxes = new Map<string, GBox>([
      ["A#0", box(0, 0, 100, 100)],
      ["B#0", box(0, 200, 100, 300)],
      ["C#0", box(200, 0, 300, 100)],
      ["D#0", box(200, 200, 300, 300)],
    ]);
    const rels = [
      { ids: ["A#0", "D#0"] as [string, string] },
      { ids: ["B#0", "C#0"] as [string, string] },
    ];
    // Rank-default sides (same as attachSide would produce): cross = other.cx.
    const defaults: ({ side: Side; cross: number } | null)[][] = [
      [{ side: "bottom", cross: 250 }, { side: "top", cross: 50 }],
      [{ side: "top", cross: 250 }, { side: "bottom", cross: 50 }],
    ];
    expect(crossings(boxes, rels, defaults)).toBe(2);
    const arranged = rearrangeSides(boxes, rels, defaults);
    const defCost = arrangeCost(boxes, rels, defaults, defaults);
    const arrCost = arrangeCost(boxes, rels, arranged, defaults);
    expect(arrCost).toBeLessThan(defCost);
    expect(crossings(boxes, rels, arranged)).toBeLessThan(2);
  });

  it("leaves a crossing-free layout untouched", () => {
    // Two disjoint vertical connectors on separate columns: no crossings, so no
    // flip can pay for itself (each would add SIDE_FLIP_PEN).
    const boxes = new Map<string, GBox>([
      ["A#0", box(0, 0, 100, 100)],
      ["B#0", box(0, 300, 100, 400)],
      ["C#0", box(300, 0, 400, 100)],
      ["D#0", box(300, 300, 400, 400)],
    ]);
    const rels = [
      { ids: ["A#0", "B#0"] as [string, string] },
      { ids: ["C#0", "D#0"] as [string, string] },
    ];
    const defaults: ({ side: Side; cross: number } | null)[][] = [
      [{ side: "bottom", cross: 50 }, { side: "top", cross: 50 }],
      [{ side: "bottom", cross: 350 }, { side: "top", cross: 350 }],
    ];
    expect(crossings(boxes, rels, defaults)).toBe(0);
    const arranged = rearrangeSides(boxes, rels, defaults);
    expect(arranged).toEqual(defaults);
  });
});

/// Target-endpoint side preference (plans/027). A left→right link prefers the
/// target's sides top, left, right, bottom; a right→left link prefers top, right,
/// left, bottom. The facing side beats the far side and bottom. These tests pin
/// the pure order/rank helpers and show the side rip-up keeping a target off its
/// rank-default bottom when the preference makes a better-side flip acceptable.
describe("target side preference", () => {
  it("orders sides top-first for both link directions", () => {
    expect(targetSideOrder(true)).toEqual(["top", "left", "right", "bottom"]);
    expect(targetSideOrder(false)).toEqual(["top", "right", "left", "bottom"]);
  });

  it("ranks the facing side above the far side and bottom", () => {
    // left→right: facing side is left, far side right, bottom last.
    expect(targetSideRank("top", true)).toBe(0);
    expect(targetSideRank("left", true)).toBe(1);
    expect(targetSideRank("right", true)).toBe(2);
    expect(targetSideRank("bottom", true)).toBe(3);
    // right→left: facing side is right, far side left, bottom last.
    expect(targetSideRank("top", false)).toBe(0);
    expect(targetSideRank("right", false)).toBe(1);
    expect(targetSideRank("left", false)).toBe(2);
    expect(targetSideRank("bottom", false)).toBe(3);
  });

  it("keeps a target off its bottom default when the rip-up can improve it", () => {
    // Source S right-bottom, target T left-top: a right→left link whose rank
    // default puts the target on its BOTTOM edge (target above source), the
    // least-preferred rank (3). The side rip-up weighs routeCost plus the
    // target-side preference (SIDE_PREF_PEN·rank). With SIDE_PREF_PEN=200 the
    // bottom endpoint's preference burden is 3·200=600, so the most-preferred
    // top side (rank 0, burden 0) becomes reachable and wins even though its raw
    // routeCost is a little higher: routeCost(top)=1018 < routeCost(bottom)+600.
    // Without the preference the rip-up would keep T on its cheap bottom default.
    const svg =
      `<svg class="erDiagram" viewBox="0 0 900 500">` +
      node("er-entity-S-0", 650, 350) +
      node("er-entity-T-1", 150, 100) +
      `<path class="relationshipLine" data-id="id_entity-S-0_entity-T-1_0" d="M650,321.875 L150,321.875 L150,163.875" stroke="#333" fill="none"/>` +
      `</svg>`;
    const out = applyErShapeFixes(svg);
    const d = /data-id="id_entity-S-0_entity-T-1_0"[^>]*\bd="([^"]*)"/.exec(out)![1];
    // Last point is the target endpoint. T's local box is 150 wide / 56.25 tall
    // centred on (150,100), so its top edge is y = 100 - 28.125 = 71.875 and the
    // rip-up lands the rounded elbow there at x = 150 (centre). The fixture's
    // original d parked the target on its bottom at y = 163.875; that is the value
    // to rule out.
    const last = /L([\d.-]+) ([\d.-]+)\s*$/.exec(d)!;
    const endX = Number(last[1]), endY = Number(last[2]);
    expect(endY).toBeCloseTo(71.875, 1); // attached to the preferred top edge
    expect(endX).toBeCloseTo(150, 1); // centred on the top edge
    expect(endY).not.toBeCloseTo(163.875, 1); // NOT left on the bottom edge
  });

  it("gates an xmin flip away from the preferred side on penalty-adjusted cost", () => {
    // plans/027 side-bug regression (huge-sample i29): the xmin sweep flipped
    // Person_PersonPhone's target top→bottom to save one crossing at +2414 raw
    // cost, because the preference penalty only broke equal-crossing ties. The
    // sweep now rejects a target-end flip AWAY from its preferred side unless the
    // penalty-adjusted cost also fails to rise (see xminAccepts). These are the
    // exact i29 numbers: current side top (rank 0, burden 0) so bestCost=3507;
    // the bottom flip (rank 3, burden 600) routes at raw 5921 → adj 6521, and
    // saves one crossing (3→2). Pre-gate the crossing branch took it; the gate
    // refuses because 6521 > 3507, so the target stays on top.
    expect(xminAccepts(true, 2, 3, 6521, 3507)).toBe(false); // i29: gated out
    // A preference-neutral flip is accepted on any crossing decrease, however
    // costly — crossings stay P0 for the source end and neutral target flips.
    expect(xminAccepts(false, 2, 3, 999999, 3507)).toBe(true);
    // A worse flip that pays for itself (adj cost not above bestCost) is kept.
    expect(xminAccepts(true, 2, 3, 3400, 3507)).toBe(true);
    // Equal-crossing candidates need a strict cost decrease, worse or not.
    expect(xminAccepts(true, 3, 3, 3500, 3507)).toBe(true);
    expect(xminAccepts(false, 3, 3, 3600, 3507)).toBe(false);
    // No crossing change and no cost gain is never taken.
    expect(xminAccepts(true, 3, 3, 3507, 3507)).toBe(false);
  });
});

/// Vertical-link side preference (plans/029). For a link A → B with A ABOVE B
/// (A.cy < B.cy) the SOURCE prefers bottom, left, right, top and the TARGET
/// prefers top, left, right, bottom (facing side first, then flanks, then far
/// side), regardless of the horizontal direction. A source that is NOT above its
/// target keeps the rank default and pays no source preference. These tests pin
/// the pure order/rank helpers and show the full pipeline attaching a vertical
/// link bottom→top.
describe("vertical side preference", () => {
  it("orders the source sides bottom-first when the source is above", () => {
    expect(sourceSideOrder(true)).toEqual(["bottom", "left", "right", "top"]);
    // A source that is not above keeps the rank default (top first).
    expect(sourceSideOrder(false)).toEqual(["top", "left", "right", "bottom"]);
  });

  it("ranks the source's facing bottom above the flanks and far top", () => {
    expect(sourceSideRank("bottom", true)).toBe(0);
    expect(sourceSideRank("left", true)).toBe(1);
    expect(sourceSideRank("right", true)).toBe(2);
    expect(sourceSideRank("top", true)).toBe(3);
  });

  it("orders the target sides top-first for a vertical link either way", () => {
    // fromAbove forces top, left, right, bottom regardless of fromLeft.
    expect(targetSideOrder(true, true)).toEqual(["top", "left", "right", "bottom"]);
    expect(targetSideOrder(false, true)).toEqual(["top", "left", "right", "bottom"]);
    // The default (fromAbove omitted) keeps the plans/027 horizontal orders.
    expect(targetSideOrder(true)).toEqual(["top", "left", "right", "bottom"]);
    expect(targetSideOrder(false)).toEqual(["top", "right", "left", "bottom"]);
  });

  it("ranks the vertical target's facing top above flanks and far bottom", () => {
    expect(targetSideRank("top", false, true)).toBe(0);
    expect(targetSideRank("left", false, true)).toBe(1);
    expect(targetSideRank("right", false, true)).toBe(2);
    expect(targetSideRank("bottom", false, true)).toBe(3);
  });

  it("attaches a vertical link from the source's bottom to the target's top", () => {
    // Source S above target T, both centred on x = 400. After the 207x92 growth
    // (top edge fixed) S spans y ∈ [71.875, 163.875] and T y ∈ [371.875,
    // 463.875]; S.cy < T.cy so the link is vertical. The single-edge fan anchor
    // centres both ends on x = 400, so the connector must run straight down from
    // S's bottom edge (y = 163.875) to T's top edge (y = 371.875).
    const svg =
      `<svg class="erDiagram" viewBox="0 0 800 600">` +
      node("er-entity-S-0", 400, 100) +
      node("er-entity-T-1", 400, 400) +
      `<path class="relationshipLine" data-id="id_entity-S-0_entity-T-1_0" d="M400,163.875 L400,371.875" stroke="#333" fill="none"/>` +
      `</svg>`;
    const out = applyErShapeFixes(svg);
    const d = /data-id="id_entity-S-0_entity-T-1_0"[^>]*\bd="([^"]*)"/.exec(out)![1];
    const first = /M([\d.-]+) ([\d.-]+)/.exec(d)!;
    const last = /L([\d.-]+) ([\d.-]+)\s*$/.exec(d)!;
    // Starts on S's bottom edge, centred.
    expect(Number(first[1])).toBeCloseTo(400, 1);
    expect(Number(first[2])).toBeCloseTo(163.875, 1);
    // Ends on T's top edge, centred — NOT on T's bottom (463.875) or S's top.
    expect(Number(last[1])).toBeCloseTo(400, 1);
    expect(Number(last[2])).toBeCloseTo(371.875, 1);
    expect(Number(last[2])).not.toBeCloseTo(463.875, 1);
  });
});

/// groupEntities (plans/019) aligns each named group to a shared bottom/top
/// level: the mean of the members' current aligning edges, clamped so every
/// member keeps GAP_Y (121) from x-overlapping boxes above/below it. These tests
/// drive it directly on the node() fixture (150x56.25 local boxes) and once
/// through the full pipeline.
describe("groupEntities", () => {
  /// Global rect of the node group for entity `name` (translate + the fixture's
  /// local box, which is SMALL_BOX: -75..75 x -28.125..28.125).
  const rectOf = (svg: string, name: string): [number, number, number, number] => {
    const re = new RegExp(
      `<g class="node" id="er-entity-${name}-0" transform="translate\\(([-\\d.]+)[,\\s]+([-\\d.]+)\\)">`
    );
    const m = re.exec(svg);
    if (!m) throw new Error(`node ${name} not found`);
    const tx = parseFloat(m[1]), ty = parseFloat(m[2]);
    return [tx - 75, ty - 28.125, tx + 75, ty + 28.125];
  };

  it("aligns a bottom group to the mean of their bottoms", () => {
    // Three bottom-aligned members at different levels, no obstacles: the shared
    // level is the mean (156.25), so A moves down 100 and C up 100.
    const svg =
      `<svg class="erDiagram" viewBox="0 0 800 400">` +
      node("er-entity-pp_line_view-0", 75, 28.125) +
      node("er-entity-observable_site-0", 275, 128.125) +
      node("er-entity-flight_chunk-0", 475, 228.125) +
      `</svg>`;
    const out = groupEntities(svg);
    const a = rectOf(out, "pp_line_view");
    const b = rectOf(out, "observable_site");
    const c = rectOf(out, "flight_chunk");
    expect(a[3]).toBeCloseTo(156.25, 6);
    expect(b[3]).toBeCloseTo(156.25, 6);
    expect(c[3]).toBeCloseTo(156.25, 6);
  });

  it("aligns a top group to the mean of their tops", () => {
    const svg =
      `<svg class="erDiagram" viewBox="0 0 800 400">` +
      node("er-entity-pp_chunk_view-0", 75, 28.125) +
      node("er-entity-chunk_wind-0", 275, 128.125) +
      node("er-entity-plume-0", 475, 228.125) +
      `</svg>`;
    const out = groupEntities(svg);
    const a = rectOf(out, "pp_chunk_view");
    const b = rectOf(out, "chunk_wind");
    const c = rectOf(out, "plume");
    expect(a[1]).toBeCloseTo(100, 6);
    expect(b[1]).toBeCloseTo(100, 6);
    expect(c[1]).toBeCloseTo(100, 6);
  });

  it("clamps the level so a x-overlapping box below keeps the 121px gap", () => {
    // Bottom group A/B with mean 106.25, but free box `deliverable` sits below A
    // at top 211.875: hi = 211.875 - 121 = 90.875 < mean, so the level clamps to
    // 90.875 and the A..deliverable gap is exactly GAP_Y. B still aligns, and the
    // free box never moves.
    const svg =
      `<svg class="erDiagram" viewBox="0 0 800 400">` +
      node("er-entity-pp_line_view-0", 75, 28.125) +
      node("er-entity-observable_site-0", 275, 128.125) +
      node("er-entity-deliverable-0", 75, 240) +
      `</svg>`;
    const out = groupEntities(svg);
    const a = rectOf(out, "pp_line_view");
    const b = rectOf(out, "observable_site");
    const d = rectOf(out, "deliverable");
    expect(a[3]).toBeCloseTo(90.875, 6);
    expect(b[3]).toBeCloseTo(90.875, 6);
    expect(d[1] - a[3]).toBeCloseTo(121, 6);
    // Free entity untouched.
    expect(d[1]).toBeCloseTo(211.875, 6);
  });

  it("leaves a group with x-overlapping members untouched", () => {
    // Two bottom-group members whose x ranges overlap cannot share an edge, so
    // the pass must not move either.
    const svg =
      `<svg class="erDiagram" viewBox="0 0 800 400">` +
      node("er-entity-pp_line_view-0", 75, 28.125) +
      node("er-entity-observable_site-0", 150, 128.125) +
      `</svg>`;
    const out = groupEntities(svg);
    expect(rectOf(out, "pp_line_view")).toEqual([0, 0, 150, 56.25]);
    expect(rectOf(out, "observable_site")).toEqual([75, 100, 225, 156.25]);
  });

  it("aligns the group bottoms through the full pipeline", () => {
    // Integration: three well-separated bottom-group members (x-disjoint, no
    // obstacles) come out of applyErShapeFixes with equal bottoms, even though
    // the earlier passes may have shifted them.
    const svg =
      `<svg class="erDiagram" viewBox="0 0 1200 600" style="max-width:1200px">` +
      node("er-entity-pp_line_view-0", 103, 46) +
      node("er-entity-observable_site-0", 503, 246) +
      node("er-entity-flight_chunk-0", 903, 446) +
      `</svg>`;
    const out = applyErShapeFixes(svg);
    const a = rectOf(out, "pp_line_view");
    const b = rectOf(out, "observable_site");
    const c = rectOf(out, "flight_chunk");
    expect(a[3]).toBeCloseTo(b[3], 6);
    expect(b[3]).toBeCloseTo(c[3], 6);
  });
});

/// plans/020: the lone-connector alignment fix in `fanOffsets`, the XMIN
/// crossing counter, and the parallel-floor post-pass (`nudgeParallel`).
describe("plans/020 attachment alignment + parallel floor", () => {
  const box = (x0: number, y0: number, x1: number, y1: number): GBox => ({
    x0, y0, x1, y1, cx: (x0 + x1) / 2, cy: (y0 + y1) / 2,
  });
  /// cornerFloor = CORNER_RADIUS + 2 = 10 (mirrors the clamp in fanOffsets).
  const CORNER_FLOOR = 10;
  /// Mirrors the internal `Pt` / rels tuple types so literals type-check.
  type Pt = [number, number];
  type Rels = { ids: [string, string] }[];

  it("aims a lone connector straight at its counterpart's cross coordinate", () => {
    // A (bottom side, length 200) and B stacked below it. attachSide stores the
    // COUNTERPART's cross coordinate, so each anchor lands on the partner's
    // centre line. Offsets are measured from the side's start (sideStart), so
    // B's anchor is cross - B.x0 = 100 - 50 = 50, giving point x = 50 + 50 = 100
    // = A.cx. The old midpoint behaviour would put A at 100 (not 150) and B at
    // 150 (not 100), forcing a Z-jog.
    const A = box(0, 0, 200, 100); // A.cx = 100
    const B = box(50, 300, 250, 400); // B.cx = 150
    const boxes = new Map<string, GBox>([["A", A], ["B", B]]);
    const rels: Rels = [{ ids: ["A", "B"] }];
    const sides: ({ side: Side; cross: number } | null)[][] = [
      [{ side: "bottom", cross: 150 }, { side: "top", cross: 100 }],
    ];
    const offs = fanOffsets(boxes, rels, sides);
    expect(offs.get("0|0")).toBeCloseTo(150, 6); // A aims at B.cx (offset from x0=0)
    expect(offs.get("0|1")).toBeCloseTo(50, 6); // B aims at A.cx (offset from x0=50)
  });

  it("clamps the aligned anchor clear of the rounded corners", () => {
    // Counterpart cross at 5px along a 200px side would sit on the corner; the
    // clamp pushes it to cornerFloor (10).
    const A = box(0, 0, 200, 100);
    const B = box(0, 300, 10, 400);
    const boxes = new Map<string, GBox>([["A", A], ["B", B]]);
    const rels: Rels = [{ ids: ["A", "B"] }];
    const sides: ({ side: Side; cross: number } | null)[][] = [
      [{ side: "bottom", cross: 5 }, { side: "top", cross: 100 }],
    ];
    const offs = fanOffsets(boxes, rels, sides);
    expect(offs.get("0|0")).toBeCloseTo(CORNER_FLOOR, 6);
  });

  it("falls back to the midpoint when the counterpart is off the side", () => {
    // B.cx = 550 lies beyond A's 200px bottom side; the anchor must fall back to
    // the midpoint (100) rather than clamp onto the far corner.
    const A = box(0, 0, 200, 100);
    const B = box(500, 300, 600, 400);
    const boxes = new Map<string, GBox>([["A", A], ["B", B]]);
    const rels: Rels = [{ ids: ["A", "B"] }];
    const sides: ({ side: Side; cross: number } | null)[][] = [
      [{ side: "bottom", cross: 550 }, { side: "top", cross: 100 }],
    ];
    const offs = fanOffsets(boxes, rels, sides);
    expect(offs.get("0|0")).toBeCloseTo(100, 6);
  });

  it("keeps fanning multiple connectors on the same side", () => {
    // Two edges share A's bottom side: the group takes the distributeOffsets
    // path, so the anchors differ and stay clear of the corners.
    const A = box(0, 0, 200, 100);
    const B = box(0, 300, 100, 400);
    const C = box(200, 300, 300, 400);
    const boxes = new Map<string, GBox>([["A", A], ["B", B], ["C", C]]);
    const rels: Rels = [{ ids: ["A", "B"] }, { ids: ["A", "C"] }];
    const sides: ({ side: Side; cross: number } | null)[][] = [
      [{ side: "bottom", cross: 50 }, { side: "top", cross: 50 }],
      [{ side: "bottom", cross: 250 }, { side: "top", cross: 250 }],
    ];
    const offs = fanOffsets(boxes, rels, sides);
    const o0 = offs.get("0|0")!, o1 = offs.get("1|0")!;
    expect(o0).not.toBeCloseTo(o1, 6);
    expect(o0).toBeGreaterThanOrEqual(CORNER_FLOOR);
    expect(o1).toBeLessThanOrEqual(200 - CORNER_FLOOR);
  });

  it("countTrueCrossings counts X crossings and ignores parallel runs", () => {
    const x1: Pt[] = [[0, 0], [10, 10]];
    const x2: Pt[] = [[10, 0], [0, 10]];
    expect(countTrueCrossings([x1, x2])).toBe(1);
    // Two disjoint crossings against one horizontal rail.
    const rail: Pt[] = [[0, 0], [20, 0]];
    const c1: Pt[] = [[10, -5], [10, 5]];
    const c2: Pt[] = [[15, -5], [15, 5]];
    expect(countTrueCrossings([rail, c1, c2])).toBe(2);
    // Parallel, non-overlapping-in-x runs never cross.
    const p1: Pt[] = [[0, 0], [0, 10]];
    const p2: Pt[] = [[5, 0], [5, 10]];
    expect(countTrueCrossings([p1, p2])).toBe(0);
  });

  it("worstParallelGap reports sub-floor runs only", () => {
    const A: Pt[] = [[0, 0], [0, 100]];
    const near: Pt[] = [[56.49, 10], [56.49, 50]];
    expect(worstParallelGap(A, near)).toBeCloseTo(56.49, 6);
    const atFloor: Pt[] = [[60, 10], [60, 50]];
    expect(worstParallelGap(A, atFloor)).toBe(Infinity);
    const noOverlap: Pt[] = [[56.49, 200], [56.49, 300]];
    expect(worstParallelGap(A, noOverlap)).toBe(Infinity);
    // Horizontal twin.
    const hA: Pt[] = [[0, 0], [100, 0]];
    const hNear: Pt[] = [[10, 56.49], [50, 56.49]];
    expect(worstParallelGap(hA, hNear)).toBeCloseTo(56.49, 6);
  });

  it("nudgeParallel moves a sub-floor run just past the floor", () => {
    // Mirrors the real `_11`/`_15` pair: two verticals 56.44px apart. The nudge
    // moves edge 0's segment away from the partner to exactly PARALLEL_MIN+0.01.
    const polys: Pt[][] = [
      [[1960, 781.5], [1960, 3218]],
      [[1903.559, 2261.5], [1903.559, 3766.75]],
    ];
    const log: string[] = [];
    nudgeParallel(polys, new Map(), log);
    expect(polys[0][0][0]).toBeCloseTo(1963.569, 3);
    expect(polys[0][1][0]).toBeCloseTo(1963.569, 3);
    // Partner untouched, and the gap now clears the floor.
    expect(polys[1][0][0]).toBeCloseTo(1903.559, 6);
    expect(Math.abs(polys[0][0][0] - polys[1][0][0])).toBeGreaterThanOrEqual(60);
    expect(log.some((l) => l.startsWith("PARFIX NUDGE"))).toBe(true);
  });

  it("nudgeParallel skips the segment's own attached box", () => {
    // The nudged segment starts on a box's bottom edge; that box's standoff zone
    // must not block the nudge (attached boxes use ENDPOINT_CLEAR, not STANDOFF).
    const polys: Pt[][] = [
      [[1960, 781.5], [1960, 3218]],
      [[1903.559, 2261.5], [1903.559, 3766.75]],
    ];
    const boxes = new Map<string, GBox>([
      ["flight_line", box(1900, 700, 2020, 781.5)], // segment start on its bottom edge
    ]);
    const log: string[] = [];
    nudgeParallel(polys, boxes, log);
    expect(polys[0][0][0]).toBeCloseTo(1963.569, 3);
    expect(log.some((l) => l.includes("COLBLOCK box"))).toBe(false);
  });

  it("nudgeParallel refuses a lane blocked by another box", () => {
    // A box the segment is NOT attached to sits in the target lane: the nudge is
    // rejected and the polyline is left untouched.
    const polys: Pt[][] = [
      [[1960, 781.5], [1960, 3218]],
      [[1903.559, 2261.5], [1903.559, 3766.75]],
    ];
    const boxes = new Map<string, GBox>([
      ["blocker", box(1950, 1000, 2050, 3000)], // inflated zone covers x=1963.57
    ]);
    const log: string[] = [];
    nudgeParallel(polys, boxes, log);
    expect(polys[0][0][0]).toBeCloseTo(1960, 6);
    expect(polys[0][1][0]).toBeCloseTo(1960, 6);
    expect(log.some((l) => l.includes("COLBLOCK box blocker"))).toBe(true);
  });

  it("nudgeParallel slides past a trapped corridor of parallel runs", () => {
    // Mirrors the post-font `_11` trap: edge 0's vertical sits 29px from edge 1
    // but only 46px from edge 2, so the "just past the floor" seed lane (x=1839)
    // is blocked by edge 2. The nudge must slide monotonically past edge 2 to
    // x = 1854 + PARALLEL_MIN, clearing both partners.
    const polys: Pt[][] = [
      [[1808, 2289], [1808, 3285]],   // edge 0, the nudged run
      [[1779, 2289], [1779, 3285]],   // edge 1, 29px left  (sub-floor partner)
      [[1854, 2253], [1854, 3704]],   // edge 2, 46px right (corridor blocker)
    ];
    const log: string[] = [];
    nudgeParallel(polys, new Map(), log);
    // Slid past edge 2 to exactly PARALLEL_MIN away from it.
    expect(polys[0][0][0]).toBeCloseTo(1914, 3);
    expect(polys[0][1][0]).toBeCloseTo(1914, 3);
    // Both partners untouched, and the run now clears the floor against both.
    expect(polys[1][0][0]).toBeCloseTo(1779, 6);
    expect(polys[2][0][0]).toBeCloseTo(1854, 6);
    expect(Math.abs(polys[0][0][0] - polys[1][0][0])).toBeGreaterThanOrEqual(60);
    expect(Math.abs(polys[0][0][0] - polys[2][0][0])).toBeGreaterThanOrEqual(60);
    expect(log.some((l) => l.startsWith("PARFIX SLIDE"))).toBe(true);
  });

  it("nudgeParallel never slides an anchor run off its endpoint", () => {
    // big.mermaid regression: edge i11's LAST segment (the fan anchor run on
    // `deliverable`) sat 21px from a partner's interior run. The old code slid
    // that segment and dragged the endpoint 154.6px off the box. An anchor run
    // (first/last segment of a multi-segment polyline) must not slide; the
    // partner's interior run moves instead and the endpoint stays put.
    const polys: Pt[][] = [
      // i: 3 points; seg1 is the anchor run (last segment), vertical at 1608.84.
      [[1400, 2900], [1608.84, 2900], [1608.84, 3037.34]],
      // j: 5 points; seg1 is an INTERIOR vertical at 1587.84, 21px from i's run.
      [[1500, 2800], [1587.84, 2800], [1587.84, 3000], [1526.4, 3000], [1526.4, 3037.34]],
    ];
    const log: string[] = [];
    nudgeParallel(polys, new Map(), log);
    // i's anchor run and its endpoint are untouched.
    expect(polys[0][1][0]).toBeCloseTo(1608.84, 6);
    expect(polys[0][2][0]).toBeCloseTo(1608.84, 6);
    // j's interior run moved away to exactly PARALLEL_MIN from i's run.
    expect(polys[1][1][0]).toBeCloseTo(1548.83, 2);
    expect(Math.abs(polys[0][1][0] - polys[1][1][0])).toBeGreaterThanOrEqual(60);
    // The fix was applied to the partner (-J), not to i's anchor run.
    expect(log.some((l) => /PARFIX (NUDGE|SLIDE)-J /.test(l))).toBe(true);
    expect(log.some((l) => /i0 seg1 /.test(l))).toBe(false);
  });
});