/// ER shape post-processing.
///
/// mermaid's ER renderer hard-codes two things we can't change via config or
/// themeVariables (see plans/003):
///
///   1. Entity boxes are drawn as sharp-cornered rectangles. The reference
///      renders in `screenshots/Rendering/` have rounded corners (~6px radius).
///   2. Relationship lines use `curve: "basis"` (a bezier). The reference uses
///      straight, orthogonal segments.
///
/// Neither is exposed as an option, so we rewrite the rendered SVG string after
/// mermaid produces it. This module is pure (string in → string out) so it can
/// be unit-tested and reused by the headless harness in `tools/er-render.mjs`.
///
/// It only touches ER diagrams: the whole pass is skipped unless the SVG root
/// carries the `erDiagram` class, because `.outer-path` is also used by other
/// diagram types (flowchart nodes, etc.).

/// Corner radius (in mermaid local units ≈ CSS px at scale 1) for entity boxes.
/// Sampled from the reference PNGs: the top-left arc of ER2 spans ~10px at
/// 1.5× DPR ≈ 6.7 CSS px, so 6 is the closest clean value.
const ENTITY_CORNER_RADIUS = 6;

/// One [x, y] coordinate pair extracted from a path's `d` attribute.
type Pt = [number, number];

/// Pull every coordinate pair out of a path `d` string, in order. Control
/// points of mermaid's collinear cubics lie on the segment, so the min/max over
/// all pairs still yields the true bounding box of the shape.
function pathPoints(d: string): Pt[] {
  const pts: Pt[] = [];
  // Match numbers that form x,y pairs. We accept optional commas/whitespace.
  const re = /(-?\d*\.?\d+(?:e-?\d+)?)[,\s]+(-?\d*\.?\d+(?:e-?\d+)?)/gi;
  let m: RegExpExecArray | null;
  while ((m = re.exec(d)) !== null) {
    pts.push([parseFloat(m[1]), parseFloat(m[2])]);
  }
  return pts;
}

/// Bounding box [x0, y0, x1, y1] over a set of points.
function bbox(pts: Pt[]): [number, number, number, number] {
  let x0 = Infinity;
  let y0 = Infinity;
  let x1 = -Infinity;
  let y1 = -Infinity;
  for (const [x, y] of pts) {
    if (x < x0) x0 = x;
    if (y < y0) y0 = y;
    if (x > x1) x1 = x;
    if (y > y1) y1 = y;
  }
  return [x0, y0, x1, y1];
}

/// A rounded-rectangle path with the given radius, clamped to the box size.
function roundedRect(
  x0: number,
  y0: number,
  x1: number,
  y1: number,
  r: number
): string {
  const w = x1 - x0;
  const h = y1 - y0;
  const rr = Math.min(r, w / 2, h / 2);
  const f = (n: number) => Math.round(n * 1000) / 1000;
  return (
    `M${f(x0 + rr)} ${f(y0)} ` +
    `L${f(x1 - rr)} ${f(y0)} ` +
    `Q${f(x1)} ${f(y0)} ${f(x1)} ${f(y0 + rr)} ` +
    `L${f(x1)} ${f(y1 - rr)} ` +
    `Q${f(x1)} ${f(y1)} ${f(x1 - rr)} ${f(y1)} ` +
    `L${f(x0 + rr)} ${f(y1)} ` +
    `Q${f(x0)} ${f(y1)} ${f(x0)} ${f(y1 - rr)} ` +
    `L${f(x0)} ${f(y0 + rr)} ` +
    `Q${f(x0)} ${f(y0)} ${f(x0 + rr)} ${f(y0)} Z`
  );
}

