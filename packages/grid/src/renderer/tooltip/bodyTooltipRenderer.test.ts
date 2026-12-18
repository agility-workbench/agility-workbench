// @vitest-environment happy-dom
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { GridCore } from "../../core/core";
import type { ColDef } from "../../interfaces/column";
import type { GridOptions } from "../../interfaces/gridOptions";
import type { IMenuAdapter } from "../../interfaces/iMenuAdapter";
import type { ITextMeasurer } from "../../interfaces/iTextMeasure";
import type { GridEventTooltipParams } from "../../events/events";
import { initDomRenderer } from "../dom";
import type { TooltipComponentParams } from "./tooltipComponent";
import { registerRendererTooltipTarget } from "./rendererTooltipTarget";

/**
 * Tooltips through the real renderer: hover timing, the content precedence chain (column getter →
 * field → row presentation → defaults → clipped-text auto tooltip), header tooltips, the API,
 * dismissal (Escape, scroll, disable), keyboard focus, custom components, renderer subtargets, and
 * the tooltipShow / tooltipHide events with aria-describedby kept in step.
 */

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

const raf = () => new Promise<void>(resolve => requestAnimationFrame(() => resolve()));
const tick = (ms = 0) => new Promise<void>(resolve => setTimeout(resolve, ms));

const ROWS = [
  { id: "r0", name: "Alpha", note: "First row", price: 10 },
  { id: "r1", name: "Beta", note: "Second row", price: 20 },
  { id: "r2", name: "Gamma", note: "", price: 30 },
];

const FAST = { showDelay: 0, hideDelay: 0 };

async function mount(colDefs: ColDef[], options: Partial<GridOptions> = {}) {
  document.body.innerHTML = "";
  const container = document.createElement("div");
  Object.defineProperty(container, "clientHeight", { value: 400, configurable: true });
  document.body.appendChild(container);
  const core = new GridCore(measurer, { rowIdKey: "id", tooltip: FAST, ...options } as any);
  core.dispatch({ type: "themeFontSet", headerFont: "12px sans", cellFont: "12px sans", reason: "test" } as any);
  const { renderer, api } = initDomRenderer(core, menuAdapter);
  renderer.attach(container);
  core.dispatch({ type: "init" });
  core.setColumnDefsFromProps(colDefs);
  api.setRowData(ROWS.map(r => ({ ...r })));
  await raf();
  await raf();
  const shown: GridEventTooltipParams[] = [];
  const hidden: GridEventTooltipParams[] = [];
  core.on("tooltipShow", ev => shown.push(ev));
  core.on("tooltipHide", ev => hidden.push(ev));
  return { container, core, api, renderer, shown, hidden };
}

function cell(container: HTMLElement, viewIdx: number, colIdx: number): HTMLElement {
  const el = container.querySelector<HTMLElement>(
    `.pte-row[data-view-idx="${viewIdx}"] .pte-cell[data-col-idx="${colIdx}"]`,
  );
  if (!el) throw new Error(`no cell at ${viewIdx}/${colIdx}`);
  return el;
}

function headerCell(container: HTMLElement, label: string): HTMLElement {
  const el = [...container.querySelectorAll<HTMLElement>(".pte-hcell")].find(h => h.textContent?.includes(label));
  if (!el) throw new Error(`no header cell ${label}`);
  return el;
}

function over(el: Element) {
  el.dispatchEvent(new MouseEvent("mouseover", { bubbles: true, clientX: 5, clientY: 5 }));
}

function out(el: Element, to: Element | null = null) {
  el.dispatchEvent(new MouseEvent("mouseout", { bubbles: true, relatedTarget: to, clientX: 500, clientY: 500 }));
}

const tooltipText = () => document.querySelector(".pte-tooltip")?.textContent ?? null;
const tooltipVisible = () => {
  const el = document.querySelector<HTMLElement>(".pte-tooltip");
  return !!el && el.isConnected && el.style.display !== "none" && (el.textContent ?? "").length > 0;
};

/** Pretend a cell's content is clipped (happy-dom has no layout, so widths are all 0). */
function clip(el: HTMLElement) {
  for (const target of [el, el.firstElementChild as HTMLElement | null]) {
    if (!target) continue;
    Object.defineProperty(target, "scrollWidth", { value: 200, configurable: true });
    Object.defineProperty(target, "clientWidth", { value: 50, configurable: true });
  }
}

