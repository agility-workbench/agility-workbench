// @vitest-environment happy-dom
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { createGrid, type CreateGridOptions } from "../../createGrid";
import { ColDef, ColumnType } from "../../interfaces/column";
import { reject } from "../../interfaces/gridOptions";
import { FilterType } from "../../interfaces/filter";
import type { IGridAPI } from "../../interfaces/iGridAPI";

// #53: Tab in an editor opens the next editable cell; tabToNextCell / navigateToNextCell hooks.

beforeAll(() => {
  (HTMLCanvasElement.prototype as any).getContext = () => ({
    font: "",
    measureText: (text: string) => ({ width: text.length * 7 }),
  });
});

let host: HTMLElement;
let api: IGridAPI;
let root: HTMLElement;

afterEach(() => api?.destroy());

const rows = () => ["a", "b", "c"].map((id, i) => ({ id, name: `Row ${i}`, note: `n${i}`, qty: i + 1, group: i < 2 ? "x" : "y" }));

const COLS: ColDef[] = [
  { colId: "name", key: "name", label: "Name", editable: true },
  { colId: "note", key: "note", label: "Note" }, // not editable: Tab skips it
  { colId: "qty", key: "qty", label: "Qty", type: ColumnType.NUMBER, editable: true },
];

function mount(options: CreateGridOptions = {}, columnDefs: ColDef[] = COLS) {
  document.body.innerHTML = "";
  host = document.createElement("div");
  Object.defineProperty(host, "clientHeight", { value: 400, configurable: true });
  document.body.appendChild(host);
  api = createGrid(host, { rowIdKey: "id", columnDefs, rowData: rows(), ...options });
  root = host.querySelector<HTMLElement>(".pte-root")!;
}

const input = () => host.querySelector<HTMLInputElement>(".pte-cell-editor-input");
const at = () => {
  const cell = api.getEditingCell();
  return cell && `${cell.rowId}.${cell.colId}`;
};
const cursor = () => {
  const { active } = api.getSelection();
  return active && [active.row, active.colIdx, active.rowPinned].filter(v => v !== undefined).join(".");
};

function key(target: Element, k: string, init: KeyboardEventInit = {}): KeyboardEvent {
  const event = new KeyboardEvent("keydown", { key: k, bubbles: true, cancelable: true, ...init });
  target.dispatchEvent(event);
  return event;
}
const tab = (shiftKey = false) => key(input()!, "Tab", { shiftKey });

function edit(rowId: string, colId: string) {
  api.startEditingCell({ rowId, colId });
  expect(at()).toBe(`${rowId}.${colId}`);
}

