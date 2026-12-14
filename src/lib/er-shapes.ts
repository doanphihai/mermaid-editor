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

/// Padding kept between an entity box's edge and its outermost label content.
/// mermaid's layout leaves ~100px of slack on each side of the attribute
/// columns; the reference render (`notes/big-er-rendered.svg`) hugs its content
/// with ~10px. `fixEntityBoxes` sizes every box to the real label extent plus
/// this pad (floored at MIN_ENTITY_WIDTH), so boxes match the reference's
/// compact, content-sized footprint instead of mermaid's padded one.
const ENTITY_PAD = 8;

/// Horizontal margin kept between the leftmost (keys) column's box edge and its
/// "PK"/"FK" text, and between the text and the keys|name divider (plans/015).
/// mermaid centres the keys text in a wide, content-agnostic column, so it reads
/// as floating with no margin. `optimizeKeysColumn` shrinks that column to the
/// keys text width plus this margin on each side, matching the 12.5px inset the
/// name/type columns already use.
const KEYS_MARGIN = 12.5;

/// Padding added around the recomputed content bounding box for the viewBox.
/// mermaid's own `setupViewPortForSVG` uses padding = 8.
const VIEWBOX_PADDING = 8;

/// Standoff margin (plans/007): a connector's corridor stays at least this far
/// from every entity box it does NOT attach to, so lines never skim or cross a
/// box. The two boxes a connector DOES attach to are expanded by only
/// `ENDPOINT_CLEAR`, because the line must land on their border.
/// Raised 16 -> 28 (plans/013): at 16 a connector could still "hug" a box side
/// (run flush along it at the standoff floor), e.g. alpha->gamma up
/// epsilon's left edge. 28 keeps a visible gap so no line reads as attached
/// to a box it does not connect to.
const STANDOFF = 28;

/// Clearance kept from the two boxes a connector attaches to. The attachment
/// point (and its crow's-foot marker) touches the border; the rest of the line
/// stays just clear of the box.
const ENDPOINT_CLEAR = 2;

/// Cost added per direction change in the router, so routes prefer few elbows.
/// Raised to 80 (plans/011) so corner count dominates the straight-line bias
/// term: the gamma↔beta staircase (6 corners hugging the diagonal) loses
/// to the 2-corner elbow once corners cost more than the diagonal detour saves.
const TURN_PENALTY = 80;

/// Grid collision epsilon: a point/segment is "inside" an obstacle only when it
/// is strictly past the obstacle edge by more than this, so a line running
/// exactly along an obstacle edge (or touching a stub endpoint on the edge) is
/// not treated as a collision.
const GRID_EPS = 0.01;

/// plans/022: large-grid A* bounds. A 68-entity diagram builds grids of ~70k
/// cells and the pipeline makes ~2700 A* calls (90 edges × refine/rip-up/xmin
/// passes), so an unbounded optimal search dominates the render. Grids above
/// BIG_GRID_CELLS cells get a weighted (greedy) heuristic and an expansion cap:
/// routes come back slightly suboptimal but the refine/rip-up passes still
/// improve them, and the cap turns a pathological search into the blind-elbow
/// fallback instead of a hang. Small fixtures stay under the threshold, so their
/// routes are bit-identical to before.
const BIG_GRID_CELLS = 40000;
const HEURISTIC_WEIGHT = 2.0;
const MAX_EXPANSIONS = 30000;
// plans/032: diagram-scale expansion cap. Huge diagrams route on ~19k-cell
// grids (below BIG_GRID_CELLS), so the grid-size cap never binds; the greedy
// router still gets a tighter cap so a pathological search falls back to the
// blind elbow instead of burning thousands of pops.
const MAX_EXPANSIONS_BIG = 8000;
// plans/023: above this many relationships the router sweeps (refine / side
// rip-up / xmin / parfix) run with reduced pass counts — each pass re-routes
// every edge, so cost grows as O(E²) per pass and O(E³) overall; halving the
// passes keeps a huge diagram near the 10s target while small fixtures stay
// bit-identical.
const BIG_REL_COUNT = 30;
const XMIN_PASSES = 8;
// plans/024: A* profiling counters (reset per applyErShapeFixes, logged at the
// end of routeRelationships) so the huge-sample hot spot is measured, not guessed.
let ASTAR_CALLS = 0;
let ASTAR_POPS = 0;
let ASTAR_CELLS = 0;
let ASTAR_SEGT = 0;

/// plans/022: reusable A* scratch arrays. Each call needs ~5 typed arrays of
/// N = nx·ny·5 states (~3MB for a huge-sample grid); allocating them per call
/// churns the GC across ~2700 calls. These buffers grow on demand and are
/// refilled at the top of each call, so the per-call cost is the same fills,
/// without the allocation.
let scratchN = 0;
let scrG = new Float64Array(0);
let scrFrom = new Int32Array(0);
let scrDirFrom = new Int8Array(0);
let scrClosed = new Uint8Array(0);
let scrPos = new Int32Array(0);
let scrFree = new Uint8Array(0);
let scrForced = new Uint8Array(0);
// plans/023: per-direction step-blocked maps. stepH[ix*ny+iy] is 1 when the
// horizontal step between column ix and ix+1 at row iy crosses a rect; stepV
// likewise for the vertical step between row iy and iy+1 at column ix. Marked
// once per call from the same rect extents that mark `free`, so the A* inner
// loop tests blocking in O(1) instead of scanning every rect per neighbour.
let scrStepH = new Uint8Array(0);
let scrStepV = new Uint8Array(0);
// plans/024: spatial-hash helpers for the A* obstacle penalty. HASH_CELL is the
// hash cell size in px; segStamp de-dupes segments that span several cells
// within one obsStepPen call (stampCursor is the per-call id).
const HASH_CELL = 64;
let segStamp = new Uint32Array(0);
let stampCursor = 0;
function ensureScratch(cells: number): void {
  if (cells <= scratchN) return;
  scrG = new Float64Array(cells * 5);
  scrFrom = new Int32Array(cells * 5);
  scrDirFrom = new Int8Array(cells * 5);
  scrClosed = new Uint8Array(cells * 5);
  scrPos = new Int32Array(cells * 5);
  scrFree = new Uint8Array(cells);
  scrForced = new Uint8Array(cells);
  scrStepH = new Uint8Array(cells);
  scrStepV = new Uint8Array(cells);
  scratchN = cells;
}

// plans/025: CSR spatial hash. `start` has length nCells+1 (start[c]..start[c+1]
// index into `segs` for cell c); the cell grid origin is (cx0, cy0) with cw×ch
// cells. Built per astarRoute call into module-level scratch so the ~2700 calls
// reuse the buffers instead of allocating a Map of arrays each time.
type SegHashCS = {
  start: Int32Array; segs: Int32Array;
  cx0: number; cy0: number; cw: number; ch: number;
  stamp: Uint32Array;
};
let scrHCnt = new Int32Array(0);
let scrHStart = new Int32Array(0);
let scrHSegs = new Int32Array(0);
let scrHCur = new Int32Array(0);
function ensureHashScratch(nCells: number, nSegs: number): void {
  if (nCells + 1 > scrHCnt.length) scrHCnt = new Int32Array(nCells + 1);
  if (nCells + 1 > scrHStart.length) scrHStart = new Int32Array(nCells + 1);
  if (nSegs > scrHSegs.length) scrHSegs = new Int32Array(nSegs);
  if (nCells > scrHCur.length) scrHCur = new Int32Array(nCells);
}

/// Minimum gaps (plans/010) left between two entity boxes after the post-layout
/// separation pass, per axis. dagre/ELK place boxes from *estimated* sizes and
/// `fixEntityBoxes` can grow them, so two boxes can end up too close on the real
/// rendered geometry; this pass nudges them apart along the axis of least
/// penetration until the axis-specific gap is met. The targets are the distances
/// the user called out as the reference: the vertical gap equals the current
/// `gamma`↔`iota` separation (121px) and the horizontal gap equals the
/// current `alpha`↔`delta` separation (216px).
const GAP_X = 216;
const GAP_Y = 121;

/// Minimum separation (plans/011) between two connector runs that travel
/// parallel to each other. Any pair of axis-aligned segments on the same axis
/// whose projections overlap must sit at least this far apart, so short parallel
/// runs never read as a single thick line. The user set this floor at 60px.
const PARALLEL_MIN = 60;

/// Upper bound on separation iterations. Each pass resolves at least one pair,
/// so this only caps pathological chains; convergence is detected early.
const SEPARATE_PASSES = 60;

/// Maximum total displacement (per axis) `clearCorridors` may give a single
/// entity box while opening a connector corridor. This is the "do not overuse
/// it" guard from plans/007: entities nudge, they never migrate. A box that
/// hits its cap is left alone and its residual violation is left to the router.
/// Tightened from 160 to 96 after `iota` was observed drifting too far
/// from the rest of the diagram under the looser budget.
const MAX_NUDGE = 96;

/// Minimum length of the perpendicular stub a connector leaves an entity on
/// before its first elbow (plans/007, tripled in plans/010). The reference render
/// never places an elbow close to an endpoint; the user asked for the head/tail →
/// first-corner distance to be 3x larger, so this went 18 → 54. Clamped to
/// `gap * 0.5` at the call sites so two stubs facing each other across a narrow
/// gap never cross, with a `MIN_STUB` floor so a near-touching pair of boxes
/// cannot collapse the stub below the marker zone.
const END_STUB = 54;

/// Minimum perpendicular stub length (plans/010). The first corner is rounded
/// with `CORNER_RADIUS`, and that arc bulges ~0.36*r back toward the endpoint,
/// so the stub must out-run the 12px marker zone by that amount. 16px keeps the
/// *visible* rounded corner clear of the marker zone even when the two boxes
/// nearly touch and `gap * 0.5` would otherwise collapse the stub.
const MIN_STUB = 16;

/// Radius of the keep-out disk around each attachment endpoint (plans/010). It
/// only has to clear the crow's-foot marker zone (geom-check flags corners within
/// 12px of an endpoint), so it stays small even though the stub is now 54px —
/// the router may place elbows anywhere between this radius and the stub tip.
const KEEP_OUT = 14;

/// Centre proximity (px) that counts two entities as "aligned" for the
/// alignEntities pass (plans/010). Boxes whose centres are this close on one axis
/// are snapped onto a shared column/row mean.
const ALIGN_TOL = 24;

/// Soft clearance band around another already-routed edge (plans/009, doubled in
/// plans/010). A step whose midpoint falls inside this band pays `NEAR_PEN` per
/// px, so routes keep a visible gap from neighbouring lines without ever being
/// forced to block. 12px keeps two parallel connectors at least twice as far
/// apart as the old 6px band.
const EDGE_CLEAR = 12;

/// Rip-up & reroute penalties (plans/009). A proper crossing of another edge is
/// the worst outcome (it needs a hop and reads as an X), an obstacle endpoint
/// lying on our segment is next (the line pierces a attachment point), and
/// collinear overlap is a slow burn. These weights order the router's choices;
/// boxes stay hard obstacles so standoff is never traded away.
const CROSS_PEN = 300;
const END_ON_PEN = 150;
const OVERLAP_PEN = 0.8;
const NEAR_PEN = 0.15;

/// Weight of the parallel-separation penalty (plans/011). Two connector runs on
/// the same axis whose projections overlap pay `PAR_PEN` per px of overlap,
/// scaled by how far inside the `PARALLEL_MIN` band they sit. Strong enough that
/// rip-up & reroute pushes a too-close pair out to the floor instead of letting
/// short parallel runs stack up (the old 1.5px gamma/epsilon pair). Weighted
/// above TURN_PENALTY so separating a too-close pair always beats adding an
/// elbow: a 48px-overlap pair sitting 18px inside the band pays ~32·PAR_PEN,
/// which at 6.0 (~200) dwarfs the 80-cost of a bend and any plausible detour.
const PAR_PEN = 12.0;

/// Number of rip-up & reroute passes over the whole edge set. Each pass re-routes
/// every edge against the others and keeps an improvement only when it lowers
/// `routeCost`; the loop stops early once a pass changes nothing.
const REFINE_PASSES = 6;

/// Penalty for moving an endpoint off the edge its ER rank implies (plans/017).
/// `rearrangeSides` keeps the ELK rank layout as the strong prior: a side flip is
/// only taken when it removes enough crossings to outweigh this, so the search
/// cannot shuffle every connector onto a different edge for no gain.
const SIDE_FLIP_PEN = 40;

/// Per-rank-step penalty for an endpoint's side preference (plans/027 target,
/// plans/029 vertical source/target). A left→right link prefers the target's
/// sides top, left, right, bottom; a right→left link prefers top, right, left,
/// bottom; a vertical link (source above target) prefers target top, left, right,
/// bottom and source bottom, left, right, top. The facing side beats the far side
/// and bottom, so the search stops parking a connector on the side that faces away
/// from its source. Weighted below CROSS_PEN (300) so a single crossing removal
/// still beats a one-step downgrade, and above the length/turn terms so the
/// preference is never ignored for a few px of detour. The value is sized so a
/// two-rank-step downgrade only wins when it saves more than 2·PEN of route cost;
/// a smaller win keeps the endpoint on its more preferred side. The largest
/// two-rank raw saving on huge-sample is ~431 (Person_Address→Person_BusinessEntity
/// Address flipping its target top→right), so 2·PEN must exceed that: 2·250 = 500
/// does, while a genuine two-rank win (Sales_CreditCard→Sales_SalesOrderHeader,
/// margin 113) still clears it. A one-step downgrade (250) stays below CROSS_PEN.
const SIDE_PREF_PEN = 250;

/// Cap on coordinate-descent passes in `rearrangeSides` (plans/017). Each pass
/// tries every endpoint on every side and keeps the single best improving move;
/// the loop already breaks once a pass changes nothing, so this is only a safety
/// ceiling. Each pass strictly decreases the proxy cost, so convergence is
/// guaranteed. The blind proxy can still converge to a sides assignment that the
/// real A* router renders worse (plans/020); that is corrected afterwards by the
/// real-router-guided `SIDE_RIPUP_PASSES`, not by raising this cap.
const ARRANGE_PASSES = 6;

/// Cap on real-router-guided side rip-up passes (plans/020). After `rearrangeSides`
/// locks the sides with its blind proxy, each endpoint's side is re-tried against
/// the REAL A* router and the fan offsets; a flip is kept only when the real
/// `routeCost` drops. This repairs proxy mispredictions (e.g. delta->
/// epsilon never taking its crossing-free left exit, complaint 1). Each pass
/// accepts only strict improvements, so it is monotone and converges.
const SIDE_RIPUP_PASSES = 8;

/// Number of `clearCorridors` → `separateBoxes` sweeps. A nudge can create a
/// box-box overlap, so we re-settle between sweeps; stops early once a sweep
/// moves nothing.
const CORRIDOR_PASSES = 4;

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
export type GBox = { x0: number; y0: number; x1: number; y1: number; cx: number; cy: number };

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
export type Side = "top" | "bottom" | "left" | "right";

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

/// Preferred TARGET-side order for a link of the given direction (plans/027).
/// A left→right link (source centre left of target centre) prefers top, left,
/// right, bottom; a right→left link prefers top, right, left, bottom. The facing
/// side (left for left→right, right for right→left) beats the far side and
/// bottom; top is always the most preferred.
///
/// A vertical link (source ABOVE target, plans/029) prefers top, left, right,
/// bottom regardless of `fromLeft`: the facing side is top, then the flanks,
/// then the far side.
export function targetSideOrder(fromLeft: boolean, fromAbove = false): Side[] {
  if (fromAbove) return ["top", "left", "right", "bottom"];
  return fromLeft
    ? ["top", "left", "right", "bottom"]
    : ["top", "right", "left", "bottom"];
}

/// 0-based rank of `side` in the target preference order for a link of the given
/// direction (0 = most preferred). Used as a soft penalty in the side searches.
export function targetSideRank(side: Side, fromLeft: boolean, fromAbove = false): number {
  return targetSideOrder(fromLeft, fromAbove).indexOf(side);
}

/// Preferred SOURCE-side order for a link whose source sits ABOVE its target
/// (plans/029): bottom, left, right, top — the facing side first, then the
/// flanks, then the far side. A source that is NOT above its target keeps the
/// rank default (top) and pays no source preference; the rule only covers
/// A above B.
export function sourceSideOrder(fromAbove: boolean): Side[] {
  return fromAbove ? ["bottom", "left", "right", "top"] : ["top", "left", "right", "bottom"];
}

/// 0-based rank of `side` in the source preference order (0 = most preferred).
export function sourceSideRank(side: Side, fromAbove: boolean): number {
  return sourceSideOrder(fromAbove).indexOf(side);
}

