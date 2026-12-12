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
///      boxes, and every connector on one edge stacks at the edge midpoint. The
///      reference attaches them right on the border; we snap them to the edge,
///      fan several connectors on one side out along it, and draw a semicircular
///      hop where connectors cross.
///   4. Entities shrink to fit their content with no floor. The reference boxes
///      have a comfortable default size (~207x92 CSS) with extra bottom
///      whitespace, so we enforce a minimum box size (top edge fixed, growth
///      downward, matching mermaid's top-anchored content).
///   5. mermaid emits a clipped `viewBox` (+ a `max-width` style) from a wrong
///      measurement, cropping the diagram. We recompute it from real content.
///   6. Crow's-foot markers are drawn in marker units scaled by stroke width
///      (an 18x18 marker renders 36px on our 2px lines), far bigger than the
///      reference's ~14px LineHead glyphs. We pin them to a fixed, reference-
///      like size via viewBox + `userSpaceOnUse`.
///   7. Edge labels sit at the midpoint of mermaid's ORIGINAL curve; after our
///      rerouting they drift off the line (some on `translate(undefined, NaN)`).
///      We re-center each label on the half-length midpoint of its final path.
///   8. The `nodes` group is emitted AFTER `edgePaths`/`edgeLabels`, so the white
///      entity boxes paint over the connectors, hiding segments that pass near a
///      box. The reference paints boxes first and lines on top; we reorder.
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
/// relationship-line elbows. The Miro reference export (`notes/big-er-rendered.svg`)
/// uses rx="8" rects and radius-8 quadratic elbows, so 8 is the target.
const CORNER_RADIUS = 8;

/// Radius of the semicircular "hop" (line jump) drawn where two connectors
/// cross. Matches the elbow radius so a hop reads as part of the same line
/// language as the rounded corners.
const HOP_RADIUS = 8;

/// Corner margin, as a fraction of the side length, used when fanning several
/// connectors along one entity edge so attachment points never sit on a rounded
/// corner.
const SIDE_INSET_FRACTION = 0.25;

/// Scale factor applied to mermaid's crow's-foot markers. mermaid draws them in
/// marker units with the default `markerUnits="strokeWidth"`, so with our 2px
/// relationship lines an 18x18 marker renders 36px wide — far bigger than the
/// reference's ~14px LineHead glyphs. We give each marker a viewBox equal to its
/// nominal size, switch to `userSpaceOnUse`, and shrink by this factor so the
/// glyph renders at a fixed, reference-like pixel size regardless of stroke
/// width. refX/refY are in viewBox units, so the anchor (the line endpoint) is
/// preserved.
const MARKER_SCALE = 0.75;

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

/// Which edge of `box` a relationship to `other` attaches to, plus the *cross*
/// coordinate used to order a fan of connectors on that edge: the other box's
/// centre x for a vertical (bottom/top) attachment, centre y for a horizontal
/// (left/right) one.
///
/// mermaid's ER layout is rank-based (top-to-bottom): entities on the same rank
/// share a centre y and connect left/right; entities on different ranks connect
/// bottom/top. Nearest-edge-midpoint snapping is unreliable once boxes are
/// resized (the old inside-box endpoint can end up closest to the wrong edge),
/// so we decide by rank instead.
type Side = "top" | "bottom" | "left" | "right";

function attachSide(box: GBox, other: GBox): { side: Side; cross: number } {
  if (sameRank(box, other)) {
    // same rank -> horizontal attachment
    return box.cx < other.cx
      ? { side: "right", cross: other.cy }
      : { side: "left", cross: other.cy };
  }
  // different ranks -> vertical attachment
  return box.cy < other.cy
    ? { side: "bottom", cross: other.cx }
    : { side: "top", cross: other.cx };
}

/// Point on `box`'s `side` edge at distance `off` from that edge's start
/// (left/top corner for horizontal edges, top/left corner for vertical edges).
function sidePoint(box: GBox, side: Side, off: number): Pt {
  switch (side) {
    case "bottom": return [box.x0 + off, box.y1];
    case "top": return [box.x0 + off, box.y0];
    case "right": return [box.x1, box.y0 + off];
    case "left": return [box.x0, box.y0 + off];
  }
}

