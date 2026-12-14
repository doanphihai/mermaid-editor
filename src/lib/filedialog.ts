/// File-dialog helpers shared by Home and the Editor.
///
/// The dialog plugin is already wired (`dialog:default` capability +
/// `tauri_plugin_dialog::init()`), so opening a file is just a filtered
/// `open()` call. Keeping it here means both screens offer the exact same
/// picker (same filters, same cancel semantics) and tests only have to mock
/// one module.
import { open, save } from "@tauri-apps/plugin-dialog";

/// Extensions the picker offers. `.mmd` is the app's own format; `.mermaid`
/// matches the notes/ samples; "All files" lets any text file be opened.
const FILTERS = [
  { name: "Mermaid diagram", extensions: ["mmd", "mermaid"] },
  { name: "All files", extensions: ["*"] },
];

/// Show the native open-file dialog and return the chosen path, or `null`
/// when the user cancels. Never throws: a dialog failure is surfaced as a
/// cancel so callers stay simple.
export async function pickMermaidFile(): Promise<string | null> {
  try {
    const picked = await open({ multiple: false, filters: FILTERS });
    return typeof picked === "string" ? picked : null;
  } catch {
    return null;
  }
}

/// Show the native save-file dialog for an export (plan 030). Returns the
/// chosen path, or `null` when the user cancels. Never throws: a dialog
/// failure is surfaced as a cancel so callers stay simple.
export async function pickSaveFile(
  defaultName: string,
  ext: string
): Promise<string | null> {
  try {
    const picked = await save({
      defaultPath: defaultName,
      filters: [{ name: ext.toUpperCase(), extensions: [ext] }],
    });
    return typeof picked === "string" ? picked : null;
  } catch {
    return null;
  }
}

/// Last path component (file name with extension), tolerant of both
/// Windows `\` and POSIX `/` separators. Used for the toolbar label.
export function baseNameOf(path: string): string {
  const trimmed = path.trim();
  if (!trimmed) return "";
  const noTrail = trimmed.replace(/[\\/]+$/, "");
  const sep = Math.max(noTrail.lastIndexOf("\\"), noTrail.lastIndexOf("/"));
  return sep >= 0 ? noTrail.slice(sep + 1) : noTrail;
}

/// File stem of a path (name without its extension), tolerant of both
/// Windows `\` and POSIX `/` separators. Used to label the editor toolbar
/// and to name diagrams opened from outside the workspace folder.
export function fileNameOf(path: string): string {
  const base = baseNameOf(path);
  if (!base) return "Untitled";
  const dot = base.lastIndexOf(".");
  const stem = dot > 0 ? base.slice(0, dot) : base;
  return stem || "Untitled";
}
