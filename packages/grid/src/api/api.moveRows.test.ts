/**
 * `api.moveRows` and the structural undo steps it records (`rowOrder`, `sortModel`): block moves in
 * display order, the filter anchor rule, the sort rule (rewrite into the sorted order, move, clear
 * the sort), refusals, no-op moves, undo/redo of all of it, and undo groups mixing cell edits with
 * a move.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { GridAPI } from "./api";
import { GridCore } from "../core/core";
import { ColumnType } from "../interfaces/column";
import { GridEventRowDataUpdatedParams } from "../events/events";
import { GridOptions } from "../interfaces/gridOptions";
import { ITextMeasurer } from "../interfaces/iTextMeasure";

const measurer: ITextMeasurer = { measure: text => text.length * 7 };

const ROWS = [
  { id: "a", name: "alice", qty: 3 },
  { id: "b", name: "bob", qty: 7 },
  { id: "c", name: "carol", qty: 1 },
  { id: "d", name: "dave", qty: 9 },
  { id: "e", name: "erin", qty: 5 },
  { id: "f", name: "frank", qty: 2 },
];

function makeGrid(options: Partial<GridOptions> = {}) {
  const core = new GridCore(measurer, { rowIdKey: "id", rowModelType: "clientSide", ...options });
  core.dispatch({ type: "themeFontSet", headerFont: "12px sans-serif", cellFont: "12px sans-serif", reason: "test" });
  core.setRowData(ROWS.map(row => ({ ...row })));
  core.setColumnDefsFromProps([
    { colId: "name", key: "name", label: "Name", editable: true },
    { colId: "qty", key: "qty", label: "Qty", type: ColumnType.NUMBER, editable: true },
  ]);
  const api = new GridAPI(core);
  const rowDataUpdated: GridEventRowDataUpdatedParams[] = [];
  core.on("rowDataUpdated", ev => rowDataUpdated.push(ev));
  return { core, api, rowDataUpdated };
}

/** The displayed order (filter + sort applied). */
function shown(api: GridAPI) {
  const ids: string[] = [];
  api.forEachNodeAfterFilterAndSort(node => ids.push(node.id));
  return ids.join("");
}

/** The stored order (every row, filtered ones included). */
function stored(api: GridAPI) {
  const ids: string[] = [];
  api.forEachNode(node => ids.push(node.id));
  return ids.join("");
}

afterEach(() => vi.restoreAllMocks());

describe("moveRows: flat moves", () => {
  it("moves a row after / before the target and fires rowDataUpdated {rowMove}", () => {
    const { api, rowDataUpdated } = makeGrid();
    expect(api.moveRows(["a"], { overRowId: "c", position: "after" }))
      .toEqual({ movedRowIds: ["a"], sortCleared: false });
    expect(shown(api)).toBe("bcadef");
    expect(rowDataUpdated.map(ev => ev.reason)).toEqual(["rowMove"]);

    api.moveRows(["f"], { overRowId: "b", position: "before" });
    expect(shown(api)).toBe("fbcade");
  });

  it("moves several rows as one block in their displayed order, whatever order they are passed in", () => {
    const { api } = makeGrid();
    const result = api.moveRows(["e", "a", "c"], { overRowId: "f", position: "after" });
    expect(result?.movedRowIds).toEqual(["a", "c", "e"]);
    expect(shown(api)).toBe("bdface");
  });

  it("is a no-op when the target is one of the moved rows or the rows are already there", () => {
    const { api, rowDataUpdated } = makeGrid();
    expect(api.moveRows(["b", "c"], { overRowId: "c", position: "after" }))
      .toEqual({ movedRowIds: [], sortCleared: false });
    expect(api.moveRows(["b"], { overRowId: "a", position: "after" }))
      .toEqual({ movedRowIds: [], sortCleared: false });
    expect(api.moveRows(["zzz"], { overRowId: "a", position: "after" }))
      .toEqual({ movedRowIds: [], sortCleared: false });
    expect(shown(api)).toBe("abcdef");
    expect(rowDataUpdated).toEqual([]);
    expect(api.canUndo()).toBe(false);
  });

  it("keeps the active cell on its row", () => {
    const { api } = makeGrid();
    api.setFocusedCell(0, 1); // row "a", qty
    api.moveRows(["a"], { overRowId: "d", position: "after" });
    expect(api.getFocusedCell()?.rowId).toBe("a");
    expect(api.getDisplayedRowAtIndex(3)?.id).toBe("a");
  });
});

