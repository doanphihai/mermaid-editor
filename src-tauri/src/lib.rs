//! Mermaid Editor — Tauri backend.
//!
//! All diagram storage is plain `.mmd` files inside a workspace folder.
//! Commands are thin wrappers over `std::fs` so the frontend can be tested
//! independently and the backend stays trivial to reason about.

use serde::{Deserialize, Serialize};
use std::fs;
use std::path::{Path, PathBuf};
use std::time::UNIX_EPOCH;
use tauri::Manager;

/// Metadata for one diagram file, shown in the Home table.
#[derive(Serialize, Deserialize, Clone)]
pub struct DiagramMeta {
    /// File stem (name without extension).
    pub name: String,
    /// Absolute path on disk.
    pub path: String,
    /// Folder relative to the workspace root — mirrors the "Space" column.
    pub space: String,
    /// Last modified time as Unix seconds.
    pub modified: u64,
    /// File size in bytes.
    pub size: u64,
    /// Detected mermaid diagram type (e.g. "flowchart", "erDiagram").
    pub diagram_type: String,
    /// Where the row came from: "workspace" (listed folder) or "local"
    /// (a file opened from disk, plan 031). Home marks local rows.
    pub origin: String,
}

/// Detect the mermaid diagram type from source text.
///
/// Scans the first non-empty, non-comment line and matches it against the
/// known diagram headers. Returns `"unknown"` when nothing matches — the
/// Home table still lists the file either way.
pub fn detect_diagram_type(source: &str) -> String {
    for line in source.lines() {
        let t = line.trim();
        if t.is_empty() || t.starts_with("%%") {
            continue;
        }
        // Strip a leading frontmatter block opener if present.
        let lower = t.to_lowercase();
        let known = [
            ("flowchart", "flowchart"),
            ("graph ", "flowchart"),
            ("sequencediagram", "sequence"),
            ("classdiagram", "class"),
            ("statediagram", "state"),
            ("statemachine", "state"),
            ("erdiagram", "er"),
            ("journey", "journey"),
            ("gantt", "gantt"),
            ("pie", "pie"),
            ("quasmindmap", "mindmap"),
            ("mindmap", "mindmap"),
            ("timeline", "timeline"),
            ("sankey", "sankey"),
            ("xychart", "xychart"),
            ("block", "block"),
            ("packet", "packet"),
            ("kanban", "kanban"),
        ];
        for (prefix, kind) in known {
            if lower.starts_with(prefix) {
                return kind.to_string();
            }
        }
        // First meaningful line that matches nothing → stop looking.
        return "unknown".to_string();
    }
    "unknown".to_string()
}

/// Sanitize a user-supplied diagram name into a safe file stem.
///
/// Keeps letters, digits, `-`, `_`, spaces and dots; trims the rest.
/// Empty result falls back to "Untitled".
pub fn sanitize_name(raw: &str) -> String {
    let cleaned: String = raw
        .chars()
        .filter(|c| c.is_alphanumeric() || *c == '-' || *c == '_' || *c == ' ' || *c == '.')
        .collect();
    let trimmed = cleaned.trim().to_string();
    if trimmed.is_empty() {
        "Untitled".to_string()
    } else {
        trimmed
    }
}

/// Resolve a workspace-relative path, rejecting traversal outside the root.
///
/// Perf note: pure string/path math, no I/O beyond canonicalize — safe to
/// call per entry while listing hundreds of files.
fn safe_join(root: &Path, rel: &str) -> Result<PathBuf, String> {
    let candidate = root.join(rel);
    let root_abs = root.canonicalize().unwrap_or_else(|_| root.to_path_buf());
    // The candidate may not exist yet (create/rename), so canonicalize the
    // nearest existing ancestor and re-append the missing tail. On Windows
    // canonicalize yields `\\?\`-prefixed paths, so comparing a raw candidate
    // against a canonical root would always fail.
    let cand_abs =
        canonicalize_existing(&candidate).ok_or_else(|| format!("path escapes workspace: {rel}"))?;
    if !cand_abs.starts_with(&root_abs) {
        return Err(format!("path escapes workspace: {rel}"));
    }
    Ok(cand_abs)
}

/// Canonicalize `p` even when it does not exist yet, by walking up to the
/// deepest existing ancestor and re-appending the missing components.
fn canonicalize_existing(p: &Path) -> Option<PathBuf> {
    let mut missing: Vec<std::ffi::OsString> = Vec::new();
    let mut cur = p;
    loop {
        if let Ok(c) = cur.canonicalize() {
            let mut out = c;
            for m in missing.iter().rev() {
                out.push(m);
            }
            return Some(out);
        }
        let parent = cur.parent()?;
        if let Some(name) = cur.file_name() {
            missing.push(name.to_os_string());
        }
        cur = parent;
    }
}

