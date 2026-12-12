/// ER shape post-processing.
///
/// mermaid's ER renderer hard-codes several things we can't change via config or
/// themeVariables (see plans/003 and plans/004):
///
///   1. Entity boxes are sharp-cornered rectangles. The reference renders in
///      `screenshots/Rendering/` have rounded corners (~6px radius).
///   2. Relationship lines use `curve: "basis"` (a bezier) with sharp elbows.
///      The reference uses straight, orthogonal segments with rounded elbows.
///   3. Relationship-line endpoints land inside / at the corner of the entity
///      boxes. The reference attaches them at the MIDPOINT of the box edge so the
///      crow's-foot markers sit right on the border.
///   4. Entities shrink to fit their content with no floor. The reference boxes
///      have a comfortable default size (~207x92 CSS) with extra bottom
///      whitespace, so we enforce a minimum box size (top edge fixed, growth
///      downward, matching mermaid's top-anchored content).
///   5. mermaid emits a clipped `viewBox` (+ a `max-width` style) from a wrong
///      measurement, cropping the diagram. We recompute it from real content.
///
/// None of these are exposed as options, so we rewrite the rendered SVG string
/// after mermaid produces it. This module is pure (string in -> string out) so
/// it can be unit-tested and reused by the headless harness in
/// `tools/er-render.mjs`.
///
/// It only touches ER diagrams: the whole pass is skipped unless the SVG root
/// carries the `erDiagram` class, because `.outer-path` is also used by other
/// diagram types (flowchart nodes, etc.).

/// Corner radius (mermaid local units ~= CSS px at scale 1) for entity boxes and
/// relationship-line elbows. Sampled from the reference PNGs: the top-left arc of
/// ER2 spans ~10px at 1.5x DPR ~= 6.7 CSS px, so 6 is the closest clean value.
const CORNER_RADIUS = 6;

/// Minimum entity box size, matching the reference renders (ER2 box1 is
/// 310x138 device px at 1.5x DPR ~= 207x92 CSS px).
const MIN_ENTITY_WIDTH = 207;
const MIN_ENTITY_HEIGHT = 92;

/// Padding added around the recomputed content bounding box for the viewBox.
/// mermaid's own `setupViewPortForSVG` uses padding = 8.
const VIEWBOX_PADDING = 8;

/// One [x, y] coordinate pair.
type Pt = [number, number];

/// Round to 3 decimals so output stays compact and stable.
const f = (n: number) => Math.round(n * 1000) / 1000;

/// Pull every coordinate pair out of a path `d` string, in order. Control
/// points of mermaid's collinear cubics lie on the segment, so the min/max over
/// all pairs still yields the true bounding box of the shape.
function pathPoints(d: string): Pt[] {
  const pts: Pt[] = [];
  const re = /(-?\d*\.?\d+(?:e-?\d+)?)[,\s]+(-?\d*\.?\d+(?:e-?\d+)?)/gi;
  let m: RegExpExecArray | null;
  while ((m = re.exec(d)) !== null) {
    pts.push([parseFloat(m[1]), parseFloat(m[2])]);
  }
  return pts;
}

/// Bounding box [x0, y0, x1, y1] over a set of points.
function bbox(pts: Pt[]): [number, number, number, number] {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const [x, y] of pts) {
    if (x < x0) x0 = x;
    if (y < y0) y0 = y;
    if (x > x1) x1 = x;
    if (y > y1) y1 = y;
  }
  return [x0, y0, x1, y1];
}

