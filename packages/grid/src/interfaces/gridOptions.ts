import type { ClipboardOptions } from "./clipboard";
import type { AggregateFunction } from "./aggregate";
import { RowModelType } from "./iRowModel";
import { IServerSideDataSource } from "./serverSide";
import { GridIconMap } from "../theme/icons";
import type { GridTheme } from "../theme/theme";
import type { MenuItem } from "./menuItem";
import type { BodyMenuContext } from "../menu/bodyContext";
import type { ColumnMenuContext } from "../menu/context";
import type { Column } from "../column/column";
import type { IRowNode } from "./iRowNode";
import type { CellRef } from "./selection";
import type { PivotRowTotalsPosition } from "./pivot";
import type { CellRenderer } from "../renderer/renderer";
import type { TooltipComponent } from "../renderer/tooltip/tooltipComponent";
import type { ColDef, DefaultColDef, GroupValueGetterParams } from "./column";
import type {
  CellValueChangeSource,
  ColumnChangeSource,
  GridEventSortChangedParams,
  GridEventCellClickedParams,
  GridEventColumnsChangedParams,
  GridEventErrorParams,
  GridEventPaginationChangedParams,
  GridEventCellDoubleClickedParams,
  GridEventFilterChangedParams,
  GridEventQuickFilterFindChangedParams,
  GridEventHistoryChangedParams,
  GridEventRowClickedParams,
  GridEventRowDoubleClickedParams,
  GridEventSelectionChangedParams,
  GridEventActionFrameParams,
  GridEventAggregateChangedParams,
  GridEventBodyScrollParams,
  GridEventCellsChangedParams,
  GridEventColumnGroupOpenedParams,
  GridEventColumnWidthsChangedParams,
  GridEventEditingChangedParams,
  GridEventFirstDataRenderedParams,
  GridEventFocusChangedParams,
  GridEventHeaderFocusChangedParams,
  GridEventKeyboardNavigationModeChangedParams,
  GridEventModelUpdatedParams,
  GridEventOverlayShowParams,
  GridEventPivotChangedParams,
  GridEventPivotColumnLimitReachedParams,
  GridEventRowDataUpdatedParams,
  GridEventRowDragCancelParams,
  GridEventRowDragEndParams,
  GridEventRowDragMoveParams,
  GridEventRowDragStartParams,
  GridEventRowGroupOpenedParams,
  GridEventRowsChangedParams,
  GridEventTooltipParams,
  GridEventViewportChangedParams,
} from "../events/events";
import type { GridViewFilterState, SavedViewsOptions, SheetsOptions } from "./gridView";
import type { DefaultFormatterOptions } from "../column/formatters";
import { DEFAULT_LOCALE_TEXT, defaultLocaleText, type GetLocaleText, type GridLocaleText, type LocaleTextResolver } from "./locale";

/**
 * Payload for the `onCellValueChanged` option: a cell's stored value changed. Covers every write
 * path — editor commits, `setCellValue`, paste/cut/clear batches, and undo/redo — but fires only
 * when the stored value actually changes (SameValueZero, `Date`s by instant — see
 * {@link valuesAreSame}); committing the value a cell already holds emits nothing. Two exceptions:
 * under `readOnlyEdit` the grid writes nothing and cannot compare, so every accepted value is
 * reported; and undo/redo report the recorded transition, which can be a no-op if the row data
 * was mutated externally (e.g. `applyTransaction`) after the step was recorded.
 */
export interface CellValueChangedParams {
  rowId: string;
  /** The column's public `ColDef.colId`. */
  colId: string;
  /** The column's internal instance id. */
  colInstanceId?: string;
  /** The newly committed (parsed) value. */
  value: unknown;
  /** The cell's stored value before the write. */
  oldValue: unknown;
  /** What wrote the cell: "edit" (editor commit / setCellValue), clipboard batch, or undo/redo. */
  source: CellValueChangeSource;
}

/**
 * Sentinel returned from {@link GridOptions.onBeforeCellCommit} — or from a column's `valueParser` —
 * to veto a write: the cell keeps its old value, nothing enters undo history, and no
 * `cellValueChanged` fires. The built-in parsers a column without a `valueParser` uses return it
 * for text its type cannot hold (`"abc"` into a number column).
 */
export const REJECT: unique symbol = Symbol("agility-workbench-grid/reject-commit");

/** A refusal that carries a message for the user; built by {@link reject}. */
export interface CellRejection {
  readonly reject: typeof REJECT;
  /** Shown on the invalid cell (its tooltip) and announced to screen readers. */
  readonly message?: string;
}

/**
 * Refuse a write with a message — `REJECT` with words. Return it from a column's `valueParser` or
 * from {@link GridOptions.onBeforeCellCommit}: the write is vetoed exactly as with `REJECT`, and an
 * editor commit keeps the editor open with the cell marked invalid and `message` shown on it and
 * announced. Batch writes (paste, fill, clear, `setCellValue`) skip the cell as with `REJECT`.
 */
export function reject(message?: string): CellRejection {
  return Object.freeze({ reject: REJECT, message });
}

/** Whether a parser or hook result refuses the write: `REJECT` or a {@link reject} result. */
export function isRejection(value: unknown): value is typeof REJECT | CellRejection {
  return value === REJECT
    || (typeof value === "object" && value !== null && (value as CellRejection).reject === REJECT);
}

/** The message a refusal carries, if any. */
export function rejectionMessage(value: unknown): string | undefined {
  if (typeof value !== "object" || value === null) return undefined;
  const message = (value as CellRejection).message;
  return typeof message === "string" && message !== "" ? message : undefined;
}

/** Write paths that run the pre-commit hook. Undo/redo replay already-accepted values and skip it. */
export type CellCommitSource = Exclude<CellValueChangeSource, "undo" | "redo">;

/** Payload for the `onBeforeCellCommit` option. Mirrors {@link CellValueChangedParams}. */
export interface BeforeCellCommitParams<TData = any> {
  rowId: string;
  /** The column's public `ColDef.colId`. */
  colId: string;
  /** The column's internal instance id. */
  colInstanceId?: string;
  /** The row's underlying data object (not yet mutated). */
  data: TData;
  /** The proposed value in its stored form — the column's `valueParser` has already run. */
  value: unknown;
  /** The cell's current stored value. */
  oldValue: unknown;
  /** What is writing the cell: "edit" (editor commit / `setCellValue`) or a clipboard batch. */
  source: CellCommitSource;
}

/** Model changes that snap pagination back to the first page. See {@link GridOptions.resetPageOn}. */
export type ResetPageTrigger = "filter" | "sort" | "quickFilter";

/** How a replacement `rowData` array is applied. See {@link GridOptions.rowDataMode}. */
export type RowDataMode = "auto" | "reset" | "diff";

/** Payload for the `onSortChanged` option: the `sortChanged` event's payload. */
export type SortChangedParams = GridEventSortChangedParams;

/** Context passed to the row-level styling callbacks (`getRowClass` / `getRowStyle`). */
export interface RowClassParams<TData = any> {
  /** The row's underlying data object (a placeholder on a client-side group row). */
  data: TData;
  /** The row's stable id. */
  rowId: string;
  /** The row's current view index. */
  rowIndex: number;
  /** Whether this is a group (summary) row. */
  isGroup: boolean;
  /** The full row node. */
  node: IRowNode<TData>;
}

/**
 * Returns extra CSS class name(s) to apply to a row. May return a single class, a space-separated
 * string, an array of classes, or a falsy value for none. Recomputed as rows scroll into view.
 */
export type GetRowClass<TData = any> = (params: RowClassParams<TData>) => string | string[] | null | undefined;

/**
 * Returns inline styles to apply to a row (camelCase CSS properties), or a falsy value for none.
 * Recomputed as rows scroll into view. Only properties returned are managed by the grid; a property
 * that stops being returned is cleared on the next repaint.
 */
export type GetRowStyle<TData = any> = (params: RowClassParams<TData>) => Partial<CSSStyleDeclaration> | null | undefined;

/** Tooltip defaults supplied by {@link RowPresentation} for every cell in one row. */
export interface RowTooltipPresentation {
  /** Default scalar content. Explicit column tooltip content overrides it. */
  content?: string | number | null;
  /** Default renderer. An explicit column `tooltipComponent` overrides it. */
  component?: TooltipComponent;
  /** Extra params for the row tooltip component. Column component params override matching keys. */
  componentParams?: Record<string, unknown>;
  /** Row-specific positioning/interaction defaults. Explicit column options override each field. */
  options?: TooltipColumnOptions;
}

/** Accessibility semantics attached to the row rather than inferred from visual styling. */
export interface RowAccessibilityPresentation {
  /** Additional row description, exposed through `aria-describedby`. */
  description?: string | null;
  /** Whether work associated with the row is in progress (`aria-busy`). */
  busy?: boolean;
}

/**
 * Presentation defaults for one logical row. Row container class/style complement the legacy
 * `getRowClass` / `getRowStyle` callbacks. Cell class/style are applied to every cell, then composed
 * with its column's `cellClass` / `cellStyle`. Tooltip fields form the default for every cell and
 * can be overridden (or suppressed) by its column. `editable: false` is a row-level veto over
 * editable columns unless a column explicitly opts out of inheriting it.
 */
export interface RowPresentation {
  rowClass?: string | string[] | null;
  rowStyle?: Partial<CSSStyleDeclaration> | null;
  cellClass?: string | string[] | null;
  cellStyle?: Partial<CSSStyleDeclaration> | null;
  /**
   * Row-level editability gate. `false` prevents user editing in every inheriting column. `true`
   * only permits columns that are themselves editable; it never makes a non-editable column
   * editable. A column can ignore this gate with `inheritRowPresentation.editable: false`.
   */
  editable?: boolean;
  /** `false` explicitly disables the row tooltip default. */
  tooltip?: RowTooltipPresentation | false | null;
  accessibility?: RowAccessibilityPresentation | null;
  /** Opaque application state forwarded to cell renderers, styling callbacks, and tooltips. */
  metadata?: Record<string, unknown>;
}

export interface RowPresentationParams<TData = any> extends RowClassParams<TData> {
  /** Set for application-pinned rows; sticky group mirrors remain ordinary body rows. */
  rowPinned?: RowPinnedPosition;
}

export type GetRowPresentation<TData = any> = (
  params: RowPresentationParams<TData>,
) => RowPresentation | null | undefined;

/**
 * Customizes the body (right-click) context menu. Receives the menu context and the default items
 * the grid built for it; returns the items to actually show. Return `[]` to show no menu for this
 * context (the grid still owns the gesture — the browser's native menu stays suppressed). To let
 * the native browser menu through instead, set `bodyContextMenu` to `false`.
 *
 * Group rows open the menu in every `groupDisplayType`, including a docked sticky group row. The
 * context tells them apart: `ctx.node` is the clicked row, `ctx.isGroup` marks a group row,
 * `ctx.isFullWidth` a row drawn as one spanning cell (a `"groupRows"` group row, whose `colId` is
 * then the first column after the row-number / checkbox columns), and `ctx.groupDisplayType` is
 * the current display mode.
 */
export type BodyContextMenuGetter = (params: { ctx: BodyMenuContext; items: MenuItem[] }) => MenuItem[];

/** What a `groupChildCount` function is handed for one group row. */
// Extends the `groupValueGetter` params so the two group-row callbacks cannot drift apart.
export interface GroupChildCountParams<TData = any> extends GroupValueGetterParams<TData> {
  /**
   * The count the grid would show by default: the group's leaf-descendant row count on the
   * client-side row model, `getGroupChildCount`'s result on the server-side one, or undefined when
   * no count is known.
   */
  rowCount: number | undefined;
}

/**
 * Returns what a group row shows in the parentheses after its label, or null/undefined to show
 * no count for that group. A number or a string ("12.5 FTE") is written as given.
 */
export type GroupChildCountGetter<TData = any> = (params: GroupChildCountParams<TData>) => number | string | null | undefined;

/** What a `getRowHeight` function is handed for one row. */
export interface RowHeightParams<TData = any> {
  /** The row: a data row, a group or footer row, or an application-pinned row. */
  node: import("./iRowNode").IRowNode<TData>;
  /** The row's data; undefined on group and footer rows. */
  data: TData | undefined;
}

/** Height in px of one row, or `null`/`undefined` for the grid's `rowHeight`. */
export type GetRowHeight<TData = any> = (params: RowHeightParams<TData>) => number | null | undefined;

/** Where a footer row sits: `"top"` under its group's header (or first in the list for the grand
 * total), `"bottom"` after the group's last row (or last in the list). */
export type GroupTotalRowPosition = "top" | "bottom";

/** What a `groupTotalRowLabel` function is handed for one footer row. */
export interface GroupTotalRowLabelParams<TData = any> {
  /** The footer row (`footer: true`; `grandTotal: true` on the grand-total row). */
  node: import("./iRowNode").IRowNode<TData>;
  /** The group the footer totals; undefined on the grand-total row. */
  groupNode: import("./iRowNode").IRowNode<TData> | undefined;
  /** Whether this is the grand-total row. */
  grandTotal: boolean;
  /** The group's label without its count ("" on the grand-total row). */
  groupLabel: string;
  /** The label the grid shows by default: "Total <group label>", or "Grand Total". */
  defaultLabel: string;
  /** The footer's aggregate values by colId (the same values its group row shows). */
  aggregates: Readonly<Record<string, unknown>>;
}

/**
 * Customizes the column menu opened for *several* selected columns at once, where the built-in
 * items act on the whole set and no single column's `ColDef.columnMenu` governs it.
 *
 * - `items` — the built-in items for the set; return the items to show. Return `[]` for no menu.
 * - `columns` — the columns the menu acts on, target first. Identify them by `column.colId`;
 *   `ctx.colIds` carries internal instance ids. Selecting a column group expands it to its leaves,
 *   so a group header's menu passes the group followed by its leaf columns — the same set the
 *   built-in items operate on. Discriminate with `column.children.length`.
 *
 * Order is the *selection sequence*, not display order: target first, then the order the columns
 * were added — so an application can rely on it (a keyboard `Shift+Arrow` range arrives in display
 * order because that is the order it was built in). Anything that needs display order should read it
 * from the column model; export already does, so exported column order is unaffected either way.
 */
export type MultiColumnMenuItemsGetter = (
  params: { ctx: ColumnMenuContext; columns: Column[]; items: MenuItem[] },
) => MenuItem[];

/** Context used to decide or create a row inserted from a row-number context menu. */
export interface RowInsertionMenuParams<TData = any> {
  position: "above" | "below";
  rowId: string;
  data: TData;
  node: IRowNode<TData>;
  /** Page-local/displayed index of the row whose number was right-clicked. */
  viewIndex: number;
  /** Index of that row in the client-side model's underlying source order. */
  sourceIndex: number;
  /** Source-order index at which the returned row will be inserted. */
  addIndex: number;
}

/**
 * Opt-in row-number context-menu insertion. The application creates the new row so required
 * fields and stable row IDs remain under application control.
 */
export interface RowInsertionMenuOptions<TData = any> {
  /** Return the row to insert, or null/undefined to cancel the command. */
  createRow: (params: RowInsertionMenuParams<TData>) => TData | null | undefined;
  /** Omit an individual direction for rows where insertion is not allowed. Defaults to true. */
  canInsert?: (params: RowInsertionMenuParams<TData>) => boolean;
}

/**
 * How grouped rows are displayed:
 * - "singleColumn": one auto-generated group column holds the expand/collapse chevron and the
 *   indented group label for every grouping level.
 * - "multipleColumns": one auto-generated group column per grouped field; each shows its label
 *   only on the group rows at its own level.
 * - "groupRows": no auto-group column — the group label spans the row (sticky to the left edge).
 */
export type GroupDisplayType = "singleColumn" | "multipleColumns" | "groupRows";

/**
 * How sorting non-grouped columns affects a grouped view:
 * - "local" (default): group buckets retain their group-key order; sorting applies within each
 *   group. An explicit sort on a grouped column still controls that group level.
 * - "hierarchy": sorting a grouped column also reorders its ancestor group levels; non-grouped
 *   column sorts remain local to each group.
 * - "global": group buckets follow the first occurrence in the globally sorted leaf rows, so a
 *   non-grouped sort can reorder the groups as well as their local rows.
 */
export type GroupSortMode = "local" | "hierarchy" | "global";

/** Keyboard behavior for Ctrl/Cmd+Arrow while the generated tree-data column is active. */
export type TreeDataKeyboardNavigationMode = "grid" | "hierarchy";

/** Common presentation hooks shared by every client-side tree-data relationship mode. */
export interface TreeDataCommonOptions<Row = any> {
  /**
   * Label shown in the generated tree column. Path mode defaults to the final path segment; the
   * other modes fall back to `row.name`, `row.label`, and finally the stable row id.
   */
  getLabel?: (row: Row) => unknown;
  /**
   * Definition for the generated hierarchy column. It is a regular movable column: label, width,
   * pinning, sorting, filtering, visibility, menu flags, and other ordinary column options apply.
   * Defaults to an unpinned column labelled "Hierarchy".
   */
  columnDef?: Partial<ColDef<Row>>;
  /**
   * "grid" preserves the ordinary Ctrl/Cmd+Arrow data-block jumps. In "hierarchy" mode,
   * Ctrl/Cmd+Right expands; Ctrl/Cmd+Left collapses an expanded parent or focuses the direct parent
   * from a leaf/already-collapsed parent; Ctrl/Cmd+Up always focuses the direct parent while the
   * generated hierarchy column is active. Defaults to "grid".
   */
  keyboardNavigationMode?: TreeDataKeyboardNavigationMode;
  /**
   * Enables the fixed Ctrl/Cmd+Shift+Space shortcut for switching between grid and hierarchy
   * navigation at runtime. The shortcut itself is deliberately not configurable, and works wherever
   * the keyboard cursor is. Defaults to false.
   */
  enableKeyboardNavigationModeSwitch?: boolean;
  /**
   * What a column or quick filter keeps of the tree. False (the default) keeps every row that
   * matches plus the ancestors needed to reach it; a matching parent shows only the children that
   * match themselves. True also keeps every descendant of a matching row, matching or not, so
   * filtering on a parent shows its whole subtree. Kept descendants count as included rows for
   * the parents' aggregates. Expansion (`groupDefaultExpanded`, remembered state) is unaffected.
   * Client-side tree modes only (`"server"` ignores it); fixed at creation.
   */
  filterIncludesDescendants?: boolean;
}

