# Rendering Rules

Every rule the app enforces when it draws a diagram, listed by priority.
Higher priority = more fundamental; a lower-priority rule never overrides a
higher one. Each rule states *what* the app does and *why* (the constant, the
value, and the plan that fixed it).

Scope: these are the rules for **ER diagrams**, which are the reference target
(`screenshots/Rendering/`, `notes/ER-Render1/`). Non-ER diagram types get the
same theme and font but skip the ER post-processing pipeline.

The whole ER pipeline lives in `src/lib/er-shapes.ts` (`applyErShapeFixes`), a
pure string-in / string-out transform with no imports, so it is unit-testable
and reused by the headless harness `tools/elk-full-page.ts`.

---

## Priority 0 — Foundational contract

These define the overall look. Everything else refines them.

### R0.1 Grayscale palette
Every diagram renders in pure grayscale on white, sampled from the reference
PNGs. Set once as mermaid `themeVariables` (`ER_THEME_VARIABLES`,
`src/lib/er-theme.ts`):
- box fill `#ffffff`, box border / text `#1a1a1a`
- relationship line / marker `#333333` (core), `#5f5f5f` (AA)
- label background `#ffffff`

mermaid drives ER styling from generic variables (`.entityBox` uses
`mainBkg`/`nodeBorder`, `.relationshipLine`/`.marker` use `lineColor`, labels
use `textColor`/`edgeLabelBackground`), so setting the variables is what makes
ER match.

### R0.2 JetBrains Mono text
All diagram text renders in **JetBrains Mono** (bundled via `@fontsource` in
`src/main.tsx`). Set in both `fontFamily` and `themeVariables.fontFamily`
(`'"JetBrains Mono", monospace'`). Both must be set: mermaid reads the font from
either place and a reset wipes one. The headless harness loads the same font and
awaits `document.fonts.load` before rendering so its text metrics match the live
app (plans/012, 013).

### R0.3 ELK layered layout for ER
ER diagrams use ELK's `elk.layered` layout engine (fewer crossings, shorter
edges, no edge-through-box routing); all other diagram types keep the dagre
default. The layout engine is a global mermaid config option, so it is
re-selected per render (`mermaid.initialize(mermaidConfig(isEr ? "elk" :
"dagre"))`). Every `initialize` call carries the *complete* config because
mermaid resets to defaults on each call (plans/008).

### R0.4 Per-attribute notes are stripped at source
ER attribute lines carry a trailing `"note"` string. The reference renders no
per-attribute notes, so `stripErNotes(source)` removes them **before** mermaid
sees the source (wired into `renderMermaid` for ER and into the harness). This
keeps boxes tight instead of wide-with-comment-column (plans/002).

### R0.5 Entity boxes are content-sized
mermaid's layout leaves ~100px of slack on each side of the attribute columns;
the reference hugs its content with ~10px. `fixEntityBoxes` sizes every box to
the real label extent plus `ENTITY_PAD = 8`, floored at
`MIN_ENTITY_WIDTH × MIN_ENTITY_HEIGHT = 207 × 92` (the reference box size at
1.5× DPR). Boxes are compact, content-sized footprints, not mermaid's padded
ones (plans/003).

### R0.6 PK column first
`reorderAttributeColumns` permutes the attribute columns so the keys column
(PK/FK) is the **first** column, then `optimizeKeysColumn` shrinks that
over-wide column to the keys text width plus `KEYS_MARGIN = 12.5` on each side
and re-centres the title on the shrunk box. Column regions always fit their
content after reordering (plans/015).

---

## Priority 1 — Spacing & separation

How far apart things sit. These are the user-called-out reference distances.

### R1.1 Minimum entity gaps
After the post-layout separation pass, two entity boxes keep at least
`GAP_Y = 121` px vertical and `GAP_X = 216` px horizontal separation. dagre/ELK
place boxes from *estimated* sizes and `fixEntityBoxes` can grow them, so this
pass nudges them apart along the axis of least penetration until the axis-specific
gap is met. The targets are the reference's own separations (plans/010).

### R1.2 Minimum parallel separation
Any pair of axis-aligned connector segments on the same axis whose projections
overlap must sit at least `PARALLEL_MIN = 60` px apart, so short parallel runs
never read as a single thick line. The user set this floor at 60px (plans/011).

