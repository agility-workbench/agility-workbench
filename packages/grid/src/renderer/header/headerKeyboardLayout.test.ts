// @vitest-environment happy-dom
import { beforeAll, describe, expect, it } from "vitest";
import { GridCore } from "../../core/core";
import { ColumnType } from "../../interfaces/column";
import type { IMenuAdapter } from "../../interfaces/iMenuAdapter";
import type { ITextMeasurer } from "../../interfaces/iTextMeasure";
import { initDomRenderer } from "../dom";
import { ColumnMenuService } from "../../menu/columnMenuService";
import type { ColumnMenuContext } from "../../menu/context";

/**
 * Column layout from the header cursor (finding #47): Alt+Left/Right resizes the cursor's column,
 * Shift+Alt+Left/Right moves it one place (both mirrored in RTL); the column menu's Autosize and
 * Reset Columns items; api.resetColumnState.
 */

beforeAll(() => {
  (HTMLCanvasElement.prototype as any).getContext = () => ({
    font: "",
    measureText: (text: string) => ({ width: text.length * 7 }),
  });
});

const measurer: ITextMeasurer = { measure: (text: string) => text.length * 7 };
const menuAdapter: IMenuAdapter = {
  resolveMenuItems: (_ctx, defaults) => ({ items: defaults, cleanup: () => undefined }),
};

function mountGrid(options: Record<string, unknown> = {}, colDefs?: any[]) {
  document.body.innerHTML = "";
  const container = document.createElement("div");
  Object.defineProperty(container, "clientHeight", { value: 400, configurable: true });
  document.body.appendChild(container);
  const core = new GridCore(measurer, { rowIdKey: "id", ...options });
  core.dispatch({ type: "themeFontSet", headerFont: "12px sans", cellFont: "12px sans", reason: "test" } as any);
  const { renderer, api } = initDomRenderer(core, menuAdapter);
  renderer.attach(container);
  core.dispatch({ type: "init" });
  core.setColumnDefsFromProps(colDefs ?? [
    { colId: "region", key: "region", label: "Region" },
    { colId: "name", key: "name", label: "Name", width: 120 },
    { colId: "total", key: "total", label: "Total", type: ColumnType.NUMBER },
  ]);
  api.setRowData([{ id: "r0", region: "AMER", name: "Account 0", total: 1 }]);
  const root = container.querySelector<HTMLElement>(".pte-root")!;
  return { core, api, root };
}

function press(root: HTMLElement, key: string, mods: Partial<KeyboardEventInit> = {}) {
  const e = new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...mods });
  root.dispatchEvent(e);
  return e;
}

const order = (core: GridCore) => core.getColumnModel().getLeaves().map(c => c.colId);
const width = (core: GridCore, colId: string) => core.getColumnModel().getByColId(colId)!.computedWidth;

function focusHeader(core: GridCore, root: HTMLElement, colId: string) {
  root.focus();
  core.setHeaderFocus(core.getColumnModel().getLeaves().findIndex(c => c.colId === colId));
}

describe("Alt+Arrow resizes the header cursor's column", () => {
  it("widens with Alt+ArrowRight and narrows with Alt+ArrowLeft, 10px a press", () => {
    const { core, root } = mountGrid();
    focusHeader(core, root, "name");
    const before = width(core, "name");
    const e = press(root, "ArrowRight", { altKey: true });
    expect(e.defaultPrevented).toBe(true);
    expect(width(core, "name")).toBe(before + 10);
    press(root, "ArrowLeft", { altKey: true });
    press(root, "ArrowLeft", { altKey: true });
    expect(width(core, "name")).toBe(before - 10);
    // The cursor did not move.
    expect(core.getHeaderFocusColumn()?.colId).toBe("name");
  });

  it("mirrors in RTL: Alt+ArrowLeft widens", () => {
    const { core, root } = mountGrid({ enableRtl: true });
    focusHeader(core, root, "name");
    const before = width(core, "name");
    press(root, "ArrowLeft", { altKey: true });
    expect(width(core, "name")).toBe(before + 10);
  });

  it("leaves a resizable: false column alone", () => {
    const { core, root } = mountGrid({}, [
      { colId: "region", key: "region", label: "Region", resizable: false },
      { colId: "name", key: "name", label: "Name" },
    ]);
    focusHeader(core, root, "region");
    const before = width(core, "region");
    press(root, "ArrowRight", { altKey: true });
    expect(width(core, "region")).toBe(before);
  });
});

