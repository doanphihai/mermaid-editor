// Full-pipeline ELK harness (plans/008): renders notes/big-er.mermaid through
// the REAL renderMermaid path — ELK layout + the complete er-shapes
// post-processing — so the headless DOM dump shows exactly what the app
// produces. The raw-ELK prototype lives in elk-page.ts.
import { renderMermaid } from "../src/lib/mermaid";
import src from "../notes/big-er.mermaid";

const el = document.getElementById("out") as HTMLElement;
renderMermaid(src, el)
  .then((err) => {
    document.title = err ? "err" : "done";
  })
  .catch(() => {
    document.title = "err";
  });