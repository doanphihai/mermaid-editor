/// Persistent + console logging for tracing render/file errors.
///
/// Intent: a bare "Syntax error in text" banner gave us nothing to inspect, so
/// every render and file read now records the exact source it was handed and
/// the outcome. Lines go to the browser console AND to `<app_data>/editor.log`
/// via the Rust `append_log` command, so the trace survives after the window
/// closes and can be diffed against the source on disk.
import { invoke } from "@tauri-apps/api/core";

/// Set false to silence logging (e.g. in tests). Defaults on.
let enabled = true;

export function setLogging(on: boolean) {
  enabled = on;
}

function persist(line: string) {
  // Fire-and-forget: logging must never break a render, and outside Tauri
  // (plain browser / vitest) the command is absent, so swallow rejections.
  invoke("append_log", { line }).catch(() => {});
}

/// Append a trace line to the console and the persistent log.
export function log(message: string) {
  if (!enabled) return;
  // eslint-disable-next-line no-console
  console.log("[mermaid-editor] " + message);
  persist(message);
}

/// Render a source string for logging: total length plus an escaped head/tail
/// so a BOM, CRLF endings, or stray invisible characters are visible in the
/// trace. JSON.stringify escapes \r\n but NOT \uFEFF, so the BOM gets an
/// explicit marker instead of relying on escaping.
export function describeSource(source: string): string {
  const bom = source.charCodeAt(0) === 0xfeff ? " bom=yes" : "";
  const head = JSON.stringify(source.slice(0, 300));
  const tail =
    source.length > 300 ? "…" + JSON.stringify(source.slice(-60)) : "";
  return `len=${source.length}${bom} head=${head}${tail}`;
}