/**
 * The part of `treeData` that can change on a mounted grid, for
 * {@link IGridAPI.setTreeDataKeyboardNavigationOptions}. Derived from the option itself so the two
 * cannot drift; the rest of `treeData` (the relationship mode and its accessors) determines the row
 * shape and is therefore fixed at creation.
 */
export type TreeDataKeyboardNavigationOptions = Pick<
  TreeDataCommonOptions,
  "keyboardNavigationMode" | "enableKeyboardNavigationModeSwitch"
>;

/** A flat row set where each row supplies its complete root-to-node path. */
export interface TreeDataPathOptions<Row = any> extends TreeDataCommonOptions<Row> {
  mode: "path";
  getPath: (row: Row) => readonly (string | number)[];
}

/** A flat row set where each row refers to its parent's stable row id. */
export interface TreeDataParentOptions<Row = any> extends TreeDataCommonOptions<Row> {
  mode: "parent";
  getParentId: (row: Row) => string | number | null | undefined;
}

/** A nested row set where `rowData` contains roots and this callback returns direct children. */
export interface TreeDataChildrenOptions<Row = any> extends TreeDataCommonOptions<Row> {
  mode: "children";
  getChildren: (row: Row) => readonly Row[] | null | undefined;
}

/**
 * A lazily loaded hierarchy owned by the server: the data source answers "the children of this
 * row" (`IServerSideRequest.treeParent`), so unbounded depth and ragged siblings — a parent and a
 * leaf side by side — cost nothing up front. Requires `rowModelType: "serverSide"`; the other
 * three modes require the client-side model.
 *
 * Rows stay ordinary data rows, so row ids (`getRowId`/`rowIdKey`) must be unique across the WHOLE
 * tree rather than per parent: expansion state, the node map, and
 * `refreshServerSideData({ rowId })` all key on them.
 */
export interface TreeDataServerOptions<Row = any> extends TreeDataCommonOptions<Row> {
  mode: "server";
  /**
   * Whether this row owns children. True renders a chevron and requests the row's children on its
   * first expand; false renders a leaf. Deliberately not a count: the tree column shows labels
   * only, on both row models.
   */
  hasChildren: (row: Row) => boolean;
}

/**
 * Describes how rows relate to one another. Relationship modes are deliberately explicit and
 * mutually exclusive; the three client-side modes normalize to the same runtime tree, and
 * `"server"` builds the same tree lazily from per-parent server responses.
 */
export type TreeDataOptions<Row = any> =
  | TreeDataPathOptions<Row>
  | TreeDataParentOptions<Row>
  | TreeDataChildrenOptions<Row>
  | TreeDataServerOptions<Row>;

/** Frozen row band occupied by a row. `null` means the row is not explicitly pinned. */
export type RowPinnedPosition = "top" | "bottom";

/** Context passed to {@link GridOptions.isRowPinned}. */
export interface IsRowPinnedParams<TData = any> {
  node: IRowNode<TData>;
  data: TData;
  rowId: string;
  rowIndex: number;
  isGroup: boolean;
}

/**
 * Object form of `rowSelection`: enables row selection AND configures the selection checkbox
 * column. `rowSelection: true` stays valid (row selection via the row-number cells, no
 * checkboxes).
 */
export interface RowSelectionOptions {
  /** Whether row selection holds one row or many. Defaults to "multiple". In single mode the
   * checkbox-column header checkbox is hidden and additive/range gestures replace the selection. */
  mode?: "single" | "multiple";
  /** Show a dedicated checkbox column: click toggles the row, Shift+click selects a range, and
   * right-click checks the row before opening the body menu (so its items act on that row). It is
   * independent of `rowNumbers`, defaults to pinned left, and can be pinned right or unpinned from
   * its header menu. Defaults to false. */
  checkboxes?: boolean;
  /** Tri-state select-all checkbox in the checkbox column's header, covering the select-all
   * scope (`selectAllScope`). Defaults to true when `checkboxes` is on. */
  headerCheckbox?: boolean;
  /** Whether the checkbox column can be moved between left-pinned, unpinned, and right-pinned
   * sections after creation. Defaults to true. */
  checkboxColumnPinnable?: boolean;
  /** Initial pin position of the checkbox column. `null` leaves it unpinned. Defaults to "left".
   * This is independent of `checkboxColumnPinnable`, so a column can start in a chosen section and
   * be locked there. */
  checkboxColumnPinned?: "left" | "right" | null;
  /**
   * Select rows by clicking anywhere on them, not only on the row-number or checkbox cell. A plain
   * click selects just that row, Ctrl/Cmd+click toggles it, Shift+click selects the rows from the
   * last clicked one. `Space` on a cell toggles its row and `Shift+Space` selects the range. Rows
   * `isRowSelectable` refuses are left out.
   *
   * With `cellSelection: true` the clicked cell also takes the cell cursor, the arrow keys move the
   * cursor without dropping the selected rows, and dragging across cells still selects a cell range
   * (which replaces the row selection). Defaults to false.
   */
  enableClickSelection?: boolean;
}

/**
 * How the quick-filter search string is matched.
 *
 * - `"multiTerm"` (default): split the search on whitespace; every word must be found, in any order.
 *   When **filtering** the words may sit in different cells of the row ("EMEA" in one, "2024" in
 *   another); when **finding** they must all be in the one cell being highlighted, since a
 *   highlight lands on a single cell (so `john smith` finds `Smith, John`).
 * - `"substring"`: the whole search string as one contiguous run inside a single cell. A run never
 *   spans two columns.
 * - `"wholeCell"`: the cell's entire text equals the search string — no partial hits, so `42` does
 *   not match `142` or `4.2`. Compared after trimming both sides, since the search box trims its
 *   own input and a padded value would otherwise be unreachable.
 *
 * Every mode compares against the cell's *formatted* display value, so the user searches what they
 * see (`$1,200.00`) — which `"wholeCell"` makes most visible: a formatted column must be typed as
 * rendered.
 */
export type QuickFilterMatchMode = "substring" | "multiTerm" | "wholeCell";

/**
 * What the quick filter does with the rows the search text matches:
 * - "filter" (default): non-matching rows are filtered out of the view — the historical behavior.
 * - "find": nothing is filtered. Every cell whose own text contains the search string is
 *   highlighted in place and the widget gains a match counter with next/previous navigation, like
 *   Excel's Find. Matching is always "contains, within one cell" (`matchMode` is a row-level
 *   notion and does not apply); `caseSensitive` still does.
 */
export type QuickFilterBehavior = "filter" | "find";

/** One entry of a grid-level initial sort: a column id and its direction, in priority order. */
/** `GridOptions.domLayout`: whether the grid fills its container ("normal") or grows to its rows. */
export type DomLayout = "normal" | "autoHeight";

export interface InitialSortItem {
  colId: string;
  dir: "asc" | "desc";
}

/**
 * The cycle a column steps through on successive sort clicks. Each click advances to the next entry
 * (wrapping at the end); `null` is the unsorted state. Defaults to `["asc", "desc", null]`. Drop
 * `null` (e.g. `["asc", "desc"]`) to keep a column always sorted, or lead with `"desc"` for
 * descending-first columns.
 */
export type SortingOrder = ("asc" | "desc" | null)[];

/**
 * When the multi-column sort priority number is shown on the sort icon:
 * - "multi" (default): only when 2+ columns are sorted.
 * - "always": whenever a column is sorted (even a single one).
 * - "never": never shown.
 */
export type ShowSortPriority = "multi" | "always" | "never";

/**
 * When the sort icon is shown on a sortable column:
 * - "hover" (default): revealed on header hover / keyboard focus (a column with an active sort always
 *   shows its direction arrow regardless).
 * - "always": the (neutral) icon is shown at rest too, making the column visibly sortable.
 * - "never": no sort icon is rendered, even when the column is actively sorted. The column stays
 *   sortable via the column menu, Shift+click on the header, and the API — only the icon affordance
 *   is suppressed (use this when a custom sort UI drives sorting).
 */
export type SortIconVisibility = "hover" | "always" | "never";

/**
 * How a mouse gesture starts editing an editable cell:
 * - "doubleClick" (default): double-click opens the editor.
 * - "singleClick": a single click selects the cell and opens the editor together.
 * - "none": no mouse gesture starts editing (editing is API-only unless keyboard triggers are on).
 * Keyboard triggers (F2/Enter, type-to-edit) are governed separately by `suppressKeyboardEdit`.
 */
export type EditTrigger = "doubleClick" | "singleClick" | "none";

/**
 * How the mouse interacts with body cells:
 * - `true`: grid cell selection (default).
 * - `false`: cells inert; nothing selectable.
 * - `"text"`: native browser text selection, like a plain HTML table.
 */
export type CellSelectionMode = boolean | "text";

/**
 * How the fill handle derives the values it writes.
 * - `"auto"` (default): a line of numbers or dates extends its series — two or more source cells
 *   continue their linear trend, a single date steps one day — and everything else repeats the
 *   source. Holding Ctrl/Cmd when the drag ends flips the choice (a single number then counts up
 *   by one; a series repeats instead).
 * - `"copy"`: always repeat the source block; the modifier has no effect.
 */
export type FillHandleMode = "auto" | "copy";

/** Which way the fill handle can be dragged: rows and columns, rows only, or columns only. */
export type FillHandleDirection = "xy" | "y" | "x";

export interface FillHandleOptions {
  /** See {@link FillHandleMode}. Defaults to `"auto"`. */
  mode?: FillHandleMode;
  /** Defaults to `"xy"`. `Ctrl/Cmd+D` needs `"y"` or `"xy"`; `Ctrl/Cmd+R` needs `"x"` or `"xy"`. */
  direction?: FillHandleDirection;
  /**
   * Application sequences a fill cycles through, as a spreadsheet's custom lists: a cell whose text
   * is an entry (matched whole, ignoring case and surrounding spaces) continues along its list and
   * wraps at the end. An entry spelled as listed is followed by the list's own spellings
   * (`Associate` → `VP`); one typed in another casing carries that casing — with `[["Low",
   * "Medium", "High"]]`, `low` is followed by `medium`, `high`, `low`. Two or more selected cells must sit on the same list and
   * their step is kept (`Low, High` → `Medium`). These lists are tried before the built-in ones
   * (weekday and month names, quarters) and before the text counter, so a list can replace a
   * built-in order or make `Item 1` cycle instead of count. Lists with fewer than two entries are
   * ignored. Defaults to none.
   */
  lists?: readonly (readonly string[])[];
}

/** The one direction a fill runs in. A fill never runs two ways at once. */
export type FillAxis = "down" | "up" | "right" | "left";

/** How one line of a fill (a column when filling vertically, a row when horizontally) is derived. */
export type FillLineMode = "copy" | "series";

/** What started a fill: a handle drag, a double-click on the handle, or a command — `Ctrl/Cmd+D`,
 * `Ctrl/Cmd+R`, the body menu's fill items, and a menu redo of the last fill. */
export type FillTrigger = "drag" | "doubleClick" | "command";

/** What {@link GridOptions.fillOperation} learns about one target cell before the fill writes it. */
export interface FillOperationParams<TData = any> {
  /** The line's source values in pattern order — the column's selected cells when filling
   * vertically, the row's when horizontally. */
  values: readonly unknown[];
  /**
   * The target cell's position in the pattern: `0..values.length - 1` are the source cells, so the
   * first cell past the source is `values.length`; filling up or left counts down from `-1`.
   */
  index: number;
  direction: FillAxis;
  /** Whether the grid would repeat the pattern or step it for this line. */
  lineMode: FillLineMode;
  /**
   * The value the grid would write on its own — the copy or the next step of the series — before
   * any crossing into another column type. Return nothing to keep it.
   */
  defaultValue: unknown;
  /** The target cell's current value. */
  oldValue: unknown;
  rowId: string;
  colId: string;
  colInstanceId: string;
  node: IRowNode<TData>;
  trigger: FillTrigger;
}

/**
 * What {@link GridOptions.fillOperation} returns for one cell: `{ skipCell: true }` leaves the cell
 * untouched (it keeps its place in the pattern), `{ value }` writes that value as the cell's stored
 * value, and nothing at all — `undefined`, `null`, or an object without `value` — keeps the grid's
 * own. `skipCell` wins when both are present.
 */
export type FillOperationResult =
  | { skipCell: true; value?: undefined }
  | { value: unknown; skipCell?: false | null };

/** What {@link GridOptions.tabToNextCell} learns about one Tab press. */
export interface TabToNextCellParams {
  /** The cell Tab was pressed in: the one just edited, or the active cell. */
  previousCell: CellRef;
  /**
   * Where the grid would go. While editing, the next (or previous) cell an editor can open on;
   * otherwise the next cell in reading order. Both wrap from row to row. `null` when there is none.
   */
  nextCell: CellRef | null;
  /** True for Shift+Tab. */
  backwards: boolean;
  /** True when Tab was pressed in a cell editor (whose value has just been committed). */
  editing: boolean;
}

/** What {@link GridOptions.navigateToNextCell} learns about one arrow key press. */
export interface NavigateToNextCellParams {
  /** The active cell. */
  previousCell: CellRef;
  /** The cell the arrow key would move to; `null` at the edge of the grid. */
  nextCell: CellRef | null;
  /** The arrow pressed. `"left"` is the left arrow in both text directions. */
  direction: "up" | "down" | "left" | "right";
  event: KeyboardEvent;
}

export interface ResolvedFillHandleOptions {
  mode: FillHandleMode;
  direction: FillHandleDirection;
  lists: readonly (readonly string[])[];
}

/** `null` when the handle is off; otherwise the options with defaults filled in. */
export function resolveFillHandleOptions(
  value: boolean | FillHandleOptions | undefined,
): ResolvedFillHandleOptions | null {
  if (value === false) return null;
  const opts = typeof value === "object" && value !== null ? value : {};
  return { mode: opts.mode ?? "auto", direction: opts.direction ?? "xy", lists: opts.lists ?? [] };
}

/** A configurable control in the pagination footer. The array order is the visual/tab order. */
export type PaginationControl =
  | "pageSize"
  | "firstPage"
  | "previousPage"
  | "pageSelector"
  | "nextPage"
  | "lastPage"
  /**
   * Opt-in: the range of rows on the page and the total — "1–100 of 1,234" — read out politely to
   * screen readers when it changes. While a server-side total is still provisional it says so
   * ("1–100 of more than 300"). Locale keys `paginationRowSummary`, `paginationRowSummaryUnknownTotal`
   * and `paginationRowSummaryEmpty`.
   */
  | "rowSummary"
  /**
   * Opt-in: a "Go to page" number field. Enter or leaving the field commits; the page is clamped
   * to the known range and anything that is not a number reverts. Locale key `goToPage`.
   */
  | "pageInput";

export type PaginationPageSelection = "select" | "buttons";

/**
 * Presentation and composition of the pagination controls.
 * - `pageSelection`: render the page picker as the historical select (default) or numbered buttons.
 * - `showPageLabel`: show the visible "Page" label beside the page picker. Defaults to true.
 * - `controls`: controls to render, in visual and keyboard order. Omit for the historical order.
 * - `maxPageButtons`: maximum numbered page buttons (ellipsis markers do not count). Defaults to 7.
 */
export interface PaginationControlsOptions {
  pageSelection?: PaginationPageSelection;
  showPageLabel?: boolean;
  controls?: readonly PaginationControl[];
  maxPageButtons?: number;
  /** How the footer copes with a width its controls do not fit. Defaults to `"collapse"`. */
  responsive?: BarResponsiveMode;
  /** The footer's aggregate-scope control. See {@link AggregateScopeControlOptions}. */
  aggregateScope?: AggregateScopeControlOptions;
}

/**
 * The footer's aggregate-scope control (None / Current page / Entire dataset). "Entire dataset" is
 * unavailable on the server-side row model until the grid has a server aggregation source — the
 * data source's own `getAggregates`, or `serverSideAggregationSource` — because totals over rows the
 * browser never holds can only come from the server. While it is unavailable the grid keeps the
 * scope at "Current page" (a programmatic or restored "all" becomes "page"), and this option decides
 * what the end user sees of the missing choice.
 */
export interface AggregateScopeControlOptions {
  /**
   * What the control does with "Entire dataset" while it is unavailable:
   *  - `"disabled"` (default): keeps it in the list, greyed out, with {@link unavailableMessage} as
   *    the control's tooltip — the choice exists, and the tooltip says what would enable it.
   *  - `"hidden"`: leaves it out of the list, and out of the footer's overflow menu — for a grid
   *    that deliberately offers no whole-dataset totals.
   */
  whenUnavailable?: "disabled" | "hidden";
  /**
   * Tooltip explaining why "Entire dataset" is unavailable (shown on the footer control and on the
   * overflow menu's item). Defaults to {@link DEFAULT_AGGREGATE_SCOPE_UNAVAILABLE_MESSAGE}, which
   * speaks to the developer; replace it with wording for your end users. An empty string shows no
   * tooltip.
   */
  unavailableMessage?: string;
}

