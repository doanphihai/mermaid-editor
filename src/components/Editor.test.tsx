// @vitest-environment jsdom
/// File load/save + autosave tests for the Editor (plan 018).
/// mermaid, CodeMirror and the Tauri bridge are mocked; only the file
/// behaviour (load on mount, 400 ms debounced autosave, manual save,
/// Open…, unmount flush) is under test.
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act } from "react";
import { createRoot } from "react-dom/client";

const SAMPLE = "flowchart TD\n  A[Start] --> B[End]\n";
const PATH = "C:\\ws\\diagram.mmd";

vi.mock("../lib/tauri", () => ({
  readDiagram: vi.fn(() => Promise.resolve(SAMPLE)),
  saveDiagram: vi.fn(() => Promise.resolve()),
}));

vi.mock("../lib/filedialog", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../lib/filedialog")>();
  return { ...actual, pickMermaidFile: vi.fn() };
});

vi.mock("../lib/logger", () => ({
  log: vi.fn(),
  describeSource: vi.fn(() => "…"),
  setLogging: vi.fn(),
}));

vi.mock("../lib/export", () => ({
  exportDiagram: vi.fn(() => Promise.resolve()),
}));

vi.mock("./CodeEditor", () => ({
  // Minimal stand-in: a textarea that forwards every change upward.
  CodeEditor: ({ value, onChange }: { value: string; onChange: (v: string) => void }) => (
    <textarea
      data-testid="code"
      value={value}
      onChange={(e) => onChange(e.target.value)}
    />
  ),
}));

vi.mock("./Preview", () => ({
  Preview: () => <div className="preview-body" />,
}));

import { Editor, AUTOSAVE_MS, RELOAD_POLL_MS } from "./Editor";
import { readDiagram, saveDiagram } from "../lib/tauri";
import { pickMermaidFile } from "../lib/filedialog";
import { exportDiagram } from "../lib/export";

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const readMock = vi.mocked(readDiagram);
const saveMock = vi.mocked(saveDiagram);
const pickMock = vi.mocked(pickMermaidFile);
const exportMock = vi.mocked(exportDiagram);

function mount(onOpenFile = vi.fn()) {
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  act(() => {
    root.render(
      <Editor path={PATH} name="diagram" onBack={vi.fn()} onOpenFile={onOpenFile} />
    );
  });
  return {
    container,
    onOpenFile,
    textarea: () => container.querySelector<HTMLTextAreaElement>("[data-testid=code]")!,
    saveButton: () => [...container.querySelectorAll("button")].find((b) => b.textContent === "Save")!,
    openButton: () => [...container.querySelectorAll("button")].find((b) => b.textContent === "Open…")!,
    toolbarButton: (label: string) =>
      [...container.querySelectorAll("button")].find((b) => b.textContent === label)!,
    unmount: () => act(() => root.unmount()),
    dispose: () => { act(() => root.unmount()); container.remove(); },
  };
}

