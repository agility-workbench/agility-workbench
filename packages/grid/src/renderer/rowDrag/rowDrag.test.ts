// @vitest-environment happy-dom
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { GridCore } from "../../core/core";
import { ColumnType } from "../../interfaces/column";
import type { ColDef } from "../../interfaces/column";
import type { GridOptions } from "../../interfaces/gridOptions";
import type { IMenuAdapter } from "../../interfaces/iMenuAdapter";
import type { ITextMeasurer } from "../../interfaces/iTextMeasure";
import type { GridEventName } from "../../events/events";
import { initDomRenderer } from "../dom";
import { autoScrollStep } from "../interaction/dragAutoScroll";

/**
 * Row drag through the renderer: where the grip is painted, the press → slop → drag → drop state
 * machine, the drop line, cancel paths, the not-allowed state, and the events. happy-dom has no
 * layout, so the test gives the root, body and rows fixed rectangles (rows ROW_H tall from BODY_TOP)
 * and answers `elementsFromPoint` with the row under a Y.
 */

const ROW_H = 30;
const BODY_TOP = 40;
const BODY_BOTTOM = 400;

beforeAll(() => {
  (HTMLCanvasElement.prototype as any).getContext = () => ({
    font: "",
    measureText: (text: string) => ({ width: text.length * 7 }),
  });
});

afterEach(() => {
  vi.restoreAllMocks();
  document.body.innerHTML = "";
});

const measurer: ITextMeasurer = { measure: (text: string) => text.length * 7 };
const menuAdapter: IMenuAdapter = {
  resolveMenuItems: (_ctx, defaults) => ({ items: defaults, cleanup: () => undefined }),
};

const defs: ColDef[] = [
  { colId: "name", key: "name", label: "Name", rowDrag: true },
  { colId: "qty", key: "qty", label: "Qty", type: ColumnType.NUMBER },
];

const ROWS = ["alice", "bob", "carol", "dave", "erin"].map((name, i) => ({ id: name[0], name, qty: (i + 1) * 10 }));

function rect(top: number, height: number, left = 0, width = 800): DOMRect {
  return { top, bottom: top + height, left, right: left + width, width, height, x: left, y: top, toJSON: () => ({}) } as DOMRect;
}

function mountGrid(options: Partial<GridOptions> = {}, columnDefs: ColDef[] = defs) {
  const container = document.createElement("div");
  Object.defineProperty(container, "clientHeight", { value: 400, configurable: true });
  document.body.appendChild(container);
  const core = new GridCore(measurer, { rowIdKey: "id", ...options });
  core.dispatch({ type: "themeFontSet", headerFont: "12px sans", cellFont: "12px sans", reason: "test" } as any);
  const { renderer, api } = initDomRenderer(core, menuAdapter);
  renderer.attach(container);
  core.dispatch({ type: "init" });
  core.setColumnDefsFromProps(columnDefs);
  api.setRowData(ROWS.map(r => ({ ...r })));
  const root = container.querySelector<HTMLElement>(".pte-root")!;
  const body = root.querySelector<HTMLElement>(".pte-body")!;

  // Layout: the root and body are fixed boxes; a body row's box follows its view index.
  const original = Element.prototype.getBoundingClientRect;
  vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (this: Element) {
    if (this === root) return rect(0, 600);
    if (this === body || this.classList.contains("pte-body-frame")) return rect(BODY_TOP, BODY_BOTTOM - BODY_TOP);
    if (this.classList.contains("pte-row")) {
      const idx = Number(this.getAttribute("data-view-idx"));
      return rect(BODY_TOP + idx * ROW_H, ROW_H);
    }
    return original.call(this);
  });
  (document as any).elementsFromPoint = (_x: number, y: number) => {
    const idx = Math.floor((y - BODY_TOP) / ROW_H);
    const rowEl = body.querySelector(`.pte-row[data-view-idx="${idx}"]`);
    return rowEl ? [rowEl.querySelector(".pte-cell") ?? rowEl, rowEl] : [];
  };

  const events: { name: string; payload: any }[] = [];
  for (const name of ["rowDragStart", "rowDragMove", "rowDragEnd", "rowDragCancel"] as GridEventName[]) {
    core.on(name, (payload: any) => events.push({ name, payload }));
  }
  return { core, api, root, body, events };
}

function grip(root: HTMLElement, viewIdx: number): HTMLElement | null {
  for (const rowEl of Array.from(root.querySelectorAll(`.pte-row[data-view-idx="${viewIdx}"]`))) {
    const found = rowEl.querySelector<HTMLElement>(".pte-row-drag-handle");
    if (found) return found;
  }
  return null;
}