export interface ResolvedAggregateScopeControlOptions {
  whenUnavailable: "disabled" | "hidden";
  unavailableMessage: string;
}

export const DEFAULT_AGGREGATE_SCOPE_UNAVAILABLE_MESSAGE = DEFAULT_LOCALE_TEXT.aggregateScopeEntireDatasetUnavailable;

export interface ResolvedPaginationControlsOptions {
  pageSelection: PaginationPageSelection;
  showPageLabel: boolean;
  controls: PaginationControl[];
  maxPageButtons: number;
  responsive: BarResponsiveMode;
  aggregateScope: ResolvedAggregateScopeControlOptions;
}

export const DEFAULT_PAGINATION_CONTROLS: readonly PaginationControl[] = [
  "pageSize",
  "firstPage",
  "previousPage",
  "pageSelector",
  "nextPage",
  "lastPage",
];

/** Controls a layout may name but the default one leaves out (a new control is never a default-footer change). */
const OPT_IN_PAGINATION_CONTROLS: readonly PaginationControl[] = ["rowSummary", "pageInput"];

const PAGINATION_CONTROL_SET = new Set<PaginationControl>([
  ...DEFAULT_PAGINATION_CONTROLS,
  ...OPT_IN_PAGINATION_CONTROLS,
]);

export function resolvePaginationControlsOptions(
  options?: PaginationControlsOptions,
  t: LocaleTextResolver = defaultLocaleText,
): ResolvedPaginationControlsOptions {
  const controls: PaginationControl[] = [];
  const seen = new Set<PaginationControl>();
  for (const control of options?.controls ?? DEFAULT_PAGINATION_CONTROLS) {
    if (!PAGINATION_CONTROL_SET.has(control) || seen.has(control)) continue;
    seen.add(control);
    controls.push(control);
  }
  const requestedMax = options?.maxPageButtons;
  const maxPageButtons = Number.isFinite(requestedMax)
    ? Math.max(3, Math.floor(requestedMax as number))
    : 7;
  return {
    pageSelection: options?.pageSelection === "buttons" ? "buttons" : "select",
    showPageLabel: options?.showPageLabel ?? true,
    responsive: resolveBarResponsiveMode(options?.responsive),
    controls,
    maxPageButtons,
    aggregateScope: {
      whenUnavailable: options?.aggregateScope?.whenUnavailable === "hidden" ? "hidden" : "disabled",
      unavailableMessage: options?.aggregateScope?.unavailableMessage ?? t("aggregateScopeEntireDatasetUnavailable"),
    },
  };
}

/**
 * Quick filter (global search) configuration.
 * - `mode`: "onDemand" (default) hides the widget until summoned with Ctrl/Cmd+F; "always" keeps it
 *   pinned open under the header.
 * - `behavior`: "filter" (default) filters non-matching rows out; "find" filters nothing and
 *   highlights matching cells in place, with a match counter and next/previous navigation. See
 *   {@link QuickFilterBehavior}.
 * - `showBehaviorToggle`: whether the widget's options popover lets the end user switch between
 *   filtering and finding. Defaults to false, so `behavior` alone forces one of them.
 * - `matchMode`: "multiTerm" (default), "substring" or "wholeCell" — see
 *   {@link QuickFilterMatchMode}. Applies to both behaviors; only "multiTerm" reads differently
 *   between them (row-scoped while filtering, cell-scoped while finding).
 * - `caseSensitive`: false by default. Applies to both behaviors.
 * - `debounceMs`: delay before a keystroke triggers a refilter. Defaults to 150.
 * - `showOptions`: whether the widget exposes the match-mode / match-case popover to end users.
 *   Defaults to true. When false the configured defaults are fixed.
 * - `showLayoutOptions`: whether the widget's options popover also exposes end-user controls for the
 *   anchor (left/right) and keep-filter-on-close behavior. Defaults to false. End-user changes are
 *   sticky for the session (not written back to grid options), like the other popover controls.
 * - `clearOnClose`: whether dismissing the widget also clears the active search. Defaults to true
 *   (a dismissed search stops filtering). When false the filter persists after close and an
 *   active-filter indicator is shown on the header so the filtering is never silent.
 * - `position`: where the floating widget sits relative to the grid (see `QuickFilterPositionOptions`).
 * These are the *initial* defaults; end-user changes made in the widget popover are sticky for the
 * session (they are not written back to grid options). Client-side row model only.
 */
export interface QuickFilterOptions {
  mode?: "always" | "onDemand";
  behavior?: QuickFilterBehavior;
  showBehaviorToggle?: boolean;
  matchMode?: QuickFilterMatchMode;
  caseSensitive?: boolean;
  debounceMs?: number;
  showOptions?: boolean;
  showLayoutOptions?: boolean;
  clearOnClose?: boolean;
  position?: QuickFilterPositionOptions;
}

/**
 * Placement of the floating quick-filter widget within the grid root.
 * - `anchor`: which horizontal edge the widget is pinned to. "right" (default) preserves the
 *   historical placement; "left" pins it to the left edge instead. Under `enableRtl` the edges
 *   mirror: "right" is the inline end (the left edge, beside the vertical scrollbar) and "left" the
 *   inline start. While a find-mode search is
 *   active the widget may transiently sit at the other edge, to uncover an active match that no
 *   scroll can move out from under it; that never rewrites this setting.
 * - `offsetX`: inset in px from the anchored edge. Defaults to 8. On the right edge this is added
 *   on top of the scrollbar gutter so the widget never overlaps the scrollbar thumb.
 * - `offsetTop`: gap in px between the bottom of the header and the top of the widget. Defaults to 6.
 */
export interface QuickFilterPositionOptions {
  anchor?: "left" | "right";
  offsetX?: number;
  offsetTop?: number;
}

/** Fully-resolved quick-filter configuration (all defaults applied). `enabled` is false when the
 * `quickFilter` option was omitted or set to false. */
export interface ResolvedQuickFilterOptions {
  enabled: boolean;
  mode: "always" | "onDemand";
  behavior: QuickFilterBehavior;
  showBehaviorToggle: boolean;
  matchMode: QuickFilterMatchMode;
  caseSensitive: boolean;
  debounceMs: number;
  showOptions: boolean;
  showLayoutOptions: boolean;
  clearOnClose: boolean;
  position: Required<QuickFilterPositionOptions>;
}

export function resolveQuickFilterOptions(
  opt: boolean | QuickFilterOptions | undefined,
): ResolvedQuickFilterOptions {
  const o = typeof opt === "object" && opt !== null ? opt : {};
  const pos = o.position ?? {};
  return {
    enabled: opt === true || (typeof opt === "object" && opt !== null),
    mode: o.mode ?? "onDemand",
    behavior: o.behavior === "find" ? "find" : "filter",
    showBehaviorToggle: o.showBehaviorToggle ?? false,
    matchMode: o.matchMode ?? "multiTerm",
    caseSensitive: o.caseSensitive ?? false,
    debounceMs: o.debounceMs != null && o.debounceMs >= 0 ? o.debounceMs : 150,
    showOptions: o.showOptions ?? true,
    showLayoutOptions: o.showLayoutOptions ?? false,
    clearOnClose: o.clearOnClose ?? true,
    position: {
      anchor: pos.anchor ?? "right",
      offsetX: Number.isFinite(pos.offsetX) && (pos.offsetX as number) >= 0 ? (pos.offsetX as number) : 8,
      offsetTop: Number.isFinite(pos.offsetTop) && (pos.offsetTop as number) >= 0 ? (pos.offsetTop as number) : 6,
    },
  };
}

/** How a tooltip is positioned. `anchored` pins to the cell (supports interactive content);
 * `follow` tracks the pointer (display-only). See {@link ResolvedTooltipOptions}. */
export type TooltipMode = "anchored" | "follow";

/** Where an anchored tooltip prefers to sit relative to the cell. `auto` picks the first side with
 * room (bottom → top → right → left). */
export type TooltipPlacement = "top" | "bottom" | "left" | "right" | "auto";

/** Grid-level tooltip configuration (the object form of the `tooltip` option). */
export interface TooltipOptions {
  /** Delay in ms before a hover tooltip appears. Default 400. */
  showDelay?: number;
  /** Delay in ms before a tooltip hides after the pointer leaves. Default 100. */
  hideDelay?: number;
  /** Allow the pointer to enter the tooltip and interact with its content (buttons/inputs). Forces
   * `anchored` mode when set (you can't click a tooltip that follows the pointer). Default false. */
  interactive?: boolean;
  /** Preferred placement for anchored tooltips. Default "auto". */
  placement?: TooltipPlacement;
  /** Positioning mode. Default "anchored". Ignored (forced to "anchored") when `interactive`. */
  mode?: TooltipMode;
  /** Mount the tooltip outside the grid root, to escape `.pte-root` overflow clipping near the
   * grid edge: in `document.body`, or in the grid's shadow root when it is mounted in one. The
   * layer carries a live copy of the root's theme variables, so theme params reach it; being
   * `position: fixed`, it escapes overflow clips but not a `transform`, `filter` or `contain` on
   * an ancestor, and it stacks inside that ancestor's stacking context. Default false. */
  escapeRootClip?: boolean;
  /** Disable the built-in auto-truncation tooltip (full value shown when a cell is clipped).
   * Default false (auto-truncation is on). */
  suppressAutoTooltip?: boolean;
}

/**
 * Per-column tooltip presentation overrides (see {@link ColDef["tooltipOptions"]}). A column may
 * override how its tooltip is positioned and behaves; anything omitted falls back to the grid-level
 * {@link TooltipOptions}. Timing (`showDelay`/`hideDelay`) and the master enable switch stay
 * grid-level and are intentionally not overridable here.
 */
export interface TooltipColumnOptions {
  /** Positioning mode for this column. Ignored (forced to "anchored") when `interactive`. */
  mode?: TooltipMode;
  /** Preferred placement for this column's anchored tooltip. */
  placement?: TooltipPlacement;
  /** Whether this column's tooltip is interactive. Forces `anchored` mode. */
  interactive?: boolean;
  /** Mount this column's tooltip outside the grid root to escape `.pte-root` overflow clipping
   * (see {@link TooltipOptions.escapeRootClip}). */
  escapeRootClip?: boolean;
}

/** The fully-resolved tooltip config the renderer consumes. */
export interface ResolvedTooltipOptions {
  enabled: boolean;
  showDelay: number;
  hideDelay: number;
  interactive: boolean;
  placement: TooltipPlacement;
  mode: TooltipMode;
  escapeRootClip: boolean;
  suppressAutoTooltip: boolean;
}

export function resolveTooltipOptions(
  opt: boolean | TooltipOptions | undefined,
): ResolvedTooltipOptions {
  // Default ON: only an explicit `false` disables tooltips entirely.
  const enabled = opt !== false;
  const o = typeof opt === "object" && opt !== null ? opt : {};
  const interactive = o.interactive ?? false;
  // Interactive tooltips must be anchored — a follow-mouse tooltip can't be clicked.
  const mode: TooltipMode = interactive ? "anchored" : (o.mode ?? "anchored");
  return {
    enabled,
    showDelay: o.showDelay != null && o.showDelay >= 0 ? o.showDelay : 400,
    hideDelay: o.hideDelay != null && o.hideDelay >= 0 ? o.hideDelay : 100,
    interactive,
    placement: o.placement ?? "auto",
    mode,
    escapeRootClip: o.escapeRootClip ?? false,
    suppressAutoTooltip: o.suppressAutoTooltip ?? false,
  };
}

/**
 * Layer a column's presentation overrides on top of the grid-level resolved config. Only the
 * presentation fields ({@link TooltipColumnOptions}) can be overridden; `enabled`, delays, and
 * `suppressAutoTooltip` come from the grid level. The interactive⇒anchored rule is re-applied after
 * merging so a column that turns on `interactive` can't be left in `follow` mode.
 */
export function resolveColumnTooltipOptions(
  base: ResolvedTooltipOptions,
  colOpts: TooltipColumnOptions | undefined,
): ResolvedTooltipOptions {
  if (!colOpts) return base;
  const interactive = colOpts.interactive ?? base.interactive;
  const requestedMode = colOpts.mode ?? base.mode;
  return {
    ...base,
    interactive,
    // Interactive tooltips must be anchored — a follow-mouse tooltip can't be clicked.
    mode: interactive ? "anchored" : requestedMode,
    placement: colOpts.placement ?? base.placement,
    escapeRootClip: colOpts.escapeRootClip ?? base.escapeRootClip,
  };
}

/** Where the ActionFrame popover prefers to sit relative to its cell. `auto` picks the first side
 * with room (bottom → top → right → left), flipping when the preferred side is clipped. */
export type ActionFramePlacement = "top" | "bottom" | "left" | "right" | "auto";

/** ActionFrame presentation config. Usable per column (`ColDef.actionFrameOptions`) and as a
 * column default (`GridOptions.defaultColDef.actionFrameOptions`); the column value overrides the
 * default field-by-field. */
export interface ActionFrameOptions {
  /** Preferred popover placement. Default "auto". */
  placement?: ActionFramePlacement;
  /** Gap in px between the cell and the popover. Default 8. */
  offset?: number;
  /**
   * Mount the popover outside the grid root to escape `.pte-root` overflow clipping near the grid
   * edge: in `document.body`, or in the grid's shadow root when it is mounted in one. Default false.
   *
   * The escaped popover carries a live copy of the root's inline `--pte-*` theme properties, so
   * the `actionFramePopover*` theme params (`actionFramePopoverWidth`, `…BackgroundColor`,
   * `…Radius`, `…Shadow`, …) reach it exactly as they reach one inside the root, and a later theme
   * change follows. Trade-off: a `position: fixed` layer escapes overflow clips but not a
   * `transform`, `filter` or `contain` on an ancestor, and it stacks inside that ancestor's
   * stacking context.
   */
  escapeRootClip?: boolean;
}

/** Fully-resolved ActionFrame presentation config consumed by the renderer. */
export interface ResolvedActionFrameOptions {
  placement: ActionFramePlacement;
  offset: number;
  escapeRootClip: boolean;
}

/** Resolve the grid-level ActionFrame options, then layer a column's overrides on top. */
export function resolveActionFrameOptions(
  gridOpts: ActionFrameOptions | undefined,
  colOpts: ActionFrameOptions | undefined,
): ResolvedActionFrameOptions {
  const g = gridOpts ?? {};
  const c = colOpts ?? {};
  return {
    placement: c.placement ?? g.placement ?? "auto",
    offset: c.offset ?? g.offset ?? 8,
    escapeRootClip: c.escapeRootClip ?? g.escapeRootClip ?? false,
  };
}

/**
 * Built-in column-management panel.
 *
 * The panel is opt-in (`columnPanel: true`) and docks to the right side of the grid. Changes are
 * applied immediately. `defaultOpen` controls only the initial state; the user's open/closed choice
 * is preserved across live option updates. `width` is clamped to 240–480px.
 */
export interface ColumnPanelOptions {
  defaultOpen?: boolean;
  /**
   * When the panel exists at all:
   * - `always` (default): whenever the grid is mounted.
   * - `pivot`: only while pivot mode is on. While pivoted the panel *is* the pivot setup (three
   *   role wells, nothing else), so this is for apps that manage columns their own way but want
   *   the grid's pivot customizer. Entering pivot mode with nothing configured opens it.
   *
   * Independent of whether pivot mode can be entered — an app driving pivot entirely through the
   * API can leave the panel off altogether.
   */
  availability?: ColumnPanelAvailability;
  width?: number;
  /**
   * Where the drawer toggle is exposed:
   * - `rail` (default): full-height collapsed rail on the right.
   * - `header`: full-height empty right gutter with the toggle in its header corner.
   * - `menu`: "Manage columns…" in both the column-menu button and header context menu.
   * - `footer`: full-height empty right gutter with the toggle in its footer corner.
   * - `toolbar`: grid-level toolbar above the header, with the toggle at the extreme right.
   */
  trigger?: ColumnPanelTrigger;
}

export type ColumnPanelTrigger = "rail" | "header" | "menu" | "footer" | "toolbar";

export type ColumnPanelAvailability = "always" | "pivot";

export interface ResolvedColumnPanelOptions {
  enabled: boolean;
  defaultOpen: boolean;
  width: number;
  trigger: ColumnPanelTrigger;
  availability: ColumnPanelAvailability;
}

/**
 * Whether the panel is available right now — `enabled` is the app's configuration, this folds in
 * `availability`, which depends on live pivot mode. Every consumer gates on this, so a
 * `pivot`-scoped panel has no trigger, no menu item and no drawer outside pivot mode.
 */
export function isColumnPanelAvailable(
  resolved: ResolvedColumnPanelOptions,
  pivotMode: boolean,
): boolean {
  return resolved.enabled && (resolved.availability === "always" || pivotMode);
}

export function resolveColumnPanelOptions(
  opt: boolean | ColumnPanelOptions | undefined,
): ResolvedColumnPanelOptions {
  const o = typeof opt === "object" && opt !== null ? opt : {};
  const width = Number.isFinite(o.width) ? Math.min(480, Math.max(240, o.width as number)) : 304;
  return {
    enabled: opt === true || (typeof opt === "object" && opt !== null),
    defaultOpen: o.defaultOpen ?? false,
    width,
    trigger: o.trigger ?? "rail",
    availability: o.availability ?? "always",
  };
}