describe("moveRows: filter", () => {
  it("never moves a filtered-out row and anchors the block next to the target in the store", () => {
    const { api } = makeGrid();
    // "a" matches alice, carol, dave, frank; bob and erin are hidden.
    api.setQuickFilter("a", { behavior: "filter" });
    expect(shown(api)).toBe("acdf");

    // Selected "b" is hidden: it stays where it is. "f" goes directly after "a" in the store,
    // ahead of the hidden "b".
    api.moveRows(["f", "b"], { overRowId: "a", position: "after" });
    expect(shown(api)).toBe("afcd");
    expect(stored(api)).toBe("afbcde");

    api.setQuickFilter("", { behavior: "filter" });
    expect(shown(api)).toBe("afbcde");
  });

  it("places a block dropped before the first visible row directly before it", () => {
    const { api } = makeGrid();
    api.setQuickFilter("r", { behavior: "filter" }); // carol, erin, frank
    expect(shown(api)).toBe("cef");
    api.moveRows(["f"], { overRowId: "c", position: "before" });
    expect(stored(api)).toBe("abfcde");
  });

  it("refuses a filtered-out target", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const { api } = makeGrid();
    api.setQuickFilter("r", { behavior: "filter" }); // carol, erin, frank
    expect(api.moveRows(["c"], { overRowId: "a", position: "after" })).toBeNull();
    expect(warn).toHaveBeenCalledWith(expect.stringContaining("filtered out"));
    expect(stored(api)).toBe("abcdef");
  });
});

describe("moveRows: sort", () => {
  it("rewrites the store into the sorted order, moves, then clears the sort — the screen is unchanged but for the move", () => {
    const { api } = makeGrid();
    api.setSortModel([{ colId: "qty", dir: "asc" }]);
    expect(shown(api)).toBe("cfaebd"); // 1 2 3 5 7 9

    const result = api.moveRows(["d"], { overRowId: "f", position: "after" });
    expect(result).toEqual({ movedRowIds: ["d"], sortCleared: true });
    expect(api.getSortModel()).toEqual([]);
    expect(shown(api)).toBe("cfdaeb");
    expect(stored(api)).toBe("cfdaeb");
  });

  it("gives filtered-out rows their sorted place too", () => {
    const { api } = makeGrid();
    api.setSortModel([{ colId: "qty", dir: "desc" }]); // d b e a f c
    api.setQuickFilter("r", { behavior: "filter" });   // carol, erin, frank
    expect(shown(api)).toBe("efc");

    api.moveRows(["c"], { overRowId: "e", position: "before" });
    expect(api.getSortModel()).toEqual([]);
    expect(shown(api)).toBe("cef");
    // Sorted store was d b e a f c; c goes directly before e.
    expect(stored(api)).toBe("dbceaf");
  });

  it("clears a multi-column sort as a whole and emits columnsChanged {sort}", () => {
    const { core, api } = makeGrid();
    api.setSortModel([{ colId: "qty", dir: "asc" }, { colId: "name", dir: "desc" }]);
    const reasons: string[] = [];
    core.on("columnsChanged", ev => reasons.push(ev.reason));
    api.moveRows(["a"], { overRowId: "c", position: "before" });
    expect(api.getSortModel()).toEqual([]);
    expect(reasons).toContain("sort");
  });

  it("leaves the sort alone when the move changes nothing", () => {
    const { api } = makeGrid();
    api.setSortModel([{ colId: "qty", dir: "asc" }]); // c f a e b d
    expect(api.moveRows(["a"], { overRowId: "f", position: "after" })?.movedRowIds).toEqual([]);
    expect(api.getSortModel()).toEqual([{ colId: "qty", dir: "asc" }]);
    expect(stored(api)).toBe("abcdef");
  });
});

