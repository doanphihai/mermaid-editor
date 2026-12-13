// Node-side entry for real-clock per-pass timing of the ER post-processor.
// applyErShapeFixes is pure string->string (no DOM), so it can run in Node.
export { applyErShapeFixes } from "../src/lib/er-shapes";