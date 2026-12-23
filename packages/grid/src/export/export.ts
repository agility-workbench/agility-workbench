import { Column } from "../column/column";
import { ColumnType } from "../interfaces/column";
import { groupRowLabel, IRowNode } from "../interfaces/iRowNode";
import { AggregateKind, AggregateModel, AggregateType } from "../interfaces/aggregate";
import { GroupDisplayType } from "../interfaces/gridOptions";
import { AggregateCalculator, AggregateRegistry } from "../aggregate/calculator";
import { BorderEdge, Borders, CellStyle } from "./xlsx/styleRegistry";
import { CellValue, MergeRange, RowMeta, SheetCell, SheetModel, writeXlsx } from "./xlsx/writeXlsx";
import { columnName } from "./xlsx/xml";
import { resolveColSpan } from "../renderer/body/colSpan";
import { isoFromLocal, parseIsoDate, toLocalDate } from "../column/parsers";
import { isTreeAggregateCell, type GroupCellValue } from "../core/groupCellValue";
import { resolveNumberFormatOptions } from "../column/formatters";
import type {
  CsvExportCellProcessor,
  CsvExportHeaderProcessor,
  CsvExportRowType,
  CsvExtraContent,
  ExcelExportCellProcessor,
  ExcelBorderEdge,
  ExcelExportCellStyle,
  ExcelExportRowType,
  ExcelSheetData,
  ExcelStyleMap,
  ExportParams,
} from "../interfaces/exportParams";

export type ExportScope = "all" | "selection" | "selectedColumns";

/** The caller's export options: exactly the public {@link ExportParams}. */
export type ExportOptions = ExportParams;

/** The CSV-only output options, passed through from {@link ExportParams} unchanged. */
export interface CsvWriteOptions {
  columnSeparator?: string;
  lineEnding?: "\n" | "\r\n";
  includeBom?: boolean;
  suppressQuotes?: boolean;
  processCellForCsv?: CsvExportCellProcessor;
  processHeaderForCsv?: CsvExportHeaderProcessor;
  prependContent?: CsvExtraContent;
  appendContent?: CsvExtraContent;
}

export interface ExportSelectionRange {
  rowStart: number;
  rowEnd: number;
  colStart: number;
  colEnd: number;
}

export interface ExportConfig extends CsvWriteOptions {
  rows: any[];
  columns: Column[];
  /**
   * Pinned band row data exported around the body, mirroring the on-screen order: `pinnedTopRows`
   * are emitted directly after the header (and included in the Excel frozen pane so they stay
   * pinned in the workbook), `pinnedBottomRows` after the last body row (before the aggregate
   * footer). Same shape as `rows`; the aggregate footer's formulas span body rows only.
   */
  pinnedTopRows?: any[];
  pinnedBottomRows?: any[];
  columnTree?: Column[];
  selectionRange?: ExportSelectionRange | null;
  selectedColumnIDs?: Set<string>;
  columnIds?: string[];
  includeHeaders?: boolean;
  columnWidths?: Map<string, { width: number; minWidth?: number; maxWidth?: number; fixed?: boolean }>;
  /**
   * When present and non-empty, an aggregate footer row is appended to the Excel export. Each entry
   * keys off a column's instanceID; columns without an entry get their default op (SUM for numeric,
   * COUNT otherwise), matching the grid's on-screen aggregate row.
   */
  aggregates?: AggregateModel[];
  /**
   * The grid's custom aggregate functions (`GridOptions.aggFuncs`), so an aggregate entry naming
   * one computes it. Like `first` / `last`, a custom function has no Excel formula: its cells are
   * written as static values.
   */
  aggFuncs?: AggregateRegistry;
  /**
   * Top-level (level-0) group nodes, each with nested `children`, when the grid is row-grouped.
   * When present, the Excel body is emitted with outline levels and per-group SUBTOTAL rows instead
   * of a flat row list. `groupColumns` gives the grouped columns in level order (for header labels).
   */
  groupRoots?: IRowNode[];
  groupColumns?: Column[];
  /**
   * How group headings are surfaced, mirroring the grid's on-screen layout:
   *  - "singleColumn": a dedicated group column (see `autoGroupColumn`) carries every level's label.
   *  - "multipleColumns": each grouped column shows the label for its own level in place.
   *  - "groupRows": the label rides in the first exported column.
   * Defaults to "singleColumn" when omitted.
   */
  groupDisplayType?: GroupDisplayType;
  /** Hierarchy is tree data: real parent nodes remain data rows rather than aggregate headers. */
  treeData?: boolean;
  /**
   * The synthesized auto-group column (grid-internal, normally non-exportable). Supplied for
   * "singleColumn" mode so the export can include a group-heading column the grid otherwise hides
   * from the exportable set.
   */
  autoGroupColumn?: Column;
  /**
   * How a grouped selection is exported:
   *  - "tree" (default): group headers + per-group SUBTOTAL rows + outline levels.
   *  - "leaves": a flat list of the selected leaf rows (no headers/subtotals). In singleColumn mode
   *    the Group column is filled with each leaf's full group path (e.g. "Analyst / Boston").
   *
   * A cell range's column span is honored via `columnIds` (the exporter restricts to those columns);
   * the singleColumn Group column is still prepended when present, so grouping context survives.
   */
  groupMode?: "tree" | "leaves";
  /**
   * Per-cell horizontal span resolver, mirroring the grid's `ColDef.colSpan`. Given a body row's
   * data and a column, returns the raw span the column requested for that row (1 / undefined = no
   * span). The exporter clamps the result to the exported column window and the column's pinned
   * section, then emits an Excel cell merge — reproducing the on-screen merged cell. Omitted → no
   * body spanning. Applies to leaf/data rows (flat and grouped exports); group header/subtotal rows
   * keep their own layout.
   */
  getCellColSpan?: (rowData: any, col: Column, rowIndex: number) => number | undefined;
  /**
   * Marks a body row as full-width (group rows in "groupRows" mode, or rows the grid's
   * `isFullWidthRow` opts in). A full-width row exports as a single value in the first column merged
   * across every exported column, mirroring the grid. `rowData` is the row's underlying data object.
   */
  isFullWidthRow?: (rowData: any) => boolean;
  /**
   * Renders a full-width row's exported text. Defaults to the row's group label (for group rows) or
   * empty. Only consulted for rows {@link isFullWidthRow} marks full-width.
   */
  fullWidthText?: (rowData: any) => string;
  /**
   * The label a group header row is written with (key + count). The grid supplies its own
   * resolver (`GridCore.getGroupRowLabel`), which honors the `groupChildCount` option, so the sheet
   * says what the screen and the clipboard say. `rowCount` is the count the caller established for
   * the row when it differs from the node's own (a pruned selection's leaf count). A bare config
   * falls back to the node's own key and row count.
   */
  groupLabel?: (node: IRowNode, rowCount?: number) => string;
  /**
   * The grid's group cell value rule (`GridCore.getGroupCellValue`): what a group row's cell holds
   * for a column. A grouped export writes it into a group header's cells that carry no label and
   * no subtotal, so a column's `groupValueGetter` value reaches the sheet as it reaches the screen
   * and the clipboard. A bare config leaves those cells empty.
   */
  groupCellValue?: (col: Column, node: IRowNode) => GroupCellValue;
  /** Public, Excel-only customization hook forwarded by ExportRenderer. */
  processCellForExcel?: ExcelExportCellProcessor;
  /** Worksheet name (sanitized by {@link sanitizeSheetName}); "Export" when omitted. */
  sheetName?: string;
  /** Excel styles by CSS class name, applied through {@link cellClasses}. */
  excelStyles?: ExcelStyleMap;
  /**
   * The CSS classes a data cell wears on screen, in merge order (row classes, then cell classes).
   * Supplied by the renderer when `excelStyles` is set; a bare config styles no cell by class.
   */
  cellClasses?: (rowData: any, col: Column, rowIndex: number, rowType: ExcelExportRowType) => readonly string[];
  /** Merges over the header rows' default style. */
  headerStyle?: ExcelExportCellStyle;
  /** Filter drop-downs on the last header row over the exported columns and the data rows. */
  autoFilter?: boolean;
  /**
   * The export is a pivot table: `rows` are group nodes (every level, pre-order), `columns` are
   * the auto-group column plus the generated pivot value leaves — both grid-internal and normally
   * filtered out, so column resolution admits exactly those two kinds instead. Cell values come
   * from each node's stamped `aggregateValues`; the nested generated header is emitted by the
   * ordinary column-tree header layout.
   */
  pivotExport?: boolean;
  /**
   * The rows come from the server-side row model, whose store holds only the rows the client has
   * fetched. Numbers the grid displays from elsewhere are then written as displayed, never
   * recomputed over the exported rows, and as static cells rather than formulas: a group row's
   * label shows the server's child count (or none), its subtotal cells its server-stamped
   * `aggregateValues`, and the footer the `aggregateValues` given here — the grid footer's current
   * numbers by column instance id, which are the current page's or the server's whole-dataset
   * totals.
   */
  serverSide?: { aggregateValues: ReadonlyMap<string, any> };
  /**
   * Client-side tree data whose parents carry aggregates: each such parent's node by its row data
   * object (the form `rows` take). A parent's aggregated cells are written as the aggregate the
   * grid shows, not the row's own value — in the CSV as that value, in the Excel tree outline as a
   * SUBTOTAL formula over the parent's descendant rows (see `buildTreeDataBody`).
   */
  treeParents?: ReadonlyMap<object, IRowNode>;
  /**
   * The grid footer's current numbers by column instance id, written as static footer cells
   * instead of formulas over the body. Set for a tree export whose parents carry aggregates: the
   * body then mixes parent aggregates and leaf values, and the footer must say what the screen's
   * footer says rather than re-derive it from the sheet.
   */
  footerValues?: ReadonlyMap<string, any>;
}

interface HeaderCell {
  label: string;
  colStart: number;
  colEnd: number;
  rowSpan: number;
}

interface HeaderLayout {
  cells: HeaderCell[][];
  depth: number;
  paths: Column[][];
}

interface ValueBundle {
  raw: any;
  formatted: string;
}

