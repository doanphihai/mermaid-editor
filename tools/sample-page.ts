// One-off harness: renders samples/sample.mermaid (which uses ||--|{ oneOrMore)
// through the REAL renderMermaid path so the headless DOM dump shows the
// actual marker markup the app produces (plans/021 verification).
import { renderMermaid } from "../src/lib/mermaid";
import src from "../samples/sample.mermaid";

const el = document.getElementById("out") as HTMLElement;
Promise.all([
  document.fonts.load('14px "JetBrains Mono"'),
  document.fonts.load('500 14px "JetBrains Mono"'),
  document.fonts.load('700 14px "JetBrains Mono"'),
]).catch(() => undefined).then(() => renderMermaid(src, el))
  .then(() => { document.title = "done"; })
  .catch(() => { document.title = "err"; });