/// Type into the editor, firing the mocked CodeEditor's onChange.
function edit(m: ReturnType<typeof mount>, text: string) {
  act(() => {
    const ta = m.textarea();
    // Native setter + input event so React sees the change.
    const setter = Object.getOwnPropertyDescriptor(
      window.HTMLTextAreaElement.prototype, "value"
    )!.set!;
    setter.call(ta, text);
    ta.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

beforeEach(() => {
  vi.useFakeTimers();
  readMock.mockClear();
  // Restore the default disk content: tests that override it with
  // mockResolvedValue would otherwise leak into later tests (mockClear
  // keeps the implementation).
  readMock.mockResolvedValue(SAMPLE);
  saveMock.mockClear();
  pickMock.mockReset();
  exportMock.mockClear();
});

afterEach(() => {
  vi.useRealTimers();
});

describe("Editor file load/save", () => {
  it("loads the file on mount", async () => {
    const m = mount();
    await act(async () => { await Promise.resolve(); });
    expect(readMock).toHaveBeenCalledWith(PATH);
    expect(m.textarea().value).toBe(SAMPLE);
    m.dispose();
  });

  it("autosaves 400 ms after the last edit, not before", async () => {
    const m = mount();
    await act(async () => { await Promise.resolve(); });
    edit(m, SAMPLE + "C[x]\n");
    expect(saveMock).not.toHaveBeenCalled();
    await act(async () => { await vi.advanceTimersByTimeAsync(AUTOSAVE_MS - 1); });
    expect(saveMock).not.toHaveBeenCalled();
    await act(async () => { await vi.advanceTimersByTimeAsync(1); });
    expect(saveMock).toHaveBeenCalledTimes(1);
    expect(saveMock).toHaveBeenCalledWith(PATH, SAMPLE + "C[x]\n");
    m.dispose();
  });

  it("debounces a burst of edits into a single save", async () => {
    const m = mount();
    await act(async () => { await Promise.resolve(); });
    edit(m, "v1\n");
    await act(async () => { await vi.advanceTimersByTimeAsync(200); });
    edit(m, "v2\n");
    await act(async () => { await vi.advanceTimersByTimeAsync(200); });
    edit(m, "v3\n");
    expect(saveMock).not.toHaveBeenCalled();
    await act(async () => { await vi.advanceTimersByTimeAsync(AUTOSAVE_MS); });
    expect(saveMock).toHaveBeenCalledTimes(1);
    expect(saveMock).toHaveBeenCalledWith(PATH, "v3\n");
    m.dispose();
  });

  it("manual Save writes immediately and clears dirty", async () => {
    const m = mount();
    await act(async () => { await Promise.resolve(); });
    edit(m, "manual\n");
    expect(m.container.querySelector(".dirty")).toBeTruthy();
    await act(async () => { m.saveButton().click(); });
    expect(saveMock).toHaveBeenCalledWith(PATH, "manual\n");
    expect(m.container.querySelector(".dirty")).toBeNull();
    // The pending autosave timer must not fire a second write.
    await act(async () => { await vi.advanceTimersByTimeAsync(AUTOSAVE_MS * 2); });
    expect(saveMock).toHaveBeenCalledTimes(1);
    m.dispose();
  });

  it("preserves the file's CRLF line endings on save", async () => {
    // A CRLF file: CodeMirror buffers it as LF, but the write must re-apply
    // CRLF so an untouched round-trip is byte-identical (the "invisible
    // characters" regression).
    const crlf = SAMPLE.replace(/\n/g, "\r\n");
    readMock.mockResolvedValueOnce(crlf);
    const m = mount();
    await act(async () => { await Promise.resolve(); });
    // The buffer shown in the editor is the LF-normalised form.
    expect(m.textarea().value).toBe(SAMPLE);
    edit(m, SAMPLE + "C[x]\n");
    await act(async () => { m.saveButton().click(); });
    expect(saveMock).toHaveBeenCalledWith(
      PATH,
      (SAMPLE + "C[x]\n").replace(/\n/g, "\r\n")
    );
    m.dispose();
  });

  it("Open… forwards the picked path", async () => {
    pickMock.mockResolvedValue("D:\\other\\b.mmd");
    const m = mount();
    await act(async () => { await Promise.resolve(); });
    await act(async () => { m.openButton().click(); });
    expect(m.onOpenFile).toHaveBeenCalledWith("D:\\other\\b.mmd");
    m.dispose();
  });

  it("Open… does nothing when the dialog is cancelled", async () => {
    pickMock.mockResolvedValue(null);
    const m = mount();
    await act(async () => { await Promise.resolve(); });
    await act(async () => { m.openButton().click(); });
    expect(m.onOpenFile).not.toHaveBeenCalled();
    m.dispose();
  });

  it("flushes a pending dirty buffer on unmount", async () => {
    const m = mount();
    await act(async () => { await Promise.resolve(); });
    edit(m, "pending\n");
    // Unmount before the 400 ms window elapses.
    m.unmount();
    expect(saveMock).toHaveBeenCalledTimes(1);
    expect(saveMock).toHaveBeenCalledWith(PATH, "pending\n");
  });

  it("does not flush when the buffer is clean", async () => {
    const m = mount();
    await act(async () => { await Promise.resolve(); });
    m.unmount();
    expect(saveMock).not.toHaveBeenCalled();
  });
});

describe("Editor auto-reload (plan 033)", () => {
  const NEXT = "flowchart TD\n  A[Start] --> B[End]\n  B --> C[New]\n";

  it("reloads silently when the buffer is clean", async () => {
    const m = mount();
    await act(async () => { await Promise.resolve(); });
    readMock.mockResolvedValue(NEXT);
    await act(async () => { await vi.advanceTimersByTimeAsync(RELOAD_POLL_MS); });
    expect(m.textarea().value).toBe(NEXT);
    expect(m.container.querySelector(".disk-banner")).toBeNull();
    m.dispose();
  });

  it("unchanged disk content is a no-op", async () => {
    const m = mount();
    await act(async () => { await Promise.resolve(); });
    await act(async () => { await vi.advanceTimersByTimeAsync(RELOAD_POLL_MS * 3); });
    expect(m.textarea().value).toBe(SAMPLE);
    expect(m.container.querySelector(".disk-banner")).toBeNull();
    m.dispose();
  });

  it("shows the banner and keeps edits when the buffer is dirty", async () => {
    const m = mount();
    await act(async () => { await Promise.resolve(); });
    edit(m, SAMPLE + "mine\n");
    readMock.mockResolvedValue(NEXT);
    await act(async () => { await vi.advanceTimersByTimeAsync(RELOAD_POLL_MS); });
    expect(m.container.querySelector(".disk-banner")).toBeTruthy();
    expect(m.textarea().value).toBe(SAMPLE + "mine\n");
    m.dispose();
  });

  it("Reload discards edits and loads the disk content", async () => {
    const m = mount();
    await act(async () => { await Promise.resolve(); });
    edit(m, "mine\n");
    readMock.mockResolvedValue(NEXT);
    await act(async () => { await vi.advanceTimersByTimeAsync(RELOAD_POLL_MS); });
    await act(async () => { m.toolbarButton("Reload").click(); });
    expect(m.textarea().value).toBe(NEXT);
    expect(m.container.querySelector(".dirty")).toBeNull();
    expect(m.container.querySelector(".disk-banner")).toBeNull();
    m.dispose();
  });

  it("Keep editing dismisses the banner until the next change", async () => {
    const m = mount();
    await act(async () => { await Promise.resolve(); });
    edit(m, "mine\n");
    readMock.mockResolvedValue(NEXT);
    await act(async () => { await vi.advanceTimersByTimeAsync(RELOAD_POLL_MS); });
    await act(async () => { m.toolbarButton("Keep editing").click(); });
    expect(m.container.querySelector(".disk-banner")).toBeNull();
    // Further polls with the same content must not re-arm the banner.
    await act(async () => { await vi.advanceTimersByTimeAsync(RELOAD_POLL_MS * 2); });
    expect(m.container.querySelector(".disk-banner")).toBeNull();
    m.dispose();
  });

  it("the app's own save does not raise the banner", async () => {
    const m = mount();
    await act(async () => { await Promise.resolve(); });
    edit(m, "mine\n");
    await act(async () => { m.saveButton().click(); });
    readMock.mockResolvedValue("mine\n");
    await act(async () => { await vi.advanceTimersByTimeAsync(RELOAD_POLL_MS * 2); });
    expect(m.container.querySelector(".disk-banner")).toBeNull();
    m.dispose();
  });
});

describe("Editor export (plan 030)", () => {
  it("Export SVG hands the preview element to exportDiagram", async () => {
    const m = mount();
    await act(async () => { await Promise.resolve(); });
    await act(async () => { m.toolbarButton("Export SVG").click(); });
    expect(exportMock).toHaveBeenCalledWith(
      document.querySelector(".preview-body"),
      false,
      "diagram"
    );
    m.dispose();
  });

  it("Export PNG passes asPng = true", async () => {
    const m = mount();
    await act(async () => { await Promise.resolve(); });
    await act(async () => { m.toolbarButton("Export PNG").click(); });
    expect(exportMock).toHaveBeenCalledWith(
      document.querySelector(".preview-body"),
      true,
      "diagram"
    );
    m.dispose();
  });
});