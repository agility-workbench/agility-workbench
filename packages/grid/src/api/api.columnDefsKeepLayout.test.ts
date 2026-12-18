// @vitest-environment happy-dom
/**
 * New column definitions keep the user's layout unless they change it (finding #170). For a column
 * that stays, order, pinning and visibility come from the new definitions only when the declared
 * value differs from the previous definitions'; otherwise the live state is kept. Widths, sort and
 * filters were already kept.
 *
 * The regression this pins: re-sending identical definitions — what a React parent re-rendering an
 * inline `columnDefs` array does on every render — used to put every column back in its declared
 * order, pinning and visibility, undoing the user's moves, pins and hides.
 */
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createGrid } from "../createGrid";
import type { IGridAPI } from "../interfaces/iGridAPI";
import type { ColDef } from "../interfaces/column";
import type { GridCore } from "../core/core";

beforeAll(() => {
  (HTMLCanvasElement.prototype as any).getContext = () => ({
    font: "",
    measureText: (text: string) => ({ width: text.length * 7 }),
  });
});

let host: HTMLElement;

beforeEach(() => {
  document.body.innerHTML = "";
  host = document.createElement("div");
  host.style.height = "400px";
  host.style.width = "800px";
  document.body.appendChild(host);
});

/** A fresh array of fresh objects every call, with fresh inline functions — like a React render. */
const defs = (overrides: Record<string, Partial<ColDef>> = {}): ColDef[] =>
  ["a", "b", "c", "d"].map((id) => ({
    colId: id,
    key: id,
    label: id.toUpperCase(),
    valueFormatter: (p: { value: unknown }) => String(p.value),
    ...overrides[id],
  }));

const ROWS = [{ id: "1", a: 1, b: 2, c: 3, d: 4, e: 5 }];

function mount(columnDefs: ColDef[] = defs()): IGridAPI {
  return createGrid(host, { rowIdKey: "id", columnDefs, rowData: ROWS });
}

type Layout = { order: string[]; pinned: Record<string, string | null>; hidden: string[] };
function layout(api: IGridAPI): Layout {
  const state = api.getColumnState().slice().sort((x, y) => (x.order ?? 0) - (y.order ?? 0));
  return {
    order: state.map((s) => s.colId),
    pinned: Object.fromEntries(state.filter((s) => s.pinned).map((s) => [s.colId, s.pinned!])),
    hidden: state.filter((s) => s.hidden).map((s) => s.colId),
  };
}

/** The user moves `d` first, pins `b` right, hides `c` and resizes `a`. */
function arrange(api: IGridAPI) {
  api.moveColumn("d", 0);
  api.setColumnPinned("b", "right");
  api.setColumnVisible("c", false);
  api.setColumnWidth("a", 222);
}

const widthOf = (api: IGridAPI, colId: string) => api.getColumnState().find((s) => s.colId === colId)?.widthPx;

describe("new columnDefs keep the user's layout unless they change it", () => {
  it("identical definitions re-sent change nothing the user did", () => {
    const api = mount();
    arrange(api);
    const before = layout(api);
    expect(before.order).toEqual(["d", "a", "c", "b"]);

    api.updateGridOptions({ columnDefs: defs() });
    api.setColumnDefs(defs());

    expect(layout(api)).toEqual(before);
    expect(widthOf(api, "a")).toBe(222);
  });

  it("a declared pinned change applies; the rest of the user's layout stays", () => {
    const api = mount();
    arrange(api);
    api.setColumnDefs(defs({ a: { pinned: "left" } }));
    const after = layout(api);
    expect(after.pinned).toEqual({ a: "left", b: "right" });
    expect(after.hidden).toEqual(["c"]);
    // Unpinning b in the definitions is not a change either: b was never declared pinned.
    api.setColumnDefs(defs({ a: { pinned: "left" }, b: { pinned: undefined } }));
    expect(layout(api).pinned).toEqual({ a: "left", b: "right" });
    // Declaring a's pin away is a change.
    api.setColumnDefs(defs({ b: { pinned: undefined } }));
    expect(layout(api).pinned).toEqual({ b: "right" });
  });

  it("a declared hidden change applies", () => {
    const api = mount();
    arrange(api);
    api.setColumnDefs(defs({ d: { hidden: true } }));
    expect(layout(api).hidden.sort()).toEqual(["c", "d"]);
    api.setColumnDefs(defs({ c: { hidden: false } })); // c was never declared hidden: no change
    expect(layout(api).hidden).toEqual(["c"]); // d's declaration went back to shown: applied
  });

  it("reordering the definitions applies the declared order", () => {
    const api = mount();
    arrange(api);
    const reordered = defs();
    reordered.reverse(); // d, c, b, a
    api.setColumnDefs(reordered);
    // Pinning and visibility were not redeclared, so b stays pinned right and c hidden.
    expect(layout(api).order).toEqual(["d", "c", "a", "b"]);
    expect(layout(api).pinned).toEqual({ b: "right" });
  });

  it("an added column appears where it is declared; a removed one leaves no gap", () => {
    const api = mount();
    api.moveColumn("d", 0); // d a b c
    const next = defs().filter((d) => d.colId !== "c");
    next.splice(1, 0, { colId: "e", key: "e", label: "E" }); // declared: a e b d
    api.setColumnDefs(next);
    // Survivors a, b, d keep their live order (d before a before b) in the slots they occupy in
    // the declared list; e keeps its declared slot.
    expect(layout(api).order).toEqual(["d", "e", "a", "b"]);
  });

  it("the first definitions apply their declared layout as given", () => {
    const api = mount(defs({ b: { pinned: "left" }, c: { hidden: true } }));
    expect(layout(api)).toEqual({ order: ["b", "a", "c", "d"], pinned: { b: "left" }, hidden: ["c"] });
  });

  it("getColumnDefs round-trips through setColumnDefs", () => {
    const api = mount();
    arrange(api);
    const before = layout(api);
    api.setColumnDefs(api.getColumnDefs());
    expect(layout(api)).toEqual(before);
  });

  it("reports whether the declared layout changed, for the column panel's Reset point", () => {
    const api = mount();
    const model = (api.getCore() as GridCore).getColumnModel();
    api.setColumnDefs(defs());
    expect(model.didLastDefsChangeLayout()).toBe(false);
    api.setColumnDefs(defs({ a: { hidden: true } }));
    expect(model.didLastDefsChangeLayout()).toBe(true);
    api.setColumnDefs(defs({ a: { hidden: true } }));
    expect(model.didLastDefsChangeLayout()).toBe(false);
  });
});

describe("column panel Reset", () => {
  it("still returns to the declared layout after identical definitions were re-sent", async () => {
    const api = createGrid(host, { rowIdKey: "id", columnDefs: defs(), rowData: ROWS, columnPanel: true });
    await new Promise((r) => requestAnimationFrame(() => r(null)));
    arrange(api);
    api.setColumnDefs(defs()); // the re-render that must not move the Reset point
    const reset = host.querySelector<HTMLButtonElement>(".pte-column-panel-reset")!;
    expect(reset).toBeTruthy();
    reset.disabled = false;
    reset.click();
    expect(layout(api)).toEqual({ order: ["a", "b", "c", "d"], pinned: {}, hidden: [] });
  });
});
