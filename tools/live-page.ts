// Headless live-render harness: renders notes/big-er.mermaid through the app's
// real render path (renderMermaid → stripErNotes → applyErShapeFixes) into a
// DOM node, so headless Edge --dump-dom captures the SVG with real getBBox
// geometry (same code path as the running app).
import src from "../notes/big-er.mermaid";
import { renderMermaid } from "../src/lib/mermaid";

const el = document.getElementById("out") as HTMLElement;
renderMermaid(src, el).then(() => {
  document.title = "done";
});