/// Evenly spread `n` attachment points along a side of length `sideLen`, with a
/// corner inset so no point sits on a rounded corner. n == 1 returns the
/// midpoint, so single-connector sides are byte-for-byte identical to the old
/// midpoint behaviour.
function distributeOffsets(n: number, sideLen: number): number[] {
  if (n <= 1) return [sideLen / 2];
  const inset = Math.min(sideLen * SIDE_INSET_FRACTION, sideLen / 2 - CORNER_RADIUS - 2);
  const lo = inset, hi = sideLen - inset;
  const step = (hi - lo) / (n - 1);
  return Array.from({ length: n }, (_, i) => lo + step * i);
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

/// A semicircular "hop" (line jump) on polyline segment `seg`, centred at `p`.
type Hop = { seg: number; p: Pt };

/// Proper segment-segment intersection point, or null when parallel/collinear
/// or when the hit lies outside either segment.
function segIntersect(p1: Pt, p2: Pt, p3: Pt, p4: Pt): Pt | null {
  const d1x = p2[0] - p1[0], d1y = p2[1] - p1[1];
  const d2x = p4[0] - p3[0], d2y = p4[1] - p3[1];
  const den = d1x * d2y - d1y * d2x;
  if (Math.abs(den) < 1e-9) return null;
  const t = ((p3[0] - p1[0]) * d2y - (p3[1] - p1[1]) * d2x) / den;
  const u = ((p3[0] - p1[0]) * d1y - (p3[1] - p1[1]) * d1x) / den;
  if (t < 0 || t > 1 || u < 0 || u > 1) return null;
  return [p1[0] + t * d1x, p1[1] + t * d1y];
}

/// Bulge direction for a hop on a segment with unit direction (ux, uy): rotate
/// the direction -90°, then flip it to point "up" (negative y) for horizontal
/// runs or "right" (positive x) for vertical runs, so hops are consistent.
function hopNormal(ux: number, uy: number): Pt {
  let nx = uy, ny = -ux;
  if (Math.abs(ux) < 0.5) {
    if (nx < 0) { nx = -nx; ny = -ny; }
  } else if (ny > 0) {
    nx = -nx; ny = -ny;
  }
  return [nx, ny];
}

/// SVG arc sweep flag that makes the arc bulge toward normal (nx, ny).
function hopSweep(ux: number, uy: number, nx: number, ny: number): number {
  return ux * ny - uy * nx < 0 ? 1 : 0;
}

/// Polyline -> path with each interior corner replaced by a radius-r quadratic
/// arc (rounded elbows) and each hop in `hops` drawn as a semicircular `A`-arc
/// that lifts the line over the crossing. The corner radius is clamped per
/// corner to half the length of each adjacent segment, so short middle segments
/// don't produce overlapping arcs that double back. With no hops this is
/// byte-for-byte the old roundedPolyline output.
function buildPath(pts: Pt[], hops: Hop[], r: number): string {
  if (pts.length < 2) return "";
  const bySeg = new Map<number, Hop[]>();
  for (const h of hops) {
    const arr = bySeg.get(h.seg) ?? [];
    arr.push(h);
    bySeg.set(h.seg, arr);
  }
  let d = `M${f(pts[0][0])} ${f(pts[0][1])}`;
  for (let i = 0; i < pts.length - 1; i++) {
    const a = pts[i], b = pts[i + 1];
    let ux = b[0] - a[0], uy = b[1] - a[1];
    const li = Math.hypot(ux, uy);
    if (li === 0) continue;
    ux /= li; uy /= li;
    // Hops on this segment, ordered along it.
    const segHops = (bySeg.get(i) ?? []).slice().sort(
      (p, q) =>
        (p.p[0] - a[0]) * ux + (p.p[1] - a[1]) * uy -
        ((q.p[0] - a[0]) * ux + (q.p[1] - a[1]) * uy)
    );
    for (const h of segHops) {
      const t = (h.p[0] - a[0]) * ux + (h.p[1] - a[1]) * uy;
      const p1: Pt = [a[0] + ux * (t - r), a[1] + uy * (t - r)];
      const p2: Pt = [a[0] + ux * (t + r), a[1] + uy * (t + r)];
      const [nx, ny] = hopNormal(ux, uy);
      d += ` L${f(p1[0])} ${f(p1[1])} A${r} ${r} 0 0 ${hopSweep(ux, uy, nx, ny)} ${f(p2[0])} ${f(p2[1])}`;
    }
    if (i < pts.length - 2) {
      // Interior corner at b: round it with the incoming/outgoing directions.
      const c = pts[i + 2];
      let ox = c[0] - b[0], oy = c[1] - b[1];
      const lo = Math.hypot(ox, oy);
      if (lo === 0) { d += ` L${f(b[0])} ${f(b[1])}`; continue; }
      ox /= lo; oy /= lo;
      const rr = Math.min(r, li / 2, lo / 2);
      d += ` L${f(b[0] - ux * rr)} ${f(b[1] - uy * rr)} Q${f(b[0])} ${f(b[1])} ${f(b[0] + ox * rr)} ${f(b[1] + oy * rr)}`;
    } else {
      d += ` L${f(b[0])} ${f(b[1])}`;
    }
  }
  return d;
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

/// Snap every relationship line's endpoints onto entity edges and rebuild the
/// line as straight/rounded-elbow segments, with two upgrades over the old
/// midpoint snapping (see plans/006):
///
///   1. **Distributed attachment.** Endpoints are grouped by (entity, side); a
///      side carrying several connectors fans them out along the edge, ordered
///      by the other endpoint's cross coordinate, instead of stacking them all
///      at the midpoint. A single connector still lands at the midpoint.
///   2. **Line jumps.** Where two routed polylines cross, the later one (higher
///      document order) gets a semicircular hop at the crossing so the overlap
///      reads clearly.
///
/// mermaid places endpoints inside the boxes (and the crow's-foot markers with
/// them). Each `relationshipLine` carries `data-id="id_entity-A-i_entity-B-j_n"`,
/// which maps to the two node groups (`<configId>-entity-A-i`). We look up both
/// boxes and re-route.
function routeRelationships(svg: string): string {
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

  // Collect relationship lines in document order.
  const rels: { start: number; end: number; tag: string; d: string; ids: [string, string] }[] = [];
  const tagRe = /<path\b[^>]*>/g;
  let m: RegExpExecArray | null;
  while ((m = tagRe.exec(svg)) !== null) {
    if (!/relationshipLine/.test(m[0])) continue;
    const dm = /\bd="([^"]*)"/.exec(m[0]);
    const idm = /data-id="([^"]*)"/.exec(m[0]);
    if (!dm || !idm) continue;
    const ids = parseRelIds(idm[1]);
    if (!ids) continue;
    rels.push({ start: m.index, end: m.index + m[0].length, tag: m[0], d: dm[1], ids });
  }
  if (!rels.length) return svg;

  // Pass 1: decide each endpoint's side and group them by (entity, side).
  type End = { rel: number; end: 0 | 1; cross: number };
  const groups = new Map<string, End[]>();
  const sides: ({ side: Side; cross: number } | null)[][] = [];
  const push = (key: string, e: End) => {
    const arr = groups.get(key) ?? [];
    arr.push(e);
    groups.set(key, arr);
  };
  for (let i = 0; i < rels.length; i++) {
    const ba = boxes.get(rels[i].ids[0]), bb = boxes.get(rels[i].ids[1]);
    if (!ba || !bb) { sides.push([null, null]); continue; }
    const sa = attachSide(ba, bb), sb = attachSide(bb, ba);
    sides.push([sa, sb]);
    push(`${rels[i].ids[0]}|${sa.side}`, { rel: i, end: 0, cross: sa.cross });
    push(`${rels[i].ids[1]}|${sb.side}`, { rel: i, end: 1, cross: sb.cross });
  }

  // Pass 2: fan each group out along its side, ordered by cross coordinate.
  const offs = new Map<string, number>(); // `${rel}|${end}` -> offset along side
  for (const [key, ends] of groups) {
    ends.sort((a, b) => a.cross - b.cross);
    const bar = key.lastIndexOf("|");
    const box = boxes.get(key.slice(0, bar));
    const side = key.slice(bar + 1) as Side;
    if (!box) continue;
    const sideLen = side === "left" || side === "right" ? box.y1 - box.y0 : box.x1 - box.x0;
    const dist = distributeOffsets(ends.length, sideLen);
    ends.forEach((e, i) => offs.set(`${e.rel}|${e.end}`, dist[i]));
  }

  // Route every relationship into a polyline.
  const polys: Pt[][] = rels.map((rel, i) => {
    const [sa, sb] = sides[i];
    if (!sa || !sb) return [];
    const ba = boxes.get(rel.ids[0])!, bb = boxes.get(rel.ids[1])!;
    const s = sidePoint(ba, sa.side, offs.get(`${i}|0`)!);
    const e = sidePoint(bb, sb.side, offs.get(`${i}|1`)!);
    return routeEdges(s, e, !sameRank(ba, bb));
  });

  // Crossings: for each pair, the higher-index line gets a hop at the crossing.
  const hopList: Hop[][] = polys.map(() => []);
  const nearEnd = (p: Pt, a: Pt, b: Pt) =>
    Math.hypot(p[0] - a[0], p[1] - a[1]) < HOP_RADIUS + CORNER_RADIUS + 2 ||
    Math.hypot(p[0] - b[0], p[1] - b[1]) < HOP_RADIUS + CORNER_RADIUS + 2;
  for (let j = 1; j < polys.length; j++) {
    for (let i = 0; i < j; i++) {
      const A = polys[i], B = polys[j];
      for (let ai = 0; ai < A.length - 1; ai++) {
        for (let bi = 0; bi < B.length - 1; bi++) {
          const p = segIntersect(A[ai], A[ai + 1], B[bi], B[bi + 1]);
          if (!p || nearEnd(p, A[ai], A[ai + 1]) || nearEnd(p, B[bi], B[bi + 1])) continue;
          // Skip if a hop already sits within two radii on this segment.
          if (hopList[j].some((h) => h.seg === bi && Math.hypot(h.p[0] - p[0], h.p[1] - p[1]) < 2 * HOP_RADIUS)) continue;
          hopList[j].push({ seg: bi, p });
        }
      }
    }
  }

  // Emit.
  const edits: { start: number; end: number; text: string }[] = [];
  for (let i = 0; i < rels.length; i++) {
    if (!polys[i].length) continue;
    const nd = buildPath(polys[i], hopList[i], CORNER_RADIUS);
    edits.push({ start: rels[i].start, end: rels[i].end, text: rels[i].tag.replace(`d="${rels[i].d}"`, `d="${nd}"`) });
  }
  return applyEdits(svg, edits);
}