describe("body tooltips on hover", () => {
  it("shows tooltipField text, fires tooltipShow with the cell, and describes the cell", async () => {
    const { container, shown } = await mount([
      { colId: "name", key: "name", label: "Name", tooltipField: "note" },
    ]);
    const target = cell(container, 1, 0);
    over(target);
    await tick(5);

    expect(tooltipText()).toBe("Second row");
    expect(shown).toEqual([
      { location: "body", colId: "name", colInstanceId: expect.any(String), rowId: "r1", colIdx: 0, viewIdx: 1 },
    ]);
    const describedBy = target.getAttribute("aria-describedby");
    expect(describedBy).toBeTruthy();
    expect(document.getElementById(describedBy!)?.textContent).toBe("Second row");
  });

  it("waits for showDelay before opening", async () => {
    const { container, shown } = await mount(
      [{ colId: "name", key: "name", label: "Name", tooltipField: "note" }],
      { tooltip: { showDelay: 60, hideDelay: 0 } },
    );
    over(cell(container, 0, 0));
    await tick(15);
    expect(shown).toHaveLength(0);
    expect(tooltipVisible()).toBe(false);
    await tick(80);
    expect(shown).toHaveLength(1);
    expect(tooltipText()).toBe("First row");
  });

  it("leaving the cell hides it after hideDelay, fires tooltipHide and drops aria-describedby", async () => {
    const { container, shown, hidden } = await mount(
      [{ colId: "name", key: "name", label: "Name", tooltipField: "note" }],
      { tooltip: { showDelay: 0, hideDelay: 40 } },
    );
    const target = cell(container, 0, 0);
    over(target);
    await tick(5);
    expect(shown).toHaveLength(1);

    out(target);
    await tick(10);
    expect(hidden).toHaveLength(0);
    await tick(60);
    expect(hidden).toEqual([shown[0]]);
    expect(target.hasAttribute("aria-describedby")).toBe(false);
  });

  it("moving to another cell re-targets the tooltip", async () => {
    const { container, shown } = await mount([
      { colId: "name", key: "name", label: "Name", tooltipField: "note" },
    ]);
    over(cell(container, 0, 0));
    await tick(5);
    const second = cell(container, 1, 0);
    out(cell(container, 0, 0), second);
    over(second);
    await tick(5);
    expect(tooltipText()).toBe("Second row");
    expect(shown.map(s => s.rowId)).toEqual(["r0", "r1"]);
  });

  it("an empty field value shows nothing", async () => {
    const { container, shown } = await mount([
      { colId: "name", key: "name", label: "Name", tooltipField: "note" },
    ]);
    over(cell(container, 2, 0)); // note: ""
    await tick(5);
    expect(shown).toHaveLength(0);
    expect(tooltipVisible()).toBe(false);
  });

  it("tooltip: false turns every tooltip off", async () => {
    const { container, api, shown } = await mount(
      [{ colId: "name", key: "name", label: "Name", tooltipField: "note", headerTooltip: "Names" }],
      { tooltip: false },
    );
    over(cell(container, 0, 0));
    over(headerCell(container, "Name"));
    api.showTooltip({ rowId: "r0", colId: "name" });
    await tick(5);
    expect(shown).toHaveLength(0);
  });
});