/** The middle of a view row, offset towards its top or bottom half. */
const yOf = (viewIdx: number, half: "top" | "bottom") => BODY_TOP + viewIdx * ROW_H + (half === "top" ? 5 : ROW_H - 5);

function pressGrip(root: HTMLElement, viewIdx: number) {
  const g = grip(root, viewIdx);
  if (!g) throw new Error(`no grip on row ${viewIdx}`);
  g.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true, button: 0, clientX: 10, clientY: yOf(viewIdx, "top") + 10 }));
}

function moveTo(y: number, x = 100) {
  document.dispatchEvent(new MouseEvent("mousemove", { bubbles: true, clientX: x, clientY: y }));
}

function release() {
  document.dispatchEvent(new MouseEvent("mouseup", { bubbles: true }));
}

function shown(api: { forEachNodeAfterFilterAndSort: (cb: (n: any) => void) => void }) {
  const ids: string[] = [];
  api.forEachNodeAfterFilterAndSort(n => ids.push(n.id));
  return ids.join("");
}

describe("the grip", () => {
  it("is painted at the start of rowDrag cells only, and honours isRowDraggable", () => {
    const { root } = mountGrid({ isRowDraggable: node => node.id !== "c" });
    expect(grip(root, 0)).not.toBeNull();
    expect(grip(root, 0)!.parentElement!.firstChild).toBe(grip(root, 0));
    expect(grip(root, 0)!.parentElement!.textContent).toBe("alice");
    expect(grip(root, 2)).toBeNull();
    // No grip in the qty column.
    expect(root.querySelectorAll(".pte-row-drag-handle").length).toBe(4);
  });

  it("survives a repaint of the cell and follows a per-row rowDrag function", () => {
    const { root, api } = mountGrid({}, [
      { colId: "name", key: "name", label: "Name", rowDrag: ({ data }) => data.qty > 20 },
      { colId: "qty", key: "qty", label: "Qty", type: ColumnType.NUMBER },
    ]);
    expect(grip(root, 0)).toBeNull();
    expect(grip(root, 2)).not.toBeNull();
    api.refreshCells();
    expect(grip(root, 2)).not.toBeNull();
  });

  it("is not painted on group rows", () => {
    const { root, api } = mountGrid();
    api.setRowGroupColumns(["qty"]);
    const groupRows = root.querySelectorAll(".pte-row.pte-group-row .pte-row-drag-handle");
    expect(groupRows.length).toBe(0);
  });
});

