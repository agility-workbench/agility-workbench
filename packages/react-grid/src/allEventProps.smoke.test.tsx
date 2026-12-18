// @vitest-environment happy-dom
// Every grid event reaches its React prop. The list below is typed `Record<GridEventName, true>`,
// so a new event fails to compile here until it is added, and then fails the test until the
// binding bridges its prop.
//
// The test calls the callbacks the binding handed to the core (the core's own event → callback
// wiring is covered by the core's gridEvents tests), with a marker payload, and checks each prop
// receives exactly that object. Reading the core here is test-only; applications never do.
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import React from "react";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { unmountTestRoot } from "./testUtils";
import { Grid } from "./grid";
import type { ReactColDef } from "./cellRenderer";
import type { GridEventName, IGridAPI } from "./index";

beforeAll(() => {
  (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
  (HTMLCanvasElement.prototype as any).getContext = () => ({
    font: "",
    measureText: (t: string) => ({ width: t.length * 7 }),
  });
});

afterEach(() => vi.restoreAllMocks());

const ALL_EVENTS: Record<GridEventName, true> = {
  overlayShow: true, modelUpdated: true, viewportChanged: true, columnsChanged: true,
  columnWidthsChanged: true, cellsChanged: true, rowsChanged: true, aggregateChanged: true,
  selectionChanged: true, focusChanged: true, headerFocusChanged: true, editingChanged: true,
  cellValueChanged: true, historyChanged: true, filterChanged: true, quickFilterFindChanged: true,
  paginationChanged: true, cellClicked: true, rowClicked: true, cellDoubleClicked: true,
  rowDoubleClicked: true, tooltipShow: true, tooltipHide: true, actionFrameChanged: true,
  keyboardNavigationModeChanged: true, pivotChanged: true, pivotColumnLimitReached: true, error: true,
  rowGroupOpened: true, columnGroupOpened: true, firstDataRendered: true, rowDataUpdated: true,
  bodyScroll: true, rowDragStart: true, rowDragMove: true, rowDragEnd: true, rowDragCancel: true,
};

/** Option / prop name for an event: `on` + the capitalised name. `onSortChanged` is not an event
 * of its own (it carries the sort subset of `columnsChanged`) but is bridged the same way. */
const PROPS = [
  ...Object.keys(ALL_EVENTS).map((e) => `on${e[0].toUpperCase()}${e.slice(1)}`),
  "onSortChanged",
];

const COLS: ReactColDef[] = [{ colId: "id", key: "id", label: "ID" }];

describe("every event prop (React bridges)", () => {
  it("each prop receives the payload the core hands its callback, and a re-render swaps it", async () => {
    const container = document.createElement("div");
    Object.defineProperty(container, "clientHeight", { value: 400, configurable: true });
    document.body.appendChild(container);
    const root = createRoot(container);
    const apiRef = React.createRef<IGridAPI | null>();

    const first = Object.fromEntries(PROPS.map((p) => [p, vi.fn()]));
    const second = Object.fromEntries(PROPS.map((p) => [p, vi.fn()]));
    const render = (handlers: Record<string, unknown>) => act(async () => {
      root.render(<Grid rowData={[{ id: 1 }]} columnDefs={COLS} rowIdKey="id" ref={apiRef} {...handlers} />);
    });

    await render(first);
    const options = apiRef.current!.getCore().getOptions() as unknown as Record<string, (ev: unknown) => void>;
    const fire = () => {
      for (const prop of PROPS) {
        expect(typeof options[prop], `${prop} is not bridged to the core`).toBe("function");
        options[prop]({ marker: prop });
      }
    };

    // Clear what the mount itself delivered (firstDataRendered, rowsChanged, …).
    for (const fn of Object.values(first)) fn.mockClear();
    fire();
    for (const prop of PROPS) {
      expect(first[prop], prop).toHaveBeenCalledTimes(1);
      expect(first[prop].mock.calls[0][0], prop).toEqual({ marker: prop });
    }

    // A re-render with new handlers is live: the old ones stop, the new ones receive.
    await render(second);
    for (const fn of [...Object.values(first), ...Object.values(second)]) fn.mockClear();
    fire();
    for (const prop of PROPS) {
      expect(first[prop], prop).not.toHaveBeenCalled();
      expect(second[prop], prop).toHaveBeenCalledWith({ marker: prop });
    }

    await unmountTestRoot(root);
    container.remove();
  });
});