describe("content precedence", () => {
  it("tooltipValueGetter wins over tooltipField and receives the cell's params", async () => {
    const seen: TooltipComponentParams[] = [];
    const { container } = await mount([
      {
        colId: "price", key: "price", label: "Price", tooltipField: "note",
        tooltipValueGetter: (p: TooltipComponentParams) => {
          seen.push(p);
          return `Price is ${p.value}`;
        },
      },
    ]);
    over(cell(container, 1, 0));
    await tick(5);
    expect(tooltipText()).toBe("Price is 20");
    expect(seen.at(-1)).toMatchObject({ value: 20, rowId: "r1", rowIndex: 1, location: "body", data: { id: "r1" } });
  });

  it("a getter returning an empty string suppresses the tooltip", async () => {
    const { container, shown } = await mount([
      { colId: "name", key: "name", label: "Name", tooltipValueGetter: () => "" },
    ]);
    over(cell(container, 0, 0));
    await tick(5);
    expect(shown).toHaveLength(0);
  });

  it("row presentation content beats a defaultColDef getter, and a column's own field beats both", async () => {
    const { container } = await mount(
      [
        { colId: "name", key: "name", label: "Name" },
        { colId: "note", key: "note", label: "Note", tooltipField: "name" },
      ],
      {
        defaultColDef: { tooltipValueGetter: () => "from defaultColDef" },
        getRowPresentation: ({ rowId }: { rowId: string }) =>
          rowId === "r0" ? { tooltip: { content: "from the row" } } : undefined,
      } as Partial<GridOptions>,
    );
    over(cell(container, 0, 0));
    await tick(5);
    expect(tooltipText()).toBe("from the row");

    out(cell(container, 0, 0), cell(container, 1, 0));
    over(cell(container, 1, 0));
    await tick(5);
    expect(tooltipText()).toBe("from defaultColDef");

    out(cell(container, 1, 0), cell(container, 0, 1));
    over(cell(container, 0, 1));
    await tick(5);
    expect(tooltipText()).toBe("Alpha");
  });

  it("an explicit tooltipComponent outranks the column's own field and gets tooltipComponentParams", async () => {
    const received: TooltipComponentParams[] = [];
    const Tip = (p: TooltipComponentParams) => {
      received.push(p);
      const el = document.createElement("div");
      el.className = "custom-tip";
      el.textContent = `[${p.content}] ${(p as any).prefix}`;
      return el;
    };
    const { container } = await mount([
      {
        colId: "name", key: "name", label: "Name",
        tooltipField: "note", tooltipComponent: Tip, tooltipComponentParams: { prefix: "extra" },
      },
    ]);
    over(cell(container, 0, 0));
    await tick(5);
    expect(document.querySelector(".pte-tooltip .custom-tip")?.textContent).toBe("[undefined] extra");
    expect(received.at(-1)).toMatchObject({ value: "Alpha", location: "body", prefix: "extra" });
    expect(typeof received.at(-1)!.hide).toBe("function");
  });
});

describe("clipped-text tooltip", () => {
  it("shows a clipped cell's formatted text, and nothing for a cell that fits", async () => {
    const { container, shown } = await mount([{ colId: "name", key: "name", label: "Name" }]);
    over(cell(container, 0, 0));
    await tick(5);
    expect(shown).toHaveLength(0);

    clip(cell(container, 1, 0));
    out(cell(container, 0, 0), cell(container, 1, 0));
    over(cell(container, 1, 0));
    await tick(5);
    expect(tooltipText()).toBe("Beta");
  });

  it("suppressAutoTooltip on the column or the grid turns it off", async () => {
    const byColumn = await mount([{ colId: "name", key: "name", label: "Name", suppressAutoTooltip: true }]);
    clip(cell(byColumn.container, 0, 0));
    over(cell(byColumn.container, 0, 0));
    await tick(5);
    expect(byColumn.shown).toHaveLength(0);

    const byGrid = await mount(
      [{ colId: "name", key: "name", label: "Name" }],
      { tooltip: { ...FAST, suppressAutoTooltip: true } },
    );
    clip(cell(byGrid.container, 0, 0));
    over(cell(byGrid.container, 0, 0));
    await tick(5);
    expect(byGrid.shown).toHaveLength(0);
  });
});

describe("header tooltips", () => {
  it("headerTooltip shows on the header cell with location header", async () => {
    const { container, shown } = await mount([
      { colId: "name", key: "name", label: "Name", headerTooltip: "The account name" },
    ]);
    const h = headerCell(container, "Name");
    over(h);
    await tick(5);
    expect(tooltipText()).toBe("The account name");
    expect(shown.at(-1)).toMatchObject({ location: "header", colId: "name", rowId: null, colIdx: null, viewIdx: null });
    expect(h.getAttribute("aria-describedby")).toBeTruthy();
  });

  it("a header without headerTooltip shows nothing", async () => {
    const { container, shown } = await mount([{ colId: "name", key: "name", label: "Name" }]);
    over(headerCell(container, "Name"));
    await tick(5);
    expect(shown).toHaveLength(0);
  });
});

