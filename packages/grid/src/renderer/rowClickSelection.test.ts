// @vitest-environment happy-dom
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { GridCore } from "../core/core";
import type { GridOptions } from "../interfaces/gridOptions";
import type { IMenuAdapter } from "../interfaces/iMenuAdapter";
import type { ITextMeasurer } from "../interfaces/iTextMeasure";
import { initDomRenderer } from "./dom";

/**
 * `rowSelection: { enableClickSelection: true }`: a press anywhere on a body row selects it (plain =
 * that row alone, Ctrl/Cmd toggles, Shift ranges), Space / Shift+Space do the same from the cell
 * cursor, and moving the cursor keeps the selected rows.
 */

beforeAll(() => {
  (HTMLCanvasElement.prototype as any).getContext = () => ({
    font: "",
    measureText: (text: string) => ({ width: text.length * 7 }),
  });
});

// An editor or menu a test leaves open holds the keyboard for the next one.
const mounted: { destroy(): void }[] = [];
afterEach(() => mounted.splice(0).forEach(grid => grid.destroy()));

const measurer: ITextMeasurer = { measure: (text: string) => text.length * 7 };
const menuAdapter: IMenuAdapter = {
  resolveMenuItems: (_ctx, defaults) => ({ items: defaults, cleanup: () => undefined }),
};

function mountGrid(options: Partial<GridOptions> = {}) {
  const container = document.createElement("div");
  Object.defineProperty(container, "clientHeight", { value: 400, configurable: true });
  document.body.appendChild(container);
  const core = new GridCore(measurer, {
    rowIdKey: "id",
    rowSelection: { enableClickSelection: true },
    ...options,
  } as GridOptions);
  core.dispatch({ type: "themeFontSet", headerFont: "12px sans", cellFont: "12px sans", reason: "test" } as any);
  const { renderer, api } = initDomRenderer(core, menuAdapter);
  renderer.attach(container);
  mounted.push(renderer);
  core.dispatch({ type: "init" });
  core.setColumnDefsFromProps([
    { colId: "region", key: "region", label: "Region" },
    { colId: "name", key: "name", label: "Name", editable: true },
  ]);
  api.setRowData(Array.from({ length: 6 }, (_, i) => ({
    id: `r${i}`, region: i % 2 === 0 ? "AMER" : "EMEA", name: `Account ${i}`,
  })));
  const root = container.querySelector<HTMLElement>(".pte-root")!;
  return { core, api, root };
}

const cellAt = (root: HTMLElement, viewIdx: number, colId: "region" | "name") =>
  [...root.querySelectorAll<HTMLElement>(`.pte-row[data-view-idx="${viewIdx}"] .pte-cell`)]
    .find(c => c.dataset.colIdx === (colId === "region" ? "0" : "1"))!;
const down = (el: HTMLElement, mods: MouseEventInit = {}) => {
  const e = new MouseEvent("mousedown", { bubbles: true, cancelable: true, ...mods });
  el.dispatchEvent(e);
  return e;
};
const up = () => document.dispatchEvent(new MouseEvent("mouseup", { bubbles: true }));
const click = (el: HTMLElement, mods: MouseEventInit = {}) => {
  const e = down(el, mods);
  up();
  el.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, ...mods }));
  return e;
};
const press = (root: HTMLElement, key: string, mods: KeyboardEventInit = {}) =>
  root.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...mods }));
const selected = (core: GridCore) => [...core.getSelectedRowIds()].sort();

