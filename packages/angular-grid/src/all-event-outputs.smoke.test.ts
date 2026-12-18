// Every grid event reaches its <awb-grid> output. The list below is typed
// `Record<GridEventName, true>`, so a new event fails to compile here until it is added, and then
// fails the test until the component bridges an output for it.
//
// The test subscribes to every output, calls the callbacks the component handed to the core (the
// core's own event → callback wiring is covered by the core's gridEvents tests) with a marker
// payload, and checks each output emits exactly that object. Reading the core is test-only;
// applications never do.
import { Component, OutputEmitterRef, ViewChild } from "@angular/core";
import { describe, expect, it, vi } from "vitest";
import type { GridEventName, IGridAPI } from "@agility-workbench/grid";
import { AwbGrid } from "./grid.component";
import type { NgColDef } from "./interface";
import { mountGridHost } from "./test-utils";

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

/** [core option callback, output name]. Outputs are named like the event, except `error`, which is
 * `gridError` (an `(error)` binding would also catch native DOM error events on the host).
 * `onSortChanged` is not an event of its own but is bridged to `(sortChanged)` the same way. */
const BRIDGES: [string, string][] = [
  ...Object.keys(ALL_EVENTS).map((e): [string, string] => [
    `on${e[0].toUpperCase()}${e.slice(1)}`,
    e === "error" ? "gridError" : e,
  ]),
  ["onSortChanged", "sortChanged"],
];

const COLS: NgColDef[] = [{ colId: "id", key: "id", label: "ID" }];

@Component({
  standalone: true,
  imports: [AwbGrid],
  template: `<awb-grid style="height: 400px" [rowData]="rows" [columnDefs]="cols" rowIdKey="id"
    (gridReady)="api = $event" />`,
})
class Host {
  @ViewChild(AwbGrid) grid!: AwbGrid;
  api: IGridAPI | null = null;
  rows = [{ id: 1 }];
  cols = COLS;
}

describe("every <awb-grid> event output", () => {
  it("each output emits the payload the core hands its callback", async () => {
    const { host } = await mountGridHost(Host);
    const options = host.api!.getCore().getOptions() as unknown as Record<string, (ev: unknown) => void>;
    const outputs = host.grid as unknown as Record<string, OutputEmitterRef<unknown> | undefined>;

    const received = new Map<string, ReturnType<typeof vi.fn>>();
    for (const [, output] of BRIDGES) {
      const ref = outputs[output];
      expect(ref, `<awb-grid> has no (${output}) output`).toBeDefined();
      const fn = vi.fn();
      ref!.subscribe(fn);
      received.set(output, fn);
    }

    for (const [option, output] of BRIDGES) {
      expect(typeof options[option], `${option} is not bridged to the core`).toBe("function");
      options[option]({ marker: option });
      expect(received.get(output), `(${output})`).toHaveBeenCalledTimes(1);
      expect(received.get(output)!.mock.calls[0][0], `(${output})`).toEqual({ marker: option });
    }
  });
});
