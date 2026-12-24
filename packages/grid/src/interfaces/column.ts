import { FormatterOptions, FormatterOptionsParams, ValueFormatterParams, ValueParserParams } from "../column/formatters";
import { CellRenderer } from "../renderer/renderer";
import { HeaderComponent } from "../renderer/header/headerComponent";
import { TooltipComponent, TooltipComponentParams } from "../renderer/tooltip/tooltipComponent";
import { ActionFrameComponent } from "../renderer/actionFrame/actionFrameComponent";
import { CellEditor } from "../renderer/editing/cellEditor";
import { ComparatorFn, Filter, FilterDef, FilterParams } from "./filter";
import type { SortDir } from "./sort";
import type { SortingOrder, SortIconVisibility, TooltipColumnOptions, ActionFrameOptions } from "./gridOptions";
import type { MenuItem } from "./menuItem";
import type { ColumnMenuContext } from "../menu/context";
import type { Column } from "../column/column";
import type { AggregateKind } from "./aggregate";
import type { IRowNode } from "./iRowNode";

/**
 * Resolves the items shown in a single column's menu. Mirrors `BodyContextMenuGetter`, which does
 * the same for the body context menu.
 *
 * - `items` — what the grid built for this column; return the items to show.
 * - `column` — the resolved column. Prefer `column.colId` for identifying it: `ctx.targetColId`
 *   carries the grid's internal instance id, not the public `ColDef.colId`.
 * - `ctx` — how and where the menu was opened.
 */
export type ColumnMenuItemsGetter = (
  params: { ctx: ColumnMenuContext; column: Column; items: MenuItem[] },
) => MenuItem[];

export enum ColumnType {
  STRING = "string",
  NUMBER = "number",
  DATE = "date",
  BOOLEAN = "boolean",
  CURRENCY = "currency",
}

export type ColumnSection = "left" | "center" | "right";

/**
 * Built-in renderer names `ColDef.cellRenderer` accepts besides a renderer function or class.
 *
 * - `"text"` — plain formatted text, opting a column out of its type's default renderer (a
 *   `ColumnType.BOOLEAN` column otherwise draws `BooleanCellRenderer`'s checkbox).
 * - `"link"` — `LinkCellRenderer`, an `<a>` to the value (`LinkCellRendererParams`).
 * - `"image"` — `ImageCellRenderer`, an `<img>` of the value (`ImageCellRendererParams`).
 * - `"progress"` — `ProgressCellRenderer`, a bar filled to the value (`ProgressCellRendererParams`).
 * - `"rating"` — `RatingCellRenderer`, stars filled to the value (`RatingCellRendererParams`).
 *
 * Each built-in reads its options from `cellRendererParams`.
 */
export type CellRendererAlias = "text" | "link" | "image" | "progress" | "rating";

/** Context passed to the per-column cell styling callbacks (`cellClass` / `cellStyle`). */
export interface CellClassParams<TData = any> {
  /** The raw cell value (from valueGetter / row data). */
  value: any;
  /** The row's underlying data object (a placeholder on a client-side group row). */
  data: TData;
  /** The row's stable id. */
  rowId: string;
  /** The row's current view index. */
  rowIndex: number;
  /** The column definition for this cell. */
  colDef: ColDef<TData>;
  /** Resolved defaults and metadata for this row, when `getRowPresentation` is configured. */
  rowPresentation?: import("./gridOptions").RowPresentation;
  /** The row node. Set for body cells (`cellClass`, `cellStyle`, `actionFrameIndicator`); absent
   * where the grid evaluates a callback against a row it has no node for (exports). */
  node?: import("./iRowNode").IRowNode<TData>;
  /** True on a group row. Only `actionFrameIndicator` is evaluated on group rows, where `value`
   * is the group cell's value (its aggregate, or the label on the group's label column). */
  isGroup?: boolean;
}

