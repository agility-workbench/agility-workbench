// @vitest-environment happy-dom
/**
 * DragAutoScroller's loop on both axes (finding #94): happy-dom has no layout, so the scrollers'
 * rects and sizes are stubbed and frames are run by hand.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DragAutoScroller } from "./dragAutoScroll";

let frames: FrameRequestCallback[] = [];

beforeEach(() => {
  frames = [];
  vi.stubGlobal("requestAnimationFrame", (cb: FrameRequestCallback) => { frames.push(cb); return frames.length; });
  vi.stubGlobal("cancelAnimationFrame", () => { frames = []; });
});
afterEach(() => vi.unstubAllGlobals());

function runFrame(): void {
  const pending = frames;
  frames = [];
  for (const cb of pending) cb(0);
}

/** An element with a fixed rect, a scrollable extent and a clamped scroll offset. */
function scroller(rect: { left: number; top: number; right: number; bottom: number }, extent: { w: number; h: number }) {
  const el = document.createElement("div");
  let top = 0;
  let left = 0;
  const width = rect.right - rect.left;
  const height = rect.bottom - rect.top;
  el.getBoundingClientRect = () => ({ ...rect, width, height, x: rect.left, y: rect.top, toJSON: () => ({}) }) as DOMRect;
  Object.defineProperty(el, "clientWidth", { value: width });
  Object.defineProperty(el, "clientHeight", { value: height });
  Object.defineProperty(el, "scrollWidth", { value: extent.w });
  Object.defineProperty(el, "scrollHeight", { value: extent.h });
  Object.defineProperty(el, "scrollTop", {
    get: () => top,
    set: (v: number) => { top = Math.min(Math.max(0, v), extent.h - height); },
  });
  Object.defineProperty(el, "scrollLeft", {
    get: () => left,
    set: (v: number) => { left = Math.min(Math.max(0, v), extent.w - width); },
  });
  return el;
}

describe("DragAutoScroller", () => {
  const rect = { left: 0, top: 0, right: 400, bottom: 300 };

  it("scrolls the horizontal scroller at its inline-end edge and re-runs the hit-test each step", () => {
    const body = scroller(rect, { w: 400, h: 300 });
    const center = scroller({ left: 100, top: 0, right: 400, bottom: 300 }, { w: 3000, h: 300 });
    const onStep = vi.fn();
    const auto = new DragAutoScroller(() => body, onStep, () => center);
    auto.update(150, 398);
    runFrame();
    runFrame();
    expect(center.scrollLeft).toBeGreaterThan(0);
    expect(body.scrollTop).toBe(0);
    expect(onStep).toHaveBeenCalledTimes(2);
  });

  it("scrolls both axes from a corner", () => {
    const body = scroller(rect, { w: 400, h: 5000 });
    const center = scroller({ left: 100, top: 0, right: 400, bottom: 300 }, { w: 3000, h: 300 });
    const auto = new DragAutoScroller(() => body, () => {}, () => center);
    auto.update(320, 420);
    runFrame();
    expect(body.scrollTop).toBeGreaterThan(0);
    expect(center.scrollLeft).toBeGreaterThan(0);
  });

  it("leaves a section with nothing to scroll alone, and stops when nothing moves", () => {
    const body = scroller(rect, { w: 400, h: 300 });
    const center = scroller({ left: 100, top: 0, right: 400, bottom: 300 }, { w: 300, h: 300 });
    const onStep = vi.fn();
    const auto = new DragAutoScroller(() => body, onStep, () => center);
    auto.update(299, 399);
    // The vertical band asks for a frame; that frame moves nothing and asks for no more.
    runFrame();
    expect(frames).toHaveLength(0);
    expect(onStep).not.toHaveBeenCalled();
    expect(center.scrollLeft).toBe(0);
  });

  it("ends the loop when onStep returns false (the gesture is over)", () => {
    const body = scroller(rect, { w: 400, h: 5000 });
    const auto = new DragAutoScroller(() => body, () => false);
    auto.update(299);
    runFrame();
    expect(body.scrollTop).toBeGreaterThan(0);
    expect(frames).toHaveLength(0);
  });

  it("stays vertical-only without a horizontal scroller (the row drag)", () => {
    const body = scroller(rect, { w: 4000, h: 300 });
    const auto = new DragAutoScroller(() => body, () => {});
    auto.update(150, 399);
    expect(frames).toHaveLength(0);
  });
});