/**
 * Opt-in sections for the grid toolbar. The toolbar has no separate visibility flag: it is mounted
 * when at least one section is enabled (or when the column panel uses its toolbar trigger).
 */
/**
 * What a bar does when it is too narrow for its controls.
 *
 * - `"collapse"` (default) — a fixed ladder: captions give way first, then chip lists fold into a
 *   `+N`, then whole regions become summary buttons, then the least important controls move into
 *   the bar's overflow menu. Nothing overlaps, and nothing becomes unreachable — a bar that runs
 *   out of ladder scrolls.
 * - `"scroll"` — no control ever changes presentation; the bar scrolls horizontally as soon as its
 *   controls do not fit. Simplest to reason about, at the cost of controls sitting off-screen
 *   behind a scroll the user has to discover.
 * - `false` — lay the bar out and let it clip, for an application that guarantees its own width.
 *
 * An application that wants a different order of sacrifice configures *fewer controls* rather than
 * re-ordering the ladder: every ordering is a degradation path that has to hold up at every width.
 */
export type BarResponsiveMode = "collapse" | "scroll" | false;

/**
 * An application button in the toolbar (`toolbar.items`). Items sit in the toolbar's right region,
 * after the search box and before the built-in buttons, in array order. When the bar narrows they
 * drop their captions with the built-ins (an item with an `icon` keeps it), and they are the first
 * controls to move into the toolbar's overflow menu.
 */
export interface ToolbarItem {
  /** Stable id: the button's `data-toolbar-item` and the overflow-menu entry's identity. */
  id: string;
  /** Button caption, and the item's accessible name. */
  label: string;
  /** CSS class(es) of an icon drawn before the caption — a built-in such as `"icon-export"`, or one
   * of the application's own. Without one, the caption stays visible at every width. */
  icon?: string;
  /** Tooltip; also the button's description. */
  tooltip?: string;
  disabled?: boolean;
  /** Called on click (or from the overflow menu). */
  onClick?: () => void;
  /** A dropdown instead of an action: menu items as in the column and body menus (`onClick` per
   * item). */
  subMenu?: MenuItem[];
}

/** One panel of the footer status bar (`statusBar.panels`). */
export type StatusBarPanel = "rowCount" | "selectedCount" | "rangeAggregates";
/** One figure the `rangeAggregates` panel shows for a selected range. */
export type StatusBarAggregate = "count" | "sum" | "avg" | "min" | "max";

/**
 * The footer status bar: live figures about the rows and the selection, at the start of the
 * footer (after the sheet tabs). Read-only text — no control in it takes focus.
 */
export interface StatusBarOptions {
  /**
   * Panels in display order. Default all three:
   * - `"rowCount"` — "Rows: 1,000", or "Rows: 120 of 1,000" while a filter hides some;
   * - `"selectedCount"` — "Selected: 3", while any row is selected;
   * - `"rangeAggregates"` — for a cell range of two or more cells, `rangeAggregates` over it.
   */
  panels?: StatusBarPanel[];
  /**
   * What the range panel shows, in order. Default `["sum", "avg", "count"]`, as a spreadsheet's
   * status bar. `count` counts the non-blank cells; the others use the numeric cells only and are
   * left out while the range holds none.
   */
  rangeAggregates?: StatusBarAggregate[];
}

export interface ResolvedStatusBarOptions {
  enabled: boolean;
  panels: StatusBarPanel[];
  rangeAggregates: StatusBarAggregate[];
}

const STATUS_BAR_PANELS: readonly StatusBarPanel[] = ["rowCount", "selectedCount", "rangeAggregates"];
const STATUS_BAR_AGGREGATES: readonly StatusBarAggregate[] = ["count", "sum", "avg", "min", "max"];

export function resolveStatusBarOptions(option: boolean | StatusBarOptions | undefined): ResolvedStatusBarOptions {
  const o = typeof option === "object" && option !== null ? option : {};
  const pick = <T extends string>(list: T[] | undefined, allowed: readonly T[], fallback: T[]): T[] =>
    Array.isArray(list) ? list.filter((v, i) => allowed.includes(v) && list.indexOf(v) === i) : fallback;
  return {
    enabled: option === true || (typeof option === "object" && option !== null),
    panels: pick(o.panels, STATUS_BAR_PANELS, [...STATUS_BAR_PANELS]),
    rangeAggregates: pick(o.rangeAggregates, STATUS_BAR_AGGREGATES, ["sum", "avg", "count"]),
  };
}

export interface GridToolbarOptions {
  /** Row-grouping picker, ordered chips, and drop zone. */
  grouping?: boolean;
  /** Multi-column sorting picker, ordered chips, and drop zone. */
  sorting?: boolean;
  /**
   * Hosts the existing quick filter in the toolbar. This enables quick filtering when no separate
   * `quickFilter` option is supplied; when one is supplied, its search-behavior options are reused.
   * Floating-only layout options are ignored while the toolbar host is active.
   */
  quickFilter?: boolean;
  /** Saved-view picker and management menu. Configure its data through `savedViews`. */
  views?: boolean;
  /** CSV/Excel export menu. */
  export?: boolean;
  /** Pivot-mode indicator + toggle. Client-side row model only. */
  pivot?: boolean;
  /** Application buttons (see {@link ToolbarItem}). Mount the toolbar on their own too. */
  items?: ToolbarItem[];
  /** How the toolbar copes with a width its controls do not fit. Defaults to `"collapse"`. */
  responsive?: BarResponsiveMode;
}

export interface ResolvedGridToolbarOptions {
  grouping: boolean;
  sorting: boolean;
  quickFilter: boolean;
  views: boolean;
  export: boolean;
  pivot: boolean;
  items: ToolbarItem[];
  responsive: BarResponsiveMode;
}

export function resolveGridToolbarOptions(
  options: GridToolbarOptions | undefined,
): ResolvedGridToolbarOptions {
  return {
    grouping: options?.grouping === true,
    sorting: options?.sorting === true,
    quickFilter: options?.quickFilter === true,
    views: options?.views === true,
    export: options?.export === true,
    pivot: options?.pivot === true,
    items: Array.isArray(options?.items)
      ? options!.items.filter(item => item && typeof item.id === "string" && typeof item.label === "string")
      : [],
    responsive: resolveBarResponsiveMode(options?.responsive),
  };
}

/** `"collapse"` unless the application asked for one of the other two. */
export function resolveBarResponsiveMode(mode: BarResponsiveMode | undefined): BarResponsiveMode {
  if (mode === false || mode === "scroll") return mode;
  return "collapse";
}

/**
 * Options for one grid.
 *
 * `TData` is the row type — the shape of one object in `rowData` — and defaults to `any`, so an
 * unparameterized `GridOptions` behaves exactly as before. Supplying it (`GridOptions<Trade>`)
 * types the row in every option that receives or returns one: `getRowId`, the pinned row arrays,
 * `getRowClass` / `getRowStyle` / `getRowPresentation`, `isRowSelectable`, `isRowPinned`,
 * `isFullWidthRow` / `fullWidthCellRenderer`, `defaultColDef` / `groupColumnDef` /
 * `pivotResultColumnDef` (as `ColDef<TData>`), `treeData`, `aggFuncs`, `groupChildCount`,
 * `groupTotalRowLabel`, `rowInsertionMenu`, `fillOperation`, `onBeforeCellCommit`, and the click
 * callbacks (`onCellClicked`, `onRowClicked` and their double-click forms). `createGrid` and the
 * framework bindings take the same parameter, which also types `columnDefs`, `rowData` and the
 * returned `IGridAPI<TData>`.
 *
 * Left untyped on purpose: the server-side data source (its result rows are leaf rows or GROUP BY
 * objects, by request level) and `getGroupChildCount` (it receives a server-side group row). On a
 * client-side group row, `data` is a synthesized placeholder, not a `TData`.
 */