### R1.3 Connector standoff from non-attached boxes
A connector's corridor stays at least `STANDOFF = 28` px from every entity box it
does **not** attach to, so lines never skim or cross a box. The two boxes a
connector *does* attach to are expanded by only `ENDPOINT_CLEAR = 2` px, because
the line must land on their border. Raised 16 → 28 so no connector "hugs" a box
side it does not connect to (plans/007, 013).

### R1.4 Bounded entity nudges
`clearCorridors` opens connector corridors by **moving** entities, but each box
may displace at most `MAX_NUDGE = 96` px per axis — "entities nudge, they never
migrate." A box that hits its cap is left alone and its residual violation is
left to the router. The A* router is the fallback when nudging is exhausted
(plans/007).

### R1.5 Soft edge clearance band
A step whose midpoint falls inside the `EDGE_CLEAR = 12` px band around another
already-routed edge pays `NEAR_PEN = 0.15` per px, so routes keep a visible gap
from neighbouring lines without ever being forced to block (plans/009, 010).

---

## Priority 2 — Connector shape

How connectors are drawn. Orthogonal, rounded, with jumps at crossings.

### R2.1 Rounded corners and elbows
Entity boxes and relationship-line elbows use `CORNER_RADIUS = 8` (the Miro
reference uses rx=8 rects and radius-8 quadratic elbows). Elbows are
orthogonal (axis-aligned), never diagonal (plans/003).

### R2.2 Hop arcs at crossings
Where two connectors cross, the over-passing line is drawn with a semicircular
"hop" (line jump) of `HOP_RADIUS = 8`, matching the elbow radius so a hop reads
as part of the same line language. Crossings are therefore *bridged*, not raw
overlaps (plans/006).

### R2.3 Long stubs before the first corner
The perpendicular stub a connector leaves an entity on before its first elbow is
`END_STUB = 54` px — the head/tail → first-corner distance is 3× larger than the
original 18, because the reference never places an elbow close to an endpoint.
Clamped to `gap × 0.5` at the call sites so two facing stubs never cross, with a
`MIN_STUB = 16` floor so a near-touching box pair cannot collapse the stub below
the marker zone (plans/007, 010).

### R2.4 Keep-out disks at endpoints
A keep-out disk of `KEEP_OUT = 14` px around each attachment endpoint keeps the
rounded elbow clear of the crow's-foot marker zone. The router may place elbows
anywhere between this radius and the stub tip (plans/010).

### R2.5 Fewest corners
The router adds `TURN_PENALTY = 80` per direction change so routes prefer few
elbows. Raised to 80 so corner count dominates the straight-line bias: a 6-corner
staircase loses to a 2-corner elbow once corners cost more than the detour saves
(plans/011).

### R2.6 Parallel separation is enforced after routing
`nudgeParallel` runs after routing and, for each sub-floor parallel pair, slides
the offending segment just past the floor (`PARALLEL_MIN - dist + 0.01`, away
from the partner), keeping the rest of the polyline intact. It accepts only if
the moved edge stays clear of boxes and other edges (`edgeParClear`). A
monotonic slide + mirror-direction fallback handles box-capped cases, and a
partner-edge fallback slides the *other* edge of the pair when both of edge `i`'s
slides fail. Accepted only when it strictly improves the worst gap (plans/011,
020). A segment that touches a polyline endpoint is an *anchor run* and never
slides (plans/028): for multi-segment polylines the first/last segment is pinned
(`iFixed`/`jFixed`) and the pair is resolved by moving the partner's interior
run instead, so a nudge can never drag an endpoint off its box. Two-point
polylines keep the legacy slide-both-endpoints behaviour.

---

## Priority 3 — Alignment & grouping

How entities are positioned relative to each other.

### R3.1 Align near-aligned centres
`alignEntities` single-linkage-clusters box centres within `ALIGN_TOL = 24` px on
x and y and snaps them onto a shared column/row mean, so entities that are
"almost" aligned read as aligned. `separateBoxes` then re-opens any gap the
snapping closed (plans/010).

### R3.2 Group by vertical level (Miro rule)
`groupEntities` groups entities by relatively-same vertical level and rearranges
them by their top or bottom side to minimise connector complexity. Per group,
members must be horizontally x-disjoint; the level is the mean of the members'
aligning edges clamped into a feasible interval `[lo, hi]` derived from every
x-overlapping box above/below with a `GAP_Y` margin. Empty interval or x-overlap
→ the group is skipped. Runs after the corridor loop (boxes final) and before
routing (plans/019).

