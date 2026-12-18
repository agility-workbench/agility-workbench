import { Component } from "@angular/core";
import { describe, expect, it } from "vitest";
import type { GridEventRowDragEndParams, IGridAPI, IRowNode } from "@agility-workbench/grid";
import { AwbGrid } from "./grid.component";
import type { NgColDef } from "./interface";
import { mountGridHost, syncGridInputs } from "./test-utils";

/**
 * Row drag through the Angular binding: `ColDef.rowDrag` paints the grip, the `rowDragManaged` /
 * `isRowDraggable` inputs reach the grid and reconcile live, and the `rowDragEnd` output fires. The
 * move is driven by the keyboard route (Alt+Arrow Down), which shares the drop path with the
 * pointer and needs no layout.
 */

@Component({
  standalone: true,
  imports: [AwbGrid],
  template: `
    <awb-grid
      style="height: 400px"
      [rowData]="rows"
      [columnDefs]="cols"
      rowIdKey="id"
      [rowDragManaged]="managed"
      [isRowDraggable]="draggable"
      (rowDragEnd)="ends.push($event)"
      (gridReady)="api = $event"
    />
  `,
})
class RowDragHost {
  api: IGridAPI | null = null;
  managed = true;
  draggable: ((node: IRowNode) => boolean) | undefined = undefined;
  ends: GridEventRowDragEndParams[] = [];
  rows = [
    { id: "a", name: "alice" },
    { id: "b", name: "bob" },
    { id: "c", name: "carol" },
  ];
  cols: NgColDef[] = [{ colId: "name", key: "name", label: "Name", rowDrag: true }];
}

function order(api: IGridAPI) {
  const ids: string[] = [];
  api.forEachNodeAfterFilterAndSort(n => ids.push(n.id));
  return ids.join("");
}

function altDown(gridEl: HTMLElement) {
  gridEl.querySelector(".pte-root")!.dispatchEvent(
    new KeyboardEvent("keydown", { key: "ArrowDown", altKey: true, bubbles: true, cancelable: true }),
  );
}

describe("AwbGrid row drag", () => {
  it("paints the grip, moves a managed row, emits rowDragEnd, and reconciles the inputs live", async () => {
    const { gridEl, host, fixture } = await mountGridHost(RowDragHost, 400);
    const api = host.api!;
    expect(gridEl.querySelectorAll(".pte-row-drag-handle").length).toBe(3);

    api.setFocusedCell(0, 0);
    altDown(gridEl);
    expect(order(api)).toBe("bac");
    expect(host.ends[0]).toMatchObject({ managed: true, movedRowIds: ["a"], source: "keyboard" });

    host.managed = false;
    host.draggable = node => node.id !== "c";
    await syncGridInputs(fixture);
    expect(gridEl.querySelectorAll(".pte-row-drag-handle").length).toBe(2);
    api.setFocusedCell(0, 0);
    altDown(gridEl);
    expect(order(api)).toBe("bac");
    expect(host.ends[1]).toMatchObject({ managed: false, rowIds: ["b"], movedRowIds: [] });
  });
});
