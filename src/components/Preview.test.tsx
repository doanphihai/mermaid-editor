// @vitest-environment jsdom
/// Interaction tests for the preview pane: wheel zoom (cursor-anchored) and
/// right-click pan. mermaid rendering is mocked — only the interaction
/// geometry is under test.
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act } from "react";
import { createRoot } from "react-dom/client";

vi.mock("../lib/mermaid", () => ({
  renderMermaid: vi.fn(() => Promise.resolve(null)),
}));

import { Preview } from "./Preview";
import { ZOOM_WHEEL_SENSITIVITY } from "../lib/viewport";

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const RECT = { left: 0, top: 0, right: 800, bottom: 600, width: 800, height: 600, x: 0, y: 0, toJSON: () => RECT };

function mount() {
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  act(() => {
    root.render(<Preview source="graph TD; A-->B" />);
  });
  const scroll = container.querySelector<HTMLElement>(".preview-scroll")!;
  scroll.getBoundingClientRect = () => RECT as DOMRect;
  return { container, scroll, unmount: () => act(() => root.unmount()) };
}

describe("Preview wheel zoom", () => {
  let m: ReturnType<typeof mount>;
  beforeEach(() => { m = mount(); });
  afterEach(() => { m.unmount(); });

  it("zooms in on wheel-up around the cursor", () => {
    const k = Math.exp(100 * ZOOM_WHEEL_SENSITIVITY); // deltaY = -100
    act(() => {
      m.scroll.dispatchEvent(
        new WheelEvent("wheel", { deltaY: -100, clientX: 400, clientY: 300, bubbles: true, cancelable: true })
      );
    });
    // Zoom label reflects the new factor.
    expect(m.container.querySelector(".zoom")!.textContent).toBe(`${Math.round(k * 100)}%`);
    // Cursor-anchored: content point under (400,300) stays put.
    expect(m.scroll.scrollLeft).toBeCloseTo(400 * k - 400, 6);
    expect(m.scroll.scrollTop).toBeCloseTo(300 * k - 300, 6);
  });

  it("zooms out on wheel-down", () => {
    act(() => {
      m.scroll.dispatchEvent(
        new WheelEvent("wheel", { deltaY: 100, clientX: 400, clientY: 300, bubbles: true, cancelable: true })
      );
    });
    expect(m.container.querySelector(".zoom")!.textContent).toBe(
      `${Math.round(Math.exp(-100 * ZOOM_WHEEL_SENSITIVITY) * 100)}%`
    );
  });

  it("prevents the default page scroll", () => {
    const ev = new WheelEvent("wheel", { deltaY: -100, bubbles: true, cancelable: true });
    act(() => { m.scroll.dispatchEvent(ev); });
    expect(ev.defaultPrevented).toBe(true);
  });
});

describe("Preview right-click pan", () => {
  let m: ReturnType<typeof mount>;
  beforeEach(() => { m = mount(); });
  afterEach(() => { m.unmount(); });

  it("pans by the inverse pointer delta", () => {
    const down = new MouseEvent("pointerdown", { button: 2, clientX: 100, clientY: 100, bubbles: true, cancelable: true });
    act(() => { m.scroll.dispatchEvent(down); });
    expect(down.defaultPrevented).toBe(true);
    act(() => {
      m.scroll.dispatchEvent(
        new MouseEvent("pointermove", { button: 2, clientX: 50, clientY: 60, bubbles: true })
      );
    });
    // Dragged left/up by (50, 40) → scroll grows by (50, 40).
    expect(m.scroll.scrollLeft).toBeCloseTo(50, 6);
    expect(m.scroll.scrollTop).toBeCloseTo(40, 6);
    act(() => {
      m.scroll.dispatchEvent(new MouseEvent("pointerup", { button: 2, bubbles: true }));
    });
    // Further moves after release do nothing.
    act(() => {
      m.scroll.dispatchEvent(
        new MouseEvent("pointermove", { button: 2, clientX: 0, clientY: 0, bubbles: true })
      );
    });
    expect(m.scroll.scrollLeft).toBeCloseTo(50, 6);
  });

  it("ignores left-button drags", () => {
    act(() => {
      m.scroll.dispatchEvent(
        new MouseEvent("pointerdown", { button: 0, clientX: 100, clientY: 100, bubbles: true })
      );
      m.scroll.dispatchEvent(
        new MouseEvent("pointermove", { button: 0, clientX: 20, clientY: 20, bubbles: true })
      );
    });
    expect(m.scroll.scrollLeft).toBe(0);
    expect(m.scroll.scrollTop).toBe(0);
  });

  it("suppresses the context menu", () => {
    const ev = new MouseEvent("contextmenu", { bubbles: true, cancelable: true });
    act(() => { m.scroll.dispatchEvent(ev); });
    expect(ev.defaultPrevented).toBe(true);
  });
});