/// Web Worker host for the ER post-processing pipeline.
///
/// `applyErShapeFixes` is pure string-in/string-out with no DOM access, so the
/// whole (potentially multi-second) pipeline can run off the main thread. The
/// app ships mermaid.render on the main thread (it needs the DOM for text
/// measurement) but hands the returned SVG here, keeping the editor and preview
/// responsive while a huge diagram is processed. See plans/022.
///
/// Instrumentation relay: `passLog` in er-shapes pushes to `__RIPUP_LOG__` and
/// calls the optional `__ER_PASS_HOOK__`; inside a worker there is no document,
/// so the hook posts each completed pass back to the host as a progress
/// message, and the finished run ships its full log with the result.
import { applyErShapeFixes } from "./er-shapes";

interface Req { id: number; svg: string }

let currentId = 0;
const post = (msg: unknown) => (self as unknown as Worker).postMessage(msg);

(self as unknown as { __ER_PASS_HOOK__?: (name: string) => void }).__ER_PASS_HOOK__ =
  (name: string) => post({ id: currentId, progress: name });

self.onmessage = (e: MessageEvent<Req>) => {
  const { id, svg } = e.data;
  currentId = id;
  const g = globalThis as { __RIPUP_LOG__?: string[] };
  g.__RIPUP_LOG__ = [];
  try {
    const out = applyErShapeFixes(svg);
    post({ id, svg: out, log: g.__RIPUP_LOG__ ?? [] });
  } catch (err) {
    post({ id, error: err instanceof Error ? err.message : String(err), log: g.__RIPUP_LOG__ ?? [] });
  }
};