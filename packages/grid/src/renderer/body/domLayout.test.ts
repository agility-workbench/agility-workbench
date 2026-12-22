// @vitest-environment happy-dom
/**
 * `domLayout: "autoHeight"` (finding #33): the grid grows to its rows. happy-dom does no layout, so
 * this checks the wiring — the root class, the live switch, the paginationAutoPageSize guard and
 * the scrollbar decision; the layout probe (`dom-auto-height*` cases) checks the real layout.
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createGrid } from "../../createGrid";
import type { CreateGridOptions } from "../../createGrid";
import { ColumnType } from "../../interfaces/column";
import type { IGridAPI } from "../../interfaces/iGridAPI";

beforeAll(() => {
  (HTMLCanvasElement.prototype as any).getContext = () => ({
    font: "",
    measureText: (text: string) => ({ width: text.length * 7 }),
  });
});

let host: HTMLElement;
let api: IGridAPI | null = null;
beforeEach(() => {
  document.body.innerHTML = "";
  host = document.createElement("div");
  host.style.width = "800px";
  document.body.appendChild(host);
});
afterEach(() => {
  api?.destroy();
  api = null;
  vi.restoreAllMocks();
});

const raf = () => new Promise<void>(resolve => requestAnimationFrame(() => resolve()));
const rows = Array.from({ length: 30 }, (_, i) => ({ id: i + 1, name: `Row ${i + 1}` }));

function mount(extra: Partial<CreateGridOptions> = {}): IGridAPI {
  api = createGrid(host, {
    rowIdKey: "id",
    columnDefs: [{ key: "name", label: "Name", type: ColumnType.STRING }],
    rowData: rows,
    ...extra,
  });
  return api;
}

const root = () => host.querySelector<HTMLElement>(".pte-root")!;

describe('domLayout: "autoHeight"', () => {
  it("marks the root, and leaves it unmarked by default", async () => {
    mount();
    await raf();
    expect(root().classList.contains("pte-dom-auto-height")).toBe(false);
    api!.destroy();
    mount({ domLayout: "autoHeight" });
    await raf();
    expect(root().classList.contains("pte-dom-auto-height")).toBe(true);
  });

  it("switches live through updateGridOptions, back to the top of the rows", async () => {
    const grid = mount();
    await raf();
    const body = host.querySelector<HTMLElement>(".pte-body")!;
    body.scrollTop = 200;
    grid.updateGridOptions({ domLayout: "autoHeight" });
    expect(root().classList.contains("pte-dom-auto-height")).toBe(true);
    expect(body.scrollTop).toBe(0);
    grid.updateGridOptions({ domLayout: "normal" });
    expect(root().classList.contains("pte-dom-auto-height")).toBe(false);
  });

  it("ignores paginationAutoPageSize with one warning: the height follows the page, not the reverse", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const grid = mount({ domLayout: "autoHeight", pagination: true, pageSize: 10, paginationAutoPageSize: true });
    await raf();
    expect(warn.mock.calls.filter(c => String(c[0]).includes("paginationAutoPageSize is ignored under domLayout"))).toHaveLength(1);
    expect(grid.getPaginationInfo().pageSize).toBe(10);
  });

  it("an unknown value means the default", async () => {
    mount({ domLayout: "tall" as any });
    await raf();
    expect(root().classList.contains("pte-dom-auto-height")).toBe(false);
  });
});
