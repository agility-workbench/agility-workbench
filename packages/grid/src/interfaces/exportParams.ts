/**
 * Export parameters shared by the CSV and Excel exporters (`api.exportDataAsCsv`,
 * `api.exportDataAsExcel`, `api.getDataAsCsv`, `api.getDataAsExcel`). Kept apart from the API
 * interface so the exporters' option surface can grow without touching it.
 */
import type { Column } from "../column/column";

export type ExportScope = "all" | "selection" | "selectedColumns";

/** The data-row segment currently being written to an Excel workbook. */
export type ExcelExportRowType = "body" | "pinnedTop" | "pinnedBottom";

/** A line style Excel can draw on a cell edge. */
export type ExcelBorderLineStyle =
  | "thin"
  | "medium"
  | "thick"
  | "dashed"
  | "dotted"
  | "double"
  | "hair";

/** One cell edge. `color` is a hex colour (`#RGB` or `#RRGGBB`); omitted, Excel draws it black. */
export interface ExcelBorderEdge {
  style?: ExcelBorderLineStyle;
  color?: string;
}

/**
 * A cell style for the built-in OOXML writer: number format, font, fill, borders and alignment.
 * Colours are hex strings (`#RGB` or `#RRGGBB`, the `#` optional); a colour Excel cannot read is
 * ignored with a console warning. Arbitrary browser CSS is outside this contract: the exporter
 * never reads computed styles, so a style reaches the workbook only through these fields.
 */
export interface ExcelExportCellStyle {
  /** Excel number-format code (for example `0.00%` or `yyyy-mm-dd`). */
  numFmt?: string;
  bold?: boolean;
  italic?: boolean;
  underline?: boolean;
  strikethrough?: boolean;
  /** Font colour. */
  fontColor?: string;
  /** Font size in points. Defaults to 11. */
  fontSize?: number;
  /** Solid background fill colour. */
  fillColor?: string;
  /**
   * Cell borders. One edge applies to all four sides; an object with `top` / `right` / `bottom` /
   * `left` sets each side on its own (an omitted side has no border).
   */
  border?: ExcelBorderEdge | {
    top?: ExcelBorderEdge;
    right?: ExcelBorderEdge;
    bottom?: ExcelBorderEdge;
    left?: ExcelBorderEdge;
  };
  alignment?: {
    horizontal?: "left" | "center" | "right";
    vertical?: "top" | "middle" | "bottom";
    wrapText?: boolean;
    /** Indent level (Excel indents by about three characters per level). */
    indent?: number;
  };
}

/**
 * Excel styles keyed by CSS class name, for {@link ExportParams.excelStyles}. A data cell takes
 * the style of every class the grid gives it on screen.
 */
export type ExcelStyleMap = Readonly<Record<string, ExcelExportCellStyle>>;

/** Context supplied for each real data cell written to an Excel workbook. `TData` is the row
 * type (default `any`). */
export interface ExcelExportCellParams<TData = any> {
  /** Raw value resolved from the column before export customization. */
  value: unknown;
  /** Value after the column's value formatter, before export customization. */
  formattedValue: string;
  /** The row's data object. */
  data: TData;
  /** Zero-based index within the row segment identified by `rowType`. */
  rowIndex: number;
  rowType: ExcelExportRowType;
  column: Column;
}

/** A cell override returned by {@link ExportParams.processCellForExcel}. */
export interface ExcelExportCellResult {
  /** Replacement exported value. Omit to keep the grid-resolved value; `null` clears the cell. */
  value?: unknown;
  /** Style properties merge over the grid's default number format for this column. */
  style?: ExcelExportCellStyle;
}

export type ExcelExportCellProcessor<TData = any> = (
  params: ExcelExportCellParams<TData>,
) => ExcelExportCellResult | undefined;

/** The data-row segment currently being written to a CSV file (the same segments as Excel). */
export type CsvExportRowType = ExcelExportRowType;

/**
 * Context supplied for each real data cell written to a CSV file: the same shape the Excel
 * processor receives, so one helper can serve both formats.
 */
