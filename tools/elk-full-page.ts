// Full-pipeline ELK harness (plans/008): renders samples/huge-sample.mermaid
// through the REAL renderMermaid path — ELK layout + the complete er-shapes
// post-processing — so the headless DOM dump shows exactly what the app
// produces. The raw-ELK prototype lives in elk-page.ts. (Was big-er.mermaid;
// replaced by huge-sample.mermaid in commit 185ad9b.)
import { renderMermaid } from "../src/lib/mermaid";
import src from "../samples/huge-sample.mermaid";

const el = document.getElementById("out") as HTMLElement;
// ?nofix skips the ER post-processing so the harness can time mermaid.render +
// ELK layout alone (perf split probe).
if (location.search.includes("nofix")) {
  (globalThis as { __ER_NO_FIX__?: boolean }).__ER_NO_FIX__ = true;
}
// ?sidesdbg dumps the final side/offset/endpoint state (plans/027 fan probe).
if (location.search.includes("sidesdbg")) {
  (globalThis as { __ER_SIDES_DEBUG__?: boolean }).__ER_SIDES_DEBUG__ = true;
}
// ?ripdbg logs every side-rip-up candidate's cost breakdown (plans/027 probe).
if (location.search.includes("ripdbg")) {
  (globalThis as { __ER_RIPUP_DEBUG__?: boolean }).__ER_RIPUP_DEBUG__ = true;
}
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
  .catch((e) => {
    // Surface the failure in the DOM (not just the title) so a crashed or
    // throwing render is diagnosable from the --dump-dom capture.
    const pre = document.createElement("pre");
    pre.id = "ripup-error";
    pre.textContent = String((e && (e as Error).stack) || e);
    document.body.appendChild(pre);
    document.title = "err";
  });