const DEFAULT_CURRENCY_FORMAT = '"$"#,##0.00;[Red]\-"$"#,##0.00';
const DEFAULT_DATE_FORMAT = "yyyy-mm-dd";

const isDateLikeFormat = (fmt?: string): boolean => {
  if (!fmt) return false;
  return /[dmyhs]/i.test(fmt);
};

// Quote literal text for an Excel number format. A `"` cannot sit inside a quoted run, so it is
// written as an escaped `\"` between runs.
const quoteNumFmtText = (text: string): string =>
  text.split('"').map(part => (part ? `"${part}"` : "")).join('\\"');

const NUMBER_PARTS = new Set(["integer", "group", "decimal", "fraction", "minusSign", "plusSign"]);

/**
 * What a NUMBER column's built-in formatter implies for its Excel number format, worked out once
 * per options object: the text before and after the decimals, and the decimal range Intl allows.
 */
interface NumberFmtSpec {
  /** Unit prefix + integer part (`#,##0` or `0`). */
  head: string;
  /** `%` and/or the unit suffix. */
  tail: string;
  minDecimals: number;
  maxDecimals: number;
  percent: boolean;
}

// Keyed by the column's (static) formatterOptions object: building an Intl.NumberFormat per cell
// would dominate a large export, and the options object only changes when the column def does.
const numberFmtSpecCache = new WeakMap<object, NumberFmtSpec | null>();

/**
 * The format spec a NUMBER column's built-in formatter implies, so the workbook shows what the
 * cell shows while keeping the raw number as the cell value. Null (Excel's General) when the
 * column sets no number options, sets them per row (a function — one format per column can't
 * speak for every row), uses compact notation (Excel has no `1.2K` format), or Intl rejects them.
 */
const numberFmtSpec = (col: Column): NumberFmtSpec | null => {
  const opts = col.formatterOptions;
  if (!opts || typeof opts === "function") return null;
  if (numberFmtSpecCache.has(opts)) return numberFmtSpecCache.get(opts)!;
  const spec = computeNumberFmtSpec(opts);
  numberFmtSpecCache.set(opts, spec);
  return spec;
};

const computeNumberFmtSpec = (opts: NonNullable<Column["formatterOptions"]> & object): NumberFmtSpec | null => {
  if (typeof opts === "function") return null;
  const options = resolveNumberFormatOptions(ColumnType.NUMBER, opts);
  if (!options || options.notation === "compact") return null;
  let nf: Intl.NumberFormat;
  try {
    nf = new Intl.NumberFormat(opts.locale || "en-US", options);
  } catch {
    return null; // the formatter shows String(value) for options Intl refuses
  }
  // Read the digits Intl actually applies, so its defaults (0..3 decimals) count too.
  const resolved = nf.resolvedOptions();
  const minDecimals = resolved.minimumFractionDigits ?? 0;
  const maxDecimals = Math.max(minDecimals, resolved.maximumFractionDigits ?? minDecimals);
  // Excel codes are locale-neutral: `,` and `.` stand for the reader's own separators.
  const integer = (resolved.useGrouping as unknown) === false ? "0" : "#,##0";
  const percent = options.style === "percent";
  let prefix = "";
  let suffix = percent ? "%" : ""; // Excel multiplies by 100 for `%`, as Intl's percent does
  if (options.style === "unit") {
    // The unit text exactly as Intl writes it for this locale and unitDisplay (spacing included),
    // on either side of the number.
    const parts = nf.formatToParts(12);
    const first = parts.findIndex(p => NUMBER_PARTS.has(p.type));
    let last = -1;
    parts.forEach((p, i) => { if (NUMBER_PARTS.has(p.type)) last = i; });
    if (first >= 0) {
      const text = (from: number, to: number) => parts.slice(from, to).map(p => p.value).join("");
      const before = text(0, first);
      const after = text(last + 1, parts.length);
      prefix = before ? quoteNumFmtText(before) : "";
      suffix = after ? quoteNumFmtText(after) : "";
    }
  }
  return { head: prefix + integer, tail: suffix, minDecimals, maxDecimals, percent };
};

const fixedNumFmt = (spec: NumberFmtSpec, decimals: number): string =>
  spec.head + (decimals > 0 ? "." + "0".repeat(decimals) : "") + spec.tail;

// A column whose decimal count Intl leaves open (min < max) can't use Excel's optional `#`
// digits: `0.###` writes a bare trailing `.` on whole numbers (`12.`). Its cells instead carry
// this placeholder while the sheet is built, and `settleOpenDecimalFormats` replaces it with a
// fixed count once every value the column writes is known.
// The mark carries the column's id (so two columns with equal options settle apart) and its spec
// (so no state outlives the export).
const OPEN_DECIMALS_MARK = "\u0000awb-open-decimals:";

const readOpenDecimalsMark = (mark: string): NumberFmtSpec =>
  JSON.parse(mark.slice(OPEN_DECIMALS_MARK.length, mark.lastIndexOf("\u0000")));

const numFmtFromFormatterOptions = (col: Column): string | undefined => {
  const spec = numberFmtSpec(col);
  if (!spec) return undefined;
  if (spec.minDecimals === spec.maxDecimals) return fixedNumFmt(spec, spec.minDecimals);
  // JSON escapes a NUL inside its strings, so the last raw NUL always ends the spec.
  return `${OPEN_DECIMALS_MARK}${JSON.stringify(spec)}\u0000${col.instanceID}`;
};

/**
 * Decimal digits a number needs in its shortest round-trip form (`String(v)`), read from the text
 * rather than by float arithmetic: `0.07 * 100` is `7.000000000000001`, but `"0.07"` has two
 * decimals, so as a percent it needs none. Exponent forms count too (`1.5e-7` → 8, `1e21` → 0).
 * `shift` moves the decimal point right first (2 for a percent's display units).
 */
const decimalsNeeded = (value: number, shift: number): number => {
  const [mantissa, exponent = "0"] = String(Math.abs(value)).toLowerCase().split("e");
  const fraction = mantissa.split(".")[1] ?? "";
  return Math.max(0, fraction.length - Number(exponent) - shift);
};

/**
 * Replace every open-decimals placeholder with a fixed format: the most decimals any number
 * written under it needs (in display units), clamped to the column's [min, max] — so integer
 * counts get `#,##0`, prices `#,##0.00`, and 0.125 / 0.13 as a percent `0.0%`. A column with no
 * finite numbers gets its minimum. Scanning the finished sheet covers every path at once (flat,
 * grouped, tree, pinned, subtotals, footer, processCellForExcel results) and leaves a processor's
 * own numFmt alone, since only cells still carrying the placeholder are touched.
 */
const settleOpenDecimalFormats = (sheetRows: SheetCell[][]): void => {
  const needed = new Map<string, number>();
  const specs = new Map<string, NumberFmtSpec>();
  const specFor = (mark: string): NumberFmtSpec => {
    let spec = specs.get(mark);
    if (!spec) specs.set(mark, (spec = readOpenDecimalsMark(mark)));
    return spec;
  };
  const marked: SheetCell[] = [];
  for (const row of sheetRows) {
    for (const cell of row) {
      const mark = cell.style?.numFmt;
      if (!mark?.startsWith(OPEN_DECIMALS_MARK)) continue;
      marked.push(cell);
      const spec = specFor(mark);
      const v = cell.value;
      const num = v.kind === "number" ? v.value : v.kind === "formula" ? v.cached : undefined;
      const have = needed.get(mark) ?? spec.minDecimals;
      if (typeof num === "number" && Number.isFinite(num)) {
        needed.set(mark, Math.max(have, decimalsNeeded(num, spec.percent ? 2 : 0)));
      } else {
        needed.set(mark, have);
      }
    }
  }
  for (const cell of marked) {
    const mark = cell.style!.numFmt!;
    const spec = specFor(mark);
    const decimals = Math.min(spec.maxDecimals, needed.get(mark) ?? spec.minDecimals);
    cell.style = { ...cell.style, numFmt: fixedNumFmt(spec, decimals) };
  }
};

const resolveNumberFormat = (col: Column): string | undefined => {
  if (col.type === ColumnType.CURRENCY) {
    // Always prefer a currency-friendly format; ignore date-like formats that might slip in.
    if (col.format && !isDateLikeFormat(col.format)) {
      return col.format;
    }
    return DEFAULT_CURRENCY_FORMAT;
  }
  if (col.type === ColumnType.NUMBER) {
    if (col.format && !isDateLikeFormat(col.format)) {
      return col.format;
    }
    return numFmtFromFormatterOptions(col);
  }
  if (col.type === ColumnType.DATE) {
    return col.format || DEFAULT_DATE_FORMAT;
  }
  return undefined;
};

const ensureExtension = (fileName: string, ext: string): string => {
  if (!fileName.toLowerCase().endsWith(`.${ext}`)) {
    return `${fileName}.${ext}`;
  }
  return fileName;
};

const triggerDownload = (blob: Blob, fileName: string) => {
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = fileName;
  link.click();
  URL.revokeObjectURL(url);
};

const clampSelection = (
  range: ExportSelectionRange | null | undefined,
  rowCount: number,
  colCount: number,
): ExportSelectionRange | null => {
  if (!range) return null;
  if (rowCount <= 0 || colCount <= 0) return null;

  const colStart = Math.min(Math.max(range.colStart, 0), Math.max(colCount - 1, 0));
  const colEnd = Math.min(Math.max(range.colEnd, 0), Math.max(colCount - 1, 0));

  // A range may live entirely in the pinned bands (body segment empty, rowStart > rowEnd). Its
  // column span still applies; the empty body segment is preserved so resolveRows yields nothing.
  if (range.rowEnd < range.rowStart) {
    return { rowStart: 0, rowEnd: -1, colStart: Math.min(colStart, colEnd), colEnd: Math.max(colStart, colEnd) };
  }

  const rowStart = Math.min(Math.max(range.rowStart, 0), Math.max(rowCount - 1, 0));
  const rowEnd = Math.min(Math.max(range.rowEnd, 0), Math.max(rowCount - 1, 0));

  return {
    rowStart: Math.min(rowStart, rowEnd),
    rowEnd: Math.max(rowStart, rowEnd),
    colStart: Math.min(colStart, colEnd),
    colEnd: Math.max(colStart, colEnd),
  };
};

