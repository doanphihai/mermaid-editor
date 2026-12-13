/// App shell: switches between Home (diagram list) and Editor (split pane).
import { useState } from "react";
import type { DiagramMeta, View } from "./types";
import { fileNameOf } from "./lib/filedialog";
import { Home } from "./components/Home";
import { Editor } from "./components/Editor";

export function App() {
  const [view, setView] = useState<View>({ kind: "home" });

  const openDiagram = (meta: DiagramMeta) =>
    setView({ kind: "editor", path: meta.path, name: meta.name });

  /// Open an arbitrary file on disk (Home's "Open file…" or the editor's
  /// "Open…" button). The Editor's `key={view.path}` remounts it per file,
  /// so switching files reloads the buffer and flushes any pending save.
  const openFile = (path: string) =>
    setView({ kind: "editor", path, name: fileNameOf(path) });

  if (view.kind === "editor") {
    return (
      <Editor
        key={view.path}
        path={view.path}
        name={view.name}
        onBack={() => setView({ kind: "home" })}
        onOpenFile={openFile}
      />
    );
  }
  return <Home onOpen={openDiagram} onOpenFile={openFile} />;
}