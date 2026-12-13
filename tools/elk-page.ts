// ELK prototype harness: renders notes/huge-sample.mermaid with the ELK layout
// engine (layout: elk) and NO er-shapes post-processing, so we can judge ELK's
// native layout quality against the current dagre render. Registration of the
// ELK layout loader happens before the first render.
import mermaid from "mermaid";
import elkLayouts from "@mermaid-js/layout-elk";
import src from "../notes/huge-sample.mermaid";
import { stripErNotes } from "../src/lib/er-shapes";
import { ER_THEME_VARIABLES } from "../src/lib/er-theme";

mermaid.registerLayoutLoaders(elkLayouts);

mermaid.initialize({
  startOnLoad: false,
  securityLevel: "loose",
  theme: "default",
  themeVariables: ER_THEME_VARIABLES,
  layout: "elk",
});

const el = document.getElementById("out") as HTMLElement;
const renderSource = stripErNotes(src);
mermaid
  .render("elk-proto", renderSource)
  .then(({ svg }) => {
    el.innerHTML = svg;
    document.title = "done";
  })
  .catch((e) => {
    el.textContent = "ERR: " + (e instanceof Error ? e.message : String(e));
    document.title = "done";
  });