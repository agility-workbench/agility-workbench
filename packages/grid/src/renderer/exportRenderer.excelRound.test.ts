/**
 * Excel export round (1.24): sheet names and multi-sheet workbooks (#96), cell styles with
 * fonts/fills/borders, class-mapped `excelStyles`, `headerStyle` and `autoFilter` (#97), hidden
 * columns (#98), and failures that reach the caller plus pinned group rows (#100). Every workbook
 * is read back with exceljs, so the assertions hold for what a spreadsheet reader sees.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import ExcelJS from "exceljs";
import JSZip from "jszip";
import { GridCore } from "../core/core";
import { ExportRenderer } from "./exportRenderer";
import { ColumnType, type ColDef } from "../interfaces/column";
import { ITextMeasurer } from "../interfaces/iTextMeasure";
import { sanitizeSheetName, uniqueSheetNames } from "../export/export";
import type { ExcelSheetData } from "../interfaces/exportParams";
import type { IRowNode } from "../interfaces/iRowNode";

const measurer: ITextMeasurer = { measure: (t: string) => t.length * 7 };

const ROWS = [
  { id: "1", name: "Alice", team: "Red", qty: 10, secret: "a1" },
  { id: "2", name: "Bob", team: "Red", qty: 20, secret: "b2" },
  { id: "3", name: "Carol", team: "Blue", qty: 30, secret: "c3" },
];

const COLUMNS: ColDef[] = [
  { colId: "name", key: "name", label: "Name", type: ColumnType.STRING },
  { colId: "team", key: "team", label: "Team", type: ColumnType.STRING },
  { colId: "qty", key: "qty", label: "Qty", type: ColumnType.NUMBER },
  { colId: "secret", key: "secret", label: "Secret", type: ColumnType.STRING, hidden: true },
];

function makeGrid(options: object = {}, columns: ColDef[] = COLUMNS) {
  const core = new GridCore(measurer, { rowIdKey: "id", rowModelType: "clientSide", ...options });
  core.dispatch({ type: "themeFontSet", headerFont: "12px sans", cellFont: "12px sans", reason: "test" });
  core.setRowData(ROWS.map(r => ({ ...r })));
  core.setColumnDefsFromProps(columns);
  return core;
}

function makeExporter(core: GridCore) {
  return new ExportRenderer({
    core,
    leafColumns: () => core.getColumnModel().getLeaves().filter(c => !c.isInternal()),
    columnWidths: () => new Map(),
    selectionRange: () => core.getSelectionRange(),
    selectedColumnIDs: () => core.getSelectedColumnIds(),
  });
}

async function workbook(bytes: Uint8Array | null): Promise<ExcelJS.Workbook> {
  if (!bytes) throw new Error("nothing exported");
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(Buffer.from(bytes) as unknown as ArrayBuffer);
  return wb;
}

async function sheet(bytes: Uint8Array | null): Promise<ExcelJS.Worksheet> {
  return (await workbook(bytes)).worksheets[0];
}

async function part(bytes: Uint8Array | null, path: string): Promise<string> {
  const zip = await JSZip.loadAsync(bytes!);
  return zip.file(path)!.async("string");
}

function rowValues(ws: ExcelJS.Worksheet, r: number): unknown[] {
  const out: unknown[] = [];
  for (let c = 1; c <= ws.columnCount; c++) {
    const v = ws.getRow(r).getCell(c).value as any;
    out.push(v && typeof v === "object" && "result" in v ? v.result : v);
  }
  return out;
}

let downloads: Uint8Array[] = [];
let downloadNames: string[] = [];

beforeEach(() => {
  downloads = [];
  downloadNames = [];
  (globalThis as any).URL.createObjectURL = vi.fn(() => "blob:mock");
  (globalThis as any).URL.revokeObjectURL = vi.fn();
  (globalThis as any).document = {
    createElement: () => ({
      set href(_v: string) {},
      set download(v: string) { downloadNames.push(v); },
      click() {},
    }),
  };
  const RealBlob = globalThis.Blob;
  vi.spyOn(globalThis, "Blob").mockImplementation((...args: any[]) => {
    const p = (args[0] ?? [])[0];
    if (p && typeof p !== "string") downloads.push(p instanceof Uint8Array ? p : new Uint8Array(p as ArrayBuffer));
    return new RealBlob(args[0] ?? []);
  });
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("#96 sheet names and multi-sheet workbooks", () => {
  it("names the sheet from sheetName, defaulting to Export", async () => {
    const exporter = makeExporter(makeGrid());
    expect((await sheet(await exporter.getDataAsExcel())).name).toBe("Export");
    expect((await sheet(await exporter.getDataAsExcel({ sheetName: "Q3 sales" }))).name).toBe("Q3 sales");
  });

  it("applies Excel's sheet-name rules", () => {
    expect(sanitizeSheetName("a/b\\c?d*e[f]g:h")).toBe("a_b_c_d_e_f_g_h");
    expect(sanitizeSheetName("'quoted'")).toBe("quoted");
    expect(sanitizeSheetName("x".repeat(40))).toHaveLength(31);
    expect(sanitizeSheetName("   ")).toBe("Export");
    expect(sanitizeSheetName(undefined)).toBe("Export");
    expect(uniqueSheetNames(["Data", "data", "Other", "DATA"])).toEqual(["Data", "data (2)", "Other", "DATA (3)"]);
    expect(uniqueSheetNames(["y".repeat(31), "y".repeat(31)])[1]).toBe(`${"y".repeat(27)} (2)`);
  });

  it("captures each sheet when asked, so the grid can change between captures", async () => {
    const core = makeGrid();
    const exporter = makeExporter(core);
    const all = exporter.getSheetDataForExcel({ sheetName: "All" })!;
    core.dispatch({ type: "quickFilterSet", text: "Carol" } as any);
    const blue = exporter.getSheetDataForExcel({ sheetName: "All" })!;
    expect(all.name).toBe("All");

    const wb = await workbook(await exporter.getMultipleSheetsAsExcel({ data: [all, blue] }));
    expect(wb.worksheets.map(ws => ws.name)).toEqual(["All", "All (2)"]);
    expect(wb.worksheets[0].rowCount).toBe(4); // header + three rows
    expect(rowValues(wb.worksheets[1], 2)).toEqual(["Carol", "Blue", 30]);
  });

  it("writes sheets from different grids into one workbook, styles shared", async () => {
    const a = makeExporter(makeGrid()).getSheetDataForExcel({ sheetName: "A", headerStyle: { fillColor: "#112233" } })!;
    const b = makeExporter(makeGrid()).getSheetDataForExcel({ sheetName: "B", headerStyle: { fillColor: "#112233" } })!;
    const bytes = await makeExporter(makeGrid()).getMultipleSheetsAsExcel({ data: [a, b] });
    const wb = await workbook(bytes);
    expect(wb.worksheets.map(ws => ws.name)).toEqual(["A", "B"]);
    expect((wb.worksheets[1].getCell("A1").fill as any).fgColor.argb).toBe("FF112233");
    // One solid fill entry serves both sheets.
    expect((await part(bytes, "xl/styles.xml")).match(/patternType="solid"/g)).toHaveLength(1);
  });

  it("downloads the workbook, and refuses sheet data it did not build", async () => {
    const exporter = makeExporter(makeGrid());
    const s = exporter.getSheetDataForExcel()!;
    await exporter.exportMultipleSheetsAsExcel({ data: [s], fileName: "book" });
    expect(downloadNames).toEqual(["book.xlsx"]);
    expect(downloads).toHaveLength(1);

    await exporter.exportMultipleSheetsAsExcel({ data: [] });
    expect(downloads).toHaveLength(1);

    const forged = { kind: "excelSheet", name: "x" } as ExcelSheetData;
    await expect(exporter.getMultipleSheetsAsExcel({ data: [forged] })).rejects.toThrow(/getSheetDataForExcel/);
  });

  it("keeps a captured sheet frozen", () => {
    const s = makeExporter(makeGrid()).getSheetDataForExcel()!;
    expect(Object.isFrozen(s)).toBe(true);
    expect(Object.keys(s)).toEqual(["kind", "name"]);
  });
});

describe("#97 Excel styling", () => {
  it("writes font, fill, border and indent from processCellForExcel", async () => {
    const ws = await sheet(await makeExporter(makeGrid()).getDataAsExcel({
      processCellForExcel: ({ column, rowIndex }) => column.colId === "qty" && rowIndex === 0
        ? {
            style: {
              italic: true,
              underline: true,
              strikethrough: true,
              fontColor: "#c00",
              fontSize: 14,
              fillColor: "FFEB9C",
              border: { style: "medium", color: "#000080" },
              alignment: { horizontal: "right", indent: 2 },
            },
          }
        : undefined,
    }));
    const cell = ws.getCell("C2");
    expect(cell.value).toBe(10);
    expect(cell.font).toMatchObject({ italic: true, underline: true, strike: true, size: 14, color: { argb: "FFCC0000" } });
    expect(cell.fill).toMatchObject({ type: "pattern", pattern: "solid", fgColor: { argb: "FFFFEB9C" } });
    for (const side of ["top", "right", "bottom", "left"] as const) {
      expect(cell.border[side]).toMatchObject({ style: "medium", color: { argb: "FF000080" } });
    }
    expect(cell.alignment).toMatchObject({ horizontal: "right", indent: 2 });
    // The neighbour is untouched.
    expect((ws.getCell("C3").fill as any)?.pattern ?? "none").toBe("none");
  });

  it("sets borders per side, and ignores a colour Excel cannot read with one warning", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const ws = await sheet(await makeExporter(makeGrid()).getDataAsExcel({
      processCellForExcel: () => ({ style: { border: { bottom: { style: "double" } }, fillColor: "tomato" } }),
    }));
    const cell = ws.getCell("A2");
    expect(cell.border.bottom).toMatchObject({ style: "double" });
    expect(cell.border.top).toBeUndefined();
    expect((cell.fill as any)?.pattern ?? "none").toBe("none");
    expect(warn.mock.calls.filter(c => String(c[0]).includes("tomato"))).toHaveLength(1);
    warn.mockRestore();
  });

  it("maps the classes a cell wears on screen through excelStyles", async () => {
    const core = makeGrid(
      {
        getRowClass: ({ data }: any) => (data.team === "Blue" ? "blue-row" : null),
        getRowPresentation: ({ data }: any) => (data.qty === 20 ? { cellClass: "flagged" } : undefined),
      },
      [
        { colId: "name", key: "name", label: "Name", type: ColumnType.STRING, cellClass: "name-cell" },
        { colId: "team", key: "team", label: "Team", type: ColumnType.STRING },
        {
          colId: "qty", key: "qty", label: "Qty", type: ColumnType.NUMBER,
          cellClass: ({ value }) => (value >= 20 ? ["big", "unknown-class"] : null),
        },
      ],
    );
    const ws = await sheet(await makeExporter(core).getDataAsExcel({
      excelStyles: {
        "name-cell": { bold: true },
        "blue-row": { fillColor: "#0000FF" },
        flagged: { fontColor: "#FF0000" },
        big: { italic: true, numFmt: "0.0" },
      },
      processCellForExcel: ({ column, rowIndex }) =>
        column.colId === "name" && rowIndex === 2 ? { style: { fillColor: "#00FF00" } } : undefined,
    }));
    // Column class.
    expect(ws.getCell("A2").font?.bold).toBe(true);
    // Row presentation's cellClass reaches every inheriting cell of Bob's row; `big` adds italic.
    expect(ws.getCell("B3").font?.color?.argb).toBe("FFFF0000");
    expect(ws.getCell("C3").font).toMatchObject({ italic: true, color: { argb: "FFFF0000" } });
    expect(ws.getCell("C3").numFmt).toBe("0.0");
    // Row class fills Carol's row; processCellForExcel's fill wins on her name cell.
    expect((ws.getCell("B4").fill as any).fgColor.argb).toBe("FF0000FF");
    expect((ws.getCell("A4").fill as any).fgColor.argb).toBe("FF00FF00");
    // A cell with no mapped class keeps the default style.
    expect(ws.getCell("C2").font?.italic).toBeFalsy();
  });

  it("merges headerStyle over the default header style", async () => {
    const ws = await sheet(await makeExporter(makeGrid()).getDataAsExcel({
      headerStyle: { fillColor: "#1F4E78", fontColor: "#FFFFFF" },
    }));
    const header = ws.getCell("A1");
    expect(header.value).toBe("Name");
    expect(header.font).toMatchObject({ bold: true, color: { argb: "FFFFFFFF" } });
    expect((header.fill as any).fgColor.argb).toBe("FF1F4E78");
    expect(header.alignment).toMatchObject({ horizontal: "center", wrapText: true });
  });

  it("puts filter drop-downs on the last header row, over the data rows but not the footer", async () => {
    const core = makeGrid({}, [
      { colId: "name", key: "name", label: "Name", type: ColumnType.STRING },
      {
        headerName: "Numbers", label: "Numbers", key: "grp", children: [
          { colId: "qty", key: "qty", label: "Qty", type: ColumnType.NUMBER },
        ],
      } as ColDef,
    ]);
    core.dispatch({
      type: "aggregateModelSet",
      aggregateModels: [{ key: core.getColumnModel().getByColId("qty")!.instanceID, type: "sum" as any }],
    } as any);
    const bytes = await makeExporter(core).getDataAsExcel({ autoFilter: true, sheetName: "It's" });
    const xml = await part(bytes, "xl/worksheets/sheet1.xml");
    // Two header rows, three body rows, the footer on row 6 stays outside.
    expect(xml).toContain(`<autoFilter ref="A2:B5"/>`);
    expect(xml.indexOf("<autoFilter")).toBeLessThan(xml.indexOf("<mergeCells"));
    const wbXml = await part(bytes, "xl/workbook.xml");
    expect(wbXml).toContain(`<definedName name="_xlnm._FilterDatabase" localSheetId="0" hidden="1">&apos;It&apos;&apos;s&apos;!$A$2:$B$5</definedName>`);
    const ws = await sheet(bytes);
    expect(ws.autoFilter).toBe("A2:B5");
  });

  it("writes no filter without headers, and none unless asked", async () => {
    const exporter = makeExporter(makeGrid());
    expect(await part(await exporter.getDataAsExcel({ autoFilter: true, includeHeaders: false }), "xl/worksheets/sheet1.xml"))
      .not.toContain("autoFilter");
    expect(await part(await exporter.getDataAsExcel(), "xl/workbook.xml")).not.toContain("definedName");
  });
});

describe("#98 hidden columns", () => {
  it("exports the displayed columns by default", async () => {
    const ws = await sheet(await makeExporter(makeGrid()).getDataAsExcel());
    expect(rowValues(ws, 1)).toEqual(["Name", "Team", "Qty"]);
  });

  it("exports every column with allColumns, hidden ones in column order", async () => {
    const core = makeGrid({}, [
      COLUMNS[0],
      { ...COLUMNS[3] },
      COLUMNS[1],
      COLUMNS[2],
    ]);
    const exporter = makeExporter(core);
    const ws = await sheet(await exporter.getDataAsExcel({ allColumns: true }));
    expect(rowValues(ws, 1)).toEqual(["Name", "Secret", "Team", "Qty"]);
    expect(rowValues(ws, 2)).toEqual(["Alice", "a1", "Red", 10]);
    expect(exporter.getDataAsCsv({ allColumns: true })!.split("\n")[0]).toBe("Name,Secret,Team,Qty");
  });

  it("exports a hidden column named in columnIds", async () => {
    const exporter = makeExporter(makeGrid());
    expect(exporter.getDataAsCsv({ columnIds: ["name", "secret"] })).toBe("Name,Secret\nAlice,a1\nBob,b2\nCarol,c3");
    const ws = await sheet(await exporter.getDataAsExcel({ columnIds: ["secret"] }));
    expect(rowValues(ws, 1)).toEqual(["Secret"]);
  });

  it("still skips columns marked not exportable", async () => {
    const core = makeGrid({}, [COLUMNS[0], { ...COLUMNS[3], exportable: false } as ColDef]);
    expect(makeExporter(core).getDataAsCsv({ allColumns: true })).toBe("Name\nAlice\nBob\nCarol");
  });

  it("keeps a cell range to the displayed columns it covers", async () => {
    const core = makeGrid();
    core.dispatch({ type: "selectAll" });
    const csv = makeExporter(core).getDataAsCsv({ scope: "selection", allColumns: true })!;
    expect(csv.split("\n")[0]).toBe("Name,Team,Qty");
  });

  it("exports hidden columns of a grouped grid too", async () => {
    const core = makeGrid();
    core.dispatch({ type: "rowGroupSet", colIds: ["team"] });
    const csv = makeExporter(core).getDataAsCsv({ allColumns: true, groupMode: "leaves" })!;
    expect(csv.split("\n")[0]).toContain("Secret");
  });
});

describe("#100 failures reach the caller; pinned group rows", () => {
  it("rejects exportExcel when building the workbook fails, without logging", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const exporter = makeExporter(makeGrid());
    await expect(exporter.exportExcel({
      processCellForExcel: () => { throw new Error("boom"); },
    })).rejects.toThrow("boom");
    expect(downloads).toHaveLength(0);
    expect(error).not.toHaveBeenCalled();
    error.mockRestore();
  });

  it("logs, rather than rejects, for menu and toolbar exports", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    makeExporter(makeGrid()).exportExcelFromUi({ processCellForExcel: () => { throw new Error("boom"); } });
    await new Promise(r => setTimeout(r, 0));
    expect(error).toHaveBeenCalledWith("Excel export failed", expect.any(Error));
    error.mockRestore();
  });

  it("resolves once the download is handed over", async () => {
    await makeExporter(makeGrid()).exportExcel({ fileName: "out" });
    expect(downloadNames).toEqual(["out.xlsx"]);
  });

  function pinGroup(core: GridCore, position: "top" | "bottom", key: string) {
    const group = core.getRowModel().getGroupNodes().find(node => node.groupKey === key || (node as any).key === key)!;
    expect(group).toBeTruthy();
    core.setDisplayedPinnedRows(position === "top" ? [group] : [], position === "bottom" ? [group] : []);
    return group as IRowNode;
  }

  it("writes a pinned group row in its band with its label and aggregates", async () => {
    const core = makeGrid();
    core.dispatch({ type: "rowGroupSet", colIds: ["team"] });
    core.dispatch({
      type: "aggregateModelSet",
      aggregateModels: [{ key: core.getColumnModel().getByColId("qty")!.instanceID, type: "sum" as any }],
    } as any);
    pinGroup(core, "top", "Red");
    const exporter = makeExporter(core);
    const ws = await sheet(await exporter.getDataAsExcel({ includeHeaders: false }));
    const band = rowValues(ws, 1);
    expect(String(band[0])).toContain("Red");
    expect(band).toContain(30);
    expect(ws.getRow(1).getCell(1).font?.bold).toBe(true);
    // The frozen pane holds the band, as it holds a pinned data row.
    expect((ws.views[0] as any).ySplit).toBe(1);

    const csvFirst = exporter.getDataAsCsv({ includeHeaders: false })!.split("\n")[0];
    expect(csvFirst).toContain("Red");
    expect(csvFirst).toContain("30");
  });

  it("writes a pinned group row full width under groupRows", async () => {
    const core = makeGrid({ groupDisplayType: "groupRows" });
    core.dispatch({ type: "rowGroupSet", colIds: ["team"] });
    pinGroup(core, "bottom", "Blue");
    const bytes = await makeExporter(core).getDataAsExcel({ includeHeaders: false });
    const ws = await sheet(bytes);
    const last = ws.rowCount;
    expect(String(ws.getRow(last).getCell(1).value)).toContain("Blue");
    expect(await part(bytes, "xl/worksheets/sheet1.xml")).toMatch(new RegExp(`<mergeCell ref="A${last}:[A-Z]+${last}"/>`));
  });
});
