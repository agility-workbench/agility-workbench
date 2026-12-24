/**
 * The Excel number format of a column's cells, derived from the same `formatterOptions` the cell is
 * displayed with, so a workbook shows what the grid shows while keeping raw numbers and dates.
 */
import type { Column } from "../column/column";
import {
  currencyFormatter,
  resolveFormatterOptions,
  resolveNumberFormatOptions,
  type FormatterOptions,
} from "../column/formatters";
import { parseDatePattern, type DateToken } from "../column/datePattern";
import { ColumnType } from "../interfaces/column";
import type { IRowNode } from "../interfaces/iRowNode";
import type { SheetCell } from "./xlsx/writeXlsx";

const DEFAULT_DATE_FORMAT = "yyyy-mm-dd";

const isDateLikeFormat = (fmt?: string): boolean => {
  if (!fmt) return false;
  return /[dmyhs]/i.test(fmt);
};

// Quote literal text for an Excel number format. A `"` cannot sit inside a quoted run, so it is
// written as an escaped `\"` between runs.
const quoteNumFmtText = (text: string): string =>
  text.split('"').map(part => (part ? `"${part}"` : "")).join('\\"');

const DIGIT_PARTS = new Set(["integer", "group", "decimal", "fraction"]);

/** The literal text around a number's digits. */
interface Affixes {
  before: string;
  after: string;
}

/**
 * What a column's built-in number formatter implies for its Excel number format: the text around
 * the digits, and the decimal range Intl allows.
 */
interface NumberFmtSpec extends Affixes {
  /** `#,##0` or `0`. */
  integer: string;
  minDecimals: number;
  maxDecimals: number;
  percent: boolean;
  /** A currency's negative numbers, written as their own red section with the locale's sign placement. */
  negative?: Affixes;
}

// Keyed by the options' content: a `formatterOptions` function returns a new object per row, and
// building an Intl.NumberFormat per cell would dominate a large export.
const numberFmtSpecCache = new Map<string, NumberFmtSpec | null>();

/**
 * The format spec a NUMBER or CURRENCY column's options imply. Null (Excel's General) when a
 * number column sets no number options or uses compact notation (Excel has no `1.2K` format), and
 * when Intl rejects the options (the cell then shows the raw value). A compact currency is written
 * in full, so it keeps its symbol.
 */
const numberFmtSpec = (type: ColumnType, opts: FormatterOptions): NumberFmtSpec | null => {
  const options = resolveNumberFormatOptions(type, opts);
  if (!options) return null;
  if (options.notation === "compact") {
    if (type !== ColumnType.CURRENCY) return null;
    delete options.notation;
  }
  const locale = opts.locale || "en-US";
  const key = `${locale}|${JSON.stringify(options)}`;
  let spec = numberFmtSpecCache.get(key);
  if (spec === undefined) numberFmtSpecCache.set(key, (spec = computeNumberFmtSpec(locale, options)));
  return spec;
};

const computeNumberFmtSpec = (locale: string, options: Intl.NumberFormatOptions): NumberFmtSpec | null => {
  let nf: Intl.NumberFormat;
  try {
    nf = new Intl.NumberFormat(locale, options);
  } catch {
    return null; // the formatter shows String(value) for options Intl refuses
  }
  // Read the digits Intl actually applies, so its defaults (0..3 decimals) count too.
  const resolved = nf.resolvedOptions();
  const minDecimals = resolved.minimumFractionDigits ?? 0;
  const spec: NumberFmtSpec = {
    before: "",
    after: "",
    // Excel codes are locale-neutral: `,` and `.` stand for the reader's own separators.
    integer: (resolved.useGrouping as unknown) === false ? "0" : "#,##0",
    minDecimals,
    maxDecimals: Math.max(minDecimals, resolved.maximumFractionDigits ?? minDecimals),
    percent: options.style === "percent",
  };
  if (spec.percent) {
    spec.after = "%"; // Excel multiplies by 100 for `%`, as Intl's percent does
  } else if (options.style === "unit" || options.style === "currency") {
    Object.assign(spec, affixes(nf, 12));
    if (options.style === "currency") spec.negative = affixes(nf, -12);
  }
  return spec;
};

/** The text Intl writes around `sample`'s digits for this locale (spacing included), Excel-quoted. */
const affixes = (nf: Intl.NumberFormat, sample: number): Affixes => {
  const parts = nf.formatToParts(sample);
  const isDigits = parts.map(p => DIGIT_PARTS.has(p.type));
  // Adjacent literals share one quoted run; a plain minus stays outside, as Excel's own codes have it.
  const text = (from: number, to: number) => parts.slice(from, to)
    .map(p => (p.type === "minusSign" && p.value === "-" ? "\u0000" : p.value))
    .join("").split("\u0000").map(quoteNumFmtText).join("-");
  const first = isDigits.indexOf(true);
  if (first < 0) return { before: "", after: "" };
  return { before: text(0, first), after: text(isDigits.lastIndexOf(true) + 1, parts.length) };
};

const fixedNumFmt = (spec: NumberFmtSpec, decimals: number): string => {
  const digits = spec.integer + (decimals > 0 ? "." + "0".repeat(decimals) : "");
  const positive = spec.before + digits + spec.after;
  return spec.negative ? `${positive};[Red]${spec.negative.before}${digits}${spec.negative.after}` : positive;
};