describe("Tab in an editor", () => {
  it("commits, skips cells that cannot be edited, and wraps to the next row", () => {
    mount();
    edit("a", "name");
    input()!.value = "Zed";
    tab();
    expect(api.getRowNode("a")!.data.name).toBe("Zed");
    expect(at()).toBe("a.qty");
    expect(document.activeElement).toBe(input());
    tab();
    expect(at()).toBe("b.name");
    expect(cursor()).toBe("1.0");
  });

  it("Shift+Tab goes back, wrapping to the end of the previous row", () => {
    mount();
    edit("b", "name");
    tab(true);
    expect(at()).toBe("a.qty");
    tab(true);
    expect(at()).toBe("a.name");
  });

  it("stays on the edited cell, closed, when no editable cell is left", () => {
    mount();
    api.dispatch({ type: "focusSet", viewIdx: 2, colIdx: 2, reason: "mouse" });
    edit("c", "qty");
    tab();
    expect(at()).toBeNull();
    expect(cursor()).toBe("2.2");
    expect(document.activeElement).toBe(root);
    // From here Tab is the browser's again, so the keyboard is not trapped.
    expect(key(root, "Tab").defaultPrevented).toBe(false);
  });

  it("a refused commit keeps the editor where it is", () => {
    const hook = vi.fn();
    mount({ tabToNextCell: hook }, [
      { ...COLS[0], valueParser: () => reject("no") }, COLS[2],
    ]);
    edit("a", "name");
    tab();
    expect(at()).toBe("a.name");
    expect(hook).not.toHaveBeenCalled();
  });

  it("sees editability as the commit left it", () => {
    mount({}, [COLS[0], { ...COLS[2], editable: ({ data }) => data.name === "open" }]);
    edit("a", "name");
    input()!.value = "open";
    tab();
    expect(at()).toBe("a.qty");
    edit("b", "name");
    tab();
    expect(at()).toBe("c.name");
  });

  it("follows the edited row along when the commit re-sorts it", () => {
    mount({ initialSort: [{ colId: "name", direction: "asc" }] as any });
    edit("a", "name");
    input()!.value = "Zzz"; // a moves to the end
    tab();
    expect(at()).toBe("a.qty");
    expect(cursor()).toBe("2.2");
  });

  it("wraps to the row that was next before the commit moved the edited one", () => {
    mount({ initialSort: [{ colId: "qty", direction: "asc" }] as any });
    edit("a", "qty");
    input()!.value = "99";
    tab();
    expect(at()).toBe("b.name");
    expect(cursor()).toBe("0.0");
  });

  it("goes on from a row the commit filtered out", () => {
    mount();
    api.setFilterModel([{
      key: "qty", colId: "qty", filters: [{ type: FilterType.LT, values: [10] }],
    }] as any);
    edit("a", "qty");
    input()!.value = "50";
    tab();
    expect(api.getDisplayedRowCount()).toBe(2);
    expect(at()).toBe("b.name");
    expect(cursor()).toBe("0.0");
  });

  it("skips group rows", () => {
    mount({ groupDefaultExpanded: -1 }, [...COLS, { colId: "group", key: "group", label: "G", rowGroup: true } as ColDef]);
    edit("b", "qty");
    tab();
    expect(at()).toBe("c.name");
  });

  it("skips cells a colSpan covers", () => {
    mount({}, [
      { ...COLS[0], colSpan: ({ data }) => (data.id === "a" ? 2 : 1) },
      { ...COLS[1], editable: true },
      COLS[2],
    ]);
    edit("a", "name");
    tab();
    expect(at()).toBe("a.qty");
    edit("b", "name");
    tab();
    expect(at()).toBe("b.note");
  });

  it("enters pinned rows only when they are editable", () => {
    const pinned = { pinnedTopRowData: [{ id: "p", name: "P", note: "", qty: 0 }] };
    mount(pinned);
    edit("a", "name");
    tab(true);
    expect(at()).toBeNull();
    api.destroy();
    mount({ ...pinned, pinnedRowsEditable: true });
    edit("a", "name");
    tab(true);
    expect(at()).toBe("p:top:p.qty");
    tab();
    expect(at()).toBe("a.name");
  });

  it("moves without opening under suppressKeyboardEdit, and not at all with moveAfterEdit: false", () => {
    mount({ suppressKeyboardEdit: true });
    edit("a", "name");
    tab();
    expect(at()).toBeNull();
    expect(cursor()).toBe("0.2");
    api.updateGridOptions({ moveAfterEdit: false });
    edit("a", "name");
    tab();
    expect(at()).toBeNull();
    expect(cursor()).toBe("0.2");
  });
});