const resolveColumns = (config: ExportConfig): Column[] => {
  const baseCols = config.columns ?? [];
  const range = clampSelection(config.selectionRange, config.rows?.length ?? 0, baseCols.length);

  let cols = range ? baseCols.slice(range.colStart, range.colEnd + 1) : baseCols.slice();
  cols = config.pivotExport
    ? cols.filter(c => c.isPivotResultColumn() || c.isAutoGroupColumn())
    : cols.filter(c => !c.isInternal() && c.exportable);
  if (config.columnIds && config.columnIds.length > 0) {
    const allowed = new Set(config.columnIds);
    cols = cols.filter(c => allowed.has(c.instanceID) || allowed.has(c.colId) || allowed.has(c.key));
  } else if (config.selectedColumnIDs && config.selectedColumnIDs.size > 0) {
    cols = cols.filter(c => config.selectedColumnIDs?.has(c.instanceID));
  }
  return cols;
};

const resolveRows = (config: ExportConfig, colCount: number): any[] => {
  const rows = config.rows ?? [];
  const range = clampSelection(config.selectionRange, rows.length, colCount);
  if (!range) return rows.slice();
  if (range.rowEnd < range.rowStart) return [];
  return rows.slice(range.rowStart, range.rowEnd + 1);
};

const getColumnAncestors = (columnTree: Column[], colId: string): Column[] => {
  const visit = (cols: Column[], path: Column[]): Column[] => {
    for (const col of cols) {
      const nextPath = [...path, col];
      if (col.instanceID === colId) return nextPath;
      const found = visit(col.children, nextPath);
      if (found.length > 0) return found;
    }
    return [];
  };

  return visit(columnTree, []);
};

const buildPaths = (columns: Column[], columnTree?: Column[]): Column[][] => {
  return columns.map(col => {
    if (columnTree && columnTree.length > 0) {
      const ancestors = getColumnAncestors(columnTree, col.instanceID);
      if (ancestors.length > 0) return ancestors;
    }
    return [col];
  });
};

const buildHeaderLayout = (columns: Column[], columnTree?: Column[]): HeaderLayout => {
  if (!columns.length) {
    return { cells: [], depth: 0, paths: [] };
  }

  const paths = buildPaths(columns, columnTree);
  const depth = Math.max(1, ...paths.map(p => p.length));
  const cells: HeaderCell[][] = [];

  for (let level = 0; level < depth; level++) {
    const rowCells: HeaderCell[] = [];
    let colIdx = 0;
    while (colIdx < columns.length) {
      const path = paths[colIdx];
      if (level >= path.length) {
        colIdx++;
        continue;
      }
      const node = path[level];
      let span = 1;
      let next = colIdx + 1;
      while (next < columns.length) {
        const otherPath = paths[next];
        if (level >= otherPath.length) break;

        let same = true;
        for (let d = 0; d <= level; d++) {
          if (otherPath[d]?.instanceID !== path[d]?.instanceID) {
            same = false;
            break;
          }
        }
        if (!same) break;

        span++;
        next++;
      }
      const isLeafLevel = level === path.length - 1;
      const rowSpan = isLeafLevel ? (depth - level) : 1;
      rowCells.push({
        label: node.label ?? node.key,
        colStart: colIdx,
        colEnd: colIdx + span - 1,
        rowSpan,
      });
      colIdx = next;
    }
    cells.push(rowCells);
  }

  return { cells, depth, paths };
};

const buildHeaderMatrix = (layout: HeaderLayout, columnCount: number): string[][] => {
  if (!layout.depth || !columnCount) return [];

  const matrix: string[][] = Array.from({ length: layout.depth }, () => Array(columnCount).fill(""));
  layout.cells.forEach((rowCells, rowIdx) => {
    rowCells.forEach(cell => {
      matrix[rowIdx][cell.colStart] = cell.label ?? "";
    });
  });

  return matrix;
};

/** A group header's label: the grid's resolver when it supplied one, else the node's own. */
const groupLabelFor = (config: Pick<ExportConfig, "groupLabel">, node: IRowNode, rowCount?: number): string =>
  config.groupLabel ? config.groupLabel(node, rowCount) : groupRowLabel(node, rowCount);

const getValueBundle = (
  row: any,
  col: Column,
  config: Pick<ExportConfig, "groupLabel" | "treeParents">,
): ValueBundle => {
  // A tree parent's aggregated column holds the aggregate over its leaves (what the grid shows).
  const treeParent = config.treeParents && row && typeof row === "object" ? config.treeParents.get(row) : undefined;
  if (treeParent && isTreeAggregateCell(col, treeParent)) {
    const raw = treeParent.aggregateValues![col.instanceID];
    if (raw == null || raw === "") return { raw: null, formatted: "" };
    return { raw, formatted: col.formatValue(raw, treeParent) };
  }
  const rowNode = row && typeof row === "object" && ("data" in row || (row as IRowNode).isGroup === true)
    ? row as IRowNode
    : { data: row } as IRowNode;
  // Pivot-export rows are group nodes. A generated value leaf reads the node's stamped aggregate
  // (there is no underlying data row to read from); the auto-group column renders the node's
  // label, level-indented so the hierarchy survives a flat sheet.
  if (rowNode.isGroup) {
    if (col.isPivotResultColumn()) {
      const raw = rowNode.aggregateValues?.[col.instanceID];
      if (raw == null) return { raw: null, formatted: "" };
      return { raw, formatted: col.formatValue(raw, rowNode) };
    }
    if (col.isAutoGroupColumn()) {
      const label = groupLabelFor(config, rowNode);
      return { raw: label, formatted: `${"  ".repeat(Math.max(0, rowNode.level ?? 0))}${label}` };
    }
  }
  const raw = col.getValue(rowNode);
  const formatted = col.formatValue(raw, rowNode);
  if (formatted !== String(raw ?? "")) return { raw, formatted };
  if (raw == null) {
    return { raw, formatted: "" };
  }
  if (col.type === ColumnType.DATE) {
    const date = toExportDate(raw);
    if (date) return { raw: date, formatted: localDateText(date) };
  }
  return { raw, formatted };
};

/**
 * A date cell's stored value (Date, epoch number, or date text) as a `Date` on the LOCAL wall
 * clock — the one the cell displays and the Excel serial is built from. Date-only and zone-less
 * ISO text is read as local (`new Date("2026-03-01")` is UTC midnight, the day before west of
 * Greenwich); zoned ISO text and other strings are left to the platform. Null when unreadable.
 */
const toExportDate = (raw: unknown): Date | null => {
  if (typeof raw === "string") return parseIsoDate(raw.trim()) ?? toLocalDate(raw);
  return toLocalDate(raw);
};

/**
 * A date with no column format to speak for it, as text: the LOCAL calendar date `YYYY-MM-DD` —
 * what the default date format displays — plus a zone-less local `THH:mm:ss[.SSS]` only when the
 * value carries a time of day. Never `toISOString`, which is UTC and moves a local-midnight date
 * to the previous day east of Greenwich.
 */
const localDateText = (date: Date): string => {
  const day = isoFromLocal(date);
  const h = date.getHours(), m = date.getMinutes(), sec = date.getSeconds(), ms = date.getMilliseconds();
  if (h === 0 && m === 0 && sec === 0 && ms === 0) return day;
  const pad = (n: number) => String(n).padStart(2, "0");
  const fraction = ms ? `.${String(ms).padStart(3, "0")}` : "";
  return `${day}T${pad(h)}:${pad(m)}:${pad(sec)}${fraction}`;
};

// Which pinned section a column belongs to. Body spans (like on screen) never cross a section
// boundary, so runs of same-section columns bound how far a span can reach.
const sectionOf = (col: Column): "left" | "center" | "right" =>
  col.pinned === "left" ? "left" : col.pinned === "right" ? "right" : "center";

/**
 * Resolve one body row's horizontal spans over the EXPORTED column window. Returns, per column
 * index, the effective span (>= 1). A span is clamped so it never runs past the end of the column's
 * pinned section within this window and never past the last exported column — exactly mirroring the
 * grid's clamp, but against the columns actually present in the export (so a selection/column filter
 * that cuts a span merges only the visible part). Columns covered by an earlier span get span 0
 * (they are emitted empty and folded into the merge).
 */
const resolveRowSpans = (
  rowData: any,
  columns: Column[],
  getCellColSpan: (rowData: any, col: Column, rowIndex: number) => number | undefined,
  rowIndex: number,
): number[] => {
  const spans = new Array<number>(columns.length).fill(1);
  let c = 0;
  while (c < columns.length) {
    const col = columns[c];
    const section = sectionOf(col);
    // Columns remaining in this same-section run from c onward.
    let sectionEnd = c;
    while (sectionEnd + 1 < columns.length && sectionOf(columns[sectionEnd + 1]) === section) sectionEnd++;
    const remainingInSection = sectionEnd - c + 1;

    const raw = getCellColSpan(rowData, col, rowIndex);
    const span = resolveColSpan(raw, remainingInSection);
    spans[c] = span;
    for (let k = 1; k < span; k++) spans[c + k] = 0; // covered
    c += span;
  }
  return spans;
};

// A body data row's Excel cells plus the column-local merges it needs (0-based column offsets;
// `span` >= 2). The caller translates each merge to an absolute MergeRange once it knows the row's
// 1-based sheet row.
interface BodyRowCells {
  cells: SheetCell[];
  spanMerges: Array<{ colStart: number; span: number }>;
  /** True when the whole row is a single full-width cell merged across every column. */
  fullWidth: boolean;
}

type ExportValueOverride = (
  col: Column,
  colIndex: number,
  current: ValueBundle,
) => ValueBundle | undefined;