// A column whose decimal count Intl leaves open (min < max) can't use Excel's optional `#`
// digits: `0.###` writes a bare trailing `.` on whole numbers (`12.`). Its cells instead carry
// this placeholder while the sheet is built, and `settleOpenDecimalFormats` replaces it with a
// fixed count once every value the column writes is known.
// The mark carries the column's id (so two columns with equal options settle apart) and its spec
// (so no state outlives the export).
const OPEN_DECIMALS_MARK = "\u0000awb-open-decimals:";

const readOpenDecimalsMark = (mark: string): NumberFmtSpec =>
  JSON.parse(mark.slice(OPEN_DECIMALS_MARK.length, mark.lastIndexOf("\u0000")));

const numberFmtFromOptions = (col: Column, type: ColumnType, opts: FormatterOptions): string | undefined => {
  const spec = numberFmtSpec(type, opts);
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
export const settleOpenDecimalFormats = (sheetRows: SheetCell[][]): void => {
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

const EXCEL_TOKENS: Partial<Record<DateToken, string>> = {
  HH: "hh", H: "h", minute: "mm", second: "ss", A: "AM/PM", a: "AM/PM",
};

// Windows language ids (hex) by language, and by region where the month names differ. The numeric
// form is the one every spreadsheet reads: LibreOffice shows a raw number for `[$-fr-FR]`.
const EXCEL_LANGUAGE_IDS: Record<string, string> = {
  af: "436", ar: "401", az: "42C", be: "423", bg: "402", bn: "445", ca: "403", cs: "405", da: "406",
  de: "407", "de-AT": "C07", el: "408", es: "C0A", et: "425", eu: "42D", fi: "40B", fr: "40C", he: "40D",
  hi: "439", hr: "41A", hu: "40E", hy: "42B", id: "421", is: "40F", it: "410", ja: "411", ka: "437",
  kk: "43F", ko: "412", lt: "427", lv: "426", mk: "42F", ms: "43E", nb: "414", nl: "413", nn: "814",
  no: "414", pl: "415", pt: "416", "pt-PT": "816", ro: "418", ru: "419", sk: "41B", sl: "424", sq: "41C",
  sv: "41D", sw: "441", ta: "449", th: "41E", tr: "41F", uk: "422", ur: "420", vi: "42A", zh: "804",
};

/**
 * `[$-40C]`, which makes Excel write month names in the column's language instead of the reader's.
 * Empty for English and for a language with no known id, whose names then follow the reader's.
 */
const excelLocalePrefix = (locale: string | undefined): string => {
  if (!locale) return "";
  try {
    const { language, region } = new Intl.Locale(locale);
    const id = EXCEL_LANGUAGE_IDS[`${language}-${region}`] ?? EXCEL_LANGUAGE_IDS[language];
    return id ? `[$-${id}]` : "";
  } catch {
    return "";
  }
};

/** A date column's display pattern as an Excel format. `/ - . , :` and spaces need no quoting. */
const dateFmtFromOptions = (opts: FormatterOptions): string => {
  if (!opts.format) return DEFAULT_DATE_FORMAT;
  const { parts, hasDate, hasTime } = parseDatePattern(opts.format);
  // A pattern with no token is constant text on screen; Excel has nothing to format.
  if (!hasDate && !hasTime) return DEFAULT_DATE_FORMAT;
  const code = parts
    .map(part => "token" in part
      ? EXCEL_TOKENS[part.token] ?? part.token.toLowerCase()
      : part.text.replace(/[^\s/\-.,:]+/g, quoteNumFmtText))
    .join("");
  return /mmm/.test(code) ? excelLocalePrefix(opts.locale) + code : code;
};

/** Whether the column's format can differ per row, so each cell has to resolve its own. */
export const hasPerRowNumberFormat = (col: Column): boolean =>
  typeof col.formatterOptions === "function" && explicitNumberFormat(col) === undefined;

/**
 * The Excel format the column sets itself: `exporterOptions.excelFormat` as written, on any type,
 * else the deprecated `format` (ignored on a number column when it is a date-like code).
 */
const explicitNumberFormat = (col: Column): string | undefined => {
  if (col.exporterOptions?.excelFormat) return col.exporterOptions.excelFormat;
  if (!col.format) return undefined;
  if (col.type === ColumnType.DATE) return col.format;
  if (col.type !== ColumnType.NUMBER && col.type !== ColumnType.CURRENCY) return undefined;
  return isDateLikeFormat(col.format) ? undefined : col.format;
};

/**
 * The Excel number format of a cell in `col`; undefined is General. `row` is what a
 * `formatterOptions` function is asked about; a total over many rows has none, and a function that
 * cannot answer without one leaves the cell without a currency rather than guessing it.
 */
export const resolveNumberFormat = (col: Column, row?: IRowNode): string | undefined => {
  const explicit = explicitNumberFormat(col);
  if (explicit !== undefined) return explicit;
  // A pivot total of a currency column is typed as a number but displays through the currency
  // formatter it inherited.
  const type = col.type === ColumnType.NUMBER && col.valueFormatter === currencyFormatter
    ? ColumnType.CURRENCY
    : col.type;
  if (type !== ColumnType.NUMBER && type !== ColumnType.CURRENCY && type !== ColumnType.DATE) return undefined;
  let opts: FormatterOptions;
  try {
    opts = resolveFormatterOptions(col, row);
  } catch {
    return type === ColumnType.DATE ? DEFAULT_DATE_FORMAT : undefined;
  }
  return type === ColumnType.DATE ? dateFmtFromOptions(opts) : numberFmtFromOptions(col, type, opts);
};
