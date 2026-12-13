/// Real-file round-trip check: read huge-sample.mermaid, run it through the same
/// detectEol/toEol the Editor uses, and confirm the bytes are preserved.
import fs from "node:fs";
import { detectEol, toEol } from "../src/lib/eol.ts";

const file = "<repo>/notes/huge-sample.mermaid";
const raw = fs.readFileSync(file, "utf8");
const eol = detectEol(raw);
// CodeMirror normalises the buffer to LF; the write re-applies `eol`.
const buffer = raw.replace(/\r\n?/g, "\n");
const written = toEol(buffer, eol);

console.log("file bytes        :", fs.statSync(file).size);
console.log("detected eol      :", JSON.stringify(eol));
console.log("round-trip equal  :", written === raw);
console.log("written bytes     :", Buffer.byteLength(written, "utf8"));
if (written !== raw) {
  console.log("MISMATCH");
  process.exit(1);
}