describe("dragging", () => {
  it("a press without movement is not a drag; past the slop the drag starts with the ghost", () => {
    const { root, events } = mountGrid();
    pressGrip(root, 0);
    moveTo(yOf(0, "top") + 11, 11); // 1px
    expect(events).toEqual([]);
    moveTo(yOf(2, "bottom"));
    expect(events[0]).toEqual({ name: "rowDragStart", payload: { rowIds: ["a"], rowId: "a" } });
    expect(root.classList.contains("pte-row-dragging")).toBe(true);
    const ghost = document.querySelector(".pte-row-drag-ghost")!;
    expect(ghost.textContent).toBe("alice");
    release();
    expect(document.querySelector(".pte-row-drag-ghost")).toBeNull();
    expect(root.classList.contains("pte-row-dragging")).toBe(false);
  });

  it("shows the drop line and reports target changes, not every move", () => {
    const { root, events } = mountGrid();
    pressGrip(root, 0);
    moveTo(yOf(2, "bottom"));
    moveTo(yOf(2, "bottom") - 1);
    moveTo(yOf(3, "top"));
    const moves = events.filter(e => e.name === "rowDragMove").map(e => e.payload);
    expect(moves).toEqual([
      { rowIds: ["a"], target: { overRowId: "c", position: "after" }, allowed: true },
      { rowIds: ["a"], target: { overRowId: "d", position: "before" }, allowed: true },
    ]);
    const line = root.querySelector<HTMLElement>(".pte-row-drop-indicator")!;
    expect(line.style.display).toBe("block");
    // Line at the top of row 3, relative to the frame's top.
    expect(line.style.transform).toBe(`translateY(${3 * ROW_H - 1}px)`);
    release();
    expect(root.querySelector(".pte-row-drop-indicator")).toBeNull();
  });

  it("managed: the drop moves the row and announces where it went", async () => {
    const { root, api, events } = mountGrid({ rowDragManaged: true });
    pressGrip(root, 0);
    moveTo(yOf(2, "bottom"));
    release();
    expect(shown(api)).toBe("bcade");
    const end = events.find(e => e.name === "rowDragEnd")!.payload;
    expect(end).toMatchObject({ rowIds: ["a"], target: { overRowId: "c", position: "after" }, managed: true, movedRowIds: ["a"], source: "pointer" });
    // The live region coalesces announcements for 150 ms before writing.
    await new Promise(resolve => setTimeout(resolve, 200));
    expect(root.querySelector(".pte-grid-sr-announcer")!.textContent).toBe("Moved to row 3 of 5");
    expect(api.canUndo()).toBe(true);
  });

  it("unmanaged: the drop only reports", () => {
    const { root, api, events } = mountGrid();
    pressGrip(root, 4);
    moveTo(yOf(0, "top"));
    release();
    expect(shown(api)).toBe("abcde");
    expect(events.at(-1)).toMatchObject({ name: "rowDragEnd", payload: { rowIds: ["e"], target: { overRowId: "a", position: "before" }, managed: false, movedRowIds: [] } });
  });

  it("multi-row: dragging a selected row drags every selected row", () => {
    const { root, api, events } = mountGrid({ rowDragManaged: true, rowDragMultiRow: true, rowSelection: true });
    api.selectRowsById(["a", "c"]);
    pressGrip(root, 2);
    moveTo(yOf(4, "bottom"));
    expect(document.querySelector(".pte-row-drag-ghost")!.textContent).toBe("2 rows");
    release();
    expect(events[0].payload.rowIds).toEqual(["a", "c"]);
    expect(shown(api)).toBe("bdeac");
  });

  it("over a dragged row the drop is not allowed, and releasing there cancels", () => {
    const { root, api, events } = mountGrid({ rowDragManaged: true });
    pressGrip(root, 1);
    moveTo(yOf(1, "bottom"));
    expect(root.classList.contains("pte-row-dragging-not-allowed")).toBe(true);
    expect(root.querySelector<HTMLElement>(".pte-row-drop-indicator")!.style.display).toBe("none");
    release();
    expect(events.at(-1)).toEqual({ name: "rowDragCancel", payload: { rowIds: ["b"], reason: "noTarget" } });
    expect(shown(api)).toBe("abcde");
  });

  it("managed while grouped: nothing is droppable", () => {
    const { root, api, events } = mountGrid({ rowDragManaged: true, groupDefaultExpanded: -1 } as any);
    api.setRowGroupColumns(["qty"]);
    // Row 1 is the first leaf under the first group.
    pressGrip(root, 1);
    moveTo(yOf(3, "bottom"));
    expect(events.filter(e => e.name === "rowDragMove").every(e => !e.payload.allowed)).toBe(true);
    release();
    expect(events.at(-1)!.name).toBe("rowDragCancel");
  });

  it("Escape cancels; beside the grid there is no target", () => {
    const { root, events } = mountGrid({ rowDragManaged: true });
    pressGrip(root, 0);
    moveTo(yOf(3, "top"), 900);
    expect(events.find(e => e.name === "rowDragMove")?.payload.target ?? null).toBeNull();
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
    expect(events.at(-1)).toEqual({ name: "rowDragCancel", payload: { rowIds: ["a"], reason: "escape" } });
    expect(document.querySelector(".pte-row-drag-ghost")).toBeNull();
    release();
    expect(events.filter(e => e.name === "rowDragEnd")).toEqual([]);
  });

  it("an option change mid-drag does not interrupt it; the drop follows the options in force at release", () => {
    const { root, api, events } = mountGrid();
    pressGrip(root, 0);
    moveTo(yOf(3, "top"));
    // A binding re-sends the options on every render: a new isRowDraggable function each time.
    api.updateGridOptions({ isRowDraggable: () => true });
    api.updateGridOptions({ rowDragManaged: true, isRowDraggable: () => true });
    expect(events.filter(e => e.name === "rowDragCancel")).toEqual([]);
    expect(document.querySelector(".pte-row-drag-ghost")).not.toBeNull();
    release();
    expect(events.at(-1)).toMatchObject({ name: "rowDragEnd", payload: { managed: true, movedRowIds: ["a"] } });
    expect(shown(api)).toBe("bcade");
  });

  it("a press on the grip does not select the cell", () => {
    const { root, core } = mountGrid();
    pressGrip(root, 2);
    release();
    expect(core.getActiveCell()).toBeNull();
  });
});