export type CsvExportCellParams<TData = any> = ExcelExportCellParams<TData>;

/**
 * Replaces a CSV data cell's text. Return the text to write, or `undefined` to keep the grid's
 * formatted text. See {@link ExportParams.processCellForCsv}.
 */
export type CsvExportCellProcessor<TData = any> = (params: CsvExportCellParams<TData>) => string | undefined;

/** Context supplied for each header label written to a CSV file. */
export interface CsvExportHeaderParams {
  /** The column the label belongs to: a leaf column, or a column group on a group header row. */
  column: Column;
  /** The label the grid would write (the column's `label`, else its `key`). */
  label: string;
}

/**
 * Replaces a CSV header label. Return the text to write, or `undefined` to keep the grid's label.
 * See {@link ExportParams.processHeaderForCsv}.
 */
export type CsvExportHeaderProcessor = (params: CsvExportHeaderParams) => string | undefined;

/**
 * Free-form CSV lines written before or after the grid's rows. A string is written verbatim as its
 * own line(s); a 2-D array is written as CSV rows (one inner array per row) with the export's
 * separator, quoting and formula guard. See {@link ExportParams.prependContent}.
 */
export type CsvExtraContent = string | string[][];

/** Options for a programmatic CSV/Excel export (all optional). */
export interface ExportParams<TData = any> {
  /** "all" (default) exports the full view; "selection" a cell range; "selectedColumns" the picked columns. */
  scope?: ExportScope;
  /** Output filename. Auto-derived (e.g. "grid-all.xlsx") when omitted; the extension is enforced. */
  fileName?: string;
  /**
   * Restrict the export to these column instanceIDs / colIds / keys. A hidden column named here is
   * exported too, at its place in the column order (see {@link allColumns}).
   */
  columnIds?: string[];
  /** Include the (hierarchical) header rows. Defaults to true. */
  includeHeaders?: boolean;
  /** For a row-grouped grid: "tree" (group headers + subtotals, default) or "leaves" (flat rows). */
  groupMode?: "tree" | "leaves";
  /**
   * Customize real data cells in Excel exports without changing grid data: a replacement value
   * and an {@link ExcelExportCellStyle} (number format, font, fill, borders, alignment) merged over
   * the cell's style. Applies to body and pinned rows; synthetic group headers/subtotals and CSV
   * output are unchanged.
   */
  processCellForExcel?: ExcelExportCellProcessor<TData>;
  /**
   * Excel only. Worksheet name. Defaults to `"Export"`. Excel's rules are applied: the characters
   * `\ / ? * [ ] :` become `_`, a leading or trailing `'` is dropped, the name is cut to 31
   * characters, and an empty result falls back to the default.
   */
  sheetName?: string;
  /**
   * Excel only. Styles for data cells by CSS class name: a body or pinned cell takes the style of
   * every class the grid gives it on screen, namely the row's classes (`getRowClass`, the row
   * presentation's `rowClass`), then the cell's (the row presentation's `cellClass`, then the
   * column's `cellClass`), each later class merging over the earlier ones.
   * {@link processCellForExcel}'s style merges over the result. Group header, subtotal and footer
   * rows are not styled by class.
   */
  excelStyles?: ExcelStyleMap;
  /**
   * Excel only. Merges over the header rows' default style (bold, centered, wrapped), so
   * `{ fillColor: "#1F4E78", fontColor: "#FFFFFF" }` gives the header a dark band.
   */
  headerStyle?: ExcelExportCellStyle;
  /**
   * Excel only. Put Excel's filter drop-downs on the last header row, over every exported column
   * and the body rows (not the aggregate footer). Needs `includeHeaders`. Defaults to `false`.
   */
  autoFilter?: boolean;
  /**
   * Export every exportable column, hidden ones included, in column order. Defaults to `false`:
   * the export holds the displayed columns. Naming a hidden column in {@link columnIds} exports it
   * as well, without this flag. A cell-range selection always exports the range's own columns.
   */
  allColumns?: boolean;
  /**
   * CSV only (Excel ignores it). The text placed between fields. Defaults to `","`; `"\t"` (tab
   * separated values) and `";"` (what Excel expects in locales whose decimal mark is a comma) are
   * the usual alternatives. A field that contains the separator is quoted, as a comma is by
   * default. An empty string falls back to `","`.
   */
  columnSeparator?: string;
  /**
   * CSV only (Excel ignores it). The text placed between rows. Defaults to `"\n"`, the grid's
   * historical output; RFC 4180 specifies `"\r\n"`, which some strict consumers require. Line
   * breaks inside a quoted field are written as they are in the data.
   */
  lineEnding?: "\n" | "\r\n";
  /**
   * CSV only (Excel ignores it). Start the file with a UTF-8 byte order mark (`U+FEFF`). Excel
   * reads a CSV without one in the system's legacy code page, which garbles non-ASCII text; with
   * it, Excel reads UTF-8. Defaults to `false`. `getDataAsCsv` returns the same text the download
   * holds, mark included.
   */
  includeBom?: boolean;
  /**
   * CSV only (Excel ignores it). Write fields without quoting, even when they contain the
   * separator, a quote or a line break; the caller then guarantees no field does. Defaults to
   * `false`. The formula guard still applies.
   */
  suppressQuotes?: boolean;
  /**
   * CSV only (Excel uses {@link processCellForExcel}). Replace a data cell's text without changing
   * grid data: return the text to write, or `undefined` to keep the grid's formatted text. Called
   * for body and pinned rows (`rowType` says which); header rows go to
   * {@link processHeaderForCsv}, and the prepended/appended content is written as given. The
   * result is quoted as needed and formula-guarded (a leading `=`, `+`, `-`, `@`, tab or CR gets a
   * `'` prefix) unless it is a plain number such as `-5` or `1.5e3`.
   */
  processCellForCsv?: CsvExportCellProcessor<TData>;
  /**
   * CSV only (Excel ignores it). Replace a header label: return the text to write, or `undefined`
   * to keep the grid's label. Called for every label on every header row, so on a grouped header
   * `column` is the column group for the group row's labels. The result is quoted and
   * formula-guarded like any header label.
   */
  processHeaderForCsv?: CsvExportHeaderProcessor;
  /**
   * CSV only (Excel ignores it). Content written before the header. A string is written verbatim
   * (no quoting, formula guard or line-ending conversion) as its own line(s); a 2-D array is
   * written as CSV rows with the export's separator, quoting and formula guard. The line ending
   * separates it from the grid's rows.
   */
  prependContent?: CsvExtraContent;
  /**
   * CSV only (Excel ignores it). Content written after the last row, in the same forms as
   * {@link prependContent}.
   */
  appendContent?: CsvExtraContent;
}