/** Context passed to `ColDef.groupValueGetter` for one group row. */
export interface GroupValueGetterParams<TData = any> {
  /** The group row: `level`, `groupKey`, `groupValue`, `isExpanded` say where it sits. */
  node: import("./iRowNode").IRowNode<TData>;
  /**
   * Server-side row model: the raw group row the data source returned (a `COUNT(*)` or any other
   * field of the GROUP BY result is read off it). Client-side row model: undefined — a client-side
   * group row is synthesized and has no data row of its own. Typed `any` rather than the row type:
   * a server-side group row has the GROUP BY result's shape, not a leaf row's.
   */
  data: any;
  /**
   * This group's aggregate values by colId — one entry per column with an aggregate assigned that
   * has a value for this group (a server-side group row carries only what the server stamped).
   */
  aggregates: Readonly<Record<string, unknown>>;
}

/** Extra CSS class(es) for a cell: a static value or a function of the cell context. */
export type CellClass<TData = any> =
  | string
  | string[]
  | ((params: CellClassParams<TData>) => string | string[] | null | undefined);

/** Inline styles for a cell: a static object or a function of the cell context. */
export type CellStyle<TData = any> =
  | Partial<CSSStyleDeclaration>
  | ((params: CellClassParams<TData>) => Partial<CSSStyleDeclaration> | null | undefined);

/** Argument of {@link ColDef.valueSetter}. */
export interface ValueSetterParams<TData = any> {
  /** The row being written; its data is `node.data`. */
  node: IRowNode<TData>;
  /** The row's data object (`node.data`). */
  data: TData;
  colDef: ColDef<TData>;
  /** The column's public id (`colId`, else `key`). */
  colId: string;
  /** The column's `key`. */
  key: string;
  /** What the cell read before the write (through `valueGetter` when there is one). */
  oldValue: any;
  /** The parsed, accepted value to store. */
  newValue: any;
}

/** Argument of a function {@link ColDef.editable}. */
/** What a `ColDef.rowDrag` function is asked about: one row of the column. */
export interface RowDragCallbackParams<TData = any> {
  /** The row (a body data row: group, footer and pinned rows never show a grip). */
  node: IRowNode<TData>;
  /** The row's data object (`node.data`). */
  data: TData;
  colDef: ColDef<TData>;
  /** The column's public id (`colId`, else `key`). */
  colId: string;
}

export interface EditableCallbackParams<TData = any> {
  /** The row whose cell is asked about (never a group row: those are not editable). */
  node: IRowNode<TData>;
  /** The row's data object (`node.data`). */
  data: TData;
  colDef: ColDef<TData>;
  /** The column's public id (`colId`, else `key`). */
  colId: string;
  /** What the cell reads (through `valueGetter` when there is one). */
  value: any;
}

/**
 * One column (or, with `children`, one column group) of the grid.
 *
 * `TData` is the row type — the shape of one object in `rowData` — and defaults to `any`, so an
 * unparameterized `ColDef` behaves exactly as before. Supplying it (`ColDef<Trade>`) types the
 * row wherever a column callback receives one:
 * - `valueGetter` gets the row node, `IRowNode<TData>` (read the row off `node.data`);
 * - `cellClass` / `cellStyle` / `colSpan` / `actionFrameIndicator` get `CellClassParams<TData>`
 *   (`data: TData`, `node: IRowNode<TData>`);
 * - `cellRenderer` gets `CellRendererParams<TData>` (`node: IRowNode<TData>`; its `data` stays
 *   `any`, being the row node on a column cell — see `CellRendererParams.data`);
 * - `cellEditor` gets `ICellEditorParams<TData>` (`row: IRowNode<TData>`);
 * - `tooltipComponent` / `tooltipValueGetter` get `TooltipComponentParams<TData>` (`data: TData`);
 * - `actionFrameComponent` gets `ActionFrameComponentParams<TData>` (`data: TData`);
 * - `valueFormatter` / `valueParser` get the row node as `row: IRowNode<TData>`;
 * - `groupValueGetter`, `comparator` and a function `filter` get `IRowNode<TData>` nodes;
 * - `children` are `ColDef<TData>` too.
 *
 * Cell values themselves stay `any` (a column's value type is not derived from `TData`), and the
 * runtime `Column` objects the grid hands back (`CellRendererParams.colDef`, `api.getColumn`) are
 * not parameterized.
 */
/** `ColDef.initialFilter`: a column's starting filter (the conditions, and how they combine). */
export interface ColumnInitialFilter {
  filters: FilterDef[];
  /** How the conditions combine (default "and"). */
  join?: "and" | "or";
}