---

## Priority 4 — Routing & crossings

How connector paths are chosen. Boxes are hard obstacles; edges are soft.

### R4.1 A* router with soft edge penalties
`astarRoute` routes each connector on a grid. Boxes are **hard** obstacles
(inflated rects: non-attached by `STANDOFF`, attached by `ENDPOINT_CLEAR`); other
edges are **soft** penalties. Penalty weights order the router's choices:
`CROSS_PEN = 300` (a proper crossing is worst), `END_ON_PEN = 150` (an obstacle
endpoint lying on our segment), `OVERLAP_PEN = 0.8` (collinear overlap),
`NEAR_PEN = 0.15` (proximity), `PAR_PEN = 12.0` (parallel separation). Boxes stay
hard so standoff is never traded away (plans/009).

### R4.2 Rip-up & reroute
`refineRoutes` re-routes every edge against the others over up to
`REFINE_PASSES = 6` passes, keeping an improvement only when it lowers
`routeCost`; it stops early once a pass changes nothing (plans/009).

### R4.3 Side search before routing
`rearrangeSides` is a pre-pass that coordinate-descends over each endpoint's
attachment side **before** fan-out, using a blind proxy cost
(`arrangeCost` = proxy-polyline crossings + `PAR_PEN`·parallel + length +
bends + `SIDE_FLIP_PEN = 40` per flip). The ELK rank layout is the strong prior:
a side flip is only taken when it removes enough crossings to outweigh the flip
penalty. Capped at `ARRANGE_PASSES = 6` (plans/017).

### R4.4 Real-router-guided side rip-up
After `rearrangeSides` locks the sides with its blind proxy, each endpoint's side
is re-tried against the **real** A* router and the fan offsets over
`SIDE_RIPUP_PASSES = 8` passes; a flip is kept only when the real `routeCost`
drops. This repairs proxy mispredictions (plans/020).

### R4.5 Crossing-minimisation sweep
An `XMIN` sweep (up to `XMIN_PASSES = 8`) flips an endpoint's side only when the
**real** crossing count strictly decreases (ties by `routeCost`), re-routing with
the real A* router. Run before and after a final `refineRoutes`. This drove
crossings 7 → 2 pre-font (plans/020).

### R4.6 Single-link endpoints align to the counterpart
In `fanOffsets`, a side with a single edge sets its offset to the counterpart's
cross coordinate (clamped into `[cornerFloor, sideLen − cornerFloor]`), so a lone
connector drops straight into the target instead of fanning off-centre
(plans/020).

### R4.7 Endpoint side preference (target + vertical source)
A connector's endpoints prefer attachment sides in a direction-dependent order.
The **target** endpoint always carries a preference: a left→right link prefers
top, left, right, bottom; a right→left link prefers top, right, left, bottom.
`targetSideOrder(fromLeft, fromAbove)` / `targetSideRank(side, fromLeft,
fromAbove)` encode the order; `fromLeft` is `source.cx <= target.cx`. A
**vertical** link (source above target, `fromAbove`) prefers target top, left,
right, bottom regardless of `fromLeft` (the facing side is top). The **source**
endpoint carries a preference only when it sits above its target:
`sourceSideOrder(fromAbove)` / `sourceSideRank(side, fromAbove)` give bottom,
left, right, top — the facing side first, then the flanks, then the far side
(plans/029). A source that is not above its target pays no source preference.
It is a **soft** penalty, not a hard constraint: `SIDE_PREF_PEN = 250` per
preference rank (rank 0 = most preferred, so the best side pays 0) is added to
`routeCost` in the side rip-up acceptance and as the `XMIN` tie-break, so a
genuine crossing reduction can still override it. `SIDE_PREF_PEN` is sized so a
two-rank downgrade (2·PEN = 500) outweighs the largest raw-cost advantage seen
on huge-sample (~431, edge `_4` Person_Address→Person_BusinessEntityAddress
flipping its target top→right) and a single-rank step (250) stays below
`CROSS_PEN = 300`, so one crossing can still beat one preference step. The term
is deliberately **not** in `arrangeCost` (the blind pre-pass proxy): adding it
there broke the hop test via a greedy cascade (plans/027).

---

## Priority 5 — Markers & labels

How crow's-foots and labels are drawn.

