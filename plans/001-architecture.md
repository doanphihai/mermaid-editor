# Plan 001 — Mermaid Editor: Architecture & Implementation

## Goal
A desktop Mermaid diagram editor (Tauri 2) matching the provided screenshots:
- **Home screen**: table of saved diagrams (Name / Space / Owner / Modified), warm off-white theme.
- **Main screen**: split-pane editor — CodeMirror code editor with line numbers (left), live rendered diagram preview (right), top toolbar.

## Stack
- **Shell**: Tauri 2 (Rust backend, WebView2 frontend).
- **Frontend**: React 18 + TypeScript + Vite.
- **Editor**: CodeMirror 6 (`@codemirror/state|view|language|commands|search`) with a custom Mermaid `StreamLanguage` (keywords, strings, comments, arrows).
- **Rendering**: `mermaid` v11, rendered client-side into the preview pane.
- **Persistence**: plain `.mmd` files in a workspace folder (default: `%APPDATA%/mermaid-editor/workspace`), folder selectable via `tauri-plugin-dialog`.

## Backend (Rust) commands
| Command | Purpose |
|---|---|
| `list_diagrams(folder)` | Walk folder recursively for `*.mmd`, return `{name, path, space, modified, size, diagram_type}` |
| `read_diagram(path)` | File content as String |
| `save_diagram(path, content)` | Write file (create parent dirs) |
| `create_diagram(folder, name, content)` | Create new file, return path |
| `delete_diagram(path)` | Remove file |
| `rename_diagram(path, new_name)` | Rename, return new path |
| `pick_folder()` | Dialog to choose workspace folder |
| `default_workspace()` | App-data workspace path (created if missing) |

`diagram_type` is detected from the first non-comment/non-empty line (`flowchart`, `graph`, `sequencediagram`, `classdiagram`, `statediagram`, `erd iagram`, `journey`, `gantt`, `pie`, ...).

## Frontend structure
```
src/
  main.tsx            # entry
  App.tsx             # view switch: home | editor
  types.ts            # shared types (DiagramMeta, etc.)
  lib/tauri.ts        # typed invoke wrappers
  lib/mermaid.ts      # render(diagram, container) with error capture
  lib/debounce.ts     # trailing debounce (perf: avoid render storm)
  components/Home.tsx       # table + toolbar (New, Open folder, Delete, Rename)
  components/Editor.tsx     # split pane + toolbar (Save, Export PNG/SVG, type badge)
  components/CodeEditor.tsx # CodeMirror 6 wrapper, mermaid language
  components/Preview.tsx    # mermaid render target, zoom controls
  styles.css          # theme matching screenshots (warm bg #FBFAF7, panel #F4F4F1)
```

## Performance decisions
1. **Debounced render** (150 ms trailing) — mermaid.parse+render is the hot path; typing must not re-render per keystroke.
2. **Render only on content change** — skip when text unchanged.
3. **Error isolation** — render errors shown in a banner instead of crashing the pane.
4. **Lazy list** — home table is fine for hundreds of files; no virtualization needed at this scale.
5. Rust side: single-pass recursive walk, no re-reads for listing (stat only).

## Testing strategy
- **Rust unit tests** (`src-tauri/src/lib.rs #[cfg(test)]`): diagram-type detection, path safety (no traversal outside workspace), rename/create/delete against a temp dir.
- **Frontend unit tests** (vitest): debounce behavior, mermaid type detection mirror, file-name sanitization.
- **Build verification**: `npm run build` (tsc + vite), `cargo test`, `cargo build`.
- **Manual smoke**: launch `npm run tauri dev`, verify home list, open/create, edit → preview updates, save, export.

## Milestones
1. Scaffold (package.json, vite, tauri.conf, Rust lib) — done when `cargo check` + `npm run build` pass.
2. Home view + backend commands.
3. Editor view (CodeMirror + mermaid preview).
4. Tests + polish + verification run.

## Verification results (2026-12-12)
- **Frontend build**: `npm run build` (tsc + vite) — ✓ built, 228 packages, only chunk-size warnings.
- **Frontend tests**: `npx vitest run` — 2/2 passing (`src/lib/debounce.test.ts`).
- **Rust tests**: `cargo test --lib` — 7/7 passing (type detection ×5, safe_join traversal, list/create/read/rename/delete round-trip).
- **Rust build**: `cargo build` — dev profile compiles clean.
- **Smoke test**: `target\debug\mermaid-editor.exe` launches, process stays alive, killed cleanly.

### Fixes applied during verification
1. `safe_join` compared a raw candidate path against a Windows `\\?\`-canonicalized root, so every create/rename failed with "path escapes workspace". Now canonicalizes the nearest existing ancestor and re-appends the missing tail (`canonicalize_existing`).
2. Test called `walk` as if it returned a Vec; it fills one in place.
3. Missing `use tauri::Manager` for `app.path()`.
4. Typo `"erd iagram"` in the known-types table.