/// A rounded-rectangle path with the given radius, clamped to the box size.
function roundedRect(x0: number, y0: number, x1: number, y1: number, r: number): string {
  const w = x1 - x0, h = y1 - y0;
  const rr = Math.min(r, w / 2, h / 2);
  return (
    `M${f(x0 + rr)} ${f(y0)} L${f(x1 - rr)} ${f(y0)} ` +
    `Q${f(x1)} ${f(y0)} ${f(x1)} ${f(y0 + rr)} L${f(x1)} ${f(y1 - rr)} ` +
    `Q${f(x1)} ${f(y1)} ${f(x1 - rr)} ${f(y1)} L${f(x0 + rr)} ${f(y1)} ` +
    `Q${f(x0)} ${f(y1)} ${f(x0)} ${f(y1 - rr)} L${f(x0)} ${f(y0 + rr)} ` +
    `Q${f(x0)} ${f(y0)} ${f(x0 + rr)} ${f(y0)} Z`
  );
}

/// Find every balanced `<g ...>...</g>` group whose opening tag matches
/// `isMatch`, returning absolute [start, end) ranges over `svg`.
function findGroups(svg: string, isMatch: (openTag: string) => boolean) {
  const out: { start: number; end: number; attrs: string }[] = [];
  const tagRe = /<g\b[^>]*>|<\/g>/g;
  const stack: { start: number; attrs: string; matched: boolean }[] = [];
  let m: RegExpExecArray | null;
  while ((m = tagRe.exec(svg)) !== null) {
    if (m[0][1] === "/") {
      const o = stack.pop();
      if (o && o.matched) out.push({ start: o.start, end: m.index + m[0].length, attrs: o.attrs });
    } else {
      stack.push({ start: m.index, attrs: m[0], matched: isMatch(m[0]) });
    }
  }
  return out;
}

/// Parse `transform="translate(x, y)"` from an opening-tag string.
function translateOf(attrs: string): Pt | null {
  const m = /transform="translate\(([-\d.]+)[,\s]+([-\d.]+)\)"/.exec(attrs);
  return m ? [parseFloat(m[1]), parseFloat(m[2])] : null;
}

/// Union local bounding box of the paths inside a node's `<g class="outer-path">`.
function outerPathLocalBBox(inner: string): [number, number, number, number] | null {
  const gm = /<g class="outer-path"[^>]*>([\s\S]*?)<\/g>/.exec(inner);
  if (!gm) return null;
  let box: [number, number, number, number] | null = null;
  for (const pm of gm[1].matchAll(/<path\b[^>]*\bd="([^"]*)"/g)) {
    const pts = pathPoints(pm[1]);
    if (!pts.length) continue;
    const b = bbox(pts);
    if (!box) box = b;
    else box = [Math.min(box[0], b[0]), Math.min(box[1], b[1]), Math.max(box[2], b[2]), Math.max(box[3], b[3])];
  }
  return box;
}

/// Apply disjoint string edits right-to-left so indices stay valid.
function applyEdits(svg: string, edits: { start: number; end: number; text: string }[]): string {
  edits.sort((a, b) => b.start - a.start);
  let out = svg;
  for (const e of edits) out = out.slice(0, e.start) + e.text + out.slice(e.end);
  return out;
}

/// Node-group ids look like `<configId>-entity-<NAME>-<idx>`; reduce to a
/// `NAME#idx` key that relationship-line `data-id` attributes can be matched on.
function entityKey(id: string): string | null {
  const m = /-entity-(.+)-(\d+)$/.exec(id);
  return m ? `${m[1]}#${m[2]}` : null;
}

/// relationshipLine `data-id` looks like `id_entity-A-0_entity-B-1_2`.
/// Returns the two `NAME#idx` endpoint keys, or null if unparseable.
function parseRelIds(dataId: string): [string, string] | null {
  const m = /^id_entity-(.+?)_entity-(.+?)_\d+$/.exec(dataId);
  if (!m) return null;
  const a = /(.+)-(\d+)$/.exec(m[1]);
  const b = /(.+)-(\d+)$/.exec(m[2]);
  return a && b ? [`${a[1]}#${a[2]}`, `${b[1]}#${b[2]}`] : null;
}

/// Global box of one entity: edge midpoints + centre, for endpoint snapping.
type GBox = { x0: number; y0: number; x1: number; y1: number; cx: number; cy: number };

