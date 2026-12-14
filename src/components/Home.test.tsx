// @vitest-environment jsdom
/// Home screen tests for local-file entries (plan 031). The Tauri bridge
/// and the file dialog are mocked; only the list merge, the "local"
/// marking and the Forget action are under test.
import { describe, it, expect, vi, beforeEach } from "vitest";
import { act } from "react";
import { createRoot } from "react-dom/client";
import type { DiagramMeta } from "../types";

vi.mock("../lib/tauri", () => ({
  defaultWorkspace: vi.fn(() => Promise.resolve("C:\\ws")),
  listDiagrams: vi.fn(() => Promise.resolve([] as DiagramMeta[])),
  listRecentFiles: vi.fn(() => Promise.resolve([] as DiagramMeta[])),
  forgetRecentFile: vi.fn(() => Promise.resolve()),
  createDiagram: vi.fn(),
  deleteDiagram: vi.fn(),
  renameDiagram: vi.fn(),
}));

vi.mock("../lib/filedialog", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../lib/filedialog")>();
  return { ...actual, pickMermaidFile: vi.fn() };
});

import { Home } from "./Home";
import { listDiagrams, listRecentFiles, forgetRecentFile } from "../lib/tauri";

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const listMock = vi.mocked(listDiagrams);
const recentMock = vi.mocked(listRecentFiles);
const forgetMock = vi.mocked(forgetRecentFile);

const WS: DiagramMeta = {
  name: "ws-one", path: "C:\\ws\\ws-one.mmd", space: "", modified: 100,
  size: 10, diagram_type: "flowchart", origin: "workspace",
};
const LOCAL: DiagramMeta = {
  name: "disk-two", path: "D:\\notes\\disk-two.mmd", space: "D:\\notes",
  modified: 200, size: 20, diagram_type: "er", origin: "local",
};

function mount() {
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  act(() => {
    root.render(<Home onOpen={vi.fn()} onOpenFile={vi.fn()} />);
  });
  return {
    container,
    unmount: () => act(() => root.unmount()),
  };
}

beforeEach(() => {
  listMock.mockResolvedValue([]);
  recentMock.mockResolvedValue([]);
  forgetMock.mockClear();
});

describe("Home local-file entries (plan 031)", () => {
  it("renders a recent file with a local badge and its folder", async () => {
    recentMock.mockResolvedValue([LOCAL]);
    const m = mount();
    await act(async () => { await Promise.resolve(); });
    expect(m.container.textContent).toContain("disk-two");
    expect(m.container.querySelector(".local-badge")?.textContent).toBe("local");
    // The Space column shows the full parent folder for local rows.
    expect(m.container.textContent).toContain("D:\\notes");
    m.unmount();
  });

  it("dedupes a recent path that is also a workspace row", async () => {
    listMock.mockResolvedValue([WS]);
    recentMock.mockResolvedValue([{ ...LOCAL, path: WS.path }]);
    const m = mount();
    await act(async () => { await Promise.resolve(); });
    const rows = m.container.querySelectorAll("tbody tr");
    expect(rows.length).toBe(1);
    expect(rows[0].querySelector(".local-badge")).toBeNull();
    m.unmount();
  });

  it("Forget calls forgetRecentFile and drops the row", async () => {
    recentMock.mockResolvedValue([LOCAL]);
    const m = mount();
    await act(async () => { await Promise.resolve(); });
    const btn = [...m.container.querySelectorAll("button")]
      .find((b) => b.textContent === "Forget")!;
    // The Forget handler re-fetches the recent list; simulate it now empty.
    recentMock.mockResolvedValue([]);
    await act(async () => { btn.click(); });
    expect(forgetMock).toHaveBeenCalledWith(LOCAL.path);
    expect(m.container.querySelector(".local-badge")).toBeNull();
    m.unmount();
  });

  it("local rows offer Forget, not Rename/Delete", async () => {
    recentMock.mockResolvedValue([LOCAL]);
    const m = mount();
    await act(async () => { await Promise.resolve(); });
    const labels = [...m.container.querySelectorAll("tbody button")]
      .map((b) => b.textContent);
    expect(labels).toEqual(["Forget"]);
    m.unmount();
  });
});