/// Round the corners of every entity box in an ER SVG.
///
/// Each `<g class="outer-path">` holds the box's fill path and its border path,
/// both describing the same rectangle. We compute the shared bounding box and
/// rewrite every path inside the group to the same rounded rectangle, preserving
/// each path's fill/stroke attributes.
function roundEntityCorners(svg: string): string {
  return svg.replace(
    /<g class="outer-path"[^>]*>([\s\S]*?)<\/g>/g,
    (whole, inner: string) => {
      const paths: { tag: string; d: string }[] = [];
      const tagRe = /<path\b[^>]*\bd="([^"]*)"[^>]*>/g;
      let m: RegExpExecArray | null;
      while ((m = tagRe.exec(inner)) !== null) {
        paths.push({ tag: m[0], d: m[1] });
      }
      if (paths.length === 0) return whole;
      // Union bbox across all paths in the group.
      let box: [number, number, number, number] | null = null;
      for (const p of paths) {
        const pts = pathPoints(p.d);
        if (pts.length === 0) continue;
        const b = bbox(pts);
        if (!box) box = b;
        else {
          box = [
            Math.min(box[0], b[0]),
            Math.min(box[1], b[1]),
            Math.max(box[2], b[2]),
            Math.max(box[3], b[3]),
          ];
        }
      }
      if (!box) return whole;
      const rd = roundedRect(box[0], box[1], box[2], box[3], ENTITY_CORNER_RADIUS);
      let out = inner;
      for (const p of paths) {
        out = out.replace(p.tag, p.tag.replace(`d="${p.d}"`, `d="${rd}"`));
      }
      return whole.replace(inner, out);
    }
  );
}

/// Orthogonalise every relationship line.
///
/// mermaid emits a basis bezier (`M.. L.. C.. C.. L..`). We take the first and
/// last coordinate as the endpoints and replace the curve with straight
/// axis-aligned segments: a plain line when the endpoints share an axis, else a
/// single-elbow V-H-V / H-V-H route. Endpoints (and therefore the crow's-foot
/// markers) are unchanged.
function orthogonalizeEdges(svg: string): string {
  return svg.replace(/<path\b[^>]*>/g, (tag) => {
    const cls = /\bclass="([^"]*)"/.exec(tag);
    if (!cls || !cls[1].includes("relationshipLine")) return tag;
    const dm = /\bd="([^"]*)"/.exec(tag);
    if (!dm) return tag;
    const pts = pathPoints(dm[1]);
    if (pts.length < 2) return tag;
    const [x0, y0] = pts[0];
    const [x1, y1] = pts[pts.length - 1];
    const f = (n: number) => Math.round(n * 1000) / 1000;
    const eps = 0.5;
    let nd: string;
    if (Math.abs(x1 - x0) < eps && Math.abs(y1 - y0) < eps) {
      nd = tag; // degenerate; leave as-is
    } else if (Math.abs(x1 - x0) < eps) {
      nd = `M${f(x0)} ${f(y0)} L${f(x1)} ${f(y1)}`; // straight vertical
    } else if (Math.abs(y1 - y0) < eps) {
      nd = `M${f(x0)} ${f(y0)} L${f(x1)} ${f(y1)}`; // straight horizontal
    } else if (Math.abs(y1 - y0) >= Math.abs(x1 - x0)) {
      // vertical-first elbow (ER flows top-to-bottom by default)
      const ym = f((y0 + y1) / 2);
      nd = `M${f(x0)} ${f(y0)} L${f(x0)} ${ym} L${f(x1)} ${ym} L${f(x1)} ${f(y1)}`;
    } else {
      // horizontal-first elbow
      const xm = f((x0 + x1) / 2);
      nd = `M${f(x0)} ${f(y0)} L${f(xm)} ${f(y0)} L${f(xm)} ${f(y1)} L${f(x1)} ${f(y1)}`;
    }
    return tag.replace(`d="${dm[1]}"`, `d="${nd}"`);
  });
}

/// Apply all ER shape fixes to a rendered mermaid SVG string.
///
/// No-op for non-ER diagrams (anything whose root lacks the `erDiagram` class),
/// so flowchart/sequence/etc. `.outer-path` nodes are never touched.
export function applyErShapeFixes(svg: string): string {
  if (!/\berDiagram\b/.test(svg)) return svg;
  let out = roundEntityCorners(svg);
  out = orthogonalizeEdges(out);
  return out;
}