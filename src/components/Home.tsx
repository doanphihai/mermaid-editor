/// Home screen: table of saved diagrams, matching the screenshot layout
/// (Name / Space / Owner-ish metadata columns on a warm off-white theme).
import { useCallback, useEffect, useState } from "react";
import { open } from "@tauri-apps/plugin-dialog";
import type { DiagramMeta } from "../types";
import {
  defaultWorkspace,
  listDiagrams,
  createDiagram,
  deleteDiagram,
  renameDiagram,
  listRecentFiles,
  forgetRecentFile,
} from "../lib/tauri";
import { pickMermaidFile } from "../lib/filedialog";

const SAMPLE = `flowchart TD
  A[Start] --> B{Decision}
  B -->|Yes| C[Done]
  B -->|No| A
`;

interface Props {
  onOpen: (meta: DiagramMeta) => void;
  /// Open an arbitrary file from anywhere on disk (plan 018).
  onOpenFile: (path: string) => void;
}

export function Home({ onOpen, onOpenFile }: Props) {
  const [folder, setFolder] = useState("");
  const [items, setItems] = useState<DiagramMeta[]>([]);
  /// Files opened from disk (plan 031), newest first. Merged into the table
  /// after the workspace rows, deduped by path.
  const [recent, setRecent] = useState<DiagramMeta[]>([]);
  const [error, setError] = useState<string | null>(null);

  const refresh = useCallback(async (dir: string) => {
    try {
      setItems(await listDiagrams(dir));
      setError(null);
    } catch (e) {
      setError(String(e));
    }
  }, []);

  const refreshRecent = useCallback(async () => {
    try {
      setRecent(await listRecentFiles());
    } catch {
      // A missing recent list is not an error worth surfacing.
    }
  }, []);

  useEffect(() => {
    defaultWorkspace()
      .then((dir) => {
        setFolder(dir);
        return refresh(dir);
      })
      .catch((e) => setError(String(e)));
    refreshRecent();
  }, [refresh, refreshRecent]);

  /// Workspace rows first, then recent local files not already listed.
  const rows = [
    ...items,
    ...recent.filter((r) => !items.some((i) => i.path === r.path)),
  ];

  const pickFolder = async () => {
    const dir = await open({ directory: true });
    if (typeof dir === "string") {
      setFolder(dir);
      await refresh(dir);
    }
  };

  /// Open any file on disk (not just workspace diagrams) in the editor.
  const pickFile = async () => {
    const path = await pickMermaidFile();
    if (path) onOpenFile(path);
  };

  const newDiagram = async () => {
    const name = prompt("Diagram name:", "Untitled");
    if (!name) return;
    try {
      const path = await createDiagram(folder, name, SAMPLE);
      await refresh(folder);
      const meta = items.find((i) => i.path === path) ?? {
        name, path, space: "", modified: 0, size: 0, diagram_type: "flowchart",
        origin: "workspace",
      };
      onOpen(meta);
    } catch (e) {
      setError(String(e));
    }
  };

  const remove = async (meta: DiagramMeta) => {
    if (!confirm(`Delete "${meta.name}"?`)) return;
    await deleteDiagram(meta.path);
    await refresh(folder);
  };

  const rename = async (meta: DiagramMeta) => {
    const name = prompt("Rename to:", meta.name);
    if (!name) return;
    await renameDiagram(meta.path, name);
    await refresh(folder);
  };

  /// Drop a local-file row from the recent list; the file stays on disk.
  const forget = async (meta: DiagramMeta) => {
    await forgetRecentFile(meta.path);
    await refreshRecent();
  };

  const fmtDate = (s: number) =>
    s ? new Date(s * 1000).toLocaleDateString() : "—";

  return (
    <div className="home">
      <header className="home-header">
        <h1>Mermaid Editor</h1>
        <div className="home-actions">
          <button className="primary" onClick={newDiagram}>New diagram</button>
          <button onClick={pickFile}>Open file…</button>
          <button onClick={pickFolder}>Open folder…</button>
        </div>
      </header>
      {error && <div className="render-error">{error}</div>}
      <table className="home-table">
        <thead>
          <tr>
            <th>Name</th>
            <th>Space</th>
            <th>Type</th>
            <th>Modified</th>
            <th className="right">Actions</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((m) => {
            const local = m.origin === "local";
            return (
              <tr key={m.path} onClick={() => onOpen(m)}>
                <td className="name">
                  {m.name}
                  {local && <span className="local-badge">local</span>}
                </td>
                {/* Local rows show their full folder so the origin is clear. */}
                <td>{m.space || "—"}</td>
                <td><span className="type-badge">{m.diagram_type || "?"}</span></td>
                <td>{fmtDate(m.modified)}</td>
                <td className="right" onClick={(e) => e.stopPropagation()}>
                  {local ? (
                    <button onClick={() => forget(m)}>Forget</button>
                  ) : (
                    <>
                      <button onClick={() => rename(m)}>Rename</button>
                      <button onClick={() => remove(m)}>Delete</button>
                    </>
                  )}
                </td>
              </tr>
            );
          })}
          {rows.length === 0 && (
            <tr><td colSpan={5} className="empty">No diagrams yet — create one.</td></tr>
          )}
        </tbody>
      </table>
    </div>
  );
}