/** `#RGB` / `#RRGGBB` (the `#` optional) to OOXML's ARGB, or undefined for anything else. */
const toArgb = (color: string | undefined): string | undefined => {
  if (color == null || color === "") return undefined;
  const hex = String(color).trim().replace(/^#/, "");
  if (/^[0-9a-f]{6}$/i.test(hex)) return `FF${hex.toUpperCase()}`;
  if (/^[0-9a-f]{3}$/i.test(hex)) return `FF${hex.split("").map(c => c + c).join("").toUpperCase()}`;
  warnBadColor(color);
  return undefined;
};

const warnedColors = new Set<string>();
const warnBadColor = (color: string): void => {
  if (warnedColors.has(color)) return;
  warnedColors.add(color);
  console.warn(`Excel export: "${color}" is not a hex colour (#RGB or #RRGGBB); ignoring it.`);
};

const BORDER_LINE_STYLES = new Set(["thin", "medium", "thick", "dashed", "dotted", "double", "hair"]);

const toBorderEdge = (edge: ExcelBorderEdge | undefined): BorderEdge | undefined => {
  if (!edge) return undefined;
  const style = edge.style ?? "thin";
  if (!BORDER_LINE_STYLES.has(style)) return undefined;
  return { style, color: toArgb(edge.color) };
};

const BORDER_SIDES = ["top", "right", "bottom", "left"] as const;

const toBorders = (border: ExcelExportCellStyle["border"]): Borders | undefined => {
  if (!border) return undefined;
  const perSide = BORDER_SIDES.some(side => side in border);
  const out: Borders = {};
  for (const side of BORDER_SIDES) {
    const edge = toBorderEdge(perSide ? (border as Record<string, ExcelBorderEdge | undefined>)[side] : border as ExcelBorderEdge);
    if (edge) out[side] = edge;
  }
  return Object.keys(out).length ? out : undefined;
};

/** The public style shape as the writer's style: colours normalized, borders expanded. */
const toWriterStyle = (style: ExcelExportCellStyle): CellStyle => {
  const out: CellStyle = {};
  if (style.numFmt != null) out.numFmt = style.numFmt;
  if (style.bold != null) out.bold = style.bold;
  if (style.italic != null) out.italic = style.italic;
  if (style.underline != null) out.underline = style.underline;
  if (style.strikethrough != null) out.strikethrough = style.strikethrough;
  if (style.fontSize != null) out.fontSize = style.fontSize;
  const fontColor = toArgb(style.fontColor);
  if (fontColor) out.fontColor = fontColor;
  const fillColor = toArgb(style.fillColor);
  if (fillColor) out.fillColor = fillColor;
  const borders = toBorders(style.border);
  if (borders) out.borders = borders;
  if (style.alignment) out.alignment = { ...style.alignment };
  return out;
};

/** Merge a public style over a writer style: fields override, borders and alignment per side/key. */
const mergeExcelCellStyle = (
  base: CellStyle | undefined,
  override: ExcelExportCellStyle | undefined,
): CellStyle | undefined => {
  if (!override) return base;
  const next = toWriterStyle(override);
  return {
    ...base,
    ...next,
    borders: next.borders || base?.borders ? { ...base?.borders, ...next.borders } : undefined,
    alignment: next.alignment || base?.alignment ? { ...base?.alignment, ...next.alignment } : undefined,
  };
};

/**
 * Excel's sheet-name rules: no `\ / ? * [ ] :`, no leading or trailing `'`, at most 31 characters,
 * not empty. Invalid characters become `_`; an empty result falls back to `fallback`.
 */
export const sanitizeSheetName = (name: string | undefined, fallback = "Export"): string => {
  const cleaned = String(name ?? "")
    .replace(/[\\/?*[\]:]/g, "_")
    .replace(/[\u0000-\u001f]/g, "")
    .trim()
    .replace(/^'+|'+$/g, "")
    .slice(0, 31)
    .replace(/'+$/g, "")
    .trim();
  return cleaned || fallback;
};

/**
 * Names a workbook's sheets apart: Excel compares names case-insensitively, so a later duplicate
 * gets ` (2)`, ` (3)`… (cut to fit 31 characters).
 */
export const uniqueSheetNames = (names: readonly string[]): string[] => {
  const used = new Set<string>();
  return names.map(name => {
    let candidate = name;
    for (let n = 2; used.has(candidate.toLowerCase()); n++) {
      const suffix = ` (${n})`;
      candidate = name.slice(0, 31 - suffix.length) + suffix;
    }
    used.add(candidate.toLowerCase());
    return candidate;
  });
};

/** The class-mapped style of one data cell, over its default (number-format) style. */
const classCellStyle = (
  config: ExportConfig,
  rowData: any,
  col: Column,
  rowIndex: number,
  rowType: ExcelExportRowType,
  base: CellStyle | undefined,
): CellStyle | undefined => {
  const styles = config.excelStyles;
  if (!styles || !config.cellClasses) return base;
  let style = base;
  for (const className of config.cellClasses(rowData, col, rowIndex, rowType)) {
    const entry = Object.prototype.hasOwnProperty.call(styles, className) ? styles[className] : undefined;
    if (entry) style = mergeExcelCellStyle(style, entry);
  }
  return style;
};

/** Build a typed sheet cell, applying the public Excel-only override after grid value formatting. */
const exportDataCell = (
  rowData: any,
  col: Column,
  bundle: ValueBundle,
  defaultStyle: CellStyle | undefined,
  config: ExportConfig,
  rowIndex: number,
  rowType: ExcelExportRowType,
): SheetCell => {
  const override = config.processCellForExcel?.({
    value: bundle.raw,
    formattedValue: bundle.formatted,
    data: rowData,
    rowIndex,
    rowType,
    column: col,
  });
  const hasValueOverride = override != null
    && Object.prototype.hasOwnProperty.call(override, "value");
  const value = hasValueOverride ? override!.value : bundle.raw;
  const processedBundle = hasValueOverride
    ? { raw: value, formatted: value == null ? "" : String(value) }
    : bundle;
  const classStyle = classCellStyle(config, rowData, col, rowIndex, rowType, defaultStyle);
  return {
    value: toCellValue(processedBundle, col),
    style: mergeExcelCellStyle(classStyle, override?.style),
  };
};

/**
 * Build one leaf/data row's cells, honoring full-width rows and per-cell colSpan (both mirroring the
 * grid). Full-width → the row's text in column 0, empty elsewhere, merged across all columns. colSpan
 * → the spanning cell keeps its value, covered cells go empty, and a merge spans them. With neither
 * configured, every column emits its own value (the original behavior).
 */
const emitDataRowCells = (
  rowData: any,
  columns: Column[],
  bodyStyles: (CellStyle | undefined)[],
  config: ExportConfig,
  rowIndex: number,
  rowType: ExcelExportRowType = "body",
  valueOverride?: ExportValueOverride,
): BodyRowCells => {
  if (config.isFullWidthRow?.(rowData)) {
    const text = config.fullWidthText?.(rowData) ?? "";
    const cells = columns.map((_, colIdx) =>
      colIdx === 0
        ? exportDataCell(
            rowData,
            columns[0],
            { raw: text, formatted: text },
            bodyStyles[0],
            config,
            rowIndex,
            rowType,
          )
        : { value: { kind: "empty" } as CellValue },
    );
    return {
      cells,
      spanMerges: columns.length > 1 ? [{ colStart: 0, span: columns.length }] : [],
      fullWidth: true,
    };
  }

  if (!config.getCellColSpan) {
    return {
      cells: columns.map((col, colIdx) => {
        const current = getValueBundle(rowData, col, config);
        const bundle = valueOverride?.(col, colIdx, current) ?? current;
        return exportDataCell(rowData, col, bundle, bodyStyles[colIdx], config, rowIndex, rowType);
      }),
      spanMerges: [],
      fullWidth: false,
    };
  }

  const spans = resolveRowSpans(rowData, columns, config.getCellColSpan, rowIndex);
  const cells: SheetCell[] = [];
  const spanMerges: Array<{ colStart: number; span: number }> = [];
  for (let colIdx = 0; colIdx < columns.length; colIdx++) {
    const span = spans[colIdx];
    if (span === 0) {
      cells.push({ value: { kind: "empty" } as CellValue }); // covered by an earlier span
      continue;
    }
    const col = columns[colIdx];
    const current = getValueBundle(rowData, col, config);
    const bundle = valueOverride?.(col, colIdx, current) ?? current;
    cells.push(exportDataCell(rowData, col, bundle, bodyStyles[colIdx], config, rowIndex, rowType));
    if (span > 1) spanMerges.push({ colStart: colIdx, span });
  }
  return { cells, spanMerges, fullWidth: false };
};

// Translate a row's column-local span merges to absolute 1-based MergeRanges on a single sheet row.
const spanMergesToRanges = (
  spanMerges: Array<{ colStart: number; span: number }>,
  sheetRow1Based: number,
): MergeRange[] =>
  spanMerges.map(m => ({
    fromRow: sheetRow1Based,
    toRow: sheetRow1Based,
    fromCol: m.colStart + 1,
    toCol: m.colStart + m.span,
  }));

// Text that can never be read as a formula: a plain decimal number. Free text the app supplies
// (a processor's result, prepended/appended rows) is exempt from the guard only in this form, so
// `-5` stays a number while `-5+A1` is neutralized.
const PLAIN_NUMBER = /^[+-]?(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?$/;

// CSV formula-injection guard (OWASP "CSV Injection"): a spreadsheet opening the file evaluates a
// text cell that starts with one of these as a formula. Prefixing a single quote makes it literal
// text. Numbers are exempt (see `isNumericCSVCell`), so `-5` stays a number.
const FORMULA_TRIGGER = /^[=+\-@\t\r]/;

const neutralizeFormula = (text: string): string => (FORMULA_TRIGGER.test(text) ? `'${text}` : text);

// A cell written as a number rather than text: a numeric raw value, or a numeric-coercible raw in a
// number/currency column (the same cells the Excel export writes as numeric cells).
const isNumericCSVCell = (raw: any, col: Column): boolean => {
  if (typeof raw === "number" || typeof raw === "bigint") return true;
  if (col.type !== ColumnType.NUMBER && col.type !== ColumnType.CURRENCY) return false;
  return typeof raw === "string" && raw.trim() !== "" && Number.isFinite(Number(raw));
};

/**
 * The field writer for one CSV export, closed over its separator and quoting choice. A field is
 * quoted when it contains a quote, a line break or the separator — whatever the separator is — so
 * a `;` export quotes `a;b` exactly as the default quotes `a,b`.
 */
const csvFieldWriter = (separator: string, suppressQuotes: boolean) => {
  const escape = (value: string): string => {
    if (suppressQuotes) return value;
    const needsQuote = /["\n\r]/.test(value) || value.includes(separator);
    return needsQuote ? `"${value.replace(/"/g, '""')}"` : value;
  };
  return {
    /** A numeric cell: quoted if needed, never formula-guarded. */
    number: escape,
    /** A text cell (header, group label, string value): formula-guarded, then quoted. */
    text: (text: string): string => escape(neutralizeFormula(text)),
    /** App-supplied text: guarded unless it is a plain number, then quoted. */
    free: (text: string): string => escape(PLAIN_NUMBER.test(text) ? text : neutralizeFormula(text)),
  };
};

/**
 * Header rows for CSV: the same matrix the default layout writes (a label at its first column,
 * blanks under the span), run through `processHeaderForCsv` with the column (or column group) each
 * label belongs to.
 */
const buildCsvHeaderMatrix = (
  layout: HeaderLayout,
  columnCount: number,
  processHeader: CsvExportHeaderProcessor | undefined,
): string[][] => {
  const matrix = buildHeaderMatrix(layout, columnCount);
  if (!processHeader) return matrix;
  layout.cells.forEach((rowCells, rowIdx) => {
    rowCells.forEach(cell => {
      const column = layout.paths[cell.colStart]?.[rowIdx];
      if (!column) return;
      const label = cell.label ?? "";
      const out = processHeader({ column, label });
      if (typeof out === "string") matrix[rowIdx][cell.colStart] = out;
    });
  });
  return matrix;
};

/** Build the CSV text for a config, without downloading. Returns "" when there are no columns. */
export const buildCSV = (config: ExportConfig): string => {
  const columns = resolveColumns(config);
  const rows = resolveRows(config, columns.length);
  const includeHeaders = config.includeHeaders !== false;
  const separator = config.columnSeparator || ",";
  const lineEnding = config.lineEnding === "\r\n" ? "\r\n" : "\n";
  const field = csvFieldWriter(separator, config.suppressQuotes === true);
  const processCell = config.processCellForCsv;

  // Each entry is one finished line; prepended/appended strings are lines as given.
  const lines: string[] = [];
  const pushRow = (cells: string[]) => lines.push(cells.join(separator));
  const pushExtra = (content: CsvExtraContent | undefined) => {
    if (typeof content === "string") {
      if (content !== "") lines.push(content);
    } else if (Array.isArray(content)) {
      for (const row of content) pushRow((row ?? []).map(cell => field.free(String(cell ?? ""))));
    }
  };

  pushExtra(config.prependContent);

  if (includeHeaders) {
    const headerLayout = buildHeaderLayout(columns, config.columnTree);
    // Header labels can be data-derived (pivot keys), so they get the same quoting + formula guard.
    buildCsvHeaderMatrix(headerLayout, columns.length, config.processHeaderForCsv)
      .forEach(r => pushRow(r.map(field.text)));
  }

  // One data cell: the grid's text, or the processor's replacement (guarded unless numeric).
  const dataCell = (
    row: any,
    col: Column,
    bundle: ValueBundle,
    numeric: boolean,
    rowIndex: number,
    rowType: CsvExportRowType,
  ): string => {
    const text = bundle.formatted ?? "";
    if (processCell) {
      const out = processCell({
        value: bundle.raw,
        formattedValue: text,
        data: row,
        rowIndex,
        rowType,
        column: col,
      });
      if (typeof out === "string") return field.free(out);
    }
    return numeric ? field.number(text) : field.text(text);
  };

  const emitRow = (rowType: CsvExportRowType) => (row: any, rowIndex: number) => {
    if (row instanceof PinnedGroupRow) {
      const values = pinnedGroupValues(config, row.node, columns);
      const fullWidth = config.isFullWidthRow?.(row.node) ?? false;
      pushRow(columns.map((col, colIdx) => {
        if (fullWidth && colIdx > 0) return "";
        const text = fullWidth ? config.fullWidthText?.(row.node) ?? values[colIdx].formatted : values[colIdx].formatted;
        return isNumericCSVCell(values[colIdx].value, col) && !fullWidth ? field.number(text) : field.text(text);
      }));
      return;
    }
    // CSV has no merged-cell concept, so mirror the grid's *visible* content: a full-width row puts
    // its text in the first column and blanks the rest; a colSpan puts the value in the spanning
    // column and blanks the columns it covers.
    if (config.isFullWidthRow?.(row)) {
      const text = config.fullWidthText?.(row) ?? "";
      pushRow(columns.map((col, colIdx) =>
        colIdx === 0
          ? dataCell(row, col, { raw: text, formatted: text }, false, rowIndex, rowType)
          : ""));
      return;
    }

    const spans = config.getCellColSpan
      ? resolveRowSpans(row, columns, config.getCellColSpan, rowIndex)
      : null;
    pushRow(columns.map((col, colIdx) => {
      if (spans && spans[colIdx] === 0) return ""; // covered by an earlier span
      const bundle = getValueBundle(row, col, config);
      return dataCell(row, col, bundle, isNumericCSVCell(bundle.raw, col), rowIndex, rowType);
    }));
  };

  // Pinned band rows frame the body, mirroring the on-screen top band → body → bottom band order.
  // `rowIndex` restarts per segment, as it does for the Excel processor.
  (config.pinnedTopRows ?? []).forEach(emitRow("pinnedTop"));
  rows.forEach(emitRow("body"));
  (config.pinnedBottomRows ?? []).forEach(emitRow("pinnedBottom"));

  pushExtra(config.appendContent);

  // The mark is part of the text, so getDataAsCsv and the download hold the same characters.
  return (config.includeBom ? "\uFEFF" : "") + lines.join(lineEnding);
};

export const exportCSV = (config: ExportConfig, fileName = "grid-export.csv") => {
  const csvText = buildCSV(config);
  const blob = new Blob([csvText], { type: "text/csv;charset=utf-8;" });
  triggerDownload(blob, ensureExtension(fileName, "csv"));
};

/**
 * Map a grid value bundle to a typed sheet cell value. Mirrors the previous exceljs mapping: numeric
 * and date columns are written as real numbers/dates (so Excel can format/aggregate them), with the
 * formatted string as a fallback when the raw value isn't coercible.
 */
/**
 * A group row pinned to a band (a runtime-pinned group row and the ancestors pinned with it). A
 * pinned band entry is normally a data object; a group row has none, so the renderer wraps its
 * node in this marker and the exporters write it as the band shows it: the label in the label
 * column, each other cell the group cell value (its aggregate, or a `groupValueGetter`'s value).
 */
export class PinnedGroupRow {
  constructor(readonly node: IRowNode) {}
}

/** The cells of a pinned group row: per column, the group cell value the band shows there. */
const pinnedGroupValues = (config: ExportConfig, node: IRowNode, columns: Column[]): GroupCellValue[] => {
  const label = groupLabelFor(config, node);
  const values: GroupCellValue[] = config.groupCellValue
    ? columns.map(col => config.groupCellValue!(col, node))
    : columns.map(() => ({ value: undefined, formatted: "" }));
  // The label's own column may not be exported (a grouped CSV has no group column): the label
  // then goes in the first column, where a full-width group row puts it too.
  if (columns.length > 0 && !values.some(v => v.formatted === label) && values[0].formatted === "") {
    values[0] = { value: label, formatted: label };
  }
  return values;
};

const toCellValue = (bundle: ValueBundle, col: Column): CellValue => {
  const { raw, formatted } = bundle;
  if (raw == null) return { kind: "empty" };

  switch (col.type) {
    case ColumnType.NUMBER:
    case ColumnType.CURRENCY: {
      const num = typeof raw === "number" ? raw : Number(raw);
      if (!Number.isNaN(num)) return { kind: "number", value: num };
      return { kind: "string", value: formatted ?? String(raw) };
    }
    case ColumnType.DATE: {
      // Read text the way CSV and the cell do (date-only text is a LOCAL date), so the serial —
      // built from local components — lands on the displayed day.
      const date = toExportDate(raw);
      if (date) return { kind: "date", value: date };
      return { kind: "string", value: formatted ?? String(raw) };
    }
    case ColumnType.BOOLEAN:
      return { kind: "boolean", value: Boolean(raw) };
    default:
      return { kind: "string", value: formatted ?? String(raw) };
  }
};

/** Body-cell style for a column: just its number format (dates always get a format). */
const bodyCellStyle = (col: Column): CellStyle | undefined => {
  const fmt = resolveNumberFormat(col);
  if (fmt) return { numFmt: fmt };
  return undefined;
};

/** Excel character-unit width from the grid's pixel width (roughly 7px per character). */
const toExcelWidth = (col: Column, config: ExportConfig): number => {
  const widthInfo = config.columnWidths?.get(col.instanceID);
  const rawWidth = widthInfo?.width ?? col.width;
  if (rawWidth) return Math.max(10, Math.floor(rawWidth / 7));
  return Math.max(10, Math.min(40, Math.ceil((col.label?.length ?? col.key.length ?? 6) + 6)));
};

/**
 * Excel function name for an aggregate op that maps cleanly to a plain formula over a numeric range,
 * or null when it can't (text MIN/MAX, distinct count) and we must fall back to a static value.
 */
const excelAggregateFn = (op: AggregateKind, isNumeric: boolean): string | null => {
  switch (op) {
    case AggregateType.SUM:
      return "SUM";
    case AggregateType.AVG:
      return "AVERAGE";
    case AggregateType.MEDIAN:
      return "MEDIAN";
    case AggregateType.MIN:
      return isNumeric ? "MIN" : null; // text MIN uses the grid's collator, not Excel's
    case AggregateType.MAX:
      return isNumeric ? "MAX" : null;
    case AggregateType.COUNT:
      return "COUNTA"; // counts non-blank cells, matching the grid's `count` aggregate (blanks are ignored)
    case AggregateType.DISTINCT_COUNT:
      return null; // no single portable Excel function
    // FIRST / LAST (the grid's display order is not the sheet's formula semantics) and custom
    // functions (no Excel equivalent) fall through to a static value.
    default:
      return null;
  }
};

/**
 * SUBTOTAL function code (1-11 range) for an aggregate op, or null when unavailable. Codes 1-11
 * ignore *nested* SUBTOTAL cells (so group subtotals never double-count into a parent/grand total)
 * while still *including* hidden rows (so collapsing a group leaves the totals unchanged). MEDIAN
 * and distinct-count have no SUBTOTAL equivalent.
 */
const subtotalCode = (op: AggregateKind, isNumeric: boolean): number | null => {
  switch (op) {
    case AggregateType.AVG:
      return 1;
    case AggregateType.COUNT:
      return 3; // COUNTA
    case AggregateType.MAX:
      return isNumeric ? 4 : null;
    case AggregateType.MIN:
      return isNumeric ? 5 : null;
    case AggregateType.SUM:
      return 9;
    default:
      return null; // MEDIAN, DISTINCT_COUNT
  }
};

/**
 * Build one aggregate cell: a live formula over [rangeStart, rangeEnd] when the op maps to an Excel
 * function, else a static value. `useSubtotal` selects SUBTOTAL(code,…) (for grouped exports, where
 * subtotal/grand rows must not double-count) over the plain function form. `computed` is the grid's
 * own value, used as the formula's cached result or the static fallback.
 */
const aggregateCell = (
  col: Column,
  colIdx: number,
  op: AggregateKind,
  computed: any,
  rangeStart: number,
  rangeEnd: number,
  useSubtotal: boolean,
): SheetCell => {
  const isNumeric = col.isComputableType();
  const style: CellStyle = { bold: true, numFmt: resolveNumberFormat(col) };
  const colLetter = columnName(colIdx + 1);
  const range = `${colLetter}${rangeStart}:${colLetter}${rangeEnd}`;
  const cachedIsText = typeof computed !== "number";

  if (useSubtotal) {
    const code = subtotalCode(op, isNumeric);
    if (code != null) {
      return {
        value: { kind: "formula", formula: `SUBTOTAL(${code},${range})`, cached: computed, cachedIsText },
        style,
      };
    }
  } else {
    const fn = excelAggregateFn(op, isNumeric);
    if (fn) {
      return {
        value: { kind: "formula", formula: `${fn}(${range})`, cached: computed, cachedIsText },
        style,
      };
    }
  }

  // Static fallback: write the grid's computed value directly.
  return staticAggregateCell(col, computed);
};

/** An aggregate cell holding a value as is — the grid's number, with no formula behind it. */
const staticAggregateCell = (col: Column, value: any): SheetCell => {
  if (typeof value === "number") {
    return { value: { kind: "number", value }, style: { bold: true, numFmt: resolveNumberFormat(col) } };
  }
  return { value: { kind: "string", value: String(value ?? "") }, style: { bold: true } };
};

/**
 * Build the grand-total aggregate footer row. Uses SUBTOTAL when the body is grouped (so it ignores
 * the per-group subtotal rows) and plain functions otherwise. Returns null when there's nothing to
 * aggregate. `dataStartRow`/`dataEndRow` bound the full body block (1-based sheet rows).
 * `displayed` (server-side exports) writes the grid footer's own numbers as static cells instead.
 */
const buildAggregateFooter = (
  columns: Column[],
  rows: any[],
  aggregates: AggregateModel[],
  dataStartRow: number,
  dataEndRow: number,
  useSubtotal: boolean,
  displayed?: ReadonlyMap<string, any>,
  aggFuncs?: AggregateRegistry,
): SheetCell[] | null => {
  if (!aggregates || aggregates.length === 0) return null;
  const opByCol = new Map(aggregates.map(a => [a.key, a.type]));

  if (displayed) {
    const cells = columns.map(col =>
      opByCol.has(col.instanceID) && displayed.get(col.instanceID) != null
        ? staticAggregateCell(col, displayed.get(col.instanceID))
        : { value: { kind: "empty" } as CellValue });
    // Nothing displayed yet (the server has not answered, or the page holds no rows): no footer.
    return cells.some(cell => cell.value.kind !== "empty") ? cells : null;
  }

  if (rows.length === 0) return null;
  const calculator = new AggregateCalculator(aggFuncs ?? {});

  return columns.map((col, colIdx) => {
    const op = opByCol.get(col.instanceID);
    if (op == null) return { value: { kind: "empty" } as CellValue };
    const computed = calculator.calculateAggregate(col, op, rows);
    return aggregateCell(col, colIdx, op, computed, dataStartRow, dataEndRow, useSubtotal);
  });
};

/** Collect a group node's leaf-descendant data rows in display order. */
const collectGroupLeaves = (node: IRowNode): any[] => {
  const out: any[] = [];
  const walk = (n: IRowNode) => {
    for (const child of n.children ?? []) {
      if (child.isGroup) walk(child);
      else out.push(child.data);
    }
  };
  walk(node);
  return out;
};

interface GroupedBody {
  rows: SheetCell[][];
  rowMeta: RowMeta[];
  /** All leaf data rows in display order (for the grand-total footer range). */
  leafRows: any[];
  /** Absolute (1-based) cell merges from leaf-row colSpan (empty when no colSpan configured). */
  merges: MergeRange[];
}

/**
 * Emit the body for a grouped export: a group-header row per group (carrying SUBTOTAL formulas for
 * aggregated columns over that group's contiguous leaf range), followed by its children — nested
 * groups recurse, leaf rows render as data. Rows carry outline levels; collapsed groups hide their
 * descendants. The grid renders headers ABOVE their rows (summary-above), so a group's SUBTOTAL
 * range points at the rows emitted *after* its header.
 *
 * Group headings are placed to mirror `groupDisplayType`, matching the on-screen layout:
 *  - "singleColumn": every level's label goes in column 0 (the exported auto-group column), indented.
 *  - "multipleColumns": a group at level L labels the column tagged `groupLevel === L`.
 *  - "groupRows": the label goes in column 0 (the first exported column).
 */
const buildGroupedBody = (
  groupRoots: IRowNode[],
  columns: Column[],
  bodyStyles: (CellStyle | undefined)[],
  aggregates: AggregateModel[] | undefined,
  firstSheetRow: number, // 1-based sheet row where the body starts
  mode: GroupDisplayType,
  config: ExportConfig,
): GroupedBody => {
  const opByCol = new Map((aggregates ?? []).map(a => [a.key, a.type]));
  const calculator = new AggregateCalculator(config.aggFuncs ?? {});
  const rows: SheetCell[][] = [];
  const rowMeta: RowMeta[] = [];
  const merges: MergeRange[] = [];
  let leafIndex = 0;
  const leafRows: any[] = [];

  // Column index that hosts a group's label, by mode. multipleColumns maps level → its tagged
  // column; singleColumn/groupRows always use column 0.
  const levelColIdx = new Map<number, number>();
  if (mode === "multipleColumns") {
    columns.forEach((col, idx) => {
      if (col.groupLevel != null) levelColIdx.set(col.groupLevel, idx);
    });
  }
  const labelColIdxFor = (level: number): number =>
    mode === "multipleColumns" ? (levelColIdx.get(level) ?? 0) : 0;

  // Emit a leaf data row, honoring per-cell colSpan (full-width leaf rows can't occur — a full-width
  // node is a group row, handled by emitGroup). colSpan merges are stamped at the leaf's absolute
  // sheet row. Indent for singleColumn mode is carried by the auto-group column's own value.
  const emitLeaf = (data: any, level: number, outlineLevel: number, hidden: boolean) => {
    const built = emitDataRowCells(data, columns, bodyStyles, config, leafIndex++);
    rows.push(built.cells);
    // The row just pushed sits at firstSheetRow + rows.length - 1 (1-based).
    merges.push(...spanMergesToRanges(built.spanMerges, firstSheetRow + rows.length - 1));
    rowMeta.push({ outlineLevel, hidden });
    leafRows.push(data);
    void level;
  };

  // A group header's cells that hold neither the label nor a subtotal: a column with a
  // `groupValueGetter` writes the group cell value the grid shows there, typed as its leaf cells
  // are. Aggregated columns keep their subtotal (the rule's aggregate step wins on screen too).
  const writeGroupValueCells = (node: IRowNode, labelColIdx: number, headerCells: SheetCell[]) => {
    if (!config.groupCellValue) return;
    columns.forEach((col, colIdx) => {
      if (colIdx === labelColIdx || opByCol.has(col.instanceID) || !col.groupValueGetter) return;
      const { value, formatted } = config.groupCellValue!(col, node);
      if (formatted === "") return;
      headerCells[colIdx] = {
        value: toCellValue({ raw: value, formatted }, col),
        style: { bold: true, numFmt: resolveNumberFormat(col) },
      };
    });
  };

  // Recursively emit a group node and its subtree. `ancestorCollapsed` hides rows whose ancestor
  // group is collapsed. Returns after appending the header row and all descendants.
  const emitGroup = (node: IRowNode, outlineLevel: number, ancestorCollapsed: boolean) => {
    const groupLeaves = collectGroupLeaves(node);
    const labelColIdx = labelColIdxFor(node.level);

    // Header row: group label + per-group SUBTOTAL cells. Placeholder pushed now; subtotal ranges
    // reference the rows emitted below, so we finalize the header cells after recursing.
    const headerCells: SheetCell[] = columns.map(() => ({ value: { kind: "empty" } as CellValue }));
    rows.push(headerCells);
    const headerSheetRow = firstSheetRow + rows.length - 1; // 1-based sheet row of this header
    rowMeta.push({
      outlineLevel,
      hidden: ancestorCollapsed,
      // Mark the (summary-above) header collapsed so Excel draws the +/- in the collapsed state.
      collapsed: !node.isExpanded,
    });

    // "<value> (<count>)" in the mode's label column.
    // This walk holds the leaves it is about to write, so the count is known even when the node
    // does not carry one — except for a server-side group, whose leaves below are only the fetched
    // ones: it shows the server's count, or none.
    const label = groupLabelFor(config, node, config.serverSide ? node.childCount : node.childCount ?? groupLeaves.length);
    headerCells[labelColIdx] = { value: { kind: "string", value: label }, style: { bold: true } };

    // Children render at the next outline level; hidden if this group is collapsed (or an ancestor
    // was). Data rows sit one level deeper than their group header.
    const childrenCollapsed = ancestorCollapsed || !node.isExpanded;
    const firstChildRow = firstSheetRow + rows.length;
    for (const child of node.children ?? []) {
      if (child.isGroup) {
        emitGroup(child, outlineLevel + 1, childrenCollapsed);
      } else {
        emitLeaf(child.data, node.level + 1, outlineLevel + 1, childrenCollapsed);
      }
    }
    const lastChildRow = firstSheetRow + rows.length - 1;

    // In "groupRows" mode the on-screen group row is a single full-width cell (label only, no
    // per-column subtotals), so mirror that: merge the header across all columns and skip subtotals.
    if (mode === "groupRows") {
      if (columns.length > 1) {
        merges.push(...spanMergesToRanges([{ colStart: 0, span: columns.length }], headerSheetRow));
      }
      return;
    }

    // A server-side group's subtotals are the ones the server stamped on it (they cover rows that
    // were never fetched), written as static cells — a collapsed group still shows them on screen.
    if (config.serverSide) {
      columns.forEach((col, colIdx) => {
        if (colIdx === labelColIdx || !opByCol.has(col.instanceID)) return;
        const value = node.aggregateValues?.[col.instanceID];
        if (value != null) headerCells[colIdx] = staticAggregateCell(col, value);
      });
      writeGroupValueCells(node, labelColIdx, headerCells);
      return;
    }

    // singleColumn / multipleColumns: fill the header's aggregate cells with SUBTOTAL formulas over
    // the group's leaf range. Skip the label column so a group value never gets overwritten.
    if (lastChildRow >= firstChildRow) {
      columns.forEach((col, colIdx) => {
        if (colIdx === labelColIdx) return;
        const op = opByCol.get(col.instanceID);
        if (op == null) return;
        const computed = calculator.calculateAggregate(col, op, groupLeaves);
        headerCells[colIdx] = aggregateCell(col, colIdx, op, computed, firstChildRow, lastChildRow, true);
      });
    }
    writeGroupValueCells(node, labelColIdx, headerCells);
  };

  for (const root of groupRoots) emitGroup(root, 1, false);
  return { rows, rowMeta, leafRows, merges };
};

interface FlatLeafBody {
  rows: SheetCell[][];
  leafRows: any[];
  /** Absolute (1-based) cell merges from leaf-row colSpan (empty when no colSpan configured). */
  merges: MergeRange[];
}

/**
 * Emit a flat body for a grouped selection ("Export leaf rows"): every leaf under `groupRoots`, in
 * display order, with no group-header or subtotal rows. In singleColumn mode `columns[0]` is the
 * synthesized Group column — since there are no header rows to carry the grouping, each leaf's cell
 * there is filled with its full group path ("Analyst / Boston"). Other modes carry the grouping in
 * the real data columns already, so column 0 renders the leaf's own value. Per-cell colSpan is
 * honored (and merged) like the flat export; the singleColumn group column never spans.
 */
const buildFlatLeafBody = (
  groupRoots: IRowNode[],
  columns: Column[],
  bodyStyles: (CellStyle | undefined)[],
  mode: GroupDisplayType,
  hasGroupColumn: boolean,
  config: ExportConfig,
  firstSheetRow: number, // 1-based sheet row where the body starts
): FlatLeafBody => {
  const rows: SheetCell[][] = [];
  const leafRows: any[] = [];
  const merges: MergeRange[] = [];
  let leafIndex = 0;
  const groupPathCol0 = mode === "singleColumn" && hasGroupColumn;

  const walk = (node: IRowNode, path: string[]) => {
    for (const child of node.children ?? []) {
      if (child.isGroup) {
        walk(child, [...path, String(child.groupKey ?? "")]);
      } else {
        const data = child.data;
        const groupPath = path.join(" / ");
        // The synthesized Group column's path is the value the processor should observe, rather
        // than the empty value its internal column would resolve from the leaf data.
        const built = emitDataRowCells(
          data,
          columns,
          bodyStyles,
          config,
          leafIndex++,
          "body",
          (_col, colIdx) => groupPathCol0 && colIdx === 0
            ? { raw: groupPath, formatted: groupPath }
            : undefined,
        );
        rows.push(built.cells);
        merges.push(...spanMergesToRanges(built.spanMerges, firstSheetRow + rows.length - 1));
        leafRows.push(data);
      }
    }
  };

  for (const root of groupRoots) walk(root, [String(root.groupKey ?? "")]);
  return { rows, leafRows, merges };
};

/**
 * Tree-data export keeps real parents as ordinary data rows and emits only missing path ancestors
 * as bold synthetic headings. The generated tree column carries each node's label/path. A parent
 * (real or synthetic) that carries aggregates writes each aggregated column as a SUBTOTAL formula
 * over its descendant rows — nested parents' own SUBTOTAL cells are skipped by Excel, so a parent
 * totals its leaves just as the grid does — cached with the value recomputed over the exported
 * leaves, or as a static value for a function Excel has no SUBTOTAL code for.
 */
const buildTreeDataBody = (
  roots: IRowNode[],
  columns: Column[],
  bodyStyles: (CellStyle | undefined)[],
  config: ExportConfig,
  firstSheetRow: number,
  flat: boolean,
): GroupedBody => {
  const rows: SheetCell[][] = [];
  const rowMeta: RowMeta[] = [];
  const leafRows: any[] = [];
  const merges: MergeRange[] = [];
  let dataIndex = 0;
  const treeColumnIndex = columns.findIndex(column => column.isTreeColumn());
  const opByCol = new Map((config.aggregates ?? []).map(a => [a.key, a.type]));
  const calculator = new AggregateCalculator(config.aggFuncs ?? {});
  // Exported leaves (rows with no children in the exported tree), in order; a parent's leaves are
  // the slice appended while its subtree is walked.
  const exportedLeaves: IRowNode[] = [];

  // Fill a parent's aggregated cells once its subtree is on the sheet.
  const writeParentAggregates = (
    node: IRowNode,
    cells: SheetCell[],
    firstChildRow: number,
    lastChildRow: number,
    leaves: IRowNode[],
  ) => {
    const values = node.aggregateValues;
    if (!values || lastChildRow < firstChildRow) return;
    columns.forEach((col, colIdx) => {
      if (colIdx === treeColumnIndex || !Object.prototype.hasOwnProperty.call(values, col.instanceID)) return;
      const op = opByCol.get(col.instanceID);
      const cell = op == null
        ? staticAggregateCell(col, values[col.instanceID])
        : aggregateCell(col, colIdx, op, calculator.calculateAggregate(col, op, leaves), firstChildRow, lastChildRow, true);
      // A real parent is a data row: its aggregate keeps the row's body styling, not heading bold.
      cells[colIdx] = node.isGroup
        ? cell
        : { ...cell, style: { ...bodyStyles[colIdx], numFmt: cell.style?.numFmt ?? bodyStyles[colIdx]?.numFmt } };
    });
  };

  const walk = (
    node: IRowNode,
    path: string[],
    ancestorCollapsed: boolean,
  ) => {
    const label = node.treeKey ?? node.groupKey ?? node.id;
    const nextPath = [...path, String(label)];
    let ownCells: SheetCell[] | undefined;

    if (node.isGroup) {
      if (!flat) {
        const cells: SheetCell[] = columns.map(() => ({
          value: { kind: "empty" } as CellValue,
        }));
        if (treeColumnIndex >= 0) {
          cells[treeColumnIndex] = {
            value: { kind: "string", value: String(label) },
            style: { bold: true },
          };
        }
        ownCells = cells;
        rows.push(cells);
        rowMeta.push({
          outlineLevel: node.level + 1,
          hidden: ancestorCollapsed,
          collapsed: !node.isExpanded,
        });
      }
    } else {
      const treeValue = flat ? nextPath.join(" / ") : String(label);
      const built = emitDataRowCells(
        node.data,
        columns,
        bodyStyles,
        config,
        dataIndex++,
        "body",
        (_col, colIdx) => colIdx === treeColumnIndex
          ? { raw: treeValue, formatted: treeValue }
          : undefined,
      );
      ownCells = built.cells;
      rows.push(built.cells);
      merges.push(...spanMergesToRanges(built.spanMerges, firstSheetRow + rows.length - 1));
      rowMeta.push(flat ? {} : {
        outlineLevel: node.level + 1,
        hidden: ancestorCollapsed,
        collapsed: node.children?.length ? !node.isExpanded : undefined,
      });
      leafRows.push(node.data);
    }

    const children = node.children ?? [];
    if (children.length === 0) {
      if (!node.isGroup) exportedLeaves.push(node);
      return;
    }
    const firstChildRow = firstSheetRow + rows.length;
    const leafStart = exportedLeaves.length;
    const childrenHidden = ancestorCollapsed || (!flat && !node.isExpanded);
    for (const child of children) walk(child, nextPath, flat ? false : childrenHidden);
    if (ownCells) {
      const lastChildRow = firstSheetRow + rows.length - 1;
      writeParentAggregates(node, ownCells, firstChildRow, lastChildRow, exportedLeaves.slice(leafStart));
    }
  };

  for (const root of roots) walk(root, [], false);
  return { rows, rowMeta, leafRows, merges };
};

/** One band row's cells: a data row, or a pinned group row written as the band shows it. */
const emitPinnedRowCells = (
  row: any,
  columns: Column[],
  bodyStyles: (CellStyle | undefined)[],
  config: ExportConfig,
  rowIndex: number,
  rowType: ExcelExportRowType,
): BodyRowCells => {
  if (!(row instanceof PinnedGroupRow)) {
    return emitDataRowCells(row, columns, bodyStyles, config, rowIndex, rowType);
  }
  const node = row.node;
  if (config.isFullWidthRow?.(node)) {
    const text = config.fullWidthText?.(node) ?? groupLabelFor(config, node);
    return {
      cells: columns.map((_, idx) => idx === 0
        ? { value: { kind: "string", value: text } as CellValue, style: { bold: true } }
        : { value: { kind: "empty" } as CellValue }),
      spanMerges: columns.length > 1 ? [{ colStart: 0, span: columns.length }] : [],
      fullWidth: true,
    };
  }
  const values = pinnedGroupValues(config, node, columns);
  return {
    cells: columns.map((col, idx) => {
      const { value, formatted } = values[idx];
      if (formatted === "" && (value == null || value === "")) return { value: { kind: "empty" } as CellValue };
      return { value: toCellValue({ raw: value, formatted }, col), style: { bold: true, numFmt: resolveNumberFormat(col) } };
    }),
    spanMerges: [],
    fullWidth: false,
  };
};

const DEFAULT_HEADER_STYLE: CellStyle = {
  bold: true,
  alignment: { horizontal: "center", vertical: "middle", wrapText: true },
};

/** Build one worksheet for a config: everything but the workbook around it. */
const buildSheetModel = (config: ExportConfig): SheetModel => {
  const grouped = !!config.groupRoots && config.groupRoots.length > 0;
  const mode: GroupDisplayType = config.groupDisplayType ?? "singleColumn";
  const groupMode = config.groupMode ?? "tree";

    // `resolveColumns` already applies any `columnIds` filter (used to honor a cell range's column
    // span in a grouped export — the exportRenderer maps the range to the covered columns' ids).
    let columns = resolveColumns(config);
    // In singleColumn mode the group heading lives in a dedicated column the grid hides from the
    // exportable set — prepend it so the export mirrors the on-screen layout.
    const hierarchyColumnAlreadyIncluded = !!config.autoGroupColumn
      && columns.some(column => column.instanceID === config.autoGroupColumn!.instanceID);
    const hasGroupColumn = grouped
      && (mode === "singleColumn" || !!config.treeData)
      && !!config.autoGroupColumn;
    if (hasGroupColumn && !hierarchyColumnAlreadyIncluded) {
      columns = [config.autoGroupColumn!, ...columns];
    }

    const rows = resolveRows(config, columns.length);
    const includeHeaders = config.includeHeaders !== false;
    const headerLayout = includeHeaders
      ? buildHeaderLayout(columns, config.columnTree)
      : { cells: [], depth: 0, paths: [] };
    const headerOffset = includeHeaders ? headerLayout.depth : 0;

    const sheetRows: SheetCell[][] = [];
    const merges: MergeRange[] = [];

    // Header rows (with hierarchical merges).
    if (includeHeaders && headerLayout.depth > 0) {
      for (let level = 0; level < headerLayout.depth; level++) {
        sheetRows.push(Array.from({ length: columns.length }, () => ({ value: { kind: "empty" } as CellValue })));
      }
      const headerStyle = mergeExcelCellStyle(DEFAULT_HEADER_STYLE, config.headerStyle)!;
      headerLayout.cells.forEach((rowCells, rowIdx) => {
        rowCells.forEach(cell => {
          sheetRows[rowIdx][cell.colStart] = {
            value: { kind: "string", value: cell.label ?? "" },
            style: headerStyle,
          };
          if (cell.colEnd > cell.colStart || cell.rowSpan > 1) {
            merges.push({
              fromRow: rowIdx + 1,
              fromCol: cell.colStart + 1,
              toRow: rowIdx + cell.rowSpan,
              toCol: cell.colEnd + 1,
            });
          }
        });
      });
    }

    // Body rows. `rowMeta` carries outline levels only in the grouped case; undefined otherwise.
    const bodyStyles = columns.map(bodyCellStyle);

    // Pinned top rows sit directly under the header, inside the frozen pane, so they stay pinned
    // in the workbook exactly as they are in the grid.
    const pinnedTopRows = config.pinnedTopRows ?? [];
    const pinnedBottomRows = config.pinnedBottomRows ?? [];
    pinnedTopRows.forEach((row, rowIndex) => {
      const built = emitPinnedRowCells(row, columns, bodyStyles, config, rowIndex, "pinnedTop");
      sheetRows.push(built.cells);
      merges.push(...spanMergesToRanges(built.spanMerges, sheetRows.length));
    });

    const dataStartRow = headerOffset + pinnedTopRows.length + 1; // 1-based sheet row of the first body row
    let rowMeta: RowMeta[] | undefined;
    let footerRows: any[]; // leaf rows the grand-total footer aggregates over

    // A tree export emits group-header + subtotal rows and needs SUBTOTAL in the grand total (to skip
    // the nested subtotals); a flat leaf export has neither, so its grand total uses plain functions.
    const treeExport = grouped && groupMode === "tree";

    if (grouped && config.treeData) {
      rowMeta = sheetRows.map(() => ({}));
      const body = buildTreeDataBody(
        config.groupRoots!,
        columns,
        bodyStyles,
        config,
        dataStartRow,
        groupMode === "leaves",
      );
      sheetRows.push(...body.rows);
      rowMeta.push(...body.rowMeta);
      merges.push(...body.merges);
      footerRows = body.leafRows;
    } else if (grouped && groupMode === "leaves") {
      const body = buildFlatLeafBody(config.groupRoots!, columns, bodyStyles, mode, hasGroupColumn, config, dataStartRow);
      sheetRows.push(...body.rows);
      merges.push(...body.merges);
      footerRows = body.leafRows;
    } else if (grouped) {
      // Header rows have no outline metadata; pad rowMeta so indices line up with sheetRows.
      rowMeta = sheetRows.map(() => ({}));
      const body = buildGroupedBody(
        config.groupRoots!,
        columns,
        bodyStyles,
        config.aggregates,
        dataStartRow,
        mode,
        config,
      );
      sheetRows.push(...body.rows);
      rowMeta.push(...body.rowMeta);
      merges.push(...body.merges);
      footerRows = body.leafRows;
    } else {
      rows.forEach((row, rowIndex) => {
        const built = emitDataRowCells(row, columns, bodyStyles, config, rowIndex);
        sheetRows.push(built.cells);
        // sheetRows.length is now the 1-based sheet row of the row just pushed.
        merges.push(...spanMergesToRanges(built.spanMerges, sheetRows.length));
      });
      footerRows = rows;
    }

    // Grand-total footer (SUBTOTAL for a tree export so it ignores per-group subtotal rows; plain
    // functions otherwise). At this point sheetRows holds header + pinned top + body, so its length
    // is the 1-based row of the last body row. Captured BEFORE the pinned bottom rows are appended
    // so the footer's formula ranges aggregate body rows only.
    const dataEndRow = sheetRows.length;

    pinnedBottomRows.forEach((row, rowIndex) => {
      const built = emitPinnedRowCells(row, columns, bodyStyles, config, rowIndex, "pinnedBottom");
      sheetRows.push(built.cells);
      merges.push(...spanMergesToRanges(built.spanMerges, sheetRows.length));
      if (rowMeta) rowMeta.push({}); // pinned rows sit at the top outline level
    });
    // The filter covers the last header row through the last data row; the footer stays outside.
    const lastDataRow = sheetRows.length;
    const footer = config.aggregates
      ? buildAggregateFooter(
          columns,
          footerRows,
          config.aggregates,
          dataStartRow,
          dataEndRow,
          treeExport,
          config.serverSide?.aggregateValues ?? config.footerValues,
          config.aggFuncs,
        )
      : null;
    if (footer) {
      sheetRows.push(footer);
      if (rowMeta) rowMeta.push({}); // footer sits at the top outline level
    }

    const leftPinnedCount = columns.filter(col => col.pinned === "left").length;

    settleOpenDecimalFormats(sheetRows);

    const autoFilter = config.autoFilter && headerOffset > 0 && columns.length > 0
      ? { fromRow: headerOffset, fromCol: 1, toRow: Math.max(headerOffset, lastDataRow), toCol: columns.length }
      : undefined;

    return {
      name: sanitizeSheetName(config.sheetName),
      rows: sheetRows,
      rowMeta,
      columns: columns.map(col => ({ width: toExcelWidth(col, config) })),
      merges,
      frozen: {
        xSplit: leftPinnedCount || undefined,
        ySplit: (headerOffset + pinnedTopRows.length) || undefined,
      },
      autoFilter,
    };
};

/** Build the .xlsx bytes for a config, without downloading. */
export const buildXlsx = async (config: ExportConfig): Promise<Uint8Array> =>
  writeXlsx({ sheets: [buildSheetModel(config)] });

// The built sheet behind each handle `buildSheetData` gave out. A handle is opaque to callers, so
// the model never rides on it where it could be changed.
const sheetModels = new WeakMap<ExcelSheetData, SheetModel>();

/** Capture a config as one worksheet for {@link buildMultiSheetXlsx}. */
export const buildSheetData = (config: ExportConfig): ExcelSheetData => {
  const model = buildSheetModel(config);
  const handle: ExcelSheetData = Object.freeze({ kind: "excelSheet" as const, name: model.name });
  sheetModels.set(handle, model);
  return handle;
};

/** One workbook from captured sheets, in order; a duplicate name gets a ` (2)` suffix. */
export const buildMultiSheetXlsx = async (data: readonly ExcelSheetData[]): Promise<Uint8Array> => {
  const models = data.map(handle => {
    const model = sheetModels.get(handle);
    if (!model) throw new TypeError("Excel export: sheet data must come from getSheetDataForExcel.");
    return model;
  });
  const names = uniqueSheetNames(models.map(model => model.name));
  return writeXlsx({ sheets: models.map((model, i) => ({ ...model, name: names[i] })) });
};

/** Hand finished .xlsx bytes to the browser as a download. */
export const downloadXlsx = (bytes: Uint8Array, fileName = "grid-export.xlsx"): void => {
  // `bytes` is a freshly allocated, exact-size Uint8Array, so its buffer is a plain ArrayBuffer.
  const blob = new Blob([bytes.buffer as ArrayBuffer], {
    type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  });
  triggerDownload(blob, ensureExtension(fileName, "xlsx"));
};

/** Build and download. Rejects with the error when the workbook cannot be built. */
export const exportExcel = async (config: ExportConfig, fileName = "grid-export.xlsx"): Promise<void> => {
  downloadXlsx(await buildXlsx(config), fileName);
};
