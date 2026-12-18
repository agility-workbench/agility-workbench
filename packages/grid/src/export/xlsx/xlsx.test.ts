import { afterEach, describe, expect, it, vi } from "vitest";
import ExcelJS from "exceljs";
import { cellRef, columnName, dateToSerial, escapeXml } from "./xml";
import { StyleRegistry } from "./styleRegistry";
import { createZip } from "./zip";
import { writeXlsx } from "./writeXlsx";

/**
 * Unit tests for the .xlsx building blocks, below what export.excel.test.ts drives through the
 * exporter: the XML helpers at their edges, the style registry's interning, the zip writer's STORE
 * fallback, and the workbook writer's paths the grid export does not reach yet (several sheets,
 * styled empty cells, text formulas, non-finite numbers).
 */

afterEach(() => vi.unstubAllGlobals());

/** Read a zip back into { path: text } using the central directory and the platform inflater. */
async function unzip(bytes: Uint8Array): Promise<Record<string, string>> {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let end = bytes.length - 22;
  while (end >= 0 && view.getUint32(end, true) !== 0x06054b50) end--;
  const count = view.getUint16(end + 10, true);
  let pos = view.getUint32(end + 16, true);
  const out: Record<string, string> = {};
  for (let i = 0; i < count; i++) {
    const method = view.getUint16(pos + 10, true);
    const size = view.getUint32(pos + 20, true);
    const nameLen = view.getUint16(pos + 28, true);
    const local = view.getUint32(pos + 42, true);
    const name = new TextDecoder().decode(bytes.subarray(pos + 46, pos + 46 + nameLen));
    const dataStart = local + 30 + view.getUint16(local + 26, true) + view.getUint16(local + 28, true);
    let data = bytes.subarray(dataStart, dataStart + size);
    if (method === 8) {
      const stream = new Blob([new Uint8Array(data)]).stream().pipeThrough(new DecompressionStream("deflate-raw"));
      data = new Uint8Array(await new Response(stream).arrayBuffer());
    }
    out[name] = new TextDecoder().decode(data);
    pos += 46 + nameLen;
  }
  return out;
}

describe("xml helpers", () => {
  it("escapes the five XML entities and drops control characters XML 1.0 forbids", () => {
    expect(escapeXml(`a&b<c>d"e'f`)).toBe("a&amp;b&lt;c&gt;d&quot;e&apos;f");
    expect(escapeXml("x\u0000y\u0007z\u001f")).toBe("xyz");
    expect(escapeXml("tab\there\nline\rend")).toBe("tab\there\nline\rend");
    expect(escapeXml("ünïcødé ✓")).toBe("ünïcødé ✓");
  });

  it("names columns past Z the way Excel does", () => {
    expect([1, 26, 27, 52, 53, 702, 703, 16384].map(columnName))
      .toEqual(["A", "Z", "AA", "AZ", "BA", "ZZ", "AAA", "XFD"]);
    expect(cellRef(28, 5)).toBe("AB5");
  });

  it("converts a date to Excel's serial from the date and time the user sees", () => {
    expect(dateToSerial(new Date(1900, 2, 1))).toBe(61);
    expect(dateToSerial(new Date(2024, 0, 1))).toBe(45292);
    expect(dateToSerial(new Date(2024, 0, 1, 18, 0))).toBe(45292.75);
  });
});

describe("style registry", () => {
  it("keeps index 0 for the default style and interns identical styles", () => {
    const styles = new StyleRegistry();
    expect(styles.getStyleId({})).toBe(0);
    const a = styles.getStyleId({ numFmt: "0.00", bold: true });
    const b = styles.getStyleId({ bold: true, numFmt: "0.00" });
    const c = styles.getStyleId({ numFmt: "0.00" });
    expect(a).toBe(b);
    expect(new Set([0, a, c]).size).toBe(3);
  });

  it("numbers custom formats from 164 and serializes them escaped", () => {
    const styles = new StyleRegistry();
    styles.getStyleId({ numFmt: "yyyy-mm-dd" });
    styles.getStyleId({ numFmt: `"<"0` });
    styles.getStyleId({ numFmt: "yyyy-mm-dd", bold: true });
    const xml = styles.toXml();
    expect(xml).toContain(`<numFmts count="2">`);
    expect(xml).toContain(`<numFmt numFmtId="164" formatCode="yyyy-mm-dd"/>`);
    expect(xml).toContain(`<numFmt numFmtId="165" formatCode="&quot;&lt;&quot;0"/>`);
    expect(xml).toContain(`<cellXfs count="4">`);
    expect(xml).toContain(`numFmtId="164" fontId="1" fillId="0" borderId="0" applyNumberFormat="1" applyFont="1"/>`);
  });

  it("writes the grid's \"middle\" as OOXML's vertical=\"center\"", () => {
    const styles = new StyleRegistry();
    styles.getStyleId({ alignment: { horizontal: "right", vertical: "middle", wrapText: true } });
    expect(styles.toXml()).toContain(`<alignment horizontal="right" vertical="center" wrapText="1"/>`);
  });
});

