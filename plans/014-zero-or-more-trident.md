# Plan 014 — `--o{` (zeroOrMore) trident marker + opaque circle

Two defects in mermaid's native zeroOrMore (`--o{`) marker, reported by the user:

1. **Shape** — *"this connector's end `--o{` needs to be rendered like a triden
   shape but it looks nothing like that."* Mermaid's zeroOrMore is a lens/eye
   (`M21,18 Q39,0 57,18 Q39,36 21,18`) plus a **detached** circle — not the
   three-prong crow's foot the reference renders show.
2. **Anchoring at plume_site** — *"the link doesn't reach the circle `o` but go
   under it and go through triden part."* The native glyph is 57 units wide with
   `refX` at the lens tip, so its circle trails ~36px back along the line. The
   plume→plume_site edge's final straight stub is only ~9.3px (the CORNER_RADIUS=8
   Q-arc eats into it), so the marker's backward extension overshoots the line and
   the line never reaches the circle. Compounding it, mermaid's global
   `.marker{fill:none!important}` makes the circle hollow, so the line shows
   through it.

## Fix

### `redrawZeroOrMoreMarkers` (src/lib/er-shapes.ts)

Rewrites both zeroOrMore markers with a compact 18×18 trident glyph:

- **End** (`zeroOrMoreEnd`): `refX=18` (trident tip at the endpoint/box boundary),
  `refY=9`, `viewBox="0 0 18 18"`, `markerWidth/Height=18`, `markerUnits=userSpaceOnUse`.
  Circle `cx=7 cy=9 r=6 fill=#ffffff` (spans x 1..13); prongs
  `M13,9 L18,9 M13,9 L18,4 M13,9 L18,14` fan from the circle edge (x=13) to the
  tip (x=18). The whole glyph trails BEHIND the endpoint, so the line ends at the
  box and the circle sits on the line with the prongs beyond it.
- **Start** (`zeroOrMoreStart`): mirrored — `refX=0`, circle `cx=11`, prongs
  `M5,9 L0,9 M5,9 L0,4 M5,9 L0,14`.

Original `id`/`class` are preserved. Wired into `applyErShapeFixes` right before
`scaleMarkers`.

### `scaleMarkers` skip

`scaleMarkers` now returns zeroOrMore markers unchanged (id matches
`/zeroOrMore(End|Start)$/`), so its generic rescale/re-anchor does not clobber
the redraw's compact geometry and tip anchoring.

### Opaque circle (src/lib/er-theme.ts)

Added to `ER_CSS`:

```css
.erDiagram .marker.zeroOrMore circle { fill: #ffffff !important; }
```

This defeats mermaid's global `.marker{fill:none!important}` hollow rule so the
circle occludes the line instead of letting it show through. The trident prongs
are strokes and stay unfilled via the existing `.marker` rule.

## Trade-off

The plume_site final stub is ~9.3px vs the 18px marker, so the marker overshoots
the turn by ~9px and the circle slightly straddles the corner arc. Acceptable —
the line still reaches/enters the circle (opaque white disc) and the trident sits
ahead of it toward the entity.

## Verification (on the re-rendered `tools/elk-full.svg`)

- Marker defs confirmed: `zeroOrMoreEnd` refX=18, 18×18 viewBox, circle cx=7
  r=6 fill=#ffffff, trident `M13,9 L18,9 M13,9 L18,4 M13,9 L18,14`;
  `zeroOrMoreStart` refX=0, circle cx=11, trident `M5,9 L0,9 M5,9 L0,4 M5,9 L0,14`.
- plume→plume_site edge (`id_entity-plume-2_entity-plume_site-8_9`) still ends at
  (90.991, 3766.75) on plume_site's top border; marker-end=zeroOrMoreEnd.
- Geometry suite unchanged from the plan-013 baseline: `gap-all.mjs` PASS
  (216.0 / 126.3px), `geom-check.mjs` clean, `hug-scan.mjs` tightest 28px,
  `par-scan.mjs` 2 accepted residuals, `edge-pairs.mjs` only 8px hop-arc crossings.
- `vitest run`: 43/43 pass (two new tests pin the End/Start trident geometry).
- `tsc --noEmit`: clean.