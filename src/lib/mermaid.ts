/// Mermaid rendering helpers.
import mermaid from "mermaid";
import elkLayouts from "@mermaid-js/layout-elk";
import { ER_THEME_VARIABLES, ER_CSS } from "./er-theme";
import { applyErShapeFixes, stripErNotes } from "./er-shapes";
import { log, describeSource } from "./logger";

// The ER post-processing pipeline is pure string-in/string-out, so it runs in a
// Web Worker off the main thread (plans/022): a huge diagram can take seconds to
// process, and doing that inline froze the editor and preview panes. mermaid.render
// stays on the main thread (it measures text via the DOM); only the returned SVG is
// handed to the worker.
let worker: Worker | null = null;
let workerBroken = false;
let workerSeq = 0;
const workerPending = new Map<number, { res: (s: string) => void; rej: (e: Error) => void }>();

/// Append the worker's per-pass log into the page's __RIPUP_LOG__ so the
/// headless harness (which dumps that array into its DOM) keeps its
/// instrumentation even though the passes ran off-thread.
function mergeWorkerLog(log: string[] | undefined): void {
  if (!log) return;
  const g = globalThis as { __RIPUP_LOG__?: string[] };
  (g.__RIPUP_LOG__ ??= []).push(...log);
}

function fixInWorker(svg: string): Promise<string> {
  // If the worker script could not load (e.g. the headless esbuild harness,
  // where esbuild does not split out worker chunks and the raw .ts URL fails
  // to parse), fail fast so renderMermaid falls back to inline processing.
  if (workerBroken) return Promise.reject(new Error("worker unavailable"));
  if (!worker) {
    // Classic worker (not module): bundlers inline all imports into the
    // worker file, and classic workers load from file:// where module workers
    // are blocked by CORS. If the script fails to load (e.g. the headless
    // esbuild harness, which does not split worker chunks), onerror fires and
    // renderMermaid falls back to inline processing.
    worker = new Worker(new URL("./er-worker.ts", import.meta.url));
    worker.onmessage = (e: MessageEvent<{
      id: number; svg?: string; error?: string; log?: string[]; progress?: string;
    }>) => {
      const d = e.data;
      // Live progress relay: mirrors what passLog does on the main thread, so
      // the CDP probe (and the app) can see which pass is running.
      if (d.progress !== undefined) {
        document.title = `pass:${d.progress}`;
        return;
      }
      const p = workerPending.get(d.id);
      if (!p) return;
      workerPending.delete(d.id);
      mergeWorkerLog(d.log);
      if (d.error) p.rej(new Error(d.error));
      else p.res(d.svg!);
    };
    worker.onerror = (e) => {
      for (const [, p] of workerPending) p.rej(new Error(e.message));
      workerPending.clear();
      worker = null;
      workerBroken = true;
    };
  }
  const id = ++workerSeq;
  return new Promise((res, rej) => {
    workerPending.set(id, { res, rej });
    worker!.postMessage({ id, svg });
  });
}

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
    // diagram types. Runs in a worker so the main thread stays responsive; if
    // the worker is unavailable (e.g. a locked-down CSP) fall back to inline.
    let fixed: string;
    // Perf-probe escape hatch (headless harness sets ?nofix): skip the ER
    // post-processing to time mermaid.render + ELK layout on its own.
    if ((globalThis as { __ER_NO_FIX__?: boolean }).__ER_NO_FIX__) {
      el.innerHTML = svg;
      log(`render: ok id=${id} svgLen=${svg.length} (nofix)`);
      return null;
    }
    try {
      fixed = await fixInWorker(svg);
    } catch {
      log(`render: worker failed id=${id}, falling back to inline`);
      fixed = applyErShapeFixes(svg);
    }
    if (isCurrent && !isCurrent()) {
      log(`render: superseded id=${id}, DOM write skipped`);
      return null;
    }
    el.innerHTML = fixed;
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