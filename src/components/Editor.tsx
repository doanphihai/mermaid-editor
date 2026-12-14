/// Main editor screen: split pane (code left, preview right) per screenshots.
///
/// File behaviour (plan 018): the buffer is loaded from `path` on mount, the
/// manual Save button writes it back immediately, and an autosave fires
/// 400 ms after the *last* edit (debounced). A pending dirty buffer is also
/// flushed on unmount (← Home) and on `pagehide` (window close) so no edit
/// is ever lost. "Open…" picks any file on disk via the native dialog.
import { useCallback, useEffect, useRef, useState } from "react";
import { readDiagram, saveDiagram } from "../lib/tauri";
import { pickMermaidFile, baseNameOf } from "../lib/filedialog";
import { detectEol, toEol, type Eol } from "../lib/eol";
import { exportDiagram } from "../lib/export";
import { log, describeSource } from "../lib/logger";
import { clampSplitPct } from "../lib/viewport";
import { CodeEditor } from "./CodeEditor";
import { Preview } from "./Preview";

/// Autosave debounce: fire 400 ms after the last edit.
export const AUTOSAVE_MS = 400;

/// Disk auto-reload poll interval (plan 033): while the editor is mounted a
/// 1 s timer re-reads the file; a clean buffer reloads silently, a dirty one
/// raises the Reload/Keep-editing banner.
export const RELOAD_POLL_MS = 1000;

interface Props {
  path: string;
  name: string;
  onBack: () => void;
  /// Swap the editor to another file (Open… button).
  onOpenFile: (path: string) => void;
}