export interface GridOptions<TData = any> {
  /**
   * Height in px of every header level, unless `leafHeaderHeight` / `parentHeaderHeight` sets that
   * level. When omitted, a theme's `headerHeight` param applies (read at creation only: swapping the
   * theme later does not resize the header); otherwise 43. An explicit value here always wins over
   * the theme. The body `rowHeight` plays no part in the header. Header cells, custom header
   * components included, are exactly as tall as their levels; taller content is clipped. Updatable
   * at runtime through `updateGridOptions`.
   */
  headerHeight?: number;
  /**
   * Height in px of the leaf level: the bottom header row, holding the leaf column labels.
   * Defaults to `headerHeight` and wins over it. Updatable at runtime.
   */
  leafHeaderHeight?: number;
  /**
   * Height in px of each column-group level above the leaf level. A header `levels` deep is
   * `(levels - 1) * parentHeaderHeight + leafHeaderHeight` tall. Defaults to `headerHeight` and wins
   * over it. Updatable at runtime.
   */
  parentHeaderHeight?: number;
  /** Height of every body row in px, and the default for rows `getRowHeight` leaves alone. Fixed
   * at creation. When omitted, a theme's `rowHeight` param (`themeLight.withParams({ rowHeight: 42 })`)
   * applies; otherwise 43. An explicit value here always wins over the theme. */
  rowHeight?: number;
  /**
   * Height in px of one row, for grids whose rows are not all the same height. Return a positive
   * number, or `null`/`undefined` (or anything that is not a positive finite number) for `rowHeight`.
   * Applies to data, group, footer and full-width rows in the body, to pinned rows and to sticky group
   * rows; the aggregate row under the body keeps `rowHeight`.
   *
   * The grid asks once per row and caches the answer by row id and data object: a row whose data
   * object is replaced (`setRowData`, a transaction update) is asked again, one changed in place is
   * not; call `api.resetRowHeights()` after changing what the heights depend on. On the server-side
   * row model, rows that have not loaded yet take `rowHeight` and change height when they load.
   * Updatable at runtime.
   */
  getRowHeight?: GetRowHeight<TData>;
  /**
   * Application-owned rows rendered in a frozen band immediately below the header. These rows are
   * outside sorting, filtering, grouping, pagination, selection, and the virtualized row count.
   */
  pinnedTopRowData?: NoInfer<TData>[];
  /**
   * Application-owned rows rendered in a frozen band below the scrollable body. These rows are
   * outside sorting, filtering, grouping, pagination, selection, and the virtualized row count.
   */
  pinnedBottomRowData?: NoInfer<TData>[];
  getRowId?: (row: TData) => string;
  rowIdKey?: string;
  /**
   * How a replacement `rowData` array is applied. The React and Angular bindings compare `rowData`
   * by reference, so immutable-update patterns hand the grid a new array on every change.
   *
   * - `"diff"` — diff the incoming array against the current rows by id and apply the result as a
   *   transaction: row nodes keep their identity, and undo/redo history and the page index survive.
   *   A row counts as changed only when its **object reference** differs, so this assumes changed
   *   rows are replaced rather than mutated in place.
   * - `"reset"` — re-ingest the whole data set: history is discarded and the grid returns to page 1.
   *   Sort, filter, column state, selection and group expansion survive either way. Use this when
   *   the application mutates row objects in place and passes a new array wrapper, since reference
   *   comparison cannot see those edits.
   * - `"auto"` (default) — `"diff"` when it is available (client-side row model, `getRowId` or
   *   `rowIdKey` set, no tree data), `"reset"` otherwise.
   *
   * Applies to `api.setRowData` as well as to the bindings. Set at construction only.
   */
  rowDataMode?: RowDataMode;
  /**
   * Maximum time in milliseconds before `applyTransactionAsync()` finalizes queued row mutations
   * into one model/render pass. The window starts with the first transaction and is not restarted by
   * later calls. Defaults to 16. Set to 0 to flush on the next macrotask.
   */
  asyncTransactionWaitMs?: number;
  /** Rows rendered beyond each edge of the visible window, so a scroll has rows ready before the
   * window advances. Defaults to 10. Set at construction only. */
  overscanRowCount?: number;
  /**
   * Render only the centre-section columns that are in or near the horizontal viewport, instead of
   * a cell for every column in every row. On by default. Pinned and leading columns are always
   * rendered, and so is every column while the grid has no measured width (a hidden container).
   * When a centre column defines `colSpan`, the centre section renders every column. Set at
   * construction only.
   */
  columnVirtualization?: boolean;
  /**
   * Columns rendered beyond each edge of the horizontal viewport when `columnVirtualization` is on,
   * so a horizontal scroll has cells ready before the window moves. Defaults to 2. Set at
   * construction only.
   */
  overscanColumnCount?: number;
  /**
   * Lay the grid out right-to-left: pinned-left columns and the row-start chrome sit at the right
   * edge, horizontal scrolling starts from the right, `ArrowLeft` / `ArrowRight` move towards the
   * visual left / right, and menus, resize handles and the fill handle mirror. `true` writes
   * `dir="rtl"` on the grid root, `false` writes `dir="ltr"`, and leaving it unset follows the
   * direction the root inherits from the page at creation. Set at construction only.
   */
  enableRtl?: boolean;
  /**
   * Minimum width (px) a column can be dragged down to with the resize handle. Also the floor for
   * content-based auto-sizing. Defaults to 75.
   */
  minResizeWidth?: number;
  /**
   * Maximum width (px) content-based auto-sizing will grow a column to (an explicit `width` /
   * user resize can still exceed it). Defaults to 420.
   */
  maxColumnWidth?: number;
  allowExportAsCSV?: boolean;
  allowExportAsExcel?: boolean;
  pagination?: boolean;
  paginationControls?: PaginationControlsOptions;
  rowNumbers?: boolean;
  /**
   * When true, the row under the pointer is highlighted (background `--pte-hover-bg-color`).
   * Defaults to true. Set to false to disable row-hover highlighting entirely.
   */
  rowHover?: boolean;
  /**
   * When true, hovering a body cell highlights every cell in that column (background
   * `--pte-column-hover-bg-color`). Defaults to false.
   */
  columnHover?: boolean;
  /**
   * When true, alternating (odd) data rows get a distinct background
   * (`--pte-row-alt-bg-color`) for zebra striping. Defaults to false.
   */
  zebraRows?: boolean;
  /**
   * How the grid takes its height. "normal" (default): the grid fills its container's height and
   * the body scrolls. "autoHeight": the grid is as tall as its rows — every row (of the page, with
   * pagination) is drawn, the body never scrolls vertically and the page scrolls instead; give the
   * container no fixed height. Meant for small row counts: nothing is virtualized vertically.
   * `paginationAutoPageSize` is ignored (with a warning) and sticky group rows do not stick.
   * Updatable at runtime.
   */
  domLayout?: DomLayout;
  /**
   * Conditional per-row CSS class(es). Called for each rendered row; return a class name, a
   * space-separated string, an array, or nothing. Applied on top of the grid's own row classes and
   * recomputed as rows scroll into view. Use for state-driven styling (e.g. flag error rows).
   */
  getRowClass?: GetRowClass<TData>;
  /**
   * Conditional per-row inline styles (camelCase CSS properties). Called for each rendered row;
   * return a style object or nothing. Recomputed as rows scroll into view.
   */
  getRowStyle?: GetRowStyle<TData>;
  /**
   * Row-scoped presentation defaults for row/cell styling, tooltips, accessibility, editability,
   * and opaque metadata. Evaluated while rendering and when row behavior is queried. Keep the
   * callback pure and synchronous. Call `api.refreshRowPresentation()` after changing external
   * state used by this callback.
   */
  getRowPresentation?: GetRowPresentation<TData>;
  /**
   * Called when a body cell is clicked (left button). Convenience wrapper over the `cellClicked`
   * event; equivalent to `api.on("cellClicked", …)`. Does not fire for the row-number cell. The
   * payload includes the row's `node` and `isGroup`; on a group row `value` is the column's
   * aggregate, or the group label on the group's label column.
   */
  onCellClicked?: (params: GridEventCellClickedParams<TData>) => void;
  /**
   * Called when a body row is clicked (left button), including group rows. Convenience wrapper over
   * the `rowClicked` event. The payload includes the row's `node`.
   */
  onRowClicked?: (params: GridEventRowClickedParams<TData>) => void;
  /**
   * Called when a body cell is double-clicked (left button). Convenience wrapper over the
   * `cellDoubleClicked` event; the payload matches `onCellClicked`. Neither `cellDoubleClicked` nor
   * `rowDoubleClicked` fires when the double-click opened the editor or ran the fill handle;
   * otherwise both fire regardless of `cellSelection` / `editTrigger`. Not fired for the row-number
   * or checkbox cells (same as `cellClicked`).
   */
  onCellDoubleClicked?: (params: GridEventCellDoubleClickedParams<TData>) => void;
  /**
   * Called when a body row is double-clicked (left button), including group rows. Convenience
   * wrapper over the `rowDoubleClicked` event; the payload matches `onRowClicked`. Not fired when
   * the double-click opened the editor or ran the fill handle; otherwise fires regardless of
   * `cellSelection` / `editTrigger`.
   */
  onRowDoubleClicked?: (params: GridEventRowDoubleClickedParams<TData>) => void;
  /**
   * Pre-commit hook run synchronously before any user-initiated cell write — editor commits,
   * `setCellValue`, and paste/cut/clear batches (per cell). It runs *after* the column's
   * `valueParser`, so `params.value` is the proposed stored form. Return:
   *   - {@link REJECT} (or `reject("message")`, see {@link reject}) to veto the write — the cell
   *     keeps its old value, nothing enters undo history, no `cellValueChanged` fires. An editor
   *     commit emits `editingChanged {state: "rejected"}` instead and keeps the editor open with the
   *     typed text and the cell marked invalid (Escape cancels, Enter or blur retries); batch writes
   *     skip the cell;
   *   - a value to store it in place of the proposed one (coerce/clamp);
   *   - `undefined` to accept the proposed value unchanged (store an empty value by returning
   *     `null` instead).
   * Undo/redo replay already-accepted values and do not run the hook.
   */
  onBeforeCellCommit?: (params: BeforeCellCommitParams<TData>) => unknown;
  /**
   * External filter, part one: return true while the application's own filter is active (a
   * toolbar outside the grid, a route parameter …). Asked at every filter pass; while it returns
   * true, `doesExternalFilterPass` decides for each data row, ANDed with the column filters and the
   * quick filter. After the application's filter state changes, call `api.refreshExternalFilter()`
   * so the grid filters again. Client-side row model only (the server-side model warns once and
   * leaves the filter to the data source). Read once; the React and Angular bindings call the
   * latest prop/input.
   */
  isExternalFilterPresent?: () => boolean;
  /**
   * External filter, part two: whether a data row passes the application's filter. Called for each
   * data row (never group rows — a group's visibility follows its surviving leaves, as for every
   * filter) while `isExternalFilterPresent()` returns true.
   */
  doesExternalFilterPass?: (node: IRowNode<TData>) => boolean;
  /**
   * Decide what a fill writes into each target cell, for series the grid cannot know — fiscal
   * periods, business days, ordered enumerations, codes with rules, values derived from the row.
   * Called once per target cell on every fill path (handle drag, double-click, `Ctrl/Cmd+D` /
   * `Ctrl/Cmd+R`, the body menu's fill items and redo) with the line's source values, the cell's
   * position in the pattern, and the value the grid would write on its own. Return:
   *   - nothing (`undefined`, `null`, or an object without `value`) to keep the grid's value, which
   *     still crosses column types and runs the target's parser as a plain fill would;
   *   - `{ value }` to write that value as the target cell's stored value — it does not run the
   *     column parser, but still passes `onBeforeCellCommit` and the no-op check; `null` is the blank;
   *   - `{ skipCell: true }` to leave the cell untouched; it keeps its place in the pattern.
   * Also consulted when the grid checks whether a fill would write anything (to show or hide the
   * body menu's fill items), so keep it free of side effects.
   */
  fillOperation?: (params: FillOperationParams<TData>) => FillOperationResult | null | undefined | void;
  /**
   * Decide where Tab and Shift+Tab go. Called when Tab commits a cell editor (unless
   * `moveAfterEdit` is false), and when Tab is pressed on the active cell outside an editor. Return:
   *   - a cell to move there: while editing its editor opens too, if the cell is editable;
   *   - `null` to not move. While editing, the commit stands and the cursor stays; outside an
   *     editor, Tab leaves the grid;
   *   - nothing (`undefined`) for the default: `nextCell` while editing, leaving the grid otherwise.
   *
   * `({ nextCell }) => nextCell` makes Tab walk the cells outside an editor too, and still leaves
   * the grid after the last cell. Always leave a way out: a callback that never returns `null` or
   * `undefined` outside an editor traps keyboard users in the grid.
   */
  tabToNextCell?: (params: TabToNextCellParams) => CellRef | null | undefined | void;
  /**
   * Decide where a plain arrow key goes. Not called for Shift+arrow (extends the range),
   * Ctrl/Cmd+arrow (jumps a block), or inside an editor. Return a cell to move there, `null` to stay
   * put, or nothing (`undefined`) for the default, which on the top row includes ArrowUp entering
   * the header. A cell that is not on view, or cannot hold the cursor, is ignored and nothing moves.
   */
  navigateToNextCell?: (params: NavigateToNextCellParams) => CellRef | null | undefined | void;
  /**
   * Called when a cell edit is committed with a new value. Convenience wrapper over the
   * `editingChanged` event (state "committed").
   */
  onCellValueChanged?: (params: CellValueChangedParams) => void;
  /**
   * Called when the selection changes. Convenience wrapper over the `selectionChanged` event.
   */
  onSelectionChanged?: (params: GridEventSelectionChangedParams) => void;
  /**
   * Called when the sort changes (a column is sorted, re-sorted, or cleared), with the new sort
   * model. Convenience wrapper over the `sortChanged` event.
   */
  onSortChanged?: (params: SortChangedParams) => void;
  /**
   * Called whenever the column layout or column-level model changes — definitions, state restores,
   * pinning, visibility, order, sort, filter, grouping, pivot, added columns (`params.reason` says
   * which). Convenience wrapper over the `columnsChanged` event. `params.source` is `"user"` for a
   * gesture made through the grid's UI (header drag, click or keyboard; column menu; column panel;
   * toolbar) and `"api"` for everything else — `IGridAPI` calls, saved-view and column-state
   * restores, `columnDefs` updates — so persisting column state only on `"user"` changes saves what
   * the user did without echoing the application's own restores. Width changes are not reported
   * here; they arrive on the `columnWidthsChanged` event, which carries the same `source`.
   */
  onColumnsChanged?: (params: GridEventColumnsChangedParams) => void;
  /**
   * Called when pagination may have changed — page index, page size, total row or page count,
   * whether the total is known, or pagination being turned on or off. Convenience wrapper over the
   * `paginationChanged` event; the payload is `api.getPaginationInfo()`. It also fires after
   * operations that leave every field as it was (a re-sort, a regroup), so compare with the
   * previous payload when only real changes matter.
   */
  onPaginationChanged?: (params: GridEventPaginationChangedParams) => void;
  /**
   * Called when a row-model request fails — the server-side data source rejected it, or the grid
   * refused what it returned (`params.code` is `"row_model_error"`; `params.details` holds what
   * failed). Convenience wrapper over the `error` event. This is an additional notification, not a
   * handler: the grid's own handling is unchanged (the loading overlay comes down and the failed
   * block stays requestable, so the next scroll there or `refreshServerSideData` retries it).
   * Failures of requests a newer one has superseded are not reported.
   */
  onError?: (params: GridEventErrorParams) => void;
  /**
   * Called when the effective row filter changes — column-filter model edits, quick-filter
   * changes, and columnDefs updates that drop an active filter. Convenience wrapper over the
   * canonical `filterChanged` event.
   */
  onFilterChanged?: (params: GridEventFilterChangedParams) => void;
  /**
   * Called when the quick filter's find state changes — the search text, the match count, or which
   * match is active (`quickFilter.behavior: "find"` only). Convenience wrapper over the
   * `quickFilterFindChanged` event; use it to render an app-owned match counter.
   */
  onQuickFilterFindChanged?: (params: GridEventQuickFilterFindChangedParams) => void;
  /**
   * Called when the undo/redo stacks move — a step recorded, undone, redone, or the history
   * cleared. Convenience wrapper over the `historyChanged` event; the payload carries
   * `canUndo`/`canRedo`/`undoDepth`/`redoDepth`, so undo/redo toolbar buttons can bind to it
   * instead of polling `api.canUndo()`.
   */
  onHistoryChanged?: (params: GridEventHistoryChangedParams) => void;
  /**
   * Called when column widths change — a resize-handle drag (`final: false` per pointer move, then
   * one `final: true`), a double-click or API autosize, a fit after data or grouping changes.
   * Convenience wrapper over the `columnWidthsChanged` event; persist widths when `params.final` is
   * true, and only for `params.source === "user"` to skip the grid's own adjustments.
   */
  onColumnWidthsChanged?: (params: GridEventColumnWidthsChangedParams) => void;
  /**
   * Called as a cell editor moves through its lifecycle: `started`, `committed`, `rejected`
   * (refused by `onBeforeCellCommit` or the column's parser), `cancelled`, `stopped`. Convenience
   * wrapper over the `editingChanged` event. For "a stored value changed" on every write path
   * (paste, fill, undo included) use `onCellValueChanged` instead.
   */
  onEditingChanged?: (params: GridEventEditingChangedParams) => void;
  /**
   * Called when the body cursor (the focused cell) moves or clears, with the previous and next
   * cell. Convenience wrapper over the `focusChanged` event.
   */
  onFocusChanged?: (params: GridEventFocusChangedParams) => void;
  /**
   * Called when the header keyboard cursor moves, enters or leaves the header. Convenience wrapper
   * over the `headerFocusChanged` event (separate from `onFocusChanged`: the two positions are
   * mutually exclusive).
   */
  onHeaderFocusChanged?: (params: GridEventHeaderFocusChangedParams) => void;
  /**
   * Called when the displayed rows were re-laid out — new data, a transaction, grouping or
   * expansion, a page or server-side block, a column change that re-lays every row. Convenience
   * wrapper over the low-level `rowsChanged` event the renderer repaints from; prefer
   * `onRowDataUpdated` for "the data changed" and `onRowGroupOpened` for expansion.
   */
  onRowsChanged?: (params: GridEventRowsChangedParams) => void;
  /**
   * Called when pivot mode is toggled or the pivot column set changes. Convenience wrapper over
   * the `pivotChanged` event.
   */
  onPivotChanged?: (params: GridEventPivotChangedParams) => void;
  /**
   * Called when the generated pivot columns start or stop being truncated by `maxPivotColumns`, or
   * the number dropped changes. Convenience wrapper over the latched `pivotColumnLimitReached`
   * event — show a notice while `params.limited`.
   */
  onPivotColumnLimitReached?: (params: GridEventPivotColumnLimitReachedParams) => void;
  /**
   * Called when the row model re-derived its view (`params.reason`: init, data, filter, an API
   * change …). Convenience wrapper over the `modelUpdated` event.
   */
  onModelUpdated?: (params: GridEventModelUpdatedParams) => void;
  /**
   * Convenience wrapper over the `viewportChanged` event, which the grid emits once when it
   * initialises. To follow scrolling use `onBodyScroll`.
   */
  onViewportChanged?: (params: GridEventViewportChangedParams) => void;
  /**
   * Called when cells need repainting — values written, formats or styles changed, an edit
   * committed, a refresh — with the affected row and column ids. Convenience wrapper over the
   * low-level `cellsChanged` event; for value changes alone prefer `onCellValueChanged`.
   */
  onCellsChanged?: (params: GridEventCellsChangedParams) => void;
  /**
   * Called when the aggregate (footer) values or model change — the aggregate model, its scope,
   * the rows or columns under it, or a server-side aggregate response. Convenience wrapper over the
   * `aggregateChanged` event.
   */
  onAggregateChanged?: (params: GridEventAggregateChangedParams) => void;
  /**
   * Called when the overlay is shown or taken down — `"loading"` when a row-model request starts
   * or the API shows it, `"noRows"` when the API shows the no-rows overlay, `"none"` when a request
   * settles or the API hides it. Convenience wrapper over the `overlayShow` event.
   */
  onOverlayShow?: (params: GridEventOverlayShowParams) => void;
  /**
   * Called when a body, header or grid-UI tooltip opens. Convenience wrapper over the
   * `tooltipShow` event.
   */
  onTooltipShow?: (params: GridEventTooltipParams) => void;
  /**
   * Called when a tooltip closes. Convenience wrapper over the `tooltipHide` event.
   */
  onTooltipHide?: (params: GridEventTooltipParams) => void;
  /**
   * Called when a cell's ActionFrame opens or closes. Convenience wrapper over the
   * `actionFrameChanged` event.
   */
  onActionFrameChanged?: (params: GridEventActionFrameParams) => void;
  /**
   * Called when the tree-data keyboard navigation mode switches (API, shortcut or options).
   * Convenience wrapper over the `keyboardNavigationModeChanged` event.
   */
  onKeyboardNavigationModeChanged?: (params: GridEventKeyboardNavigationModeChangedParams) => void;
  /**
   * Called when row groups or tree nodes are expanded or collapsed — once per chevron click,
   * keyboard command or API call, after the view is rebuilt, listing only the rows whose state
   * changed (`params.groupIds`) and the state they are now in (`params.expanded`). `params.source`
   * is `"user"` for the chevron and the tree keyboard shortcuts, `"api"` otherwise. Convenience
   * wrapper over the `rowGroupOpened` event.
   */
  onRowGroupOpened?: (params: GridEventRowGroupOpenedParams) => void;
  /**
   * Called when column groups are opened or closed — the header expander (`params.source:
   * "user"`) or `api.setColumnGroupState` / a saved-view restore (`"api"`); one call per
   * direction, changed groups only. Convenience wrapper over the `columnGroupOpened` event.
   */
  onColumnGroupOpened?: (params: GridEventColumnGroupOpenedParams) => void;
  /**
   * Called once per grid, after the first paint that shows at least one row — later, when the rows
   * arrive, for a grid created empty or waiting on the server; never for a grid that stays empty.
   * Convenience wrapper over the `firstDataRendered` event; the place for work that needs painted
   * rows (sizing to content, scrolling to a row).
   */
  onFirstDataRendered?: (params: GridEventFirstDataRenderedParams) => void;
  /**
   * Called when the row data changes: a `rowData` update / `setRowData` (`params.reason:
   * "rowData"`), `applyTransaction` or a flushed `applyTransactionAsync` batch (`"transaction"`),
   * or a server-side block load or purge (`"serverSide"`). Not called for sorting, filtering or
   * grouping. Convenience wrapper over the `rowDataUpdated` event.
   */
  onRowDataUpdated?: (params: GridEventRowDataUpdatedParams) => void;
  /**
   * Called on every body scroll tick with the vertical offset, the centre section's horizontal
   * offset and which of them moved. Convenience wrapper over the `bodyScroll` event; keep the
   * handler cheap — it runs for every scroll event the browser fires.
   */
  onBodyScroll?: (params: GridEventBodyScrollParams) => void;
  /** Called when a row drag begins. Convenience wrapper over the `rowDragStart` event. */
  onRowDragStart?: (params: GridEventRowDragStartParams) => void;
  /**
   * Called when a row drag's drop target changes (not on every pointer move). Convenience wrapper
   * over the `rowDragMove` event.
   */
  onRowDragMove?: (params: GridEventRowDragMoveParams) => void;
  /**
   * Called when rows are dropped, or moved with the keyboard shortcut (Alt+Arrow Up/Down). With
   * `rowDragManaged` the grid has already moved them; without it, move them here (for example by
   * reordering your `rowData`). Convenience wrapper over the `rowDragEnd` event.
   */
  onRowDragEnd?: (params: GridEventRowDragEndParams) => void;
  /** Called when a row drag ends without a drop. Convenience wrapper over the `rowDragCancel` event. */
  onRowDragCancel?: (params: GridEventRowDragCancelParams) => void;
  /**
   * Let the grid reorder rows when they are dropped (or moved with Alt+Arrow Up/Down), through the
   * same rules as `api.moveRows`: rows a filter hides stay put, and an active sort is cleared while
   * the order on screen is kept. Without it (the default) a drop only fires `rowDragEnd`, and the
   * application moves the rows itself. Client-side row model with flat data only: while grouped,
   * pivoted or showing tree data, or on the server-side row model, a managed drop is refused (the
   * drag shows the not-allowed cursor). Rows are dragged by the grip in a column with
   * `ColDef.rowDrag`. An application that passes `rowData` should keep its array in step from
   * `rowDragEnd` or `rowDataUpdated` (`reason: "rowMove"`): a later `rowData` in the old order puts
   * the rows back. Default `false`.
   */
  rowDragManaged?: boolean;
  /**
   * Dragging a selected row drags every selected row that is displayed, as one block in displayed
   * order. Dragging an unselected row drags that row only. Default `false`.
   */
  rowDragMultiRow?: boolean;
  /**
   * Per-row gate on row dragging: return `false` and the row shows no grip, cannot be dragged and
   * is not moved by the keyboard shortcut. It can still be a drop target.
   */
  isRowDraggable?: (node: IRowNode<TData>) => boolean;
  /**
   * Accessible name for the grid, applied as `aria-label` on the element carrying `role="grid"`.
   *
   * A grid is required to have an accessible name, and the host page cannot supply one from
   * outside: the element with `role="grid"` is created by the renderer *inside* the container the
   * application owns, so labelling the container does not name the grid. Something short and
   * distinguishing is what a screen-reader user hears on entering it ("Open invoices").
   *
   * Prefer `ariaLabelledBy` when a visible heading already names the grid.
   */
  ariaLabel?: string;
  /**
   * Accessible name for the grid taken from other elements' text, applied as `aria-labelledby` on
   * the element carrying `role="grid"`. Space-separated ids, which must exist in the same document
   * (typically a visible heading above the grid). Takes precedence over `ariaLabel` when both are
   * set, matching how the two attributes resolve in ARIA.
   */
  ariaLabelledBy?: string;
  /**
   * When true, the active (focused) cell is drawn with a distinct outline
   * (`--pte-active-cell-border-color`) so it stands out inside a larger range selection.
   * Defaults to false.
   */
  highlightActiveCell?: boolean;
  /**
   * When true, clicking a row's row-number cell selects that row (Ctrl/Cmd+click toggles,
   * Shift+click extends a range). Requires the row-number column (`rowNumbers`). Defaults to false.
   *
   * Keyboard row selection (Enter/Space on a row-number or checkbox cell) rides on the body
   * keyboard cursor, so it additionally requires `cellSelection: true`; with cell selection off,
   * row selection is mouse-only.
   */
  rowSelection?: boolean | RowSelectionOptions;
  /**
   * Per-row gate on row selection. Called with the row node; return `false` to make that row
   * unselectable through every route — checkbox click, Enter/Space, Shift ranges (the row is
   * skipped inside the range), row-number gestures, select-all, and `api.selectRowsById`. The grid
   * paints the row's selection checkbox disabled (`pte-checkbox-cell-disabled`, `aria-disabled`),
   * and right-clicking the disabled checkbox cell no longer opens the grid's body menu (the
   * gesture exists to check the row and act on it) — the browser's native menu appears instead;
   * the row's other cells keep their menus. Styling the rest of the row is the application's job.
   *
   * Selection only: the row remains a fully live data row — the keyboard cursor still lands on it
   * and its cells stay selectable, editable, and copyable. Rows already selected when the predicate
   * starts returning `false` (a data update, or swapping the predicate via `updateGridOptions`)
   * are deselected. On the server-side row model, rows not yet loaded cannot be evaluated and are
   * treated as selectable until they load.
   */
  isRowSelectable?: (node: IRowNode<TData>) => boolean;
  /**
   * Controls how body cells can be interacted with — by mouse and keyboard alike:
   * - `true` (default): clicking a cell selects/focuses it (grid selection); enables range
   *   selection, keyboard navigation, and double-click editing.
   * - `false`: cells are inert — clicks neither select nor focus a cell, the keyboard cursor cannot
   *   enter the body (which also disables keyboard editing, clipboard shortcuts, and keyboard row
   *   selection), and double-click editing is off. Native text selection stays suppressed (nothing
   *   is selectable).
   * - `"text"`: reverts to plain-HTML-table behavior — grid cell selection is off exactly as with
   *   `false`, but the browser's native text selection is enabled so users can select and copy cell
   *   text with the mouse.
   *
   * Header interactions are unaffected: sorting, column menus, and the header keyboard cursor stay
   * on (see `headerKeyboardNavigation`).
   */
  cellSelection?: CellSelectionMode;
  /**
   * When true, a cell range can be extended by dragging the mouse or with Shift+Arrow / Shift+click.
   * When false, selection stays a single cell (mouse drag and keyboard/mouse range-extension are
   * ignored); plain click and arrow navigation still work. Requires `cellSelection`. Defaults to true.
   */
  rangeSelection?: boolean;
  /**
   * The spreadsheet fill handle: a small square on the bottom-right corner of the cell selection
   * that drags to copy the selection into the cells below, above, left, or right of it — one
   * direction per drag, decided by where the pointer goes. While dragging, the cells about to be
   * written show a dashed outline; releasing writes them as one undoable step (`cellValueChanged`
   * reports `source: "fill"`) and extends the selection over the result. `Ctrl/Cmd+D` fills the
   * selection down from its first row and `Ctrl/Cmd+R` fills it right from its first column
   * (a single cell takes the value above or to its left), always by copying.
   *
   * Values are written as stored, without re-parsing, when the target column has the same `type`
   * as the column they came from — always the case when filling down or up. Into a column of a
   * different type the value's text goes through that column's `valueParser`, exactly as a paste
   * would. `onBeforeCellCommit` runs for every cell; non-editable cells, group rows, and rows not
   * yet loaded are skipped and keep their place in the pattern.
   *
   * Shown only on body rows (a selection that reaches into a pinned band has no handle) and only
   * while the selection covers at least one editable column; requires `cellSelection: true`.
   * `true` (default) is `{ mode: "auto", direction: "xy" }`; see {@link FillHandleOptions}.
   */
  fillHandle?: boolean | FillHandleOptions;
  /**
   * Show a floating filter row under the header: one input per filterable column, bound to that
   * column's filter model, so a filter can be typed without opening the column menu. A column opts
   * out with `ColDef.floatingFilter: false`. Defaults to false. Can be changed on a mounted grid.
   */
  floatingFilter?: boolean;
  /** Clipboard behaviour: delimiter, header copying and per-cell transforms. See {@link ClipboardOptions}. */
  clipboard?: ClipboardOptions<TData>;
  /**
   * When true, clicking a column header selects that column (Ctrl/Cmd+click toggles). When false,
   * header clicks no longer select the column; sorting (Shift+click / sort affordances), the column
   * menu, and filtering are unaffected. Defaults to true.
   */
  columnSelection?: boolean;
  /**
   * When true (default), the column header row takes part in keyboard navigation: focus entering
   * the grid seeds the header cursor, ArrowUp from the top row moves into the header, and clicking
   * a header cell places the cursor there. When false, the header keyboard cursor is disabled
   * entirely, making header actions (sort, column selection, menu, filter) mouse-only — which also
   * makes them unreachable for keyboard and assistive-technology users, so leave this on unless the
   * grid is deliberately inert. With this false and `cellSelection` not `true`, the grid claims no
   * navigation keys at all, freeing them for application shortcuts.
   */
  headerKeyboardNavigation?: boolean;
  /**
   * When true, the column header buttons (menu ⋮ and filter) stay hidden until the pointer hovers
   * (or keyboard-focuses) the header cell, then fade in — keeping headers clean until needed. When
   * false (default), the buttons are always visible. An active filter's button stays visible
   * regardless, so a filtered column is never silently hidden.
   */
  showColumnButtonsOnHover?: boolean;
  /**
   * Controls the body (right-click) context menu:
   * - `true` / omitted (default): show the grid's default body menu (Copy, Export, …).
   * - `false`: the grid does not open a menu and does not intercept the event, so the browser's
   *   native context menu appears.
   * - a function: called with the menu context and the default items; return the items to show
   *   (return `[]` to show nothing while still suppressing the native menu). The context's `node`,
   *   `isGroup`, `isFullWidth` and `groupDisplayType` tell a group row (which opens the menu in
   *   every display mode) from a leaf row.
   */
  bodyContextMenu?: boolean | BodyContextMenuGetter;
  /**
   * Controls the column menu when it targets several selected columns at once, where the built-in
   * items act on the whole set and no single column's `ColDef.columnMenu` applies:
   * - omitted (default): the grid's built-in multi-column items.
   * - a function: called with the built-in items and the columns they act on; return the items to
   *   show, or `[]` for no menu. Framework menu adapters still run afterwards and may add items.
   * - `false`: no multi-column menu, and no adapter runs either.
   *
   * Note what `false` cannot do, unlike `ColDef.columnMenu: false`. Whether a menu is
   * multi-column is only known once it is being opened, after the grid has already claimed the
   * gesture — so a right-click with several columns selected shows no menu at all rather than
   * falling back to the browser's, and the ⋮ button stays visible but does nothing while a
   * multi-selection is active. Suppress the entry points per column if that matters.
   *
   * Selecting a column group expands it to its leaves, so right-clicking a group header with more
   * than one visible leaf opens a multi-column menu and reaches this option.
   */
  multiColumnMenu?: false | MultiColumnMenuItemsGetter;
  /**
   * When true, clicking the row-number column header toggles selection of all rows in the current
   * view (consistent with clicking any other header cell). Requires both the row-number column
   * (`rowNumbers`) and `rowSelection`. Defaults to false.
   */
  selectAllRowsOnHeaderClick?: boolean;
  /**
   * Scope of select-all operations (the row-number header click, `api.selectAllRows()`, and
   * `api.areAllRowsSelected()`): "filtered" (default) covers every selectable data row that
   * passes the current filters — all pages; "page" covers only the current page's view. On the
   * server-side row model "filtered" selects every row the server's query returns, as a select-all
   * state (see `api.getRowSelectionState()`).
   */
  selectAllScope?: "page" | "filtered";
  /**
   * What happens to the row selection when the filter / sort / quick-filter model changes:
   * "clear" (default) discards it; "keep" retains the selected row ids — selection is id-based,
   * so it survives rows moving pages or leaving the filtered view.
   *
   * The cell selection follows the same setting. "clear" drops it; "keep" (client-side row model)
   * moves it along with its rows: the cell cursor stays on its row while that row is on the current
   * page, and a cell range stays while its rows are still next to each other with the same rows at
   * its ends. Otherwise the range shrinks to the cursor's cell, or clears when that row is gone. A
   * range that reaches into a pinned band is always cleared.
   */
  selectionPersistence?: "clear" | "keep";
  /**
   * Which model changes reset pagination to the first page. Defaults to `[]`: no change resets
   * the page — the grid keeps the current page and, when the change shrinks the row count past
   * it, clamps to the last page (client-side row model; the server-side model snaps back once
   * the total count is known). Add "filter" (column-filter model edits), "quickFilter", and/or
   * "sort" to restore jump-to-page-1 for that trigger.
   */
  resetPageOn?: ResetPageTrigger[];
  /**
   * Rows per page. Defaults to 100. Updatable: a new value re-pages the rows and returns to the
   * first page (as `api.setPageSize` does); passing the size already in force changes nothing.
   * A size missing from {@link pageSizes} is added to the selector. Ignored while
   * {@link paginationAutoPageSize} is on.
   */
  pageSize?: number;
  /**
   * The sizes the footer's rows-per-page selector offers. Defaults to `[25, 50, 100]`. Updatable;
   * the current page size is always offered.
   */
  pageSizes?: number[];
  /**
   * Size each page to the rows that fit the body: `floor(body height / rowHeight)`, at least 1,
   * recomputed whenever the body changes height. With `getRowHeight` the grid-wide `rowHeight` is
   * used, so variable-height rows may not fill (or may overflow) the body exactly. While it is on
   * the footer's rows-per-page selector is hidden and `pageSize` / `api.setPageSize` are ignored.
   * A resize keeps the page's first row on the new page. Defaults to false. Updatable.
   */
  paginationAutoPageSize?: boolean;
  serverSideBlockSize?: number;
  /**
   * Server-side row model: the most row blocks kept in memory. Blocks beyond that are evicted
   * least-recently-used first, never the ones in or next to the viewport, and are fetched again
   * when scrolled back to. Blocks holding an expanded group row or tree parent, or still loading,
   * also stay (they count toward the limit), so the cache can briefly exceed it. Blocks the grid is
   * still loading for the current request window are never evicted either: the first page after a
   * load, sort or filter, or the rows a page change or an expand needs. When that window holds more
   * blocks than the limit, the cache exceeds the limit until the window has loaded, then evicts back
   * down. A value below 1 is treated as 1. Unset (the default) keeps every block until a purge, as
   * before. Creation-only.
   */
  serverSideMaxBlocks?: number;
  rowModelType?: RowModelType;
  serverSideDataSource?: IServerSideDataSource;
  /**
   * Where whole-dataset footer totals (aggregate scope "all") come from on the server-side row
   * model. Optional: a data source that implements its own `getAggregates` is used without this.
   * When both exist this one wins. With neither, "Entire dataset" is unavailable — the scope stays
   * at "page" and the footer says so (see `paginationControls.aggregateScope`).
   */
  serverSideAggregationSource?: IServerSideDataSource["getAggregates"];
  /**
   * Server-side grouping: reads a group row's leaf-descendant count (the "(N)" badge next to the
   * group label) off the row object the data source returned — typically a `COUNT(*)` field of the
   * GROUP BY result. Return null/undefined to omit the badge. Server-side row model only; the
   * client-side model counts descendants itself.
   */
  getGroupChildCount?: (row: any) => number | null | undefined;
  /**
   * The count a group row shows in parentheses after its label — on screen, on copy, and in both
   * exports, which always agree. Defaults to true: the group's row count (the "(N)" badge). `false`
   * shows no count anywhere. A function decides per group: whatever it returns is written inside
   * the parentheses (a number, or a string such as "12.5 FTE" — a headcount rather than a row
   * count, say), and null/undefined leaves that group's count out. Tree rows never show a count.
   * Live: `updateGridOptions({ groupChildCount })` repaints the group rows.
   */
  groupChildCount?: boolean | GroupChildCountGetter<TData>;
  /**
   * Adds a footer (subtotal) row to every expanded group: `"bottom"` after the group's last row,
   * `"top"` directly under its header. The footer repeats the group's aggregates column by column
   * under a "Total <group>" label, so in `groupDisplayType: "groupRows"` — where the header is one
   * spanning cell — it is where the per-column totals become visible. A collapsed group shows no
   * footer (its header already carries the totals). Footers are view rows: they count toward
   * pagination and row numbers, and the cell cursor stops on them where it stops on group rows
   * (`groupRowsSelectable`), but they are never selected, edited, docked by `groupRowsSticky`
   * or exported (the Excel export writes its own SUBTOTAL rows; CSV writes leaves only).
   * Undefined (default) adds none. Client-side row grouping only: tree data and pivot mode ignore
   * it, and the server-side row model warns once and ignores it. Live:
   * `updateGridOptions({ groupTotalRow })`.
   */
  groupTotalRow?: GroupTotalRowPosition;
  /**
   * Adds one grand-total row over every filtered row (not just the current page) at the start
   * (`"top"`) or end (`"bottom"`) of a grouped view, labelled "Grand Total". It follows the same
   * rules as `groupTotalRow` footers, scrolls with the body (the aggregate footer bar stays the
   * pinned alternative) and needs a row grouping to appear. Undefined (default) adds none.
   * Client-side row model only. Live: `updateGridOptions({ grandTotalRow })`.
   */
  grandTotalRow?: GroupTotalRowPosition;
  /**
   * The label of a footer row (`groupTotalRow`, `grandTotalRow`), shown in the group column — the
   * auto-group column, the level's own column in `"multipleColumns"`, or the first column after
   * the row-number / checkbox columns in `"groupRows"` — and written by copy. Defaults to
   * "Total <group label>" (the group's label without its count) and "Grand Total". Live:
   * `updateGridOptions({ groupTotalRowLabel })` repaints the rows.
   */
  groupTotalRowLabel?: (params: GroupTotalRowLabelParams<TData>) => string;
  /**
   * Custom aggregate functions by name. A name here can be used wherever an aggregate type is
   * accepted: `ColDef.aggFunc`, `api.setAggregates`, the aggregate menus (which list them after
   * the built-ins), saved views and pivot measures. On the server-side row model the server
   * computes every aggregate, so any name is sent unchanged and an entry here only lists it in the
   * menus. Read at creation.
   */
  aggFuncs?: Record<string, AggregateFunction<TData>>;
  /**
   * Tooltip shown on the pagination page selector while the total row count is provisional — when
   * a server-side listing has not reported `totalRows` and its end has not been reached yet, the
   * page count renders with a "+" suffix (e.g. "3 of 12+") and carries this tooltip. Defaults to
   * "More rows may exist on the server; the total updates as they load".
   */
  paginationUnknownTotalTooltip?: string;
  /**
   * When true, every data refresh (after the first) recomputes column widths
   * from the new data and updates affected widths in place. When false, column
   * widths are computed only on the first data load and stay fixed thereafter.
   * Defaults to true for server-side row models, false for client-side. Updatable: a change takes
   * effect from the next data refresh, and unset returns to that default. `api.autoSizeColumns`
   * re-measures on demand.
   */
  autosizeColumnsOnDataChange?: boolean;
  /**
   * When true, clicking inside the grid body but outside any row clears the
   * current selection (cell range, row selection, and column selection).
   * Defaults to true.
   */
  clearSelectionOnBodyClick?: boolean;
  /**
   * Maximum number of undoable edit steps kept in history (one step = one edit / paste / cut).
   * Older steps are dropped once the limit is exceeded. Defaults to 100. Set to 0 to disable
   * undo/redo entirely. Negative or undefined falls back to the default.
   */
  undoLimit?: number;
  /**
   * How a mouse gesture starts editing an editable cell: "doubleClick" (default), "singleClick"
   * (select + edit on one click), or "none" (no mouse edit trigger). Keyboard triggers are governed
   * by `suppressKeyboardEdit`. Non-editable columns and group rows never enter edit regardless.
   */
  editTrigger?: EditTrigger;
  /**
   * When true, the grid never writes committed edits into your row objects — the application owns
   * the write-back. Every user write path (editor commit, `setCellValue`, paste/cut/clear) still
   * runs the full pipeline — `valueParser`, `onBeforeCellCommit`, `editingChanged`, and
   * `cellValueChanged` with `oldValue`/`value`/`source` — but the row data is left untouched and
   * nothing enters undo history (undo/redo have nothing to replay; drive changes through your
   * store instead). Handle `onCellValueChanged` and feed the accepted value back via your own
   * state update (`rowData` or `applyTransaction`). Built for immutable-store consumers; see also
   * the editing guide's "Edits write into your row objects" note. Defaults to false.
   */
  readOnlyEdit?: boolean;
  /**
   * Initial sort applied once when the grid first sets up its columns — an ordered list of
   * `{ colId, dir }` (first = primary sort). Per-column `ColDef.sort` / `sortIndex` take precedence:
   * a column with its own `sort` keeps that, and `initialSort` only fills columns not covered that
   * way. Not kept in sync with later user sorting. Client-side row model.
   */
  initialSort?: InitialSortItem[];
  /**
   * Initial filter applied once when the grid first sets up its columns — the same entries
   * `api.setFilterModel` takes (`{ colId, filters, join }`). A column's own `ColDef.initialFilter`
   * takes precedence; unknown columns and `filter: false` columns are skipped. Not kept in sync with
   * later filter changes. The server-side row model sends it with the first rows request.
   */
  initialFilterModel?: GridViewFilterState[];
  /**
   * When the multi-column sort priority number is shown on the sort icon: "multi" (default — only
   * when 2+ columns are sorted), "always" (whenever a column is sorted), or "never".
   */
  showSortPriority?: ShowSortPriority;
  /**
   * When true, cells of pinned rows can be edited: application-pinned top/bottom data rows
   * (`pinnedTopRowData` / `pinnedBottomRowData`) and pinned tree-data parent rows. Synthetic group
   * headers are never editable regardless. Edits to application-pinned rows write directly into
   * the provided row data objects (they live outside the row model). Defaults to false.
   */
  pinnedRowsEditable?: boolean;
  /**
   * When true, the body context menu offers "Pin row" (to top / to bottom) and "Unpin row" for the
   * rows owning the selected cells: a single-cell selection targets its owning row, a row selection
   * targets the selected rows, and a cell range targets every row the range covers (including group
   * header rows). Right-clicking outside the selection targets the clicked row only. Pinning uses
   * the same mechanism as {@link IGridAPI.setRowPinned}; a menu unpin overrides rows pinned by
   * {@link GridOptions.isRowPinned}. Application-supplied band rows (`pinnedTopRowData` /
   * `pinnedBottomRowData`) are application-owned and never targeted. Defaults to false.
   */
  rowPinningMenu?: boolean;
  /**
   * Adds Insert → "1 row above" / "1 row below" to row-number context menus. The option is
   * intentionally absent by default and only applies to client-side model rows. `createRow`
   * supplies the new row; `canInsert` can conditionally hide either direction.
   */
  rowInsertionMenu?: RowInsertionMenuOptions<TData>;
  /**
   * When true, the keyboard edit triggers (F2 / Enter to edit the focused cell, and type-to-edit on
   * a printable key) are disabled. Navigation and clipboard shortcuts are unaffected. Combine with
   * `editTrigger: "none"` for fully API-only editing. Defaults to false.
   */
  suppressKeyboardEdit?: boolean;
  /**
   * When true, only type-to-edit (opening the editor by typing a printable character on the focused
   * cell) is disabled; F2 / Enter still start editing. Useful to prevent accidental edits from stray
   * keystrokes while keeping an explicit keyboard trigger. Implied by `suppressKeyboardEdit`.
   * Defaults to false.
   */
  suppressTypeToEdit?: boolean;
  /**
   * When true (default), committing an edit with Enter or Tab moves on. Enter moves the active cell
   * down (Shift+Enter up). Tab moves to the next editable cell, wrapping to the following rows, and
   * opens its editor (Shift+Tab goes back); with `suppressKeyboardEdit` it moves there without
   * opening. When no editable cell is left the cursor stays on the edited one. `tabToNextCell`
   * changes where Tab goes. When false, Enter/Tab commit in place without moving. (Multiline/textarea
   * editors keep Enter for newlines; Ctrl/Cmd+Enter commits.)
   */
  moveAfterEdit?: boolean;
  /**
   * When true (default), an open cell editor commits its value when it loses focus (e.g. clicking
   * elsewhere). When false, losing focus is ignored and the editor stays open until an explicit
   * commit (Enter/Tab) or cancel (Escape). A blur commit the column's parser or
   * `onBeforeCellCommit` refuses leaves the editor open and invalid, and takes focus back into it
   * when focus went elsewhere in the grid (focus that left the grid is left where it went); Escape
   * cancels.
   */
  commitOnBlur?: boolean;
  /**
   * When true (default), committing a cell edit re-runs the active sort and/or filter if the
   * edited column participates in them — so an edited row moves to its correct sorted position or
   * drops out of a filtered view. Set to false to keep edited rows in place until the next
   * explicit sort/filter. Client-side row model only (no-op for server-side).
   */
  reevaluateOnEdit?: boolean;
  /**
   * How grouped rows are laid out. Defaults to "singleColumn".
   */
  groupDisplayType?: GroupDisplayType;
  /**
   * Definition for the auto-generated group column shown in `groupDisplayType: "singleColumn"`.
   * It is a regular column: label, width, pinning, sorting, moving, resizing, visibility, and other
   * ordinary column options apply. Defaults to an unpinned, movable, resizable, sortable column
   * labelled "Group". Sorting it orders the group buckets at every grouping level (client-side row
   * model; on the server-side row model the sort is forwarded to the data source keyed by the
   * internal group column id). Identity and grouping-machinery fields (`colId`, `key`, `children`,
   * `groupable`, `aggregatable`, `filter`) are grid-owned and cannot be overridden.
   */
  groupColumnDef?: Partial<ColDef<TData>>;
  /**
   * Depth to which groups start expanded when a grouping is first applied. 0 (default) leaves all
   * groups collapsed; a value of N expands the first N levels; -1 expands all levels. Per-group
   * expansion state set by the user afterwards takes precedence.
   */
  groupDefaultExpanded?: number;
  /**
   * How sorts propagate through grouped rows: "local" (default) confines each sort to its own
   * grouping level or leaf rows; "hierarchy" lets grouped-column sorts reorder ancestor groups;
   * "global" lets any sort reorder groups from the globally sorted leaf order. Client-side only;
   * the server-side row model always behaves as "local" (per-listing requests carry no
   * cross-level ordering context).
   */
  groupSortMode?: GroupSortMode;
  /**
   * Start the grid in pivot mode. Rows display as the row-group tree (leaf rows never show) and
   * the header is generated from data: one nested column group per distinct value of each pivot
   * column, one value leaf per aggregated column. Non-participating source columns are hidden
   * while pivoted (they return exactly on exit). Toggle at runtime with `api.setPivotMode` or the
   * `pivotModeSet` action. Client-side row model only; mutually exclusive with tree data.
   */
  pivotMode?: boolean;
  /**
   * Columns to pivot on, in level order (outermost first), by colId. Stored even while pivot mode
   * is off; change at runtime with `api.setPivotColumns`. With pivot mode on and no pivot columns
   * the grid shows the degenerate grouped-aggregate view (one generated leaf per value entry).
   */
  pivotColumns?: string[];
  /**
   * Definition overlay for every generated pivot VALUE column (width, cellClass, formatter…).
   * Identity and behavior locks (`colId`, `editable: false`, `movable: false`, `filter: false`,
   * …) are grid-owned and cannot be overridden. Generated group headers take no overlay.
   */
  pivotResultColumnDef?: Partial<ColDef<TData>>;
  /**
   * Cap on generated pivot leaf columns (default 200). A discovery past the cap truncates
   * deterministically — the first columns in header order survive — and fires
   * `pivotColumnLimitReached`; never a hard failure. That event is latched: it reports the start
   * of truncation, any change in how much is dropped, and the return under the cap.
   *
   * The cap is a target, not an exact ceiling, because truncation is **per pivot value**: a value
   * is kept or dropped with all of its measures, so the generated count is always a whole multiple
   * of the measure count. It can land under the cap — 3 measures against a cap of 200 keep
   * `⌊200 / 3⌋ = 66` values, so 198 columns — and, because at least one value always survives, it
   * can land over it: 5 measures against a cap of 3 generate 5 columns.
   */
  maxPivotColumns?: number;
  /**
   * Total columns while pivoted: one per measure, aggregating it over every pivot value (from
   * source rows, so an average total is the average of the row's source rows), placed `"before"` or
   * `"after"` the generated pivot columns and labelled "Total <measure>". Not counted against
   * `maxPivotColumns`, and a total includes the pivot values the cap dropped. Sortable like any
   * generated column; the footer aggregate row and `grandTotalRow` total them too. Ignored without
   * pivot columns (the generated columns already are the totals). On the server-side row model the
   * request's `pivot.rowTotals` asks the server for the total fields (see `IServerSidePivotField`).
   * Live: `updateGridOptions({ pivotRowTotals })`.
   */
  pivotRowTotals?: PivotRowTotalsPosition;
  /**
   * What dragging a generated pivot value column in the header does (default `"measures"`).
   *
   * - `"measures"` — a drop reorders the MEASURES (the aggregate model): every generated group
   *   re-renders its value leaves in the new order, symmetry is preserved, and the order is the
   *   same one `setAggregates` and the column panel's Values well control.
   * - `"free"` — value leaves (and whole generated groups) arrange per position: a leaf can leave
   *   its group and sit anywhere in the pivot area, carrying duplicated group captions with it
   *   (the split-and-carry behavior source column groups have). The arrangement is a leaf-order
   *   list over the generated columns (`setPivotColumnOrder` / view state `pivotColumnOrder`); it
   *   survives data- and filter-driven re-discoveries, and resets to the canonical layout on any
   *   explicit role edit (`setAggregates`, `setPivotColumns`, and the menus/wells that call them).
   */
  pivotColumnMoveMode?: "measures" | "free";
  /**
   * Hierarchical data. The client-side row model takes full paths, parent-id references, or nested
   * children; the server-side row model takes `mode: "server"`, where the data source answers one
   * parent's children at a time. Tree data is mutually exclusive with column-value row grouping,
   * and a relationship mode belongs to exactly one row model — the mismatched pair is dropped with
   * a warning.
   */
  treeData?: TreeDataOptions<TData>;
  /**
   * Whether group (summary) rows participate in cell selection, keyboard navigation, and clipboard
   * copy/cut. When false (default), group rows are skipped: clicking a group cell selects nothing,
   * arrow/block navigation jumps over group rows to the nearest leaf, and copy/cut omits group
   * rows. When true, group cells behave like ordinary cells for selection/nav/clipboard (editing is
   * always blocked on group rows regardless). Client-side row model only.
   */
  groupRowsSelectable?: boolean;
  /**
   * Selecting a group row selects its descendants (leaf rows), and a group's checkbox shows the
   * tri-state of its subtree: checked, unchecked or indeterminate. Applies to row groups and tree
   * data. Group rows are never stored in the selection, so select-all, `getSelectedRows()` and the
   * header tri-state still speak data rows only; `mode: "single"` and pivot mode ignore it.
   * Defaults to false. On the server-side model only loaded descendants are affected. Live:
   * `updateGridOptions({ groupSelectsChildren })`.
   */
  groupSelectsChildren?: boolean;
  /**
   * Pins displayed row-model nodes into a frozen top or bottom band. This is primarily useful for
   * generated group nodes, which cannot be supplied through pinnedTopRowData/pinnedBottomRowData.
   * The live node moves out of the body section while pinned and retains group expansion and
   * aggregate values; unpinning returns it to its model-owned body position.
   */
  isRowPinned?: (params: IsRowPinnedParams<TData>) => RowPinnedPosition | null | undefined;
  /**
   * When true, the expanded ancestor groups of the first visible body row stack in a frozen band
   * beneath pinnedTopRowData and explicitly pinned top rows. Works with client-side grouping and
   * server-side grouping. Server-side note: a group whose listing has not reported `totalRows`
   * has a provisional block end, so its docked header stays docked while further children load
   * (the sticky span extends as blocks arrive, mirroring the pager's provisional "N+" semantics).
   */
  groupRowsSticky?: boolean;
  /**
   * Marks a row as "full-width": its content spans the entire body width across all column sections
   * (pinned to the left of the viewport, staying fixed as the body scrolls horizontally) instead of
   * rendering per-column cells. Return true for the row nodes that should render full width. Group
   * rows in `groupDisplayType: "groupRows"` are treated as full-width automatically regardless of
   * this callback. Row height is unchanged. Client-side row model only.
   */
  isFullWidthRow?: (node: IRowNode<TData>) => boolean;
  /**
   * Renderer for a full-width row's content. Receives the standard {@link CellRendererParams} (with
   * the row node's data), plus `node`, the row node, and `isGroup`: true on a full-width group row
   * (`groupRows` display), false on a row {@link isFullWidthRow} marks. When omitted, a group
   * full-width row falls back to the default chevron + label; a non-group full-width row renders
   * empty. Only consulted for rows that {@link isFullWidthRow} (or the `groupRows` display type)
   * marks as full-width.
   */
  fullWidthCellRenderer?: CellRenderer<TData>;
  /**
   * Default column definition merged *under* every column. Any {@link ColDef} field set here becomes
   * the grid-wide default for that field; an explicit value on an individual column always wins, and
   * a built-in default applies when neither supplies one (precedence: column › `defaultColDef` ›
   * built-in). Merge is shallow at the top-level field, so a nested object (e.g. `cellRendererParams`,
   * `filterParams`, `actionFrameOptions`) set on a column replaces — does not merge with — the one
   * here. The per-column identity/structural fields (`colId`, `key`, `label`, `children`) are not
   * accepted (see {@link DefaultColDef}).
   */
  defaultColDef?: DefaultColDef<TData>;
  /**
   * The locale, currency and date pattern of every column that does not set its own in
   * `formatterOptions` (built-in defaults: `"en-US"`, `"USD"`, `"YYYY-MM-DD"`). Merged option by
   * option, unlike `defaultColDef.formatterOptions`, which a column's own object replaces whole. It
   * covers display, typed and pasted text, Excel export and the month names of the set filter's
   * date tree, and the locale also writes the pager's and status bar's numbers (otherwise the
   * page's `lang`). A number column still shows `String(value)` until it sets a number option.
   *
   * It does not translate the grid's own text: see `localeText`. Creation-only, like `localeText`.
   */
  defaultFormatterOptions?: DefaultFormatterOptions;
  /**
   * Tooltips. Pass `true` (or omit) to enable with defaults, an options object to customise, or
   * `false` to disable all tooltips (including the built-in auto-truncation tooltip). Enabled by
   * default. See {@link TooltipOptions}.
   */
  tooltip?: boolean | TooltipOptions;
  /**
   * Quick filter (global search across all visible columns). Pass `true` to enable with defaults,
   * or an options object to customise. Omitted/false disables the feature. Client-side row model
   * only (server-side ignores it).
   */
  quickFilter?: boolean | QuickFilterOptions;
  /**
   * Built-in right-side column management panel. Pass `true` to show a collapsed "Columns" rail,
   * or an options object to configure its initial open state and width. The panel supports search,
   * live show/hide, pinning, drag/keyboard reordering, and restoring the initial column layout.
   * Omitted/false disables it.
   */
  columnPanel?: boolean | ColumnPanelOptions;
  /**
   * Built-in toolbar sections. Every section is disabled by default; enabling any section mounts
   * the toolbar. Section visibility can be changed live without recreating the grid.
   */
  toolbar?: GridToolbarOptions;
  /**
   * The footer status bar: row count, selected-row count and the selected range's sum / average /
   * count (see {@link StatusBarOptions}). `true` shows every panel; omitted/false hides it. Live.
   */
  statusBar?: boolean | StatusBarOptions;
  /** Application-owned view definitions and persistence callbacks for `toolbar.views`. */
  savedViews?: SavedViewsOptions;
  /**
   * Spreadsheet-style sheet tabs in the footer's left zone (Data sheet + pivot sheets over one
   * shared row model). Supplying this option mounts the tab strip; the application owns the sheet
   * list and persistence through its callbacks. See {@link SheetsOptions}.
   */
  sheets?: SheetsOptions;
  /**
   * Text shown in the loading overlay (while the `loading` flag is set). Defaults to
   * "Loading data...".
   */
  loadingMessage?: string;
  /**
   * Text shown in the no-rows overlay when the grid is genuinely empty (no data). Defaults to
   * "No rows to show". Note: when rows exist but are all filtered out, a filter-specific message is
   * shown instead and this option does not apply.
   */
  noRowsMessage?: string;
  /**
   * Text of the inline header hint shown while pivot mode is on but no aggregates have been chosen
   * (pivot mode with no values generates no columns, so the header would otherwise be a bare group
   * column). Defaults to "Choose Aggregate on a column to add values" — override it to match the
   * wording of your own aggregate entry point, or to translate it.
   */
  pivotNoValuesMessage?: string;
  /**
   * Text of the empty-state message shown while pivot mode is on but nothing is configured — no
   * row group, no pivot column, no value. That state displays no columns and no rows at all (the
   * blank canvas a fresh pivot sheet opens on), so this message is the whole screen. Defaults to
   * "Add row groups, column labels or values to build the pivot".
   */
  pivotEmptyMessage?: string;
  /**
   * Translations for the grid's own user-visible strings — visible text, aria-labels, tooltips,
   * placeholders, menu labels, filter operator names, screen-reader announcements and default
   * column labels. Keys missing from the map fall back to the English defaults
   * (`DEFAULT_LOCALE_TEXT`). Strings with variables use `{name}` placeholders
   * (`"Page {page} of {total}"`); a count-dependent string has a `…One` and a `…Other` key.
   *
   * `getLocaleText` wins over this map, and the dedicated message options (`loadingMessage`,
   * `noRowsMessage`, `pivotNoValuesMessage`, `pivotEmptyMessage`,
   * `paginationUnknownTotalTooltip`) win over their matching keys. Number and date formatting is
   * separate: it follows `defaultFormatterOptions` and the column's `formatterOptions`.
   *
   * Creation-only: the grid reads it once, so switching language means creating the grid again
   * (in React, remount it with a new `key`; the framework bindings warn in development when this
   * prop or input changes on a mounted grid).
   */
  localeText?: Partial<GridLocaleText>;
  /**
   * Translate any grid string in code — for plural rules beyond `…One` / `…Other`, ICU messages or
   * a translation library. Called for every string with its key, the text the grid would otherwise
   * use (`localeText` entry or English default, still uninterpolated) and the placeholder values;
   * the returned text is interpolated afterwards. Wins over `localeText`. Creation-only, like
   * `localeText`.
   */
  getLocaleText?: GetLocaleText;
  /**
   * Grid-wide default debounce (ms) for column filters — the delay between a filter input change
   * and the view refresh. A column's `filterParams.debounceMs` overrides this per column. Defaults
   * to 300.
   */
  filterDebounceMs?: number;
  /**
   * Grid-wide default duration (ms) a changed cell stays fully highlighted before fading, used by
   * the change-flash cell renderer. A column's `cellRendererParams.cellFlashDuration` overrides it.
   * Defaults to 500.
   */
  cellFlashDuration?: number;
  /**
   * Grid-wide default duration (ms) of the change-flash fade-out. A column's
   * `cellRendererParams.cellFadeDuration` overrides it. Defaults to 1000.
   */
  cellFadeDuration?: number;
  /**
   * Named icon overrides. Values may be a URL, data URI, CSS image value
   * like `url(...)`, or inline SVG markup. Merged over any icons carried by
   * `theme`, taking precedence.
   */
  icons?: GridIconMap;
  /**
   * Visual theme. A {@link GridTheme} resolves to CSS custom properties applied
   * inline on this grid instance (and its popups), so grids can be themed
   * independently. Build one from a preset, e.g.
   * `themeDark.withParams({ accentColor: "#e11", rowHeight: 40 })`. Omitted =
   * the stylesheet's default light theme.
   */
  theme?: GridTheme;
  /**
   * Opt out of the grid delivering its own base stylesheet on attach. Set this
   * when the application imports `@agility-workbench/grid/styles.css` itself —
   * otherwise both copies apply, and the injected one sorts later and would
   * start winning over overrides written against the imported sheet.
   */
  suppressStyleInjection?: boolean;
  /**
   * CSP nonce for the injected `<style>` element, for apps served with
   * `style-src 'nonce-...'` and without `'unsafe-inline'`. Nonces are global to
   * a page, so every grid on the page must be given the same value. Not needed
   * for grids inside a shadow root, which are styled via CSSOM and are exempt
   * from `style-src`.
   */
  styleNonce?: string;
}

