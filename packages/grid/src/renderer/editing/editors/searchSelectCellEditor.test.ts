// @vitest-environment happy-dom
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { createGrid, type CreateGridOptions } from "../../../createGrid";
import type { ColDef } from "../../../interfaces/column";
import type { IGridAPI } from "../../../interfaces/iGridAPI";
import type { SelectValueAsyncParams, SelectValueSource } from "../cellEditor";

// #50: the searchable select editor, driven through a grid.

beforeAll(() => {
  (HTMLCanvasElement.prototype as any).getContext = () => ({
    font: "",
    measureText: (text: string) => ({ width: text.length * 7 }),
  });
});

let host: HTMLElement;
let api: IGridAPI;

afterEach(() => api?.destroy());

const COUNTRIES = [
  { value: "DE", label: "Germany" }, { value: "JP", label: "Japan" }, { value: "AR", label: "Argentina" },
  { value: null, label: "None" },
];

function mount(values: SelectValueSource | undefined = COUNTRIES, colDef: Partial<ColDef> = {}, options: CreateGridOptions = {}) {
  document.body.innerHTML = "";
  host = document.createElement("div");
  Object.defineProperty(host, "clientHeight", { value: 400, configurable: true });
  document.body.appendChild(host);
  api = createGrid(host, {
    rowIdKey: "id",
    columnDefs: [
      { colId: "country", key: "country", label: "Country", editable: true, cellEditor: "searchSelect", cellEditorParams: { values }, ...colDef },
      { colId: "name", key: "name", label: "Name", editable: true },
    ],
    rowData: [{ id: "a", country: "JP", name: "x" }, { id: "b", country: null, name: "y" }],
    ...options,
  });
}

const open = (rowId = "a") => api.startEditingCell({ rowId, colId: "country" });
const input = () => host.querySelector<HTMLInputElement>(".pte-search-select-input")!;
const optionEls = () => [...host.querySelectorAll<HTMLElement>("[role=option]")];
const labels = () => optionEls().map(el => el.textContent);
const active = () => host.querySelector(".pte-search-select-option-active")?.textContent ?? null;
const status = () => host.querySelector("[role=status].pte-search-select-status")!.textContent;
const value = (rowId = "a") => api.getRowNode(rowId)!.data.country;
function search(text: string) {
  input().value = text;
  input().dispatchEvent(new Event("input", { bubbles: true }));
}
function press(key: string, init: KeyboardEventInit = {}) {
  const event = new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...init });
  input().dispatchEvent(event);
  return event;
}

describe("searchSelect editor", () => {
  it("opens in a popup on the current value, as a combobox", () => {
    mount();
    open();
    expect(input().closest(".pte-cell-editor-popup")).not.toBeNull();
    expect(document.activeElement).toBe(input());
    expect(input().placeholder).toBe("Japan");
    expect(labels()).toEqual(["Germany", "Japan", "Argentina", "None"]);
    expect(active()).toBe("Japan");

    const list = host.querySelector("[role=listbox]")!;
    expect(input().getAttribute("role")).toBe("combobox");
    expect(input().getAttribute("aria-controls")).toBe(list.id);
    expect(input().getAttribute("aria-activedescendant")).toBe(optionEls()[1].id);
    expect(optionEls().map(el => el.getAttribute("aria-selected"))).toEqual(["false", "true", "false", "false"]);
  });

  it("filters by label, ignoring case, and Enter commits the highlighted value", () => {
    mount();
    open();
    search("AN");
    expect(labels()).toEqual(["Germany", "Japan"]);
    expect(active()).toBe("Germany");
    press("ArrowDown");
    press("ArrowDown"); // stops at the end
    expect(active()).toBe("Japan");
    press("ArrowUp");
    press("Enter");
    expect(value()).toBe("DE");
    expect(api.getEditingCell()).toBeNull();
  });

  it("Tab commits and goes on to the next cell", () => {
    mount();
    open();
    search("arg");
    press("Tab");
    expect(value()).toBe("AR");
    expect(api.getEditingCell()).toMatchObject({ rowId: "a", colId: "name" });
  });

  it("a click commits the option and an option can clear the cell", () => {
    mount();
    open();
    const none = optionEls()[3];
    const down = new MouseEvent("mousedown", { bubbles: true, cancelable: true });
    none.dispatchEvent(down);
    expect(down.defaultPrevented).toBe(true); // focus stays in the search box
    none.click();
    expect(value()).toBeNull();
    expect(api.getEditingCell()).toBeNull();
  });

  it("leaving without choosing keeps the value", () => {
    mount();
    open();
    search("ger");
    input().dispatchEvent(new FocusEvent("blur", { relatedTarget: host.querySelector(".pte-root") }));
    expect(api.getEditingCell()).toBeNull();
    expect(value()).toBe("JP");

    open();
    search("ger");
    api.stopEditing();
    expect(value()).toBe("JP");
    open();
    press("ArrowUp");
    press("Escape");
    expect(value()).toBe("JP");
  });

  it("refuses Enter on a search nothing matches", () => {
    mount();
    open();
    search("zzz");
    expect(status()).toBe("No matches");
    press("Enter");
    expect(api.getEditingCell()).not.toBeNull();
    expect(host.querySelector(".pte-cell-editor-popup.pte-cell-invalid")).not.toBeNull();
    search("jap");
    press("Enter");
    expect(api.getEditingCell()).toBeNull();
  });

  it("Enter on an empty cell with nothing typed just closes", () => {
    mount(["x", "y"]);
    open("b");
    expect(active()).toBeNull();
    expect(input().placeholder).toBe("Search");
    press("Enter");
    expect(api.getEditingCell()).toBeNull();
    expect(value("b")).toBeNull();
  });

  it("typing on the cell seeds the search", () => {
    mount();
    api.dispatch({ type: "editStart", cell: { rowId: "a", colId: "country" }, source: "keyboard", charPress: "g" });
    expect(input().value).toBe("g");
    expect(active()).toBe("Germany");
  });

  it("draws a long list in parts and keeps the current value reachable", () => {
    mount(Array.from({ length: 1000 }, (_, i) => `v${i}`));
    open("b");
    expect(optionEls().length).toBe(100);
    expect(optionEls()[0].getAttribute("aria-setsize")).toBe("1000");
    press("ArrowUp"); // from nothing: the last option
    expect(active()).toBe("v999");
    expect(input().getAttribute("aria-activedescendant")).toBe(optionEls()[999].id);
  });

  it("an async source shows Loading, in the grid's locale, then its options", () => {
    let load!: SelectValueAsyncParams;
    mount((params) => { load = params; }, {}, { localeText: { selectEditorLoading: "Lädt…" } });
    open();
    expect(status()).toBe("Lädt…");
    press("Enter"); // nothing to choose yet: closes without writing
    expect(api.getEditingCell()).toBeNull();
    expect(load.signal.aborted).toBe(true);

    open();
    load.success(["JP", "KR"]);
    expect(status()).toBe("");
    expect(active()).toBe("JP");
    search("k");
    press("Enter");
    expect(value()).toBe("KR");
  });

  it("a failed load leaves the current value to choose", () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => undefined);
    mount(() => { throw new Error("down"); });
    open();
    expect(labels()).toEqual(["JP"]);
    expect(error).toHaveBeenCalled();
    error.mockRestore();
  });

  it("Enter that accepts an input-method composition does not commit", () => {
    mount();
    open();
    press("Enter", { isComposing: true });
    expect(api.getEditingCell()).not.toBeNull();
  });
});
