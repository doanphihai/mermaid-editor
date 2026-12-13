/// ER rendering theme.
///
/// The reference renders in `screenshots/Rendering/` are pure grayscale on
/// white. Every colour below was sampled from those PNGs (see
/// `plans/002-er-rendering.md`):
///
///   - entity box fill            #FFFFFF  (white)
///   - entity box border / text   #1A1A1A  (26,26,26)
///   - relationship line/marker   #333333  (51,51,51) core, #5F5F5F AA
///   - relationship label bg      #FFFFFF  (white)
///
/// mermaid drives ER styling from generic theme variables (`.entityBox` uses
/// `mainBkg`/`nodeBorder`, `.relationshipLine`/`.marker` use `lineColor`,
/// labels use `textColor`/`edgeLabelBackground`), so setting these variables
/// is what makes ER match. `ER_CSS` carries the structural overrides that
/// theme variables cannot express (removing mermaid's default horizontal
/// attribute-row separators, which the reference does not have).
import type { MermaidThemeVariables } from "./mermaid-types";

/// themeVariables applied to every mermaid render so all diagram types stay
/// in the same grayscale language as the ER reference.
export const ER_THEME_VARIABLES: MermaidThemeVariables = {
  // Render all diagram text in JetBrains Mono (bundled via @fontsource in main.tsx).
  fontFamily: '"JetBrains Mono", monospace',
  background: "#ffffff",
  mainBkg: "#ffffff",
  nodeBorder: "#1a1a1a",
  textColor: "#1a1a1a",
  lineColor: "#333333",
  tertiaryColor: "#ffffff",
  edgeLabelBackground: "#ffffff",
  erEdgeLabelBackground: "#ffffff",
  primaryColor: "#ffffff",
  primaryBorderColor: "#1a1a1a",
  primaryTextColor: "#1a1a1a",
  secondaryColor: "#ffffff",
  tertiaryColorBorder: "#1a1a1a",
};

/// Structural CSS overrides scoped to ER diagrams.
///
/// mermaid's ER renderer draws each attribute row as a stroked rectangle
/// (`.row-rect-odd` / `.row-rect-even`, all four sides). The top/bottom edges
/// of consecutive rows produce the horizontal row separators. The reference
/// renders have NO horizontal row separators, but DO keep the header rule and
/// the vertical column separators (those live in `.divider` groups, and the
/// box outline itself is drawn by `.outer-path`). So we hide only the row
/// rectangles and leave `.divider` + `.outer-path` untouched.
///
/// Selectors are scoped to `.erDiagram` (the class mermaid puts on the ER svg
/// root) so they never touch other diagram types.
///
/// The stroke-width rules need `!important`: mermaid scopes its own rules with
/// the per-diagram id (`#mmd-1 .relationshipLine { stroke-width:1px }`,
/// `#mmd-1 .marker { stroke-width:1 }`), whose id specificity (1,1,0) beats any
/// static `.erDiagram …` selector, and the id changes per render so it can't be
/// matched. `!important` wins regardless.
///
/// The marker rules match the reference's `<use>` LineHead glyphs, which are
/// stroked `#333333` at width 2 with round caps/joins (see
/// `notes/big-er-rendered.svg`). mermaid's `<marker>` glyphs live inside
/// `svg.erDiagram > defs`, so the `.erDiagram` scope reaches them; stroke-width
/// and caps inherit from the `.marker` element down to its inner path.
export const ER_CSS = `
.erDiagram .row-rect-odd,
.erDiagram .row-rect-even { display: none; }
.erDiagram .relationshipLine { stroke-width: 2px !important; }
.erDiagram .marker { stroke-width: 2 !important; }
.erDiagram .marker path { stroke-linecap: round; stroke-linejoin: round; }
/* mermaid's global ".marker{fill:none!important}" makes every marker hollow, so
   the zeroOrMore circle would let the connector line show through it. Fill the
   circle opaque white so the line visibly ENDS at the circle (plans/014). The
   trident prongs are strokes and stay unfilled via the .marker rule above. */
.erDiagram .marker.zeroOrMore circle { fill: #ffffff !important; }
`;