describe("Shift+Alt+Arrow moves the header cursor's column", () => {
  it("moves one place either way and the cursor follows the column", () => {
    const { core, root } = mountGrid();
    focusHeader(core, root, "region");
    press(root, "ArrowRight", { altKey: true, shiftKey: true });
    expect(order(core)).toEqual(["name", "region", "total"]);
    expect(core.getHeaderFocusColumn()?.colId).toBe("region");
    press(root, "ArrowRight", { altKey: true, shiftKey: true });
    expect(order(core)).toEqual(["name", "total", "region"]);
    // At the end: nothing more to do.
    press(root, "ArrowRight", { altKey: true, shiftKey: true });
    expect(order(core)).toEqual(["name", "total", "region"]);
    press(root, "ArrowLeft", { altKey: true, shiftKey: true });
    expect(order(core)).toEqual(["name", "region", "total"]);
    expect(core.getHeaderFocusColumn()?.colId).toBe("region");
  });

  it("mirrors in RTL: Shift+Alt+ArrowLeft moves towards the end", () => {
    const { core, root } = mountGrid({ enableRtl: true });
    focusHeader(core, root, "region");
    press(root, "ArrowLeft", { altKey: true, shiftKey: true });
    expect(order(core)).toEqual(["name", "region", "total"]);
  });

  it("does not move an unmovable or position-locked column", () => {
    const { core, root } = mountGrid({}, [
      { colId: "region", key: "region", label: "Region", movable: false },
      { colId: "name", key: "name", label: "Name", lockPosition: "right" },
      { colId: "total", key: "total", label: "Total" },
    ]);
    const start = order(core);
    focusHeader(core, root, "region");
    press(root, "ArrowRight", { altKey: true, shiftKey: true });
    focusHeader(core, root, "name");
    press(root, "ArrowLeft", { altKey: true, shiftKey: true });
    expect(order(core)).toEqual(start);
  });
});

describe("api.resetColumnState / the column menu's sizing items", () => {
  it("undoes resizes, moves, pins and hides; leaves the sort alone", () => {
    const { core, api } = mountGrid();
    const startOrder = order(core);
    const startWidths = startOrder.map(id => width(core, id));
    api.setColumnWidth("name", 300);
    api.moveColumn("total", 0);
    api.setColumnPinned("region", "left");
    api.setColumnsVisible(["total"], false);
    api.setSortModel([{ colId: "name", dir: "asc" }]);
    api.resetColumnState();
    expect(order(core)).toEqual(startOrder);
    expect(startOrder.map(id => width(core, id))).toEqual(startWidths);
    expect(core.getColumnModel().getByColId("region")!.pinned).toBeNull();
    expect(core.getColumnModel().getByColId("total")!.hidden).toBe(false);
    expect(api.getSortModel()).toEqual([{ colId: "name", dir: "asc" }]);
  });

  it("offers Autosize Column, Autosize All Columns and Reset Columns in the column menu, which work", () => {
    const { core, api } = mountGrid();
    const startWidths = order(core).map(id => width(core, id));
    api.setColumnWidth("region", 400);
    api.setColumnWidth("total", 400);
    const service = new ColumnMenuService(core);
    const region = core.getColumnModel().getByColId("region")!.instanceID;
    const ctx: ColumnMenuContext = { trigger: "columnMenuButton", targetColId: region, colIds: [region] };
    const menu = service.buildDefaultColumnMenu(ctx);
    const item = (id: string) => menu.find(entry => entry.id === id)!;
    expect(item("autosizeColumns").label).toBe("Autosize Column");
    expect(item("autosizeAllColumns").label).toBe("Autosize All Columns");
    expect(item("resetColumns").label).toBe("Reset Columns");

    service.execute(item("autosizeColumns"), ctx);
    expect(width(core, "region")).toBeLessThan(400);
    expect(width(core, "total")).toBe(400);
    service.execute(item("autosizeAllColumns"), ctx);
    expect(width(core, "total")).toBeLessThan(400);
    api.moveColumn("total", 0);
    service.execute(item("resetColumns"), ctx);
    expect(order(core)).toEqual(["region", "name", "total"]);
    expect(order(core).map(id => width(core, id))).toEqual(startWidths);
  });

  it("leaves Autosize Column out for a resizable: false column", () => {
    const { core } = mountGrid({}, [{ colId: "region", key: "region", label: "Region", resizable: false }]);
    const region = core.getColumnModel().getByColId("region")!.instanceID;
    const menu = new ColumnMenuService(core).buildDefaultColumnMenu({ trigger: "columnMenuButton", targetColId: region, colIds: [region] });
    expect(menu.some(entry => entry.id === "autosizeColumns")).toBe(false);
    expect(menu.some(entry => entry.id === "resetColumns")).toBe(true);
  });
});