/// Two boxes are on the same ER rank when their centre y's coincide (within a
/// pixel of float noise). Same-rank entities connect left/right; different-rank
/// entities connect bottom/top. Single source of truth for that decision so the
/// attachment and the elbow routing can never disagree.
function sameRank(ba: GBox, bb: GBox): boolean {
  return Math.abs(ba.cy - bb.cy) < 1;
}

/// Edge midpoints for a relationship between two boxes.
///
/// mermaid's ER layout is rank-based (top-to-bottom): entities on the same rank
/// share a centre y and connect left/right; entities on different ranks connect
/// bottom/top. Nearest-edge-midpoint snapping is unreliable once boxes are
/// resized (the old inside-box endpoint can end up closest to the wrong edge),
/// so we decide by rank instead.
function attachPoints(ba: GBox, bb: GBox): [Pt, Pt] {
  if (sameRank(ba, bb)) {
    // same rank -> horizontal attachment
    return ba.cx < bb.cx
      ? [[ba.x1, ba.cy], [bb.x0, bb.cy]]
      : [[ba.x0, ba.cy], [bb.x1, bb.cy]];
  }
  // different ranks -> vertical attachment
  return ba.cy < bb.cy
    ? [[ba.cx, ba.y1], [bb.cx, bb.y0]]
    : [[ba.cx, ba.y0], [bb.cx, bb.y1]];
}

/// Orthogonal route between two edge midpoints: straight when aligned, else a
/// single elbow.
///
/// `vertical` is the attachment direction and MUST drive the elbow shape: a
/// bottom/top attachment has to leave and arrive perpendicular to the horizontal
/// box edge, so its first and last segments are vertical (elbow in the middle of
/// the rank gap). A left/right attachment does the mirror. Routing by aspect
/// ratio instead made a wide-but-shallow gap (e.g. ORDER->LINE_ITEM: 120px across,
/// 8px down) run horizontally ALONG both box edges, which read as a line skimming
/// the boxes rather than a connector.
function routeEdges(s: Pt, e: Pt, vertical: boolean): Pt[] {
  const eps = 0.5;
  if (Math.abs(s[0] - e[0]) < eps || Math.abs(s[1] - e[1]) < eps) return [s, e];
  if (vertical) {
    const ym = (s[1] + e[1]) / 2;
    return [s, [s[0], ym], [e[0], ym], e];
  }
  const xm = (s[0] + e[0]) / 2;
  return [s, [xm, s[1]], [xm, e[1]], e];
}

/// Polyline -> path with each interior corner replaced by a radius-r quadratic
/// arc, so elbows are rounded instead of sharp. The radius is clamped per
/// corner to half the length of each adjacent segment, so short middle segments
/// (e.g. an 8px rank gap) don't produce overlapping arcs that double back.
function roundedPolyline(pts: Pt[], r: number): string {
  if (pts.length < 2) return "";
  let d = `M${f(pts[0][0])} ${f(pts[0][1])}`;
  for (let i = 1; i < pts.length - 1; i++) {
    const a = pts[i - 1], p = pts[i], b = pts[i + 1];
    let ix = p[0] - a[0], iy = p[1] - a[1];
    let ox = b[0] - p[0], oy = b[1] - p[1];
    const li = Math.hypot(ix, iy), lo = Math.hypot(ox, oy);
    if (li === 0 || lo === 0) { d += ` L${f(p[0])} ${f(p[1])}`; continue; }
    ix /= li; iy /= li; ox /= lo; oy /= lo;
    const rr = Math.min(r, li / 2, lo / 2);
    d += ` L${f(p[0] - ix * rr)} ${f(p[1] - iy * rr)} Q${f(p[0])} ${f(p[1])} ${f(p[0] + ox * rr)} ${f(p[1] + oy * rr)}`;
  }
  const last = pts[pts.length - 1];
  return d + ` L${f(last[0])} ${f(last[1])}`;
}

