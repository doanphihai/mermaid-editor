/// Main editor screen: split pane (code left, preview right) per screenshots.
import { useEffect, useState } from "react";
import { readDiagram, saveDiagram } from "../lib/tauri";
import { exportSvg } from "../lib/mermaid";
import { log, describeSource } from "../lib/logger";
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
      <div className="split">
        <div className="pane code-pane">
          <CodeEditor value={source} onChange={(v) => { setSource(v); setDirty(true); }} />
        </div>
        <div className="divider" />
        <div className="pane preview-pane">
          <Preview source={source} />
        </div>
      </div>
    </div>
  );
}