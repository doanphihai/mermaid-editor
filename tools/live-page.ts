// Headless live-render harness: renders notes/huge-sample.mermaid through the app's
// real render path (renderMermaid → stripErNotes → applyErShapeFixes) into a
// DOM node, so headless Edge --dump-dom captures the SVG with real getBBox
// geometry (same code path as the running app).
import src from "../notes/huge-sample.mermaid";
import { renderMermaid } from "../src/lib/mermaid";

const el = document.getElementById("out") as HTMLElement;
renderMermaid(src, el).then(() => {
  document.title = "done";
});