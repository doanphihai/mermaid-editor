# Plan 018 — File load/save + 400 ms autosave

## Goal
1. Let the app **open an existing file** from anywhere on disk (not only the
   workspace folder listed on Home) and **save it back** to that same file.
2. **Autosave** the edited file **400 ms after the last edit** (debounced),
   in addition to the existing manual Save button.

## Current state
- Backend (`src-tauri/src/lib.rs`) already exposes `read_diagram(path)` and
  `save_diagram(path, content)` for **arbitrary** paths (no workspace
   restriction), and `save_diagram` creates missing parent dirs. No Rust
   changes needed.
- `Editor.tsx` loads the file on mount (`useEffect [path]`) and has a manual
  Save button gated on `dirty`.
- `Home.tsx` lists only the workspace folder; there is no way to open a file
  outside it.
- `@tauri-apps/plugin-dialog` is already a dependency and `dialog:default` is
  in the capability file; `open()` is already used by Home for folder picking.

## Design

### Shared file-dialog helper — `src/lib/filedialog.ts` (new)
- `pickMermaidFile(): Promise<string | null>` — `open({ multiple: false,
  filters: [Mermaid (*.mmd, *.mermaid), All files (*)] })`; returns the chosen
  path or `null` when cancelled.
- `fileNameOf(path): string` — file stem of a path (name without extension),
  used to label the editor toolbar and Home-opened diagrams.
- Pure path math is unit-tested; the dialog call is thin and mocked in tests.

### Editor — `src/components/Editor.tsx`
- New prop `onOpenFile(path: string): void`. The "Open…" toolbar button calls
  `pickMermaidFile()` and forwards the result; `App` swaps the view to the new
  path (the existing `useEffect [path]` reloads the buffer).
- **Autosave**: `useEffect` on `[source, dirty, path]` — when `dirty` and a
  path exists, arm a `setTimeout(AUTOSAVE_MS = 400)` that runs the same
  `doSave()` as the manual button; the effect cleanup clears the timer, so a
  new edit simply re-arms it (true debounce: save fires 400 ms after the
  *last* keystroke, not per keystroke).
- `doSave()` sets status `"saving"`, calls `saveDiagram`, on success clears
  `dirty` and sets `"saved"`, on failure keeps `dirty` and shows the error.
- **Flush on unmount / pagehide**: a ref holds the latest `{path, source}`;
  on unmount (e.g. ← Home within the 400 ms window) and on `pagehide` (window
  close) a pending dirty buffer is written once, fire-and-forget. This makes
  autosave lossless across navigation and app close.
- Toolbar status span (`.save-status`) shows `Saving…` / `Saved` / error;
  the existing dirty dot and manual Save button stay (Save now also cancels
  the pending timer by saving immediately).

### App — `src/App.tsx`
- `onOpenFile` sets `view = { kind: "editor", path, name: fileNameOf(path) }`.

### Home — `src/components/Home.tsx`
- New "Open file…" header button → `pickMermaidFile()` → `onOpen` with a
  minimal meta (`name: fileNameOf(path)`, other fields empty) so any file on
  disk can be edited, not just workspace ones.

## Tests
- `src/lib/filedialog.test.ts`: `fileNameOf` on Windows/POSIX separators,
  extensions, trailing slashes.
- `src/components/Editor.test.tsx` (jsdom, `vi.mock` for `../lib/tauri`,
  `@tauri-apps/plugin-dialog`, `./CodeEditor`, `./Preview`, fake timers):
  1. mounts → `readDiagram` called, buffer loaded;
  2. edit → dirty; **no** save before 400 ms; save fires at 400 ms with the
     latest source;
  3. second edit re-arms (only one save after the burst);
  4. manual Save saves immediately and clears dirty;
  5. "Open…" → dialog path → `onOpenFile` called with it;
  6. unmount with a pending dirty buffer flushes one `saveDiagram`.
- Rust: unchanged (existing `lists_and_cruds_files` covers read/save round
  trip).

## Verification
- `npx vitest run`, `npx tsc --noEmit`, `npx vite build`, `cargo test --lib`.
- Restart the app; edit a file and confirm `editor.log` shows `save ok`
  ~400 ms after the last keystroke and the file on disk matches.
