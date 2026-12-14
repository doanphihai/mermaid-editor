/// Shared types mirroring the Rust backend structs.

export interface DiagramMeta {
  name: string;
  path: string;
  space: string;
  modified: number; // unix seconds
  size: number;
  diagram_type: string;
  /// "workspace" for rows from a listed folder, "local" for files opened
  /// from disk (plan 031).
  origin: string;
}

export type View = { kind: "home" } | { kind: "editor"; path: string; name: string };