/// xminSweep acceptance predicate. `worse` marks a target-end flip that moves
/// away from the preferred side (plans/027 side preference). A crossing-saving
/// flip is accepted when it does not raise the penalty-adjusted cost; a
/// preference-neutral flip is accepted on any crossing decrease; equal-crossing
/// candidates are accepted only on a strict cost decrease. Extracted as a pure
/// function so the gate is unit-testable without a geometric fixture (the huge
/// sample's i29 top→bottom, cross 3→2, adj cost 6521 vs bestCost 3507 is the
/// regression case: gated out, so the target stays on top).
export function xminAccepts(
  worse: boolean,
  xc: number,
  bestCross: number,
  c: number,
  bestCost: number,
): boolean {
  return (xc < bestCross && (!worse || c <= bestCost + 1e-6)) ||
    (xc === bestCross && c < bestCost - 1e-6);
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
  const cornerFloor = CORNER_RADIUS + 2;
  let inset = Math.min(sideLen * SIDE_INSET_FRACTION, sideLen / 2 - cornerFloor);
  // Keep adjacent attachment points at least PARALLEL_MIN apart so the parallel
  // runs they seed meet the separation floor (plans/011). The default fan can be
  // tighter than the floor when many connectors share one side of a narrow box
  // (e.g. six edges off alpha's bottom). Shrink the corner inset only as
  // far as needed, never below the corner-clearance floor.
  const maxInset = (sideLen - (n - 1) * PARALLEL_MIN) / 2;
  if (inset > maxInset) inset = Math.max(cornerFloor, maxInset);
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

/// An axis-aligned rectangle used as a routing obstacle.
type Rect = { x0: number; y0: number; x1: number; y1: number };

/// A box grown by `m` on every side.
function inflate(b: GBox, m: number): Rect {
  return { x0: b.x0 - m, y0: b.y0 - m, x1: b.x1 + m, y1: b.y1 + m };
}

/// True when `p` lies strictly inside `r` (past every edge by more than eps).
function pointInRect(p: Pt, r: Rect, eps: number): boolean {
  return p[0] > r.x0 + eps && p[0] < r.x1 - eps && p[1] > r.y0 + eps && p[1] < r.y1 - eps;
}

/// Orthogonal A* route from `s` to `e` around the obstacle rects, on a grid
/// built from the obstacle edges plus midpoints between them. Returns the
/// polyline (inclusive of s and e) or null when no path exists.
///
/// Cost = length + TURN_PENALTY per direction change (few elbows) + a small
/// pull toward the straight s→e line (elbows land near the gap middle). When
/// `obstacles` (other edges' polylines) are supplied, each step also pays the
/// soft edge-aware penalties from plans/009: CROSS_PEN for a proper crossing,
/// OVERLAP_PEN·len for collinear overlap, NEAR_PEN·len inside EDGE_CLEAR. Boxes
/// stay hard obstacles; edges are soft, so a crossing is allowed when no detour
/// is cheaper. The heuristic is Manhattan distance; ties break on f, then h,
/// then index, so the result is deterministic.
///
/// `keepOut` are disks (centre, radius) the path may not enter — one around each
/// attachment endpoint, radius = the perpendicular stub length. This guarantees
/// no elbow lands inside the crow's-foot marker zone: without it A* can step
/// back toward the box from a stub tip, and when that step is collinear with the
/// stub `simplifyPoly` drops the tip, leaving the first corner a few px from the
/// endpoint (plans/009 regression). The stub tips themselves sit exactly on the
/// disk boundary, so they stay reachable.
function astarRoute(
  s: Pt,
  e: Pt,
  rects: Rect[],
  obstacles: Pt[][] = [],
  keepOut: { c: Pt; r: number }[] = [],
  greedy = false
): Pt[] | null {
  ASTAR_CALLS++;
  const xs = new Set<number>([s[0], e[0]]);
  const ys = new Set<number>([s[1], e[1]]);
  for (const r of rects) { xs.add(r.x0); xs.add(r.x1); ys.add(r.y0); ys.add(r.y1); }
  const addMids = (set: Set<number>) => {
    const a = [...set].sort((p, q) => p - q);
    for (let i = 0; i < a.length - 1; i++) set.add((a[i] + a[i + 1]) / 2);
  };
  // plans/024: large grids skip the midpoint coordinates. Mids roughly double
  // each axis and so quadruple the cell count; dropping them cuts the huge-sample
  // grids ~4x (fewer pops AND fewer obsStepPen calls). Small grids keep them, so
  // their routes stay bit-identical. The big flag below re-checks the final size.
  let X = [...xs].sort((p, q) => p - q);
  let Y = [...ys].sort((p, q) => p - q);
  if (X.length * Y.length * 4 <= BIG_GRID_CELLS) {
    addMids(xs); addMids(ys);
    X = [...xs].sort((p, q) => p - q);
    Y = [...ys].sort((p, q) => p - q);
  }
  const nx = X.length, ny = Y.length;
  if (!nx || !ny) return null;
  ASTAR_CELLS += nx * ny;
  const idx = (ix: number, iy: number) => iy * nx + ix;
  // plans/022: large-grid bounds (see BIG_GRID_CELLS). Reuse the scratch
  // buffers instead of allocating ~5 arrays of N states per call.
  const big = nx * ny > BIG_GRID_CELLS;
  ensureScratch(nx * ny);
  const free = scrFree; free.fill(1);
  const forced = scrForced; forced.fill(0);
  const stepH = scrStepH; stepH.fill(0);
  const stepV = scrStepV; stepV.fill(0);

  // Free cells: not strictly inside any obstacle. Stub endpoints are forced free
  // (they sit on their own endpoint box's inflated edge).
  //
  // A rect blocks a contiguous column range × contiguous row range on the grid
  // (X/Y are sorted and the inside test is strict), so instead of testing every
  // cell against every rect — O(nx·ny·rects), the huge-sample bottleneck — we
  // binary-search each rect's column/row extents and mark just that block. The
  // blocked set is identical, so routes are unchanged.
  const firstAbove = (arr: number[], v: number) => { // first i with arr[i] > v
    let lo = 0, hi = arr.length;
    while (lo < hi) { const m = (lo + hi) >> 1; if (arr[m] > v) hi = m; else lo = m + 1; }
    return lo;
  };
  const lastBelow = (arr: number[], v: number) => { // last i with arr[i] < v, else -1
    let lo = 0, hi = arr.length - 1, res = -1;
    while (lo <= hi) { const m = (lo + hi) >> 1; if (arr[m] < v) { res = m; lo = m + 1; } else hi = m - 1; }
    return res;
  };
  for (const r of rects) {
    const ix0 = firstAbove(X, r.x0 + GRID_EPS);
    const ix1 = lastBelow(X, r.x1 - GRID_EPS);
    if (ix0 > ix1) continue;
    const iy0 = firstAbove(Y, r.y0 + GRID_EPS);
    const iy1 = lastBelow(Y, r.y1 - GRID_EPS);
    if (iy0 > iy1) continue;
    for (let ix = ix0; ix <= ix1; ix++)
      for (let iy = iy0; iy <= iy1; iy++) free[iy * nx + ix] = 0;
    // plans/023: mark the directional step-blocked maps from the same extents.
    for (let ix = ix0; ix < ix1; ix++)
      for (let iy = iy0; iy <= iy1; iy++) stepH[ix * ny + iy] = 1;
    for (let ix = ix0; ix <= ix1; ix++)
      for (let iy = iy0; iy < iy1; iy++) stepV[ix * ny + iy] = 1;
  }
  const sxi = X.indexOf(s[0]), syi = Y.indexOf(s[1]);
  const exi = X.indexOf(e[0]), eyi = Y.indexOf(e[1]);
  const si = idx(sxi, syi);
  const ei = idx(exi, eyi);
  free[si] = 1; free[ei] = 1;

  // Corridor escape: a stub tip can land inside a neighbouring box's standoff
  // zone, isolating its forced-free cell (every grid neighbour is blocked, so
  // A* can never reach it). When an endpoint is trapped, force-free a corridor
  // of cells from the endpoint to just outside the hosting rect, and let steps
  // between forced cells ignore obstacle blocking.
  forced[si] = 1; forced[ei] = 1;
  const CORRIDOR_MARGIN = 24, CORRIDOR_RADIUS = 40;
  const freeCorridor = (pt: Pt) => {
    const hosting = rects.find((r) => pointInRect(pt, r, GRID_EPS));
    if (!hosting) return;
    // Waypoint just outside the nearest side of the hosting rect.
    const dL = pt[0] - hosting.x0, dR = hosting.x1 - pt[0];
    const dT = pt[1] - hosting.y0, dB = hosting.y1 - pt[1];
    const m = Math.min(dL, dR, dT, dB);
    const w: Pt =
      m === dL ? [hosting.x0 - CORRIDOR_MARGIN, pt[1]] :
      m === dR ? [hosting.x1 + CORRIDOR_MARGIN, pt[1]] :
      m === dT ? [pt[0], hosting.y0 - CORRIDOR_MARGIN] :
                 [pt[0], hosting.y1 + CORRIDOR_MARGIN];
    for (let ix = 0; ix < nx; ix++)
      for (let iy = 0; iy < ny; iy++) {
        const jc = idx(ix, iy);
        if (forced[jc]) continue;
        if (distToSeg([X[ix], Y[iy]], pt, w) <= CORRIDOR_RADIUS) { free[jc] = 1; forced[jc] = 1; }
      }
  };
  freeCorridor(s); freeCorridor(e);

  // Direction codes: 0 right, 1 down, 2 left, 3 up; 4 = none (start).
  const DX = [1, 0, -1, 0], DY = [0, 1, 0, -1];
  const g = scrG; g.fill(Infinity);
  const from = scrFrom; from.fill(-1);
  const dirFrom = scrDirFrom; dirFrom.fill(-1);
  const closed = scrClosed; closed.fill(0);
  // State index for cell (ix,iy) arriving with direction d.
  const st = (ix: number, iy: number, d: number) => idx(ix, iy) * 5 + d;

  // plans/022: on large grids the heuristic is weighted so the search runs
  // greedy — far fewer expansions, slightly suboptimal routes that the
  // refine/rip-up passes still improve. Small grids keep the admissible
  // heuristic, so their routes stay bit-identical. plans/032: `greedy`
  // (diagram-scale) extends the weighted heuristic to the ~19k-cell grids a
  // huge diagram routes on, which sit below BIG_GRID_CELLS and so never saw it.
  const hWeight = big || greedy ? HEURISTIC_WEIGHT : 1;
  const h = (ix: number, iy: number) =>
    hWeight * (Math.abs(X[ix] - e[0]) + Math.abs(Y[iy] - e[1]));

  // Straight s→e line, for the corridor-centring bias.
  const ldx = e[0] - s[0], ldy = e[1] - s[1];
  const ll = Math.hypot(ldx, ldy) || 1;
  const bias = (mx: number, my: number) =>
    Math.abs((mx - s[0]) * ldy - (my - s[1]) * ldx) / ll;

  // Indexed binary min-heap of open states keyed by (f, h, state index) — the
  // exact order the old linear scan picked, so routes stay bit-identical, but
  // pops are O(log n) instead of O(n). The linear scan was the huge-sample hang
  // (plans/022): with ~200k states per call and ~2700 calls it is O(n^2).
  // `pos` tracks each state's heap slot so a g-improvement can decrease-key in
  // place — a plain duplicate-push would leave the stale entry mispositioned
  // and pop a suboptimal state.
  const heap: number[] = [];
  const pos = scrPos; pos.fill(-1);
  const keyF = (u: number) => {
    const c = Math.floor(u / 5);
    return g[u] + h(c % nx, Math.floor(c / nx));
  };
  const heapLess = (a: number, b: number) => {
    const fa = keyF(a), fb = keyF(b);
    if (fa !== fb) return fa < fb;
    const ca = Math.floor(a / 5), cb = Math.floor(b / 5);
    const ha = h(ca % nx, Math.floor(ca / nx));
    const hb = h(cb % nx, Math.floor(cb / nx));
    if (ha !== hb) return ha < hb;
    return a < b;
  };
  const swap = (i: number, j: number) => {
    const t = heap[i]; heap[i] = heap[j]; heap[j] = t;
    pos[heap[i]] = i; pos[heap[j]] = j;
  };
  const siftUp = (start: number) => {
    let i = start;
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (!heapLess(heap[i], heap[p])) break;
      swap(i, p);
      i = p;
    }
  };
  const siftDown = () => {
    let i = 0;
    for (;;) {
      const l = 2 * i + 1, r = l + 1;
      let m = i;
      if (l < heap.length && heapLess(heap[l], heap[m])) m = l;
      if (r < heap.length && heapLess(heap[r], heap[m])) m = r;
      if (m === i) break;
      swap(i, m);
      i = m;
    }
  };
  const heapPush = (v: number) => {
    if (pos[v] !== -1) { siftUp(pos[v]); return; } // decrease-key in place
    pos[v] = heap.length;
    heap.push(v);
    siftUp(heap.length - 1);
  };
  const heapPop = () => {
    const top = heap[0];
    pos[top] = -1;
    const last = heap.pop()!;
    if (heap.length) {
      heap[0] = last;
      pos[last] = 0;
      siftDown();
    }
    return top;
  };
  const startState = st(sxi, syi, 4);
  g[startState] = 0;
  heapPush(startState);

  // plans/024: flatten every obstacle segment into parallel typed arrays once per
  // call, so the hot obsStepPen loop reads contiguous numbers instead of chasing
  // Pt[][] pointers and calling four geometry helpers per segment (~860M calls on
  // the huge-sample). Math is identical; only the data layout changes.
  let totalSegs = 0;
  for (const o of obstacles) totalSegs += Math.max(0, o.length - 1);
  const segAX = new Float64Array(totalSegs);
  const segAY = new Float64Array(totalSegs);
  const segBX = new Float64Array(totalSegs);
  const segBY = new Float64Array(totalSegs);
  const segH = new Uint8Array(totalSegs); // 1 when the segment is horizontal
  {
    let s = 0;
    for (const o of obstacles) {
      for (let k = 0; k + 1 < o.length; k++) {
        const a = o[k], b = o[k + 1];
        segAX[s] = a[0]; segAY[s] = a[1]; segBX[s] = b[0]; segBY[s] = b[1];
        segH[s] = Math.abs(a[1] - b[1]) < 1 ? 1 : 0;
        s++;
      }
    }
  }
  // plans/024: spatial hash of the segments (64px cells). obsStepPen then tests
  // only the segments in the cells its step window spans instead of every
  // obstacle — the huge-sample's ~79 segment tests per pop drop to a handful.
  // A segment lands in every cell its bbox touches; the stamp array de-dupes it
  // across cells within one step. Candidate sets are a superset of the old
  // per-obstacle BB filter, and the penalty math is unchanged, so results match.
  // plans/025: CSR layout (flat start/seg arrays) instead of Map<number, number[]>
  // — the hot loop does no Map.get and no per-cell array allocation.
  let hx0 = Infinity, hy0 = Infinity, hx1 = -Infinity, hy1 = -Infinity;
  for (let s = 0; s < totalSegs; s++) {
    const x0 = Math.min(segAX[s], segBX[s]), x1 = Math.max(segAX[s], segBX[s]);
    const y0 = Math.min(segAY[s], segBY[s]), y1 = Math.max(segAY[s], segBY[s]);
    if (x0 < hx0) hx0 = x0;
    if (x1 > hx1) hx1 = x1;
    if (y0 < hy0) hy0 = y0;
    if (y1 > hy1) hy1 = y1;
  }
  const hcx0 = totalSegs ? Math.floor(hx0 / HASH_CELL) : 0;
  const hcy0 = totalSegs ? Math.floor(hy0 / HASH_CELL) : 0;
  const hcw = totalSegs ? Math.floor(hx1 / HASH_CELL) - hcx0 + 1 : 0;
  const hch = totalSegs ? Math.floor(hy1 / HASH_CELL) - hcy0 + 1 : 0;
  const nCells = hcw * hch;
  ensureHashScratch(nCells, totalSegs);
  const hCnt = scrHCnt; hCnt.fill(0, 0, nCells);
  for (let s = 0; s < totalSegs; s++) {
    const x0 = Math.min(segAX[s], segBX[s]), x1 = Math.max(segAX[s], segBX[s]);
    const y0 = Math.min(segAY[s], segBY[s]), y1 = Math.max(segAY[s], segBY[s]);
    const cx0 = Math.floor(x0 / HASH_CELL), cx1 = Math.floor(x1 / HASH_CELL);
    const cy0 = Math.floor(y0 / HASH_CELL), cy1 = Math.floor(y1 / HASH_CELL);
    for (let cx = cx0; cx <= cx1; cx++)
      for (let cy = cy0; cy <= cy1; cy++)
        hCnt[(cx - hcx0) * hch + (cy - hcy0)]++;
  }
  const hStart = scrHStart;
  let hAcc = 0;
  for (let c = 0; c < nCells; c++) { hStart[c] = hAcc; hAcc += hCnt[c]; }
  hStart[nCells] = hAcc;
  ensureHashScratch(nCells, hAcc);
  const hSegs = scrHSegs;
  const hCur = scrHCur;
  for (let c = 0; c < nCells; c++) hCur[c] = hStart[c];
  for (let s = 0; s < totalSegs; s++) {
    const x0 = Math.min(segAX[s], segBX[s]), x1 = Math.max(segAX[s], segBX[s]);
    const y0 = Math.min(segAY[s], segBY[s]), y1 = Math.max(segAY[s], segBY[s]);
    const cx0 = Math.floor(x0 / HASH_CELL), cx1 = Math.floor(x1 / HASH_CELL);
    const cy0 = Math.floor(y0 / HASH_CELL), cy1 = Math.floor(y1 / HASH_CELL);
    for (let cx = cx0; cx <= cx1; cx++)
      for (let cy = cy0; cy <= cy1; cy++)
        hSegs[hCur[(cx - hcx0) * hch + (cy - hcy0)]++] = s;
  }
  if (totalSegs > segStamp.length) segStamp = new Uint32Array(totalSegs);
  const segHash: SegHashCS = { start: hStart, segs: hSegs, cx0: hcx0, cy0: hcy0, cw: hcw, ch: hch, stamp: segStamp };

  let pops = 0;
  while (heap.length) {
    // plans/022: expansion cap for large grids — a pathological search becomes
    // the caller's blind-elbow fallback instead of a multi-second hang.
    // plans/032: greedy (diagram-scale) calls use the tighter MAX_EXPANSIONS_BIG.
    if ((big || greedy) && ++pops > (big ? MAX_EXPANSIONS : MAX_EXPANSIONS_BIG)) return null;
    // Lowest-f open state (tie: lower h, then smaller index) — heapPop.
    ASTAR_POPS++;
    const u = heapPop();
    const cell = Math.floor(u / 5), d = u % 5;
    const ix = cell % nx, iy = Math.floor(cell / nx);
    if (ix === exi && iy === eyi) {
      // Reconstruct.
      const pts: Pt[] = [];
      let cur = u;
      while (cur !== -1) {
        const c = Math.floor(cur / 5);
        pts.push([X[c % nx], Y[Math.floor(c / nx)]]);
        cur = from[cur];
      }
      pts.reverse();
      return pts;
    }
    if (closed[u]) continue;
    closed[u] = 1;
    for (let nd = 0; nd < 4; nd++) {
      const jx = ix + DX[nd], jy = iy + DY[nd];
      if (jx < 0 || jx >= nx || jy < 0 || jy >= ny) continue;
      const jc = idx(jx, jy);
      if (!free[jc]) continue;
      // Keep-out disks around the attachment endpoints: no step may land inside
      // them, so no elbow can sit within the stub (marker) zone.
      if (keepOut.some((k) => Math.hypot(X[jx] - k.c[0], Y[jy] - k.c[1]) < k.r - GRID_EPS)) continue;
      const p: Pt = [X[ix], Y[iy]], q: Pt = [X[jx], Y[jy]];
      // A perpendicular stub tip can land inside a neighbouring box's standoff
      // zone, trapping its forced-free start/end cell (every exit crosses that
      // box). Let the first step out of the start, the last step into the end,
      // and steps along a forced corridor ignore obstacle blocking so A* can
      // escape instead of returning null.
      const trapped = cell === si || jc === ei || (forced[cell] && forced[jc]);
      // plans/023: O(1) directional blocking from the precomputed step maps
      // instead of scanning every rect per neighbour (the huge-sample hot path).
      const blocked =
        nd === 0 ? stepH[ix * ny + iy] :
        nd === 1 ? stepV[ix * ny + iy] :
        nd === 2 ? stepH[(ix - 1) * ny + iy] :
                   stepV[ix * ny + (iy - 1)];
      if (!trapped && blocked) continue;
      const len = Math.hypot(q[0] - p[0], q[1] - p[1]);
      const turn = d !== 4 && d !== nd ? TURN_PENALTY : 0;
      const cost = g[u] + len + turn +
        obsStepPen(p, q, segAX, segAY, segBX, segBY, segH, segHash) +
        0.02 * bias((p[0] + q[0]) / 2, (p[1] + q[1]) / 2);
      const v = st(jx, jy, nd);
      if (cost < g[v]) {
        g[v] = cost; from[v] = u; dirFrom[v] = nd;
        heapPush(v);
      }
    }
  }
  return null;
}

/// Drop consecutive duplicates and collinear middle points from a polyline.
function simplifyPoly(pts: Pt[]): Pt[] {
  const out: Pt[] = [];
  for (const p of pts) {
    const n = out.length;
    if (n && Math.abs(out[n - 1][0] - p[0]) < 1e-6 && Math.abs(out[n - 1][1] - p[1]) < 1e-6) continue;
    out.push(p);
  }
  for (let i = 1; i + 1 < out.length; ) {
    const a = out[i - 1], b = out[i], c = out[i + 1];
    const cross = (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
    if (Math.abs(cross) < 1e-6) out.splice(i, 1);
    else i++;
  }
  return out;
}

/// Outward unit normal for a box edge `side` (the direction a stub leaves the
/// box along).
function sideNormal(side: Side): Pt {
  switch (side) {
    case "bottom": return [0, 1];
    case "top": return [0, -1];
    case "right": return [1, 0];
    case "left": return [-1, 0];
  }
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

/// Shortest distance from point `p` to segment `a`–`b`.
function distToSeg(p: Pt, a: Pt, b: Pt): number {
  const dx = b[0] - a[0], dy = b[1] - a[1];
  const l2 = dx * dx + dy * dy;
  const t = l2 ? Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / l2)) : 0;
  return Math.hypot(p[0] - (a[0] + t * dx), p[1] - (a[1] + t * dy));
}

