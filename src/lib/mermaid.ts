/// Mermaid rendering helpers.
import mermaid from "mermaid";
import elkLayouts from "@mermaid-js/layout-elk";
import { ER_THEME_VARIABLES, ER_CSS } from "./er-theme";
import { applyErShapeFixes, stripErNotes } from "./er-shapes";
import { log, describeSource } from "./logger";

let initialized = false;

/// Full mermaid config for a given layout engine.
///
/// mermaid.initialize RESETS the site config to its defaults and merges in only
/// the options passed on THAT call — it does not keep the previous call's
/// values. So every initialize (including the per-render layout switch below)
/// must carry the complete config; a bare `{ layout }` call would otherwise
/// wipe themeVariables (grayscale palette + JetBrains Mono font) set earlier.
function mermaidConfig(layout: "elk" | "dagre") {
  return {
    startOnLoad: false,
    securityLevel: "loose" as const,
    theme: "default" as const,
    // Grayscale theme variables so every diagram type (especially ER) matches
    // the reference renders in screenshots/Rendering/. See plans/002. The
    // fontFamily puts all diagram text in JetBrains Mono (bundled via @fontsource).
    // The top-level fontFamily additionally feeds the --mermaid-font-family
    // CSS variable mermaid emits; both must be set or trebuchet leaks through.
    fontFamily: '"JetBrains Mono", monospace',
    themeVariables: ER_THEME_VARIABLES,
    layout,
  };
}

function init() {
  if (initialized) return;
  // Register the ELK layered-layout engine once (plans/008). ER diagrams opt
  // into it per render via `layout: "elk"`; other types keep the dagre default.
  mermaid.registerLayoutLoaders(elkLayouts);
  mermaid.initialize(mermaidConfig("dagre"));
  // Structural overrides mermaid can't express via themeVariables (hides the
  // default ER attribute-row separators). Injected once, scoped to .erDiagram.
  if (!document.getElementById("mermaid-er-overrides")) {
    const style = document.createElement("style");
    style.id = "mermaid-er-overrides";
    style.textContent = ER_CSS;
    document.head.appendChild(style);
  }
  initialized = true;
}

let counter = 0;

/// Render `source` into `el`. Returns null on success, or the error message.
///
/// Perf intent: each render gets a fresh id so mermaid never reuses stale
/// DOM; errors are captured rather than thrown so the preview pane survives
/// invalid intermediate states while typing.
///
/// `isCurrent` is an optional staleness guard: mermaid.render is async, so a
/// render started for an older source can finish after a newer one. When the
/// guard reports the render was superseded, the DOM write and the error are
/// skipped — otherwise a stale "Syntax error in text" would stick around after
/// the user already fixed the source.
export async function renderMermaid(
  source: string,
  el: HTMLElement,
  isCurrent?: () => boolean
): Promise<string | null> {
  init();
  if (!source.trim()) {
    el.innerHTML = "";
    log("render: empty source, preview cleared");
    return null;
  }
  log("render: start " + describeSource(source));
  // Declared outside the try so the catch branch can name the same render id.
  const id = `mmd-${++counter}`;
  const isEr = /\berDiagram\b/.test(source);
  // ER-only source pre-pass: drop per-attribute notes so boxes render tight.
  const renderSource = isEr ? stripErNotes(source) : source;
  // Layout engine is a global config option, so it is re-selected per render:
  // ER uses ELK's layered layout (plans/008 — fewer crossings, shorter edges,
  // no edge-through-box routing); other diagram types keep the dagre default.
  mermaid.initialize(mermaidConfig(isEr ? "elk" : "dagre"));
  try {
    const { svg } = await mermaid.render(id, renderSource);
    if (isCurrent && !isCurrent()) {
      log(`render: superseded id=${id}, DOM write skipped`);
      return null;
    }
    // Post-process ER diagrams to match the reference renders: rounded entity
    // corners + orthogonal relationship lines (plans/003). No-op for other
    // diagram types.
    el.innerHTML = applyErShapeFixes(svg);
    log(`render: ok id=${id} svgLen=${svg.length}`);
    return null;
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    // Trace the failure together with the exact input that produced it.
    log(`render: ERROR ${msg} :: source ${describeSource(source)}`);
    if (isCurrent && !isCurrent()) {
      log(`render: superseded error id=${id}, banner skipped`);
      return null;
    }
    return msg;
  }
}

/// Export the current preview as a PNG/SVG download.
export async function exportSvg(el: HTMLElement, asPng: boolean, name: string) {
  const svg = el.querySelector("svg");
  if (!svg) return;
  const source = new XMLSerializer().serializeToString(svg);
  if (!asPng) {
    downloadBlob(new Blob([source], { type: "image/svg+xml" }), `${name}.svg`);
    return;
  }
  const img = new Image();
  const url = URL.createObjectURL(
    new Blob([source], { type: "image/svg+xml" })
  );
  await new Promise<void>((res, rej) => {
    img.onload = () => res();
    img.onerror = () => rej(new Error("svg load failed"));
    img.src = url;
  });
  const canvas = document.createElement("canvas");
  canvas.width = img.naturalWidth || 1200;
  canvas.height = img.naturalHeight || 800;
  canvas.getContext("2d")!.drawImage(img, 0, 0);
  URL.revokeObjectURL(url);
  canvas.toBlob((blob) => {
    if (blob) downloadBlob(blob, `${name}.png`);
  }, "image/png");
}

function downloadBlob(blob: Blob, filename: string) {
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = filename;
  a.click();
  URL.revokeObjectURL(a.href);
}