describe("moveRows: refusals", () => {
  it("refuses while grouped", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const { api } = makeGrid();
    api.setRowGroupColumns(["name"]);
    expect(api.moveRows(["a"], { overRowId: "b", position: "after" })).toBeNull();
    expect(warn).toHaveBeenCalledWith(expect.stringContaining("grouped"));
  });

  it("refuses tree data", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const { api } = makeGrid({ treeData: { getPath: (row: any) => [row.id] } as any });
    expect(api.moveRows(["a"], { overRowId: "b", position: "after" })).toBeNull();
    expect(warn).toHaveBeenCalledWith(expect.stringContaining("tree data"));
  });

  it("refuses an unknown target", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const { api } = makeGrid();
    expect(api.moveRows(["a"], { overRowId: "nope", position: "after" })).toBeNull();
    expect(warn).toHaveBeenCalledOnce();
  });
});

describe("moveRows: undo / redo", () => {
  it("one undo restores the order, redo moves again", () => {
    const { api, rowDataUpdated } = makeGrid();
    api.moveRows(["a"], { overRowId: "e", position: "after" });
    expect(api.getHistoryState()).toMatchObject({ undoDepth: 1 });

    api.undo();
    expect(shown(api)).toBe("abcdef");
    api.redo();
    expect(shown(api)).toBe("bcdeaf");
    expect(rowDataUpdated.map(ev => ev.reason)).toEqual(["rowMove", "rowMove", "rowMove"]);
  });

  it("undo of a sort-clearing move restores the sort and the original stored order", () => {
    const { api } = makeGrid();
    api.setSortModel([{ colId: "qty", dir: "desc" }, { colId: "name", dir: "asc" }]);
    api.moveRows(["c"], { overRowId: "d", position: "before" });
    expect(api.getSortModel()).toEqual([]);

    api.undo();
    expect(api.getSortModel()).toEqual([{ colId: "qty", dir: "desc" }, { colId: "name", dir: "asc" }]);
    expect(stored(api)).toBe("abcdef");
    expect(shown(api)).toBe("dbeafc");

    api.redo();
    expect(api.getSortModel()).toEqual([]);
    expect(shown(api)).toBe("cdbeaf");
  });

  it("a later edit clears the redo of a move, and edits and moves undo in turn", () => {
    const { core, api } = makeGrid();
    const nameCell = (rowId: string) => ({ rowId, colId: core.getColumnModel().getByColId("name")!.instanceID });
    api.setCellValue(nameCell("a"), "ALICE");
    api.moveRows(["a"], { overRowId: "c", position: "after" });
    api.setCellValue(nameCell("b"), "BOB");
    expect(api.getHistoryState()).toMatchObject({ undoDepth: 3 });

    api.undo(); // BOB
    expect(api.getDisplayedRowAtIndex(0)?.data.name).toBe("bob");
    expect(shown(api)).toBe("bcadef");
    api.undo(); // the move
    expect(shown(api)).toBe("abcdef");
    api.undo(); // ALICE
    expect(api.getDisplayedRowAtIndex(0)?.data.name).toBe("alice");
  });

  it("withUndoGroup folds a cell edit and a move into one step", () => {
    const { core, api } = makeGrid();
    const qtyCell = { rowId: "f", colId: core.getColumnModel().getByColId("qty")!.instanceID };
    api.withUndoGroup(() => {
      api.setCellValue(qtyCell, 20);
      api.moveRows(["f"], { overRowId: "a", position: "before" });
    });
    expect(api.getHistoryState()).toMatchObject({ undoDepth: 1 });
    expect(shown(api)).toBe("fabcde");

    api.undo();
    expect(shown(api)).toBe("abcdef");
    expect(api.getDisplayedRowAtIndex(5)?.data.qty).toBe(2);

    api.redo();
    expect(shown(api)).toBe("fabcde");
    expect(api.getDisplayedRowAtIndex(0)?.data.qty).toBe(20);
  });

  it("withoutUndoHistory records no move", () => {
    const { api } = makeGrid();
    api.withoutUndoHistory(() => api.moveRows(["a"], { overRowId: "b", position: "after" }));
    expect(shown(api)).toBe("bacdef");
    expect(api.canUndo()).toBe(false);
  });

  it("undoing a move after the rows changed keeps rows the history does not know at the end", () => {
    const { api } = makeGrid();
    api.moveRows(["a"], { overRowId: "b", position: "after" });
    api.applyTransaction({ add: [{ id: "g", name: "gina", qty: 4 }], addIndex: 0 });
    api.undo();
    expect(shown(api)).toBe("abcdefg");
  });
});