describe("zip writer", () => {
  it("stores entries uncompressed when the platform has no CompressionStream", async () => {
    vi.stubGlobal("CompressionStream", undefined);
    const text = "a".repeat(2000);
    const bytes = await createZip([{ path: "x.txt", data: text }, { path: "dir/y.bin", data: new Uint8Array([1, 2, 3]) }]);
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    expect(view.getUint32(0, true)).toBe(0x04034b50);
    expect(view.getUint16(8, true)).toBe(0); // STORE
    const files = await unzip(bytes);
    expect(files["x.txt"]).toBe(text);
    expect([...new TextEncoder().encode(files["dir/y.bin"])]).toEqual([1, 2, 3]);
  });

  it("writes a deterministic archive for the same input", async () => {
    const entries = [{ path: "a.xml", data: "<a/>" }];
    expect(await createZip(entries)).toEqual(await createZip(entries));
  });
});

describe("workbook writer", () => {
  it("writes several sheets, each with its own part and an escaped name", async () => {
    const bytes = await writeXlsx({
      sheets: [
        { name: "Q1 & Q2", rows: [[{ value: { kind: "string", value: "first" } }]] },
        { name: "Pivot <by region>", rows: [[{ value: { kind: "number", value: 2 } }]] },
      ],
    });
    const files = await unzip(bytes);
    expect(Object.keys(files)).toEqual(expect.arrayContaining([
      "xl/worksheets/sheet1.xml", "xl/worksheets/sheet2.xml", "xl/styles.xml",
    ]));
    expect(files["[Content_Types].xml"]).toContain(`PartName="/xl/worksheets/sheet2.xml"`);
    expect(files["xl/workbook.xml"]).toContain(`<sheet name="Q1 &amp; Q2" sheetId="1" r:id="rId1"/>`);
    expect(files["xl/workbook.xml"]).toContain(`<sheet name="Pivot &lt;by region&gt;" sheetId="2" r:id="rId2"/>`);
    // The styles relationship follows the sheets'.
    expect(files["xl/_rels/workbook.xml.rels"]).toContain(`Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles"`);

    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(Buffer.from(bytes) as unknown as ArrayBuffer);
    expect(wb.worksheets.map(ws => ws.name)).toEqual(["Q1 & Q2", "Pivot <by region>"]);
    expect(wb.worksheets[1].getCell("A1").value).toBe(2);
  });

  it("writes booleans, text formulas, styled empty cells, and a non-finite number as 0", async () => {
    const files = await unzip(await writeXlsx({
      sheets: [{
        name: "S",
        rows: [[
          { value: { kind: "boolean", value: true } },
          { value: { kind: "formula", formula: `IF(A1,"yes","no")`, cached: "yes", cachedIsText: true } },
          { value: { kind: "formula", formula: "SUM(A1:A1)" } },
          { value: { kind: "empty" }, style: { bold: true } },
          { value: { kind: "empty" } },
          { value: { kind: "number", value: Number.NaN } },
        ]],
      }],
    }));
    const sheet = files["xl/worksheets/sheet1.xml"];
    expect(sheet).toContain(`<c r="A1" t="b"><v>1</v></c>`);
    expect(sheet).toContain(`<c r="B1" t="str"><f>IF(A1,&quot;yes&quot;,&quot;no&quot;)</f><v>yes</v></c>`);
    expect(sheet).toContain(`<c r="C1"><f>SUM(A1:A1)</f></c>`);
    expect(sheet).toMatch(/<c r="D1" s="\d+"\/>/);
    expect(sheet).not.toContain(`r="E1"`);
    expect(sheet).toContain(`<c r="F1"><v>0</v></c>`);
  });

  it("places a frozen pane by which edges are frozen", async () => {
    const pane = async (frozen: { xSplit?: number; ySplit?: number }) =>
      (await unzip(await writeXlsx({ sheets: [{ name: "S", rows: [[]], frozen }] })))["xl/worksheets/sheet1.xml"];
    expect(await pane({ ySplit: 1 })).toContain(`topLeftCell="A2" activePane="bottomLeft"`);
    expect(await pane({ xSplit: 2 })).toContain(`topLeftCell="C1" activePane="topRight"`);
    expect(await pane({ xSplit: 1, ySplit: 3 })).toContain(`topLeftCell="B4" activePane="bottomRight"`);
    expect(await pane({})).not.toContain("<pane");
  });

  it("writes outline metadata, hidden and collapsed rows, and column widths", async () => {
    const files = await unzip(await writeXlsx({
      sheets: [{
        name: "S",
        rows: [[{ value: { kind: "string", value: "group" } }], [{ value: { kind: "number", value: 1 } }]],
        rowMeta: [{ collapsed: true }, { outlineLevel: 1, hidden: true }],
        columns: [{ width: 12 }, {}, { width: 30 }],
      }],
    }));
    const sheet = files["xl/worksheets/sheet1.xml"];
    expect(sheet).toContain(`<sheetPr><outlinePr summaryBelow="0" summaryRight="0"/></sheetPr>`);
    expect(sheet).toContain(`<row r="1" collapsed="1">`);
    expect(sheet).toContain(`<row r="2" outlineLevel="1" hidden="1">`);
    expect(sheet).toContain(`<cols><col min="1" max="1" width="12" customWidth="1"/><col min="3" max="3" width="30" customWidth="1"/></cols>`);
    // Schema order: sheetPr, sheetViews, cols, sheetData.
    expect(sheet.indexOf("<sheetPr>")).toBeLessThan(sheet.indexOf("<cols>"));
    expect(sheet.indexOf("<cols>")).toBeLessThan(sheet.indexOf("<sheetData>"));
  });
});