describe("keyboard: Alt+Arrow Up/Down", () => {
  function press(root: HTMLElement, key: string, mods: Partial<KeyboardEventInit> = {}) {
    const event = new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...mods });
    root.dispatchEvent(event);
    return event.defaultPrevented;
  }

  it("moves the active row down and up, the cursor following it, and announces", async () => {
    const { root, api, core, events } = mountGrid({ rowDragManaged: true });
    api.setFocusedCell(1, 1); // "b", qty
    expect(press(root, "ArrowDown", { altKey: true })).toBe(true);
    expect(shown(api)).toBe("acbde");
    expect(core.getActiveCell()).toMatchObject({ row: 2, colIdx: 1 });
    expect(events.at(-1)).toMatchObject({
      name: "rowDragEnd",
      payload: { rowIds: ["b"], target: { overRowId: "c", position: "after" }, source: "keyboard", managed: true },
    });
    await new Promise(resolve => setTimeout(resolve, 200));
    expect(root.querySelector(".pte-grid-sr-announcer")!.textContent).toBe("Moved to row 3 of 5");

    press(root, "ArrowUp", { altKey: true });
    press(root, "ArrowUp", { altKey: true });
    expect(shown(api)).toBe("bacde");
    // At the top: handled, nothing moves.
    expect(press(root, "ArrowUp", { altKey: true })).toBe(true);
    expect(shown(api)).toBe("bacde");
  });

  it("moves the selected block with rowDragMultiRow", () => {
    const { root, api, core } = mountGrid({ rowDragManaged: true, rowDragMultiRow: true, rowSelection: { checkboxes: true } });
    // Cell and row selections are exclusive (focusing a cell clears the rows, selecting rows clears
    // the cell), so select the way a keyboard user does: Space on the checkbox cell keeps the cursor.
    const checkboxCol = core.getColumnModel().getLeaves().findIndex(c => c.isSelectionCheckboxColumn());
    api.setFocusedCell(0, checkboxCol);
    press(root, " ");
    press(root, "ArrowDown");
    press(root, " ");
    expect([...core.getSelectedRowIds()]).toEqual(["a", "b"]);
    press(root, "ArrowDown", { altKey: true });
    expect(shown(api)).toBe("cabde");
  });

  it("unmanaged: reports the move and leaves the rows", () => {
    const { root, api, events } = mountGrid();
    api.setFocusedCell(3, 1);
    press(root, "ArrowUp", { altKey: true });
    expect(shown(api)).toBe("abcde");
    expect(events.at(-1)).toMatchObject({ name: "rowDragEnd", payload: { rowIds: ["d"], target: { overRowId: "c", position: "before" }, managed: false } });
  });

  it("is declined without a rowDrag column, and on a row that cannot be dragged", () => {
    const plain = mountGrid({ rowDragManaged: true }, [
      { colId: "name", key: "name", label: "Name" },
      { colId: "qty", key: "qty", label: "Qty" },
    ]);
    plain.api.setFocusedCell(1, 1);
    expect(press(plain.root, "ArrowDown", { altKey: true })).toBe(false);
    expect(shown(plain.api)).toBe("abcde");
    document.body.innerHTML = "";

    const gated = mountGrid({ rowDragManaged: true, isRowDraggable: node => node.id !== "b" });
    gated.api.setFocusedCell(1, 1);
    expect(press(gated.root, "ArrowDown", { altKey: true })).toBe(false);
    expect(shown(gated.api)).toBe("abcde");
  });

  it("announces a refused managed move (grouped)", async () => {
    const { root, api } = mountGrid({ rowDragManaged: true, groupDefaultExpanded: -1 } as any);
    api.setRowGroupColumns(["qty"]);
    api.setFocusedCell(1, 1);
    expect(press(root, "ArrowDown", { altKey: true })).toBe(true);
    await new Promise(resolve => setTimeout(resolve, 200));
    expect(root.querySelector(".pte-grid-sr-announcer")!.textContent).toBe("This row cannot be moved here");
  });

  it("is listed in the keyboard shortcuts", () => {
    const { api } = mountGrid({ rowDragManaged: true });
    const ids = api.getKeyboardShortcuts().map((s: any) => s.id);
    expect(ids).toEqual(expect.arrayContaining(["moveRowUp", "moveRowDown"]));
  });
});

describe("autoScrollStep", () => {
  it("is zero in the middle, grows into the bands, and caps past the edges", () => {
    expect(autoScrollStep(200, 0, 400)).toBe(0);
    expect(autoScrollStep(47, 0, 400)).toBe(-1);
    expect(autoScrollStep(0, 0, 400)).toBe(-24);
    expect(autoScrollStep(-50, 0, 400)).toBe(-24);
    expect(autoScrollStep(376, 0, 400)).toBe(12);
    expect(autoScrollStep(500, 0, 400)).toBe(24);
    // A short scroller keeps a middle: the band is a quarter of it.
    expect(autoScrollStep(50, 0, 100)).toBe(0);
    expect(autoScrollStep(0, 0, 0)).toBe(0);
  });
});
