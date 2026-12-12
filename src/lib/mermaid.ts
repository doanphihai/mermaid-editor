/// Mermaid rendering helpers.
import mermaid from "mermaid";

let initialized = false;

function init() {
  if (initialized) return;
  mermaid.initialize({
    startOnLoad: false,
    securityLevel: "loose",
    theme: "default",
  });
  initialized = true;
}

let counter = 0;

/// Render `source` into `el`. Returns null on success, or the error message.
///
/// Perf intent: each render gets a fresh id so mermaid never reuses stale
/// DOM; errors are captured rather than thrown so the preview pane survives
/// invalid intermediate states while typing.
export async function renderMermaid(
  source: string,
  el: HTMLElement
): Promise<string | null> {
  init();
  if (!source.trim()) {
    el.innerHTML = "";
    return null;
  }
  try {
    const id = `mmd-${++counter}`;
    const { svg } = await mermaid.render(id, source);
    el.innerHTML = svg;
    return null;
  } catch (e) {
    return e instanceof Error ? e.message : String(e);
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