/// Length of the shared span when two axis-aligned segments are collinear (same
/// horizontal or vertical axis, within 1px), else 0. Used to charge OVERLAP_PEN
/// for two edges stacked on the same line.
function collinearOverlap(a: Pt, b: Pt, c: Pt, d: Pt): number {
  const aH = Math.abs(a[1] - b[1]) < 1, cH = Math.abs(c[1] - d[1]) < 1;
  if (aH !== cH) return 0;
  if (aH) {
    if (Math.abs(a[1] - c[1]) >= 1) return 0;
    const lo = Math.max(Math.min(a[0], b[0]), Math.min(c[0], d[0]));
    const hi = Math.min(Math.max(a[0], b[0]), Math.max(c[0], d[0]));
    return hi - lo > 0 ? hi - lo : 0;
  }
  if (Math.abs(a[0] - c[0]) >= 1) return 0;
  const lo = Math.max(Math.min(a[1], b[1]), Math.min(c[1], d[1]));
  const hi = Math.min(Math.max(a[1], b[1]), Math.max(c[1], d[1]));
  return hi - lo > 0 ? hi - lo : 0;
}

/// Separation penalty for two axis-aligned segments that run parallel inside the
/// `PARALLEL_MIN` band (plans/011). Unlike `collinearOverlap` (which needs the
/// same axis within 1px), this fires for any parallel pair whose projections
/// overlap: it returns the shortfall from the floor scaled by a capped overlap
/// bonus — full weight when they coincide, zero once they are `PARALLEL_MIN`
/// apart. The distance term dominates so short dodge-stubs weigh above long runs
/// that sit a hair inside the band. Non-parallel or non-overlapping pairs return 0.
/// Used by both the A* step cost and `routeCost` so short parallel runs are pushed
/// out to the floor instead of reading as one thick line.
function parallelPen(a: Pt, b: Pt, c: Pt, d: Pt): number {
  const aH = Math.abs(a[1] - b[1]) < 1, cH = Math.abs(c[1] - d[1]) < 1;
  if (aH !== cH) return 0; // different axes -> not parallel
  let dist: number, lo: number, hi: number;
  if (aH) {
    dist = Math.abs(a[1] - c[1]);
    lo = Math.max(Math.min(a[0], b[0]), Math.min(c[0], d[0]));
    hi = Math.min(Math.max(a[0], b[0]), Math.max(c[0], d[0]));
  } else {
    dist = Math.abs(a[0] - c[0]);
    lo = Math.max(Math.min(a[1], b[1]), Math.min(c[1], d[1]));
    hi = Math.min(Math.max(a[1], b[1]), Math.max(c[1], d[1]));
  }
  if (dist >= PARALLEL_MIN) return 0;
  const ov = hi - lo;
  if (ov <= 0) return 0;
  // Distance-dominated: the shortfall from the floor drives the penalty, and the
  // overlap only adds a capped bonus. This keeps short dodge-stubs (small overlap,
  // big shortfall) weighted above long runs that merely sit a hair inside the band,
  // so the worst-distance pair is the first thing rip-up pushes out.
  const ovCap = Math.min(ov, 200);
  return (PARALLEL_MIN - dist) * (1 + ovCap / PARALLEL_MIN);
}

/// Soft edge-aware penalty for routing the step `p`→`q` past the obstacle
/// segments (plans/009): CROSS_PEN per proper crossing, OVERLAP_PEN·len per
/// collinear overlap, NEAR_PEN·len when the step midpoint sits inside EDGE_CLEAR
/// of any obstacle segment. Returns 0 when there are no segments.
///
/// plans/024: reads the flattened segment arrays + spatial hash built in
/// `astarRoute`, so each step only tests the segments in the hash cells its
/// window spans (stamp de-dupes segments touching several cells). The four
/// geometry helpers (segIntersect / collinearOverlap / parallelPen / distToSeg)
/// are inlined; the arithmetic is byte-for-byte the same as the helper versions.
/// plans/025: the hash is a CSR layout (start/segs flat arrays), so the hot
/// loop does no Map.get and no per-cell array allocation.
function obsStepPen(
  p: Pt, q: Pt,
  segAX: Float64Array, segAY: Float64Array, segBX: Float64Array, segBY: Float64Array,
  segH: Uint8Array, hash: SegHashCS
): number {
  if (!hash.segs.length) return 0;
  const px = p[0], py = p[1], qx = q[0], qy = q[1];
  const sx0 = Math.min(px, qx) - EDGE_CLEAR, sx1 = Math.max(px, qx) + EDGE_CLEAR;
  const sy0 = Math.min(py, qy) - EDGE_CLEAR, sy1 = Math.max(py, qy) + EDGE_CLEAR;
  const mx = (px + qx) / 2, my = (py + qy) / 2;
  // Step direction deltas (for the intersection test).
  const d1x = qx - px, d1y = qy - py;
  let pen = 0;
  let dmin = Infinity;
  const id = ++stampCursor;
  const stamp = hash.stamp;
  const cx0 = Math.floor(sx0 / HASH_CELL), cx1 = Math.floor(sx1 / HASH_CELL);
  const cy0 = Math.floor(sy0 / HASH_CELL), cy1 = Math.floor(sy1 / HASH_CELL);
  const cxHi = hash.cx0 + hash.cw, cyHi = hash.cy0 + hash.ch;
  for (let cx = cx0; cx <= cx1; cx++) {
    if (cx < hash.cx0 || cx >= cxHi) continue;
    const base = (cx - hash.cx0) * hash.ch;
    for (let cy = cy0; cy <= cy1; cy++) {
      if (cy < hash.cy0 || cy >= cyHi) continue;
      const c = base + (cy - hash.cy0);
      for (let ai = hash.start[c]; ai < hash.start[c + 1]; ai++) {
        const s = hash.segs[ai];
        if (stamp[s] === id) continue;
        stamp[s] = id;
        ASTAR_SEGT++;
      const ax = segAX[s], ay = segAY[s], bx = segBX[s], by = segBY[s];
      const d2x = bx - ax, d2y = by - ay;
      // segIntersect (inline): proper crossing -> CROSS_PEN, skip the rest.
      const den = d1x * d2y - d1y * d2x;
      if (den >= 1e-9 || den <= -1e-9) {
        const rx = ax - px, ry = ay - py;
        const t = (rx * d2y - ry * d2x) / den;
        if (t >= 0 && t <= 1) {
          const u = (rx * d1y - ry * d1x) / den;
          if (u >= 0 && u <= 1) { pen += CROSS_PEN; continue; }
        }
      }
      // collinearOverlap + parallelPen (inline): fire only when the step and the
      // obstacle segment share an axis and sit within 1px of each other. `off` is
      // that offset, which is also parallelPen's `dist` (always < PARALLEL_MIN
      // here), so the parallel shortfall reduces to (PARALLEL_MIN - off).
      const stepH = Math.abs(d1y) < 1;
      if (stepH === (segH[s] === 1)) {
        const off = stepH ? Math.abs(py - ay) : Math.abs(px - ax);
        if (off < 1) {
          let lo, hi;
          if (stepH) {
            lo = Math.max(Math.min(px, qx), Math.min(ax, bx));
            hi = Math.min(Math.max(px, qx), Math.max(ax, bx));
          } else {
            lo = Math.max(Math.min(py, qy), Math.min(ay, by));
            hi = Math.min(Math.max(py, qy), Math.max(ay, by));
          }
          const ov = hi - lo;
          if (ov > 2) pen += OVERLAP_PEN * ov;
          if (ov > 0) {
            const ovCap = ov < 200 ? ov : 200;
            pen += PAR_PEN * (PARALLEL_MIN - off) * (1 + ovCap / PARALLEL_MIN);
          }
        }
      }
      // distToSeg (inline): distance from the step midpoint to this segment.
      {
        const l2 = d2x * d2x + d2y * d2y;
        let t = 0;
        if (l2) {
          t = ((mx - ax) * d2x + (my - ay) * d2y) / l2;
          t = t < 0 ? 0 : t > 1 ? 1 : t;
        }
        const dx = mx - (ax + t * d2x), dy = my - (ay + t * d2y);
        const d = Math.sqrt(dx * dx + dy * dy);
        if (d < dmin) dmin = d;
      }
      }
    }
  }
  if (dmin < EDGE_CLEAR) pen += NEAR_PEN * Math.hypot(d1x, d1y);
  return pen;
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

/// Horizontal extent [minX, maxX] of every label (title + attribute rows) inside
/// one entity node group, in the group's LOCAL coordinates. Used by
/// `fixEntityBoxes` to grow a box so reordered content still fits: the
/// type↔keys swap (`reorderAttributeColumns`) moves the wide `type` column into
/// the narrow `keys` slot, but the outer-path bbox alone reflects mermaid's
/// ORIGINAL column layout, so without this the reordered text overflows the box.
/// Returns null when the group has no measurable labels.
function labelExtentX(inner: string): [number, number] | null {
  let minX = Infinity, maxX = -Infinity;
  const re =
    /<g class="label[^"]*" transform="translate\(([-\d.]+),\s*[-\d.]+\)"[^>]*>\s*<foreignObject[^>]*width="([\d.]+)"/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(inner)) !== null) {
    const x = parseFloat(m[1]);
    const w = parseFloat(m[2]);
    if (!isFinite(x) || !isFinite(w)) continue;
    if (x < minX) minX = x;
    if (x + w > maxX) maxX = x + w;
  }
  if (!isFinite(minX) || !isFinite(maxX)) return null;
  return [minX, maxX];
}

/// Drop the per-attribute "comment" column labels that `stripErNotes` leaves
/// behind. mermaid still emits one (empty, width-0) label group per attribute
/// row for the comment column; they render nothing but they widen the column
/// extent and clutter the markup. Removing them keeps each box tight to the
/// keys|name|type content, matching the reference render's compact footprint.
/// Only genuinely-empty groups are removed, so a diagram that keeps real notes
/// is unaffected.
function dropEmptyCommentLabels(svg: string): string {
  return svg.replace(
    /<g class="label attribute-comment"[^>]*>([\s\S]*?)<\/g>/g,
    (full: string, inner: string) => {
      const wMatch = /width="([\d.]+)"/.exec(full);
      const w = wMatch ? parseFloat(wMatch[1]) : 1;
      const text = inner.replace(/<[^>]+>/g, "").trim();
      if (w === 0 || text === "") return "";
      return full;
    }
  );
}

/// Re-span every attribute-row stripe (`row-rect-odd`/`row-rect-even`) to the
/// box's current x-range `[x0, x1]`, keeping each row's own y-band.
///
/// mermaid draws each attribute-row stripe with the SAME x and width as the box
/// (`rc.rectangle(x, .., w, ..)` in erBox), so the stripes natively span the full
/// box width. Whenever a pass grows or shrinks the box — `fixEntityBoxes` sizing
/// it to the real label extent, `optimizeKeysColumn` trimming the keys column —
/// the stripes must follow, or they bleed past a shrunk right edge and leave the
/// keys column uncovered (or fall short of a grown one). Each group holds two
/// paths — an invisible `stroke="none" fill="#ffffff"` fill and a visible
/// `stroke` outline — and both are rewritten to the new rectangle; the rough.js
/// `C`-curve tokens are replaced by clean straight `L` segments, which is what
/// the stripes are meant to be.
function respanRowRects(inner: string, x0: number, x1: number): string {
  return inner.replace(
    /(<g[^>]*class="row-rect-(?:odd|even)"[^>]*>)([\s\S]*?)(<\/g>)/g,
    (_w, open: string, body: string, close: string) => {
      const ys: number[] = [];
      for (const pm of body.matchAll(/<path\b[^>]*\bd="([^"]*)"[^>]*>/g))
        for (const p of pathPoints(pm[1])) ys.push(p[1]);
      if (!ys.length) return open + body + close;
      const yTop = Math.min(...ys), yBot = Math.max(...ys);
      const rect = `M${f(x0)} ${f(yTop)} L${f(x1)} ${f(yTop)} L${f(x1)} ${f(yBot)} L${f(x0)} ${f(yBot)} Z`;
      return open + body.replace(/\bd="[^"]*"/g, `d="${rect}"`) + close;
    }
  );
}

/// Re-span every `<g class="divider">` group to the box's current geometry.
///
/// Each divider group holds TWO paths: the visible stroke and an invisible
/// rough.js fill (`stroke="none"`). The fill must be rewritten too, not left at
/// mermaid's native position — a `classDef` stroke override (e.g.
/// `stroke:#2e7d32 !important` on `classDef core`) paints the fill path as well,
/// so a fill left at the native x draws as a PHANTOM column divider inside the
/// (often differently-sized) box, splitting a column and faking an extra one.
/// The true position/orientation is taken from the visible stroke path; both
/// paths are then rewritten to clean straight lines there. `shiftX` moves the
/// verticals horizontally (keys-column trim); horizontals re-span to `[x0, x1]`
/// and verticals from the TITLE divider down to `y1` — mermaid's native column
/// separators start at the horizontal line under the entity name, not at the box
/// top, so spanning them to `y0` would draw a vertical through the title.
function respanDividers(
  inner: string,
  x0: number,
  x1: number,
  y0: number,
  y1: number,
  shiftX = 0
): string {
  // Topmost horizontal divider = the title separator; verticals run from it down.
  let titleY = NaN;
  for (const dm of inner.matchAll(/<g class="divider"[^>]*>([\s\S]*?)<\/g>/g)) {
    for (const pm of dm[1].matchAll(/<path\b[^>]*\bd="([^"]*)"[^>]*>/g)) {
      if (/stroke="none"/.test(pm[0])) continue;
      const pts = pathPoints(pm[1]);
      if (pts.length < 2) continue;
      const ys = pts.map((p) => p[1]);
      if (Math.max(...ys) - Math.min(...ys) < 0.01) {
        const y = ys[0];
        if (isNaN(titleY) || y < titleY) titleY = y;
      }
    }
  }
  const vertTop = isNaN(titleY) ? y0 : titleY;
  return inner.replace(
    /(<g class="divider"[^>]*>)([\s\S]*?)(<\/g>)/g,
    (_w, open: string, body: string, close: string) => {
      let vx = NaN, vy = NaN, horiz = false, vert = false;
      for (const pm of body.matchAll(/<path\b[^>]*\bd="([^"]*)"[^>]*>/g)) {
        if (/stroke="none"/.test(pm[0])) continue; // visible stroke only
        const pts = pathPoints(pm[1]);
        if (pts.length < 2) continue;
        const xs = pts.map((p) => p[0]), ys = pts.map((p) => p[1]);
        if (Math.max(...ys) - Math.min(...ys) < 0.01) { horiz = true; vy = ys[0]; }
        if (Math.max(...xs) - Math.min(...xs) < 0.01) { vert = true; vx = xs[0]; }
      }
      return (
        open +
        body.replace(/<path\b[^>]*\bd="([^"]*)"[^>]*>/g, (tag: string, d: string) => {
          if (horiz && !isNaN(vy))
            return tag.replace(`d="${d}"`, `d="M${f(x0)} ${f(vy)} L${f(x1)} ${f(vy)}"`);
          if (vert && !isNaN(vx)) {
            const x = vx + shiftX;
            return tag.replace(`d="${d}"`, `d="M${f(x)} ${f(vertTop)} L${f(x)} ${f(y1)}"`);
          }
          return tag;
        }) +
        close
      );
    }
  );
}