/// Point at half the polyline length of a `buildPath`-style `d` string.
/// M/L contribute their point; Q and A contribute their END point (the control
/// point / arc radii are not on-path vertices). Used to re-center edge labels
/// on the final rerouted line. Returns null for degenerate paths.
function pathMidpoint(d: string): Pt | null {
  const pts: Pt[] = [];
  const cmdRe = /([MLQA])([^MLQA]*)/g;
  let m: RegExpExecArray | null;
  while ((m = cmdRe.exec(d)) !== null) {
    const nums = (m[2].match(/-?\d*\.?\d+(?:e-?\d+)?/g) || []).map(Number);
    if (m[1] === "M" || m[1] === "L") {
      if (nums.length >= 2) pts.push([nums[0], nums[1]]);
    } else if (m[1] === "Q") {
      if (nums.length >= 4) pts.push([nums[2], nums[3]]);
    } else if (m[1] === "A") {
      if (nums.length >= 7) pts.push([nums[5], nums[6]]);
    }
  }
  if (pts.length < 2) return null;
  const segLen: number[] = [];
  let total = 0;
  for (let i = 0; i < pts.length - 1; i++) {
    const L = Math.hypot(pts[i + 1][0] - pts[i][0], pts[i + 1][1] - pts[i][1]);
    segLen.push(L);
    total += L;
  }
  let acc = 0;
  for (let i = 0; i < segLen.length; i++) {
    if (acc + segLen[i] >= total / 2) {
      const t = segLen[i] === 0 ? 0 : (total / 2 - acc) / segLen[i];
      return [pts[i][0] + (pts[i + 1][0] - pts[i][0]) * t, pts[i][1] + (pts[i + 1][1] - pts[i][1]) * t];
    }
    acc += segLen[i];
  }
  return pts[pts.length - 1];
}

