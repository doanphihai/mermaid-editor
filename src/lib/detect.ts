/// Frontend mirror of the Rust `detect_diagram_type` / `sanitize_name`.
///
/// Kept in sync deliberately so the Home table can show a type badge without
/// a round-trip, and so vitest can assert the same behavior as the Rust unit
/// tests (src-tauri/src/lib.rs #[cfg(test)]).

/// Known diagram headers, checked in order against the lowercased first
/// meaningful line. Must match the Rust `known` table exactly.
const KNOWN: ReadonlyArray<readonly [string, string]> = [
  ["flowchart", "flowchart"],
  ["graph ", "flowchart"],
  ["sequencediagram", "sequence"],
  ["classdiagram", "class"],
  ["statediagram", "state"],
  ["statemachine", "state"],
  ["erdiagram", "er"],
  ["journey", "journey"],
  ["gantt", "gantt"],
  ["pie", "pie"],
  ["quasmindmap", "mindmap"],
  ["mindmap", "mindmap"],
  ["timeline", "timeline"],
  ["sankey", "sankey"],
  ["xychart", "xychart"],
  ["block", "block"],
  ["packet", "packet"],
  ["kanban", "kanban"],
];

/// Detect the mermaid diagram type from source text.
///
/// Scans the first non-empty, non-comment line; returns "unknown" when
/// nothing matches — the file is still listed either way.
export function detectType(source: string): string {
  for (const raw of source.split("\n")) {
    const t = raw.trim();
    if (t === "" || t.startsWith("%%")) continue;
    const lower = t.toLowerCase();
    for (const [prefix, kind] of KNOWN) {
      if (lower.startsWith(prefix)) return kind;
    }
    // First meaningful line that matches nothing → stop looking.
    return "unknown";
  }
  return "unknown";
}

/// Sanitize a user-supplied diagram name into a safe file stem.
///
/// Keeps letters, digits, `-`, `_`, spaces and dots; trims the rest.
/// Empty result falls back to "Untitled". Unicode-aware to mirror Rust's
/// `char::is_alphanumeric`.
export function sanitizeName(raw: string): string {
  const cleaned = raw.replace(/[^\p{L}\p{N}\-_. ]/gu, "");
  const trimmed = cleaned.trim();
  return trimmed === "" ? "Untitled" : trimmed;
}