/// Enforce the minimum entity size and round every entity box.
///
/// mermaid's erBox anchors content to the TOP of the box (name at the top, then
/// attribute rows), so growing a box keeps its top edge fixed and extends the
/// bottom edge downward — the extra space becomes bottom whitespace, exactly as
/// in the reference renders. The two horizontal dividers span the full width and
/// the vertical column separator runs to the box bottom, so both are re-spanned
/// to the new extents. The attribute-row stripes are re-spanned to the new box
/// width too (see `respanRowRects`).
function fixEntityBoxes(svg: string): string {
  const edits: { start: number; end: number; text: string }[] = [];
  for (const node of findGroups(svg, (t) => /class="node\b/.test(t))) {
    const orig = svg.slice(node.start, node.end);
    const box = outerPathLocalBBox(orig);
    if (!box) continue;
    const y0 = box[1], y1 = box[3];
    const newH = Math.max(y1 - y0, MIN_ENTITY_HEIGHT);
    // Size the box to the REAL label content extent plus ENTITY_PAD so boxes hug
    // their content like the reference render, instead of mermaid's padded native
    // width (~100px of slack per side). This both grows a box when the type↔keys
    // swap (reorderAttributeColumns) pushes content past mermaid's original
    // column layout, and shrinks it when mermaid left too much slack — the empty
    // comment column is already gone (dropEmptyCommentLabels), so the extent is
    // just keys|name|type. Floored at MIN_ENTITY_WIDTH so tiny entities keep the
    // reference's comfortable size; the content extent already brackets the
    // vertical column dividers, so nothing is clipped.
    let halfW = MIN_ENTITY_WIDTH / 2;
    const ext = labelExtentX(orig);
    if (ext) halfW = Math.max(halfW, -ext[0] + ENTITY_PAD, ext[1] + ENTITY_PAD);
    const nx0 = -halfW, nx1 = halfW, ny0 = y0, ny1 = y0 + newH;
    const rd = roundedRect(nx0, ny0, nx1, ny1, CORNER_RADIUS);
    let inner = orig.replace(
      /(<g class="outer-path"[^>]*>)([\s\S]*?)(<\/g>)/,
      (_w, open: string, body: string, close: string) =>
        open + body.replace(/\bd="[^"]*"/g, `d="${rd}"`) + close
    );
    // Re-span the dividers (both the visible stroke AND the invisible rough.js
    // fill — see `respanDividers`) to the NEW box extents: full width for
    // horizontals, full height for the vertical column separator.
    inner = respanDividers(inner, nx0, nx1, ny0, ny1);
    // Re-span the attribute-row stripes to the new box width (they natively span
    // the box, so a grown/shrunk box must carry them along).
    inner = respanRowRects(inner, nx0, nx1);
    if (inner !== orig) edits.push({ start: node.start, end: node.end, text: inner });
  }
  return applyEdits(svg, edits);
}

/// Shrink the leftmost (keys) column to its content and give the "PK"/"FK" text
/// a proper margin (plans/015).
///
/// mermaid lays the keys column out content-agnostic and CENTRES the keys text
/// in it, so on wide entities the column is hundreds of px wide with the text
/// floating mid-column and no margin (alpha: a 302px column around an
/// 18px "PK"). This pass, run right after `fixEntityBoxes` (which has already
/// cleaned the dividers to straight lines), recomputes the keys column as
/// `keysTextWidth + 2*KEYS_MARGIN` and removes the excess from the RIGHT of the
/// keys column only:
///   - the keys|name divider (and every divider right of it) moves left by
///     `delta`, and the name/type labels move with it so their columns keep both
///     their width and their 12.5px inset;
///   - the box's right edge moves left by `delta`, so the box narrows by exactly
///     the keys-column excess;
///   - the keys labels are re-anchored to `boxLeft + KEYS_MARGIN`, giving the
///     text the same margin the name/type columns use;
///   - the entity title is re-centred on the shrunk box — mermaid centres it at
///     the ORIGINAL box centre (local x=0), so after the right edge moves left it
///     would sit right of the new centre.
/// The left edge, the keys text's left margin, and the name/type column widths
/// are all preserved; only wasted keys-column space is removed. `delta` is
/// clamped so the box never shrinks below MIN_ENTITY_WIDTH. `alignEntities`
/// (which runs next) re-snaps any centre shift this causes.
function optimizeKeysColumn(svg: string): string {
  const edits: { start: number; end: number; text: string }[] = [];
  for (const node of findGroups(svg, (t) => /class="node\b/.test(t) && /-entity-/.test(t))) {
    const orig = svg.slice(node.start, node.end);
    const box = outerPathLocalBBox(orig);
    if (!box) continue;
    const [x0, y0, x1, y1] = box;
    // Keys-column content: the widest keys foreignObject and the shared keys x.
    let keysX = NaN, keysW = 0;
    const keysRe =
      /<g class="label attribute-keys" transform="translate\(([-\d.]+),\s*[-\d.]+\)"[^>]*>\s*<foreignObject[^>]*width="([\d.]+)"/g;
    let km: RegExpExecArray | null;
    while ((km = keysRe.exec(orig)) !== null) {
      const x = parseFloat(km[1]), w = parseFloat(km[2]);
      if (!isFinite(x) || !isFinite(w)) continue;
      if (isNaN(keysX)) keysX = x;
      if (w > keysW) keysW = w;
    }
    if (isNaN(keysX) || keysW <= 0) continue;
    // Vertical dividers (keys|name is the leftmost). Collect their x from the
    // visible stroke paths fixEntityBoxes rewrote to clean straight lines.
    const divXs: number[] = [];
    for (const dm of orig.matchAll(/<g class="divider"[^>]*>([\s\S]*?)<\/g>/g)) {
      for (const pm of dm[1].matchAll(/<path\b[^>]*\bd="([^"]*)"[^>]*>/g)) {
        if (/stroke="none"/.test(pm[0])) continue;
        const pts = pathPoints(pm[1]);
        if (pts.length < 2) continue;
        const xs = pts.map((p) => p[0]);
        if (Math.max(...xs) - Math.min(...xs) < 0.01) divXs.push(xs[0]);
      }
    }
    if (!divXs.length) continue;
    divXs.sort((a, b) => a - b);
    const div1 = divXs[0]; // keys|name divider
    const currentKeysW = div1 - x0;
    const desiredKeysW = keysW + 2 * KEYS_MARGIN;
    if (currentKeysW <= desiredKeysW + 0.01) continue; // already tight
    let delta = currentKeysW - desiredKeysW;
    const maxDelta = x1 - x0 - MIN_ENTITY_WIDTH; // keep the box >= min width
    if (delta > maxDelta) delta = Math.max(0, maxDelta);
    if (delta <= 0.01) continue;
    const newBoxR = x1 - delta;
    let inner = orig;
    // 1. Box: right edge moves left by delta (left edge fixed).
    const rd = roundedRect(x0, y0, newBoxR, y1, CORNER_RADIUS);
    inner = inner.replace(
      /(<g class="outer-path"[^>]*>)([\s\S]*?)(<\/g>)/,
      (_w, open: string, body: string, close: string) =>
        open + body.replace(/\bd="[^"]*"/g, `d="${rd}"`) + close
    );
    // 2. Dividers (visible stroke AND rough.js fill): verticals shift left by
    //    delta; horizontals re-span to the new right edge (left edge fixed).
    inner = respanDividers(inner, x0, newBoxR, y0, y1, -delta);
    // 3. Name & type labels shift left by delta so their columns keep width+inset.
    inner = inner.replace(
      /(class="label attribute-(?:name|type)" transform="translate\()([-\d.]+)/g,
      (_m, pre: string, x: string) => pre + f(parseFloat(x) - delta)
    );
    // 4. Keys labels re-anchored to boxLeft + KEYS_MARGIN (text margin restored).
    inner = inner.replace(
      /(class="label attribute-keys" transform="translate\()([-\d.]+)/g,
      (_m, pre: string) => pre + f(x0 + KEYS_MARGIN)
    );
    // 5. Row-rect backgrounds: re-span the attribute-row stripes to the new box
    //    width. They natively span the box, so the shrunk right edge must carry
    //    them along or they bleed past it and leave the keys column uncovered
    //    (see `respanRowRects`).
    inner = respanRowRects(inner, x0, newBoxR);
    // 6. Title: mermaid centres it at the ORIGINAL box centre (local x=0); the
    //    right edge just moved left by delta, so re-centre it on the new box.
    inner = inner.replace(
      /(<g class="label name" transform="translate\()([-\d.]+)(,\s*[-\d.]+\)"[^>]*>[\s\S]*?<foreignObject[^>]*width="([\d.]+)")/,
      (_m, pre: string, _x: string, mid: string, w: string) => {
        const foW = parseFloat(w);
        if (!isFinite(foW) || foW <= 0) return _m;
        return pre + f((x0 + newBoxR) / 2 - foW / 2) + mid;
      }
    );
    if (inner !== orig) edits.push({ start: node.start, end: node.end, text: inner });
  }
  return applyEdits(svg, edits);
}

/// Entity alignment pass (plans/010).
///
/// ELK/dagre place boxes freely, so near-miss columns and rows end up a few px
/// off. This pass clusters boxes whose centre-x (or centre-y) are within
/// `ALIGN_TOL` of each other and snaps each cluster onto its mean centre along
/// that axis, so entities that "look" aligned are exactly aligned. It runs
/// before `separateBoxes`, which re-opens any gap the snapping closed.
function alignEntities(svg: string): string {
  type Item = { start: number; end: number; tr: Pt; lb: [number, number, number, number] };
  const items: Item[] = [];
  for (const node of findGroups(svg, (t) => /class="node\b/.test(t))) {
    const tr = translateOf(node.attrs);
    const lb = outerPathLocalBBox(svg.slice(node.start, node.end));
    if (!tr || !lb) continue;
    items.push({ start: node.start, end: node.end, tr, lb });
  }
  if (items.length < 2) return svg;

  // Centre of each box in global coords.
  const cx = items.map((it) => it.tr[0] + (it.lb[0] + it.lb[2]) / 2);
  const cy = items.map((it) => it.tr[1] + (it.lb[1] + it.lb[3]) / 2);

  // Single-linkage clustering on the sorted centres: consecutive boxes whose
  // centres are within ALIGN_TOL join the same cluster.
  const cluster = (coords: number[]): number[] => {
    const order = coords.map((c, i) => [c, i] as [number, number])
      .sort((a, b) => a[0] - b[0]);
    const target = new Array<number>(coords.length).fill(NaN);
    let k = 0;
    while (k < order.length) {
      let m = k;
      while (m + 1 < order.length && order[m + 1][0] - order[k][0] <= ALIGN_TOL) m++;
      if (m > k) {
        let mean = 0;
        for (let t = k; t <= m; t++) mean += coords[order[t][1]];
        mean /= m - k + 1;
        for (let t = k; t <= m; t++) target[order[t][1]] = mean;
      }
      k = m + 1;
    }
    return target;
  };

  const tx = cluster(cx);
  const ty = cluster(cy);

  const edits: { start: number; end: number; text: string }[] = [];
  for (let i = 0; i < items.length; i++) {
    const dx = Number.isFinite(tx[i]) ? tx[i] - cx[i] : 0;
    const dy = Number.isFinite(ty[i]) ? ty[i] - cy[i] : 0;
    if (dx === 0 && dy === 0) continue;
    const it = items[i];
    const orig = svg.slice(it.start, it.end);
    const next = orig.replace(
      /transform="translate\(([-\d.]+)[,\s]+([-\d.]+)\)"/,
      `transform="translate(${f(it.tr[0] + dx)}, ${f(it.tr[1] + dy)})"`
    );
    if (next !== orig) edits.push({ start: it.start, end: it.end, text: next });
  }
  return applyEdits(svg, edits);
}

/// Post-layout entity de-overlap (plans/007).
///
/// dagre positions boxes from estimated sizes and `fixEntityBoxes` can grow a
/// box downward, so on the *real* rendered geometry two boxes can still overlap
/// (seen live on `big`: gamma over mu). This pass reads each
/// node group's actual translate + local box, and while any pair is closer than
/// its axis gap (`GAP_X`/`GAP_Y`), pushes the pair apart along the axis of least
/// penetration (half the shift to each box, so neither runs away). Moving the
/// group translate moves the whole entity (rect, dividers, labels) together;
/// relationship lines and their labels are re-routed/re-positioned afterwards
/// from these final boxes, so they stay attached.
function separateBoxes(svg: string): string {
  type Item = { start: number; end: number; tr: Pt; lb: [number, number, number, number] };
  const items: Item[] = [];
  for (const node of findGroups(svg, (t) => /class="node\b/.test(t))) {
    const tr = translateOf(node.attrs);
    const lb = outerPathLocalBBox(svg.slice(node.start, node.end));
    if (!tr || !lb) continue;
    items.push({ start: node.start, end: node.end, tr, lb });
  }
  if (items.length < 2) return svg;

  // Global boxes, kept in sync with `tr` as we move them.
  const gb: [number, number, number, number][] = items.map((it) => [
    it.tr[0] + it.lb[0], it.tr[1] + it.lb[1], it.tr[0] + it.lb[2], it.tr[1] + it.lb[3],
  ]);

  for (let pass = 0; pass < SEPARATE_PASSES; pass++) {
    let moved = false;
    for (let i = 0; i < items.length; i++) {
      for (let j = i + 1; j < items.length; j++) {
        const a = gb[i], b = gb[j];
        // Horizontal / vertical penetration (positive = overlapping).
        const px = Math.min(a[2], b[2]) - Math.max(a[0], b[0]);
        const py = Math.min(a[3], b[3]) - Math.max(a[1], b[1]);
        // Decide an axis + total shift that leaves >= the axis gap on that axis.
        // Overlapping pairs push along the least-penetrated axis; pairs that are
        // merely touching / too close on one axis (while overlapping the other)
        // are opened on the tight axis so a connector always has a corridor.
        let axis: "x" | "y" | null = null;
        let shift = 0;
        if (px > 0 && py > 0) {
          if (px <= py) { axis = "x"; shift = px + GAP_X; }
          else { axis = "y"; shift = py + GAP_Y; }
        } else if (px > 0 && -py < GAP_Y) {
          axis = "y"; shift = GAP_Y + py;
        } else if (py > 0 && -px < GAP_X) {
          axis = "x"; shift = GAP_X + px;
        }
        if (!axis) continue;
        const ca: Pt = [(a[0] + a[2]) / 2, (a[1] + a[3]) / 2];
        const cb: Pt = [(b[0] + b[2]) / 2, (b[1] + b[3]) / 2];
        let dx = 0, dy = 0;
        if (axis === "x") {
          const s = ca[0] <= cb[0] ? -1 : 1;
          dx = (s * shift) / 2;
        } else {
          const s = ca[1] <= cb[1] ? -1 : 1;
          dy = (s * shift) / 2;
        }
        items[i].tr = [items[i].tr[0] + dx, items[i].tr[1] + dy];
        items[j].tr = [items[j].tr[0] - dx, items[j].tr[1] - dy];
        gb[i] = [gb[i][0] + dx, gb[i][1] + dy, gb[i][2] + dx, gb[i][3] + dy];
        gb[j] = [gb[j][0] - dx, gb[j][1] - dy, gb[j][2] - dx, gb[j][3] - dy];
        moved = true;
      }
    }
    if (!moved) break;
  }

  const edits: { start: number; end: number; text: string }[] = [];
  for (const it of items) {
    const orig = svg.slice(it.start, it.end);
    const next = orig.replace(
      /transform="translate\(([-\d.]+)[,\s]+([-\d.]+)\)"/,
      `transform="translate(${f(it.tr[0])}, ${f(it.tr[1])})"`
    );
    if (next !== orig) edits.push({ start: it.start, end: it.end, text: next });
  }
  return applyEdits(svg, edits);
}

/// Penetration of an axis-aligned segment p→q into rect `r`, or null when the
/// segment misses it. Both values are positive when the segment crosses the
/// rect's interior (they are the x / y overlaps of the segment's span with the
/// rect), which is exactly how far the rect must move on that axis for the
/// segment to clear it.
function segRectPen(p: Pt, q: Pt, r: Rect): { px: number; py: number } | null {
  const [ax, ay] = p, [bx, by] = q;
  const lox = Math.min(ax, bx), hix = Math.max(ax, bx);
  const loy = Math.min(ay, by), hiy = Math.max(ay, by);
  if (hix <= r.x0 || lox >= r.x1 || hiy <= r.y0 || loy >= r.y1) return null;
  return {
    px: Math.min(hix, r.x1) - Math.max(lox, r.x0),
    py: Math.min(hiy, r.y1) - Math.max(loy, r.y0),
  };
}

/// Move entities to open connector corridors (plans/007 revision).
///
/// The router can only draw around what it is given. When the corridor between
/// two attached boxes is too narrow for a third box to stay clear of, no
/// drawing trick fixes it — so move the third box instead. For every
/// relationship we rebuild the *natural* polyline the connector wants to take
/// (perpendicular stubs + the simple `routeEdges` elbow, using the same attach
/// sides and fan offsets `routeRelationships` will compute), then for every
/// non-endpoint box that polyline passes within `STANDOFF` of, apply the
/// minimum axis-aligned shift that un-blocks it: least-penetrated axis, pushed
/// away from the line.
///
/// Bounded: each box accumulates at most `MAX_NUDGE` px of displacement per
/// axis; endpoint boxes never move. A box at its cap keeps its residual
/// violation, which the A* router / blind-elbow fallback then absorbs.
function clearCorridors(svg: string): string {
  type Item = { key: string; start: number; end: number; tr: Pt; lb: [number, number, number, number] };
  const items: Item[] = [];
  const byKey = new Map<string, Item>();
  for (const node of findGroups(svg, (t) => /class="node\b/.test(t))) {
    const idm = /id="([^"]*)"/.exec(node.attrs);
    const tr = translateOf(node.attrs);
    const lb = outerPathLocalBBox(svg.slice(node.start, node.end));
    if (!idm || !tr || !lb) continue;
    const key = entityKey(idm[1]);
    if (!key) continue;
    const it: Item = { key, start: node.start, end: node.end, tr, lb };
    items.push(it);
    byKey.set(key, it);
  }
  const relIds: [string, string][] = [];
  const tagRe = /<path\b[^>]*>/g;
  let m: RegExpExecArray | null;
  while ((m = tagRe.exec(svg)) !== null) {
    if (!/relationshipLine/.test(m[0])) continue;
    const idm = /data-id="([^"]*)"/.exec(m[0]);
    if (!idm) continue;
    const ids = parseRelIds(idm[1]);
    if (ids) relIds.push(ids);
  }
  if (!items.length || !relIds.length) return svg;

  const globalBox = (it: Item): GBox => {
    const x0 = it.tr[0] + it.lb[0], y0 = it.tr[1] + it.lb[1];
    const x1 = it.tr[0] + it.lb[2], y1 = it.tr[1] + it.lb[3];
    return { x0, y0, x1, y1, cx: (x0 + x1) / 2, cy: (y0 + y1) / 2 };
  };

  // Attach sides + fan offsets, grouped exactly as routeRelationships does, so
  // the corridor we clear is the corridor the connector will actually take.
  type End = { rel: number; end: 0 | 1; cross: number };
  const groups = new Map<string, End[]>();
  const sides: ({ side: Side; cross: number } | null)[][] = [];
  const push = (key: string, e: End) => {
    const arr = groups.get(key) ?? [];
    arr.push(e);
    groups.set(key, arr);
  };
  for (let i = 0; i < relIds.length; i++) {
    const ia = byKey.get(relIds[i][0]), ib = byKey.get(relIds[i][1]);
    if (!ia || !ib) { sides.push([null, null]); continue; }
    const ba = globalBox(ia), bb = globalBox(ib);
    const sa = attachSide(ba, bb), sb = attachSide(bb, ba);
    sides.push([sa, sb]);
    push(`${relIds[i][0]}|${sa.side}`, { rel: i, end: 0, cross: sa.cross });
    push(`${relIds[i][1]}|${sb.side}`, { rel: i, end: 1, cross: sb.cross });
  }
  const offs = new Map<string, number>();
  for (const [key, ends] of groups) {
    ends.sort((a, b) => a.cross - b.cross);
    const bar = key.lastIndexOf("|");
    const it = byKey.get(key.slice(0, bar));
    if (!it) continue;
    const box = globalBox(it);
    const side = key.slice(bar + 1) as Side;
    const sideLen = side === "left" || side === "right" ? box.y1 - box.y0 : box.x1 - box.x0;
    const dist = distributeOffsets(ends.length, sideLen);
    ends.forEach((e, i) => offs.set(`${e.rel}|${e.end}`, dist[i]));
  }

  // Accumulated displacement per box (the MAX_NUDGE budget).
  const disp = new Map<string, Pt>();

  // One sweep: walk every relationship, nudge each blocking box.
  for (let i = 0; i < relIds.length; i++) {
    const [sa, sb] = sides[i];
    const ia = byKey.get(relIds[i][0]), ib = byKey.get(relIds[i][1]);
    if (!sa || !sb || !ia || !ib) continue;
    const ba = globalBox(ia), bb = globalBox(ib);
    const s = sidePoint(ba, sa.side, offs.get(`${i}|0`)!);
    const e = sidePoint(bb, sb.side, offs.get(`${i}|1`)!);
    const vertical = !sameRank(ba, bb);
    const gap = vertical ? Math.abs(e[1] - s[1]) : Math.abs(e[0] - s[0]);
    // Floor the stub at MIN_STUB so the first (rounded) corner always sits clear
    // of the marker zone even when the boxes nearly touch and gap*0.5 would
    // collapse it (plans/010).
    const stub = Math.max(MIN_STUB, Math.min(END_STUB, gap * 0.5));
    const na = sideNormal(sa.side), nb = sideNormal(sb.side);
    const s2: Pt = [s[0] + na[0] * stub, s[1] + na[1] * stub];
    const e2: Pt = [e[0] + nb[0] * stub, e[1] + nb[1] * stub];
    const poly: Pt[] = [s, s2, ...routeEdges(s2, e2, vertical).slice(1, -1), e2, e];

    for (const it of items) {
      if (it.key === relIds[i][0] || it.key === relIds[i][1]) continue;
      const rect = inflate(globalBox(it), STANDOFF);
      // Nudge until clear (or out of budget): each step takes the smallest
      // shift over all blocking segments.
      for (let step = 0; step < 8; step++) {
        let best: { axis: "x" | "y"; amount: number; sign: number } | null = null;
        for (let k = 0; k < poly.length - 1; k++) {
          const pen = segRectPen(poly[k], poly[k + 1], rect);
          if (!pen) continue;
          const horiz = poly[k][1] === poly[k + 1][1];
          // The box must exit on the axis the segment is NOT running along.
          // Two candidate exits (past the segment on either side); take the
          // cheaper one, with the sign matching the exit direction.
          let axis: "x" | "y", amount: number, sign: number;
          if (horiz) {
            const ys = poly[k][1];
            const down = ys - rect.y0 + 1; // move rect down: segment exits above
            const up = rect.y1 - ys + 1;   // move rect up: segment exits below
            axis = "y";
            if (down <= up) { amount = down; sign = 1; }
            else { amount = up; sign = -1; }
          } else {
            const xs = poly[k][0];
            const right = xs - rect.x0 + 1; // move rect right: segment exits left
            const left = rect.x1 - xs + 1;  // move rect left: segment exits right
            axis = "x";
            if (right <= left) { amount = right; sign = 1; }
            else { amount = left; sign = -1; }
          }
          if (!best || amount < best.amount) best = { axis, amount, sign };
        }
        if (!best) break;
        // Clamp to the remaining per-axis budget.
        const d = disp.get(it.key) ?? [0, 0];
        const used = best.axis === "x" ? Math.abs(d[0]) : Math.abs(d[1]);
        const room = MAX_NUDGE - used;
        if (room <= 0) break;
        const amount = Math.min(best.amount, room);
        const dx = best.axis === "x" ? best.sign * amount : 0;
        const dy = best.axis === "y" ? best.sign * amount : 0;
        it.tr = [it.tr[0] + dx, it.tr[1] + dy];
        disp.set(it.key, [d[0] + dx, d[1] + dy]);
        // Refresh the rect against the moved box for the next step.
        rect.x0 += dx; rect.x1 += dx; rect.y0 += dy; rect.y1 += dy;
      }
    }
  }

  // Rewrite each moved group's transform in place (same pattern as
  // separateBoxes: scan for the node groups, replace their translate).
  const out: string[] = [];
  let cur = 0;
  const movedByKey = new Map(items.filter((it) => {
    const d = disp.get(it.key);
    return d && (d[0] !== 0 || d[1] !== 0);
  }).map((it) => [it.start, it]));
  for (const node of findGroups(svg, (t) => /class="node\b/.test(t))) {
    const it = movedByKey.get(node.start);
    if (!it) continue;
    out.push(svg.slice(cur, node.start));
    const orig = svg.slice(node.start, node.end);
    const next = orig.replace(
      /transform="translate\(([-\d.]+)[,\s]+([-\d.]+)\)"/,
      `transform="translate(${f(it.tr[0])}, ${f(it.tr[1])})"`
    );
    out.push(next);
    cur = node.end;
  }
  out.push(svg.slice(cur));
  return out.join("");
}

/// Fan offsets for every endpoint under a sides assignment: group endpoints by
/// (entity, side), order each group by its cross coordinate, then spread them
/// along the side with `distributeOffsets` (plans/006/011). Shared by the real
/// fan-out pass and the attachment search's proxy so both see the same geometry.
export function fanOffsets(
  boxes: Map<string, GBox>,
  rels: { ids: [string, string] }[],
  sides: ({ side: Side; cross: number } | null)[][]
): Map<string, number> {
  const groups = new Map<string, { rel: number; end: 0 | 1; cross: number }[]>();
  for (let i = 0; i < rels.length; i++) {
    const sa = sides[i][0], sb = sides[i][1];
    if (!sa || !sb) continue;
    const push = (key: string, e: { rel: number; end: 0 | 1; cross: number }) => {
      const arr = groups.get(key) ?? [];
      arr.push(e);
      groups.set(key, arr);
    };
    push(`${rels[i].ids[0]}|${sa.side}`, { rel: i, end: 0, cross: sa.cross });
    push(`${rels[i].ids[1]}|${sb.side}`, { rel: i, end: 1, cross: sb.cross });
  }
  const offs = new Map<string, number>();
  for (const [key, ends] of groups) {
    ends.sort((a, b) => a.cross - b.cross);
    const bar = key.lastIndexOf("|");
    const box = boxes.get(key.slice(0, bar));
    const side = key.slice(bar + 1) as Side;
    if (!box) continue;
    const vertical = side === "top" || side === "bottom";
    const sideLen = vertical ? box.x1 - box.x0 : box.y1 - box.y0;
    const sideStart = vertical ? box.x0 : box.y0;
    let dist: number[];
    if (ends.length === 1) {
      // A lone connector on this side should aim straight at its counterpart, not
      // at the box centre: `distributeOffsets(1, …)` returns the midpoint, which
      // forces a Z-jog whenever the partner's cross coordinate differs (plans/020,
      // complaint 3 — kappa->nu jogged off-centre and then ran
      // parallel to a neighbour). Align to the counterpart's cross coordinate when
      // it lies on this side, clamped clear of the rounded corners; otherwise fall
      // back to the midpoint so an out-of-range partner cannot pull the anchor onto
      // a corner.
      const cornerFloor = CORNER_RADIUS + 2;
      const raw = ends[0].cross - sideStart;
      dist =
        raw >= 0 && raw <= sideLen
          ? [Math.max(cornerFloor, Math.min(sideLen - cornerFloor, raw))]
          : [sideLen / 2];
    } else {
      dist = distributeOffsets(ends.length, sideLen);
    }
    ends.forEach((e, i) => offs.set(`${e.rel}|${e.end}`, dist[i]));
  }
  return offs;
}

/// Cheap proxy polyline for one relationship under a sides assignment
/// (plans/017): attachment at the fanned offset on each chosen edge, a
/// perpendicular stub, then the blind elbow from `routeEdges`. No A*, no obstacle
/// rects — just enough geometry to estimate crossings and parallel runs between
/// connectors while the attachment search runs. The real router re-derives the
/// full polyline later. Using the real fan offsets (not midpoints) keeps two
/// connectors that share an edge from looking collinear-overlapping.
export function arrangeProxy(
  ba: GBox, bb: GBox, sa: Side, sb: Side, offA: number, offB: number
): Pt[] {
  const s = sidePoint(ba, sa, offA);
  const e = sidePoint(bb, sb, offB);
  const vertical = !sameRank(ba, bb);
  const gap = vertical ? Math.abs(e[1] - s[1]) : Math.abs(e[0] - s[0]);
  const stub = Math.max(MIN_STUB, Math.min(END_STUB, gap * 0.5));
  const na = sideNormal(sa), nb = sideNormal(sb);
  const s2: Pt = [s[0] + na[0] * stub, s[1] + na[1] * stub];
  const e2: Pt = [e[0] + nb[0] * stub, e[1] + nb[1] * stub];
  return [s, ...routeEdges(s2, e2, vertical)];
}

/// Total arrange cost for a sides assignment (plans/017): crossings and parallel
/// runs between the proxy polylines, plus per-edge bends/length, plus
/// SIDE_FLIP_PEN for every endpoint that deviates from its rank-based default.
/// Lower is better. The flip penalty keeps the ELK rank layout as the strong
/// prior so a side is only changed when it removes enough crossings to pay for it.
export function arrangeCost(
  boxes: Map<string, GBox>,
  rels: { ids: [string, string] }[],
  sides: ({ side: Side; cross: number } | null)[][],
  defaults: ({ side: Side; cross: number } | null)[][]
): number {
  const offs = fanOffsets(boxes, rels, sides);
  const polys: Pt[][] = [];
  for (let i = 0; i < rels.length; i++) {
    const sa = sides[i][0], sb = sides[i][1];
    if (!sa || !sb) { polys.push([]); continue; }
    const ba = boxes.get(rels[i].ids[0])!, bb = boxes.get(rels[i].ids[1])!;
    polys.push(
      arrangeProxy(ba, bb, sa.side, sb.side, offs.get(`${i}|0`) ?? 0, offs.get(`${i}|1`) ?? 0)
    );
  }
  let cost = 0;
  for (const P of polys) {
    for (let k = 0; k + 1 < P.length; k++) {
      cost += Math.hypot(P[k + 1][0] - P[k][0], P[k + 1][1] - P[k][1]) * 0.01;
      if (k > 0) {
        const p = P[k - 1], a = P[k], b = P[k + 1];
        const d1x = a[0] - p[0], d1y = a[1] - p[1];
        const d2x = b[0] - a[0], d2y = b[1] - a[1];
        if (Math.abs(d1x * d2y - d1y * d2x) > 1e-9 || d1x * d2x + d1y * d2y < 0)
          cost += TURN_PENALTY;
      }
    }
  }
  for (let i = 0; i < polys.length; i++) {
    for (let j = i + 1; j < polys.length; j++) {
      const A = polys[i], B = polys[j];
      for (let k = 0; k + 1 < A.length; k++) {
        for (let l = 0; l + 1 < B.length; l++) {
          if (segIntersect(A[k], A[k + 1], B[l], B[l + 1])) cost += CROSS_PEN;
          cost += PAR_PEN * parallelPen(A[k], A[k + 1], B[l], B[l + 1]);
        }
      }
    }
  }
  for (let i = 0; i < sides.length; i++) {
    for (let e = 0; e < 2; e++) {
      const s = sides[i][e], d = defaults[i][e];
      if (s && d && s.side !== d.side) cost += SIDE_FLIP_PEN;
    }
  }
  // NOTE: the target-side preference (plans/027) is deliberately NOT applied here.
  // arrangeCost drives the blind-proxy `rearrangeSides`, which is already known to
  // pick unreliable sides; folding the preference in makes it chase a side the real
  // router later rejects, cascading detours into unrelated edges (confirmed on the
  // CROSS_SVG fixture: the preference flips one target to top, its proxy arcs over
  // the neighbour, and rearrangeSides flips the neighbour off its straight route).
  // The preference is applied where real geometry is available — the side rip-up
  // and the xmin tie-break — where a flip is only kept if the real router agrees.
  return cost;
}

/// Coordinate-descent search over endpoint sides (plans/017). Starts from the
/// rank-based `attachSide` defaults and repeatedly tries flipping each endpoint
/// to every other side, keeping the single best improving move per pass. Stops
/// when a pass improves nothing or after ARRANGE_PASSES passes. Deterministic and
/// cheap (O(passes · R · 8 · cost)); the chosen sides then drive the existing
/// fan-out and router unchanged.
export function rearrangeSides(
  boxes: Map<string, GBox>,
  rels: { ids: [string, string] }[],
  sides: ({ side: Side; cross: number } | null)[][],
  passes = ARRANGE_PASSES
): ({ side: Side; cross: number } | null)[][] {
  const defaults = sides.map((pr) => pr.map((p) => (p ? { ...p } : null)));
  const cur = sides.map((pr) => pr.map((p) => (p ? { ...p } : null)));
  let best = arrangeCost(boxes, rels, cur, defaults);
  const ALL: Side[] = ["top", "bottom", "left", "right"];
  for (let pass = 0; pass < passes; pass++) {
    let bestMove: { i: number; e: 0 | 1; side: Side } | null = null;
    let bestCost = best;
    for (let i = 0; i < cur.length; i++) {
      for (const e of [0, 1] as const) {
        const orig = cur[i][e];
        if (!orig) continue;
        for (const side of ALL) {
          if (side === orig.side) continue;
          cur[i][e] = { ...orig, side };
          const c = arrangeCost(boxes, rels, cur, defaults);
          if (c < bestCost - 1e-9) { bestCost = c; bestMove = { i, e, side }; }
          cur[i][e] = orig;
        }
      }
    }
    if (!bestMove) break;
    cur[bestMove.i][bestMove.e] = { ...cur[bestMove.i][bestMove.e]!, side: bestMove.side };
    best = bestCost;
  }
  return cur;
}

/// Full-polyline cost of a candidate route against the other edges' polylines
/// (plans/009): length + TURN_PENALTY per bend + CROSS_PEN per proper crossing +
/// END_ON_PEN per obstacle endpoint pierced (an obstacle endpoint within 2px of
/// one of our segments) + OVERLAP_PEN per px of collinear overlap. Lower is
/// better; used to accept or reject a rip-up & reroute candidate.
/// Cost components of `routeCost`, for debugging/analysis.
function routeCostParts(P: Pt[], obs: Pt[][]): {
  len: number; bends: number; cross: number; endOn: number; overlap: number; par: number;
} {
  let len = 0, bends = 0, cross = 0, endOn = 0, overlap = 0, par = 0;
  for (let k = 0; k + 1 < P.length; k++) {
    const a = P[k], b = P[k + 1];
    len += Math.hypot(b[0] - a[0], b[1] - a[1]);
    if (k > 0) {
      const p = P[k - 1];
      const d1x = a[0] - p[0], d1y = a[1] - p[1];
      const d2x = b[0] - a[0], d2y = b[1] - a[1];
      const cr = d1x * d2y - d1y * d2x;
      const dt = d1x * d2x + d1y * d2y;
      if (Math.abs(cr) > 1e-9 || dt < 0) bends++;
    }
    for (const o of obs) {
      for (let m = 0; m + 1 < o.length; m++) {
        const c = o[m], d = o[m + 1];
        if (segIntersect(a, b, c, d)) cross++;
        overlap += collinearOverlap(a, b, c, d);
        par += parallelPen(a, b, c, d);
        // Piercing: an obstacle endpoint sitting on our segment.
        if (distToSeg(c, a, b) < 2) endOn++;
        if (distToSeg(d, a, b) < 2) endOn++;
      }
    }
  }
  return { len, bends, cross, endOn, overlap, par };
}

function routeCost(P: Pt[], obs: Pt[][]): number {
  const p = routeCostParts(P, obs);
  return p.len + TURN_PENALTY * p.bends + CROSS_PEN * p.cross +
    END_ON_PEN * p.endOn + OVERLAP_PEN * p.overlap + PAR_PEN * p.par;
}

/// Rip-up & reroute (plans/009): for up to REFINE_PASSES passes, re-route every
/// edge against the *current* polylines of all other edges and keep the new
/// route only when it lowers `routeCost`. Stops early once a pass changes
/// nothing. `polys` is mutated in place.
function refineRoutes(polys: Pt[][], routeOne: (i: number, obstacles: Pt[][]) => Pt[], passes = REFINE_PASSES): void {
  for (let pass = 0; pass < passes; pass++) {
    let improved = false;
    for (let i = 0; i < polys.length; i++) {
      if (!polys[i].length) continue;
      const obs = polys.filter((_, j) => j !== i && _.length);
      const cur = routeCost(polys[i], obs);
      const cand = routeOne(i, obs);
      if (!cand.length) continue;
      const nxt = routeCost(cand, obs);
      if (nxt < cur - 1e-6) { polys[i] = cand; improved = true; }
    }
    if (!improved) break;
  }
}

/// plans/019: entity grouping by vertical level.
///
/// The Miro reference (`notes/big-er-core.svg`) groups entities by relatively
/// the same vertical level and aligns each group by its bottom (or top) side,
/// which keeps the connector fans tidy: zeta / delta /
/// alpha share a bottom edge, eta / theta / gamma share a
/// top edge, and lambda / mu / nu share
/// a top edge; beta stands alone and epsilon / iota /
/// kappa are free. (The reference names the last group's first two
/// entities `deliverable_chunk_site` / `deliverable_plume_site`; the current
/// diagram uses the shorter names — see plans/019.)
///
/// Each group is moved to a shared level chosen as the mean of its members'
/// current aligning edges, clamped to the interval where every member keeps at
/// least GAP_Y of vertical clearance from every x-overlapping box above / below
/// it, so the plan-010 minimum distances survive the move. An empty interval —
/// or two members overlapping on x, so they cannot share an edge — leaves the
/// group untouched. Boxes move by rewriting their group transform, exactly like
/// alignEntities / separateBoxes.
type GroupRule = { names: string[]; align: "bottom" | "top" };

const GROUP_RULES: GroupRule[] = [
  { names: ["zeta", "delta", "alpha"], align: "bottom" },
  { names: ["eta", "theta", "gamma"], align: "top" },
  { names: ["lambda", "mu", "nu"], align: "top" },
];

export function groupEntities(svg: string): string {
  type Item = {
    name: string;
    start: number;
    end: number;
    tr: Pt;
    lb: [number, number, number, number];
  };
  const items: Item[] = [];
  for (const node of findGroups(svg, (t) => /class="node\b/.test(t))) {
    const idm = /id="([^"]*)"/.exec(node.attrs);
    const tr = translateOf(node.attrs);
    const lb = outerPathLocalBBox(svg.slice(node.start, node.end));
    if (!idm || !tr || !lb) continue;
    const key = entityKey(idm[1]);
    if (!key) continue;
    items.push({ name: key.split("#")[0], start: node.start, end: node.end, tr, lb });
  }
  if (items.length < 2) return svg;

  // Global rects, kept in sync as groups move.
  const rect: [number, number, number, number][] = items.map((it) => [
    it.tr[0] + it.lb[0], it.tr[1] + it.lb[1], it.tr[0] + it.lb[2], it.tr[1] + it.lb[3],
  ]);

  const edits: { start: number; end: number; text: string }[] = [];
  for (const rule of GROUP_RULES) {
    const members = items
      .map((it, i) => ({ it, i }))
      .filter(({ it }) => rule.names.includes(it.name));
    if (members.length < 2) continue;

    // Members must be horizontally disjoint: they share one edge, so any x
    // overlap would stack two boxes on top of each other at the new level.
    let disjoint = true;
    for (let a = 0; a < members.length && disjoint; a++) {
      for (let b = a + 1; b < members.length; b++) {
        const ra = rect[members[a].i], rb = rect[members[b].i];
        if (Math.min(ra[2], rb[2]) - Math.max(ra[0], rb[0]) > 0) disjoint = false;
      }
    }
    if (!disjoint) continue;

    // Feasible interval for the shared level: every member keeps >= GAP_Y from
    // each x-overlapping box above / below it. For bottom alignment the member's
    // top is level - h, so an obstacle above pushes level up by h as well; for
    // top alignment the member's bottom is level + h, so an obstacle below
    // pushes level down by h.
    let lo = -Infinity;
    let hi = Infinity;
    for (const { i } of members) {
      const h = rect[i][3] - rect[i][1];
      for (let j = 0; j < items.length; j++) {
        if (j === i || rule.names.includes(items[j].name)) continue;
        const rj = rect[j];
        const xOver = Math.min(rect[i][2], rj[2]) - Math.max(rect[i][0], rj[0]) > 0;
        if (!xOver) continue;
        if (rj[3] <= rect[i][1]) {
          // j sits above i.
          lo = Math.max(lo, rule.align === "bottom" ? rj[3] + GAP_Y + h : rj[3] + GAP_Y);
        } else if (rj[1] >= rect[i][3]) {
          // j sits below i.
          hi = Math.min(hi, rule.align === "bottom" ? rj[1] - GAP_Y : rj[1] - GAP_Y - h);
        }
      }
    }
    if (lo > hi) continue;

    // Target = mean of the current aligning edges, clamped into the interval.
    let mean = 0;
    for (const { i } of members) mean += rule.align === "bottom" ? rect[i][3] : rect[i][1];
    mean /= members.length;
    const level = Math.min(Math.max(mean, lo), hi);

    for (const { it, i } of members) {
      const edge = rule.align === "bottom" ? rect[i][3] : rect[i][1];
      const dy = level - edge;
      if (Math.abs(dy) < 0.001) continue;
      const orig = svg.slice(it.start, it.end);
      const next = orig.replace(
        /transform="translate\(([-\d.]+)[,\s]+([-\d.]+)\)"/,
        `transform="translate(${f(it.tr[0])}, ${f(it.tr[1] + dy)})"`
      );
      if (next !== orig) edits.push({ start: it.start, end: it.end, text: next });
      rect[i][1] += dy; rect[i][3] += dy;
    }
  }
  return applyEdits(svg, edits);
}

/// Count proper segment-segment crossings between all edge pairs of a routed
/// polyline set (plans/020 XMIN). The cost-based rip-up above weights length and
/// bends above crossings, so this real-geometry count is the acceptance
/// criterion for the crossing-minimisation sweep below.
export function countTrueCrossings(polys: Pt[][]): number {
  let n = 0;
  for (let j = 1; j < polys.length; j++)
    for (let i = 0; i < j; i++) {
      const A = polys[i], B = polys[j];
      for (let ai = 0; ai < A.length - 1; ai++)
        for (let bi = 0; bi < B.length - 1; bi++)
          if (segIntersect(A[ai], A[ai + 1], B[bi], B[bi + 1])) n++;
    }
  return n;
}

/// Crossings of polys[i] against every OTHER polyline (plans/025). The XMIN
/// sweep only ever swaps polys[i] between candidates, so the other-pairs term
/// is a constant offset: comparing crossingsOf across candidates is equivalent
/// to comparing the full-set countTrueCrossings, at 1/E of the segment tests.
function crossingsOf(polys: Pt[][], i: number): number {
  let n = 0;
  const A = polys[i];
  for (let j = 0; j < polys.length; j++) {
    if (j === i) continue;
    const B = polys[j];
    for (let ai = 0; ai < A.length - 1; ai++)
      for (let bi = 0; bi < B.length - 1; bi++)
        if (segIntersect(A[ai], A[ai + 1], B[bi], B[bi + 1])) n++;
  }
  return n;
}

/// Worst sub-floor parallel run between two polylines: the smallest axis-
/// perpendicular distance over segment pairs that are parallel (same axis),
/// overlap along it, and sit closer than PARALLEL_MIN. Infinity when the pair
/// has no violation (plans/020 parNudge final report).
export function worstParallelGap(A: Pt[], B: Pt[]): number {
  let worst = Infinity;
  for (let ai = 0; ai < A.length - 1; ai++)
    for (let bi = 0; bi < B.length - 1; bi++) {
      const a = A[ai], b = A[ai + 1], c = B[bi], d = B[bi + 1];
      const av = a[0] === b[0], bv = c[0] === d[0];
      if (av !== bv) continue;
      if (av) {
        const dist = Math.abs(a[0] - c[0]);
        // Overlap along y is orientation-agnostic: use each segment's true span
        // so a right-to-left / bottom-to-top run is not skipped (a collinear
        // pair stored back-to-front would otherwise compute a negative overlap
        // and the report would miss it — plans/027, same formula as the fixed
        // nudgeParallel branches).
        const ov = Math.min(Math.max(a[1], b[1]), Math.max(c[1], d[1])) - Math.max(Math.min(a[1], b[1]), Math.min(c[1], d[1]));
        if (ov > 0 && dist < PARALLEL_MIN - 1e-6) worst = Math.min(worst, dist);
      } else {
        const dist = Math.abs(a[1] - c[1]);
        const ov = Math.min(Math.max(a[0], b[0]), Math.max(c[0], d[0])) - Math.max(Math.min(a[0], b[0]), Math.min(c[0], d[0]));
        if (ov > 0 && dist < PARALLEL_MIN - 1e-6) worst = Math.min(worst, dist);
      }
    }
  return worst;
}

/// A point lies on a box's boundary when it is within the box's extent and on
/// one of its four edges (1px tolerance). Used to detect the segment's own
/// attached boxes, whose standoff zone the router legitimately enters at the
/// attachment point (attached boxes use ENDPOINT_CLEAR, not STANDOFF).
function onBoxEdge(p: Pt, b: Rect): boolean {
  const eps = 1;
  const inX = p[0] >= b.x0 - eps && p[0] <= b.x1 + eps;
  const inY = p[1] >= b.y0 - eps && p[1] <= b.y1 + eps;
  return (inX && (Math.abs(p[1] - b.y0) <= eps || Math.abs(p[1] - b.y1) <= eps)) ||
         (inY && (Math.abs(p[0] - b.x0) <= eps || Math.abs(p[0] - b.x1) <= eps));
}

/// Parallel-floor post-pass (plans/020): `parallelPen` is distance-dominated,
/// so a router-chosen elbow that lands a few px short of PARALLEL_MIN (e.g. a
/// 56.49px run beside a partner's vertical) costs little and survives the
/// rip-up/XMIN sweeps, which only flip attachment sides. This pass targets the
/// violation directly: for each sub-floor parallel pair, move the offending
/// segment of one edge just past the floor (away from the partner), keeping the
/// rest of the polyline intact, and accept only when the new lane is clear of
/// every box's standoff zone (except the segment's own attached boxes) and of
/// every other edge's parallel run. Monotone: each nudge removes one violation
/// and is clear-checked, so it cannot create a new one.
export function nudgeParallel(
  polys: Pt[][], boxes: Map<string, GBox>, log: string[],
  passes = 6
): void {
  // A vertical run at column `x` spanning [ylo,yhi] is clear when it misses every
  // box's standoff zone (except boxes the segment is attached to) and stays
  // PARALLEL_MIN away from every other edge's vertical run over an overlapping
  // y-range. rowBlock is the horizontal twin. Both return 0 when clear, 1 when a
  // non-attached box blocks the lane, 2 when another edge's parallel run blocks
  // it — the slide loop below jumps past case 2 only; case 1 rejects the nudge.
  const colBlock = (x: number, ylo: number, yhi: number, self: number, segA: Pt, segB: Pt): 0 | 1 | 2 => {
    for (const [key, b] of boxes) {
      const r = inflate(b, STANDOFF);
      if (x > r.x0 && x < r.x1 && yhi > r.y0 && ylo < r.y1) {
        if (onBoxEdge(segA, b) || onBoxEdge(segB, b)) continue; // own attached box
        log.push(`PARFIX COLBLOCK box ${key} x${x.toFixed(1)}`);
        return 1;
      }
    }
    for (let t = 0; t < polys.length; t++) {
      if (t === self) continue;
      const P = polys[t];
      for (let k = 0; k + 1 < P.length; k++) {
        const p = P[k], q = P[k + 1];
        if (p[0] !== q[0]) continue;
        if (Math.abs(p[0] - x) < PARALLEL_MIN - 1e-6 &&
            Math.min(p[1], q[1]) < yhi && Math.max(p[1], q[1]) > ylo) { log.push(`PARFIX COLBLOCK edge${t} x${p[0].toFixed(1)} vs ${x.toFixed(1)}`); return 2; }
      }
    }
    return 0;
  };
  const rowBlock = (y: number, xlo: number, xhi: number, self: number, segA: Pt, segB: Pt): 0 | 1 | 2 => {
    for (const [, b] of boxes) {
      const r = inflate(b, STANDOFF);
      if (y > r.y0 && y < r.y1 && xhi > r.x0 && xlo < r.x1) {
        if (onBoxEdge(segA, b) || onBoxEdge(segB, b)) continue;
        return 1;
      }
    }
    for (let t = 0; t < polys.length; t++) {
      if (t === self) continue;
      const P = polys[t];
      for (let k = 0; k + 1 < P.length; k++) {
        const p = P[k], q = P[k + 1];
        if (p[1] !== q[1]) continue;
        if (Math.abs(p[1] - y) < PARALLEL_MIN - 1e-6 &&
            Math.min(p[0], q[0]) < xhi && Math.max(p[0], q[0]) > xlo) return 2;
      }
    }
    return 0;
  };
  // Nearest other edge's vertical run lying strictly in direction `dir` from x
  // and overlapping [ylo,yhi] — the blocker the slide jumps past. null if none.
  const nearestEdgeVertical = (x: number, ylo: number, yhi: number, self: number, dir: number): number | null => {
    let best: number | null = null;
    for (let t = 0; t < polys.length; t++) {
      if (t === self) continue;
      const P = polys[t];
      for (let k = 0; k + 1 < P.length; k++) {
        const p = P[k], q = P[k + 1];
        if (p[0] !== q[0]) continue;
        if (Math.min(p[1], q[1]) >= yhi || Math.max(p[1], q[1]) <= ylo) continue;
        const vx = p[0];
        const ahead = dir === 1 ? vx > x + 1e-6 : vx < x - 1e-6;
        if (!ahead) continue;
        if (best === null || (dir === 1 ? vx < best : vx > best)) best = vx;
      }
    }
    return best;
  };
  // Horizontal twin of nearestEdgeVertical.
  const nearestEdgeHorizontal = (y: number, xlo: number, xhi: number, self: number, dir: number): number | null => {
    let best: number | null = null;
    for (let t = 0; t < polys.length; t++) {
      if (t === self) continue;
      const P = polys[t];
      for (let k = 0; k + 1 < P.length; k++) {
        const p = P[k], q = P[k + 1];
        if (p[1] !== q[1]) continue;
        if (Math.min(p[0], q[0]) >= xhi || Math.max(p[0], q[0]) <= xlo) continue;
        const hy = p[1];
        const ahead = dir === 1 ? hy > y + 1e-6 : hy < y - 1e-6;
        if (!ahead) continue;
        if (best === null || (dir === 1 ? hy < best : hy > best)) best = hy;
      }
    }
    return best;
  };
  // Full parallel-clearance check for one edge: no segment of `e` may run
  // within PARALLEL_MIN of any other edge's segment over an overlapping span.
  // Used to gate a partner move, which drags adjacent horizontal runs along
  // with a vertical nudge (colBlock only validates the moved lane itself).
  const edgeParClear = (e: number): boolean => {
    const P = polys[e];
    for (let k = 0; k + 1 < P.length; k++) {
      const p = P[k], q = P[k + 1];
      for (let t = 0; t < polys.length; t++) {
        if (t === e) continue;
        const Q = polys[t];
        for (let m = 0; m + 1 < Q.length; m++) {
          const r = Q[m], s = Q[m + 1];
          if (p[0] === q[0] && r[0] === s[0]) {
            // vertical vs vertical: overlap along y, orientation-normalised
            const lo = Math.min(p[1], q[1]), hi = Math.max(p[1], q[1]);
            const lo2 = Math.min(r[1], s[1]), hi2 = Math.max(r[1], s[1]);
            if (Math.min(hi, hi2) - Math.max(lo, lo2) > 0 &&
                Math.abs(p[0] - r[0]) < PARALLEL_MIN - 1e-6) return false;
          } else if (p[1] === q[1] && r[1] === s[1]) {
            // horizontal vs horizontal: overlap along x, orientation-normalised
            const lo = Math.min(p[0], q[0]), hi = Math.max(p[0], q[0]);
            const lo2 = Math.min(r[0], s[0]), hi2 = Math.max(r[0], s[0]);
            if (Math.min(hi, hi2) - Math.max(lo, lo2) > 0 &&
                Math.abs(p[1] - r[1]) < PARALLEL_MIN - 1e-6) return false;
          }
        }
      }
    }
    return true;
  };
  const SLIDE_STEPS = 8;          // max monotonic jumps past blockers
  const SLIDE_REACH = 4 * PARALLEL_MIN; // max displacement from the slide origin
  // Slide from `start` in direction `d`, jumping past each blocking edge run,
  // until the lane is clear. Returns the landed coordinate, or null when a
  // non-attached box blocks it (colBlock/rowBlock 1) or the slide is exhausted.
  // Only edge runs (code 2) are jumped; boxes are hard and reject.
  const slideCol = (start: number, ylo: number, yhi: number, self: number, segA: Pt, segB: Pt, d: number): number | null => {
    let x = start;
    let blocked = colBlock(x, ylo, yhi, self, segA, segB);
    let steps = 0;
    while (blocked === 2 && steps < SLIDE_STEPS && Math.abs(x - start) <= SLIDE_REACH) {
      const blk = nearestEdgeVertical(x, ylo, yhi, self, d);
      if (blk === null) break;
      x = blk + d * PARALLEL_MIN;
      blocked = colBlock(x, ylo, yhi, self, segA, segB);
      steps++;
    }
    return blocked === 0 ? x : null;
  };
  const slideRow = (start: number, xlo: number, xhi: number, self: number, segA: Pt, segB: Pt, d: number): number | null => {
    let y = start;
    let blocked = rowBlock(y, xlo, xhi, self, segA, segB);
    let steps = 0;
    while (blocked === 2 && steps < SLIDE_STEPS && Math.abs(y - start) <= SLIDE_REACH) {
      const blk = nearestEdgeHorizontal(y, xlo, xhi, self, d);
      if (blk === null) break;
      y = blk + d * PARALLEL_MIN;
      blocked = rowBlock(y, xlo, xhi, self, segA, segB);
      steps++;
    }
    return blocked === 0 ? y : null;
  };
  for (let pass = 0; pass < passes; pass++) {
    let improved = false;
    for (let i = 0; i < polys.length; i++) {
      for (let j = i + 1; j < polys.length; j++) {
        if (!polys[i].length || !polys[j].length) continue;
        for (let ai = 0; ai < polys[i].length - 1 && !improved; ai++) {
          const a = polys[i][ai], b = polys[i][ai + 1];
          for (let bi = 0; bi < polys[j].length - 1; bi++) {
            const c = polys[j][bi], d = polys[j][bi + 1];
            // A segment that touches a polyline endpoint is an anchor run: sliding
            // it drags the endpoint off its box edge (the fan anchor) and detaches
            // the connector — big.mermaid i11's last segment slid 154.6px and left
            // the endpoint 72px past the box corner. Only interior segments of a
            // multi-segment polyline may slide; otherwise move the partner. A
            // 2-point polyline is a single straight run with no interior, so it
            // keeps the legacy slide-both-endpoints behaviour.
            const iFixed = polys[i].length >= 3 && (ai === 0 || ai === polys[i].length - 2);
            const jFixed = polys[j].length >= 3 && (bi === 0 || bi === polys[j].length - 2);
            if (a[0] === b[0] && c[0] === d[0]) {
              const dist = Math.abs(a[0] - c[0]);
              // Overlap along y is orientation-agnostic: use each segment's true
              // span so right-to-left / bottom-to-top runs are not skipped (a
              // collinear pair stored back-to-front would otherwise compute a
              // negative overlap and slip past the floor — plans/027).
              const ov = Math.min(Math.max(a[1], b[1]), Math.max(c[1], d[1])) - Math.max(Math.min(a[1], b[1]), Math.min(c[1], d[1]));
              if (ov <= 0 || dist >= PARALLEL_MIN - 1e-6) continue;
              const dir = a[0] >= c[0] ? 1 : -1;
              const seed = a[0] + dir * (PARALLEL_MIN - dist + 0.01);
              const ylo = Math.min(a[1], b[1]), yhi = Math.max(a[1], b[1]);
              const oldx = a[0];
              // Seed nudge in `dir`; when another edge's parallel run traps the
              // lane, slide monotonically past it. If that direction is capped
              // by a box, retry from the current position in the mirror
              // direction (which also increases the partner distance).
              let x = iFixed ? null : slideCol(seed, ylo, yhi, i, a, b, dir);
              if (x === null && !iFixed) x = slideCol(a[0], ylo, yhi, i, a, b, -dir);
              if (x !== null) {
                polys[i][ai][0] = x; polys[i][ai + 1][0] = x;
                log.push(`PARFIX ${x === seed ? "NUDGE" : "SLIDE"} p${pass} i${i} seg${ai} x ${oldx.toFixed(2)}->${x.toFixed(2)} (was ${dist.toFixed(2)} from j${j})`);
                improved = true;
              } else if (!jFixed) {
                // i's slide is capped (box, reach) or its segment is an anchor
                // run; move the partner j's segment instead — the pair is
                // symmetric, so a clear lane on j's side resolves the same
                // violation.
                const yloj = Math.min(c[1], d[1]), yhiJ = Math.max(c[1], d[1]);
                const dirj = c[0] >= a[0] ? 1 : -1;
                const seedj = c[0] + dirj * (PARALLEL_MIN - dist + 0.01);
                let xj = slideCol(seedj, yloj, yhiJ, j, c, d, dirj);
                if (xj === null) xj = slideCol(c[0], yloj, yhiJ, j, c, d, -dirj);
                if (xj !== null) {
                  const oldcj = c[0], oldcj2 = d[0];
                  polys[j][bi][0] = xj; polys[j][bi + 1][0] = xj;
                  if (edgeParClear(j)) {
                    log.push(`PARFIX ${xj === seedj ? "NUDGE" : "SLIDE"}-J p${pass} j${j} seg${bi} x ${oldcj.toFixed(2)}->${xj.toFixed(2)} (was ${dist.toFixed(2)} from i${i})`);
                    improved = true;
                  } else { polys[j][bi][0] = oldcj; polys[j][bi + 1][0] = oldcj2; }
                }
              }
            } else if (a[1] === b[1] && c[1] === d[1]) {
              const dist = Math.abs(a[1] - c[1]);
              // Overlap along x is orientation-agnostic: use each segment's true
              // span so right-to-left / bottom-to-top runs are not skipped (a
              // collinear pair stored back-to-front would otherwise compute a
              // negative overlap and slip past the floor — plans/027).
              const ov = Math.min(Math.max(a[0], b[0]), Math.max(c[0], d[0])) - Math.max(Math.min(a[0], b[0]), Math.min(c[0], d[0]));
              if (ov <= 0 || dist >= PARALLEL_MIN - 1e-6) continue;
              const dir = a[1] >= c[1] ? 1 : -1;
              const seed = a[1] + dir * (PARALLEL_MIN - dist + 0.01);
              const xlo = Math.min(a[0], b[0]), xhi = Math.max(a[0], b[0]);
              const oldy = a[1];
              let y = iFixed ? null : slideRow(seed, xlo, xhi, i, a, b, dir);
              if (y === null && !iFixed) y = slideRow(a[1], xlo, xhi, i, a, b, -dir);
              if (y !== null) {
                polys[i][ai][1] = y; polys[i][ai + 1][1] = y;
                log.push(`PARFIX ${y === seed ? "NUDGE" : "SLIDE"} p${pass} i${i} seg${ai} y ${oldy.toFixed(2)}->${y.toFixed(2)} (was ${dist.toFixed(2)} from j${j})`);
                improved = true;
              } else if (!jFixed) {
                // i's slide is capped (box, reach) or its segment is an anchor
                // run; move the partner j's segment instead — the pair is
                // symmetric, so a clear lane on j's side resolves the same
                // violation.
                const xloj = Math.min(c[0], d[0]), xhiJ = Math.max(c[0], d[0]);
                const dirj = c[1] >= a[1] ? 1 : -1;
                const seedj = c[1] + dirj * (PARALLEL_MIN - dist + 0.01);
                let yj = slideRow(seedj, xloj, xhiJ, j, c, d, dirj);
                if (yj === null) yj = slideRow(c[1], xloj, xhiJ, j, c, d, -dirj);
                if (yj !== null) {
                  const oldcj = c[1], oldcj2 = d[1];
                  polys[j][bi][1] = yj; polys[j][bi + 1][1] = yj;
                  if (edgeParClear(j)) {
                    log.push(`PARFIX ${yj === seedj ? "NUDGE" : "SLIDE"}-J p${pass} j${j} seg${bi} y ${oldcj.toFixed(2)}->${yj.toFixed(2)} (was ${dist.toFixed(2)} from i${i})`);
                    improved = true;
                  } else { polys[j][bi][1] = oldcj; polys[j][bi + 1][1] = oldcj2; }
                }
              }
            }
          }
        }
      }
    }
    if (!improved) break;
  }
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

  // plans/023: huge diagrams get reduced router-sweep pass counts (see
  // BIG_REL_COUNT) so the O(E³) sweep total stays near the 10s target.
  const big = rels.length > BIG_REL_COUNT;
  // plans/024: huge diagrams run every router sweep exactly once. Each sweep
  // re-routes all E edges, so the total is O(E³); one pass keeps a 90-edge
  // diagram near the 10s target while small fixtures keep their full counts.
  const refinePasses = big ? 1 : REFINE_PASSES;
  const ripupPasses = big ? 1 : SIDE_RIPUP_PASSES;
  const xminPasses = big ? 1 : XMIN_PASSES;
  const parFixPasses = big ? 1 : 6;

  // Pass 1: decide each endpoint's side from the ER rank layout.
  const sides: ({ side: Side; cross: number } | null)[][] = [];
  for (let i = 0; i < rels.length; i++) {
    const ba = boxes.get(rels[i].ids[0]), bb = boxes.get(rels[i].ids[1]);
    if (!ba || !bb) { sides.push([null, null]); continue; }
    sides.push([attachSide(ba, bb), attachSide(bb, ba)]);
  }

  // Pass 1b: rearrange attachment sides to minimise crossed connectors
  // (plans/017) before any fan-out or routing consumes them.
  const arranged = rearrangeSides(boxes, rels, sides, big ? 2 : ARRANGE_PASSES);

  // Pass 2/3: group endpoints by (entity, side) and fan each group out along its
  // side, ordered by cross coordinate. Shared with the attachment search's proxy
  // (fanOffsets) so the search scores the exact geometry the router will use.
  // `let` because the real-router-guided side rip-up below re-derives it after
  // each candidate side flip (routeOne reads it from this closure).
  let offs = fanOffsets(boxes, rels, arranged); // `${rel}|${end}` -> offset along side

  // Route every relationship into a polyline: a perpendicular stub off each
  // attached edge (guaranteed standoff), then an obstacle-aware A* corridor
  // between the stub tips (plans/007). Falls back to the blind elbow when A*
  // finds no path, so a degenerate layout still emits a line.
  // Per-edge router. `obstacles` are the other edges' current polylines; when
  // empty this is the initial pass, when supplied it is a rip-up & reroute
  // candidate (plans/009). Returns the full polyline including both stubs.
  const routeOne = (i: number, obstacles: Pt[][], extra: Rect[] = []): Pt[] => {
    const [sa, sb] = arranged[i];
    if (!sa || !sb) return [];
    const ba = boxes.get(rels[i].ids[0])!, bb = boxes.get(rels[i].ids[1])!;
    const s = sidePoint(ba, sa.side, offs.get(`${i}|0`)!);
    const e = sidePoint(bb, sb.side, offs.get(`${i}|1`)!);
    const vertical = !sameRank(ba, bb);

    // Obstacles: every box inflated by STANDOFF, except the two boxes this
    // connector attaches to, inflated by only ENDPOINT_CLEAR (the line lands on
    // their border, so it must be allowed to touch them). `extra` adds hard
    // rects (used by the parallel-floor post-pass to keep a clear lane around a
    // partner edge's segments).
    const rects: Rect[] = [...extra];
    for (const [key, b] of boxes) {
      rects.push(inflate(b, key === rels[i].ids[0] || key === rels[i].ids[1] ? ENDPOINT_CLEAR : STANDOFF));
    }

    // Perpendicular stubs: the line leaves each box perpendicular to its edge and
    // stands off by `stub`. The gap*0.5 clamp keeps stubs from overshooting in a
    // narrow rank gap; the MIN_STUB floor guarantees the first (rounded) corner
    // lands clear of the 12px marker zone even when the boxes nearly touch and
    // gap*0.5 would collapse the stub (plans/010).
    const gap = vertical ? Math.abs(e[1] - s[1]) : Math.abs(e[0] - s[0]);
    const stub = Math.max(MIN_STUB, Math.min(END_STUB, gap * 0.5));
    const na = sideNormal(sa.side), nb = sideNormal(sb.side);
    const s2: Pt = [s[0] + na[0] * stub, s[1] + na[1] * stub];
    const e2: Pt = [e[0] + nb[0] * stub, e[1] + nb[1] * stub];

    // Keep-out disks just clear of the crow's-foot marker zone (geom-check flags
    // corners within 12px of an endpoint), not the full stub, so the router keeps
    // freedom near the attachment without letting an elbow land in the marker.
    const ko = Math.min(stub, KEEP_OUT);
    // plans/032: diagram-scale greedy router (weighted heuristic + tighter
    // expansion cap) for huge diagrams; small fixtures keep the admissible one.
    const mid = astarRoute(s2, e2, rects, obstacles, [
      { c: s, r: ko },
      { c: e, r: ko },
    ], big);
    return mid
      ? simplifyPoly([s, s2, ...mid.slice(1, -1), e2, e])
      : routeEdges(s, e, vertical);
  };

  const polys: Pt[][] = rels.map((_, i) => routeOne(i, []));

  // Rip-up & reroute: repeatedly re-route each edge against the others, keeping
  // only improvements, to remove endpoint piercings and collinear overlaps.
  refineRoutes(polys, routeOne, refinePasses);

  // Real-router-guided side rip-up (plans/020): rearrangeSides locks the sides
  // with a blind elbow proxy, which can converge to an assignment the real A*
  // router renders worse (e.g. delta->epsilon kept a bottom exit
  // that crossed delta->iota instead of its crossing-free left
  // exit, complaint 1). Re-try each endpoint's side against the REAL router and
  // the re-derived fan offsets, keeping a flip only when the real `routeCost`
  // drops. Each pass accepts only strict improvements, so it is monotone and
  // converges; a final refineRoutes lets the neighbours settle against the
  // chosen sides.
  const ALL_SIDES: Side[] = ["top", "bottom", "left", "right"];
  const ripLog: string[] = [];
  // Debug probe (plans/027): set globalThis.__ER_RIPUP_DEBUG__ to log every
  // candidate's cost, not just accepted flips.
  const ripDbg = !!(globalThis as { __ER_RIPUP_DEBUG__?: boolean }).__ER_RIPUP_DEBUG__;
  for (let pass = 0; pass < ripupPasses; pass++) {
    let improved = false;
    for (let i = 0; i < polys.length; i++) {
      // Direction of this link for the side preferences (plans/027 target,
      // plans/029 vertical source/target).
      const ba = boxes.get(rels[i].ids[0]), bb = boxes.get(rels[i].ids[1]);
      const fromLeft = !!ba && !!bb && ba.cx <= bb.cx;
      const fromAbove = !!ba && !!bb && ba.cy < bb.cy;
      for (let end = 0; end < 2; end++) {
        const cur = arranged[i][end];
        if (!cur) continue;
        // Target endpoint (end 1) carries the target-side preference; a source
        // above its target (plans/029) carries the vertical source preference
        // (bottom, left, right, top). Any other source keeps its rank side and
        // pays nothing.
        const prefOf = (side: Side) =>
          end === 1
            ? SIDE_PREF_PEN * targetSideRank(side, fromLeft, fromAbove)
            : end === 0 && fromAbove
              ? SIDE_PREF_PEN * sourceSideRank(side, true)
              : 0;
        // plans/032 R3: at diagram scale the rip-up only tries the top-3 ranked
        // sides (<=2 alternatives) for an end that carries a preference, and
        // skips a preference-free source end entirely (its flips are
        // preference-neutral and rarely win). Small fixtures keep all four.
        const prefOrder =
          end === 1
            ? targetSideOrder(fromLeft, fromAbove)
            : fromAbove
              ? sourceSideOrder(true)
              : null;
        if (big && end === 0 && !prefOrder) continue;
        const altSides = big && prefOrder ? prefOrder.slice(0, 3) : ALL_SIDES;
        const obs = polys.filter((_, j) => j !== i && _.length);
        const curCost = routeCost(polys[i], obs);
        let bestSide = cur.side;
        let bestCost = curCost + prefOf(cur.side);
        if (ripDbg) {
          const cp = routeCostParts(polys[i], obs);
          ripLog.push(`RIPUP TRY i${i} e${end} ${rels[i].ids.join(">")} cur=${cur.side} curCost=${curCost.toFixed(1)} pref=${prefOf(cur.side).toFixed(0)} fromLeft=${fromLeft} len=${cp.len.toFixed(0)} bends=${cp.bends} cross=${cp.cross} endOn=${cp.endOn} ov=${cp.overlap.toFixed(0)} par=${cp.par.toFixed(0)} poly=${polys[i].map((p) => `(${p[0].toFixed(0)},${p[1].toFixed(0)})`).join("")}`);
        }
        for (const alt of altSides) {
          if (alt === cur.side) continue;
          arranged[i][end] = { side: alt, cross: cur.cross };
          offs = fanOffsets(boxes, rels, arranged);
          const cand = routeOne(i, obs);
          if (!cand.length) continue;
          const c = routeCost(cand, obs) + prefOf(alt);
          if (ripDbg) {
            const pp = routeCostParts(cand, obs);
            ripLog.push(`RIPUP ALT i${i} e${end} ${cur.side}->${alt} cost=${routeCost(cand, obs).toFixed(1)} adj=${c.toFixed(1)} pts=${cand.length} len=${pp.len.toFixed(0)} bends=${pp.bends} cross=${pp.cross} endOn=${pp.endOn} ov=${pp.overlap.toFixed(0)} par=${pp.par.toFixed(0)} poly=${cand.map((p) => `(${p[0].toFixed(0)},${p[1].toFixed(0)})`).join("")}`);
          }
          if (c < bestCost - 1e-6) { bestCost = c; bestSide = alt; }
        }
        arranged[i][end] = { side: bestSide, cross: cur.cross };
        offs = fanOffsets(boxes, rels, arranged);
        if (bestSide !== cur.side) {
          const cand = routeOne(i, obs);
          if (cand.length &&
              routeCost(cand, obs) + prefOf(bestSide) < curCost + prefOf(cur.side) - 1e-6) {
            polys[i] = cand;
            improved = true;
            ripLog.push(`RIPUP ACCEPT p${pass} i${i} e${end} ${cur.side}->${bestSide} ${curCost.toFixed(1)}->${bestCost.toFixed(1)}`);
          }
        }
      }
    }
    if (!improved) break;
  }
  refineRoutes(polys, routeOne, refinePasses);

  // Crossing-minimisation rip-up (plans/020): `routeCost` weights length and
  // bends above crossings, so the rip-up above can reject a side flip that
  // removes one crossing but adds length even when the crossing count drops
  // (e.g. delta->iota kept a bottom exit crossing
  // delta->epsilon because its crossing-free left exit was
  // longer). This pass therefore flips an endpoint's side only when the REAL
  // crossing count strictly decreases, ties broken by `routeCost`, re-routing
  // with the real A* router against the other edges' current polylines. A
  // target-end flip AWAY from its preferred side must additionally keep the
  // penalty-adjusted cost from rising (plans/027 side bug: huge-sample i29
  // flipped Person_PersonPhone's target top→bottom to save one crossing at
  // +2414 raw cost because the preference only broke equal-crossing ties).
  const xminSweep = (passes: number = XMIN_PASSES): void => {
    for (let pass = 0; pass < passes; pass++) {
      let improved = false;
      for (let i = 0; i < polys.length; i++) {
        if (!polys[i].length) continue;
        // Direction of this link for the side preferences (plans/027 target,
        // plans/029 vertical source/target).
        const ba = boxes.get(rels[i].ids[0]), bb = boxes.get(rels[i].ids[1]);
        const fromLeft = !!ba && !!bb && ba.cx <= bb.cx;
        const fromAbove = !!ba && !!bb && ba.cy < bb.cy;
        for (let end = 0; end < 2; end++) {
          const cur = arranged[i][end];
          if (!cur) continue;
          // The target endpoint (end 1) carries the target-side preference: it
          // breaks ties between equal-crossing candidates AND gates flips away
          // from the preferred side (see acceptance below). A source above its
          // target (plans/029) carries the vertical source preference
          // (bottom, left, right, top); any other source keeps its rank side and
          // pays nothing.
          const prefOf = (side: Side) =>
            end === 1
              ? SIDE_PREF_PEN * targetSideRank(side, fromLeft, fromAbove)
              : end === 0 && fromAbove
                ? SIDE_PREF_PEN * sourceSideRank(side, true)
                : 0;
          // plans/032 R3: same preference-ranked alternative budget as the
          // rip-up above (top-3 ranked sides; preference-free source ends skip).
          const prefOrder =
            end === 1
              ? targetSideOrder(fromLeft, fromAbove)
              : fromAbove
                ? sourceSideOrder(true)
                : null;
          if (big && end === 0 && !prefOrder) continue;
          const altSides = big && prefOrder ? prefOrder.slice(0, 3) : ALL_SIDES;
          const obs = polys.filter((_, j) => j !== i && _.length);
          const curCost = routeCost(polys[i], obs);
          const curCross = crossingsOf(polys, i);
          let bestSide = cur.side, bestCost = curCost + prefOf(cur.side), bestCross = curCross;
          for (const alt of altSides) {
            if (alt === cur.side) continue;
            arranged[i][end] = { side: alt, cross: cur.cross };
            offs = fanOffsets(boxes, rels, arranged);
            const cand = routeOne(i, obs);
            if (!cand.length) continue;
            const c = routeCost(cand, obs) + prefOf(alt);
            const saved = polys[i];
            polys[i] = cand;
            const xc = crossingsOf(polys, i);
            polys[i] = saved;
            // A flip away from its preferred side must pay for itself: the
            // penalty-adjusted cost may not rise. Without this gate a flip that
            // saves one crossing is accepted at any cost, which overrode the
            // preference (huge-sample i29: top→bottom, cross 3→2, cost +2414;
            // and i4's source bottom→top flip, cross 2→0 at +2524.8). The rank
            // covers the target end (plans/027) and, on vertical links, the
            // source end (plans/029); a preference-free end never gates.
            const rankOf = (side: Side) =>
              end === 1
                ? targetSideRank(side, fromLeft, fromAbove)
                : end === 0 && fromAbove
                  ? sourceSideRank(side, true)
                  : -1;
            const worse = rankOf(alt) > rankOf(cur.side);
            if (xminAccepts(worse, xc, bestCross, c, bestCost)) {
              bestCross = xc; bestCost = c; bestSide = alt;
            }
          }
          arranged[i][end] = { side: bestSide, cross: cur.cross };
          offs = fanOffsets(boxes, rels, arranged);
          if (bestSide !== cur.side) {
            const cand = routeOne(i, obs);
            if (cand.length) {
              polys[i] = cand;
              improved = true;
              ripLog.push(`XMIN ACCEPT p${pass} i${i} e${end} ${cur.side}->${bestSide} cross ${curCross}->${bestCross} cost ${curCost.toFixed(1)}->${routeCost(cand, obs).toFixed(1)}`);
            }
          }
        }
      }
      if (!improved) break;
    }
  };
  xminSweep(xminPasses);
  refineRoutes(polys, routeOne, refinePasses);
  // plans/032 R4: the second xmin sweep is small-fixture only; at diagram scale
  // the first sweep plus the settle refine is the budget.
  if (!big) xminSweep(xminPasses);

  // Fan anchor resync (plans/027): the rip-up and xminSweep passes re-derive
  // `offs` for ALL edges after every candidate flip but re-route only the
  // flipped edge, so a non-flipped edge can keep a polyline whose endpoint is
  // a stale fan anchor from an older offset (huge-sample i65 ended 192.4px off
  // its box46 anchor, collapsing the _65/_66 parallel pair to 0.00px). After
  // the last sweep, re-route any edge whose endpoint no longer sits on its
  // current fan anchor; accept when crossings do not increase and the cost does
  // not blow up (25% + 50px slack — the re-route is a correctness fix, not an
  // optimisation, so it only needs to avoid regressing geometry).
  for (let i = 0; i < polys.length; i++) {
    if (!polys[i].length) continue;
    const sa = arranged[i][0], sb = arranged[i][1];
    if (!sa || !sb) continue;
    const ba = boxes.get(rels[i].ids[0]), bb = boxes.get(rels[i].ids[1]);
    if (!ba || !bb) continue;
    const anchorA = sidePoint(ba, sa.side, offs.get(`${i}|0`)!);
    const anchorB = sidePoint(bb, sb.side, offs.get(`${i}|1`)!);
    const first = polys[i][0], last = polys[i][polys[i].length - 1];
    const drift = Math.max(
      Math.hypot(first[0] - anchorA[0], first[1] - anchorA[1]),
      Math.hypot(last[0] - anchorB[0], last[1] - anchorB[1]),
    );
    if (drift <= GRID_EPS) continue;
    const obs = polys.filter((_, j) => j !== i && _.length);
    const curCost = routeCost(polys[i], obs);
    const curCross = crossingsOf(polys, i);
    const cand = routeOne(i, obs);
    if (!cand.length) continue;
    const saved = polys[i];
    polys[i] = cand;
    const xc = crossingsOf(polys, i);
    polys[i] = saved;
    const c = routeCost(cand, obs);
    if (xc <= curCross && c <= curCost * 1.25 + 50) {
      polys[i] = cand;
      ripLog.push(`RESYNC i${i} ${rels[i].ids.join(">")} drift ${drift.toFixed(1)}px cross ${curCross}->${xc} cost ${curCost.toFixed(1)}->${c.toFixed(1)}`);
    }
  }

  // Parallel-floor post-pass (plans/020): `parallelPen` is distance-dominated,
  // so a router-chosen elbow that lands a few px short of PARALLEL_MIN (e.g. a
  // 56.49px run beside a partner's vertical) costs little and survives the
  // rip-up/XMIN sweeps, which only flip attachment sides. This pass targets the
  // violation directly: for each pair whose segments run parallel closer than
  // PARALLEL_MIN, re-route one edge with the partner's polyline inflated to hard
  // rects of width PARALLEL_MIN, so the grid gains lanes exactly at the floor and
  // the elbow lands on (or beyond) it. Accept only when the violation shrinks,
  // crossings do not rise, and the cost stays near the old one.
  nudgeParallel(polys, boxes, ripLog, parFixPasses);
  // Debug probe (plans/027): dump the final side/offset/endpoint state so a
  // same-side fan convergence (two targets landing on one point) can be traced.
  if (!!(globalThis as { __ER_SIDES_DEBUG__?: boolean }).__ER_SIDES_DEBUG__) {
    const fan = new Map<string, number[]>();
    for (let i = 0; i < rels.length; i++) {
      const sa = arranged[i][0], sb = arranged[i][1];
      if (!sb) continue;
      const key = `${rels[i].ids[1]}|${sb.side}`;
      let arr = fan.get(key);
      if (!arr) { arr = []; fan.set(key, arr); }
      arr.push(i);
      const p = polys[i];
      const end = p.length ? p[p.length - 1] : [NaN, NaN];
      ripLog.push(`SIDES i${i} ${rels[i].ids.join(">")} src=${sa ? sa.side : "-"} tgt=${sb.side} offA=${offs.get(`${i}|0`)?.toFixed(1)} offB=${offs.get(`${i}|1`)?.toFixed(1)} end=(${end[0].toFixed(1)},${end[1].toFixed(1)})`);
    }
    for (const [key, members] of fan)
      if (members.length > 1) ripLog.push(`FAN ${key} -> [${members.join(",")}]`);
  }
  // Final parallel-floor report: worst remaining sub-floor run across all pairs.
  let worstPar = Infinity, worstPair = "";
  for (let j = 1; j < polys.length; j++)
    for (let i = 0; i < j; i++) {
      if (!polys[i].length || !polys[j].length) continue;
      const w = worstParallelGap(polys[i], polys[j]);
      if (w < worstPar) { worstPar = w; worstPair = `i${i} j${j}`; }
    }
  ripLog.push(`PARFIX DONE worst ${worstPar === Infinity ? "none" : `${worstPar.toFixed(2)} (${worstPair})`}`);
  (globalThis as { __RIPUP_LOG__?: string[] }).__RIPUP_LOG__ = ripLog;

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

/// x-extent [minX, maxX] of a path `d` string. Walks every command (absolute
/// and relative M/L/H/V/C/S/Q/T/A/Z) and includes control points, so the result
/// is a conservative bound on the glyph's horizontal reach. Used to anchor
/// crow's-foot markers entirely outside their line endpoint (see scaleMarkers).
function pathXExtent(d: string): [number, number] {
  let minX = Infinity, maxX = -Infinity;
  let x = 0, y = 0;
  const add = (v: number) => {
    if (!Number.isFinite(v)) return;
    if (v < minX) minX = v;
    if (v > maxX) maxX = v;
  };
  const re = /([MmLlHhVvCcSsQqTtAaZz])([^MmLlHhVvCcSsQqTtAaZz]*)/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(d)) !== null) {
    const cmd = m[1];
    const nums = (m[2].match(/-?\d*\.?\d+(?:e-?\d+)?/g) || []).map(parseFloat);
    let j = 0;
    const n = () => nums[j++];
    switch (cmd) {
      case 'M': while (j < nums.length) { x = n(); y = n(); add(x); } break;
      case 'm': while (j < nums.length) { x += n(); y += n(); add(x); } break;
      case 'L': while (j < nums.length) { x = n(); y = n(); add(x); } break;
      case 'l': while (j < nums.length) { x += n(); y += n(); add(x); } break;
      case 'H': while (j < nums.length) { x = n(); add(x); } break;
      case 'h': while (j < nums.length) { x += n(); add(x); } break;
      case 'V': while (j < nums.length) { y = n(); } break;
      case 'v': while (j < nums.length) { y += n(); } break;
      case 'C': while (j < nums.length) { const a = n(); n(); const c = n(); n(); const e = n(), g = n(); add(a); add(c); add(e); x = e; y = g; } break;
      case 'c': while (j < nums.length) { const a = x + n(); n(); const c = x + n(); n(); const e = x + n(), g = y + n(); add(a); add(c); add(e); x = e; y = g; } break;
      case 'S': while (j < nums.length) { const a = n(); n(); const c = n(), dd = n(); add(a); add(c); x = c; y = dd; } break;
      case 's': while (j < nums.length) { const a = x + n(); n(); const c = x + n(), dd = y + n(); add(a); add(c); x = c; y = dd; } break;
      case 'Q': while (j < nums.length) { const a = n(); n(); const c = n(), dd = n(); add(a); add(c); x = c; y = dd; } break;
      case 'q': while (j < nums.length) { const a = x + n(); n(); const c = x + n(), dd = y + n(); add(a); add(c); x = c; y = dd; } break;
      case 'T': while (j < nums.length) { x = n(); y = n(); add(x); } break;
      case 't': while (j < nums.length) { x += n(); y += n(); add(x); } break;
      case 'A': while (j < nums.length) { n(); n(); n(); n(); n(); const c = n(), dd = n(); add(c); x = c; y = dd; } break;
      case 'a': while (j < nums.length) { n(); n(); n(); n(); n(); const c = x + n(), dd = y + n(); add(c); x = c; y = dd; } break;
      default: break; // Z/z: nothing to measure.
    }
  }
  return [minX, maxX];
}

/// Horizontal extent [minX, maxX] of all geometry inside a marker's children.
/// Covers <path d>, <circle cx r>, <ellipse cx rx>, <line x1 x2> and <rect x>.
function markerGlyphExtent(inner: string): [number, number] {
  let minX = Infinity, maxX = -Infinity;
  const add = (v: number) => {
    if (!Number.isFinite(v)) return;
    if (v < minX) minX = v;
    if (v > maxX) maxX = v;
  };
  for (const m of inner.matchAll(/<circle\b[^>]*\bcx="(-?[\d.]+)"[^>]*\br="(-?[\d.]+)"/g)) {
    const cx = parseFloat(m[1]), r = parseFloat(m[2]); add(cx - r); add(cx + r);
  }
  for (const m of inner.matchAll(/<ellipse\b[^>]*\bcx="(-?[\d.]+)"[^>]*\brx="(-?[\d.]+)"/g)) {
    const cx = parseFloat(m[1]), rx = parseFloat(m[2]); add(cx - rx); add(cx + rx);
  }
  for (const m of inner.matchAll(/<line\b[^>]*\bx1="(-?[\d.]+)"/g)) add(parseFloat(m[1]));
  for (const m of inner.matchAll(/<line\b[^>]*\bx2="(-?[\d.]+)"/g)) add(parseFloat(m[2]));
  for (const m of inner.matchAll(/<rect\b[^>]*\bx="(-?[\d.]+)"/g)) add(parseFloat(m[1]));
  for (const m of inner.matchAll(/<path\b[^>]*\bd="([^"]*)"/g)) {
    const [a, b] = pathXExtent(m[1]); add(a); add(b);
  }
  return [minX, maxX];
}

