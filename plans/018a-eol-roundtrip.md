# Plan 018a — Byte-exact file round-trip (line-ending preservation)

## Symptom
Editing a file in the app (e.g. delete a line, then restore it) should leave the
file unchanged, but git reported the file as modified with only "invisible
characters" in the diff. Concretely, `notes/big-er.mermaid` showed ` M` in
`git status` while `git diff` was empty.

## Diagnosis
Two independent things were going on:

1. **Stale git stat cache (the immediate ` M`).** The app rewrites the file on
   save, which bumps the mtime even when the content is identical. git's index
   stat cache went stale and `git status` reported ` M` with an empty diff.
   `git update-index --really-refresh` (or a plain `git add`) cleared it. This
   is normal git behaviour, not an app bug.

2. **CodeMirror line-ending normalisation (the real round-trip risk).** The only
   byte transformation in the whole pipeline is CodeMirror 6: on load it
   collapses CRLF and lone CR to LF. The Rust backend is a pure passthrough
   (`fs::read_to_string` / `fs::write`), and BOM / trailing newline / trailing
   spaces are all preserved. So:
   - An **LF** file (like `big-er.mermaid`) round-trips byte-identically — the
     ` M` was purely the stat cache.
   - A **CRLF** file would be silently rewritten to LF on the next save, which
     is exactly the "invisible characters" git would report.

## Fix
Remember the file's original line-ending style on load and re-apply it on every
write, so a read → edit → write cycle is byte-exact for both LF and CRLF.

- New pure module `src/lib/eol.ts`:
  - `detectEol(text)` — CRLF if any CRLF is present, else LF.
  - `toEol(text, eol)` — collapse stray CR/CRLF to LF, then expand LF to the
    target style (idempotent for LF; never emits a bare CR or doubled CR).
- `src/components/Editor.tsx`:
  - `eolRef` captures `detectEol(raw)` on load.
  - `doSave` (manual + autosave) and the unmount/`pagehide` flush both write
    `toEol(src, eolRef.current)` — a single conversion point per writer.

## Verify / Test
- `src/lib/eol.test.ts` — 14 unit tests (detect, expand, collapse, idempotence,
  round-trip for LF and CRLF).
- `src/components/Editor.test.tsx` — new integration test: a CRLF file is
  buffered as LF but saved back as CRLF.
- `tools/eol-verify.ts` — real-file check against `notes/big-er.mermaid`:
  detected LF, round-trip byte-identical (8114 bytes).
- Full suite 98 passed; `tsc --noEmit` clean; `vite build` OK.