export interface InternalGridOptions extends GridOptions {
  headerHeight: number;
  leafHeaderHeight: number;
  parentHeaderHeight: number;
  rowHeight: number;
  pinnedTopRowData: any[];
  pinnedBottomRowData: any[];
  /** Resolved from the public `"auto"` default — the row model is consulted at data-set time for
   * whether a diff is actually possible, so this only records what was asked for. */
  rowDataMode: RowDataMode;
  asyncTransactionWaitMs: number;
  overscanRowCount: number;
  columnVirtualization: boolean;
  overscanColumnCount: number;
  /** As supplied: `undefined` means "follow the direction the root inherits at creation". */
  enableRtl: boolean | undefined;
  minResizeWidth: number;
  maxColumnWidth: number;
  allowExportAsCSV: boolean;
  allowExportAsExcel: boolean;
  pagination: boolean;
  paginationControls: ResolvedPaginationControlsOptions;
  rowNumbers: boolean;
  rowHover: boolean;
  columnHover: boolean;
  zebraRows: boolean;
  domLayout: DomLayout;
  ariaLabel?: string;
  ariaLabelledBy?: string;
  highlightActiveCell: boolean;
  rowSelection: boolean;
  rowSelectionMode: "single" | "multiple";
  rowSelectionCheckboxes: boolean;
  rowSelectionHeaderCheckbox: boolean;
  rowSelectionCheckboxColumnPinnable: boolean;
  rowSelectionCheckboxColumnPinned: "left" | "right" | null;
  rowSelectionOnClick: boolean;
  cellSelection: CellSelectionMode;
  rangeSelection: boolean;
  fillHandle: boolean | FillHandleOptions;
  floatingFilter: boolean;
  clipboard: ClipboardOptions | undefined;
  columnSelection: boolean;
  headerKeyboardNavigation: boolean;
  showColumnButtonsOnHover: boolean;
  bodyContextMenu: boolean | BodyContextMenuGetter;
  selectAllRowsOnHeaderClick: boolean;
  selectAllScope: "page" | "filtered";
  selectionPersistence: "clear" | "keep";
  resetPageOn: ResetPageTrigger[];
  pageSize: number;
  pageSizes: number[];
  paginationAutoPageSize: boolean;
  serverSideBlockSize: number;
  serverSideMaxBlocks?: number;
  aggFuncs: Record<string, AggregateFunction>;
  getGroupChildCount?: (row: any) => number | null | undefined;
  groupChildCount: boolean | GroupChildCountGetter;
  paginationUnknownTotalTooltip: string;
  autosizeColumnsOnDataChange: boolean;
  clearSelectionOnBodyClick: boolean;
  undoLimit: number;
  editTrigger: EditTrigger;
  readOnlyEdit: boolean;
  pinnedRowsEditable: boolean;
  rowPinningMenu: boolean;
  rowInsertionMenu?: RowInsertionMenuOptions;
  suppressKeyboardEdit: boolean;
  suppressTypeToEdit: boolean;
  moveAfterEdit: boolean;
  commitOnBlur: boolean;
  showSortPriority: ShowSortPriority;
  reevaluateOnEdit: boolean;
  groupDisplayType: GroupDisplayType;
  groupColumnDef?: Partial<ColDef>;
  groupDefaultExpanded: number;
  groupSortMode: GroupSortMode;
  pivotMode: boolean;
  pivotColumns: string[];
  pivotResultColumnDef?: Partial<ColDef>;
  maxPivotColumns: number;
  pivotColumnMoveMode: "measures" | "free";
  treeData?: TreeDataOptions;
  groupRowsSelectable: boolean;
  groupSelectsChildren: boolean;
  groupTotalRow?: GroupTotalRowPosition;
  grandTotalRow?: GroupTotalRowPosition;
  groupTotalRowLabel?: (params: GroupTotalRowLabelParams) => string;
  isRowSelectable?: (node: IRowNode) => boolean;
  rowDragManaged: boolean;
  rowDragMultiRow: boolean;
  isRowDraggable?: (node: IRowNode) => boolean;
  onRowDragStart?: (params: GridEventRowDragStartParams) => void;
  onRowDragMove?: (params: GridEventRowDragMoveParams) => void;
  onRowDragEnd?: (params: GridEventRowDragEndParams) => void;
  onRowDragCancel?: (params: GridEventRowDragCancelParams) => void;
  isRowPinned?: (params: IsRowPinnedParams) => RowPinnedPosition | null | undefined;
  groupRowsSticky: boolean;
  isFullWidthRow?: (node: IRowNode) => boolean;
  fullWidthCellRenderer?: CellRenderer;
  defaultColDef?: DefaultColDef;
  defaultFormatterOptions?: DefaultFormatterOptions;
  tooltip: boolean | TooltipOptions;
  quickFilter: boolean | QuickFilterOptions;
  columnPanel: boolean | ColumnPanelOptions;
  toolbar: GridToolbarOptions;
  savedViews?: SavedViewsOptions;
  sheets?: SheetsOptions;
  loadingMessage: string;
  noRowsMessage: string;
  pivotNoValuesMessage: string;
  pivotEmptyMessage: string;
  filterDebounceMs: number;
  cellFlashDuration: number;
  cellFadeDuration: number;
  icons?: GridIconMap;
}

