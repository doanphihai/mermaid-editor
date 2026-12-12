/// Vitest mirror of the Rust unit tests in src-tauri/src/lib.rs #[cfg(test)].
///
/// Same inputs, same expected outputs — keeps the frontend/backend detection
/// and sanitization logic in lockstep.
import { describe, it, expect } from "vitest";
import { detectType, sanitizeName } from "./detect";

describe("detectType", () => {
  it("detects flowchart", () => {
    expect(detectType("flowchart TD\n  A-->B")).toBe("flowchart");
    expect(detectType("graph LR\n X->Y")).toBe("flowchart");
  });

  it("detects er and sequence", () => {
    expect(detectType("erDiagram\n CUSTOMER ||--o{ ORDER : places")).toBe("er");
    expect(detectType("sequenceDiagram\n A->>B: hi")).toBe("sequence");
  });

  it("skips comments and blank lines", () => {
    expect(detectType("\n%% comment\n\nclassDiagram\n A --|> B")).toBe("class");
  });

  it("returns unknown for garbage", () => {
    expect(detectType("hello world")).toBe("unknown");
    expect(detectType("")).toBe("unknown");
  });
});

describe("sanitizeName", () => {
  it("strips disallowed characters", () => {
    expect(sanitizeName("my diagram!")).toBe("my diagram");
    expect(sanitizeName("a/b\\c")).toBe("abc");
  });

  it("keeps dots and trims whitespace", () => {
    expect(sanitizeName("...")).toBe("...");
  });

  it("falls back to Untitled when empty", () => {
    expect(sanitizeName("  ")).toBe("Untitled");
  });
});