describe("rowSelection.enableClickSelection: pointer", () => {
  it("is off by default: a click selects the cell", () => {
    const { core, root } = mountGrid({ rowSelection: true });
    click(cellAt(root, 1, "name"));
    expect(selected(core)).toEqual([]);
    expect(core.getSelectionSnapshot().kind).toBe("cell");
  });

  it("a plain click selects the row alone, and clicking it again keeps it selected", () => {
    const { core, root } = mountGrid();
    const events: string[] = [];
    core.on("selectionChanged", ev => events.push(ev.snapshot.kind));
    click(cellAt(root, 1, "name"));
    expect(selected(core)).toEqual(["r1"]);
    expect(events).toEqual(["row"]);
    click(cellAt(root, 1, "name"));
    expect(selected(core)).toEqual(["r1"]);
    click(cellAt(root, 3, "name"));
    expect(selected(core)).toEqual(["r3"]);
    expect(core.getActiveCell()).toMatchObject({ row: 3, colIdx: 1 });
    expect(core.getSelectionRange()).toBeNull();
  });

  it("Ctrl/Cmd toggles; Shift selects from the last picked row", () => {
    const { core, root } = mountGrid();
    click(cellAt(root, 1, "name"));
    click(cellAt(root, 3, "name"), { ctrlKey: true });
    expect(selected(core)).toEqual(["r1", "r3"]);
    click(cellAt(root, 5, "name"), { shiftKey: true });
    expect(selected(core)).toEqual(["r3", "r4", "r5"]);
    click(cellAt(root, 4, "name"), { metaKey: true });
    expect(selected(core)).toEqual(["r3", "r5"]);
  });

  it("toggling the last row off leaves an ordinary cell selection", () => {
    const { core, root } = mountGrid();
    click(cellAt(root, 1, "name"));
    click(cellAt(root, 1, "name"), { ctrlKey: true });
    expect(selected(core)).toEqual([]);
    expect(core.getSelectionSnapshot().kind).toBe("cell");
  });

  it("dragging to another cell selects a range instead; moving inside the pressed cell does not", () => {
    const { core, root } = mountGrid();
    down(cellAt(root, 1, "name"));
    cellAt(root, 1, "name").dispatchEvent(new MouseEvent("mousemove", { bubbles: true }));
    expect(selected(core)).toEqual(["r1"]);
    cellAt(root, 3, "name").dispatchEvent(new MouseEvent("mousemove", { bubbles: true }));
    up();
    expect(selected(core)).toEqual([]);
    expect(core.getSelectionRange()).toMatchObject({ rowStart: 1, rowEnd: 3, colStart: 1, colEnd: 1 });
  });

  it("works with cell selection off, leaving a plain press to the browser", () => {
    for (const cellSelection of [false, "text"] as const) {
      const { core, root } = mountGrid({ cellSelection });
      expect(click(cellAt(root, 1, "name")).defaultPrevented).toBe(false);
      expect(click(cellAt(root, 3, "name"), { shiftKey: true }).defaultPrevented).toBe(true);
      expect(selected(core)).toEqual(["r1", "r2", "r3"]);
      expect(core.getActiveCell()).toBeNull();
    }
  });

  it("single mode holds one row: Shift selects the row, Ctrl on it clears it", () => {
    const { core, root } = mountGrid({ rowSelection: { mode: "single", enableClickSelection: true } });
    click(cellAt(root, 1, "name"));
    click(cellAt(root, 3, "name"), { shiftKey: true });
    expect(selected(core)).toEqual(["r3"]);
    click(cellAt(root, 3, "name"));
    expect(selected(core)).toEqual(["r3"]);
    click(cellAt(root, 3, "name"), { ctrlKey: true });
    expect(selected(core)).toEqual([]);
  });

  it("a row isRowSelectable refuses: a plain click selects its cell, a modified one keeps the rows", () => {
    const { core, root } = mountGrid({ isRowSelectable: node => node.id !== "r2" });
    click(cellAt(root, 1, "name"));
    click(cellAt(root, 2, "name"), { ctrlKey: true });
    expect(selected(core)).toEqual(["r1"]);
    expect(core.getActiveCell()).toMatchObject({ row: 2 });
    click(cellAt(root, 2, "name"));
    expect(selected(core)).toEqual([]);
    expect(core.getSelectionSnapshot().kind).toBe("cell");
  });

  it("double-click still edits, with the row left selected", () => {
    const { core, root } = mountGrid();
    const cell = cellAt(root, 1, "name");
    click(cell);
    click(cell);
    cell.dispatchEvent(new MouseEvent("dblclick", { bubbles: true, cancelable: true }));
    expect(core.getEditingCell()).toMatchObject({ rowId: "r1", colId: "name" });
    expect(selected(core)).toEqual(["r1"]);
  });

  it("can be switched on a mounted grid", () => {
    const { core, api, root } = mountGrid({ rowSelection: true });
    api.updateGridOptions({ rowSelection: { enableClickSelection: true } });
    click(cellAt(root, 1, "name"));
    expect(selected(core)).toEqual(["r1"]);
    api.updateGridOptions({ rowSelection: true });
    click(cellAt(root, 2, "name"));
    expect(selected(core)).toEqual([]);
  });

  it("right-click selects an unselected row and keeps a selection it lands in", () => {
    const { core, root } = mountGrid({ isRowSelectable: node => node.id !== "r5" });
    const menu = (row: number) => cellAt(root, row, "name")
      .dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true }));
    click(cellAt(root, 1, "name"));
    click(cellAt(root, 2, "name"), { ctrlKey: true });
    menu(2);
    expect(selected(core)).toEqual(["r1", "r2"]);
    menu(4);
    expect(selected(core)).toEqual(["r4"]);
    // The menu must never act on rows other than the one under the pointer.
    menu(5);
    expect(selected(core)).toEqual([]);
    expect(core.getSelectionRange()).toMatchObject({ rowStart: 5, rowEnd: 5 });
  });
});

