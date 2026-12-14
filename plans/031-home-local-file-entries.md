# Plan 031 — Home keeps entries for files opened from disk, marked "local"

## Problem

The Home table only lists diagrams found by walking the workspace folder
(`list_diagrams`). Files opened via "Open file…" (Home) or the editor's
"Open…" button (`App.openFile`) leave no trace: going back to Home makes
them vanish, and there is no way to tell a disk file from a workspace
diagram even when it is listed.

## Design

### Backend (`src-tauri/src/lib.rs`)

- Persist a recent-open list as JSON (`Vec<String>` of absolute paths) in
  the app data dir: `recent_files.json`, newest first, capped at 20.
- Pure helper `note_path(list: &mut Vec<String>, path: &str, cap: usize)` —
  remove any existing equal entry, push to front, truncate to cap. Unit
  tested without an AppHandle.
- Commands:
  - `note_opened_file(app, path)` — load list, `note_path`, write back.
    Fire-and-forget from the frontend; failures must not break opening.
  - `list_recent_files(app) -> Vec<DiagramMeta>` — for each stored path,
    stat + read the file (same type detection as `walk`), build meta with
    `origin: "local"`; paths that no longer exist are skipped. Order =
    recency.
  - `forget_recent_file(app, path)` — remove one entry and write back.
- `DiagramMeta` gains `origin: String` (`"workspace"` from `walk`,
  `"local"` from recent files). TS type mirrored.

### Frontend

- `src/lib/tauri.ts`: `noteOpenFile(path)`, `listRecentFiles()`,
  `forgetRecentFile(path)`.
- `src/App.tsx`: `openFile` calls `noteOpenFile(path)` (caught, ignored)
  before switching view. Home re-lists on mount, so the entry appears when
  the user goes back.
- `src/components/Home.tsx`:
  - On mount also fetch `listRecentFiles()`; merge after workspace items,
    dropping recent paths already present in the workspace list (dedupe by
    path — the editor's Open… can pick a workspace file).
  - Local rows: Space column shows the full parent directory path with a
    `local` badge next to the name, so the origin is unmistakable.
  - Local rows get a single `Forget` action (removes from the recent list,
    does not touch the file); no Rename/Delete (those are workspace ops).

## Tests

- Rust: `note_path` dedupes, front-inserts, caps; `list_recent_files` meta
  building covered indirectly by the existing walk tests' pattern — add a
  test for the meta builder if extracted, otherwise rely on the pure
  helper test.
- New `src/components/Home.test.tsx`: mock `../lib/tauri` +
  `../lib/filedialog`; assert recent entries render with the local badge
  and parent path, workspace+recent dedupe by path, Forget calls
  `forgetRecentFile`.

## Verification

`npx tsc --noEmit`, `npm test`, `npm run build`, `cargo test`; commit
(no big.mermaid artifacts).

## Out of scope

- Drag-and-drop opening, file-system watching, pinning/favourites.