describe("tabToNextCell", () => {
  it("is told where Tab would go, and may name another cell, none, or keep the default", () => {
    let answer: any;
    const hook = vi.fn(() => answer);
    mount({ tabToNextCell: hook });
    edit("a", "name");
    tab();
    expect(hook).toHaveBeenCalledWith({
      previousCell: expect.objectContaining({ rowId: "a", colId: "name" }),
      nextCell: expect.objectContaining({ rowId: "a", colId: "qty" }),
      backwards: false,
      editing: true,
    });
    expect(at()).toBe("a.qty"); // undefined → the default

    answer = { rowId: "c", colId: "name" };
    tab();
    expect(at()).toBe("c.name");

    answer = { rowId: "b", colId: "note" }; // not editable: move there, open nothing
    tab();
    expect(at()).toBeNull();
    expect(cursor()).toBe("1.1");

    answer = null;
    edit("b", "name");
    tab();
    expect(at()).toBeNull();
    expect(cursor()).toBe("1.1");
  });

  it("outside an editor, walks the cells it returns and otherwise lets Tab leave", () => {
    mount({ tabToNextCell: ({ nextCell }) => nextCell });
    api.dispatch({ type: "focusSet", viewIdx: 1, colIdx: 1, reason: "mouse" });
    expect(key(root, "Tab").defaultPrevented).toBe(true);
    expect(cursor()).toBe("1.2");
    key(root, "Tab");
    expect(cursor()).toBe("2.0");
    key(root, "Tab", { shiftKey: true });
    expect(cursor()).toBe("1.2");
    api.dispatch({ type: "focusSet", viewIdx: 2, colIdx: 2, reason: "mouse" });
    expect(key(root, "Tab").defaultPrevented).toBe(false); // the last cell: nextCell is null
    expect(key(root, "Tab", { ctrlKey: true }).defaultPrevented).toBe(false);
  });

  it("is not listed as a shortcut", () => {
    mount({ tabToNextCell: ({ nextCell }) => nextCell, navigateToNextCell: () => undefined });
    expect(api.getKeyboardShortcuts().map(s => s.id).filter(id => /ToNextCell/.test(id))).toEqual([]);
  });
});

describe("navigateToNextCell", () => {
  it("redirects, blocks, or leaves a plain arrow alone", () => {
    let answer: any;
    const hook = vi.fn((_: any) => answer);
    mount({ navigateToNextCell: hook });
    api.dispatch({ type: "focusSet", viewIdx: 0, colIdx: 0, reason: "mouse" });

    key(root, "ArrowDown");
    expect(cursor()).toBe("1.0");
    expect(hook.mock.calls[0][0]).toMatchObject({
      previousCell: { rowId: "a", colId: "name" }, nextCell: { rowId: "b", colId: "name" }, direction: "down",
    });

    answer = null;
    expect(key(root, "ArrowDown").defaultPrevented).toBe(true);
    expect(cursor()).toBe("1.0");

    answer = { rowId: "c", colId: "qty" };
    key(root, "ArrowDown");
    expect(cursor()).toBe("2.2");

    answer = { rowId: "nope", colId: "qty" };
    key(root, "ArrowDown");
    expect(cursor()).toBe("2.2");
  });

  it("is not asked about range extension or block jumps, and reports the edge as null", () => {
    const hook = vi.fn((_: any): any => null);
    mount({ navigateToNextCell: hook });
    api.dispatch({ type: "focusSet", viewIdx: 0, colIdx: 0, reason: "mouse" });
    key(root, "ArrowDown", { shiftKey: true });
    key(root, "ArrowDown", { ctrlKey: true });
    expect(hook).not.toHaveBeenCalled();
    api.dispatch({ type: "focusSet", viewIdx: 0, colIdx: 0, reason: "mouse" });
    key(root, "ArrowUp"); // null also keeps ArrowUp out of the header
    expect(hook.mock.calls[0][0].nextCell).toBeNull();
    expect(cursor()).toBe("0.0");
  });

  it("in RTL the left arrow's next cell is the next column", () => {
    const hook = vi.fn((_: any) => undefined);
    mount({ navigateToNextCell: hook, enableRtl: true });
    api.dispatch({ type: "focusSet", viewIdx: 0, colIdx: 0, reason: "mouse" });
    key(root, "ArrowLeft");
    expect(hook.mock.calls[0][0]).toMatchObject({ direction: "left", nextCell: { colId: "note" } });
    expect(cursor()).toBe("0.1");
  });
});
