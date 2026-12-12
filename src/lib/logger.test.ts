/// Unit tests for the persistent logger's source-description helper.
///
/// Intent: describeSource is what makes "Syntax error in text" debuggable —
/// it must expose length, line endings and invisible characters (BOM, CRLF)
/// so a trace line can be diffed against the file on disk.
import { describe, it, expect } from "vitest";
import { describeSource } from "./logger";

describe("describeSource", () => {
  it("reports length and escaped head for short sources", () => {
    const src = "erDiagram\n  A ||--o| B : has";
    const out = describeSource(src);
    expect(out).toContain(`len=${src.length}`);
    expect(out).toContain("erDiagram");
    // Newlines must be visible as \\n, not literal line breaks.
    expect(out).toContain("\\n");
  });

  it("exposes CRLF and BOM explicitly", () => {
    const out = describeSource("\uFEFFerDiagram\r\nA ||--o| B : has");
    expect(out).toContain("bom=yes"); // BOM flagged (JSON.stringify keeps it literal)
    expect(out).toContain("\\r\\n"); // CRLF visible
    expect(describeSource("erDiagram")).not.toContain("bom=yes");
  });

  it("truncates long sources with a tail marker", () => {
    const long = "x".repeat(500);
    const out = describeSource(long);
    expect(out).toContain("len=500");
    expect(out).toContain("…");
    // Head slice is capped at 300 chars (plus JSON quotes/escapes).
    expect(out.length).toBeLessThan(400);
  });
});