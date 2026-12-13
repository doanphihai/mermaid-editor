/// Main editor screen: split pane (code left, preview right) per screenshots.
import { useEffect, useRef, useState } from "react";
import { readDiagram, saveDiagram } from "../lib/tauri";
import { exportSvg } from "../lib/mermaid";
import { log, describeSource } from "../lib/logger";
import { clampSplitPct } from "../lib/viewport";
import { CodeEditor } from "./CodeEditor";
import { Preview } from "./Preview";

interface Props {
  path: string;
  name: string;
  onBack: () => void;
}

export function Editor({ path, name, onBack }: Props) {
  const [source, setSource] = useState("");
  const [dirty, setDirty] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Split-pane geometry: code pane width as a percentage of the split
  // container. The divider is pointer-captured so the drag keeps tracking
  // even when the pointer leaves the (thin) divider.
  const [splitPct, setSplitPct] = useState(50);
  const [dragging, setDragging] = useState(false);
  const splitRef = useRef<HTMLDivElement>(null);

  const onDividerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    e.preventDefault();
    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {
      /* jsdom / some webviews throw for unknown pointer ids */
    }
    setDragging(true);
  };
  const onDividerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!dragging || !splitRef.current) return;
    const r = splitRef.current.getBoundingClientRect();
    if (r.width <= 0) return;
    setSplitPct(clampSplitPct(((e.clientX - r.left) / r.width) * 100));
  };
  const onDividerUp = (e: React.PointerEvent<HTMLDivElement>) => {
    setDragging(false);
    try {
      e.currentTarget.releasePointerCapture(e.pointerId);
    } catch {
      /* ignore */
    }
  };

  useEffect(() => {
    log("editor: open path=" + path);
    readDiagram(path)
      .then((s) => {
        log("editor: loaded " + describeSource(s));
        setSource(s);
      })
      .catch((e) => {
        const m = String(e);
        log("editor: read ERROR " + m);
        setError(m);
      });
  }, [path]);

  const save = async () => {
    log("editor: save path=" + path + " " + describeSource(source));
    try {
      await saveDiagram(path, source);
      setDirty(false);
      setError(null);
      log("editor: saved ok");
    } catch (e) {
      const m = String(e);
      log("editor: save ERROR " + m);
      setError(m);
    }
  };

  /// Export the rendered preview. The preview pane renders into `.preview-body`,
  /// so we locate that element rather than passing the whole document.
  const doExport = (asPng: boolean) => {
    const el = document.querySelector<HTMLElement>(".preview-body");
    if (el) exportSvg(el, asPng, name);
  };

  return (
    <div className="editor">
      <header className="editor-toolbar">
        <button onClick={onBack}>← Home</button>
        <span className="doc-name" title={path}>{name}.mmd</span>
        {dirty && <span className="dirty">●</span>}
        <div className="spacer" />
        <button onClick={() => doExport(false)}>Export SVG</button>
        <button onClick={() => doExport(true)}>Export PNG</button>
        <button className="primary" onClick={save} disabled={!dirty}>Save</button>
      </header>
      {error && <div className="render-error">{error}</div>}
      <div className={"split" + (dragging ? " dragging" : "")} ref={splitRef}>
        <div
          className="pane code-pane"
          style={{ flex: "none", width: splitPct + "%" }}
        >
          <CodeEditor value={source} onChange={(v) => { setSource(v); setDirty(true); }} />
        </div>
        <div
          className="split-divider"
          title="Drag to resize"
          onPointerDown={onDividerDown}
          onPointerMove={onDividerMove}
          onPointerUp={onDividerUp}
          onPointerCancel={onDividerUp}
        />
        <div className="pane preview-pane">
          <Preview source={source} />
        </div>
      </div>
    </div>
  );
}