export function Editor({ path, name, onBack, onOpenFile }: Props) {
  const [source, setSource] = useState("");
  const [dirty, setDirty] = useState(false);
  const [error, setError] = useState<string | null>(null);
  /// Toolbar save status: idle | saving | saved | error.
  const [status, setStatus] = useState<"idle" | "saving" | "saved" | "error">("idle");
  // Split-pane geometry: code pane width as a percentage of the split
  // container. The divider is pointer-captured so the drag keeps tracking
  // even when the pointer leaves the (thin) divider.
  const [splitPct, setSplitPct] = useState(50);
  const [dragging, setDragging] = useState(false);
  const splitRef = useRef<HTMLDivElement>(null);
  /// Line-ending style of the file as loaded. CodeMirror normalises the buffer
  /// to LF; we re-apply this on every write so an untouched file round-trips
  /// byte-identical (see lib/eol.ts).
  const eolRef = useRef<Eol>("\n");
  /// Last disk content seen by the auto-reload poll (plan 033), raw + the
  /// LF-normalised form the buffer compares against. Seeded on the mount load.
  const lastDiskRef = useRef<{ raw: string; lf: string } | null>(null);
  /// True while a dirty buffer is waiting on the disk-changed banner.
  const [diskBanner, setDiskBanner] = useState(false);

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
        // Remember the file's line endings before CodeMirror normalises them.
        eolRef.current = detectEol(s);
        // Seed the auto-reload snapshot so the first poll compares against
        // what we actually loaded (plan 033).
        lastDiskRef.current = { raw: s, lf: s.replace(/\r\n?/g, "\n") };
        setSource(s);
        setDirty(false);
        setStatus("idle");
      })
      .catch((e) => {
        const m = String(e);
        log("editor: read ERROR " + m);
        setError(m);
      });
  }, [path]);

  /// Write `src` to `p` and update the status. Shared by the manual Save
  /// button, the autosave timer and the unmount/pagehide flush.
  const doSave = useCallback(async (src: string, p: string) => {
    setStatus("saving");
    try {
      // Re-apply the file's original line endings (CodeMirror buffers in LF).
      await saveDiagram(p, toEol(src, eolRef.current));
      setDirty(false);
      setStatus("saved");
      setError(null);
      // The written bytes are now the disk truth: reseed the auto-reload
      // snapshot and drop any stale changed-on-disk banner (plan 033).
      lastDiskRef.current = { raw: toEol(src, eolRef.current), lf: src };
      setDiskBanner(false);
      log("editor: saved ok path=" + p + " " + describeSource(src));
    } catch (e) {
      const m = String(e);
      setStatus("error");
      setError(m);
      log("editor: save ERROR " + m);
    }
  }, []);

  // Autosave: re-arms on every edit, so the write fires 400 ms after the
  // LAST keystroke of a burst (true debounce). The cleanup clears the timer
  // when the buffer becomes clean or the component unmounts.
  useEffect(() => {
    if (!dirty || !path) return;
    const t = setTimeout(() => void doSave(source, path), AUTOSAVE_MS);
    return () => clearTimeout(t);
  }, [dirty, source, path, doSave]);

  // Flush a pending dirty buffer on unmount (← Home) and on pagehide
  // (window close). The ref always holds the latest values, so the flush
  // never writes a stale buffer. Fire-and-forget: unmount cannot await.
  const pendingRef = useRef({ path, source, dirty });
  pendingRef.current = { path, source, dirty };
  useEffect(() => {
    const flush = () => {
      const p = pendingRef.current;
      if (p.dirty && p.path) {
        log("editor: flush pending save path=" + p.path);
        saveDiagram(p.path, toEol(p.source, eolRef.current)).catch((e) =>
          log("editor: flush ERROR " + String(e))
        );
      }
    };
    window.addEventListener("pagehide", flush);
    return () => {
      window.removeEventListener("pagehide", flush);
      flush();
    };
  }, []);

  // Auto-reload (plan 033): poll the file once a second. The comparison is
  // LF-normalised, so the app's own saves (same bytes back) never fire it.
  // A clean buffer reloads silently; a dirty one raises the banner. Read
  // errors (locked/deleted file) are ignored — the next tick retries.
  useEffect(() => {
    let alive = true;
    const poll = async () => {
      let raw: string;
      try {
        raw = await readDiagram(path);
      } catch {
        return;
      }
      if (!alive) return;
      const lf = raw.replace(/\r\n?/g, "\n");
      const last = lastDiskRef.current;
      if (!last) {
        lastDiskRef.current = { raw, lf };
        return;
      }
      if (last.lf === lf) return;
      lastDiskRef.current = { raw, lf };
      if (pendingRef.current.dirty) {
        setDiskBanner(true);
      } else {
        eolRef.current = detectEol(raw);
        setSource(lf);
        setStatus("idle");
        log("editor: reloaded from disk path=" + path);
      }
    };
    const t = setInterval(poll, RELOAD_POLL_MS);
    return () => {
      alive = false;
      clearInterval(t);
    };
  }, [path]);

  /// Banner actions: Reload discards the dirty buffer and loads the disk
  /// content; Keep editing dismisses until the next disk change.
  const reloadFromDisk = () => {
    const d = lastDiskRef.current;
    if (!d) return;
    eolRef.current = detectEol(d.raw);
    setSource(d.lf);
    setDirty(false);
    setDiskBanner(false);
    setStatus("idle");
    log("editor: reload-from-disk path=" + path);
  };

  const openFile = async () => {
    const p = await pickMermaidFile();
    if (p) {
      log("editor: open-file " + p);
      onOpenFile(p);
    }
  };

  /// Export the rendered preview. The preview pane renders into `.preview-body`,
  /// so we locate that element rather than passing the whole document.
  /// exportDiagram writes via the native save dialog in Tauri (plan 030);
  /// failures (no svg yet, raster error) are logged, not thrown at the UI.
  const doExport = (asPng: boolean) => {
    const el = document.querySelector<HTMLElement>(".preview-body");
    if (!el) return;
    exportDiagram(el, asPng, name).catch((e) =>
      log("editor: export ERROR " + String(e))
    );
  };

  const fileName = baseNameOf(path) || name;
  return (
    <div className="editor">
      <header className="editor-toolbar">
        <button onClick={onBack}>← Home</button>
        <button onClick={openFile} title="Open another file…">Open…</button>
        <span className="doc-name" title={path}>{fileName}</span>
        {dirty && <span className="dirty" title="unsaved changes">●</span>}
        {status === "saving" && <span className="save-status">Saving…</span>}
        {status === "saved" && !dirty && <span className="save-status ok">Saved</span>}
        <div className="spacer" />
        <button onClick={() => doExport(false)}>Export SVG</button>
        <button onClick={() => doExport(true)}>Export PNG</button>
        <button
          className="primary"
          onClick={() => void doSave(source, path)}
          disabled={!dirty}
        >
          Save
        </button>
      </header>
      {error && <div className="render-error">{error}</div>}
      {diskBanner && (
        <div className="disk-banner">
          <span>File changed on disk.</span>
          <button onClick={reloadFromDisk}>Reload</button>
          <button onClick={() => setDiskBanner(false)}>Keep editing</button>
        </div>
      )}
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
