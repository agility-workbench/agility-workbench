import { describe, expect, it } from "vitest";
import { GridCore } from "./core";
import { ColumnType } from "../interfaces/column";
import { FilterType } from "../interfaces/filter";
import type { GridOptions } from "../interfaces/gridOptions";

/**
 * `selectionPersistence: "keep"` and the cell selection: the cursor and range follow their rows
 * through a sort, filter or quick filter, and a row range grows from the row that was picked,
 * wherever it has moved to.
 */

const measurer = { measure: (text: string) => text.length * 7 };
// value order: r0=3 r1=1 r2=2 r3=5 r4=4
const ROWS = [3, 1, 2, 5, 4].map((value, i) => ({ id: `r${i}`, value, name: `Row ${i}`, tag: i < 3 ? "x" : "y" }));

function createGrid(options: Partial<GridOptions> = {}) {
  const core = new GridCore(measurer, {
    rowIdKey: "id", rowSelection: true, selectionPersistence: "keep", ...options,
  } as GridOptions);
  core.dispatch({ type: "themeFontSet", headerFont: "12px sans", cellFont: "12px sans", reason: "test" });
  core.setRowData(structuredClone(ROWS));
  core.setColumnDefsFromProps([
    { colId: "name", key: "name", label: "Name", type: ColumnType.STRING },
    { colId: "value", key: "value", label: "Value", type: ColumnType.NUMBER },
    { colId: "tag", key: "tag", label: "Tag", type: ColumnType.STRING },
  ]);
  return core;
}
const range = (core: GridCore, from: [number, number], to: [number, number]) => {
  core.dispatch({ type: "rangeSelectSet", viewIdx: from[0], colIdx: from[1], mode: "start" });
  core.dispatch({ type: "rangeSelectSet", viewIdx: to[0], colIdx: to[1], mode: "extend" });
};
const cells = (core: GridCore) =>
  (core.getSelectionSnapshot(true).rangeCells ?? []).map(c => `${c.rowId}:${c.colId}`).sort();
const sort = (core: GridCore, dir: "asc" | "desc") => core.setSortModel([{ key: "value", dir }]);
const filterTag = (core: GridCore, tag: string) => core.setFilterModel([
  { key: "tag", filters: [{ type: FilterType.EQ, values: [tag] }] } as any,
]);

describe("selectionPersistence: keep, cell selection", () => {
  it("clear (default) drops the range on a sort", () => {
    const core = createGrid({ selectionPersistence: undefined });
    range(core, [1, 0], [2, 1]);
    sort(core, "asc");
    expect(core.getSelectionRange()).toBeNull();
    expect(core.getActiveCell()).toBeNull();
  });

  it("a single cell follows its row", () => {
    const core = createGrid();
    range(core, [3, 1], [3, 1]);
    sort(core, "asc");
    expect(cells(core)).toEqual(["r3:value"]);
    expect(core.getActiveCell()).toMatchObject({ row: 4, colIdx: 1 });
  });

  it("a range survives while its rows stay together, in either direction", () => {
    const core = createGrid();
    range(core, [1, 0], [2, 1]);
    const before = cells(core);
    sort(core, "asc"); // r1 r2 r0 r4 r3
    expect(cells(core)).toEqual(before);
    sort(core, "desc"); // r3 r4 r0 r2 r1
    expect(cells(core)).toEqual(before);
    expect(core.getSelectionRange()).toMatchObject({ rowStart: 3, rowEnd: 4, colStart: 0, colEnd: 1 });
  });

  it("a range whose rows separate shrinks to the cursor's cell", () => {
    const core = createGrid();
    range(core, [0, 0], [1, 1]); // r0, r1; cursor on r1
    sort(core, "asc"); // r1 r2 r0
    expect(cells(core)).toEqual(["r1:value"]);
  });

  it("a range whose end rows move inside it shrinks too", () => {
    const core = createGrid();
    range(core, [0, 1], [2, 1]); // r0 r1 r2; cursor on r2
    sort(core, "asc"); // r1 r2 r0: together, but r2 is in the middle
    expect(cells(core)).toEqual(["r2:value"]);
  });

  it("filters: kept while the rows are shown, cleared when the cursor's row is not", () => {
    const core = createGrid();
    range(core, [3, 0], [4, 1]);
    filterTag(core, "y");
    expect(cells(core)).toEqual(["r3:name", "r3:value", "r4:name", "r4:value"]);
    expect(core.getSelectionRange()).toMatchObject({ rowStart: 0, rowEnd: 1 });
    filterTag(core, "x");
    expect(core.getSelectionRange()).toBeNull();
    expect(core.getActiveCell()).toBeNull();
  });

  it("quick filter: same rule", () => {
    const core = createGrid();
    range(core, [3, 0], [3, 0]);
    core.setQuickFilter("Row 3");
    expect(cells(core)).toEqual(["r3:name"]);
    core.setQuickFilter("Row 1");
    expect(core.getSelectionRange()).toBeNull();
  });

  it("clears when the row lands on another page", () => {
    const core = createGrid({ pagination: true, pageSize: 2 });
    core.dispatch({ type: "paginationSet", pageIndex: 0, pageSize: 2, enabled: true });
    range(core, [0, 0], [0, 0]); // r0
    sort(core, "asc"); // r1 r2 | r0 r4 | r3
    expect(core.getSelectionRange()).toBeNull();
  });
});

describe("the row range anchor follows its row", () => {
  const select = (core: GridCore, viewIdx: number, mode: "replace" | "range" | "rangeAdd") =>
    core.dispatch({ type: "rowSelectSet", viewIdx, mode });
  const ids = (core: GridCore) => [...core.getSelectedRowIds()].sort();

  it("across a sort", () => {
    const core = createGrid();
    select(core, 0, "replace"); // r0
    sort(core, "asc"); // r1 r2 r0 r4 r3
    select(core, 3, "range");
    expect(ids(core)).toEqual(["r0", "r4"]);
  });

  it("an anchor on another page starts over; the checkbox form still keeps the rest", () => {
    const core = createGrid({ pagination: true, pageSize: 2 });
    core.dispatch({ type: "paginationSet", pageIndex: 0, pageSize: 2, enabled: true });
    select(core, 0, "replace"); // r0
    core.dispatch({ type: "paginationSet", pageIndex: 1, pageSize: 2, enabled: true }); // r2 r3
    select(core, 1, "rangeAdd");
    expect(ids(core)).toEqual(["r0", "r3"]);
  });
});
