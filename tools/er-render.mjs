// Headless ER render harness.
//
// Renders an ER diagram with mermaid inside jsdom and prints the resulting
// SVG so we can inspect the exact classes/elements mermaid emits and confirm
// the theme colors land on the right nodes. Used by the ER rendering plan
// (plans/002-er-rendering.md) to verify the reference match.
//
// Usage: node tools/er-render.mjs [sourceFile]
import { JSDOM } from "jsdom";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, "..");

// mermaid + d3 need a full DOM. jsdom provides one; we mirror the globals.
const dom = new JSDOM("<!doctype html><html><body></body></html>", {
  pretendToBeVisual: true,
});
const { window } = dom;
globalThis.window = window;
globalThis.document = window.document;
// Node 24 exposes `navigator` as a getter-only global; redefine it.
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
// mermaid builds injected styles via CSSStyleSheet / CSS.
globalThis.CSSStyleSheet = window.CSSStyleSheet;
globalThis.CSS = window.CSS;
// mermaid reads these for sizing; give sane non-zero values.
window.SVGElement.prototype.getBBox = function () {
  return { x: 0, y: 0, width: 100, height: 20 };
};
window.SVGElement.prototype.getComputedTextLength = function () {
  return 50;
};

const mermaid = (await import("mermaid")).default;

const source = process.argv[2]
  ? readFileSync(resolve(process.argv[2]), "utf8")
  : `erDiagram
    CUSTOMER ||--o{ ORDER : places
    CUSTOMER {
        string name
        string email
        string phone
    }
    ORDER {
        int id
        string status
    }
    ORDER ||--|{ ORDER_ITEM : contains
    ORDER_ITEM {
        string sku
        int qty
    }`;

mermaid.initialize({
  startOnLoad: false,
  securityLevel: "loose",
  theme: "default",
  // Mirrors ER_THEME_VARIABLES in src/lib/er-theme.ts (kept in sync manually;
  // this is a .mjs harness so it can't import the .ts module directly).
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
});

// Mirror the app's structural ER overrides (src/lib/er-theme.ts ER_CSS) so the
// harness reflects the same stylesheet state the browser will have.
const style = window.document.createElement("style");
style.id = "mermaid-er-overrides";
style.textContent = `.erDiagram .row-rect-odd,
.erDiagram .row-rect-even { display: none; }`;
window.document.head.appendChild(style);

// Apply the same ER shape post-processing the app does (src/lib/er-shapes.ts).
// Node 24 strips the TS types at import time, so the .ts module is the single
// source of truth — no manual sync needed for this one.
const { applyErShapeFixes, stripErNotes } = await import("../src/lib/er-shapes.ts");
const { svg } = await mermaid.render("er-harness", stripErNotes(source));
console.log(applyErShapeFixes(svg));