// @vitest-environment happy-dom
// Finding #170: a parent that re-renders with an inline `columnDefs` array hands the grid new
// definitions on every render. They declare the same layout, so the user's column order, pinning
// and visibility must survive; a definition that does change one of them still applies.
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import React from "react";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { unmountTestRoot } from "./testUtils";
import { Grid } from "./grid";
import type { IGridAPI } from "./index";

beforeAll(() => {
  (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
  (HTMLCanvasElement.prototype as any).getContext = () => ({
    font: "",
    measureText: (t: string) => ({ width: t.length * 7 }),
  });
});

afterEach(() => vi.restoreAllMocks());

const ROWS = [{ id: "1", name: "Widget", price: 9.5, qty: 3 }];

function Parent({ apiRef, tick, pinQty }: { apiRef: React.RefObject<IGridAPI | null>; tick: number; pinQty: boolean }) {
  return (
    <div data-tick={tick}>
      <Grid
        apiRef={apiRef}
        rowIdKey="id"
        rowData={ROWS}
        // Inline: a new array of new objects, with a new formatter function, on every render.
        columnDefs={[
          { colId: "name", key: "name", label: "Name" },
          { colId: "price", key: "price", label: "Price", valueFormatter: (p) => `$${p.value}` },
          { colId: "qty", key: "qty", label: "Qty", pinned: pinQty ? "right" : undefined },
        ]}
      />
    </div>
  );
}

const order = (api: IGridAPI) =>
  api.getColumnState().slice().sort((a, b) => (a.order ?? 0) - (b.order ?? 0)).map((s) => s.colId);

describe("inline columnDefs in a re-rendering parent", () => {
  it("keep the user's move, pin and hide across re-renders; a changed declaration applies", async () => {
    const container = document.createElement("div");
    Object.defineProperty(container, "clientHeight", { value: 400, configurable: true });
    document.body.appendChild(container);
    const root = createRoot(container);
    const apiRef = React.createRef<IGridAPI | null>();
    const render = (tick: number, pinQty = false) =>
      act(async () => root.render(<Parent apiRef={apiRef} tick={tick} pinQty={pinQty} />));

    await render(0);
    const api = apiRef.current!;
    await act(async () => {
      api.moveColumn("qty", 0);
      api.setColumnPinned("name", "left");
      api.setColumnVisible("price", false);
    });
    expect(order(api)).toEqual(["name", "qty", "price"]);

    await render(1);
    await render(2);
    const state = Object.fromEntries(api.getColumnState().map((s) => [s.colId, s]));
    expect(order(api)).toEqual(["name", "qty", "price"]);
    expect(state.name.pinned).toBe("left");
    expect(state.price.hidden).toBe(true);

    // The parent now declares qty pinned right: that is a change, so it applies.
    await render(3, true);
    const after = Object.fromEntries(api.getColumnState().map((s) => [s.colId, s]));
    expect(after.qty.pinned).toBe("right");
    expect(after.name.pinned).toBe("left");
    expect(after.price.hidden).toBe(true);

    await unmountTestRoot(root);
    container.remove();
  });
});
