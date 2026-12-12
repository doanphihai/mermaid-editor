// Render a minimal plume_site ER diagram with RAW mermaid (no shape fixes) to
// see whether mermaid itself places the comment column outside the box.
import { JSDOM } from "jsdom";
const dom = new JSDOM("<!doctype html><html><body></body></html>", { pretendToBeVisual: true });
const { window } = dom;
globalThis.window = window; globalThis.document = window.document;
Object.defineProperty(globalThis, "navigator", { value: window.navigator, configurable: true, writable: true });
globalThis.DOMParser = window.DOMParser; globalThis.XMLSerializer = window.XMLSerializer;
globalThis.SVGElement = window.SVGElement; globalThis.Element = window.Element; globalThis.Node = window.Node;
globalThis.getComputedStyle = window.getComputedStyle; globalThis.CSSStyleSheet = window.CSSStyleSheet; globalThis.CSS = window.CSS;
window.SVGElement.prototype.getBBox = function () { return { x: 0, y: 0, width: 100, height: 20 }; };
window.SVGElement.prototype.getComputedTextLength = function () { return 50; };
const mermaid = (await import("mermaid")).default;
mermaid.initialize({ startOnLoad: false, securityLevel: "loose", theme: "default" });
const src = `erDiagram
    plume_site {
        text plume_pk PK, FK
        text site_id PK, FK "may be UUID"
    }`;
const { svg } = await mermaid.render("raw-plume", src);
const { writeFileSync } = await import("node:fs");
writeFileSync("tools/raw-plume-out.svg", svg);
// box outer path + comment label x
const outer = svg.match(/<path d="(M[-\d., LQZ-\d. ]+)"/);
console.log("outer d:", outer ? outer[1] : "?");
for (const m of svg.matchAll(/<g class="label (attribute-[a-z]+)" transform="translate\(([-\d.]+),([-\d.]+)\)"/g)) {
  console.log(`label ${m[1].padEnd(18)} x=${m[2]} y=${m[3]}`);
}
for (const m of svg.matchAll(/<g class="divider"><path d="M([-\d.]+) [-\d.]+ L\1 [-\d.]+"/g)) {
  console.log("vert divider x =", m[1]);
}