describe("programmatic and dismissal", () => {
  it("api.showTooltip opens without the delay; api.hideTooltip closes it", async () => {
    const { api, shown, hidden } = await mount(
      [{ colId: "name", key: "name", label: "Name", tooltipField: "note" }],
      { tooltip: { showDelay: 10_000, hideDelay: 10_000 } },
    );
    api.showTooltip({ rowId: "r1", colId: "name" });
    expect(tooltipText()).toBe("Second row");
    expect(shown).toHaveLength(1);
    api.hideTooltip();
    expect(hidden).toHaveLength(1);
    expect(tooltipVisible()).toBe(false);
  });

  it("Escape dismisses an open tooltip", async () => {
    const { container, hidden } = await mount([
      { colId: "name", key: "name", label: "Name", tooltipField: "note" },
    ]);
    over(cell(container, 0, 0));
    await tick(5);
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    expect(hidden).toHaveLength(1);
    expect(tooltipVisible()).toBe(false);
  });

  it("a scroll anywhere dismisses it and cancels a pending show", async () => {
    const { container, shown, hidden } = await mount(
      [{ colId: "name", key: "name", label: "Name", tooltipField: "note" }],
      { tooltip: { showDelay: 30, hideDelay: 0 } },
    );
    over(cell(container, 0, 0));
    await tick(50);
    expect(shown).toHaveLength(1);
    container.querySelector(".pte-body")!.dispatchEvent(new Event("scroll"));
    expect(hidden).toHaveLength(1);

    over(cell(container, 1, 0));
    await tick(5);
    container.querySelector(".pte-body")!.dispatchEvent(new Event("scroll"));
    await tick(50);
    expect(shown).toHaveLength(1);
  });

  it("updateGridOptions({ tooltip: false }) closes the open tooltip and stops new ones", async () => {
    const { container, api, shown, hidden } = await mount([
      { colId: "name", key: "name", label: "Name", tooltipField: "note" },
    ]);
    over(cell(container, 0, 0));
    await tick(5);
    api.updateGridOptions({ tooltip: false });
    expect(hidden).toHaveLength(1);
    over(cell(container, 1, 0));
    await tick(5);
    expect(shown).toHaveLength(1);
  });
});

describe("keyboard focus", () => {
  it("moving the cursor with the keyboard shows the focused cell's tooltip; a click does not", async () => {
    const { container, shown } = await mount([
      { colId: "name", key: "name", label: "Name", tooltipField: "note" },
      { colId: "price", key: "price", label: "Price" },
    ]);
    const first = cell(container, 0, 0);
    first.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, button: 0 }));
    first.dispatchEvent(new MouseEvent("mouseup", { bubbles: true, button: 0 }));
    first.dispatchEvent(new MouseEvent("click", { bubbles: true, button: 0 }));
    await tick(5);
    expect(shown).toHaveLength(0);

    const root = container.querySelector<HTMLElement>("[role='grid']") ?? container;
    root.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true }));
    await raf();
    await tick(5);
    expect(shown.at(-1)).toMatchObject({ location: "body", rowId: "r1", colId: "name" });
    expect(tooltipText()).toBe("Second row");
  });
});

describe("renderer subtargets", () => {
  it("content registered on an element inside a cell wins over the column's tooltip", async () => {
    const unregister: Array<() => void> = [];
    const { container } = await mount([
      {
        colId: "name", key: "name", label: "Name", tooltipField: "note",
        cellRenderer: (p: any) => {
          const wrap = document.createElement("span");
          const dot = document.createElement("i");
          dot.className = "dot";
          wrap.append(String(p.value), dot);
          unregister.push(registerRendererTooltipTarget(dot, () => `dot of ${p.value}`));
          return wrap;
        },
      },
    ]);
    const dot = cell(container, 0, 0).querySelector(".dot")!;
    over(dot);
    await tick(5);
    expect(tooltipText()).toBe("dot of Alpha");

    // Disposing the target the open tooltip belongs to closes it.
    for (const u of unregister) u();
    expect(tooltipVisible()).toBe(false);
  });
});