/// Recursively list every `*.mmd` / `*.mermaid` file under `folder`.
///
/// Perf note: one `read_dir` per directory and one small content read per
/// file (needed for the Type column) — still a single O(files) pass.
fn walk(folder: &Path, out: &mut Vec<DiagramMeta>, root: &Path) {
    let Ok(entries) = fs::read_dir(folder) else {
        return;
    };
    for entry in entries.flatten() {
        let path = entry.path();
        let Ok(meta) = entry.metadata() else { continue };
        if meta.is_dir() {
            walk(&path, out, root);
        } else if path
            .extension()
            .is_some_and(|e| e.eq_ignore_ascii_case("mmd") || e.eq_ignore_ascii_case("mermaid"))
        {
            let rel = path
                .strip_prefix(root)
                .unwrap_or(&path)
                .to_string_lossy()
                .replace('\\', "/");
            let modified = meta
                .modified()
                .ok()
                .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
                .map(|d| d.as_secs())
                .unwrap_or(0);
            let name = path
                .file_stem()
                .map(|s| s.to_string_lossy().to_string())
                .unwrap_or_else(|| "Untitled".into());
            // Read the source so the Home table can show the detected type.
            // A read failure must not drop the row — the file still exists.
            let diagram_type = fs::read_to_string(&path)
                .map(|s| detect_diagram_type(&s))
                .unwrap_or_else(|_| "unknown".to_string());
            out.push(DiagramMeta {
                name,
                path: path.to_string_lossy().to_string(),
                space: rel.rsplit_once('/').map(|(d, _)| d.to_string()).unwrap_or_default(),
                modified,
                size: meta.len(),
                diagram_type,
                origin: "workspace".to_string(),
            });
        }
    }
}

#[tauri::command]
fn default_workspace(app: tauri::AppHandle) -> Result<String, String> {
    let dir = app
        .path()
        .app_data_dir()
        .map_err(|e| e.to_string())?
        .join("workspace");
    fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    Ok(dir.to_string_lossy().to_string())
}

#[tauri::command]
fn list_diagrams(folder: String) -> Result<Vec<DiagramMeta>, String> {
    let root = PathBuf::from(&folder);
    if !root.is_dir() {
        return Err(format!("not a directory: {folder}"));
    }
    let mut out = Vec::new();
    walk(&root, &mut out, &root);
    // Newest first — matches the screenshot ordering intent.
    out.sort_by(|a, b| b.modified.cmp(&a.modified));
    Ok(out)
}

#[tauri::command]
fn read_diagram(path: String) -> Result<String, String> {
    fs::read_to_string(&path).map_err(|e| format!("{path}: {e}"))
}

#[tauri::command]
fn save_diagram(path: String, content: String) -> Result<(), String> {
    let p = PathBuf::from(&path);
    if let Some(parent) = p.parent() {
        fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    fs::write(&p, content).map_err(|e| format!("{path}: {e}"))
}

#[tauri::command]
fn create_diagram(folder: String, name: String, content: String) -> Result<String, String> {
    let stem = sanitize_name(&name);
    let path = safe_join(Path::new(&folder), &format!("{stem}.mmd"))?;
    if path.exists() {
        return Err(format!("already exists: {}", path.display()));
    }
    fs::write(&path, content).map_err(|e| e.to_string())?;
    Ok(path.to_string_lossy().to_string())
}

#[tauri::command]
fn delete_diagram(path: String) -> Result<(), String> {
    fs::remove_file(&path).map_err(|e| format!("{path}: {e}"))
}

#[tauri::command]
fn rename_diagram(path: String, new_name: String) -> Result<String, String> {
    let p = PathBuf::from(&path);
    let stem = sanitize_name(&new_name);
    let new_path = p
        .with_file_name(format!("{stem}.mmd"));
    if new_path.exists() {
        return Err(format!("already exists: {}", new_path.display()));
    }
    fs::rename(&p, &new_path).map_err(|e| format!("{path}: {e}"))?;
    Ok(new_path.to_string_lossy().to_string())
}

/// Resolve (and create) the persistent log file location.
///
/// Lives next to the workspace under the app data dir so a trace survives a
/// window close and can be inspected after the fact.
fn log_path(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    let dir = app.path().app_data_dir().map_err(|e| e.to_string())?;
    fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    Ok(dir.join("editor.log"))
}

/// Append one timestamped line to the log.
///
/// The frontend fires this per render/read so "Syntax error in text" (and any
/// other failure) leaves a durable trace of the exact input and outcome.
#[tauri::command]
fn append_log(app: tauri::AppHandle, line: String) -> Result<(), String> {
    use std::io::Write;
    let path = log_path(&app)?;
    let ts = std::time::SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis())
        .unwrap_or(0);
    let mut f = fs::OpenOptions::new()
        .create(true)
        .append(true)
        .open(&path)
        .map_err(|e| e.to_string())?;
    writeln!(f, "[{ts}] {line}").map_err(|e| e.to_string())
}