/// Swap the horizontal position of the attribute `type` and `keys` columns inside
/// one entity node group so the key column (PK/FK/UK) renders first. mermaid lays
/// attributes out as `type | name | keys | comment`; the requirement is `keys |
/// name | type | comment`. The two x values are constant per entity across rows
/// and the set of x positions is preserved, so the column regions (defined by the
/// vertical `divider` lines) and the box geometry are untouched — only the text
/// labels move between the existing regions. No-op when either column is absent
/// or its x is not constant.
function swapTypeKeysInEntity(inner: string): string {
  const typeX = [...inner.matchAll(/class="label attribute-type" transform="translate\(([-\d.]+),/g)].map((m) => m[1]);
  const keysX = [...inner.matchAll(/class="label attribute-keys" transform="translate\(([-\d.]+),/g)].map((m) => m[1]);
  if (!typeX.length || !keysX.length) return inner;
  if (new Set(typeX).size !== 1 || new Set(keysX).size !== 1) return inner;
  const t = typeX[0], k = keysX[0];
  if (t === k) return inner;
  let out = inner.replace(
    /(class="label attribute-type" transform="translate\()[-\d.]+/g,
    `$1${k}`,
  );
  out = out.replace(
    /(class="label attribute-keys" transform="translate\()[-\d.]+/g,
    `$1${t}`,
  );
  return out;
}

/// Apply `swapTypeKeysInEntity` to every entity node group in the SVG. Entity
/// groups are matched by their `…-entity-…` id; the matching `</g>` is found by
/// counting nested `<g>`/`</g>` so the (heavily nested) group is captured whole.
function reorderAttributeColumns(svg: string): string {
  const edits: Array<[number, number, string]> = [];
  const startRe = /<g\b[^>]*class="node[^"]*"[^>]*id="[^"]*-entity-[^"]*"[^>]*>/g;
  let m: RegExpExecArray | null;
  while ((m = startRe.exec(svg)) !== null) {
    const start = m.index;
    let depth = 0, end = start;
    const tagRe = /<g\b|<\/g>/g;
    tagRe.lastIndex = start;
    let t: RegExpExecArray | null;
    while ((t = tagRe.exec(svg)) !== null) {
      if (t[0] === '<g') depth++;
      else { depth--; if (depth === 0) { end = t.index + t[0].length; break; } }
    }
    const inner = svg.slice(start, end);
    const swapped = swapTypeKeysInEntity(inner);
    if (swapped !== inner) edits.push([start, end, swapped]);
  }
  edits.sort((a, b) => b[0] - a[0]);
  let out = svg;
  for (const [s, e, txt] of edits) out = out.slice(0, s) + txt + out.slice(e);
  return out;
}

/// Redraw mermaid's crow's-foot "many" markers as compact three-prong tridents:
/// zeroOrMore (`--o{`) keeps an opaque white circle at the hub; oneOrMore
/// (`--|{`) is the same trident WITHOUT the circle (plans/014, 021). Fixes two
/// defects in the native glyphs:
///   1. Shape — mermaid's zeroOrMore is a lens/eye plus a DETACHED circle, and
///      oneOrMore is a bar plus a lens, not the trident the reference renders.
///      Replaced with three prongs fanning from a hub toward the entity.
///   2. Anchoring — the native glyphs are 45–57 units wide with refX at the
///      glyph tip, so the body trails ~36px back along the line and a short
///      final stub never reaches it; the line runs under the glyph. The redrawn
///      glyph is 23 units and refX sits at the trident TIP, so the whole glyph
///      trails BEHIND the endpoint: the line ends at the box and the glyph sits
///      on the line, prongs beyond it. The three prongs are 10 units long (2x
///      the initial 5) so the crow's foot reads clearly at render size.
/// The zeroOrMore circle is filled white (ER_CSS `.marker.zeroOrMore circle`) so
/// it occludes the line instead of letting it show through. scaleMarkers skips
/// these markers (id ends in zeroOrMore/oneOrMore End/Start) so its generic
/// rescale/re-anchor does not clobber this geometry.
function redrawTridentMarkers(svg: string): string {
  return svg.replace(
    /<marker\b([^>]*)>[\s\S]*?<\/marker>/g,
    (full, attrs: string) => {
      const idm = /id="([^"]*)"/.exec(attrs);
      const id = idm ? idm[1] : '';
      const isZeroEnd = /zeroOrMoreEnd$/.test(id);
      const isZeroStart = /zeroOrMoreStart$/.test(id);
      const isOneEnd = /oneOrMoreEnd$/.test(id);
      const isOneStart = /oneOrMoreStart$/.test(id);
      if (!isZeroEnd && !isZeroStart && !isOneEnd && !isOneStart) return full;
      const cls = /class="([^"]*)"/.exec(attrs);
      const clsAttr = cls ? ` class="${cls[1]}"` : '';
      // End: trident tip at the endpoint (refX=23), glyph trails back along the
      // line; prongs fan from the hub (x=13) to the tip (x=23) — 10 units
      // (2x the original 5). Start: mirrored (refX=0, prongs fan from x=10
      // back to x=0). zeroOrMore (`--o{`) keeps its white-filled circle;
      // oneOrMore (`--|{`) is the same trident WITHOUT the circle.
      const isEnd = isZeroEnd || isOneEnd;
      const withCircle = isZeroEnd || isZeroStart;
      const refX = isEnd ? 23 : 0;
      const circleCx = isEnd ? 7 : 16;
      const hubX = isEnd ? 13 : 10;
      const tipX = isEnd ? 23 : 0;
      const d = `M${hubX},9 L${tipX},9 M${hubX},9 L${tipX},4 M${hubX},9 L${tipX},14`;
      const circle = withCircle
        ? `<circle cx="${circleCx}" cy="9" r="6" fill="#ffffff"></circle>`
        : '';
      return (
        `<marker id="${id}"${clsAttr} refX="${refX}" refY="9" markerWidth="23" markerHeight="18" ` +
        `viewBox="0 0 23 18" orient="auto" markerUnits="userSpaceOnUse">` +
        circle +
        `<path d="${d}" fill="none"></path>` +
        `</marker>`
      );
    },
  );
}

/// Shrink mermaid's crow's-foot markers to a fixed, reference-like size (see
/// MARKER_SCALE) and re-anchor each glyph so it sits entirely outside its line
/// endpoint. Each marker gains a viewBox equal to its nominal markerWidth/Height
/// (so its glyph content keeps fitting) and switches to `userSpaceOnUse`; the
/// nominal size is then multiplied by MARKER_SCALE. refX is rewritten from the
/// glyph's horizontal extent (End → maxX, Start → minX) so the glyph's tip/near
/// edge lands on the anchor instead of straddling it.
function scaleMarkers(svg: string): string {
  return svg.replace(/<marker\b([^>]*)>([\s\S]*?)<\/marker>/g, (full, attrs: string, inner: string) => {
    // zeroOrMore/oneOrMore markers are redrawn by redrawTridentMarkers with
    // their own compact trident geometry and anchoring; leave them untouched.
    const idm0 = /id="([^"]*)"/.exec(attrs);
    if (idm0 && /(zeroOrMore|oneOrMore)(End|Start)$/.test(idm0[1])) return full;
    const w = /markerWidth="([\d.]+)"/.exec(attrs);
    const h = /markerHeight="([\d.]+)"/.exec(attrs);
    if (!w || !h) return full;
    const mw = parseFloat(w[1]), mh = parseFloat(h[1]);
    if (!(mw > 0) || !(mh > 0)) return full;
    let out = `<marker${attrs}>`;
    if (!/\bviewBox=/.test(out)) out = out.replace(/>/, ` viewBox="0 0 ${mw} ${mh}">`);
    out = out.replace(/markerWidth="[\d.]+"/, `markerWidth="${f(mw * MARKER_SCALE)}"`);
    out = out.replace(/markerHeight="[\d.]+"/, `markerHeight="${f(mh * MARKER_SCALE)}"`);
    if (/\bmarkerUnits=/.test(out)) {
      out = out.replace(/markerUnits="[^"]*"/, 'markerUnits="userSpaceOnUse"');
    } else {
      out = out.replace(/>/, ' markerUnits="userSpaceOnUse">');
    }
    // Anchor the glyph entirely OUTSIDE the line endpoint. mermaid's default
    // refX lets the glyph straddle the anchor, so once edges are lifted above
    // nodes (liftEdgesAboveNodes) the overhanging part renders on top of the
    // entity box. For an End marker the glyph's far (max-x) edge is its tip, so
    // refX = maxX puts the tip on the anchor and the body trails back along the
    // line; for a Start marker refX = minX puts the near edge on the anchor and
    // the body runs forward. This matches the reference render, whose head paths
    // are origin-anchored with the body at x <= 0.
    const idm = /id="([^"]*)"/.exec(attrs);
    const id = idm ? idm[1] : '';
    const isEnd = /End$/.test(id);
    const isStart = /Start$/.test(id);
    if (isEnd || isStart) {
      const [minX, maxX] = markerGlyphExtent(inner);
      const refX = isEnd ? maxX : minX;
      if (Number.isFinite(refX)) {
        if (/\brefX=/.test(out)) out = out.replace(/refX="[-\d.]+"/, `refX="${f(refX)}"`);
        else out = out.replace(/>/, ` refX="${f(refX)}">`);
      }
    }
    return out + inner + '</marker>';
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

