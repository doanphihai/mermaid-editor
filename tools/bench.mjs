// Comparison bench: app pipeline (ELK + applyErShapeFixes) vs GitHub-style
// (dagre, no post-processing) on the same source. Writes base SVGs and prints
// per-stage wall times plus the per-pass instrumentation log.
// Usage: node tools/bench.mjs [sourceFile]
import { JSDOM } from "jsdom";
import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, "..");

const dom = new JSDOM("<!doctype html><html><body></body></html>", {
  pretendToBeVisual: true,
});
const { window } = dom;
globalThis.window = window;
globalThis.document = window.document;
Object.defineProperty(globalThis, "navigator", {
  value: window.navigator,
  configurable: true,
  writable: true,
});
globalThis.DOMParser = window.DOMParser;
globalThis.XMLSerializer = window.XMLSerializer;
globalThis.SVGElement = window.SVGElement;
globalThis.Element = window.Element;
globalThis.Node = window.Node;
globalThis.getComputedStyle = window.getComputedStyle;
globalThis.CSSStyleSheet = window.CSSStyleSheet;
globalThis.CSS = window.CSS;
window.SVGElement.prototype.getBBox = function () {
  return { x: 0, y: 0, width: 100, height: 20 };
};
window.SVGElement.prototype.getComputedTextLength = function () {
  return 50;
};

const mermaid = (await import("mermaid")).default;
const elkLayouts = (await import("@mermaid-js/layout-elk")).default;
mermaid.registerLayoutLoaders(elkLayouts);
const { applyErShapeFixes, stripErNotes } = await import("../src/lib/er-shapes.ts");

const source = readFileSync(
  resolve(process.argv[2] ?? "samples/huge-sample.mermaid"),
  "utf8"
);
const src = stripErNotes(source);

function config(layout) {
  return {
    startOnLoad: false,
    securityLevel: "loose",
    theme: "default",
    fontFamily: '"JetBrains Mono", monospace',
    themeVariables: {
      background: "#ffffff",
      mainBkg: "#ffffff",
      nodeBorder: "#1a1a1a",
      textColor: "#1a1a1a",
      lineColor: "#333333",
      tertiaryColor: "#ffffff",
      edgeLabelBackground: "#ffffff",
      erEdgeLabelBackground: "#ffffff",
      primaryColor: "#ffffff",
      primaryBorderColor: "#1a1a1a",
      primaryTextColor: "#1a1a1a",
      secondaryColor: "#ffffff",
      tertiaryColorBorder: "#1a1a1a",
    },
    layout,
  };
}

// GitHub-style: dagre, no post-processing.
mermaid.initialize(config("dagre"));
let t0 = performance.now();
const dagre = await mermaid.render("bench-dagre", src);
const tDagre = performance.now() - t0;
writeFileSync(resolve(here, "bench-dagre.svg"), dagre.svg);

// App-style: ELK base, then the post-processing pipeline.
mermaid.initialize(config("elk"));
t0 = performance.now();
const elk = await mermaid.render("bench-elk", src);
const tElk = performance.now() - t0;
writeFileSync(resolve(here, "bench-elk.svg"), elk.svg);

globalThis.__RIPUP_LOG__ = [];
t0 = performance.now();
const fixed = applyErShapeFixes(elk.svg);
const tFix = performance.now() - t0;
writeFileSync(resolve(here, "bench-fixed.svg"), fixed);

console.log(`mermaid.render dagre: ${tDagre.toFixed(0)} ms`);
console.log(`mermaid.render elk:   ${tElk.toFixed(0)} ms`);
console.log(`applyErShapeFixes:    ${tFix.toFixed(0)} ms`);
for (const line of globalThis.__RIPUP_LOG__) console.log(line);