/// Return the log contents (optionally only the trailing `max_bytes`).
#[tauri::command]
fn read_log(app: tauri::AppHandle, max_bytes: Option<u64>) -> Result<String, String> {
    let path = log_path(&app)?;
    let content = fs::read_to_string(&path).unwrap_or_default();
    match max_bytes {
        Some(max) if content.len() > max as usize => {
            // Slice on a char boundary so we never split a UTF-8 sequence.
            let start = content.len() - max as usize;
            let mut i = start;
            while i < content.len() && !content.is_char_boundary(i) {
                i += 1;
            }
            Ok(content[i..].to_string())
        }
        _ => Ok(content),
    }
}

/// Write raw bytes to `path` (SVG/PNG export, plan 030). The frontend sends
/// the bytes as a number array over invoke; writing them raw keeps SVG and
/// PNG on one code path with no base64 round-trip.
#[tauri::command]
fn save_export(path: String, data: Vec<u8>) -> Result<(), String> {
    fs::write(&path, data).map_err(|e| format!("{path}: {e}"))
}

/// Cap on the recent-open list (plan 031).
const RECENT_CAP: usize = 20;

/// Record `path` at the front of the recent list: drop any existing equal
/// entry first, then truncate to `cap`. Pure so it is unit-testable.
fn note_path(list: &mut Vec<String>, path: &str, cap: usize) {
    list.retain(|p| p != path);
    list.insert(0, path.to_string());
    list.truncate(cap);
}

/// Resolve (and create) the recent-open list file location (plan 031).
fn recent_path(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    let dir = app.path().app_data_dir().map_err(|e| e.to_string())?;
    fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    Ok(dir.join("recent_files.json"))
}

/// Load the recent-open list; a missing or corrupt file reads as empty.
fn load_recent(app: &tauri::AppHandle) -> Vec<String> {
    let Ok(path) = recent_path(app) else { return Vec::new() };
    fs::read_to_string(&path)
        .ok()
        .and_then(|s| serde_json::from_str(&s).ok())
        .unwrap_or_default()
}

fn store_recent(app: &tauri::AppHandle, list: &[String]) -> Result<(), String> {
    let path = recent_path(app)?;
    let json = serde_json::to_string(list).map_err(|e| e.to_string())?;
    fs::write(&path, json).map_err(|e| e.to_string())
}

/// Remember a file opened from disk so Home can list it (plan 031).
#[tauri::command]
fn note_opened_file(app: tauri::AppHandle, path: String) -> Result<(), String> {
    let mut list = load_recent(&app);
    note_path(&mut list, &path, RECENT_CAP);
    store_recent(&app, &list)
}

/// Drop one entry from the recent list; the file itself is untouched.
#[tauri::command]
fn forget_recent_file(app: tauri::AppHandle, path: String) -> Result<(), String> {
    let mut list = load_recent(&app);
    list.retain(|p| p != &path);
    store_recent(&app, &list)
}

/// List recent-open files as Home rows, newest first (plan 031). Paths that
/// no longer exist are skipped; each row is marked `origin: "local"`.
#[tauri::command]
fn list_recent_files(app: tauri::AppHandle) -> Result<Vec<DiagramMeta>, String> {
    let mut out = Vec::new();
    for path in load_recent(&app) {
        let p = PathBuf::from(&path);
        let Ok(meta) = fs::metadata(&p) else { continue };
        let modified = meta
            .modified()
            .ok()
            .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
            .map(|d| d.as_secs())
            .unwrap_or(0);
        let name = p
            .file_stem()
            .map(|s| s.to_string_lossy().to_string())
            .unwrap_or_else(|| "Untitled".into());
        let diagram_type = fs::read_to_string(&p)
            .map(|s| detect_diagram_type(&s))
            .unwrap_or_else(|_| "unknown".to_string());
        let space = p
            .parent()
            .map(|d| d.to_string_lossy().to_string())
            .unwrap_or_default();
        out.push(DiagramMeta {
            name,
            path,
            space,
            modified,
            size: meta.len(),
            diagram_type,
            origin: "local".to_string(),
        });
    }
    Ok(out)
}

pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .invoke_handler(tauri::generate_handler![
            default_workspace,
            list_diagrams,
            read_diagram,
            save_diagram,
            create_diagram,
            delete_diagram,
            rename_diagram,
            append_log,
            read_log,
            save_export,
            note_opened_file,
            list_recent_files,
            forget_recent_file
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn detects_flowchart() {
        assert_eq!(detect_diagram_type("flowchart TD\n  A-->B"), "flowchart");
        assert_eq!(detect_diagram_type("graph LR\n X->Y"), "flowchart");
    }

    #[test]
    fn detects_er_and_sequence() {
        assert_eq!(
            detect_diagram_type("erDiagram\n CUSTOMER ||--o{ ORDER : places"),
            "er"
        );
        assert_eq!(detect_diagram_type("sequenceDiagram\n A->>B: hi"), "sequence");
    }

    #[test]
    fn skips_comments_and_blank_lines() {
        assert_eq!(
            detect_diagram_type("\n%% comment\n\nclassDiagram\n A --|> B"),
            "class"
        );
    }

    #[test]
    fn unknown_for_garbage() {
        assert_eq!(detect_diagram_type("hello world"), "unknown");
        assert_eq!(detect_diagram_type(""), "unknown");
    }

    #[test]
    fn sanitizes_names() {
        assert_eq!(sanitize_name("my diagram!"), "my diagram");
        assert_eq!(sanitize_name("a/b\\c"), "abc");
        assert_eq!(sanitize_name("..."), "...");
        assert_eq!(sanitize_name("  "), "Untitled");
    }

    #[test]
    fn lists_and_cruds_files() {
        let dir = std::env::temp_dir().join("mermaid_editor_test_ws");
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(dir.join("sub")).unwrap();
        fs::write(dir.join("a.mmd"), "flowchart TD\n A-->B").unwrap();
        fs::write(dir.join("sub/b.mmd"), "erDiagram\n X ||--o{ Y : has").unwrap();
        // `.mermaid` is a first-class extension too (notes/sample.mermaid).
        fs::write(dir.join("c.mermaid"), "sequenceDiagram\n A->>B: hi").unwrap();
        fs::write(dir.join("ignore.txt"), "nope").unwrap();

        let mut list = Vec::new();
        walk(&dir, &mut list, &dir);
        list.sort_by(|a, b| a.name.cmp(&b.name));
        assert_eq!(list.len(), 3);
        assert_eq!(list[0].name, "a");
        assert_eq!(list[0].space, "");
        assert_eq!(list[0].diagram_type, "flowchart");
        assert_eq!(list[1].name, "b");
        assert_eq!(list[1].space, "sub");
        assert_eq!(list[1].diagram_type, "er");
        assert_eq!(list[2].name, "c");
        assert_eq!(list[2].diagram_type, "sequence");

        // create / rename / delete round-trip
        let p = safe_join(&dir, "new.mmd").unwrap();
        fs::write(&p, "pie\n \"x\": 1").unwrap();
        assert!(p.exists());
        let renamed = dir.join("renamed.mmd");
        fs::rename(&p, &renamed).unwrap();
        assert!(renamed.exists());
        fs::remove_file(&renamed).unwrap();
        assert!(!renamed.exists());

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn safe_join_rejects_traversal() {
        let dir = std::env::temp_dir().join("mermaid_editor_test_trav");
        fs::create_dir_all(&dir).unwrap();
        assert!(safe_join(&dir, "ok.mmd").is_ok());
        assert!(safe_join(&dir, "../evil.mmd").is_err());
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn note_path_dedupes_front_inserts_and_caps() {
        let mut list = vec!["b".to_string(), "c".to_string()];
        note_path(&mut list, "a", 20);
        assert_eq!(list, vec!["a", "b", "c"]);
        // Re-opening an existing path moves it to the front, no duplicate.
        note_path(&mut list, "c", 20);
        assert_eq!(list, vec!["c", "a", "b"]);
        // Cap truncates from the tail.
        let mut small = vec!["x".to_string(), "y".to_string(), "z".to_string()];
        note_path(&mut small, "w", 2);
        assert_eq!(small, vec!["w", "x"]);
    }
}