/// Enforce the minimum entity size and round every entity box.
///
/// mermaid's erBox anchors content to the TOP of the box (name at the top, then
/// attribute rows), so growing a box keeps its top edge fixed and extends the
/// bottom edge downward — the extra space becomes bottom whitespace, exactly as
/// in the reference renders. The two horizontal dividers span the full width and
/// the vertical column separator runs to the box bottom, so both are re-spanned
/// to the new extents.
function fixEntityBoxes(svg: string): string {
  const edits: { start: number; end: number; text: string }[] = [];
  for (const node of findGroups(svg, (t) => /class="node\b/.test(t))) {
    const orig = svg.slice(node.start, node.end);
    const box = outerPathLocalBBox(orig);
    if (!box) continue;
    const [x0, y0, x1, y1] = box;
    const newW = Math.max(x1 - x0, MIN_ENTITY_WIDTH);
    const newH = Math.max(y1 - y0, MIN_ENTITY_HEIGHT);
    const nx0 = -newW / 2, nx1 = newW / 2, ny0 = y0, ny1 = y0 + newH;
    const rd = roundedRect(nx0, ny0, nx1, ny1, CORNER_RADIUS);
    let inner = orig.replace(
      /(<g class="outer-path"[^>]*>)([\s\S]*?)(<\/g>)/,
      (_w, open: string, body: string, close: string) =>
        open + body.replace(/\bd="[^"]*"/g, `d="${rd}"`) + close
    );
    // Re-span the dividers: mermaid draws them as rough.js cubics at the
    // ORIGINAL content extents. Keep the invisible fill path (stroke="none")
    // untouched and rewrite only the visible stroke to a clean straight line at
    // the NEW box extents (full width for horizontals, down to the new bottom
    // for the vertical column separator). The <g class="divider"> wrapper is
    // preserved so the structure still matches mermaid's output.
    inner = inner.replace(
      /(<g class="divider"[^>]*>)([\s\S]*?)(<\/g>)/g,
      (_w, open: string, body: string, close: string) =>
        open +
        body.replace(/<path\b[^>]*\bd="([^"]*)"[^>]*>/g, (tag: string, d: string) => {
          if (/stroke="none"/.test(tag)) return tag; // invisible fill path; leave it
          const pts = pathPoints(d);
          if (pts.length < 2) return tag;
          const xs = pts.map((p) => p[0]), ys = pts.map((p) => p[1]);
          const horiz = Math.max(...ys) - Math.min(...ys) < 0.01;
          const vert = Math.max(...xs) - Math.min(...xs) < 0.01;
          if (horiz) return tag.replace(`d="${d}"`, `d="M${f(nx0)} ${f(ys[0])} L${f(nx1)} ${f(ys[0])}"`);
          if (vert) return tag.replace(`d="${d}"`, `d="M${f(xs[0])} ${f(Math.min(...ys))} L${f(xs[0])} ${f(ny1)}"`);
          return tag;
        }) +
        close
    );
    if (inner !== orig) edits.push({ start: node.start, end: node.end, text: inner });
  }
  return applyEdits(svg, edits);
}