### R5.1 Proportional markers
mermaid draws crow's-foots in marker units with `markerUnits="strokeWidth"`, so a
2px line would render an 18×18 marker as 36px — far bigger than the reference's
~14px glyphs. `scaleMarkers` gives each marker a viewBox equal to its nominal
size, switches to `userSpaceOnUse`, and shrinks by `MARKER_SCALE = 0.75` so the
glyph renders at a fixed, reference-like pixel size regardless of stroke width.
refX/refY are in viewBox units, so the anchor (the line endpoint) is preserved
(plans/006).

### R5.2 Trident `--o{` and `--|{` markers
`redrawTridentMarkers` redraws both crow's-foot "many" markers as a trident with
tip-anchored geometry, the trident part twice as long as the default (prongs 10
units; end viewBox `0 0 23 18`, refX=23, hub x=13, tip x=23; start mirrored
refX=0, hub x=10):
- `--o{` (zeroOrMore) keeps the opaque white-filled circle (cx=7 r=6 on the end
  variant) so the connector line visibly ENDS at the circle (plans/014, 015).
- `--|{` (oneOrMore) gets the SAME trident geometry but WITHOUT the circle —
  a bare trident, as the reference shows (plans/021).

It runs **before** `scaleMarkers`, which skips both marker families (skip regex
`/(zeroOrMore|oneOrMore)(End|Start)$/`). `ER_CSS` fills the zeroOrMore circle
`#fff`.

### R5.3 Labels on / near the line
`repositionEdgeLabels` places relationship labels on or near their connector,
with a white background so they stay readable over lines (plans/005).

---

## Priority 6 — Finishing touches

Final clean-up so the output matches the reference exactly.

### R6.1 No horizontal row separators
mermaid's ER renderer draws each attribute row as a stroked rectangle
(`.row-rect-odd`/`.row-rect-even`), whose top/bottom edges are the horizontal row
separators. The reference has **none**. `ER_CSS` hides only the row rectangles
and leaves `.divider` (vertical column separators) + `.outer-path` (box outline)
untouched. Selectors are scoped to `.erDiagram`; stroke-width rules use
`!important` to beat mermaid's per-diagram id specificity (plans/002).

