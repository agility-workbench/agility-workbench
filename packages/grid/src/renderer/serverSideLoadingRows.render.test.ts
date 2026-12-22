// @vitest-environment happy-dom
import { beforeAll, describe, expect, it } from "vitest";
import { GridCore } from "../core/core";
import { ColumnType } from "../interfaces/column";
import type { IMenuAdapter } from "../interfaces/iMenuAdapter";
import type { ITextMeasurer } from "../interfaces/iTextMeasure";
import type { IServerSideDataSource, IServerSideGetRowsParams } from "../interfaces/serverSide";
import { initDomRenderer } from "./dom";

// Finding #32: a server-side row whose block is still loading draws as a placeholder row (blank
// cells, `pte-row-loading`, `aria-busy`) instead of leaving a gap, and repaints when it arrives.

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

const ROW_HEIGHT = 40;
const VIEW_HEIGHT = 400;
const BLOCK = 50;
const TOTAL = 1000;

const raf = () => new Promise<void>(resolve => requestAnimationFrame(() => resolve()));
const settle = async () => {
  for (let i = 0; i < 6; i++) {
    await new Promise(resolve => setTimeout(resolve, 0));
    await raf();
  }
};

function mountGrid() {
  // Blocks near the top answer at once (the first and its prefetch); the ones the scroll reaches
  // wait until the test releases them.
  const held: IServerSideGetRowsParams[] = [];
  let released = false;
  const answer = ({ request, success }: IServerSideGetRowsParams) => {
    const start = request.startRow ?? 0;
    const end = Math.min(TOTAL, request.endRow ?? TOTAL);
    success({ rows: Array.from({ length: end - start }, (_, i) => ({ id: String(start + i), n: start + i })), totalRows: TOTAL });
  };
  const source: IServerSideDataSource = {
    getRows: (params) => {
      if (released || (params.request.startRow ?? 0) < 400) answer(params);
      else held.push(params);
    },
  };
  const container = document.createElement("div");
  Object.defineProperty(container, "clientHeight", { value: VIEW_HEIGHT, configurable: true });
  Object.defineProperty(container, "clientWidth", { value: 900, configurable: true });
  document.body.appendChild(container);
  const core = new GridCore(measurer, {
    rowIdKey: "id",
    rowHeight: ROW_HEIGHT,
    rowModelType: "serverSide",
    serverSideBlockSize: BLOCK,
    rowNumbers: true,
  });
  core.dispatch({ type: "themeFontSet", headerFont: "12px sans", cellFont: "12px sans", reason: "test" } as any);
  const { renderer } = initDomRenderer(core, menuAdapter);
  renderer.attach(container);
  core.dispatch({ type: "init" });
  core.setColumnDefsFromProps([{ colId: "n", key: "n", label: "N", type: ColumnType.NUMBER }]);
  core.setServerSideDataSource(source);
  const body = container.querySelector<HTMLElement>(".pte-body")!;
  Object.defineProperty(body, "clientHeight", { value: VIEW_HEIGHT, configurable: true });
  const release = () => { released = true; for (const params of held.splice(0)) answer(params); };
  return { core, body, container, release };
}

const centerRows = (container: HTMLElement) =>
  [...container.querySelectorAll<HTMLElement>(".pte-body .pte-row")].filter(el => el.style.display !== "none");

describe("server-side loading rows", () => {
  it("draws placeholder rows for an unloaded block, then the real rows when it arrives", async () => {
    const { body, container, release } = mountGrid();
    await settle();
    expect(container.querySelectorAll(".pte-row-loading")).toHaveLength(0);

    body.scrollTop = 500 * ROW_HEIGHT;
    body.dispatchEvent(new Event("scroll"));
    await settle();

    const loading = container.querySelectorAll<HTMLElement>(".pte-body .pte-row.pte-row-loading");
    expect(loading.length).toBeGreaterThan(5);
    for (const row of loading) {
      expect(row.style.display).not.toBe("none");
      expect(row.getAttribute("aria-busy")).toBe("true");
      // No identity: a placeholder cannot be clicked, selected or focused into.
      expect(row.hasAttribute("row-id")).toBe(false);
      expect(row.hasAttribute("data-view-idx")).toBe(false);
      expect(row.textContent).toBe("");
    }

    release();
    await settle();
    expect(container.querySelectorAll(".pte-row-loading")).toHaveLength(0);
    const ids = centerRows(container).map(el => el.getAttribute("row-id"));
    expect(ids).toContain("500");
    // Every section fragment of row 500 (row number "501", then the N cell "500").
    const row500 = centerRows(container).filter(el => el.getAttribute("row-id") === "500");
    expect(row500.map(el => el.textContent).join("|")).toContain("500");
    expect(row500.every(el => !el.hasAttribute("aria-busy"))).toBe(true);
  });
});
