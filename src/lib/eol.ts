/// Line-ending preservation for byte-exact file round-trips.
///
/// CodeMirror 6 normalises every line ending to LF when a document is loaded
/// (CRLF and lone CR both collapse to LF). For a file that originally used
/// CRLF, that would silently rewrite every line on the next save — the
/// "invisible characters" git reports even though the visible text is
/// unchanged. We therefore remember the original style on load and re-apply it
/// on save, so a read → edit → write cycle leaves an untouched file
/// byte-identical.
///
/// Pure string-in/string-out, no imports, unit-tested in `eol.test.ts`.

/// The two line-ending styles we preserve. LF is the CodeMirror canonical
/// form; CRLF is the only other style worth round-tripping (CR-only files are
/// vanishingly rare and normalise to LF, which is acceptable).
export type Eol = "\n" | "\r\n";

/// Detect the line ending a freshly-read file uses. CRLF wins if *any* CRLF is
/// present; otherwise the file is treated as LF. This mirrors what a human
/// would call "the file's line endings" for the overwhelmingly common cases of
/// an all-LF or all-CRLF file.
export function detectEol(text: string): Eol {
  return text.includes("\r\n") ? "\r\n" : "\n";
}

/// Convert an LF-normalised buffer back to `eol`. Idempotent for LF (returns
/// the input untouched). For CRLF it first collapses any stray CR / CRLF to LF
/// (defensive — the buffer should already be LF) then expands every LF to CRLF,
/// so the result never contains a bare CR or a doubled CR.
export function toEol(text: string, eol: Eol): string {
  if (eol === "\n") return text;
  return text.replace(/\r\n?/g, "\n").replace(/\n/g, "\r\n");
}