### R6.2 Vertical dividers never cross the title band
`respanDividers` pre-scans for the topmost horizontal divider (`titleY`) so
vertical dividers start at `vertTop`, below the title band. Each `<g class="divider">`
holds TWO paths (visible stroke + invisible rough.js fill at mermaid's native x);
both are rewritten so the phantom fill never shows (plans/015).

### R6.3 Edges paint above nodes
`liftEdgesAboveNodes` reorders the SVG so relationship lines and markers render
on top of entity boxes, and `normalizeViewBox` recomputes the viewBox around the
final content with `VIEWBOX_PADDING = 8` (mermaid's own padding). Boxes never
over-cover connectors (plans/005).

---

## Pipeline order

`applyErShapeFixes` runs the passes in this exact order (each is a no-op for
non-ER SVGs):

1. `reorderAttributeColumns` — PK column first (R0.6)
2. `dropEmptyCommentLabels` — remove empty comment labels before sizing
3. `fixEntityBoxes` — content-sized boxes (R0.5)
4. `optimizeKeysColumn` — shrink keys column, re-centre title (R0.6)
5. `alignEntities` — snap near-aligned centres (R3.1)
6. `separateBoxes` — re-open gaps the snapping closed (R1.1)
7. `clearCorridors` → `separateBoxes` × `CORRIDOR_PASSES = 4` — move entities to
   open corridors, re-settling overlaps (R1.4)
8. `groupEntities` — group by vertical level (R3.2)
9. `routeRelationships` — the whole routing stack (R4.1–R4.6, R2.6)
10. `repositionEdgeLabels` — labels on/near lines (R5.3)
11. `redrawTridentMarkers` — trident `--o{` + circle-less `--|{` (R5.2)
12. `scaleMarkers` — proportional markers (R5.1)
13. `liftEdgesAboveNodes` — edges above nodes (R6.3)
14. `normalizeViewBox` — final viewBox (R6.3)

Inside `routeRelationships`: `rearrangeSides` → `fanOffsets` → A* per edge →
`refineRoutes` → side rip-up → `refineRoutes` → `xminSweep` → `refineRoutes` →
`xminSweep` → fan anchor resync → `nudgeParallel` → hop recomputation. The
resync pass (plans/027) re-routes any edge whose polyline endpoint no longer
sits on its current fan anchor — the rip-up/xmin passes re-derive `offs` for
all edges but re-route only the flipped one, so non-flipped edges can keep a
stale anchor endpoint (huge-sample i65 ended 192.4px off, collapsing the
_65/_66 parallel pair to 0.00px).

`xminSweep` carries the plans/027 target-side gate. A target-end (end 1) flip
that moves AWAY from the preferred side (`worse`) is only accepted when its
penalty-adjusted cost does not rise above the current best (`xminAccepts`);
preference-neutral flips stay crossing-first. On a vertical link (source above
target) the gate also covers the **source** end (plans/029): a source-end flip
away from bottom→left→right→top is gated the same way, while a source that is
not above its target never gates (`rankOf` returns -1). Without the gate a
crossing-saving flip was taken at any cost and overrode the preference
(huge-sample i29: Person_PersonPhone top→bottom, cross 3→2, adj cost 6521 vs
bestCost 3507). The gate refuses it, so the target stays on top; the same gate
dropped the i17/i39/i52 top→left/top→bottom flips. Crossings rose 62→70 as the
honest consequence — the rejected flips had been saving crossings at large cost.

---

## Huge-diagram router budget (plans/032)

A huge diagram (rels > `BIG_REL_COUNT`) routes on ~19k-cell grids that sit
*below* `BIG_GRID_CELLS`, so the grid-size greedy flag never bound and the
router stayed admissible: ~13 A* calls per edge at ~4.6k pops each. The budget
below is gated by the diagram-scale `big` flag; small fixtures keep the
admissible router and their routes stay bit-identical.

- **Greedy heuristic at diagram scale.** `astarRoute` takes a `greedy`
  parameter; `routeOne` passes the diagram-scale `big` flag. Greedy calls use
  `HEURISTIC_WEIGHT = 2.0` even on sub-`BIG_GRID_CELLS` grids.
- **Expansion cap at diagram scale.** Greedy calls stop at
  `MAX_EXPANSIONS_BIG = 8000` pops and fall back to the caller's blind elbow.
- **Preference-ranked side alternatives.** The side rip-up and `xminSweep`
  try only the top-3 ranked sides (`targetSideOrder` / `sourceSideOrder`) for
  an end that carries a side preference; a source end with no preference (not
  above its target) is skipped at diagram scale — its flips are
  preference-neutral and rarely win.
- **Single xmin sweep at diagram scale.** `xminSweep` runs once, then one
  `refineRoutes` settle pass; the second sweep is small-fixture only.

Effect on huge-sample: A* calls 2109 → 1174, pops 9.6M → 2.1M,
`routeRelationships` 15.7 s → 4.7 s, whole post-pass 16.0 s → 5.0 s.

---

## Current measured state (huge-sample test case, post-perf)

- Scale: 68 entities / 90 relationships (`notes/huge-sample.mermaid`, 692 lines).
- Crossings: **70** true crossings, all hop-arced (skip 0) — the diagram is dense
  enough that most pairs cross once; hop arcs keep them visually clean. This is
  up from 62: the plans/027 target-side gate refuses crossing-saving target-end
  flips that move away from the preferred side at large cost (i29/i17/i39/i52),
  which had been buying crossings at the price of the side preference.
- Parallel violations: **24** runs below the 60px floor, worst gap **18.88px**
  (was 36 runs / 11.31px before the gate); corridor-locked pairs cannot be nudged
  further without cascading box/route changes. The former 0.00px degenerate pair
  (_65/_66, stale fan anchor) is fixed by the resync pass — i65 re-routed, drift
  192.4px, crossings 4→3. `par-scan` is informational (always exits 0).
- Render wall time: **~5.0s** headless for the whole post-pass, of which
  routeRelationships is ~4.7s. A* counters after the plans/032 budget:
  1174 calls / ~2.1M pops / ~22M cells / ~10.5M segment tests — deterministic
  across runs. (Before the budget: ~2100 calls / ~9.6M pops / 15.7s.)
- The app no longer freezes during the render: post-processing runs in a Web
  Worker (`src/lib/er-worker.ts`) with an inline fallback, and the toolbar shows
  a "Rendering…" badge while it runs.
- Suite: 136 tests / 11 files green; `tsc --noEmit` and `vite build` clean.