/// Shrink mermaid's crow's-foot markers to a fixed, reference-like size (see
/// MARKER_SCALE). Each marker gains a viewBox equal to its nominal
/// markerWidth/Height (so its glyph content keeps fitting) and switches to
/// `userSpaceOnUse`; the nominal size is then multiplied by MARKER_SCALE.
function scaleMarkers(svg: string): string {
  return svg.replace(/<marker\b[^>]*>/g, (tag) => {
    const w = /markerWidth="([\d.]+)"/.exec(tag);
    const h = /markerHeight="([\d.]+)"/.exec(tag);
    if (!w || !h) return tag;
    const mw = parseFloat(w[1]), mh = parseFloat(h[1]);
    if (!(mw > 0) || !(mh > 0)) return tag;
    let out = tag;
    if (!/\bviewBox=/.test(out)) out = out.replace(/>/, ` viewBox="0 0 ${mw} ${mh}">`);
    out = out.replace(/markerWidth="[\d.]+"/, `markerWidth="${f(mw * MARKER_SCALE)}"`);
    out = out.replace(/markerHeight="[\d.]+"/, `markerHeight="${f(mh * MARKER_SCALE)}"`);
    if (/\bmarkerUnits=/.test(out)) {
      out = out.replace(/markerUnits="[^"]*"/, 'markerUnits="userSpaceOnUse"');
    } else {
      out = out.replace(/>/, ' markerUnits="userSpaceOnUse">');
    }
    return out;
  });
}

