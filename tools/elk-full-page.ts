// Full-pipeline ELK harness (plans/008): renders notes/big-er.mermaid through
// the REAL renderMermaid path — ELK layout + the complete er-shapes
// post-processing — so the headless DOM dump shows exactly what the app
// produces. The raw-ELK prototype lives in elk-page.ts.
import { renderMermaid } from "../src/lib/mermaid";
import src from "../notes/big-er.mermaid";

const el = document.getElementById("out") as HTMLElement;
// Wait for the web font (linked in elk-full-page.html) so mermaid's text
// measurement matches the live app, which has the font loaded at startup.
Promise.all([
  document.fonts.load('14px "JetBrains Mono"'),
  document.fonts.load('500 14px "JetBrains Mono"'),
  document.fonts.load('700 14px "JetBrains Mono"'),
]).catch(() => undefined).then(() => renderMermaid(src, el))
  .then((err) => {
    const log = (globalThis as { __RIPUP_LOG__?: string[] }).__RIPUP_LOG__ || [];
    const pre = document.createElement("pre");
    pre.id = "ripup-log";
    pre.textContent = log.join("\n");
    document.body.appendChild(pre);
    document.title = err ? "err" : "done";
  })
  .catch(() => {
    document.title = "err";
  });