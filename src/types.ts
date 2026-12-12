/// Shared types mirroring the Rust backend structs.

export interface DiagramMeta {
  name: string;
  path: string;
  space: string;
  modified: number; // unix seconds
  size: number;
  diagram_type: string;
}

export type View = { kind: "home" } | { kind: "editor"; path: string; name: string };