describe("rowSelection.enableClickSelection: keyboard", () => {
  it("arrows move the cursor and keep the rows; Space toggles, Shift+Space ranges", () => {
    const { core, root } = mountGrid();
    click(cellAt(root, 1, "name"));
    press(root, "ArrowDown");
    press(root, "ArrowDown");
    expect(selected(core)).toEqual(["r1"]);
    expect(core.getActiveCell()).toMatchObject({ row: 3, colIdx: 1 });
    press(root, " ");
    expect(selected(core)).toEqual(["r1", "r3"]);
    expect(core.getEditingCell()).toBeNull();
    press(root, "ArrowDown");
    press(root, "ArrowDown");
    press(root, " ", { shiftKey: true });
    expect(selected(core)).toEqual(["r3", "r4", "r5"]);
  });

  it("the cursor is painted while rows are selected, without highlightActiveCell", () => {
    const { root } = mountGrid();
    click(cellAt(root, 1, "name"));
    expect(cellAt(root, 1, "name").classList.contains("pte-active-cell")).toBe(true);
    press(root, "ArrowDown");
    expect(cellAt(root, 1, "name").classList.contains("pte-active-cell")).toBe(false);
    expect(cellAt(root, 2, "name").classList.contains("pte-active-cell")).toBe(true);
  });

  it("Shift+Arrow starts a cell range, which replaces the rows", () => {
    const { core, root } = mountGrid();
    click(cellAt(root, 1, "name"));
    press(root, "ArrowDown", { shiftKey: true });
    expect(selected(core)).toEqual([]);
    expect(core.getSelectionRange()).toMatchObject({ rowStart: 1, rowEnd: 2 });
  });

  it("without the option Space still opens the editor", () => {
    const { core, root } = mountGrid({ rowSelection: true });
    click(cellAt(root, 1, "name"));
    press(root, " ");
    expect(core.getEditingCell()).toMatchObject({ rowId: "r1" });
  });
});

describe("selectionPersistence: keep, sorting from the header", () => {
  it("a click on the sort icon keeps the cell selection on its row", () => {
    for (const selectionPersistence of ["keep", "clear"] as const) {
      const { core, api, root } = mountGrid({ rowSelection: true, selectionPersistence });
      api.setSortModel([{ colId: "name", dir: "asc" }]);
      click(cellAt(root, 1, "name"));
      const icon = [...root.querySelectorAll<HTMLElement>(".pte-hcell")]
        .find(h => h.textContent?.includes("Name"))!.querySelector<HTMLElement>(".pte-hcell-sort")!;
      icon.click();
      expect(api.getSortModel()[0]).toMatchObject({ dir: "desc" });
      if (selectionPersistence === "keep") {
        expect(core.getActiveCell()).toMatchObject({ row: 4, colIdx: 1 });
        expect(api.getSelection().rangeCells).toMatchObject([{ rowId: "r1", colId: "name" }]);
      } else {
        expect(core.getActiveCell()).toBeNull();
      }
    }
  });
});