/// Strip per-attribute notes (the trailing `"..."` comment mermaid renders
/// inside an entity box) from the SOURCE before it reaches mermaid.
///
/// Intent: notes are documentation, not part of the schema picture, and they
/// widen every attribute row they attach to. Removing them up front keeps the
/// rendered boxes tight and free of note text. Only lines inside an entity
/// block that look like attributes (`type name ...`) are touched, so
/// relationship labels (`: "has"`) and `%%` comments are left alone.
export function stripErNotes(source: string): string {
  const lines = source.split("\n");
  let inBlock = false;
  return lines
    .map((line) => {
      if (/^\s*[A-Za-z_][\w]*\s*\{\s*$/.test(line)) { inBlock = true; return line; }
      if (/^\s*\}\s*$/.test(line)) { inBlock = false; return line; }
      if (!inBlock) return line;
      // Attribute line: `type name [keys] "note"`. Require a type+name prefix so
      // a fully-quoted attribute name (no note) is never stripped.
      if (!/^\s*[A-Za-z_]\w*(\([^)]*\))?\s+[A-Za-z_]\w*/.test(line)) return line;
      return line.replace(/^(.*?\S)\s+"[^"]*"\s*$/, "$1");
    })
    .join("\n");
}

/// Apply all ER shape fixes to a rendered mermaid SVG string.
///
/// No-op for non-ER diagrams (anything whose root lacks the `erDiagram` class),
/// so flowchart/sequence/etc. `.outer-path` nodes are never touched.
/// Per-pass timing for the pipeline (plans/022 perf work). Appends to the same
/// __RIPUP_LOG__ array the headless harness dumps into its DOM, so a render's
/// wall time can be attributed to individual passes without a profiler. Also
/// mirrors the last completed pass into document.title, which survives even a
/// partial/crashed --dump-dom capture, so a hang can be localised to a pass.
function passLog(name: string, ms: number): void {
  const g = globalThis as {
    __RIPUP_LOG__?: string[];
    __ER_PASS_HOOK__?: (name: string) => void;
  };
  (g.__RIPUP_LOG__ ??= []).push(`pass ${name}: ${ms.toFixed(1)}ms`);
  if (typeof document !== "undefined") document.title = `pass:${name}`;
  // plans/022: when running inside the ER worker (no document), relay each
  // completed pass to the host so the app/harness keep live progress.
  g.__ER_PASS_HOOK__?.(name);
}

