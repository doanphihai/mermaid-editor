// Real-clock per-pass timing of applyErShapeFixes in Node (no virtual-time freeze).
// Usage: node tools/perf-node.mjs [svgFile]
import { readFileSync } from "node:fs";
import { applyErShapeFixes } from "./perf-entry.mjs";

const svgFile = process.argv[2] ?? "tools/elk-nogix-dom.html";
const dom = readFileSync(svgFile, "utf8");
const m = dom.match(/<svg[\s\S]*<\/svg>/);
if (!m) { console.error("no <svg> in", svgFile); process.exit(1); }
const svg = m[0];
console.log("svg bytes:", svg.length);

const t0 = performance.now();
const out = applyErShapeFixes(svg);
const t1 = performance.now();
console.log("applyErShapeFixes wall ms:", (t1 - t0).toFixed(1));
console.log("out bytes:", out.length);

const log = globalThis.__RIPUP_LOG__ ?? [];
for (const line of log) console.log(line);