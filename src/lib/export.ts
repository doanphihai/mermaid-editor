/// SVG/PNG export for the editor preview (plan 030).
///
/// Kept free of mermaid imports so the pure helpers (svgSource, pngSize) are
/// unit-testable in jsdom. The orchestration entry point `exportDiagram`
/// writes through the native save dialog when running inside Tauri and falls
/// back to a browser blob download otherwise.
import { pickSaveFile } from "./filedialog";
import { saveExport } from "./tauri";

/// PNG rasterization scale. 2× keeps diagram text crisp on hi-dpi screens
/// and when the PNG is pasted into docs.
export const EXPORT_SCALE = 2;

/// Background painted under the PNG so it is opaque. Matches `--bg` in
/// styles.css; without it the PNG is transparent and looks broken on dark
/// viewers.
export const EXPORT_BG = "#FBFAF7";

/// Serialize the preview's SVG into a standalone-safe document:
/// - ensures the SVG namespace is present (mermaid usually sets it, but a
///   hand-built or stripped svg may not),
/// - adds explicit width/height from the viewBox when missing, so the file
///   renders at its natural size outside the app instead of stretching to
///   the viewport.
export function svgSource(svg: SVGSVGElement): string {
  if (!svg.getAttribute("xmlns")) {
    svg.setAttribute("xmlns", "http://www.w3.org/2000/svg");
  }
  if (!svg.getAttribute("width") || !svg.getAttribute("height")) {
    const vb = svg.viewBox?.baseVal;
    if (vb && vb.width > 0 && vb.height > 0) {
      if (!svg.getAttribute("width")) svg.setAttribute("width", String(vb.width));
      if (!svg.getAttribute("height")) svg.setAttribute("height", String(vb.height));
    }
  }
  return new XMLSerializer().serializeToString(svg);
}

/// Raster size for the PNG: viewBox first (the true diagram size), then the
/// on-screen rect, then a 1200×800 fallback — each multiplied by `scale`.
export function pngSize(
  svg: SVGSVGElement,
  scale: number
): { w: number; h: number } {
  const vb = svg.viewBox?.baseVal;
  if (vb && vb.width > 0 && vb.height > 0) {
    return { w: Math.round(vb.width * scale), h: Math.round(vb.height * scale) };
  }
  const r = svg.getBoundingClientRect();
  if (r.width > 0 && r.height > 0) {
    return { w: Math.round(r.width * scale), h: Math.round(r.height * scale) };
  }
  return { w: 1200 * scale, h: 800 * scale };
}

/// Build the SVG Blob for the preview inside `el` (throws when there is no
/// rendered svg yet).
export function svgBlob(el: HTMLElement): Blob {
  const svg = el.querySelector("svg");
  if (!svg) throw new Error("export: no rendered svg in preview");
  return new Blob([svgSource(svg)], { type: "image/svg+xml" });
}

/// Rasterize the preview's svg to a 2× opaque PNG Blob.
export async function pngBlob(el: HTMLElement): Promise<Blob> {
  const svg = el.querySelector("svg");
  if (!svg) throw new Error("export: no rendered svg in preview");
  const source = svgSource(svg);
  const { w, h } = pngSize(svg, EXPORT_SCALE);
  const img = new Image();
  // Data URL, not blob URL: in the Tauri webview (WebView2) an SVG drawn to
  // canvas from a blob: URL taints the canvas and toBlob then throws
  // SecurityError ("Tainted canvases may not be exported"). data: URLs are
  // same-origin and never taint.
  img.src = "data:image/svg+xml;charset=utf-8," + encodeURIComponent(source);
  await new Promise<void>((res, rej) => {
    img.onload = () => res();
    img.onerror = () => rej(new Error("export: svg image load failed"));
  });
  const canvas = document.createElement("canvas");
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext("2d")!;
  ctx.fillStyle = EXPORT_BG;
  ctx.fillRect(0, 0, w, h);
  // Draw at the scaled size so the whole viewBox maps onto the canvas.
  ctx.drawImage(img, 0, 0, w, h);
  return await new Promise<Blob>((res, rej) => {
    canvas.toBlob(
      (b) => (b ? res(b) : rej(new Error("export: canvas toBlob failed"))),
      "image/png"
    );
  });
}

/// Browser fallback: anchor-click download (used when not in Tauri, e.g.
/// `npm run dev` in a plain browser).
export function downloadBlob(blob: Blob, filename: string) {
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = filename;
  a.click();
  URL.revokeObjectURL(a.href);
}

/// Export the preview inside `el` as `<name>.svg` / `<name>.png`.
///
/// Inside Tauri the native save dialog picks the destination and the bytes
/// are written with the `save_export` command; in a plain browser it falls
/// back to a blob download. Throws when there is no rendered svg or the
/// rasterization fails, so the caller can log/surface it.
export async function exportDiagram(
  el: HTMLElement,
  asPng: boolean,
  name: string
): Promise<void> {
  const blob = asPng ? await pngBlob(el) : svgBlob(el);
  const ext = asPng ? "png" : "svg";
  const inTauri = typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
  if (inTauri) {
    const path = await pickSaveFile(`${name}.${ext}`, ext);
    if (path === null) return; // user cancelled
    await saveExport(path, Array.from(new Uint8Array(await blob.arrayBuffer())));
    return;
  }
  downloadBlob(blob, `${name}.${ext}`);
}