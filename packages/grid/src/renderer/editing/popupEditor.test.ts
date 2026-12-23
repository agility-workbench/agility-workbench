// @vitest-environment happy-dom
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { createGrid, type CreateGridOptions } from "../../createGrid";
import { ColDef } from "../../interfaces/column";
import { reject } from "../../interfaces/gridOptions";
import type { IGridAPI } from "../../interfaces/iGridAPI";
import { ICellEditor, ICellEditorParams } from "./cellEditor";

// #49: popup editors (ColDef.cellEditorPopup / ICellEditor.isPopup). Geometry is covered in a real
// browser by scripts/interaction-probe ("editing-popup").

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

const raf = () => new Promise<void>(resolve => requestAnimationFrame(() => resolve()));

function mount(columnDefs: ColDef[], options: CreateGridOptions = {}) {
  document.body.innerHTML = "";
  host = document.createElement("div");
  Object.defineProperty(host, "clientHeight", { value: 400, configurable: true });
  document.body.appendChild(host);
  api = createGrid(host, {
    rowIdKey: "id", columnDefs, rowData: ["a", "b", "c"].map(id => ({ id, name: `Row ${id}`, note: "n" })), ...options,
  });
  root = host.querySelector<HTMLElement>(".pte-root")!;
}

const NAME: ColDef = { colId: "name", key: "name", label: "Name", editable: true, cellEditorPopup: true };
const NOTE: ColDef = { colId: "note", key: "note", label: "Note", editable: true };

const panel = () => host.querySelector<HTMLElement>(".pte-cell-editor-popup");
const input = () => panel()!.querySelector<HTMLInputElement>("input")!;
const markedCell = () => host.querySelector<HTMLElement>(".pte-cell-editing-popup");
const press = (target: Element, key: string, init: KeyboardEventInit = {}) =>
  target.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...init }));
const open = (rowId = "a", colId = "name") => api.startEditingCell({ rowId, colId });
const name = (rowId: string) => api.getRowNode(rowId)!.data.name;

describe("cellEditorPopup", () => {
  it("opens over the cell, which keeps its content, and commits on Enter", () => {
    mount([NAME, NOTE]);
    open();
    expect(document.activeElement).toBe(input());
    expect(panel()!.getAttribute("role")).toBe("dialog");
    expect(panel()!.getAttribute("aria-label")).toBe("Name");
    expect(markedCell()!.textContent).toBe("Row a");
    expect(host.querySelector(".pte-cell-editing")).toBeNull();

    input().value = "New";
    press(input(), "Enter");
    expect(panel()).toBeNull();
    expect(markedCell()).toBeNull();
    expect(name("a")).toBe("New");
    expect(document.activeElement).toBe(root);
  });

  it("Escape cancels", () => {
    mount([NAME]);
    open();
    input().value = "New";
    press(input(), "Escape");
    expect(panel()).toBeNull();
    expect(name("a")).toBe("Row a");
  });

  it("focus moving within the panel does not commit; leaving it does", () => {
    mount([NAME]);
    open();
    input().value = "New";
    // Pressing on a part of the editor that takes no focus lands on the panel itself.
    panel()!.focus();
    expect(panel()).not.toBeNull();
    press(panel()!, "x");
    panel()!.dispatchEvent(new FocusEvent("blur", { relatedTarget: root }));
    expect(panel()).toBeNull();
    expect(name("a")).toBe("New");
  });

  it("marks a refused commit on the panel and the cell, and clears it", () => {
    mount([{ ...NAME, valueParser: ({ value }) => (value === "bad" ? reject("No") : value) }]);
    open();
    input().value = "bad";
    press(input(), "Enter");
    expect(panel()!.classList.contains("pte-cell-invalid")).toBe(true);
    expect(markedCell()!.getAttribute("aria-invalid")).toBe("true");
    expect(input().title).toBe("No");
    press(input(), "Escape");
    expect(host.querySelector(".pte-cell-invalid, [aria-invalid]")).toBeNull();
  });

  it("follows its row when the rows reorder", async () => {
    mount([NAME]);
    open("a");
    input().value = "typed";
    api.setRowData(["c", "b", "a"].map(id => ({ id, name: `Row ${id}`, note: "n" })));
    await raf();
    await raf();
    expect(input().value).toBe("typed");
    expect(markedCell()!.textContent).toBe("Row a");
    expect(host.querySelectorAll(".pte-cell-editing-popup").length).toBe(1);
  });

  it("closes when its row is removed", async () => {
    mount([NAME]);
    open("b");
    api.applyTransaction({ remove: ["b"] });
    await raf();
    await raf();
    expect(panel()).toBeNull();
    expect(api.getEditingCell()).toBeNull();
  });

  it("Tab goes from a popup editor to an inline one and back", () => {
    mount([NAME, NOTE]);
    open();
    press(input(), "Tab");
    expect(panel()).toBeNull();
    const inline = host.querySelector<HTMLInputElement>(".pte-cell-editing input")!;
    expect(document.activeElement).toBe(inline);
    press(inline, "Tab", { shiftKey: true });
    expect(document.activeElement).toBe(input());
  });

  it("destroying the grid removes the panel", () => {
    mount([NAME]);
    open();
    api.destroy();
    expect(document.querySelector(".pte-cell-editor-popup")).toBeNull();
  });
});

describe("ICellEditor.isPopup", () => {
  const editor = (popup: boolean) => (params: ICellEditorParams): ICellEditor => {
    const el = document.createElement("input");
    el.value = params.value;
    return { init: () => undefined, getGui: () => el, getValue: () => el.value, isPopup: () => popup };
  };

  it("decides when the column does not say, and the column wins when it does", () => {
    mount([{ ...NAME, cellEditorPopup: undefined, cellEditor: editor(true) }]);
    open();
    expect(panel()).not.toBeNull();
    api.destroy();

    mount([{ ...NAME, cellEditorPopup: false, cellEditor: editor(true) }]);
    open();
    expect(panel()).toBeNull();
    expect(host.querySelector(".pte-cell-editing input")).not.toBeNull();
  });
});