export interface ColDef<TData = any> {
  colId?: string;
  /**
   * The row field this column reads and writes. A dot path (`"address.city"`) reaches a nested
   * value when the row has no literal property of that exact name; a literal property wins. An
   * edit writes the nested value, creating missing intermediate objects.
   */
  key?: string;
  label: string;
  /**
   * Custom component for this column's header *content* — replaces the label, sort icon, and group
   * expander (the `.pte-hcell-content` slot). The grid still renders the resize handle and the
   * filter/menu button row. A function returning an element/string, or a class with
   * `init/getGui/refresh/destroy` (see {@link HeaderComponent}). Overridden by `headerCellComponent`
   * when both are set on the same column (Level 2 wins). A grid-wide default can be supplied via
   * `defaultColDef.headerComponent`.
   */
  headerComponent?: HeaderComponent;
  /**
   * Custom component for the *entire* header cell — replaces the content *and* the filter/menu
   * buttons. The grid keeps only the resize handle. Reuse the grid header CSS classes
   * (`.pte-hcell-sort`, `.pte-hcell-menu-btn`, `.pte-hcell-menu-filterBtn`, `.pte-hcell-content`) to
   * inherit default click routing, or drive sort/filter/menu/select via the callbacks on the
   * component params. Takes precedence over `headerComponent`. A grid-wide default can be supplied
   * via `defaultColDef.headerCellComponent`.
   */
  headerCellComponent?: HeaderComponent;
  /**
   * Tooltip content for this column's body cells, resolved in precedence order:
   * `tooltipComponent` → `tooltipValueGetter` → `tooltipField` → built-in auto-truncation (the cell's
   * own full text when clipped). A grid-wide default for any of these can be supplied via
   * `defaultColDef` (e.g. `defaultColDef.tooltipComponent`).
   *
   * `tooltipField` reads a string from another field on the row.
   */
  tooltipField?: string;
  /** Computes tooltip text for a body cell. See {@link tooltipField} for precedence. */
  tooltipValueGetter?: (params: TooltipComponentParams<TData>) => string | null | undefined;
  /**
   * Custom component rendered inside the tooltip (a function returning an element/string, or a class
   * with `init/getGui/refresh/destroy`). Highest precedence. See {@link TooltipComponent}.
   */
  tooltipComponent?: TooltipComponent<TData>;
  /** Extra params merged into {@link TooltipComponentParams} for this column's tooltip component. */
  tooltipComponentParams?: any;
  /**
   * Per-column tooltip presentation overrides (mode, placement, interactive, escapeRootClip). Each
   * omitted field falls back to the grid-level `tooltip` option. See {@link TooltipColumnOptions}.
   */
  tooltipOptions?: TooltipColumnOptions;
  /**
   * Controls which row-presentation cell defaults this column inherits. Omitted fields inherit.
   * `false` opts out of every cell-level row default for this column.
   */
  inheritRowPresentation?: boolean | {
    cellClass?: boolean;
    cellStyle?: boolean;
    tooltip?: boolean;
    /** Ignore the row-level `editable` gate when false. The column's own `editable` still applies. */
    editable?: boolean;
  };
  /** Opt this column out of the built-in auto-truncation tooltip (on by default). */
  suppressAutoTooltip?: boolean;
  /**
   * ActionFrame form body for this column's body cells — the client-owned content rendered inside
   * the popover attached to a framed cell (à la a Google Sheets comment). See
   * {@link ActionFrameComponent}. A grid-wide default can be supplied via
   * `defaultColDef.actionFrameComponent`.
   *
   * Group rows host frames too, wherever the cell cursor can land on them: with
   * `groupRowsSelectable`, or in pivot mode. The component receives `isGroup` and `node`, and
   * `value` is the group cell's value (its aggregate, or the label on the group's label column). In
   * `groupDisplayType: "groupRows"` a group row has a single full-width cell standing in for the
   * nominal column (the first non-leading leaf), so only that column's frame opens there.
   */
  actionFrameComponent?: ActionFrameComponent<TData>;
  /** Extra params merged into {@link ActionFrameComponentParams} for this column's ActionFrame. */
  actionFrameComponentParams?: any;
  /**
   * Built-in trigger that opens this column's ActionFrame. `"click"` opens on a single cell click;
   * `"none"` (default) disables the built-in trigger (the API and the Shift+F2 keyboard shortcut
   * still work). Clicking a cell-selectable group row's cell triggers like a leaf cell; in
   * `"groupRows"` mode the full-width cell triggers the nominal column's frame.
   */
  actionFrameTrigger?: "click" | "none";
  /**
   * Per-column ActionFrame presentation overrides (popover placement / offset / clip escape). A
   * grid-wide default can be supplied via `defaultColDef.actionFrameOptions`; note the merge with
   * `defaultColDef` is shallow, so a value set here replaces (does not field-merge with) the default.
   * See {@link ActionFrameOptions}.
   */
  actionFrameOptions?: ActionFrameOptions;
  /**
   * Opt-in visual indicator marking body cells whose ActionFrame has content (a small corner
   * triangle, à la a spreadsheet comment marker). Off by default. Three forms:
   *   - `true` — mark every cell in the column.
   *   - a field name (string) — mark when `row.data[field]` is truthy.
   *   - a predicate — mark when it returns true for the cell.
   * Recomputed as cells scroll into view (recycle-safe). This is a grid-drawn convenience; a custom
   * `cellRenderer` can still draw any indicator instead.
   *
   * Group rows are evaluated too: the predicate gets `isGroup`, `node` and the group cell's value,
   * while a field name reads the group's (synthetic) data and so never marks a client-side group.
   * In `"groupRows"` mode the full-width cell carries the nominal column's indicator.
   */
  actionFrameIndicator?: boolean | string | ((params: CellClassParams<TData>) => boolean);
  /**
   * Tooltip for this column's *header* cell. A plain string, or a custom {@link TooltipComponent}.
   */
  headerTooltip?: string | TooltipComponent;
  width?: number;    // fixed width
  minWidth?: number; // minimum width (resizable)
  maxWidth?: number; // maximum width (resizable)
  /**
   * Proportional width. Flex columns in the centre (unpinned) section share the centre viewport
   * width the other centre columns leave over, in proportion to their `flex` values (`flex: 2`
   * takes twice the share of `flex: 1`), each kept within its `minWidth` (floored by the grid's
   * `minResizeWidth`) and `maxWidth`. When the mins do not fit, the centre scrolls horizontally.
   * Re-laid out whenever the viewport or the centre's columns change; `width` is then ignored.
   *
   * Only a positive, finite number turns it on. A pinned column with `flex` keeps its normal
   * width. Flex wins over content auto-sizing; an explicit resize — a header drag, a double-click
   * auto-size, `api.setColumnWidth(s)`, `api.autoSizeColumns` / `autoSizeAllColumns` — turns flex
   * off for that column, fixing it at its new width. `api.sizeColumnsToFit` leaves flex columns
   * alone and fits only the others. Captured by `api.getColumnState()` (`flex`).
   */
  flex?: number;
  /** @deprecated Has no effect: the grid computes a column's nesting level itself and overwrites it. */
  depth?: number;
  /**
   * Computes this column's value on a leaf row. Receives the row NODE, not the row data object:
   * read the row off `node.data`. Never runs on a group row (see {@link groupValueGetter}).
   */
  valueGetter?: (node: IRowNode<TData>) => any;
  /**
   * The value this column holds on a GROUP row when no aggregate is assigned to it. Receives the
   * group node, its aggregates by colId, and (server-side row model only) the group's raw data
   * row. Runs after the aggregate and group-label steps of the group cell value rule and before
   * the empty fallback; it never runs on a leaf row and `valueGetter` never runs on a group row.
   * One rule feeds cell renderers, the clipboard and the click/ActionFrame payloads alike.
   */
  groupValueGetter?: (params: GroupValueGetterParams<TData>) => any;
  valueFormatter?: (params: ValueFormatterParams<TData>) => string;
  /**
   * Whether cells in this column can be edited (double-click, F2, typing, paste, fill, clear).
   * Defaults to false. A function decides per row: it is called with the row, its data and the
   * cell's value whenever the grid asks — opening an editor, pasting, filling, clearing, gating the
   * body menu's Cut/Paste — so keep it cheap and free of side effects. Group rows are never
   * editable and do not reach the function; the row-level `getRowPresentation().editable` gate and
   * `pinnedRowsEditable` still apply on top of it.
   */
  editable?: boolean | ((params: EditableCallbackParams<TData>) => boolean);
  // Converts text headed for a cell — typed, pasted, filled, or a string given to setCellValue —
  // into the stored value. Return the exported `REJECT` (or `reject("message")`, whose message an
  // open editor shows) to refuse the text (the cell keeps its
  // value). When omitted, the built-in parser for the column's `type` runs: numbers and currency
  // through Number(), dates from ISO 8601 text in the cell's stored shape, booleans from
  // true/false/yes/no/1/0, and strings verbatim; blank is null, and text the type cannot hold is
  // refused.
  valueParser?: (params: ValueParserParams<TData>) => any;
  // The editor used when a cell in this column is edited. A built-in alias ("text" | "number" |
  // "date" | "boolean" | "select" | "searchSelect" | "textarea"), a custom editor class, or a factory function.
  // When omitted, a default is chosen from `type` (number→number, date→date, boolean→boolean,
  // else text).
  cellEditor?: CellEditor<TData>;
  /**
   * Open the editor in a popup over the cell instead of inside it. The popup starts at the cell's
   * size and grows with its content, so a tall editor is not cut off at the row height; the
   * `"textarea"` editor also becomes resizable. `false` keeps an editor in the cell that asks for a
   * popup itself (`ICellEditor.isPopup`). When omitted, the editor decides.
   */
  cellEditorPopup?: boolean;
  /**
   * Writes an edited value back to the row. Called for every write path — editor commit,
   * `api.setCellValue`, paste, fill, clear, undo/redo — after `valueParser` and
   * `onBeforeCellCommit` have run, instead of the default `row.data[key] = value`. Return `true`
   * when the row changed, `false` when nothing was written (the grid then neither repaints the cell
   * nor records an undo step). Required for a column whose `valueGetter` reads a derived or nested
   * value: without it an edit lands on `key`, which may be the wrong field or none at all.
   */
  valueSetter?: (params: ValueSetterParams<TData>) => boolean;
  /**
   * Show this column's filter in the floating filter row under the header (`GridOptions.floatingFilter`
   * turns the row on). Defaults to true for a column that has a filter; `false` leaves its slot empty.
   */
  floatingFilter?: boolean;
  // Config passed to the editor (e.g. { values } for the select editors).
  cellEditorParams?: any;
  formatterOptions?: FormatterOptions | ((params: FormatterOptionsParams) => FormatterOptions);
  /**
   * What a data cell in this column shows: a renderer function, a renderer class, or a built-in
   * name (`CellRendererAlias`: `"link"`, `"image"`, `"progress"`, `"rating"`, `"text"`). When
   * omitted, a `ColumnType.BOOLEAN` column draws a checkbox (`BooleanCellRenderer`) and every other
   * type shows the formatted value as text; set `"text"` to keep a boolean column as text. The
   * renderer changes only what the cell shows: export, the clipboard, tooltips and quick-filter
   * matching still read the formatted value.
   */
  cellRenderer?: CellRenderer<TData> | CellRendererAlias;
  /** Options for the renderer, e.g. `ProgressCellRendererParams` for `cellRenderer: "progress"`. */
  cellRendererParams?: any;
  /**
   * Extra CSS class(es) applied to every data cell in this column. A static class/array, or a
   * function returning class(es) from the cell context (value, row data, etc.). Recomputed as cells
   * scroll into view; a class that stops being returned is cleared on the next repaint.
   */
  cellClass?: CellClass<TData>;
  /**
   * Inline styles applied to every data cell in this column (camelCase CSS properties). A static
   * object, or a function returning styles from the cell context. Recomputed as cells scroll into
   * view; a property that stops being returned is cleared on the next repaint.
   */
  cellStyle?: CellStyle<TData>;
  /**
   * Number of columns this cell should span horizontally: the cell widens to cover itself plus the
   * next `N-1` adjacent leaf columns, and those covered cells are hidden. Evaluated per row from the
   * cell context, so a column can span on some rows and not others. A span is clamped to the end of
   * this column's section — a colSpan never crosses a pinned (left/center/right) boundary. Values
   * `<= 1`, non-finite, or non-integer collapse to 1 (no span). Recomputed as cells scroll into
   * view.
   *
   * Note: because the cell-selection range is a rectangle in column-index space, a colSpan present
   * on some rows but not others can produce an L-shaped selection whose border under the spanned
   * portion is not drawn on the non-spanning rows. This is a known limitation.
   */
  colSpan?: (params: CellClassParams<TData>) => number;
  /**
   * @deprecated Has no effect: a sparkline column reads its type from `cellRendererParams.type`, and
   * `api.addSparklineColumn` takes `sparklineType` as a parameter.
   */
  sparklineType?: "line" | "bar" | "area";
  type?: ColumnType;
  /**
   * @deprecated Use `formatterOptions` to format the column (a date column's pattern is
   * `formatterOptions.format`), and `exporterOptions.excelFormat` when the workbook should differ
   * from the grid. This field never affected the display: it still sets the Excel format of a
   * number, currency or date column, unless `exporterOptions.excelFormat` is set.
   */
  format?: string;
  children?: ColDef<TData>[];
  hidden?: boolean;
  pinned?: "left" | "right";
  sortable?: boolean;
  /**
   * The cycle this column steps through on successive sort clicks — an ordered list of directions
   * where `null` is the unsorted state (e.g. `["desc", "asc", null]` for descending-first). Overrides
   * the grid-level `sortingOrder`. When omitted, the grid-level order (default `["asc", "desc", null]`)
   * applies.
   */
  sortingOrder?: SortingOrder;
  /**
   * When the sort icon is shown for this column: "always" shows the neutral icon at rest, "hover"
   * reveals it on header hover / focus, "never" renders no icon (still sortable via menu / Shift+click
   * / API). Overrides the grid-level `sortIconVisibility` for this column.
   */
  sortIconVisibility?: SortIconVisibility;
  /**
   * Custom sort comparator for this column: `(a, b, nodeA, nodeB) => number` (negative if a<b).
   * `a`/`b` are the two cell values; the row nodes are provided for value-getter or cross-field
   * comparisons. When omitted, a comparator is auto-derived from the column `type`. When a sort on
   * an aggregated column orders the groups, `a`/`b` are the two groups' aggregates and the nodes a
   * representative row of each group.
   */
  comparator?: ComparatorFn<TData>;
  /**
   * Initial sort direction for this column ("asc" | "desc"), applied once when the grid first sets
   * up its columns. Combine with `sortIndex` to order a multi-column initial sort. Overrides the
   * grid-level `initialSort` for this column. Not kept in sync with later user sorting.
   */
  sort?: SortDir;
  /**
   * Order of this column within a multi-column initial sort (lower first). Only meaningful alongside
   * `sort`. Columns with `sort` but no `sortIndex` are ordered after indexed ones, in definition
   * order.
   */
  sortIndex?: number;
  /**
   * Group rows by this column from the start, applied once when the grid first sets up its
   * columns — as if `api.setRowGroupColumns` had listed it. Combine with `rowGroupIndex` to order
   * several grouping levels. Ignored, with a warning, on a `groupable: false` column and under tree
   * data. Not kept in sync with later grouping changes: ungrouping afterwards sticks.
   */
  rowGroup?: boolean;
  /**
   * This column's grouping level within the initial grouping (lower = outer). Implies `rowGroup`.
   * Columns with `rowGroup` but no `rowGroupIndex` come after indexed ones, in definition order.
   */
  rowGroupIndex?: number;
  /**
   * A filter applied once when the grid first sets up its columns, in the same shape as an entry of
   * `api.setFilterModel` without the `colId`: `{ filters: [{ type, values }], join }`. Overrides the
   * grid-level `initialFilterModel` for this column. Ignored on a `filter: false` column. Not kept
   * in sync with later filter changes.
   */
  initialFilter?: ColumnInitialFilter;
  filter?: Filter<TData>;
  filterParams?: FilterParams;
  groupable?: boolean;
  /**
   * When true (default), the column menu includes aggregation actions for this column. For a
   * multi-column selection, every selected column must be aggregatable for the aggregate item to
   * appear.
   */
  aggregatable?: boolean;
  /**
   * The column's aggregate function: a built-in {@link AggregateType} (`"sum"`, `"first"`, …) or
   * the name of a function in `GridOptions.aggFuncs`. Two effects:
   * - It is the column's DEFAULT function — what the footer, the aggregate menu and an aggregate
   *   assignment without a type use — in place of the built-in rule (sum for numeric columns,
   *   count otherwise).
   * - The column is aggregated from the start: it joins the initial aggregate model exactly as if
   *   `api.setAggregates` had listed it (so group rows show its per-group values and the footer
   *   turns on at page scope). Removing it from the model afterwards — the menu, the column panel,
   *   `setAggregates([])` — sticks; the seeding happens once, with the first column definitions.
   *
   * An unknown name warns once and the column keeps the built-in rule. Ignored, with a warning, on
   * an `aggregatable: false` column. Read with the column definitions.
   */
  aggFunc?: AggregateKind;
  /**
   * When true (default), this column can be pivoted on: the column menu offers "Pivot on Column"
   * and `setPivotColumns` accepts it. For a multi-column selection, every selected column must be
   * pivotable for the pivot item to appear.
   */
  pivotable?: boolean;
  /**
   * Orders this column's distinct values across the generated pivot header when the column is
   * pivoted on: `(a, b) => number` over raw cell values, applied ascending. When omitted, the
   * column's sort `comparator` (or its type-derived default) orders the pivot values; blanks
   * always sort last. On the server-side row model the sort comparator is called without row nodes
   * (`nodeA`/`nodeB` are undefined: the pivot values come from the server's `pivotFields`, with no
   * rows behind them), so a comparator that reads the nodes needs this option instead.
   */
  pivotComparator?: (a: any, b: any) => number;
  resizable?: boolean;
  movable?: boolean;
  /**
   * Keep this column at an edge of its section: `true` or `"left"` holds it at the left edge of
   * its section's order (after the selection-checkbox column), `"right"` at the right edge. A
   * locked column cannot be dragged or moved (header drag, column panel, `api.moveColumn`), columns
   * dropped next to it never displace it, and `applyColumnState`, saved views and `setColumnDefs`
   * put it back at its edge. Several columns locked to the same edge keep their relative order.
   * Pinning still works and composes: a locked column pinned left sits at the edge of the left
   * section. On a child of a column group the lock applies within the group (the group's edge);
   * set it on the group definition to lock the whole group. Default `false`.
   */
  lockPosition?: boolean | "left" | "right";
  /**
   * Show a drag grip at the start of this column's cells: pressing it and moving drags the row (see
   * `rowDragManaged`, `rowDragMultiRow`, `isRowDraggable` and the `rowDrag*` events). Usually set on
   * the first visible column. A function decides per row. Group, footer and pinned rows never show
   * a grip. With a grip in any column, Alt+Arrow Up/Down on a row moves it one row up or down.
   * Default `false`.
   */
  rowDrag?: boolean | ((params: RowDragCallbackParams<TData>) => boolean);
  /**
   * Wrap a long header label onto several lines instead of truncating it on one; the sort icon,
   * menu and expander keep their place beside it. Without {@link autoHeaderHeight} the header keeps
   * its configured height and a label that wraps past it is clipped. Works on group definitions
   * too, and in `defaultColDef`. Default `false`.
   */
  wrapHeaderText?: boolean;
  /**
   * Grow the header level this column's label sits on so the whole label fits: the level becomes
   * as tall as the tallest such label on it (plus the cell's padding), never shorter than its
   * configured `headerHeight` / `leafHeaderHeight` / `parentHeaderHeight`. Meant for use with
   * {@link wrapHeaderText}; on a group definition it grows that group's level. Pinned sections grow
   * together. Re-measured when widths, visible columns, labels, header heights, the theme or the
   * loaded fonts change. Default `false`.
   */
  autoHeaderHeight?: boolean;
  /**
   * Wrap the cell's text onto several lines instead of truncating it on one. Without
   * {@link autoHeight} the row keeps its height and text that wraps past it is clipped. Default
   * `false`.
   */
  wrapText?: boolean;
  /**
   * Grow each row to fit this column's cell content: the row becomes as tall as its tallest
   * `autoHeight` cell (plus the cell's padding), never shorter than its `rowHeight` /
   * `getRowHeight` height. Meant for use with {@link wrapText}. Pinned sections grow with the row.
   * Rows are measured as they are drawn, so a row's height is known once it has been on screen;
   * until then it takes its configured height and the scroll height is an estimate. Re-measured
   * when the row's values, the column widths, the visible columns, the theme or the loaded fonts
   * change; call `api.resetRowHeights()` after anything else that changes a cell's size (an image
   * that loads, a renderer that redraws on its own). An `autoHeight` column is always rendered,
   * even outside the horizontal viewport (column virtualization). Default `false`.
   */
  autoHeight?: boolean;
  hideable?: boolean;
  /**
   * Omit this column from the built-in column-management drawer while leaving it available in the
   * grid, column state, menus, and API. Default false.
   */
  suppressColumnPanel?: boolean;
  /**
   * Column-menu content, or `false` to remove the menu entirely.
   *
   * As a function, it is called each time this column's menu opens and returns the items to
   * show — receiving the grid's built-in items so they can be extended, reordered, filtered, or
   * discarded. Items are plain {@link MenuItem} objects: `label`, `left` (an icon CSS class or an
   * element), and `onClick` cover most cases, and `onClick` takes precedence over the built-in
   * command an item would otherwise run. Returning an empty array opens no menu.
   *
   * It runs only when the menu targets this column alone. When several columns are selected the
   * built-in items act on the whole set, so no single column's configuration governs them and the
   * defaults are used unchanged.
   *
   * Set it on `defaultColDef` to customize every column's menu from one place.
   *
   * `false` is a hard veto: it hides the ⋮ button *and* disables the header context menu,
   * overriding `showColumnMenu` and `columnContextMenu`. Use those two instead when you want only
   * one of the entry points (button without right-click, or the reverse).
   */
  columnMenu?: false | ColumnMenuItemsGetter;
  /**
   * When true (default), the column header shows its menu (⋮) button, which opens the column menu.
   * When false, the button is hidden; the column menu can still be reached via right-click unless
   * `columnContextMenu` is also false. Ignored when `columnMenu` is `false`.
   */
  showColumnMenu?: boolean;
  /**
   * When true (default), right-clicking this column's header opens the column context menu. When
   * false, the header context menu is disabled for this column and the browser's native menu
   * appears instead. The menu (⋮) button is unaffected (see `showColumnMenu`). Ignored when
   * `columnMenu` is `false`.
   */
  columnContextMenu?: boolean;
  columnGroupShow?: "open" | "closed";
  openByDefault?: boolean;
  exportable?: boolean;
  /** How the column is written to exported files, where that should differ from the grid. */
  exporterOptions?: ExporterOptions;
}

