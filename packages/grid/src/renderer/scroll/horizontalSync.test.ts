// @vitest-environment happy-dom
import { describe, expect, it, vi } from "vitest";
import { GridScrollSyncRenderer } from "./sync";

const NAMES = [
  "body", "leadingSpacer", "leftSpacer", "centerSpacer", "rightSpacer", "hScrollLeft", "hScrollCenter",
  "hScrollRight", "leftHeader", "centerHeader", "rightHeader", "aggregateLeft", "aggregateCenter", "aggregateRight",
] as const;

/** Scrollers whose scrollLeft is a plain value (or clamped to `max`); events are fired by hand. */
function setup(max: Partial<Record<(typeof NAMES)[number], number>> = {}) {
  const els = Object.fromEntries(NAMES.map((name) => {
    const el = document.createElement("div");
    let value = 0;
    Object.defineProperty(el, "scrollLeft", {
      get: () => value,
      set: (v: number) => { value = Math.min(v, max[name] ?? Infinity); },
    });
    return [name, el];
  })) as Record<(typeof NAMES)[number], HTMLDivElement>;
  const onHorizontalSync = vi.fn();
  new GridScrollSyncRenderer({ ...els, onWindowUpdate: () => undefined, onHorizontalSync }).bind();
  const fire = (name: (typeof NAMES)[number]) => els[name].dispatchEvent(new Event("scroll"));
  return { els, fire, onHorizontalSync };
}

describe("horizontal scroll sync", () => {
  it("follows whichever scroller of the section moved, and no other section", () => {
    const { els, fire } = setup();
    els.centerHeader.scrollLeft = 40;
    fire("centerHeader");
    expect(els.centerSpacer.scrollLeft).toBe(40);
    expect(els.hScrollCenter.scrollLeft).toBe(40);
    expect(els.aggregateCenter.scrollLeft).toBe(40);
    expect(els.leftSpacer.scrollLeft).toBe(0);
  });

  it("does not let the echo of an earlier sync drag the body back", () => {
    const { els, fire, onHorizontalSync } = setup();
    els.centerSpacer.scrollLeft = 100;
    fire("centerSpacer"); // writes the header, whose own event arrives a frame later
    els.centerSpacer.scrollLeft = 200; // the cursor moved on meanwhile
    fire("centerHeader");
    expect(els.centerSpacer.scrollLeft).toBe(200);
    expect(onHorizontalSync).toHaveBeenLastCalledWith(0, 200, 0);
    fire("centerSpacer");
    expect(els.centerHeader.scrollLeft).toBe(200);
  });

  it("still pulls the section back to a scroller that cannot scroll as far", () => {
    const { els, fire } = setup({ centerHeader: 90 });
    els.centerSpacer.scrollLeft = 100;
    fire("centerSpacer");
    fire("centerHeader");
    expect(els.centerSpacer.scrollLeft).toBe(90);
  });
});
