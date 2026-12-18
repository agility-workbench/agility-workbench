// @vitest-environment happy-dom
import { beforeAll, describe, expect, it, vi } from "vitest";
import React from "react";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { unmountTestRoot } from "./testUtils";
import { Grid } from "./grid";
import type { GridEventRowDragEndParams, IGridAPI, IRowNode } from "@agility-workbench/grid";

/**
 * Row drag through the React binding: `ColDef.rowDrag` paints the grip, `rowDragManaged` /
 * `isRowDraggable` reach the grid at creation and reconcile live, and `onRowDragEnd` is bridged to
 * the latest prop. The move is driven by the keyboard route (Alt+Arrow Down), which shares the drop
 * path with the pointer and needs no layout.
 */

beforeAll(() => {
  (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
  (HTMLCanvasElement.prototype as any).getContext = () => ({
    font: "",
    measureText: (t: string) => ({ width: t.length * 7 }),
  });
});

type Row = { id: string; name: string };

const data: Row[] = [
  { id: "a", name: "alice" },
  { id: "b", name: "bob" },
  { id: "c", name: "carol" },
];

type Props = {
  rowDragManaged?: boolean;
  isRowDraggable?: (node: IRowNode<Row>) => boolean;
  onRowDragEnd?: (ev: GridEventRowDragEndParams) => void;
};

async function mountGrid(initial: Props) {
  const container = document.createElement("div");
  Object.defineProperty(container, "clientHeight", { value: 400, configurable: true });
  document.body.appendChild(container);
  const apiRef = React.createRef<IGridAPI | null>();
  const root = createRoot(container);
  const render = async (props: Props) => {
    await act(async () => {
      root.render(
        <Grid<Row>
          apiRef={apiRef}
          rowData={data}
          columnDefs={[{ colId: "name", key: "name", label: "Name", rowDrag: true }]}
          rowIdKey="id"
          {...props}
        />,
      );
    });
  };
  await render(initial);
  return { container, apiRef, root, render };
}

function order(api: IGridAPI) {
  const ids: string[] = [];
  api.forEachNodeAfterFilterAndSort(n => ids.push(n.id));
  return ids.join("");
}

function altDown(container: HTMLElement) {
  container.querySelector(".pte-root")!.dispatchEvent(
    new KeyboardEvent("keydown", { key: "ArrowDown", altKey: true, bubbles: true, cancelable: true }),
  );
}

describe("React Grid row drag", () => {
  it("paints the grip, moves a managed row, and bridges onRowDragEnd to the latest prop", async () => {
    const first: GridEventRowDragEndParams[] = [];
    const second: GridEventRowDragEndParams[] = [];
    const { container, apiRef, root, render } = await mountGrid({ rowDragManaged: true, onRowDragEnd: ev => first.push(ev) });
    expect(container.querySelectorAll(".pte-row-drag-handle").length).toBe(3);
    const api = apiRef.current!;

    api.setFocusedCell(0, 0);
    await act(async () => altDown(container));
    expect(order(api)).toBe("bac");
    expect(first).toHaveLength(1);
    expect(first[0]).toMatchObject({ managed: true, movedRowIds: ["a"], source: "keyboard" });

    // A new callback and rowDragManaged: false take effect without remounting.
    await render({ rowDragManaged: false, onRowDragEnd: ev => second.push(ev) });
    api.setFocusedCell(0, 0);
    await act(async () => altDown(container));
    expect(order(api)).toBe("bac");
    expect(first).toHaveLength(1);
    expect(second[0]).toMatchObject({ managed: false, rowIds: ["b"], movedRowIds: [] });
    await unmountTestRoot(root);
    container.remove();
  });

  it("isRowDraggable reconciles live and repaints the grips", async () => {
    const { container, root, render } = await mountGrid({ rowDragManaged: true });
    expect(container.querySelectorAll(".pte-row-drag-handle").length).toBe(3);
    await render({ rowDragManaged: true, isRowDraggable: node => node.id !== "b" });
    expect(container.querySelectorAll(".pte-row-drag-handle").length).toBe(2);
    await unmountTestRoot(root);
    container.remove();
  });
});

describe("React Grid row drag by pointer", () => {
  const ROW_H = 30;
  const BODY_TOP = 40;

  /** happy-dom has no layout: fixed boxes for the root, body and rows, and elementsFromPoint by Y. */
  function stubLayout(container: HTMLElement) {
    const root = container.querySelector<HTMLElement>(".pte-root")!;
    const body = root.querySelector<HTMLElement>(".pte-body")!;
    const rect = (top: number, height: number) =>
      ({ top, bottom: top + height, left: 0, right: 800, width: 800, height, x: 0, y: top, toJSON: () => ({}) }) as DOMRect;
    const original = Element.prototype.getBoundingClientRect;
    const spy = vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (this: Element) {
      if (this === root) return rect(0, 600);
      if (this === body || this.classList.contains("pte-body-frame")) return rect(BODY_TOP, 360);
      if (this.classList.contains("pte-row")) return rect(BODY_TOP + Number(this.getAttribute("data-view-idx")) * ROW_H, ROW_H);
      return original.call(this);
    });
    (document as any).elementsFromPoint = (_x: number, y: number) => {
      const rowEl = body.querySelector(`.pte-row[data-view-idx="${Math.floor((y - BODY_TOP) / ROW_H)}"]`);
      return rowEl ? [rowEl] : [];
    };
    return () => spy.mockRestore();
  }

  it("a re-render during the drag (inline isRowDraggable, state set from onRowDragStart) does not interrupt it", async () => {
    const container = document.createElement("div");
    Object.defineProperty(container, "clientHeight", { value: 400, configurable: true });
    document.body.appendChild(container);
    const apiRef = React.createRef<IGridAPI | null>();
    const root = createRoot(container);
    const log: string[] = [];

    function Demo() {
      const [entries, setEntries] = React.useState<string[]>([]);
      log.splice(0, log.length, ...entries);
      return (
        <Grid<Row>
          apiRef={apiRef}
          rowData={data}
          columnDefs={[{ colId: "name", key: "name", label: "Name", rowDrag: true }]}
          rowIdKey="id"
          rowDragManaged
          // A new function on every render — idiomatic React.
          isRowDraggable={node => node.id !== "zzz"}
          onRowDragStart={ev => setEntries(prev => [...prev, `start ${ev.rowId}`])}
          onRowDragEnd={ev => setEntries(prev => [...prev, `end ${ev.movedRowIds.join(",")}`])}
          onRowDragCancel={ev => setEntries(prev => [...prev, `cancel ${ev.reason}`])}
        />
      );
    }

    await act(async () => root.render(<Demo />));
    const restore = stubLayout(container);
    const grip = container.querySelector<HTMLElement>('.pte-row[data-view-idx="0"] .pte-row-drag-handle')!;
    await act(async () => {
      grip.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true, button: 0, clientX: 10, clientY: BODY_TOP + 10 }));
    });
    await act(async () => {
      document.dispatchEvent(new MouseEvent("mousemove", { bubbles: true, clientX: 100, clientY: BODY_TOP + 2 * ROW_H + 25 }));
    });
    await act(async () => {
      document.dispatchEvent(new MouseEvent("mousemove", { bubbles: true, clientX: 100, clientY: BODY_TOP + 2 * ROW_H + 26 }));
    });
    await act(async () => {
      document.dispatchEvent(new MouseEvent("mouseup", { bubbles: true }));
    });
    restore();
    expect(log).toEqual(["start a", "end a"]);
    expect(order(apiRef.current!)).toBe("bca");
    await unmountTestRoot(root);
    container.remove();
  });
});
