# 008 — ER layout engine: adopt ELK

## Context

The ER layout on `big` (dagre, mermaid's built-in default) was measured
objectively against a raw ELK render of the same source
(`tools/elk-fresh.svg`, harness `tools/elk-page.ts`):

| metric                  | dagre   | ELK     |
|-------------------------|---------|---------|
| edge-pair crossings     | 9       | **7**   |
| total edge length (px)  | 25716   | **19718** (−23%) |
| edges piercing boxes    | 21      | **0**   |
| bends                   | **27**  | 48      |
| canvas span             | 2685×3702 (aspect 0.73) | **1786×3862** (0.46, narrower) |

ELK wins crossings, edge length, and (decisively) never routes an edge
through an entity box; it loses only on raw bend count, which the
er-shapes pipeline absorbs anyway (rounded elbows + hop arcs are added by
`routeRelationships`, not by the engine). draw.io and mermaid v12 both use
ELK as their automatic-layout engine, so this is the industry-standard
choice.

## Decision

- Stay on mermaid **11.17.2** and use `@mermaid-js/layout-elk@0.2.3`
  (peer `mermaid ^11.0.2`; the 1.0.x line needs mermaid ^12).
- Register once: `mermaid.registerLayoutLoaders(elkLayouts)` (default
  export of the package).
- Select the engine **per render**: ER diagrams (`/\berDiagram\b/`) render
  with `layout: "elk"`; all other diagram types keep the dagre default.
  `mermaid.initialize({ layout })` is called before each `mermaid.render`
  because `layout` is a global config option, not a per-render argument.

## Pipeline compatibility (verified against `tools/elk-fresh.svg`)

The whole `er-shapes.ts` pipeline is string-in/string-out over mermaid's
SVG, and ELK's output keeps the structure it was written against:

- node groups: `<g class="node ..." id="...-entity-NAME-N" transform="translate(x, y)">`
  — `entityKey` regex `-entity-(.+)-(\d+)$` matches.
- edges: `<path class="relationshipLine" data-id="id_entity-A-0_entity-B-1_2">`
  — `parseRelIds` matches.
- `<g class="outer-path">`, `<g class="divider">`, `<g class="label attribute-*">`
  with `<foreignObject width=...>` all present — `fixEntityBoxes`,
  `separateBoxes`, `labelExtentX`, `dropEmptyCommentLabels` all work.
- Differences that needed no code change: ELK box corners are sharp `L`
  (no `Q`) — the pipeline rewrites every outer-path `d` to a rounded rect
  anyway; `translate(x, y)` uses a space after the comma — `translateOf`
  and `labelExtentX` already accept `[,\s]+` / `\s*`.
- ELK sizes columns to content already; `fixEntityBoxes` still re-fits to
  the real label extent + ENTITY_PAD and floors at MIN_ENTITY_WIDTH.

## Verification

- `tools/elk-full-page.ts` renders `big` through the **real**
  `renderMermaid` path (ELK + full er-shapes pipeline), headless Edge
  `--dump-dom`, extract SVG.
- `geom-check.mjs` (corner/endpoint/standoff), `verify-overlap.mjs`,
  `quality.mjs` (crossings/bends/length/box-hits) must be clean and at
  least as good as the dagre baseline.
- `vitest` (42 tests) and `tsc` stay green.