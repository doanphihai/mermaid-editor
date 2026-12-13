/// Live mermaid preview pane.
///
/// Perf intent: rendering is debounced (150 ms) so typing never triggers a
/// mermaid render per keystroke; errors are surfaced in a banner instead of
/// replacing the diagram, keeping the pane stable while editing.
///
/// Interaction: the mouse wheel zooms around the cursor (plain wheel, no
/// modifier — scrolling the diagram is done by right-click pan instead), and
/// holding right click and dragging pans the view.
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { renderMermaid } from "../lib/mermaid";
import { debounce } from "../lib/debounce";
import { clampZoom, zoomAt } from "../lib/viewport";

interface Props {
  source: string;
}

export function Preview({ source }: Props) {
  const host = useRef<HTMLDivElement>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const [error, setError] = useState<string | null>(null);
  const [zoom, setZoom] = useState(1);
  // Monotonic render generation. mermaid.render is async, so an older render
  // can settle after a newer one; the guard makes stale results no-ops and
  // stops a stale "Syntax error in text" from sticking after the fix.
  const genRef = useRef(0);
  // Zoom mirror for event handlers (they close over the initial state) and
  // the scroll correction to apply once the new transform has rendered.
  const zoomRef = useRef(1);
  const pendingScroll = useRef<{ scrollX: number; scrollY: number } | null>(null);
  // Right-click pan: start client position + scroll offsets at grab time.
  const panRef = useRef<{ x: number; y: number; sl: number; st: number } | null>(null);
  const [panning, setPanning] = useState(false);
  // True while a render is in flight so the toolbar can show a busy badge; the
  // heavy ER post-processing runs in a worker, so the panes stay interactive.
  const [rendering, setRendering] = useState(false);

  useEffect(() => {
    const gen = ++genRef.current;
    const run = debounce(() => {
      if (!host.current) return;
      setRendering(true);
      renderMermaid(source, host.current, () => gen === genRef.current).then(
        (err) => {
          if (gen === genRef.current) {
            setError(err);
            setRendering(false);
          }
        }
      );
    }, 150);
    run();
    return () => run.cancel();
  }, [source]);

  /// Single zoom entry point: keeps the ref and state in sync so the wheel
  /// handler and the toolbar buttons can never diverge.
  const applyZoom = (z: number) => {
    const next = clampZoom(z);
    zoomRef.current = next;
    setZoom(next);
  };

  // Wheel zoom. Attached natively with passive:false because React's
  // synthetic onWheel is passive at the root, so preventDefault would not
  // stick and the pane would page-scroll instead of zooming.
  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      const r = el.getBoundingClientRect();
      const res = zoomAt(
        zoomRef.current,
        e.deltaY,
        e.clientX - r.left,
        e.clientY - r.top,
        el.scrollLeft,
        el.scrollTop
      );
      zoomRef.current = res.zoom;
      pendingScroll.current = { scrollX: res.scrollX, scrollY: res.scrollY };
      setZoom(res.zoom);
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => el.removeEventListener("wheel", onWheel);
  }, []);

  // Apply the scroll correction after the new transform has rendered, so the
  // content point under the cursor stays put across the zoom step.
  useLayoutEffect(() => {
    const p = pendingScroll.current;
    const el = scrollRef.current;
    if (p && el) {
      el.scrollLeft = p.scrollX;
      el.scrollTop = p.scrollY;
      pendingScroll.current = null;
    }
  }, [zoom]);

  /// Right-button pan: grab on pointerdown (button 2), move the scroll by the
  /// inverse pointer delta, release on up/cancel. The context menu is
  /// suppressed so no menu flashes over the diagram.
  const onPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 2) return;
    e.preventDefault();
    const el = scrollRef.current;
    if (!el) return;
    panRef.current = { x: e.clientX, y: e.clientY, sl: el.scrollLeft, st: el.scrollTop };
    setPanning(true);
    try {
      el.setPointerCapture(e.pointerId);
    } catch {
      /* jsdom / some webviews throw for unknown pointer ids */
    }
  };
  const onPointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const p = panRef.current;
    const el = scrollRef.current;
    if (!p || !el) return;
    el.scrollLeft = p.sl - (e.clientX - p.x);
    el.scrollTop = p.st - (e.clientY - p.y);
  };
  const onPointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!panRef.current) return;
    panRef.current = null;
    setPanning(false);
    try {
      e.currentTarget.releasePointerCapture(e.pointerId);
    } catch {
      /* ignore */
    }
  };

  return (
    <div className="preview">
      <div className="preview-toolbar">
        <span className="badge">Preview</span>
        {rendering && <span className="badge busy">Rendering…</span>}
        <div className="spacer" />
        <button onClick={() => applyZoom(zoomRef.current / 1.25)}>−</button>
        <span className="zoom">{Math.round(zoom * 100)}%</span>
        <button onClick={() => applyZoom(zoomRef.current * 1.25)}>+</button>
        <button onClick={() => applyZoom(1)}>Reset</button>
      </div>
      {error && <div className="render-error">{error}</div>}
      <div
        className={"preview-scroll" + (panning ? " panning" : "")}
        ref={scrollRef}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={onPointerUp}
        onContextMenu={(e) => e.preventDefault()}
      >
        <div
          className="preview-body"
          ref={host}
          style={{ transform: `scale(${zoom})`, transformOrigin: "top left" }}
        />
      </div>
    </div>
  );
}