/// Snap every relationship line's endpoints to entity edge midpoints and rebuild
/// the line as straight/rounded-elbow segments.
///
/// mermaid places endpoints inside the boxes (and the crow's-foot markers with
/// them). Each `relationshipLine` carries `data-id="id_entity-A-i_entity-B-j_n"`,
/// which maps to the two node groups (`<configId>-entity-A-i`). We look up both
/// boxes, pick the edge midpoint nearest each original endpoint, and re-route.
function attachEdgesAtMidpoints(svg: string): string {
  const boxes = new Map<string, GBox>();
  for (const node of findGroups(svg, (t) => /class="node\b/.test(t))) {
    const idm = /id="([^"]*)"/.exec(node.attrs);
    const tr = translateOf(node.attrs);
    const lb = outerPathLocalBBox(svg.slice(node.start, node.end));
    if (!idm || !tr || !lb) continue;
    const key = entityKey(idm[1]);
    if (!key) continue;
    const x0 = tr[0] + lb[0], y0 = tr[1] + lb[1];
    const x1 = tr[0] + lb[2], y1 = tr[1] + lb[3];
    boxes.set(key, { x0, y0, x1, y1, cx: (x0 + x1) / 2, cy: (y0 + y1) / 2 });
  }
  return svg.replace(/<path\b[^>]*>/g, (tag) => {
    if (!/relationshipLine/.test(tag)) return tag;
    const dm = /\bd="([^"]*)"/.exec(tag);
    const idm = /data-id="([^"]*)"/.exec(tag);
    if (!dm || !idm) return tag;
    const ids = parseRelIds(idm[1]);
    if (!ids) return tag;
    const ba = boxes.get(ids[0]), bb = boxes.get(ids[1]);
    if (!ba || !bb) return tag;
    const pts = pathPoints(dm[1]);
    if (pts.length < 2) return tag;
    const vertical = !sameRank(ba, bb);
    const [s, e] = attachPoints(ba, bb);
    const nd = roundedPolyline(routeEdges(s, e, vertical), CORNER_RADIUS);
    return tag.replace(`d="${dm[1]}"`, `d="${nd}"`);
  });
}

/// Recompute the viewBox (and drop the clipping `max-width`) from the real
/// content bounding box: entity boxes, relationship lines, and any finite
/// `translate(...)` (edge labels). mermaid's own measurement is wrong under
/// jsdom/odd fonts and crops the diagram.
function normalizeViewBox(svg: string): string {
  const pts: Pt[] = [];
  for (const node of findGroups(svg, (t) => /class="node\b/.test(t))) {
    const tr = translateOf(node.attrs);
    const lb = outerPathLocalBBox(svg.slice(node.start, node.end));
    if (tr && lb) {
      pts.push([tr[0] + lb[0], tr[1] + lb[1]]);
      pts.push([tr[0] + lb[2], tr[1] + lb[3]]);
    }
  }
  for (const m of svg.matchAll(/<path\b[^>]*>/g)) {
    if (!/relationshipLine/.test(m[0])) continue;
    const dm = /\bd="([^"]*)"/.exec(m[0]);
    if (dm) pts.push(...pathPoints(dm[1]));
  }
  for (const m of svg.matchAll(/transform="translate\(([-\d.]+)[,\s]+([-\d.]+)\)"/g)) {
    const x = parseFloat(m[1]), y = parseFloat(m[2]);
    if (Number.isFinite(x) && Number.isFinite(y)) pts.push([x, y]);
  }
  if (!pts.length) return svg;
  const b = bbox(pts);
  const x0 = b[0] - VIEWBOX_PADDING, y0 = b[1] - VIEWBOX_PADDING;
  const x1 = b[2] + VIEWBOX_PADDING, y1 = b[3] + VIEWBOX_PADDING;
  let out = svg.replace(/viewBox="[^"]*"/, `viewBox="${f(x0)} ${f(y0)} ${f(x1 - x0)} ${f(y1 - y0)}"`);
  out = out.replace(/max-width:\s*[^;"]*/, "max-width: none");
  return out;
}

/// Apply all ER shape fixes to a rendered mermaid SVG string.
///
/// No-op for non-ER diagrams (anything whose root lacks the `erDiagram` class),
/// so flowchart/sequence/etc. `.outer-path` nodes are never touched.
export function applyErShapeFixes(svg: string): string {
  if (!/\berDiagram\b/.test(svg)) return svg;
  let out = fixEntityBoxes(svg);
  out = attachEdgesAtMidpoints(out);
  out = normalizeViewBox(out);
  return out;
}