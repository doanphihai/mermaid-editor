import { describe, it, expect } from "vitest";
import { detectEol, toEol } from "./eol";

describe("detectEol", () => {
  it("reports LF for an LF-only file", () => {
    expect(detectEol("a\nb\nc\n")).toBe("\n");
  });

  it("reports CRLF when any CRLF is present", () => {
    expect(detectEol("a\r\nb\r\nc\r\n")).toBe("\r\n");
  });

  it("reports CRLF for a mixed file that contains at least one CRLF", () => {
    expect(detectEol("a\r\nb\nc\r\n")).toBe("\r\n");
  });

  it("treats an empty file as LF", () => {
    expect(detectEol("")).toBe("\n");
  });

  it("treats a CR-only file as LF (normalised on write)", () => {
    expect(detectEol("a\rb\rc")).toBe("\n");
  });

  it("ignores a lone CR that is not part of CRLF", () => {
    expect(detectEol("a\rb\nc")).toBe("\n");
  });
});

describe("toEol", () => {
  it("is idempotent for LF", () => {
    const s = "a\nb\nc\n";
    expect(toEol(s, "\n")).toBe(s);
  });

  it("expands LF to CRLF", () => {
    expect(toEol("a\nb\n", "\r\n")).toBe("a\r\nb\r\n");
  });

  it("collapses a stray CR before expanding (no doubled CR)", () => {
    // A lone CR is a line break to CodeMirror; it must not survive as CR.
    expect(toEol("a\rb\n", "\r\n")).toBe("a\r\nb\r\n");
    // Two consecutive breaks stay two breaks, never "\r\r".
    expect(toEol("a\r\rb\n", "\r\n")).toBe("a\r\n\r\nb\r\n");
  });

  it("never leaves a bare LF when targeting CRLF", () => {
    const out = toEol("x\ny\nz", "\r\n");
    expect(out).toBe("x\r\ny\r\nz");
    expect(out.split("\r\n").join("")).not.toContain("\n");
  });

  it("handles the empty string", () => {
    expect(toEol("", "\r\n")).toBe("");
    expect(toEol("", "\n")).toBe("");
  });

  it("preserves a trailing newline", () => {
    expect(toEol("a\n", "\r\n")).toBe("a\r\n");
  });
});

describe("round-trip", () => {
  it("detectEol(toEol(x, eol)) === eol for a CRLF file", () => {
    const orig = "erDiagram\r\n  A ||--o{ B : has\r\n";
    const buffer = orig.replace(/\r\n/g, "\n"); // CodeMirror normalises.
    const written = toEol(buffer, detectEol(orig));
    expect(written).toBe(orig);
    expect(detectEol(written)).toBe(detectEol(orig));
  });

  it("an LF file round-trips byte-identically", () => {
    const orig = "erDiagram\n  A ||--o{ B : has\n";
    const written = toEol(orig, detectEol(orig));
    expect(written).toBe(orig);
  });
});