/// mermaid positions each edge label at the midpoint of the ORIGINAL smooth
/// curve; our rerouting rewrites the path, so labels drift away from their line
/// (and some land on `translate(undefined, NaN)` when mermaid's own measurement
/// fails). Move every edgeLabel to the half-length midpoint of its FINAL
/// relationshipLine path. The path and the label's inner `g.label` carry the
/// same `data-id`, so matching is by id with document order as fallback. The
/// outer `g.edgeLabel` transform is replaced; the inner centering offset (set
/// from the measured label size in a real browser) is preserved.
function repositionEdgeLabels(svg: string): string {
  const rels: { id: string; d: string }[] = [];
  const tagRe = /<path\b[^>]*>/g;
  let m: RegExpExecArray | null;
  while ((m = tagRe.exec(svg)) !== null) {
    if (!/relationshipLine/.test(m[0])) continue;
    const dm = /\bd="([^"]*)"/.exec(m[0]);
    const idm = /data-id="([^"]*)"/.exec(m[0]);
    if (!dm) continue;
    rels.push({ id: idm ? idm[1] : "", d: dm[1] });
  }
  if (!rels.length) return svg;
  const byId = new Map<string, number>();
  rels.forEach((r, i) => { if (r.id) byId.set(r.id, i); });

  const edits: { start: number; end: number; text: string }[] = [];
  const labRe = /<g\b[^>]*class="edgeLabel"[^>]*>/g;
  let order = 0;
  while ((m = labRe.exec(svg)) !== null) {
    const tag = m[0];
    // The data-id lives on the inner g.label, just after this open tag.
    const idm = /data-id="([^"]*)"/.exec(svg.slice(m.index, m.index + 500));
    const idx = (idm && byId.get(idm[1])) ?? order;
    order++;
    const rel = rels[idx];
    if (!rel) continue;
    const mid = pathMidpoint(rel.d);
    if (!mid) continue;
    const nt = tag.replace(/transform="[^"]*"/, `transform="translate(${f(mid[0])}, ${f(mid[1])})"`);
    if (nt !== tag) edits.push({ start: m.index, end: m.index + tag.length, text: nt });
  }
  return applyEdits(svg, edits);
}

/// mermaid emits `<g class="root">` with children ordered clusters, edgePaths,
/// edgeLabels, nodes — so the white entity boxes paint OVER the connector
/// lines, hiding line segments (and markers) that pass near a box and making
/// connectors look broken. The Miro reference draws boxes FIRST and lines on
/// top. Reorder the root's children to nodes, edgePaths, edgeLabels so lines
/// and their labels paint above the boxes. No-op when the groups are missing
/// or already in the right order.
function liftEdgesAboveNodes(svg: string): string {
  const pick = (cls: string) =>
    findGroups(svg, (t) => t.includes(`class="${cls}"`))[0] ?? null;
  const ep = pick("edgePaths");
  const nd = pick("nodes");
  if (!ep || !nd || nd.start < ep.start) return svg;

  // Move the nodes group in front of edgePaths (and delete it from its old
  // position). edgeLabels stays where it is, i.e. after edgePaths, so the final
  // paint order is nodes -> edgePaths -> edgeLabels.
  const ndText = svg.slice(nd.start, nd.end);
  return applyEdits(svg, [
    { start: ep.start, end: ep.start, text: ndText },
    { start: nd.start, end: nd.end, text: "" },
  ]);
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
  out = routeRelationships(out);
  out = repositionEdgeLabels(out);
  out = scaleMarkers(out);
  out = liftEdgesAboveNodes(out);
  out = normalizeViewBox(out);
  return out;
}