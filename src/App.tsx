/// App shell: switches between Home (diagram list) and Editor (split pane).
import { useState } from "react";
import type { DiagramMeta, View } from "./types";
import { Home } from "./components/Home";
import { Editor } from "./components/Editor";

export function App() {
  const [view, setView] = useState<View>({ kind: "home" });

  const openDiagram = (meta: DiagramMeta) =>
    setView({ kind: "editor", path: meta.path, name: meta.name });

  if (view.kind === "editor") {
    return (
      <Editor
        path={view.path}
        name={view.name}
        onBack={() => setView({ kind: "home" })}
      />
    );
  }
  return <Home onOpen={openDiagram} />;
}