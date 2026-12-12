/// Live mermaid preview pane.
///
/// Perf intent: rendering is debounced (150 ms) so typing never triggers a
/// mermaid render per keystroke; errors are surfaced in a banner instead of
/// replacing the diagram, keeping the pane stable while editing.
import { useEffect, useRef, useState } from "react";
import { renderMermaid } from "../lib/mermaid";
import { debounce } from "../lib/debounce";

interface Props {
  source: string;
}

export function Preview({ source }: Props) {
  const host = useRef<HTMLDivElement>(null);
  const [error, setError] = useState<string | null>(null);
  const [zoom, setZoom] = useState(1);
  // Monotonic render generation. mermaid.render is async, so an older render
  // can settle after a newer one; the guard makes stale results no-ops and
  // stops a stale "Syntax error in text" from sticking after the fix.
  const genRef = useRef(0);

  useEffect(() => {
    const gen = ++genRef.current;
    const run = debounce(() => {
      if (!host.current) return;
      renderMermaid(source, host.current, () => gen === genRef.current).then(
        (err) => {
          if (gen === genRef.current) setError(err);
        }
      );
    }, 150);
    run();
    return () => run.cancel();
  }, [source]);

  return (
    <div className="preview">
      <div className="preview-toolbar">
        <span className="badge">Preview</span>
        <div className="spacer" />
        <button onClick={() => setZoom((z) => Math.max(0.25, z - 0.25))}>−</button>
        <span className="zoom">{Math.round(zoom * 100)}%</span>
        <button onClick={() => setZoom((z) => Math.min(4, z + 0.25))}>+</button>
        <button onClick={() => setZoom(1)}>Reset</button>
      </div>
      {error && <div className="render-error">{error}</div>}
      <div className="preview-scroll">
        <div
          className="preview-body"
          ref={host}
          style={{ transform: `scale(${zoom})`, transformOrigin: "top left" }}
        />
      </div>
    </div>
  );
}