/**
 * One worksheet captured by {@link IGridAPI.getSheetDataForExcel}: the grid's view as it was when
 * captured, ready to be written alongside other sheets by
 * {@link IGridAPI.exportMultipleSheetsAsExcel}. Opaque: build it with the API, don't construct or
 * change it.
 */
export interface ExcelSheetData {
  readonly kind: "excelSheet";
  /** The sheet's name, as {@link ExportParams.sheetName} resolved it. */
  readonly name: string;
}

/** Options for {@link IGridAPI.exportMultipleSheetsAsExcel} / `getMultipleSheetsAsExcel`. */
export interface ExcelMultipleSheetsParams {
  /**
   * The sheets, in tab order, each from `getSheetDataForExcel` (of this grid or another). Two
   * sheets with the same name (Excel compares names case-insensitively) are told apart by a
   * ` (2)`, ` (3)`… suffix on the later ones.
   */
  data: readonly ExcelSheetData[];
  /** Output filename. Defaults to `"grid-export.xlsx"`; the extension is enforced. */
  fileName?: string;
}

/**
 * Live-reconfiguration hooks provided by the renderer once it is attached (it owns the toolbar,
 * quick filter, tooltip layer, column panel, footer, pinned bands, and theme variables). Internal
 * wiring for {@link IGridAPI.updateGridOptions}: hosts call `updateGridOptions`, not this.
 */