/// Run `fn` and record its wall time under `name`.
function timed<T>(name: string, fn: () => T): T {
  const t0 = performance.now();
  const out = fn();
  passLog(name, performance.now() - t0);
  return out;
}

export function applyErShapeFixes(svg: string): string {
  if (!/\berDiagram\b/.test(svg)) return svg;
  const t0 = performance.now();
  ASTAR_CALLS = 0; ASTAR_POPS = 0; ASTAR_CELLS = 0; ASTAR_SEGT = 0;
  // Pure label permutation (PK column first); geometry-independent, so it runs
  // before any box/edge pass.
  let out = timed("reorderAttributeColumns", () => reorderAttributeColumns(svg));
  // Remove the empty comment-column labels before sizing boxes, so the content
  // extent (and thus the box width) reflects only keys|name|type.
  out = timed("dropEmptyCommentLabels", () => dropEmptyCommentLabels(out));
  out = timed("fixEntityBoxes", () => fixEntityBoxes(out));
  // Shrink the over-wide keys column to its content and restore its text margin
  // (plans/015). Runs after fixEntityBoxes (clean dividers) and before
  // alignEntities, which re-snaps the centre shift the narrower boxes cause.
  out = timed("optimizeKeysColumn", () => optimizeKeysColumn(out));
  // Snap near-aligned centres onto shared columns/rows (plans/010), then let
  // separateBoxes re-open any gap the snapping closed.
  out = timed("alignEntities", () => alignEntities(out));
  out = timed("separateBoxes", () => separateBoxes(out));
  // Move entities to open connector corridors (plans/007 revision), re-settling
  // box-box overlaps between sweeps because a nudge can create one. Stops as
  // soon as a sweep moves nothing.
  out = timed("corridorLoop", () => {
    for (let p = 0; p < CORRIDOR_PASSES; p++) {
      const next = clearCorridors(out);
      const settled = next === out;
      out = separateBoxes(next);
      if (settled) break;
    }
    return out;
  });
  // Group entities by vertical level and align their bottom/top sides to the
  // Miro reference layout (plans/019). Runs after the corridor loop so the boxes
  // are final, and before routing so the connectors (and the plan-017 side
  // search) see the grouped layout.
  out = timed("groupEntities", () => groupEntities(out));
  out = timed("routeRelationships", () => routeRelationships(out));
  ((globalThis as { __RIPUP_LOG__?: string[] }).__RIPUP_LOG__ ??= [])
    .push(`ASTAR calls=${ASTAR_CALLS} pops=${ASTAR_POPS} cells=${ASTAR_CELLS} segt=${ASTAR_SEGT}`);
  out = timed("repositionEdgeLabels", () => repositionEdgeLabels(out));
  // Redraw --o{ / --|{ as tip-anchored tridents (o{ keeps its opaque circle,
  // |{ has none) BEFORE scaleMarkers, which skips these markers (plans/014, 021).
  out = timed("redrawTridentMarkers", () => redrawTridentMarkers(out));
  out = timed("scaleMarkers", () => scaleMarkers(out));
  out = timed("liftEdgesAboveNodes", () => liftEdgesAboveNodes(out));
  out = timed("normalizeViewBox", () => normalizeViewBox(out));
  passLog("TOTAL", performance.now() - t0);
  return out;
}