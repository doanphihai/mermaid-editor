/// Typed wrappers around Tauri invoke.
import { invoke } from "@tauri-apps/api/core";
import type { DiagramMeta } from "../types";

export const defaultWorkspace = () => invoke<string>("default_workspace");
export const listDiagrams = (folder: string) =>
  invoke<DiagramMeta[]>("list_diagrams", { folder });
export const readDiagram = (path: string) =>
  invoke<string>("read_diagram", { path });
export const saveDiagram = (path: string, content: string) =>
  invoke<void>("save_diagram", { path, content });
export const createDiagram = (folder: string, name: string, content: string) =>
  invoke<string>("create_diagram", { folder, name, content });
export const deleteDiagram = (path: string) =>
  invoke<void>("delete_diagram", { path });
export const renameDiagram = (path: string, newName: string) =>
  invoke<string>("rename_diagram", { path, newName });
/// Write raw bytes to `path` (SVG/PNG export, plan 030). Bytes travel as a
/// plain number array over invoke.
export const saveExport = (path: string, data: number[]) =>
  invoke<void>("save_export", { path, data });
/// Remember a file opened from disk so Home lists it (plan 031).
export const noteOpenFile = (path: string) =>
  invoke<void>("note_opened_file", { path });
/// Recent-open files as Home rows, newest first, marked origin "local".
export const listRecentFiles = () =>
  invoke<DiagramMeta[]>("list_recent_files");
/// Drop one entry from the recent list; the file itself is untouched.
export const forgetRecentFile = (path: string) =>
  invoke<void>("forget_recent_file", { path });