/** `ColDef.exporterOptions`: export-only settings of one column. */
export interface ExporterOptions {
  /**
   * The Excel number format code of the column's cells, group and footer totals included (a count
   * stays a plain number): `"0.0%"`,
   * `'"$"#,##0;[Red]-"$"#,##0'`, `"@"` for text. By default the format follows the column's
   * `formatterOptions`, so set it only when the workbook should show something else. Cell values
   * are unaffected, and CSV (which has no formats) ignores it.
   */
  excelFormat?: string;
}

/**
 * ColDef fields that are per-column identity / structure and therefore never inherit from a
 * grid-level `defaultColDef` — sharing them across columns would be meaningless or actively wrong
 * (e.g. every column ending up with the same `colId`). Single source of truth: both the
 * `DefaultColDef` type and the runtime merge in `ColumnModel` derive from this list, so they can't
 * drift apart.
 */
export const NON_DEFAULTABLE_COLDEF_KEYS = ["colId", "key", "label", "children"] as const;

/**
 * The shape of the grid-level `defaultColDef`: any {@link ColDef} field except the per-column
 * identity/structure ones (see {@link NON_DEFAULTABLE_COLDEF_KEYS}), all optional.
 */
export type DefaultColDef<TData = any> = Omit<ColDef<TData>, (typeof NON_DEFAULTABLE_COLDEF_KEYS)[number]>;
