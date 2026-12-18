// Sheets through <awb-grid>: the sheet list and the active tab are application state that reaches
// the grid through the [sheets] input, and the grid reports changes back through the options'
// onChange / onActiveSheetChange. Mirrors the React binding's sheets smoke test.
import { Component, computed, signal } from "@angular/core";
import { describe, expect, it } from "vitest";
import { AggregateType } from "@agility-workbench/grid";
import type { GridOptions, GridSheet, GridViewState, IGridAPI } from "@agility-workbench/grid";
import { AwbGrid } from "./grid.component";
import type { NgColDef } from "./interface";
import { mountGridHost, syncGridInputs } from "./test-utils";

type Row = { id: string; region: string; status: string; revenue: number };

const ROWS: Row[] = [
  { id: "1", region: "EMEA", status: "On track", revenue: 20 },
  { id: "2", region: "APAC", status: "At risk", revenue: 10 },
  { id: "3", region: "EMEA", status: "At risk", revenue: 7 },
];

const COLS: NgColDef[] = [
  { colId: "region", key: "region", label: "Region" },
  { colId: "status", key: "status", label: "Status" },
  { colId: "revenue", key: "revenue", label: "Revenue" },
];

const tabs = (gridEl: HTMLElement) =>
  Array.from(gridEl.querySelectorAll<HTMLElement>(".pte-sheet-tabs [role='tab']"));

@Component({
  standalone: true,
  imports: [AwbGrid],
  template: `
    <awb-grid
      style="height: 600px"
      [rowData]="rows"
      [columnDefs]="cols"
      rowIdKey="id"
      [toolbar]="{ pivot: true }"
      [sheets]="sheetOptions()"
      (gridReady)="onGridReady($event)"
    />
  `,
})
class SheetsHost {
  api: IGridAPI | null = null;
  rows = ROWS;
  cols = COLS;
  readonly sheets = signal<GridSheet[]>([{ id: "data", name: "Data" }]);
  readonly activeSheetId = signal<string | null>("data");
  readonly sheetOptions = computed<GridOptions["sheets"]>(() => ({
    sheets: this.sheets(),
    activeSheetId: this.activeSheetId(),
    onChange: (next) => this.sheets.set(next),
    onActiveSheetChange: (id) => this.activeSheetId.set(id),
  }));

  /** Seed a pivot sheet from the live view once the grid exists, through the app's own state. */
  onGridReady(api: IGridAPI) {
    this.api = api;
    if (this.sheets().some((sheet) => sheet.id === "by-status")) return;
    const dataState = api.captureViewState();
    const state: GridViewState = {
      ...dataState,
      pivotMode: true,
      pivotColumns: ["status"],
      rowGroupColumns: ["region"],
      aggregateModel: [{ colId: "revenue", type: AggregateType.SUM }],
      groupExpansion: [],
      prePivotState: {
        rowGroupColumns: dataState.rowGroupColumns,
        aggregateModel: dataState.aggregateModel ?? [],
        pivotColumns: dataState.pivotColumns ?? [],
      },
    };
    this.sheets.update((current) => [...current, { id: "by-status", name: "By Status", state }]);
  }
}

describe("sheets through <awb-grid>", () => {
  it("shows a sheet seeded in (gridReady), switches into it and back", async () => {
    const { fixture, gridEl, host } = await mountGridHost(SheetsHost);
    await syncGridInputs(fixture);

    expect(tabs(gridEl).map((tab) => tab.textContent)).toEqual(["Data", "By Status"]);
    const api = host.api!;
    expect(api.getPivotMode()).toBe(false);

    tabs(gridEl)[1].click();
    await syncGridInputs(fixture);
    expect(api.getPivotMode()).toBe(true);
    expect(api.getPivotColumns()).toEqual(["status"]);
    expect(host.activeSheetId()).toBe("by-status");
    // The onChange round-trip re-supplies the list; the strip and the highlight stay put.
    expect(tabs(gridEl).map((tab) => tab.textContent)).toEqual(["Data", "By Status"]);
    expect(tabs(gridEl)[1].getAttribute("aria-selected")).toBe("true");

    // prePivotState: leaving the pivot sheet returns to the flat Data view.
    tabs(gridEl)[0].click();
    await syncGridInputs(fixture);
    expect(api.getPivotMode()).toBe(false);
    expect(host.activeSheetId()).toBe("data");
    expect(tabs(gridEl)[0].getAttribute("aria-selected")).toBe("true");
  });

  it("keeps a sheet added with + once the app stores it from onChange", async () => {
    const { fixture, gridEl, host } = await mountGridHost(SheetsHost);
    await syncGridInputs(fixture);

    gridEl.querySelector<HTMLElement>("button.pte-sheet-add")!.click();
    await syncGridInputs(fixture);

    expect(host.sheets().map((sheet) => sheet.name)).toEqual(["Data", "By Status", "Pivot 1"]);
    expect(tabs(gridEl).map((tab) => tab.textContent)).toEqual(["Data", "By Status", "Pivot 1"]);
    expect(tabs(gridEl)[2].getAttribute("aria-selected")).toBe("true");
  });
});
