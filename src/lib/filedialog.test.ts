/// Unit tests for the shared file-dialog helpers (plan 018).
import { describe, it, expect } from "vitest";
import { fileNameOf, baseNameOf } from "./filedialog";

describe("baseNameOf", () => {
  it("extracts the file name from Windows paths", () => {
    expect(baseNameOf("C:\\Users\\user\\notes\\big-er.mermaid")).toBe("big-er.mermaid");
  });
  it("extracts the file name from POSIX paths", () => {
    expect(baseNameOf("/home/u/diagrams/a.mmd")).toBe("a.mmd");
  });
  it("handles a bare file name", () => {
    expect(baseNameOf("a.mmd")).toBe("a.mmd");
  });
  it("strips trailing separators", () => {
    expect(baseNameOf("C:\\dir\\foo.mmd\\")).toBe("foo.mmd");
    expect(baseNameOf("/dir/foo.mmd/")).toBe("foo.mmd");
  });
  it("returns empty for empty input", () => {
    expect(baseNameOf("")).toBe("");
    expect(baseNameOf("   ")).toBe("");
  });
});

describe("fileNameOf", () => {
  it("returns the stem without extension", () => {
    expect(fileNameOf("C:\\Users\\user\\notes\\big-er.mermaid")).toBe("big-er");
    expect(fileNameOf("/home/u/a.mmd")).toBe("a");
  });
  it("keeps dots inside the name", () => {
    expect(fileNameOf("my.diagram.v2.mmd")).toBe("my.diagram.v2");
  });
  it("treats a leading dot as part of the name (.gitignore style)", () => {
    expect(fileNameOf("/dir/.hidden")).toBe(".hidden");
  });
  it("falls back to Untitled for empty paths", () => {
    expect(fileNameOf("")).toBe("Untitled");
    expect(fileNameOf("  ")).toBe("Untitled");
  });
  it("handles paths without an extension", () => {
    expect(fileNameOf("C:\\dir\\README")).toBe("README");
  });
});