/**
 * The keys of {@link RuntimeGridOptions}, as a value. The type is derived from this list so the two
 * cannot drift: anything added here becomes part of the runtime slice, and nothing else can be.
 */
export const RUNTIME_OPTION_KEYS = [
  "rowHover",
  "columnHover",
  "zebraRows",
  "domLayout",
  "getRowClass",
  "getRowStyle",
  "getRowPresentation",
  "ariaLabel",
  "ariaLabelledBy",
  "highlightActiveCell",
  "cellSelection",
  "rangeSelection",
  "fillHandle",
  "floatingFilter",
  "columnSelection",
  "headerKeyboardNavigation",
  "showColumnButtonsOnHover",
  "bodyContextMenu",
  "editTrigger",
  "readOnlyEdit",
  "pinnedRowsEditable",
  "rowPinningMenu",
  "rowInsertionMenu",
  "suppressKeyboardEdit",
  "suppressTypeToEdit",
  "moveAfterEdit",
  "commitOnBlur",
  "asyncTransactionWaitMs",
  "loadingMessage",
  "noRowsMessage",
  "rowDragManaged",
  "rowDragMultiRow",
  "isRowDraggable",
  "autosizeColumnsOnDataChange",
] as const;

/**
 * Grid options whose behavior can be changed in place after construction. Structural/initial
 * options (row model, row identity, initial sort, etc.) are intentionally excluded.
 *
 * This slice is applied as a unit: a consumer changing one member supplies the current values of the
 * rest (`IGridAPI.updateGridOptions` does that bookkeeping).
 */
