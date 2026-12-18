/**
 * Row drag, core half: which rows a drag carries (`rowDragMultiRow`), which rows may be dragged
 * (`isRowDraggable`, group/footer rows), which drops are accepted (`canDropRows`), and `dropRows`
 * — managed (moves through `moveRows`) and unmanaged (event only) — with the `rowDragEnd` payload.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { GridCore } from "./core";
import { GridAPI } from "../api/api";
import { ColumnType } from "../interfaces/column";
import { GridEventRowDragEndParams } from "../events/events";
import { GridOptions } from "../interfaces/gridOptions";
import { ITextMeasurer } from "../interfaces/iTextMeasure";

const measurer: ITextMeasurer = { measure: text => text.length * 7 };

const ROWS = [
  { id: "a", team: "x", qty: 3 },
  { id: "b", team: "y", qty: 7 },
  { id: "c", team: "x", qty: 1 },
  { id: "d", team: "y", qty: 9 },
];

function makeGrid(options: Partial<GridOptions> = {}) {
  const core = new GridCore(measurer, { rowIdKey: "id", rowModelType: "clientSide", ...options });
  core.dispatch({ type: "themeFontSet", headerFont: "12px sans-serif", cellFont: "12px sans-serif", reason: "test" });
  core.setRowData(ROWS.map(row => ({ ...row })));
  core.setColumnDefsFromProps([
    { colId: "team", key: "team", label: "Team", rowDrag: true },
    { colId: "qty", key: "qty", label: "Qty", type: ColumnType.NUMBER },
  ]);
  const api = new GridAPI(core);
  const ends: GridEventRowDragEndParams[] = [];
  core.on("rowDragEnd", ev => ends.push(ev));
  return { core, api, ends };
}

function shown(api: GridAPI) {
  const ids: string[] = [];
  api.forEachNodeAfterFilterAndSort(node => ids.push(node.id));
  return ids.join("");
}

afterEach(() => vi.restoreAllMocks());

describe("rows a drag carries", () => {
  it("is the pressed row alone without rowDragMultiRow, selected or not", () => {
    const { core, api } = makeGrid({ rowSelection: true });
    api.selectRowsById(["a", "c"]);
    expect(core.getRowDragRowIds("c")).toEqual(["c"]);
  });

  it("is every selected draggable row in displayed order with rowDragMultiRow, when the pressed row is selected", () => {
    const { core, api } = makeGrid({
      rowSelection: true,
      rowDragMultiRow: true,
      isRowDraggable: node => node.id !== "d",
    });
    api.selectRowsById(["d", "c", "a"]);
    expect(core.getRowDragRowIds("c")).toEqual(["a", "c"]);
    // An unselected row drags alone.
    expect(core.getRowDragRowIds("b")).toEqual(["b"]);
  });

  it("follows the displayed order under a sort", () => {
    const { core, api } = makeGrid({ rowSelection: true, rowDragMultiRow: true });
    api.setSortModel([{ colId: "qty", dir: "desc" }]); // d b a c
    api.selectRowsById(["a", "d"]);
    expect(core.getRowDragRowIds("a")).toEqual(["d", "a"]);
  });
});

describe("isRowDraggable", () => {
  it("honours the option and refuses group rows", () => {
    const { core, api } = makeGrid({ isRowDraggable: node => node.data?.qty > 2 });
    expect(core.isRowDraggable(api.getRowNode("a")!)).toBe(true);
    expect(core.isRowDraggable(api.getRowNode("c")!)).toBe(false);
    api.setRowGroupColumns(["team"]);
    const group = api.getDisplayedRowAtIndex(0)!;
    expect(group.isGroup).toBe(true);
    expect(core.isRowDraggable(group)).toBe(false);
  });

  it("Column.showsRowDragHandle reads ColDef.rowDrag, including a per-row function", () => {
    const { core, api } = makeGrid();
    core.setColumnDefsFromProps([
      { colId: "team", key: "team", label: "Team", rowDrag: ({ data }) => data.team === "x" },
      { colId: "qty", key: "qty", label: "Qty" },
    ]);
    const team = core.getColumnModel().getByColId("team")!;
    const qty = core.getColumnModel().getByColId("qty")!;
    expect(team.showsRowDragHandle(api.getRowNode("a")!)).toBe(true);
    expect(team.showsRowDragHandle(api.getRowNode("b")!)).toBe(false);
    expect(qty.showsRowDragHandle(api.getRowNode("a")!)).toBe(false);
    expect(team.hasRowDrag()).toBe(true);
    expect(qty.hasRowDrag()).toBe(false);
  });
});

describe("canDropRows", () => {
  it("refuses a target that is being dragged or does not exist", () => {
    const { core } = makeGrid();
    expect(core.canDropRows(["a", "b"], { overRowId: "b", position: "after" })).toBe(false);
    expect(core.canDropRows(["a"], { overRowId: "zz", position: "after" })).toBe(false);
    expect(core.canDropRows(["a"], { overRowId: "c", position: "after" })).toBe(true);
  });

  it("managed: refused while grouped; unmanaged: accepted on a data row", () => {
    const managed = makeGrid({ rowDragManaged: true });
    managed.api.setRowGroupColumns(["team"]);
    expect(managed.core.canDropRows(["a"], { overRowId: "c", position: "after" })).toBe(false);

    const unmanaged = makeGrid();
    unmanaged.api.setRowGroupColumns(["team"]);
    expect(unmanaged.core.canDropRows(["a"], { overRowId: "c", position: "after" })).toBe(true);
  });
});

describe("dropRows", () => {
  it("unmanaged: emits rowDragEnd and moves nothing", () => {
    const { core, api, ends } = makeGrid();
    api.setSortModel([{ colId: "qty", dir: "asc" }]);
    const ev = core.dropRows(["a"], { overRowId: "d", position: "after" }, "pointer");
    expect(ev).toEqual({
      rowIds: ["a"],
      target: { overRowId: "d", position: "after" },
      source: "pointer",
      managed: false,
      movedRowIds: [],
      sortCleared: false,
      sortActive: true,
    });
    expect(ends).toEqual([ev]);
    expect(api.getSortModel()).toEqual([{ colId: "qty", dir: "asc" }]);
    expect(api.canUndo()).toBe(false);
  });

  it("managed: moves the rows (clearing the sort) and reports it", () => {
    const { core, api, ends } = makeGrid({ rowDragManaged: true });
    api.setSortModel([{ colId: "qty", dir: "asc" }]); // c a b d
    const ev = core.dropRows(["d"], { overRowId: "c", position: "after" }, "keyboard");
    expect(ev).toMatchObject({
      managed: true, movedRowIds: ["d"], sortCleared: true, sortActive: true, source: "keyboard",
    });
    expect(shown(api)).toBe("cdab");
    expect(ends).toHaveLength(1);
    expect(api.canUndo()).toBe(true);
  });

  it("returns null and emits nothing for a refused drop", () => {
    const { core, api, ends } = makeGrid({ rowDragManaged: true });
    api.setRowGroupColumns(["team"]);
    expect(core.dropRows(["a"], { overRowId: "c", position: "after" }, "pointer")).toBeNull();
    expect(core.dropRows(["a"], { overRowId: "a", position: "after" }, "pointer")).toBeNull();
    expect(ends).toEqual([]);
  });

  it("the options can change live through updateGridOptions", () => {
    const { core, api } = makeGrid();
    // updateGridOptions needs a rendered grid; the core's runtime slice is what it writes.
    core.setRuntimeOptions({ ...core.getOptions(), rowDragManaged: true } as any);
    expect(core.getOptions().rowDragManaged).toBe(true);
    core.dropRows(["a"], { overRowId: "d", position: "after" }, "pointer");
    expect(shown(api)).toBe("bcda");
  });

  it("each rowDrag event reaches its on* option", () => {
    const onRowDragEnd = vi.fn();
    const { core } = makeGrid({ onRowDragEnd });
    core.dropRows(["a"], { overRowId: "b", position: "after" }, "pointer");
    expect(onRowDragEnd).toHaveBeenCalledOnce();
  });
});