export type RuntimeGridOptions = Pick<
  InternalGridOptions,
  (typeof RUNTIME_OPTION_KEYS)[number]
>;

/**
 * Updatable options owned by the renderer's widgets, the pinned-row bands, row-group presentation,
 * and the server-side plumbing. Unlike the runtime slice, each of these is applied independently.
 */
export const WIDGET_OPTION_KEYS = [
  "toolbar",
  "statusBar",
  "quickFilter",
  "tooltip",
  "columnPanel",
  "savedViews",
  "sheets",
  "pagination",
  "paginationControls",
  "pageSize",
  "pageSizes",
  "paginationAutoPageSize",
  "rowSelection",
  "theme",
  "icons",
  "headerHeight",
  "leafHeaderHeight",
  "parentHeaderHeight",
  "pinnedTopRowData",
  "pinnedBottomRowData",
  "isRowPinned",
  "groupRowsSticky",
  "groupDisplayType",
  "groupSortMode",
  "groupRowsSelectable",
  "groupSelectsChildren",
  "groupChildCount",
  "groupTotalRow",
  "grandTotalRow",
  "groupTotalRowLabel",
  "pivotColumnMoveMode",
  "pivotRowTotals",
  "isRowSelectable",
  "getRowHeight",
  "serverSideDataSource",
  "serverSideAggregationSource",
] as const satisfies readonly (keyof GridOptions)[];

/** Every option `IGridAPI.updateGridOptions` accepts, as a value (used to reject the rest). */
export const UPDATABLE_OPTION_KEYS = [
  ...RUNTIME_OPTION_KEYS,
  ...WIDGET_OPTION_KEYS,
  "columnDefs",
] as const;

/** Runtime-slice options whose callbacks receive a row: typed from `GridOptions<TData>` instead. */
type RowTypedRuntimeOptionKey = "getRowClass" | "getRowStyle" | "getRowPresentation" | "rowInsertionMenu" | "getRowHeight"
  | "isRowDraggable";

/**
 * The grid options a mounted grid can be reconfigured with, via `IGridAPI.updateGridOptions`.
 *
 * Everything here is a presentation or behavior option the grid can swap in place. Options absent
 * from this type are fixed at construction because they seed structure the grid builds once
 * (`rowHeight` feeds virtualization geometry, `rowNumbers` and `rowModelType`
 * decide which columns and row model exist, `getRowId` / `rowIdKey` define row identity). Changing
 * one of those means creating a new grid.
 */
export type UpdatableGridOptions<TData = any> =
  Partial<Omit<RuntimeGridOptions, RowTypedRuntimeOptionKey>>
  & Pick<GridOptions<TData>, RowTypedRuntimeOptionKey>
  & Pick<GridOptions<TData>, (typeof WIDGET_OPTION_KEYS)[number]>
  & {
    /**
     * Replace the column definitions. Marks the schema as caller-owned, exactly as passing
     * `columnDefs` to `createGrid` does, so a later `setRowData` cannot substitute an inferred schema.
     */
    columnDefs?: ColDef<TData>[] | null;
  };

/**
 * Options that seed model state the grid owns after construction: changing them later goes through
 * a dedicated API setter (`IGridAPI.setPivotMode` / `setPivotColumns`), not `updateGridOptions`.
 */
export const MODEL_STATE_OPTION_KEYS = [
  "pivotMode",
  "pivotColumns",
] as const satisfies readonly (keyof GridOptions)[];

/**
 * Every {@link GridOptions} key, as a value. A record rather than a list so the compiler checks it
 * both ways: a key missing here, or one that is not a `GridOptions` key, fails to typecheck. Adding
 * an option therefore forces a decision about which of the key lists above it belongs to (none of
 * them = creation-only).
 */
const ALL_GRID_OPTION_KEYS: { readonly [K in keyof Required<GridOptions>]: true } = {
  headerHeight: true, leafHeaderHeight: true, parentHeaderHeight: true, rowHeight: true, getRowHeight: true,
  pinnedTopRowData: true, pinnedBottomRowData: true, getRowId: true, rowIdKey: true,
  rowDataMode: true, asyncTransactionWaitMs: true, overscanRowCount: true, minResizeWidth: true,
  columnVirtualization: true, overscanColumnCount: true, enableRtl: true,
  maxColumnWidth: true, allowExportAsCSV: true, allowExportAsExcel: true, pagination: true,
  paginationControls: true, rowNumbers: true, rowHover: true, columnHover: true, zebraRows: true,
  domLayout: true, getRowClass: true, getRowStyle: true, getRowPresentation: true, onCellClicked: true,
  onRowClicked: true, onCellDoubleClicked: true, onRowDoubleClicked: true,
  onBeforeCellCommit: true, isExternalFilterPresent: true, doesExternalFilterPass: true,
  fillOperation: true, tabToNextCell: true, navigateToNextCell: true, onCellValueChanged: true,
  onSelectionChanged: true, onSortChanged: true, onColumnsChanged: true,
  onPaginationChanged: true, onError: true, onFilterChanged: true,
  onQuickFilterFindChanged: true, onHistoryChanged: true, onColumnWidthsChanged: true,
  onEditingChanged: true, onFocusChanged: true, onHeaderFocusChanged: true, onRowsChanged: true,
  onPivotChanged: true, onPivotColumnLimitReached: true, onModelUpdated: true,
  onViewportChanged: true, onCellsChanged: true, onAggregateChanged: true, onOverlayShow: true,
  onTooltipShow: true, onTooltipHide: true, onActionFrameChanged: true,
  onKeyboardNavigationModeChanged: true, onRowGroupOpened: true, onColumnGroupOpened: true,
  onFirstDataRendered: true, onRowDataUpdated: true, onBodyScroll: true,
  onRowDragStart: true, onRowDragMove: true, onRowDragEnd: true, onRowDragCancel: true,
  rowDragManaged: true, rowDragMultiRow: true, isRowDraggable: true,
  ariaLabel: true, ariaLabelledBy: true,
  highlightActiveCell: true, rowSelection: true, isRowSelectable: true, cellSelection: true,
  rangeSelection: true, fillHandle: true, columnSelection: true, headerKeyboardNavigation: true,
  floatingFilter: true, clipboard: true,
  showColumnButtonsOnHover: true, bodyContextMenu: true, multiColumnMenu: true,
  selectAllRowsOnHeaderClick: true, selectAllScope: true, selectionPersistence: true,
  resetPageOn: true, pageSize: true, pageSizes: true, paginationAutoPageSize: true, serverSideBlockSize: true,
  serverSideMaxBlocks: true, aggFuncs: true, groupSelectsChildren: true,
  rowModelType: true, serverSideDataSource: true, serverSideAggregationSource: true,
  getGroupChildCount: true, groupChildCount: true, groupTotalRow: true, grandTotalRow: true,
  groupTotalRowLabel: true, pivotRowTotals: true, paginationUnknownTotalTooltip: true,
  autosizeColumnsOnDataChange: true, clearSelectionOnBodyClick: true, undoLimit: true,
  editTrigger: true, readOnlyEdit: true, initialSort: true, initialFilterModel: true, showSortPriority: true,
  pinnedRowsEditable: true, rowPinningMenu: true, rowInsertionMenu: true,
  suppressKeyboardEdit: true, suppressTypeToEdit: true, moveAfterEdit: true, commitOnBlur: true,
  reevaluateOnEdit: true, groupDisplayType: true, groupColumnDef: true,
  groupDefaultExpanded: true, groupSortMode: true, pivotMode: true, pivotColumns: true,
  pivotResultColumnDef: true, maxPivotColumns: true, pivotColumnMoveMode: true, treeData: true,
  groupRowsSelectable: true, isRowPinned: true, groupRowsSticky: true, isFullWidthRow: true,
  fullWidthCellRenderer: true, defaultColDef: true, defaultFormatterOptions: true, tooltip: true, quickFilter: true,
  columnPanel: true, toolbar: true, statusBar: true, savedViews: true, sheets: true, loadingMessage: true,
  noRowsMessage: true, pivotNoValuesMessage: true, pivotEmptyMessage: true,
  localeText: true, getLocaleText: true,
  filterDebounceMs: true, cellFlashDuration: true, cellFadeDuration: true, icons: true,
  theme: true, suppressStyleInjection: true, styleNonce: true,
};

/**
 * The grid options read only at construction: every {@link GridOptions} key that is neither in
 * {@link UPDATABLE_OPTION_KEYS} nor in {@link MODEL_STATE_OPTION_KEYS}. Derived, not maintained, so
 * it follows the live lists automatically. Changing one of these on a mounted grid has no effect;
 * the grid must be created again.
 *
 * Event callbacks (`onCellClicked`, …), `onBeforeCellCommit`, `fillOperation`, `tabToNextCell`,
 * `navigateToNextCell` and `multiColumnMenu` are in this list because the core reads them once; the framework bindings bridge them so the
 * latest prop/input is always called, and exempt them from their creation-only warning.
 */
export const CREATION_ONLY_OPTION_KEYS: readonly (keyof GridOptions)[] = (
  Object.keys(ALL_GRID_OPTION_KEYS) as (keyof GridOptions)[]
).filter(
  (key) =>
    !(UPDATABLE_OPTION_KEYS as readonly string[]).includes(key) &&
    !(MODEL_STATE_OPTION_KEYS as readonly string[]).includes(key),
);

/** True when `key` names a grid option that is read only at construction (see {@link CREATION_ONLY_OPTION_KEYS}). */
export function isCreationOnlyGridOption(key: string): key is keyof GridOptions {
  return (CREATION_ONLY_OPTION_KEYS as readonly string[]).includes(key);
}
