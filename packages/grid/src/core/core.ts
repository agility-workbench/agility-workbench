import { HeaderHeightOptions, resolveHeaderHeights } from "./headerGeometry";
import { FilterDef, FilterItem, FilterModel } from "../interfaces/filter";
import { IRowModel, IRowModelRequestParams, RowDataChangeReason, RowDataDiff, RowMoveResult, RowMoveTarget, RowTransaction, RowTransactionResult, ServerSideRefreshOptions } from "../interfaces/iRowModel";
import { Column } from "../column/column";
import { ClientSideRowModel } from "../csrm/clientSide";
import { ServerSideRowModel } from "../ssrm/serverSide";
import { nextSortDir, SortItem, SortItemUpdate, SortModel } from "../interfaces/sort";
import { AggregateKind, AggregateModel, AggregateScope, ColumnAggregate } from "../interfaces/aggregate";
import { AggregateRegistry, defaultAggregateType, isKnownAggregateType } from "../aggregate/calculator";
import { isPivotResultColId, parsePivotLeafColId, PivotDiscovery, PivotResolution, PivotResultColumnDescriptor, PivotValueEntry } from "../interfaces/pivot";
import { buildPivotResultColDefs } from "../column/pivotResultColumns";
import {
  CellCommitSource,
  GridOptions,
  GroupDisplayType,
  GroupSortMode,
  GroupTotalRowPosition,
  InternalGridOptions,
  QuickFilterBehavior,
  QuickFilterMatchMode,
  isRejection,
  rejectionMessage,
  ResetPageTrigger,
  RowPinnedPosition,
  RowPresentation,
  RowPresentationParams,
  RuntimeGridOptions,
  DomLayout,
  TreeDataKeyboardNavigationMode,
  resolvePaginationControlsOptions,
  resolveQuickFilterOptions,
} from "../interfaces/gridOptions";
import { ColId, ColumnState, GridId, GridSnapshot, IGridCore, RowData } from "../interfaces/iGridCore";
import { QuickFilterFindMatch, QuickFilterFindState } from "../interfaces/find";
import { QuickFilterFind } from "./quickFilterFind";
import { GridPivotLayerState, GridPivotStateLayers } from "../interfaces/gridView";
import { groupRowLabel, IRowNode, isExpandableNode } from "../interfaces/iRowNode";
import { groupCellValue, GroupCellValue, readsGroupCellValue } from "./groupCellValue";
import {
  GridEventHandler,
  GridEventMap,
  GridEventName,
  GridEventPaginationChangedParams,
  HistoryChangeReason,
  Unsubscribe,
} from "../events/events";
import { isTrue, validatePageSizes, valuesAreSame } from "../misc";
import { readKeyPath, writeKeyPath } from "../column/keyPath";
import { ColDef, GroupValueGetterParams } from "../interfaces/column";
import { ITextMeasurer, TextMeasureParams } from "../interfaces/iTextMeasure";
import { ColumnModel } from "../column/columnModel";
import { IColumnModel } from "../interfaces/iColumnModel";
import { COLUMN_CHANGE_ACTION_TYPES, GridAction } from "../events/action";
import { IRowModelOnAggregatesParams, IRowModelOnRowsParams } from "@grid/interfaces/iRowModelListener";
import { IServerSideDataSource } from "../interfaces/serverSide";
import { CellSelectionAnchors, SelectionModel, SubtreeSelectionState } from "./selectionModel";
import { resolveColSpan } from "../renderer/body/colSpan";
import { CellEdit, cellStep, GridHistoryState, HistoryEntry, HistoryModel, HistorySortItem, HistoryStep } from "./historyModel";
import { CellPos, CellRef, RowSelectionState, SelectionRange, SelectionSnapshot } from "../interfaces/selection";
import { ColumnChangeSource, GridEventColumnsChangedParams, GridEventFocusChangedParams, GridEventModelUpdatedParams, GridEventRowDragEndParams, RowDataUpdatedReason } from "../events/events";
import { SparklineParams, SparklineRenderer } from "../cellRenderers/sparklineRenderer";
import { getFormatterByType } from "../column/formatters";
import { resolveThemeHeaderHeightPx, resolveThemeRowHeightPx } from "../theme/theme";
import { RowHeightIndex } from "./rowHeights";
import { createLocaleTextResolver, type GridLocaleKey, resolveLocaleText } from "../interfaces/locale";

interface AppliedRowTransaction {
  result: RowTransactionResult;
  /** Whether the model had no rows immediately before this transaction. */
  startedEmpty: boolean;
  /** Input update ids, retained for the targeted repaint path when reevaluation is disabled. */
  updatedRowIds: GridId[];
  /** Server-side only: stored selection ids whose loaded rows this transaction removed. The
   * client-side prune ("no node = gone") cannot run there, where no node also means "not loaded". */
  removedSelectionIds: GridId[];
}

interface PendingRowTransactionCall {
  result: RowTransactionResult;
  resolve: (result: RowTransactionResult) => void;
}

const DEFAULT_ASYNC_TRANSACTION_WAIT_MS = 16;

// Footer-row positions: anything other than "top" / "bottom" (a JavaScript caller's typo, null)
// means no footer rather than a footer in some fallback place.
function resolveGroupTotalRowPosition(value: unknown): GroupTotalRowPosition | undefined {
  return value === "top" || value === "bottom" ? value : undefined;
}

function resolveAsyncTransactionWaitMs(value: number | undefined): number {
  return value != null && Number.isFinite(value) && value >= 0
    ? value
    : DEFAULT_ASYNC_TRANSACTION_WAIT_MS;
}

/**
 * `treeData` for the configured row model, or undefined plus a warning when the two disagree.
 *
 * A relationship mode belongs to exactly one row model: `"server"` needs the lazy per-parent
 * store, and the three client-side modes need the whole row set in memory to normalize into one
 * tree. Half-honoring a mismatch (a hierarchy column over a hierarchy nothing can build) would be
 * worse than dropping the option, so the option goes and the mismatch is stated.
 *
 * The kept value is a shallow copy: runtime keyboard-mode changes are written to it, and the
 * client's own option object must never be mutated.
 */
function resolveTreeDataOption(options: GridOptions): GridOptions["treeData"] {
  const treeData = options.treeData;
  if (!treeData) return undefined;
  const serverSide = options.rowModelType === "serverSide";
  if (serverSide && treeData.mode !== "server") {
    console.warn(
      `Tree data mode "${treeData.mode}" requires the client-side row model; `
      + `rowModelType "serverSide" needs treeData mode "server". Ignoring treeData.`,
    );
    return undefined;
  }
  if (!serverSide && treeData.mode === "server") {
    console.warn(
      'Tree data mode "server" requires rowModelType "serverSide". Ignoring treeData.',
    );
    return undefined;
  }
  return { ...treeData } as GridOptions["treeData"];
}

type SchemaSource = "auto" | "props" | "server";

/** What exiting pivot mode restores when no base layer was ever recorded (see setPivotMode). */
const EMPTY_PIVOT_LAYER: GridPivotLayerState = {
  rowGroupColumns: [],
  aggregateModel: [],
  pivotColumns: [],
};

// Layers are handed across the API boundary and stored, so neither side can alias the other's
// arrays.
function clonePivotLayer(layer: GridPivotLayerState): GridPivotLayerState {
  return {
    rowGroupColumns: layer.rowGroupColumns.slice(),
    aggregateModel: layer.aggregateModel.map(agg => ({ ...agg })),
    pivotColumns: layer.pivotColumns.slice(),
    ...(layer.pivotColumnOrder ? { pivotColumnOrder: layer.pivotColumnOrder.slice() } : {}),
    ...(layer.aggregateScope ? { aggregateScope: layer.aggregateScope } : {}),
  };
}

interface RangeColumnSnapshot {
  layout: Array<{ id: string; section: "left" | "center" | "right" }>;
}

// Events after which the find index can no longer be trusted: the displayed rows, their order,
// their values or the searched columns may all have changed. `modelUpdated` covers filter/sort/
// group/pivot/data, `rowsChanged` a transaction, `cellsChanged` an edit, and `columnsChanged` a
// visibility or definition change.
// Row-model request reasons → `modelUpdated` payloads. `viewport` is deliberately absent: a
// server-side block request for the scrolled-to range loads rows, it does not re-derive the view
// (the rows report through `rowsChanged`).
const MODEL_UPDATED_REASONS: Partial<Record<RowDataChangeReason, Omit<GridEventModelUpdatedParams, "rowCount">>> = {
  init: { reason: "init", step: "all" },
  refresh: { reason: "rowData", step: "all" },
  transaction: { reason: "transaction", step: "all" },
  filter: { reason: "filter", step: "filter" },
  quickFilter: { reason: "filter", step: "filter" },
  sort: { reason: "sort", step: "sort" },
  group: { reason: "group", step: "group" },
  pivot: { reason: "pivot", step: "pivot" },
  pagination: { reason: "pagination", step: "all" },
  page: { reason: "pagination", step: "all" },
  aggregateScope: { reason: "aggregates", step: "all" },
  aggregateModel: { reason: "aggregates", step: "all" },
};

const FIND_INVALIDATING_EVENTS = new Set<GridEventName>([
  "modelUpdated",
  "rowsChanged",
  "cellsChanged",
  "columnsChanged",
]);

export class GridCore implements IGridCore {
  readonly id: string;

  readonly options: InternalGridOptions;
  // The creation options exactly as supplied (a shallow copy), for `api.getGridOption`: `options`
  // holds resolved values, some in an internal shape (`rowSelection` is flattened to a boolean).
  private readonly suppliedOptions: Readonly<GridOptions>;

  private columnModel: ColumnModel;

  private rowModel: IRowModel;
  private requestIdCounter: number = 0;
  // Columns a resize-handle drag in progress has resized (null when no drag): see beginColumnResizeDrag.
  private columnResizeDragChanged: Set<string> | null = null;
  private firstRefreshSeen: boolean = false;
  private pendingRowTransactions: AppliedRowTransaction | null = null;
  private pendingRowTransactionCalls: PendingRowTransactionCall[] = [];
  private asyncTransactionTimer: ReturnType<typeof setTimeout> | undefined;
  private destroyed = false;

  private paginationEnabled: boolean = false;
  private pageStartIdx: number = 0;
  private pageEndIdx: number = 100;
  private totalPages: number = 1;
  private pageSizes: number[] = [25, 50, 100];
  /**
   * The page-size options as the application last supplied them (undefined = the defaults); the
   * selector's list is this plus the configured `pageSize`.
   */
  private suppliedPageSizes: number[] | undefined;
  /** Rows the body has room for, as last measured by the renderer (`paginationAutoPageSize`). */
  private pageCapacity: number | null = null;
  private warnedAutoPageSizeOverride = false;

  private filters: FilterModel = new FilterModel();
  private sorts: SortModel = new SortModel();
  // Guards one-time seeding of the initial sort (ColDef sort/sortIndex + grid initialSort) so later
  // columnDefs updates don't clobber the user's manual sorting.
  private initialSortSeeded = false;
  // One-time seeding of the filter model (ColDef.initialFilter + grid initialFilterModel) and of
  // the row-group model (ColDef.rowGroup / rowGroupIndex), like initialSortSeeded.
  private initialFilterSeeded = false;
  // The column layout the latest column definitions produced (order, pinning, visibility, flex),
  // the point api.resetColumnState / the menu's "Reset columns" / the column panel return to.
  private columnStateBaseline: ColumnState[] | null = null;
  private initialRowGroupSeeded = false;

  // Quick-filter (global search) state. Resolved match-mode / case-sensitivity default from the
  // quickFilter grid option; the widget may override them at runtime. Client-side row model only.
  private quickFilterText = "";
  private quickFilterMatchMode: QuickFilterMatchMode;
  private quickFilterCaseSensitive: boolean;
  // "filter" narrows the rows (the historical behavior); "find" filters nothing and the search text
  // instead drives the highlight index below. The widget may toggle it at runtime when the
  // quickFilter option allows.
  private quickFilterBehavior: QuickFilterBehavior;
  // Which cells the find behavior matches, and which of them is active. Empty while the behavior is
  // "filter" — the two behaviors share the search text and nothing else.
  private readonly find: QuickFilterFind;

  private aggregateScope: AggregateScope = "none";
  private aggregates: AggregateModel[] = [];
  // One-time seeding of the aggregate model from ColDef.aggFunc (like initialSortSeeded).
  private aggFuncSeeded = false;
  // Aggregate configuration warnings already printed (unknown names, aggFunc on a non-aggregatable
  // column), so a repeated setAggregates or colDef swap does not repeat them.
  private readonly aggregateWarnings = new Set<string>();

  // Pivot state. `pivotColumns` persists while pivot mode is off (it applies when the mode turns
  // on). Client-side row model only.
  private pivotMode = false;
  private pivotColumns: Column[] = [];
  // Guards one-time seeding of the initial pivot options once columns exist (like initialSortSeeded).
  private pivotSeeded = false;
  // Last reported generated-column truncation (0 = not truncated) — see setPivotColumnLimit.
  private pivotLimitTruncated = 0;
  // The discovery the generated columns were last built from (see refreshPivotResultColumnDefs).
  private lastPivotDiscovery: PivotDiscovery | null = null;
  // Pivot mode is a state LAYER, not a lens over the current state: the roles assigned while
  // pivoted (row groups, pivot columns, values) describe the pivot view alone. So entering stashes
  // the flat grid's state here and exiting restores it, while exiting stashes the pivot view's own
  // state so turning the mode back on reinstates it. Exactly one of the two is populated at a time
  // (the other layer is the live state). Stored by colId, not Column refs, so a columnDefs swap
  // needs no reconcile pass and the layers serialize straight into the view state.
  private basePivotLayer: GridPivotLayerState | null = null;
  private stashedPivotLayer: GridPivotLayerState | null = null;
  // Columns the rows are grouped by, in grouping-level order. Empty = no grouping. Client-side only.
  private groupColumns: Column[] = [];
  private schemaSource: SchemaSource = "auto";
  private serverSchemaVersion: string | undefined;
  private serverSchemaSignature: string | undefined;

  private eventHandlers: Map<string, GridEventHandler<GridEventName>[]> = new Map();
  // End-of-dispatch work: see afterDispatch. Depth, not a boolean — actions nest.
  private dispatchDepth = 0;
  private pendingAfterDispatch = new Set<() => void>();
  private flushingAfterDispatch = false;
  // Who is changing columns right now, stamped on columnsChanged / columnWidthsChanged. "api" except
  // while a column action dispatched with source "user" (or a withColumnChangeSource scope) runs.
  private columnChangeSource: ColumnChangeSource = "api";
  // Seeded with the measure-path fallback fonts so autosize is safe before the first header build
  // probes the real theme fonts (themeFontSet re-runs autosize, so these widths never survive).
  private textMeasureParams: TextMeasureParams = { headerFont: "500 14px Arial", cellFont: "14px Arial" };

  private selectionModel: SelectionModel;
  /** Baseline for the row-id delta attached to selectionChanged events. */
  private lastEmittedSelectedRowIds = new Set<GridId>();
  /**
   * groupSelectsChildren paint caches: a parent row's derived check state by row id, and the
   * filtered-in data row ids tree data needs to tell a matching parent from one kept only as the
   * ancestor of a match. Both are read on the paint hot path; cleared on every selection emit and
   * on any row / cell change (see invalidateGroupSelectionCaches).
   */
  private groupSelectionStateCache = new Map<string, SubtreeSelectionState>();
  private filteredRowIdCache: Set<string> | null = null;
  private history: HistoryModel;

  // The cell currently being edited (inline editor open), or null when not editing.
  private editingCell: CellRef | null = null;
  // The cell with an open ActionFrame (persistent frame + form popover), or null. Only one at a
  // time (like editing); opening the editor closes it.
  private actionFrameCell: CellRef | null = null;
  private keyboardNavigationMode: TreeDataKeyboardNavigationMode;
  /** Header keyboard cursor: index into visible leaf columns, or null when the body holds it. */
  private headerFocusColIdx: number | null = null;
  private displayedPinnedRows: Record<RowPinnedPosition, IRowNode[]> = { top: [], bottom: [] };
  private bodyPinnedRowIds = new Set<GridId>();
  private bodyPinnedViewIndices: number[] = [];
  /** Whether a displayed leaf column is `autoHeight` (re-derived on every column change). */
  private autoHeightActive = false;
  /** Body-row tops and heights in the rendered view's index space (`getRowHeight`). */
  readonly rowHeights = new RowHeightIndex({
    defaultHeight: () => this.options.rowHeight,
    getRowHeight: () => this.options.getRowHeight,
    hasAutoHeight: () => this.autoHeightActive,
    viewCount: () => this.rowModel.getViewCount(),
    nodeAt: (viewIndex) => this.rowModel.getRowNodeAtViewIndex(viewIndex),
    isBodyPinned: (rowId) => this.bodyPinnedRowIds.has(rowId),
    pinnedCountBefore: (viewIndex) => this.getBodyPinnedRowCountBefore(viewIndex),
  });
  // Set while undo/redo is applying edits so the recording path doesn't re-record its own writes.
  private applyingHistory = false;
  // Active runInHistoryScope: "group" collects every entry's steps into one entry pushed on exit,
  // "skip" discards them. Null outside a scope. Nested scopes inherit the outermost mode.
  private historyScopeMode: "group" | "skip" | null = null;
  private historyScopeSteps: HistoryStep[] = [];
  // Failed row-model requests so far; see getRowRequestFailureCount.
  private rowRequestFailureCount = 0;
  // Latched by the first body paint that shows a row; `firstDataRendered` fires once per grid.
  private firstDataRenderedEmitted = false;
  // Server-side store generation the edit history was last reconciled against.
  private seenServerSideStoreGeneration = 0;

  // The header heights as the application last stated them, so a later update of one of them can
  // re-resolve the others' fallbacks (an unset leaf height follows a changed headerHeight).
  private explicitHeaderHeights: HeaderHeightOptions = {};
  // The theme's `headerHeight` param, read once at creation (like the theme's rowHeight): it stays
  // the fallback for `headerHeight`, and a later theme swap does not resize the header.
  private themeHeaderHeight: number | undefined;

  constructor(private measureCtx: ITextMeasurer, options: GridOptions = {}) {
    this.themeHeaderHeight = resolveThemeHeaderHeightPx(options.theme);
    this.suppliedOptions = { ...options };
    this.options = this.initializeGridOptions(options);
    this.explicitHeaderHeights = {
      headerHeight: options.headerHeight,
      leafHeaderHeight: options.leafHeaderHeight,
      parentHeaderHeight: options.parentHeaderHeight,
    };
    this.keyboardNavigationMode = this.options.treeData?.keyboardNavigationMode ?? "grid";
    this.history = new HistoryModel(this.options.undoLimit);
    this.id = crypto.randomUUID();
    this.columnModel = new ColumnModel(this.options);
    this.rowModel = options.rowModelType === "serverSide"
      ? new ServerSideRowModel(options, this, options.serverSideDataSource, options.serverSideAggregationSource)
      : new ClientSideRowModel(options, this);
    this.warnFooterRowsOnServerSide();
    this.paginationEnabled = this.options.pagination;
    this.pageEndIdx = this.options.pageSize;
    this.pageSizes = this.options.pageSizes;
    this.suppliedPageSizes = options.pageSizes;
    const qf = resolveQuickFilterOptions(this.options.quickFilter);
    this.quickFilterMatchMode = qf.matchMode;
    this.quickFilterCaseSensitive = qf.caseSensitive;
    this.quickFilterBehavior = qf.behavior;
    this.find = new QuickFilterFind({
      getRowModel: () => this.rowModel,
      // The cells a find can highlight: visible data leaves. Internal columns (row numbers,
      // checkboxes, the auto-group column), any tree column and a column whose built-in renderer
      // draws no text (checkbox, image, rating, bare progress bar) are excluded because their cells
      // do not render `formatValue` — the cell shows a checkbox, a row number, a hierarchy label or
      // a picture there, so matching their value would highlight text the user cannot see.
      getColumns: () => this.columnModel.getLeaves()
        .filter(col => !col.isInternal() && !col.isTreeColumn() && !col.rendersNoText()),
      canFind: () => this.isFindAvailable(),
      aggregateText: (col, node) => this.getGroupCellValue(col, node).formatted,
    });
    this.selectionModel = new SelectionModel({
      getRowModel: () => this.rowModel,
      getColumnModel: () => this.columnModel,
      getRowIdAtViewIndex: (viewIdx) => this.getRowIdAtViewIndex(viewIdx),
      getPageStartIdx: () => this.getPageStartIdx(),
      isRowSelectable: (viewIdx) => this.isViewRowSelectable(viewIdx),
      isRowCheckable: (viewIdx) => this.isViewRowCheckable(viewIdx),
      getRowSelectionTargets: (viewIdx) => this.getRowSelectionTargetsAtViewIndex(viewIdx),
      isCheckboxRowStop: (viewIdx) => this.isSubtreeSelectionRow(viewIdx),
      isRowIdCheckable: (rowId) => this.isRowIdSelectAllCheckable(rowId),
      getLoadedCheckableRowIds: () => this.getLoadedSelectAllRowIds(),
      isRowNumberNavigable: () => this.options.rowSelection,
      getViewIndexForRowId: (rowId) => this.getViewIndexForRowId(rowId),
      keepsRowsOnCellFocus: () => this.options.rowSelection && this.options.rowSelectionOnClick,
      getPinnedRowCount: (position) => this.displayedPinnedRows[position].length,
      getPinnedRowNode: (position, rowIndex) =>
        this.displayedPinnedRows[position][rowIndex] ?? null,
    });
    // Registered first, so the caches are dropped before any renderer handler repaints from them.
    this.on("rowsChanged", () => this.invalidateGroupSelectionCaches());
    this.on("rowsChanged", () => this.rowHeights.invalidate());
    // Whether rows take measured heights follows the displayed columns. Measurements themselves are
    // never dropped here: the renderer re-measures every drawn row, so a stale one is corrected the
    // next time its row is on screen, without the scroll jump a reset would cause.
    this.on("columnsChanged", () => {
      const active = this.columnModel.getLeaves().some(col => col.autoHeight && !col.hidden);
      if (active === this.autoHeightActive) return;
      this.autoHeightActive = active;
      this.rowHeights.invalidate();
    });
    this.on("cellsChanged", () => this.invalidateGroupSelectionCaches());
    this.bindOptionCallbacks();
  }

  // Bridge declarative on* option callbacks to core events. Every bridge is installed even when its
  // initial callback is absent so a framework wrapper can replace callbacks live.
  private bindOptionCallbacks() {
    const o = this.options;
    this.on("cellClicked", (ev) => o.onCellClicked?.(ev));
    this.on("rowClicked", (ev) => o.onRowClicked?.(ev));
    this.on("cellDoubleClicked", (ev) => o.onCellDoubleClicked?.(ev));
    this.on("rowDoubleClicked", (ev) => o.onRowDoubleClicked?.(ev));
    this.on("selectionChanged", (ev) => o.onSelectionChanged?.(ev));
    this.on("cellValueChanged", (ev) => {
      o.onCellValueChanged?.({
        rowId: ev.cell.rowId,
        colId: ev.cell.colId,
        colInstanceId: ev.cell.colInstanceId,
        value: ev.value,
        oldValue: ev.oldValue,
        source: ev.source,
      });
    });
    this.on("sortChanged", (ev) => o.onSortChanged?.(ev));
    this.on("columnsChanged", (ev) => o.onColumnsChanged?.(ev));
    this.on("paginationChanged", (ev) => o.onPaginationChanged?.(ev));
    this.on("error", (ev) => o.onError?.(ev));
    this.on("filterChanged", (ev) => o.onFilterChanged?.(ev));
    this.on("quickFilterFindChanged", (ev) => o.onQuickFilterFindChanged?.(ev));
    this.on("historyChanged", (ev) => o.onHistoryChanged?.(ev));
    this.on("columnWidthsChanged", (ev) => o.onColumnWidthsChanged?.(ev));
    this.on("editingChanged", (ev) => o.onEditingChanged?.(ev));
    this.on("focusChanged", (ev) => o.onFocusChanged?.(ev));
    this.on("headerFocusChanged", (ev) => o.onHeaderFocusChanged?.(ev));
    this.on("rowsChanged", (ev) => o.onRowsChanged?.(ev));
    this.on("pivotChanged", (ev) => o.onPivotChanged?.(ev));
    this.on("pivotColumnLimitReached", (ev) => o.onPivotColumnLimitReached?.(ev));
    this.on("modelUpdated", (ev) => o.onModelUpdated?.(ev));
    this.on("viewportChanged", (ev) => o.onViewportChanged?.(ev));
    this.on("cellsChanged", (ev) => o.onCellsChanged?.(ev));
    this.on("aggregateChanged", (ev) => o.onAggregateChanged?.(ev));
    this.on("overlayShow", (ev) => o.onOverlayShow?.(ev));
    this.on("tooltipShow", (ev) => o.onTooltipShow?.(ev));
    this.on("tooltipHide", (ev) => o.onTooltipHide?.(ev));
    this.on("actionFrameChanged", (ev) => o.onActionFrameChanged?.(ev));
    this.on("keyboardNavigationModeChanged", (ev) => o.onKeyboardNavigationModeChanged?.(ev));
    this.on("rowGroupOpened", (ev) => o.onRowGroupOpened?.(ev));
    this.on("columnGroupOpened", (ev) => o.onColumnGroupOpened?.(ev));
    this.on("firstDataRendered", (ev) => o.onFirstDataRendered?.(ev));
    this.on("rowDataUpdated", (ev) => o.onRowDataUpdated?.(ev));
    this.on("bodyScroll", (ev) => o.onBodyScroll?.(ev));
    this.on("rowDragStart", (ev) => o.onRowDragStart?.(ev));
    this.on("rowDragMove", (ev) => o.onRowDragMove?.(ev));
    this.on("rowDragEnd", (ev) => o.onRowDragEnd?.(ev));
    this.on("rowDragCancel", (ev) => o.onRowDragCancel?.(ev));
  }

  /**
   * Normalize `pageSizes` and make sure `pageSize` is offered by the page-size selector — a
   * <select> assigned a value with no matching option renders blank, and the configured size would
   * become unreachable after the user's first change. Warns only when the caller supplied the list.
   */
  private static resolvePageSizes(pageSize: number, supplied: number[] | undefined, warn = true): number[] {
    const pageSizes = validatePageSizes(supplied ?? [25, 50, 100], [25, 50, 100]);
    if (!pageSizes.includes(pageSize)) {
      if (supplied != null && warn) {
        console.warn(
          `pageSize ${pageSize} is not one of pageSizes [${pageSizes.join(", ")}]; adding it to the page-size options.`,
        );
      }
      pageSizes.push(pageSize);
      pageSizes.sort((a, b) => a - b);
    }
    return pageSizes;
  }

  private initializeGridOptions(options: GridOptions): InternalGridOptions {
    const pageSize = options.pageSize ?? 100;
    const pageSizes = GridCore.resolvePageSizes(pageSize, options.pageSizes);
    // Diffing keys rows by id, so without a stable one every replacement row would mint a fresh id
    // and the diff would degrade to "remove all, add all". "auto" falls back silently — the caller
    // did not ask for diffing — but an explicit request that cannot be honoured is worth saying.
    if (options.rowDataMode === "diff" && options.getRowId == null && options.rowIdKey == null) {
      console.warn(
        "rowDataMode 'diff' needs a stable row id; set getRowId or rowIdKey. Falling back to 'reset'.",
      );
    }
    return {
      ...resolveHeaderHeights(options, this.themeHeaderHeight),
      rowHeight: options.rowHeight ?? resolveThemeRowHeightPx(options.theme) ?? 43,
      pinnedTopRowData: options.pinnedTopRowData ?? [],
      pinnedBottomRowData: options.pinnedBottomRowData ?? [],
      getRowId: options.getRowId,
      rowIdKey: options.rowIdKey,
      rowDataMode: options.rowDataMode ?? "auto",
      asyncTransactionWaitMs: resolveAsyncTransactionWaitMs(options.asyncTransactionWaitMs),
      overscanRowCount: options.overscanRowCount ?? 10,
      columnVirtualization: options.columnVirtualization ?? true,
      overscanColumnCount: options.overscanColumnCount != null && options.overscanColumnCount >= 0
        ? Math.floor(options.overscanColumnCount) : 2,
      enableRtl: options.enableRtl,
      minResizeWidth: options.minResizeWidth != null && options.minResizeWidth > 0 ? options.minResizeWidth : 75,
      maxColumnWidth: options.maxColumnWidth != null && options.maxColumnWidth > 0 ? options.maxColumnWidth : 420,
      allowExportAsCSV: options.allowExportAsCSV ?? true,
      allowExportAsExcel: options.allowExportAsExcel ?? true,
      pagination: isTrue(options.pagination),
      paginationControls: resolvePaginationControlsOptions(options.paginationControls, createLocaleTextResolver(options)),
      rowNumbers: isTrue(options.rowNumbers),
      rowHover: options.rowHover ?? true,
      columnHover: isTrue(options.columnHover),
      zebraRows: isTrue(options.zebraRows),
      domLayout: resolveDomLayout(options.domLayout),
      getRowClass: options.getRowClass,
      getRowStyle: options.getRowStyle,
      getRowPresentation: options.getRowPresentation,
      onCellClicked: options.onCellClicked,
      onRowClicked: options.onRowClicked,
      onCellDoubleClicked: options.onCellDoubleClicked,
      onRowDoubleClicked: options.onRowDoubleClicked,
      onBeforeCellCommit: options.onBeforeCellCommit,
      isExternalFilterPresent: options.isExternalFilterPresent,
      doesExternalFilterPass: options.doesExternalFilterPass,
      fillOperation: options.fillOperation,
      tabToNextCell: options.tabToNextCell,
      navigateToNextCell: options.navigateToNextCell,
      onCellValueChanged: options.onCellValueChanged,
      onSelectionChanged: options.onSelectionChanged,
      onSortChanged: options.onSortChanged,
      onColumnsChanged: options.onColumnsChanged,
      onPaginationChanged: options.onPaginationChanged,
      onError: options.onError,
      onFilterChanged: options.onFilterChanged,
      onQuickFilterFindChanged: options.onQuickFilterFindChanged,
      onHistoryChanged: options.onHistoryChanged,
      onColumnWidthsChanged: options.onColumnWidthsChanged,
      onEditingChanged: options.onEditingChanged,
      onFocusChanged: options.onFocusChanged,
      onHeaderFocusChanged: options.onHeaderFocusChanged,
      onRowsChanged: options.onRowsChanged,
      onPivotChanged: options.onPivotChanged,
      onPivotColumnLimitReached: options.onPivotColumnLimitReached,
      onModelUpdated: options.onModelUpdated,
      onViewportChanged: options.onViewportChanged,
      onCellsChanged: options.onCellsChanged,
      onAggregateChanged: options.onAggregateChanged,
      onOverlayShow: options.onOverlayShow,
      onTooltipShow: options.onTooltipShow,
      onTooltipHide: options.onTooltipHide,
      onActionFrameChanged: options.onActionFrameChanged,
      onKeyboardNavigationModeChanged: options.onKeyboardNavigationModeChanged,
      onRowGroupOpened: options.onRowGroupOpened,
      onColumnGroupOpened: options.onColumnGroupOpened,
      onFirstDataRendered: options.onFirstDataRendered,
      onRowDataUpdated: options.onRowDataUpdated,
      onBodyScroll: options.onBodyScroll,
      onRowDragStart: options.onRowDragStart,
      onRowDragMove: options.onRowDragMove,
      onRowDragEnd: options.onRowDragEnd,
      onRowDragCancel: options.onRowDragCancel,
      ariaLabel: options.ariaLabel,
      ariaLabelledBy: options.ariaLabelledBy,
      highlightActiveCell: isTrue(options.highlightActiveCell),
      rowSelection: typeof options.rowSelection === "object" ? true : isTrue(options.rowSelection),
      rowSelectionMode: typeof options.rowSelection === "object"
        ? (options.rowSelection.mode ?? "multiple")
        : "multiple",
      rowSelectionCheckboxes: typeof options.rowSelection === "object"
        && isTrue(options.rowSelection.checkboxes),
      rowSelectionHeaderCheckbox: typeof options.rowSelection === "object"
        && isTrue(options.rowSelection.checkboxes)
        && options.rowSelection.mode !== "single"
        && (options.rowSelection.headerCheckbox ?? true),
      rowSelectionCheckboxColumnPinnable: typeof options.rowSelection !== "object"
        || (options.rowSelection.checkboxColumnPinnable ?? true),
      rowSelectionCheckboxColumnPinned: typeof options.rowSelection === "object"
        ? (options.rowSelection.checkboxColumnPinned === undefined
          ? "left"
          : options.rowSelection.checkboxColumnPinned)
        : "left",
      rowSelectionOnClick: typeof options.rowSelection === "object"
        && isTrue(options.rowSelection.enableClickSelection),
      cellSelection: options.cellSelection ?? true, // true | false | "text"
      rangeSelection: options.rangeSelection ?? true,
      fillHandle: options.fillHandle ?? true,
      floatingFilter: isTrue(options.floatingFilter),
      clipboard: options.clipboard,
      columnSelection: options.columnSelection ?? true,
      headerKeyboardNavigation: options.headerKeyboardNavigation ?? true,
      showColumnButtonsOnHover: isTrue(options.showColumnButtonsOnHover),
      bodyContextMenu: options.bodyContextMenu ?? true, // true | false | getter
      multiColumnMenu: options.multiColumnMenu, // undefined (built-ins) | false | getter

      selectAllRowsOnHeaderClick: isTrue(options.selectAllRowsOnHeaderClick),
      selectAllScope: options.selectAllScope ?? "filtered",
      selectionPersistence: options.selectionPersistence ?? "clear",
      resetPageOn: options.resetPageOn ?? [],
      pageSize,
      pageSizes,
      paginationAutoPageSize: options.paginationAutoPageSize === true,
      serverSideBlockSize: options.serverSideBlockSize ?? options.pageSize ?? 100,
      serverSideMaxBlocks: options.serverSideMaxBlocks,
      aggFuncs: options.aggFuncs ?? {},
      getGroupChildCount: options.getGroupChildCount,
      groupChildCount: options.groupChildCount ?? true, // true (row count) | false | getter
      paginationUnknownTotalTooltip: options.paginationUnknownTotalTooltip
        ?? resolveLocaleText(options, "paginationUnknownTotal"),
      autosizeColumnsOnDataChange: options.autosizeColumnsOnDataChange ?? (options.rowModelType === "serverSide"),
      clearSelectionOnBodyClick: options.clearSelectionOnBodyClick ?? true,
      undoLimit: options.undoLimit != null && options.undoLimit >= 0 ? options.undoLimit : 100,
      editTrigger: options.editTrigger ?? "doubleClick",
      readOnlyEdit: isTrue(options.readOnlyEdit),
      pinnedRowsEditable: isTrue(options.pinnedRowsEditable),
      rowPinningMenu: isTrue(options.rowPinningMenu),
      rowInsertionMenu: options.rowInsertionMenu,
      suppressKeyboardEdit: isTrue(options.suppressKeyboardEdit),
      suppressTypeToEdit: isTrue(options.suppressTypeToEdit),
      moveAfterEdit: options.moveAfterEdit ?? true,
      commitOnBlur: options.commitOnBlur ?? true,
      showSortPriority: options.showSortPriority ?? "multi",
      initialSort: options.initialSort,
      initialFilterModel: options.initialFilterModel,
      reevaluateOnEdit: options.reevaluateOnEdit ?? true,
      groupDisplayType: options.groupDisplayType ?? "singleColumn",
      groupColumnDef: options.groupColumnDef,
      groupDefaultExpanded: options.groupDefaultExpanded ?? 0,
      groupSortMode: options.groupSortMode ?? "local",
      pivotMode: isTrue(options.pivotMode),
      pivotColumns: options.pivotColumns ?? [],
      pivotResultColumnDef: options.pivotResultColumnDef,
      maxPivotColumns: options.maxPivotColumns != null && options.maxPivotColumns >= 1
        ? Math.trunc(options.maxPivotColumns)
        : 200,
      pivotColumnMoveMode: options.pivotColumnMoveMode ?? "measures",
      // Keep runtime keyboard-mode changes internal; never mutate the client's treeData object.
      treeData: resolveTreeDataOption(options),
      groupRowsSelectable: options.groupRowsSelectable ?? false,
      groupSelectsChildren: options.groupSelectsChildren ?? false,
      groupTotalRow: resolveGroupTotalRowPosition(options.groupTotalRow),
      pivotRowTotals: options.pivotRowTotals === "before" || options.pivotRowTotals === "after" ? options.pivotRowTotals : undefined,
      grandTotalRow: resolveGroupTotalRowPosition(options.grandTotalRow),
      groupTotalRowLabel: options.groupTotalRowLabel,
      isRowSelectable: options.isRowSelectable,
      rowDragManaged: isTrue(options.rowDragManaged),
      rowDragMultiRow: isTrue(options.rowDragMultiRow),
      isRowDraggable: options.isRowDraggable,
      getRowHeight: options.getRowHeight,
      isRowPinned: options.isRowPinned,
      groupRowsSticky: options.groupRowsSticky ?? false,
      isFullWidthRow: options.isFullWidthRow,
      fullWidthCellRenderer: options.fullWidthCellRenderer,
      defaultColDef: options.defaultColDef,
      defaultFormatterOptions: options.defaultFormatterOptions,
      tooltip: options.tooltip ?? true,
      quickFilter: options.quickFilter ?? false,
      columnPanel: options.columnPanel ?? false,
      toolbar: options.toolbar ?? {},
      statusBar: options.statusBar,
      savedViews: options.savedViews,
      sheets: options.sheets,
      loadingMessage: options.loadingMessage ?? resolveLocaleText(options, "loading"),
      noRowsMessage: options.noRowsMessage ?? resolveLocaleText(options, "noRows"),
      pivotNoValuesMessage:
        options.pivotNoValuesMessage ?? resolveLocaleText(options, "pivotNoValues"),
      pivotEmptyMessage:
        options.pivotEmptyMessage ?? resolveLocaleText(options, "pivotEmpty"),
      filterDebounceMs: options.filterDebounceMs != null && options.filterDebounceMs >= 0 ? options.filterDebounceMs : 300,
      cellFlashDuration: options.cellFlashDuration != null && options.cellFlashDuration >= 0 ? options.cellFlashDuration : 500,
      cellFadeDuration: options.cellFadeDuration != null && options.cellFadeDuration >= 0 ? options.cellFadeDuration : 1000,
      icons: options.icons,
      theme: options.theme,
      suppressStyleInjection: options.suppressStyleInjection ?? false,
      styleNonce: options.styleNonce,
      localeText: options.localeText,
      getLocaleText: options.getLocaleText,
    };
  }

  getOptions(): Readonly<GridOptions> {
    return this.options;
  }

  getSuppliedOptions(): Readonly<GridOptions> {
    return this.suppliedOptions;
  }

  /**
   * One of the grid's user-visible strings: the `getLocaleText` callback, else the `localeText`
   * entry, else the English default, with `{placeholder}`s filled from `variableValues`.
   */
  getLocaleText(key: GridLocaleKey, variableValues?: Record<string, string | number>): string {
    return resolveLocaleText(this.options, key, variableValues);
  }

  getSnapshot(): GridSnapshot {
    return {
      viewport: {
        scrollLeftPx: 0,
        scrollTopPx: 0,
        rowHeightPx: this.options.rowHeight,
        overscanRowCount: this.options.overscanRowCount,
      },
      displayedRowCount: this.rowModel.getViewCount(),
      visibleLeafColIds: this.columnModel.getLeaves().filter(c => !c.hidden && !c.isInternal()).map(c => c.instanceID),
    };
  }

  setColumnDefsFromProps(colDefs?: ColDef[] | null): void {
    if (colDefs == null) {
      if (this.schemaSource === "props") {
        this.schemaSource = "auto";
      }
      return;
    }

    if (colDefs.length > 0) {
      this.schemaSource = "props";
      this.serverSchemaVersion = undefined;
      this.serverSchemaSignature = undefined;
      this.setColumnDefs(colDefs);
      return;
    }

    if (this.schemaSource === "props") {
      this.setColumnDefs([]);
    }
  }

  private setColumnDefs(colDefs: ColDef[]) {
    const rangeSnapshot = this.captureRangeColumnSnapshot();
    const sortedComparatorSnapshot = new Map(
      this.sorts.items.map(item => [item.col.instanceID, item.col.userComparator]),
    );
    this.columnModel.setColumnDefs(colDefs);
    const seededSort = this.seedInitialSort();
    const changedSortColIds = this.reconcileSortModelColumns();
    const { droppedCols: droppedFilterCols } = this.reconcileFilterModelColumns();
    const filtersDropped = droppedFilterCols.length > 0;
    const seededFilterCols = this.seedInitialFilter();
    this.reconcileAggregateModelColumns();
    this.reconcileGroupModelColumns();
    const seededRowGroups = this.seedInitialRowGroups();
    this.reconcilePivotModelColumns();
    this.refreshPivotResultColumnDefs();
    // One-time: apply the initial pivot options now that columns exist to resolve against. The
    // next data-bearing request carries the pivot state; entering mode here costs no extra derive.
    if (!this.pivotSeeded) {
      this.pivotSeeded = true;
      if (this.options.pivotColumns.length > 0) {
        this.setPivotColumns(this.options.pivotColumns);
      }
      if (this.options.pivotMode) this.setPivotMode(true);
    }
    this.autosizeColumns();
    const activeComparatorChanged = this.sorts.items.some(
      item => sortedComparatorSnapshot.get(item.col.instanceID) !== item.col.userComparator,
    );
    // Whether the aggregate request below will fire — the pivot fallback branch reads it, since a
    // request of any reason re-derives the generated columns.
    const aggregatesRequested = this.aggregates.length > 0;
    // autosizeColumns() has now (re)identified comparators, so the seeded sort can be produced.
    // Dropping a filtered column changes the effective row set. A "filter" request re-runs both
    // filtering and sorting; a "sort" request deliberately skips filtering, which previously left
    // rows constrained by a filter that no longer existed until the next full model refresh.
    // A seeded filter or grouping changes the row set too, so it takes the same full re-derive.
    if (filtersDropped || seededFilterCols.length > 0 || seededRowGroups) {
      const range = this.pageRangeFor("filter");
      this.applyRowModelRequest(() => this.createRowModelRequest(
        "filter",
        range,
        this.getInitialServerSideLoadRange(),
      ));
      if (this.rowModel.getType() !== "serverSide") this.clampPageToLastPage();
    } else if (seededSort || activeComparatorChanged) {
      this.applyRowModelRequest(() => this.createRowModelRequest("sort", { start: this.pageStartIdx, end: this.pageEndIdx }, this.getInitialServerSideLoadRange()));
    } else if (this.pivotMode && !aggregatesRequested) {
      // A defs swap replaces the columns the generated pivot layout is derived FROM, so the layout
      // has to be rebuilt against the new sources — otherwise a measure the new defs dropped keeps
      // its generated column in the header. Every derive runs discovery, so the branches above and
      // the aggregate request below already cover it; this is the case where nothing else fires
      // one. The page is kept: nothing in a defs swap changes the row set.
      this.applyRowModelRequest(() => this.createRowModelRequest(
        "pivot",
        { start: this.pageStartIdx, end: this.pageEndIdx },
        this.getInitialServerSideLoadRange(),
      ));
      this.autosizeColumns();
    }
    if (aggregatesRequested) {
      this.applyAggregateRequest("aggregateModel", "columns");
    }
    this.reconcileSelectionAfterColumnDefs(rangeSnapshot, activeComparatorChanged, filtersDropped);
    // Only a change in the DECLARED layout moves the reset point: identical definitions re-sent by
    // a wrapper re-render keep it, or a reset would return to the user's own layout.
    if (this.columnStateBaseline == null || this.columnModel.didLastDefsChangeLayout()) {
      const baseline = this.columnModel.getColumnState();
      this.columnStateBaseline = baseline.length > 0 ? baseline : null;
    }
    this.emitColumnsChanged({ reason: "defs" });
    if (seededRowGroups) this.emitColumnsChanged({ reason: "group" });
    if (seededFilterCols.length > 0) {
      const pair = this.eventColIds(seededFilterCols);
      this.emitColumnsChanged({ reason: "filter", changedColIds: pair.colIds, changedColInstanceIds: pair.colInstanceIds });
      this.emit("filterChanged", { source: "columns", changedColIds: pair.colIds, changedColInstanceIds: pair.colInstanceIds });
    }
    if (changedSortColIds.length > 0) {
      this.emitColumnsChanged({ reason: "sort", ...this.columnsChangedIds(changedSortColIds) });
    }
    // Both the canonical and legacy filter signals describe an effective filter-model change, not
    // the internal re-binding of an unchanged filter to freshly-created Column instances.
    if (filtersDropped) {
      const pair = this.eventColIds(droppedFilterCols);
      this.emitColumnsChanged({
        reason: "filter",
        changedColIds: pair.colIds,
        changedColInstanceIds: pair.colInstanceIds,
      });
      this.emit("filterChanged", { source: "columns", changedColIds: pair.colIds, changedColInstanceIds: pair.colInstanceIds });
    }
  }

  /**
   * Put the columns back the way the latest column definitions lay them out: order, pinning,
   * visibility and flex from the baseline captured with them, and widths re-derived from the
   * definitions (a declared width, else the content) — user resizes and flex overrides are dropped.
   * Sort, filters and grouping are not column layout and are left alone.
   */
  resetColumnState(): void {
    const baseline = this.columnStateBaseline;
    if (!baseline?.length) return;
    this.columnModel.walkColumns(col => {
      col.resizedWidth = undefined;
      col.flexOverride = undefined;
    });
    const state = baseline.map(({ colId, pinned, hidden, order }) => ({ colId, pinned, hidden, order }));
    this.applyColumnState(state, { hidden: true, pinned: null });
    const changed = this.autosizeColumns(false);
    this.emit("columnWidthsChanged", this.widthsChangedPayload(changed));
  }

  /** The column layout {@link resetColumnState} returns to (a copy), or null before any columns. */
  getColumnStateBaseline(): ColumnState[] | null {
    return this.columnStateBaseline?.map(item => ({ ...item })) ?? null;
  }

  // Restore a captured column layout (widths / pinning / visibility / order) from getColumnState().
  // By default the column model merges (unknown colIds ignored, columns absent from state keep their
  // place); pass `defaultState` to apply a fallback to those absent columns (e.g. { hidden: true }
  // for an exact restore). The renderer rebuilds the pool + header + widths for the "state" reason.
  private applyColumnState(state: ColumnState[], defaultState?: Partial<ColumnState>): void {
    this.columnModel.applyColumnState(state, { defaultState });
    this.clearSelectionForColumnChange();
    this.emitColumnsChanged({
      reason: "state",
      ...(() => {
        const pair = this.eventColIds(state.map(s => this.columnModel.resolve(s.colId)));
        return { changedColIds: pair.colIds, changedColInstanceIds: pair.colInstanceIds };
      })(),
    });
    this.emit("rowsChanged", { reason: "state", firstRowIndex: 0, lastRowIndex: this.rowModel.getViewCount() - 1 });
  }

  private applyServerSideColumnDefs(colDefs: ColDef[], schemaVersion?: string): void {
    if (colDefs.length === 0 || this.schemaSource === "props") return;

    const schemaSignature = this.createSchemaSignature(colDefs);
    if (this.schemaSource === "server") {
      if (schemaVersion && schemaVersion === this.serverSchemaVersion) return;
      if (!schemaVersion && schemaSignature === this.serverSchemaSignature) return;
    }

    this.schemaSource = "server";
    this.serverSchemaVersion = schemaVersion;
    this.serverSchemaSignature = schemaSignature;
    this.setColumnDefs(colDefs);
  }

  private createSchemaSignature(colDefs: ColDef[]): string {
    const normalize = (defs: ColDef[]): unknown[] => defs.map(def => ({
      colId: def.colId,
      key: def.key,
      label: def.label,
      type: def.type,
      hidden: def.hidden,
      pinned: def.pinned,
      sortable: def.sortable,
      filter: typeof def.filter === "function" ? "function" : def.filter,
      groupable: def.groupable,
      resizable: def.resizable,
      movable: def.movable,
      hideable: def.hideable,
      suppressColumnPanel: def.suppressColumnPanel,
      columnGroupShow: def.columnGroupShow,
      openByDefault: def.openByDefault,
      children: def.children ? normalize(def.children) : undefined,
    }));
    return JSON.stringify(normalize(colDefs));
  }

  private reconcileFilterModelColumns(): { droppedCols: Column[] } {
    const nextItems: FilterItem[] = [];
    // Columns whose filter items are removed by this reconcile (column gone, or a duplicate item) —
    // captured as Column objects because a dropped column may no longer resolve through the model.
    const droppedCols: Column[] = [];
    const seenColIds = new Set<string>();
    let changed = false;

    for (const item of this.filters.items) {
      const col = this.resolveModelColumn(item);
      if (!col) {
        droppedCols.push(item.col);
        changed = true;
        continue;
      }

      if (seenColIds.has(col.instanceID)) {
        droppedCols.push(col);
        changed = true;
        continue;
      }

      seenColIds.add(col.instanceID);
      if (item.col !== col || item.key !== col.key) changed = true;
      nextItems.push({ ...item, col, key: col.key });
    }

    if (changed) {
      this.filters.setItems(nextItems);
    }

    return { droppedCols };
  }

  /**
   * Seed the initial sort model ONCE, on the first column setup. Precedence: per-column
   * `ColDef.sort` (ordered by `sortIndex`, then leaf order) is applied first; grid `initialSort`
   * then fills only columns not already covered. Runs before the sorted view is first produced (the
   * next applyRequest reads this.sorts), so it applies without an extra reflow. Later columnDefs
   * updates are skipped so user sorting is preserved.
   */
  private seedInitialSort(): boolean {
    if (this.initialSortSeeded) return false;
    this.initialSortSeeded = true;

    const leaves = this.columnModel.getLeaves().filter(c => !c.isInternal());

    // 1) Per-column ColDef sort, ordered by sortIndex (undefined last, stable by leaf order).
    const colDefSorted = leaves
      .filter(c => c.initialSort && c.sortable)
      .map((c, i) => ({ c, order: c.initialSortIndex ?? Number.MAX_SAFE_INTEGER, tie: i }))
      .sort((a, b) => (a.order - b.order) || (a.tie - b.tie));

    const covered = new Set<string>();
    for (const { c } of colDefSorted) {
      this.sorts.updateItem(c, c.initialSort!);
      covered.add(c.instanceID);
    }

    // 2) Grid-level initialSort fills columns not covered by a ColDef sort.
    for (const item of this.options.initialSort ?? []) {
      const col = this.resolveSortColumn({ key: item.colId });
      if (!col || !col.sortable || covered.has(col.instanceID)) continue;
      this.sorts.updateItem(col, item.dir);
      covered.add(col.instanceID);
    }

    return covered.size > 0;
  }

  /**
   * Seed the filter model once, with the first column definitions that have any: `ColDef.initialFilter`
   * first, then grid `initialFilterModel` for columns not covered that way. A column that already
   * carries a filter (set through the API before the columns arrived) keeps it. Returns the
   * columns that gained a filter.
   */
  private seedInitialFilter(): Column[] {
    if (this.initialFilterSeeded) return [];
    const leaves = this.columnModel.getLeaves().filter(c => !c.isInternal());
    if (leaves.length === 0) return [];
    this.initialFilterSeeded = true;
    const covered = new Set(this.filters.items.map(item => item.col.instanceID));
    const added: FilterItem[] = [];
    const take = (col: Column | undefined, filters: FilterDef[] | undefined, join?: "and" | "or") => {
      if (!col || col.isInternal() || col.filter === false || covered.has(col.instanceID)) return;
      if (!Array.isArray(filters) || filters.length === 0) return;
      covered.add(col.instanceID);
      added.push({ col, key: col.key, filters: filters.map(f => ({ ...f })), ...(join ? { join } : {}) });
    };
    for (const col of leaves) take(col, col.initialFilter?.filters, col.initialFilter?.join);
    for (const entry of this.options.initialFilterModel ?? []) {
      take(this.resolveModelColumn({ key: entry.colId }), entry.filters, entry.join);
    }
    if (added.length === 0) return [];
    this.filters.setItems([...this.filters.items, ...added]);
    return added.map(item => item.col);
  }

  /**
   * Seed the row-group model once from `ColDef.rowGroup` / `rowGroupIndex` (ordered by index, then
   * definition order), with the first column definitions that have any. Skipped when grouping is
   * already set (the API got there first) and, with a warning, under tree data. Returns whether
   * it grouped.
   */
  private seedInitialRowGroups(): boolean {
    if (this.initialRowGroupSeeded) return false;
    const leaves = this.columnModel.getLeaves().filter(c => !c.isInternal());
    if (leaves.length === 0) return false;
    this.initialRowGroupSeeded = true;
    const flagged = leaves.filter(c => c.initialRowGroup);
    if (flagged.length === 0 || this.groupColumns.length > 0) return false;
    if (this.options.treeData) {
      console.warn("ColDef.rowGroup is ignored under tree data: column-value grouping cannot be combined with it.");
      return false;
    }
    for (const col of flagged) {
      if (!col.groupable) console.warn(`Column "${col.colId}" sets rowGroup but is not groupable; rowGroup is ignored.`);
    }
    const ordered = flagged
      .map((c, i) => ({ c, order: c.initialRowGroupIndex ?? Number.MAX_SAFE_INTEGER, tie: i }))
      .sort((a, b) => (a.order - b.order) || (a.tie - b.tie))
      .map(({ c }) => c.colId);
    const resolved = this.resolveRoleColumns(ordered, "group");
    if (resolved.length === 0) return false;
    this.groupColumns = resolved;
    this.columnModel.setRowGroupColumns(resolved, this.options.groupDisplayType, false);
    return true;
  }

  private reconcileSortModelColumns(): string[] {
    const nextItems: SortItem[] = [];
    const changedColIds: string[] = [];
    const seenColIds = new Set<string>();
    let changed = false;

    for (const item of this.sorts.items) {
      const col = this.resolveSortColumn(item);
      if (!col || !col.sortable) {
        changed = true;
        continue;
      }

      if (seenColIds.has(col.instanceID)) {
        changed = true;
        continue;
      }

      seenColIds.add(col.instanceID);
      changedColIds.push(col.instanceID);
      if (item.col !== col || item.key !== col.key) changed = true;
      nextItems.push({ col, key: col.key, dir: item.dir });
    }

    if (changed) {
      this.sorts = new SortModel(nextItems);
    }

    return changedColIds;
  }

  private reconcileAggregateModelColumns(): void {
    this.validateColumnAggFuncs();
    if (this.seedAggregatesFromColDefs()) return;
    if (this.aggregates.length === 0) return;
    this.aggregates = this.resolveAggregateModels(this.aggregates);
  }

  /**
   * The custom aggregate functions names are checked against. The server-side row model's server
   * computes every aggregate, so there the client trusts any name (see isKnownAggregateType).
   */
  private getAggregateRegistry(): AggregateRegistry | undefined {
    return this.rowModel.getType() === "serverSide" ? undefined : this.options.aggFuncs;
  }

  /**
   * A column's default aggregate function — `ColDef.aggFunc` when usable, else sum for numeric
   * columns and count otherwise. The single resolver behind the footer cell, the aggregate menu's
   * current function and the fallback for an unknown name.
   */
  getDefaultAggregateType(col: Column): AggregateKind {
    return defaultAggregateType(col, this.getAggregateRegistry());
  }

  private warnAggregateOnce(key: string, message: string): void {
    if (this.aggregateWarnings.has(key)) return;
    this.aggregateWarnings.add(key);
    console.warn(message);
  }

  // Warn (once each) about ColDef.aggFunc values defaultAggregateType will ignore: a name that is
  // neither built in nor registered, and an aggFunc on a column that opted out of aggregation.
  private validateColumnAggFuncs(): void {
    const registry = this.getAggregateRegistry();
    for (const col of this.columnModel.getLeaves()) {
      const name = col.aggFunc;
      if (name == null || col.isInternal()) continue;
      if (!col.aggregatable) {
        this.warnAggregateOnce(
          `aggregatable:${col.colId}`,
          `Column "${col.colId}" sets aggFunc "${name}" but is not aggregatable; aggFunc is ignored.`,
        );
      } else if (!isKnownAggregateType(name, registry)) {
        this.warnAggregateOnce(
          `aggFunc:${name}`,
          `Unknown aggregate function "${name}" (ColDef.aggFunc on "${col.colId}"): it is neither a ` +
          "built-in type nor a key of GridOptions.aggFuncs; the column's default is used instead.",
        );
      }
    }
  }

  /**
   * Columns with a usable `ColDef.aggFunc` join the aggregate model once, with the first column
   * definitions that have any — appended after entries already present, as if `setAggregates` had
   * listed them, footer scope included. Later colDef swaps do not re-seed, so a removal sticks.
   * Returns whether it seeded (the model is then already resolved).
   */
  private seedAggregatesFromColDefs(): boolean {
    if (this.aggFuncSeeded) return false;
    const leaves = this.columnModel.getLeaves().filter(col => !col.isInternal());
    if (leaves.length === 0) return false;
    this.aggFuncSeeded = true;
    const registry = this.getAggregateRegistry();
    const existing = this.resolveAggregateModels(this.aggregates);
    // A column the model already aggregates keeps its explicit entries and gains no second one.
    const covered = new Set(existing.map(agg => agg.key));
    const seeded = leaves
      .filter(col => col.aggFunc != null && col.aggregatable && !covered.has(col.instanceID)
        && isKnownAggregateType(col.aggFunc, registry))
      .map(col => ({ key: col.instanceID, type: col.aggFunc! }));
    if (seeded.length === 0) return false;
    this.aggregates = [...existing, ...this.resolveAggregateModels(seeded)];
    if (this.aggregates.length > 0 && this.aggregateScope === "none") {
      this.aggregateScope = this.normalizeAggregateScope("page");
      this.rowModel.setAggregateScope(this.aggregateScope);
    }
    return true;
  }

  // Re-resolve grouped columns against the rebuilt column set (colDef replacement creates new
  // Column instances) and re-synthesize the auto-group columns so grouping survives a colDef swap.
  private reconcileGroupModelColumns(): void {
    const resolved: Column[] = [];
    const seen = new Set<string>();
    for (const col of this.groupColumns) {
      const next = this.resolveModelColumn({ col });
      if (!next || !next.groupable || seen.has(next.instanceID)) continue;
      seen.add(next.instanceID);
      resolved.push(next);
    }
    this.groupColumns = resolved;
    this.columnModel.setRowGroupColumns(
      resolved,
      this.options.groupDisplayType,
      this.options.treeData != null,
    );
  }

  /**
   * Whether a sort colId addresses a column that exists RIGHT NOW. `applyViewState` uses it to hold
   * back captured sorts whose column a later restore step still has to create.
   */
  canResolveSortColId(colId: string): boolean {
    return this.resolveSortColumn({ key: colId }) != null;
  }

  private resolveSortColumn(sort: Partial<SortItemUpdate>): Column | undefined {
    const col = this.resolveModelColumn(sort);
    if (col) return col;
    // A sort can also address one of the two INTERNAL columns a user can sort. Internal columns are
    // registered by instanceID only, so no public lookup holds them, and their instanceIDs are
    // per-grid UUIDs — a captured colId is all a saved view has to go on.
    const colId = sort.key ?? sort.col?.colId;
    if (colId == null) return undefined;
    // A GENERATED pivot column ("order the buckets by their aggregate at this cell"), resolved
    // against the live pivot layout, which yields nothing once pivot display is off.
    if (isPivotResultColId(colId)) return this.columnModel.getPivotResultLeaf(colId);
    // The synthesized auto-group column ("order the group buckets by their label").
    return this.columnModel.getAutoGroupColumnByColId(colId);
  }

  private resolveModelColumn(item: { col?: Column; key?: string }): Column | undefined {
    if (item.col) {
      const colById = this.columnModel.getById(item.col.instanceID);
      if (colById) return colById;
      const colByColId = this.columnModel.getByColId(item.col.colId);
      if (colByColId) return colByColId;
      const colByKey = this.columnModel.getByKey(item.col.key);
      if (colByKey) return colByKey;
    }

    if (!item.key) return undefined;
    return this.columnModel.getById(item.key)
      ?? this.columnModel.getByColId(item.key)
      ?? this.columnModel.getByKey(item.key);
  }

  /**
   * Resolve role assignments (row groups / pivot columns) from colIds, in the given order: skips
   * what no longer exists, what the role is disabled for, internal columns, and duplicates. Shared
   * by `setRowGroupModel`, `setPivotColumns` and the pivot state layers so one rule governs all.
   */
  private resolveRoleColumns(colIds: string[], role: "group" | "pivot"): Column[] {
    const resolved: Column[] = [];
    const seen = new Set<string>();
    for (const colId of colIds) {
      const col = this.resolveModelColumn({ key: colId });
      if (!col || col.isInternal()) continue;
      if (!(role === "group" ? col.groupable : col.pivotable)) continue;
      if (seen.has(col.instanceID)) continue;
      seen.add(col.instanceID);
      resolved.push(col);
    }
    return resolved;
  }

  private resolveAggregateModels(aggregates: AggregateModel[]): AggregateModel[] {
    const next: AggregateModel[] = [];
    const seenColIds = new Set<string>();
    const registry = this.getAggregateRegistry();

    for (const aggregate of aggregates) {
      const col = this.columnModel.getById(aggregate.key)
        ?? this.columnModel.getByColId(aggregate.key)
        ?? this.columnModel.getByKey(aggregate.key);
      if (!col) continue;

      // Every model write funnels through here (setAggregates, the menus, view-state and pivot
      // layer restores, colDef reconciles), so this is the one place a name is checked: an unknown
      // one warns once and the column's default function stands in for it.
      const known = isKnownAggregateType(aggregate.type, registry);
      if (!known) {
        this.warnAggregateOnce(
          `type:${aggregate.type}`,
          `Unknown aggregate function "${aggregate.type}": it is neither a built-in type nor a key of ` +
          "GridOptions.aggFuncs; the column's default function is used instead.",
        );
      }

      const leaves = col.children.length > 0 ? col.getVisibleLeaves() : [col];
      for (const leaf of leaves) {
        const type = known ? aggregate.type : this.getDefaultAggregateType(leaf);
        // A column may carry several aggregates (distinct pivot measures; in the footer row the
        // last one wins) — only exact (column, type) duplicates collapse.
        const seenKey = `${leaf.instanceID}|${type}`;
        if (seenColIds.has(seenKey)) continue;
        seenColIds.add(seenKey);
        next.push({ key: leaf.instanceID, type });
      }
    }

    return next;
  }

  autosizeColumns(identifyComparators: boolean = true): string[] {
    const allRows: IRowNode[] = [];
    this.rowModel.forEachNode((node: IRowNode) => {
      allRows.push(node);
    });
    // Include group nodes so columns are sized to fit their per-group aggregate values too.
    allRows.push(...this.rowModel.getGroupNodes());
    const previousWidths = new Map<string, number>();
    this.columnModel.walkColumns((col) => {
      previousWidths.set(col.instanceID, col.computedWidth);
    });
    this.columnModel.computeColumnWidths(this.measureCtx, this.textMeasureParams, allRows);
    this.columnModel.updateParentColumnWidthsForAll();
    if (identifyComparators) {
      this.columnModel.identifyComparators(allRows);
    }
    const changedColIds: string[] = [];
    this.columnModel.walkColumns((col) => {
      if (previousWidths.get(col.instanceID) !== col.computedWidth) {
        changedColIds.push(col.instanceID);
      }
    });
    return changedColIds;
  }

  private autosizeParentColumn(column: Column) {
    const allRows: IRowNode[] = [];
    this.rowModel.forEachNode((node: IRowNode) => {
      allRows.push(node);
    });
    for (const child of column.getVisibleLeaves()) {
      // Explicit fit-to-content: drop any prior manual width so measurement takes over.
      child.resizedWidth = undefined;
      this.columnModel.computeColumnWidth(child, this.measureCtx, this.textMeasureParams, allRows);
    }
    this.columnModel.updateParentColumnWidth(column);
  }

  // What a column group's expander change entails beyond the column model's rebuild, shared by
  // the header toggle and the batch `columnGroupStateSet`: the leaves the change reveals are sized
  // to content and given comparators, aggregates are re-derived over the new leaf set, and the
  // selection cannot survive a change to the displayed column set.
  private afterColumnGroupExpansionChange(groups: Column[]): void {
    const allRows: IRowNode[] = [];
    this.rowModel.forEachNode((node: IRowNode) => {
      allRows.push(node);
    });
    // An implicit sizing pass, not a fit-to-content: declared and user-resized widths are kept and
    // only leaves without either are measured (clamped), then group widths roll up.
    for (const col of groups) {
      for (const leaf of col.getVisibleLeaves()) {
        this.columnModel.computeColumnWidth(leaf, this.measureCtx, this.textMeasureParams, allRows, { honourDeclaredWidth: true });
      }
    }
    this.columnModel.updateParentColumnWidthsForAll();
    this.columnModel.identifyComparatorsFor(groups, allRows);
    if (this.aggregates.length > 0) {
      this.applyAggregateRequest("aggregateModel", "columns");
    }
    this.clearSelectionForColumnChange();
    this.emitColumnsChanged({
      reason: "state",
      changedColIds: groups.map(col => col.colId),
      changedColInstanceIds: groups.map(col => col.instanceID),
    });
    this.emit("rowsChanged", { reason: "group", firstRowIndex: 0, lastRowIndex: this.rowModel.getViewCount() - 1 });
    // One event per direction: a state restore can open some groups and close others at once.
    const opened = groups.filter(col => col.groupExpandState === "open").map(col => col.colId);
    const closed = groups.filter(col => col.groupExpandState !== "open").map(col => col.colId);
    const source = this.columnChangeSource;
    if (opened.length > 0) this.emit("columnGroupOpened", { groupIds: opened, expanded: true, source });
    if (closed.length > 0) this.emit("columnGroupOpened", { groupIds: closed, expanded: false, source });
  }

  autosizeColumn(colID: string): string[] {
    const col = this.columnModel.resolve(colID);
    if (!col) return [];
    // An explicit fit-to-content fixes a flex column at its content width (AG Grid's rule).
    this.columnModel.clearFlex([col]);
    if (col.children.length > 0) {
      this.autosizeParentColumn(col);
      return col.getVisibleLeaves().map(c => c.instanceID);
    }
    const allRows: IRowNode[] = [];
    this.rowModel.forEachNode((node: IRowNode) => {
      allRows.push(node);
    });
    // Explicit fit-to-content: drop any prior manual width so measurement takes over.
    col.resizedWidth = undefined;
    this.columnModel.computeColumnWidth(col, this.measureCtx, this.textMeasureParams, allRows);
    // Ancestors are looked up by INSTANCE id (`colID` may be the public colId, which `resolve`
    // accepted); the root of the path re-sums every group width above the leaf.
    this.columnModel.updateParentColumnWidth(this.columnModel.getAncestors(col.instanceID)[0]);
    return col.getVisibleLeaves().map(c => c.instanceID);
  }

  getColumnModel(): IColumnModel {
    return this.columnModel;
  }

  getRowModel(): IRowModel {
    return this.rowModel;
  }

  private createRowModelRequest(
    reason: RowDataChangeReason,
    range: { start: number; end: number },
    loadRange?: { start: number; end: number },
    paginate: boolean = this.paginationEnabled,
    aggregateReason?: IRowModelOnAggregatesParams["reason"],
    groupExpansion?: IRowModelRequestParams["groupExpansion"],
  ): IRowModelRequestParams {
    const aggregateScope = this.normalizeAggregateScope(this.aggregateScope);
    if (aggregateScope !== this.aggregateScope) {
      this.aggregateScope = aggregateScope;
      this.rowModel.setAggregateScope(aggregateScope);
    }
    return {
      id: this.requestIdCounter++,
      reason,
      sortModel: this.sorts,
      filterModel: this.filters,
      paginate,
      range,
      loadRange,
      aggregateScope,
      aggregates: this.aggregates,
      aggregateReason,
      leafColumns: this.columnModel.getLeaves().filter(col => !col.isInternal()),
      groupColumns: this.groupColumns.slice(),
      groupSortMode: this.options.groupSortMode,
      groupTotalRow: this.options.groupTotalRow,
      grandTotalRow: this.options.grandTotalRow,
      groupExpansion,
      quickFilter: {
        // Not `quickFilterText`: while the find behavior is on, the search highlights cells and
        // must never narrow the rows, so every request the grid makes filters by nothing.
        text: this.effectiveQuickFilterText(),
        matchMode: this.quickFilterMatchMode,
        caseSensitive: this.quickFilterCaseSensitive,
      },
      pivot: this.pivotMode
        ? {
            columns: this.pivotColumns.slice(),
            valueEntries: this.buildPivotValueEntries(),
            maxPivotColumns: this.options.maxPivotColumns,
            rowTotals: this.options.pivotRowTotals,
          }
        : undefined,
      // While the pivot layout is displayed, the visible leaves are generated columns with no
      // leaf values — quick filter keeps searching the stashed source leaves.
      quickFilterColumns: this.pivotMode && this.columnModel.isPivotDisplayActive()
        ? this.columnModel.getPivotSourceLeaves().filter(col => !col.isInternal())
        : undefined,
      externalFilter: this.resolveExternalFilter(),
    };
  }

  // Asked on every request, so the application's `isExternalFilterPresent` decides each pass.
  private resolveExternalFilter(): ((node: IRowNode) => boolean) | undefined {
    const { isExternalFilterPresent, doesExternalFilterPass } = this.options;
    if (!isExternalFilterPresent || !doesExternalFilterPass || !isExternalFilterPresent()) return undefined;
    if (this.rowModel?.getType() === "serverSide") {
      if (!this.externalFilterServerSideWarned) {
        this.externalFilterServerSideWarned = true;
        console.warn(
          "isExternalFilterPresent / doesExternalFilterPass apply to the client-side row model only; "
          + "on the server-side row model, filter in the data source.",
        );
      }
      return undefined;
    }
    return node => doesExternalFilterPass(node);
  }

  private externalFilterServerSideWarned = false;

  /**
   * Filter again after the application's external filter changed (`isExternalFilterPresent` /
   * `doesExternalFilterPass`). Same follow-ups as a column-filter change: the page follows
   * `resetPageOn` ("filter") and clamps, the cell and row selection follow
   * `selectionPersistence`, and `filterChanged {source: "external"}` fires.
   */
  refreshExternalFilter(): void {
    if (this.rowModel.getType() === "serverSide") {
      this.resolveExternalFilter();
      return;
    }
    const cells = this.captureCellSelection();
    const range = this.pageRangeFor("filter");
    this.applyRowModelRequest(() => this.createRowModelRequest("filter", range, this.getInitialServerSideLoadRange()));
    this.clampPageToLastPage();
    this.selectionModel.restoreCellSelection(cells);
    this.clearRowSelectionForFilterChange();
    this.emitSelectionChanged("model");
    this.emit("filterChanged", { source: "external", changedColIds: [], changedColInstanceIds: [] });
  }

  /**
   * Single funnel for row-model derivation. An earlier async mutation must finish before a later
   * model operation allocates its request id or changes the derived view.
   */
  private applyRowModelRequest(createRequest: () => IRowModelRequestParams): void {
    this.flushAsyncTransactions();
    // Every role edit ends in a request, so this is the one place that catches all of them —
    // including the paths that never touch refreshPivotView (aggregate edits, view-state
    // restores, colDef replacements that re-resolve roles). A no-op unless the split flipped.
    this.syncPivotConfigured();
    const request = createRequest();
    this.rowModel.applyRequest(request);
    this.clearHistoryOnServerSideStoreReset();
    this.queueModelUpdated(request.reason);
  }

  // One `modelUpdated` per mutation: the first reason of a dispatch names it (a mutation that
  // re-derives several times — regroup then re-sort — reports what started it), and the payload is
  // read when it fires, so `rowCount` is the settled count. Outside a dispatch `afterDispatch` runs
  // at once, i.e. right after the row model applied the request.
  private pendingModelUpdated: Omit<GridEventModelUpdatedParams, "rowCount"> | null = null;

  private queueModelUpdated(reason: RowDataChangeReason): void {
    const mapped = MODEL_UPDATED_REASONS[reason];
    if (!mapped) return;
    this.pendingModelUpdated ??= mapped;
    this.afterDispatch(this.emitModelUpdatedAfterDispatch);
  }

  private readonly emitModelUpdatedAfterDispatch = (): void => {
    const pending = this.pendingModelUpdated;
    if (!pending) return;
    this.pendingModelUpdated = null;
    this.emit("modelUpdated", { ...pending, rowCount: this.rowModel.getViewTotalCount() });
  };

  /**
   * The server-side model replaces its rows wholesale on a structural reload or a purge refresh;
   * edits recorded against the discarded rows would undo into fresh server rows, so the history
   * goes with them (one `historyChanged {reason:"clear"}`, as on a full setRowData). A soft refresh
   * keeps the store generation and the history.
   */
  private clearHistoryOnServerSideStoreReset(): void {
    if (!(this.rowModel instanceof ServerSideRowModel)) return;
    const generation = this.rowModel.getStoreGeneration();
    if (generation === this.seenServerSideStoreGeneration) return;
    this.seenServerSideStoreGeneration = generation;
    if (this.history.clear()) this.emitHistoryChanged("clear");
  }

  setRowModel(rowModel: IRowModel) {
    this.rowModel = rowModel;
    this.firstRefreshSeen = false;
    // A replaced row model is a new dataset (and may not be server-side, where select-all mode
    // cannot exist): a select-all over the old one ends.
    if (this.selectionModel.leaveSelectAll()) this.emitSelectionChanged("model");
    this.warnIfFindUnavailableServerSide();
    const range = this.resetPageBlocks();
    this.applyRowModelRequest(() => this.createRowModelRequest("init", range, this.getInitialServerSideLoadRange()));
  }

  setRowData(rows: RowData[]): void {
    // Async mutations already changed the node store. This authoritative replacement is therefore
    // diffed against their latest data and its own full refresh subsumes their pending finalization.
    const pendingCalls = this.takePendingRowTransactionBatch()?.calls ?? [];
    try {
      // Unless asked to replace outright, try to apply the new array as a diff against what is
      // already here: node identity, edit history and the page all survive that. The row model has
      // the final say — it returns null when it cannot diff (no stable id, tree data, server-side).
      if (this.options.rowDataMode !== "reset") {
        const diff = this.rowModel.diffRows?.(rows);
        if (diff) {
          this.applyRowDataDiff(diff);
          this.emitRowDataUpdated("rowData");
          return;
        }
      }
      // The dataset is being replaced — undo/redo entries reference rows by id that may no longer
      // exist, so discard the edit history.
      if (this.history.clear()) this.emitHistoryChanged("clear");
      this.rowModel.setRows(rows);
      this.clearHistoryOnServerSideStoreReset();
      this.pruneRemovedRowSelection();
      // Resolve comparators now that data exists, BEFORE the refresh below applies any active sort
      // (e.g. an initial sort seeded when columns were set — before any rows were present). Otherwise
      // the first sort runs with unresolved comparators and is silently skipped. Client-side only;
      // comparators are derived from sample values.
      this.identifyComparatorsFromCurrentRows();
      const range = this.resetPageBlocks();
      this.applyRowModelRequest(() => this.createRowModelRequest("refresh", range, this.getInitialServerSideLoadRange()));
      this.emitRowDataUpdated("rowData");
    } finally {
      for (const call of pendingCalls) call.resolve(call.result);
    }
  }

  // After the view has been re-derived, so a handler reads current counts.
  private emitRowDataUpdated(reason: RowDataUpdatedReason): void {
    this.emit("rowDataUpdated", { reason, rowCount: this.rowModel.getViewTotalCount() });
  }

  /**
   * Apply a replacement `rowData` array as an incremental transaction rather than a reset. Keeps
   * the edit history, the current page (clamped when rows disappear from under it), and node
   * identity for rows that survive, so change-flash and sparklines keep their baseline.
   *
   * Everything else is deliberately identical to the replacement path above, including the
   * "refresh" reason: from the outside this IS a rowData refresh and diffing is an internal
   * optimization, so first-load autosizing, the no-rows overlay and re-evaluated filter/sort must
   * all still happen — even when the diff turns out to be empty.
   */
  private applyRowDataDiff(diff: RowDataDiff): void {
    const wasEmpty = this.rowModel.getRowCount() === 0;
    this.rowModel.applyTransaction(
      { add: diff.add, update: diff.update, remove: diff.remove },
      diff.order,
    );
    this.pruneRemovedRowSelection();
    // Comparators are derived from sample values, so a grid that had no rows until now has none
    // resolved; resolve them before the refresh applies any seeded initial sort.
    if (wasEmpty) this.identifyComparatorsFromCurrentRows();
    this.applyRowModelRequest(() => this.createRowModelRequest(
      "refresh",
      { start: this.pageStartIdx, end: this.pageEndIdx },
      this.getInitialServerSideLoadRange(),
    ));
    // Rows removed by the diff can shrink the view past the page the user is on.
    this.clampPageToLastPage();
  }

  // Re-derive every leaf column's sort comparator from the current row nodes. Cheap no-op when there
  // are no rows (comparators stay null and any active sort is skipped until data arrives).
  private identifyComparatorsFromCurrentRows(): void {
    const nodes: IRowNode[] = [];
    this.rowModel.forEachNode((node: IRowNode) => nodes.push(node));
    if (nodes.length === 0) return;
    this.columnModel.identifyComparators(nodes);
  }

  /** Mutate row nodes without re-deriving or repainting the displayed view. */
  private mutateRowTransaction(tx: RowTransaction<RowData>): AppliedRowTransaction {
    const wasEmpty = this.rowModel.getRowCount() === 0;
    // Server-side, a missing node usually means "not loaded", so the removed rows are found by
    // difference: stored selection ids whose rows were loaded before and are gone after. A
    // transaction never evicts, and a removed parent's loaded descendants are caught too.
    const loadedSelectionIds = this.rowModel.getType() === "serverSide" && tx.remove?.length
      ? [...this.selectionModel.getToggledRowIds()].filter(id => this.rowModel.getRowNode(id) != null)
      : [];
    // Unlike setRowData, a transaction preserves edit history — undo/redo entries reference rows by
    // id and remain valid for rows that still exist.
    const result = this.rowModel.applyTransaction(tx);
    return {
      result,
      startedEmpty: wasEmpty,
      updatedRowIds: tx.update?.map(update => update.rowId) ?? [],
      removedSelectionIds: loadedSelectionIds.filter(id => this.rowModel.getRowNode(id) == null),
    };
  }

  /** Server-side: forget removed rows' ids in the stored selection (in either selection mode — an
   * exclusion for a row that no longer exists would still be subtracted from select-all counts). */
  private forgetTransactionRemovedRows(rowIds: GridId[]): void {
    if (rowIds.length === 0) return;
    if (this.selectionModel.forgetRowIds(rowIds)) this.emitSelectionChanged("model");
  }

  /** Re-derive and notify the view after one or more row-node mutations. */
  private finalizeRowTransactions(applied: AppliedRowTransaction): void {
    const { result } = applied;
    if (result.added === 0 && result.updated === 0 && result.removed === 0) return;

    // Updates can also invalidate selected rows when an isRowSelectable predicate reads row data.
    if (result.removed > 0 || (result.updated > 0 && this.options.isRowSelectable)) {
      this.pruneRemovedRowSelection();
    }
    this.forgetTransactionRemovedRows(applied.removedSelectionIds);

    // Comparators are derived from sample values, so a grid that had no rows until now has none
    // resolved and any seeded initial sort would be silently skipped. Resolve them before the
    // refresh below, matching setRowData. Only on the first rows — this walks every node.
    if (applied.startedEmpty && result.added > 0) this.identifyComparatorsFromCurrentRows();

    const structural = result.added > 0 || result.removed > 0;
    // Structural changes always reflow the view (membership + position). Pure updates only reorder
    // when reevaluateOnEdit is set; otherwise values change in place and rows keep their positions.
    // Pivot mode always reflows: the displayed rows are derived aggregates (see
    // reevaluateAfterEdit for the same rule on the editing path). Server-side, the server owns
    // order and membership, so — as on the editing path — a pure update has nothing local to
    // re-derive and always repaints in place.
    const reevaluate = structural || (this.rowModel.getType() === "clientSide"
      && (this.options.reevaluateOnEdit || this.pivotMode));

    if (reevaluate) {
      this.applyRowModelRequest(() => this.createRowModelRequest(
        "transaction",
        { start: this.pageStartIdx, end: this.pageEndIdx },
        this.getInitialServerSideLoadRange(),
      ));
      // Removing rows can shrink the view past the page the user is on, stranding them on a blank
      // page. The filter/quick-filter/group paths already clamp for the same reason. Not
      // server-side, where the total can be provisional ("N+"): its onRows snap-back clamps once
      // the count is known, exactly as after a filter.
      if (this.rowModel.getType() !== "serverSide") this.clampPageToLastPage();
    } else if (applied.updatedRowIds.length > 0) {
      // A replaced data object can change its row's height (`getRowHeight`): the rows stay put but
      // everything below them moves, so the body is laid out again before the in-place repaint.
      if (this.rowHeights.refreshNodes(applied.updatedRowIds.map(id => this.rowModel.getRowNode(id)))) {
        this.emit("rowsChanged", {
          reason: "refresh",
          firstRowIndex: 0,
          lastRowIndex: this.rowModel.getViewCount() - 1,
          rowCount: this.rowModel.getViewCount(),
        });
      }
      // Repaint the updated rows in place (renderer refresh → change-flash) without moving them.
      const pair = this.eventColIds(this.columnModel.getLeaves().filter(c => !c.isInternal()));
      this.emit("cellsChanged", {
        reason: "data",
        rowIds: applied.updatedRowIds,
        colIds: pair.colIds,
        colInstanceIds: pair.colInstanceIds,
      });
    }
    this.emitRowDataUpdated("transaction");
  }

  private accumulateRowTransaction(applied: AppliedRowTransaction): void {
    const pending = this.pendingRowTransactions;
    if (!pending) {
      this.pendingRowTransactions = {
        result: { ...applied.result },
        startedEmpty: applied.startedEmpty,
        updatedRowIds: [...new Set(applied.updatedRowIds)],
        removedSelectionIds: [...applied.removedSelectionIds],
      };
      return;
    }
    pending.result.added += applied.result.added;
    pending.result.updated += applied.result.updated;
    pending.result.removed += applied.result.removed;
    const updated = new Set(pending.updatedRowIds);
    for (const rowId of applied.updatedRowIds) updated.add(rowId);
    pending.updatedRowIds = [...updated];
    pending.removedSelectionIds = [...new Set([...pending.removedSelectionIds, ...applied.removedSelectionIds])];
  }

  private scheduleAsyncTransactionFlush(): void {
    if (this.asyncTransactionTimer !== undefined) return;
    this.asyncTransactionTimer = setTimeout(
      () => this.flushAsyncTransactions(),
      this.options.asyncTransactionWaitMs,
    );
  }

  private takePendingRowTransactionBatch(): {
    applied: AppliedRowTransaction;
    calls: PendingRowTransactionCall[];
  } | null {
    if (this.asyncTransactionTimer !== undefined) {
      clearTimeout(this.asyncTransactionTimer);
      this.asyncTransactionTimer = undefined;
    }
    const applied = this.pendingRowTransactions;
    const calls = this.pendingRowTransactionCalls;
    this.pendingRowTransactions = null;
    this.pendingRowTransactionCalls = [];
    return applied ? { applied, calls } : null;
  }

  /** Finalize every queued mutation in one model/render pass. */
  flushAsyncTransactions(): void {
    const batch = this.takePendingRowTransactionBatch();
    if (!batch) return;

    // Clear pending state before emitting: a handler may enqueue a new transaction, which must form
    // a new batch rather than being folded into the batch currently being finalized.
    if (!this.destroyed) this.finalizeRowTransactions(batch.applied);
    for (const call of batch.calls) call.resolve(call.result);
  }

  // Both row models take transactions. Server-side, a transaction mirrors a change the app has
  // already made on the server into the loaded rows (see ServerSideRowModel.applyTransaction).
  applyTransactionAsync(tx: RowTransaction<RowData>): Promise<RowTransactionResult> {
    const applied = this.mutateRowTransaction(tx);
    const { result } = applied;
    if (result.added === 0 && result.updated === 0 && result.removed === 0) {
      return Promise.resolve(result);
    }
    this.accumulateRowTransaction(applied);
    this.scheduleAsyncTransactionFlush();
    return new Promise(resolve => {
      this.pendingRowTransactionCalls.push({ result, resolve });
    });
  }

  applyTransaction(tx: RowTransaction<RowData>): RowTransactionResult {
    const applied = this.mutateRowTransaction(tx);
    if (this.pendingRowTransactions) {
      this.accumulateRowTransaction(applied);
      this.flushAsyncTransactions();
    } else {
      this.finalizeRowTransactions(applied);
    }
    const { result } = applied;
    return result;
  }

  /**
   * Move rows so they sit directly before or after another row, in the client-side store. The
   * screen is the reference: the moved rows land where the user sees the target, in the order they
   * are displayed, as one block.
   *
   * - Filtered-out rows never move, and the target must pass the filter. The block goes directly
   *   after (or before) the target in the store, so rows the filter hides keep their places around
   *   it and reappear there when the filter clears.
   * - While a sort is active the move clears it, keeping the arrangement on screen: the store is
   *   first rewritten into the sorted order (every row, filtered ones included), then the block is
   *   moved, then the sort model is emptied. The store's earlier order is not kept — undo restores
   *   it, nothing else does.
   * - One undo entry covers the whole move (row order, and the sort when it was cleared).
   *
   * Refused (null, with a warning) on the server-side row model and while grouping, pivoting or
   * showing tree data, and when the target row is unknown or filtered out. A move that would
   * change nothing returns an empty `movedRowIds` and touches nothing, sort included.
   */
  moveRows(rowIds: readonly GridId[], target: RowMoveTarget): RowMoveResult | null {
    const refusal = this.rowMoveRefusal();
    if (refusal) {
      console.warn(`moveRows: ${refusal}`);
      return null;
    }
    const visible = new Set<GridId>();
    this.rowModel.forEachNodeAfterFilter(node => visible.add(node.id));
    if (!visible.has(target.overRowId)) {
      console.warn(`moveRows: target row "${target.overRowId}" is not in the grid or is filtered out.`);
      return null;
    }
    const unchanged: RowMoveResult = { movedRowIds: [], sortCleared: false };
    const wanted = new Set(rowIds.filter(id => visible.has(id)));
    // Dropping a block onto one of its own rows puts it back where it was.
    if (wanted.size === 0 || wanted.has(target.overRowId)) return unchanged;

    const sortBefore = this.historySortItems();
    const sorted = sortBefore.length > 0;
    const before = this.rowModel.getRowOrder!();
    // The arrangement the user sees: the store in display order (the active sort applied to every
    // row, so filtered-out rows get a place too).
    const base = sorted ? this.rowModel.getRowOrder!(this.sorts) : before;
    const moving = base.filter(id => wanted.has(id));
    const rest = base.filter(id => !wanted.has(id));
    const at = rest.indexOf(target.overRowId) + (target.position === "after" ? 1 : 0);
    const after = [...rest.slice(0, at), ...moving, ...rest.slice(at)];
    if (after.every((id, i) => id === base[i])) return unchanged;

    this.applyRowArrangement(after, sorted ? [] : undefined);
    const steps: HistoryStep[] = [{ kind: "rowOrder", before, after }];
    if (sorted) steps.push({ kind: "sortModel", before: sortBefore, after: [] });
    if (!this.applyingHistory && this.recordHistory({ label: "rowMove", steps })) {
      this.emitHistoryChanged("commit");
    }
    return { movedRowIds: moving, sortCleared: sorted };
  }

  /** Whether rows can be moved in the current configuration (`moveRows`, managed row drops). */
  canMoveRows(): boolean {
    return this.rowMoveRefusal() === null;
  }

  /**
   * Whether `node` may be dragged (or moved with the keyboard shortcut): a data row in the body —
   * not a group or footer row, not a row the app pins into a band — that `isRowDraggable` does not
   * refuse. Says nothing about whether a column shows its grip (`ColDef.rowDrag`).
   */
  isRowDraggable(node: IRowNode): boolean {
    if (node.isGroup || node.footer || this.bodyPinnedRowIds.has(node.id)) return false;
    return this.options.isRowDraggable?.(node) !== false;
  }

  /**
   * The rows a drag that starts on `rowId` carries, in displayed order. With `rowDragMultiRow` and
   * `rowId` selected: every selected, displayed, draggable row. Otherwise `rowId` alone.
   */
  getRowDragRowIds(rowId: GridId): GridId[] {
    if (!this.options.rowDragMultiRow || !this.selectionModel.isRowIdSelected(rowId)) return [rowId];
    const ids: GridId[] = [];
    this.rowModel.forEachNodeAfterFilterAndSort((node) => {
      if (node.id === rowId || (this.selectionModel.isRowIdSelected(node.id) && this.isRowDraggable(node))) {
        ids.push(node.id);
      }
    });
    return ids.length > 0 ? ids : [rowId];
  }

  /**
   * Whether dropping `rowIds` on `target` would be accepted: the target is a displayed data row
   * that is not itself being dragged, and — with `rowDragManaged` — rows can be moved here at all
   * (client-side, flat). An unmanaged grid accepts any such target; the application decides.
   */
  canDropRows(rowIds: readonly GridId[], target: RowMoveTarget): boolean {
    if (rowIds.includes(target.overRowId)) return false;
    const node = this.rowModel.getRowNode(target.overRowId);
    if (!node || node.isGroup || node.footer) return false;
    return !this.options.rowDragManaged || this.canMoveRows();
  }

  /**
   * Finish a row drag (or a keyboard move) on `target`: with `rowDragManaged`, move the rows
   * (`moveRows`); then emit `rowDragEnd`. Returns the event payload, or null when the drop is not
   * accepted (`canDropRows`) — nothing is emitted then, and the caller reports a cancel.
   */
  dropRows(
    rowIds: readonly GridId[],
    target: RowMoveTarget,
    source: GridEventRowDragEndParams["source"],
  ): GridEventRowDragEndParams | null {
    if (!this.canDropRows(rowIds, target)) return null;
    const sortActive = this.sorts.items.length > 0;
    const managed = this.options.rowDragManaged;
    const moved = managed ? this.moveRows(rowIds, target) : null;
    if (managed && !moved) return null;
    const ev: GridEventRowDragEndParams = {
      rowIds: rowIds.slice(),
      target: { overRowId: target.overRowId, position: target.position },
      source,
      managed,
      movedRowIds: moved?.movedRowIds ?? [],
      sortCleared: moved?.sortCleared ?? false,
      sortActive,
    };
    this.emit("rowDragEnd", ev);
    return ev;
  }

  /** Why `moveRows` cannot run in the current configuration, or null when it can. */
  private rowMoveRefusal(): string | null {
    if (this.rowModel.getType() !== "clientSide" || !this.rowModel.getRowOrder) {
      return "rows can only be moved on the client-side row model.";
    }
    if (this.pivotMode) return "rows cannot be moved while pivoting.";
    if (this.options.treeData) return "rows cannot be moved in tree data.";
    if (this.groupColumns.length > 0) return "rows cannot be moved while grouped.";
    return null;
  }

  /** The sort model as history records it: public colIds, in priority order. */
  private historySortItems(): HistorySortItem[] {
    return this.sorts.items.map(item => ({ colId: item.col.colId, dir: item.dir }));
  }

  /**
   * Put the client-side store into `order` and/or replace the sort model with `sort`, then
   * re-derive the view once. Shared by `moveRows` and by undo/redo of its entries. The active cell
   * follows its row; the cell range is otherwise positional and is cleared. Emits the sort's
   * `columnsChanged` when the sort model changed, and `rowDataUpdated {reason: "rowMove"}` when an
   * order was applied. Records nothing.
   */
  private applyRowArrangement(order: GridId[] | undefined, sort: HistorySortItem[] | undefined): void {
    const active = this.selectionModel.getActiveCell();
    const activeRowId = active && !active.rowPinned ? this.getRowIdAtViewIndex(active.row) : null;
    const activeColIdx = active?.colIdx ?? null;

    if (order) this.rowModel.applyTransaction({}, order);
    const sortChangedColIds = sort ? this.replaceSortItems(sort) : [];
    this.applyRowModelRequest(() => this.createRowModelRequest(
      "transaction",
      { start: this.pageStartIdx, end: this.pageEndIdx },
      this.getInitialServerSideLoadRange(),
    ));

    if (activeRowId != null && activeColIdx != null) {
      const viewIdx = this.getViewIndexForRowId(activeRowId);
      if (viewIdx != null) {
        this.selectionModel.selectSingleCell(viewIdx, activeColIdx);
        this.emitSelectionChanged("model");
        this.emitFocusChanged(this.selectionModel.getActiveCell(), "api");
      } else {
        this.selectionModel.clearRange();
        this.emitSelectionChanged("model");
      }
    }
    if (sortChangedColIds.length > 0) {
      this.emitColumnsChanged({ reason: "sort", ...this.columnsChangedIds(sortChangedColIds) });
    }
    if (order) this.emitRowDataUpdated("rowMove");
  }

  /**
   * Replace the whole sort model with `items` (priority order) without re-deriving the view.
   * Columns that no longer resolve or are no longer sortable are skipped. Returns the instance ids
   * of every column whose sort changed.
   */
  private replaceSortItems(items: HistorySortItem[]): string[] {
    const changed = new Set<string>();
    const mark = (col: Column) => {
      for (const leaf of col.getVisibleLeaves()) changed.add(leaf.instanceID);
    };
    for (const item of this.sorts.items.slice()) {
      if (this.setSortModelForCol(item.col, null)) mark(item.col);
    }
    for (const item of items) {
      const col = this.resolveSortColumn({ key: item.colId });
      if (!col || !col.sortable) continue;
      if (this.setSortModelForCol(col, item.dir)) mark(col);
    }
    return [...changed];
  }

  addFilterModel(filter: FilterItem) {
    const col = this.resolveModelColumn(filter);
    if (!col) return;
    this.filters.addItem({ ...filter, col, key: col.key });
    this.applyFilters([col.instanceID]);
  }

  removeFilterModel(col: Column) {
    if (!this.filters.removeItem(col)) return;
    this.applyFilters([col.instanceID]);
  }

  setFilterModel(filters: FilterItem[]) {
    const nextItems: FilterItem[] = [];
    const changedColIds = new Set(this.filters.items.map(item => item.col.instanceID));
    const seenColIds = new Set<string>();
    for (const filter of filters) {
      const col = this.resolveModelColumn(filter);
      if (!col || seenColIds.has(col.instanceID)) continue;
      seenColIds.add(col.instanceID);
      changedColIds.add(col.instanceID);
      nextItems.push({ ...filter, col, key: col.key });
    }
    this.filters.setItems(nextItems);
    this.applyFilters([...changedColIds]);
  }

  private applyFilters(changedColIds: string[]) {
    const cells = this.captureCellSelection();
    const range = this.pageRangeFor("filter");
    this.applyRowModelRequest(() => this.createRowModelRequest("filter", range, this.getInitialServerSideLoadRange()))
    if (this.rowModel.getType() !== "serverSide") this.clampPageToLastPage();
    this.selectionModel.restoreCellSelection(cells);
    this.clearRowSelectionForFilterChange();
    this.emitSelectionChanged("model");
    this.emitColumnsChanged({ reason: "filter", ...this.columnsChangedIds(changedColIds) })
    this.emit("filterChanged", { source: "filter", ...this.columnsChangedIds(changedColIds) });
  }

  /**
   * Set the quick-filter (global search) state. `text` is the raw search string; the optional
   * `matchMode` / `caseSensitive` / `behavior` override the resolved defaults (the widget passes
   * them so the user's popover choices take effect).
   *
   * With `behavior: "filter"` (the default) this narrows the rows: the current page is kept (clamped
   * to the last page when the result shrinks past it) unless "quickFilter" is in `resetPageOn`, and
   * the selection is cleared per `selectionPersistence` (it may point at rows about to be hidden).
   *
   * With `behavior: "find"` NOTHING is filtered — the text builds the find index instead, and the
   * rows, the page and the selection are all left alone. Switching between the two behaviors while
   * a search is active therefore re-derives the view: the same text starts or stops filtering.
   *
   * Under the server-side row model the quick filter is the server's job: a change resets the
   * block store and refetches, and every rows request carries `request.quickFilter` (see
   * `IServerSideRequest.quickFilter`). Find cannot run there (the grid does not hold the rows), so a
   * requested `"find"` behavior falls back to filtering, with a one-time console warning.
   */
  setQuickFilter(
    text: string,
    opts?: { matchMode?: QuickFilterMatchMode; caseSensitive?: boolean; behavior?: QuickFilterBehavior },
  ): void {
    const nextMode = opts?.matchMode ?? this.quickFilterMatchMode;
    const nextCase = opts?.caseSensitive ?? this.quickFilterCaseSensitive;
    const nextBehavior = opts?.behavior ?? this.quickFilterBehavior;
    if (
      text === this.quickFilterText
      && nextMode === this.quickFilterMatchMode
      && nextCase === this.quickFilterCaseSensitive
      && nextBehavior === this.quickFilterBehavior
    ) {
      return;
    }
    // What the ROW MODEL is asked to filter by, before and after. In find behavior that is the empty
    // string whatever the user typed, so a find never narrows the view — and flipping the behavior
    // with text in the box is itself an effective-filter change that must re-derive it.
    const behaviorBefore = this.effectiveQuickFilterBehavior();
    const rowSignatureBefore = this.quickFilterRowSignature();
    this.quickFilterText = text;
    this.quickFilterMatchMode = nextMode;
    this.quickFilterCaseSensitive = nextCase;
    this.quickFilterBehavior = nextBehavior;
    this.warnIfFindUnavailableServerSide();
    const rowSignatureAfter = this.quickFilterRowSignature();

    // Report unconditionally only when finding is involved on either side of the change — a purely
    // filtering quick filter has no find state to speak of, and firing `quickFilterFindChanged` on
    // its every keystroke would be noise.
    const touchesFind = behaviorBefore === "find" || this.effectiveQuickFilterBehavior() === "find";
    this.refreshFindMatches(touchesFind);

    if (rowSignatureBefore === rowSignatureAfter) {
      // A find-only change: no rows moved, so none of the filter-path consequences (re-derivation,
      // page clamp, selection clear, filterChanged) apply.
      return;
    }
    const cells = this.captureCellSelection();
    const range = this.pageRangeFor("quickFilter");
    this.applyRowModelRequest(() => this.createRowModelRequest("quickFilter", range, this.getInitialServerSideLoadRange()));
    // Server-side: the row count is provisional right after the purge (see clampPageToLastPage).
    if (this.rowModel.getType() !== "serverSide") this.clampPageToLastPage();
    this.selectionModel.restoreCellSelection(cells);
    this.clearRowSelectionForFilterChange();
    this.emitSelectionChanged("model");
    this.emit("filterChanged", { source: "quickFilter", changedColIds: [], changedColInstanceIds: [] });
  }

  getQuickFilterText(): string {
    return this.quickFilterText;
  }

  getQuickFilterMatchSettings(): { matchMode: QuickFilterMatchMode; caseSensitive: boolean } {
    return { matchMode: this.quickFilterMatchMode, caseSensitive: this.quickFilterCaseSensitive };
  }

  /** The behavior that was asked for, whether or not it can currently be honoured. */
  getQuickFilterBehavior(): QuickFilterBehavior {
    return this.quickFilterBehavior;
  }

  /**
   * Whether finding can work at all right now: it needs data-row cells to highlight, which the
   * server-side model does not hold and a displayed pivot layout does not have (all its rows are
   * group rows).
   */
  isFindAvailable(): boolean {
    return this.rowModel.getType() === "clientSide"
      && !(this.pivotMode && this.columnModel.isPivotDisplayActive());
  }

  /**
   * The behavior in force. Requesting "find" where it cannot work falls back to filtering rather
   * than leaving the search box inert — filtering is what a pivoted quick filter has always done.
   */
  private effectiveQuickFilterBehavior(): QuickFilterBehavior {
    return this.quickFilterBehavior === "find" && this.isFindAvailable() ? "find" : "filter";
  }

  private findUnavailableWarned = false;

  /**
   * Find needs the rows in the browser; the server-side model only holds loaded blocks, so a
   * requested find falls back to filtering there (the server receives the text). Said once per grid,
   * because the end user's search box silently changing meaning would otherwise look like a bug.
   */
  private warnIfFindUnavailableServerSide(): void {
    if (this.findUnavailableWarned) return;
    if (this.quickFilterBehavior !== "find" || this.rowModel?.getType() !== "serverSide") return;
    this.findUnavailableWarned = true;
    console.warn(
      "quickFilter behavior \"find\" is not available with the server-side row model; "
      + "the quick filter filters instead and its text is sent to the server as request.quickFilter.",
    );
  }

  /** The text the ROW MODEL filters by: the search text while filtering, nothing while finding. */
  private effectiveQuickFilterText(): string {
    return this.effectiveQuickFilterBehavior() === "find" ? "" : this.quickFilterText;
  }

  /**
   * Identity of what the quick filter currently asks the ROW MODEL for. Two states with the same
   * signature keep the same rows, so the whole filter path (re-derivation, page clamp, selection
   * clear, `filterChanged`) can be skipped between them.
   *
   * With no effective text there is nothing to filter by, so the match settings cannot move a row
   * and must not register as a filter change — toggling Match case or the match mode while finding
   * is a search edit, not a filter edit, and clearing the user's selection over it would be wrong.
   */
  private quickFilterRowSignature(): string {
    const text = this.effectiveQuickFilterText();
    if (text === "") return "";
    return `${text}\u0000${this.quickFilterMatchMode}\u0000${this.quickFilterCaseSensitive}`;
  }

  /** @see QuickFilterFindState */
  getFindState(): QuickFilterFindState {
    return {
      behavior: this.effectiveQuickFilterBehavior(),
      available: this.isFindAvailable(),
      text: this.quickFilterText,
      matchCount: this.find.matchCount(),
      activeIndex: this.find.activeIndex(),
      activeMatch: this.find.activeMatch(),
    };
  }

  /** Whether a rendered data cell is a find match — the renderer's per-cell paint question. */
  isFindMatch(node: IRowNode | null | undefined, col: Column): boolean {
    return this.find.matches(node, col);
  }

  /** Whether a rendered data cell is the ACTIVE find match (the one navigation last landed on). */
  isActiveFindMatch(rowId: GridId, colInstanceId: string): boolean {
    return this.find.isActiveMatch(rowId, colInstanceId);
  }

  /**
   * Move the active find match one step forward (or back) in display order, wrapping at the ends,
   * and give its row a slot: collapsed ancestors are expanded and, under pagination, the grid pages
   * to it — exactly what {@link revealRow} does, since a match the user cannot reach is no answer.
   * Returns the match, or null when the search has none. Scrolling to it is the renderer's half,
   * driven by the `quickFilterFindChanged` event this emits.
   */
  findNext(): QuickFilterFindMatch | null {
    return this.navigateFind("next");
  }

  findPrevious(): QuickFilterFindMatch | null {
    return this.navigateFind("previous");
  }

  private navigateFind(dir: "next" | "previous"): QuickFilterFindMatch | null {
    const match = dir === "next" ? this.find.next() : this.find.previous();
    if (!match) {
      this.emitFindChanged("navigate");
      return null;
    }
    // Reveal first: expanding a group re-derives the view (and re-scans the index, keeping this
    // match active), so the state the event reports is the settled one.
    this.revealRow(match.rowId);
    this.emitFindChanged("navigate");
    return match;
  }

  /**
   * Re-scan the find index. Called on a query change and, coalesced, at the end of any dispatch
   * that emitted a model/column change (see `emit`). `force` emits the event even when the state
   * looks unchanged — a query edit always reports, so a widget's counter tracks every keystroke.
   */
  private refreshFindMatches(force = false): void {
    const before = force
      ? null
      : `${this.find.matchCount()}\u0000${this.find.activeIndex()}`;
    const queryChanged = this.find.setQuery({
      text: this.quickFilterText,
      caseSensitive: this.quickFilterCaseSensitive,
      matchMode: this.quickFilterMatchMode,
      enabled: this.effectiveQuickFilterBehavior() === "find",
    });
    // Same query, but the rows or columns under it moved — re-scan, keeping the active match.
    if (!queryChanged) this.find.invalidate();
    if (before != null && before === `${this.find.matchCount()}\u0000${this.find.activeIndex()}`) return;
    this.emitFindChanged(force ? "query" : "model");
  }

  /**
   * Whether a model/column change should re-scan. True while a find is running, and also while one
   * is merely REQUESTED — otherwise a find that went dormant (the grid entered pivot mode) would
   * never notice the condition lifting, and exiting pivot mode would leave the box inert.
   */
  private findWantsRefresh(): boolean {
    return this.find.isFinding()
      || (this.quickFilterBehavior === "find" && this.quickFilterText.trim() !== "");
  }

  // Stable reference for afterDispatch dedup (see `emit`): one re-scan per dispatch, not one per
  // event the dispatch emitted.
  private readonly refreshFindMatchesAfterDispatch = () => this.refreshFindMatches(false);

  private emitFindChanged(reason: "query" | "navigate" | "model"): void {
    this.emit("quickFilterFindChanged", { ...this.getFindState(), reason });
  }

  setSortModel(sorts: SortItemUpdate[]) {
    sorts = sorts.slice();
    const changedColIDs: string[] = [];
    for (const sort of sorts) {
      const col = this.resolveSortColumn(sort);
      if (!col || !col.sortable) continue;
      if (this.setSortModelForCol(col, sort.dir)) {
        changedColIDs.push(...col.getVisibleLeaves().map(c => c.instanceID));
      }
    }
    if (changedColIDs.length === 0) return;
    this.applySortRequest(changedColIDs);
  }

  // Shared tail of every user sort gesture (`setSortModel` and header-click `toggleSort`): apply
  // the re-sort with the `resetPageOn`-resolved page range, honor `selectionPersistence` for the
  // cell and row selection, and emit the sort signals. Sorting
  // never changes the row count, so the keep-page path needs no clamp.
  private applySortRequest(changedColIds: string[]): void {
    const cells = this.captureCellSelection();
    const range = this.pageRangeFor("sort");
    this.applyRowModelRequest(() => this.createRowModelRequest("sort", range, this.getInitialServerSideLoadRange()));
    this.selectionModel.restoreCellSelection(cells);
    if (this.options.selectionPersistence !== "keep") this.selectionModel.clearRows();
    this.emitSelectionChanged("model");
    this.emitColumnsChanged({ reason: "sort", ...this.columnsChangedIds(changedColIds) });
  }

  // Replace the set of columns rows are grouped by (order = grouping level). An empty list clears
  // grouping. Synthesizes/removes auto-group columns per the configured groupDisplayType,
  // re-derives the grouped view, and clears selection (view indices shift). On the server-side row
  // model this purges the block store and re-requests lazily per expanded group.
  setRowGroupModel(colIds: string[]): void {
    if (this.options.treeData) {
      console.warn("Column-value row grouping cannot be combined with tree data.");
      return;
    }
    const resolved = this.resolveRoleColumns(colIds, "group");
    this.groupColumns = resolved;
    this.columnModel.setRowGroupColumns(resolved, this.options.groupDisplayType, false);
    // A sort on the auto-group column goes when that column does (clearing the grouping, or a
    // display mode that surfaces the label elsewhere) — the same rule any other retired column
    // gets. The re-derive below applies the drop; sorts on columns that survived are untouched.
    this.reconcileSortModelColumns();
    // Rebuild the row pool / header for the new column set (adds/removes the auto-group column)
    // BEFORE the grouped view repaints, so the pool has a cell per leaf column when rows paint.
    this.clearSelectionForColumnChange();
    this.emitColumnsChanged({ reason: "group" });
    this.applyRowModelRequest(() => this.createRowModelRequest("group", this.resetPageBlocks(), this.getInitialServerSideLoadRange()));
    // Autosize AFTER the group tree exists so columns fit their per-group aggregate values (which
    // live on the group nodes built during applyRequest).
    const changedColIds = this.autosizeColumns();
    if (changedColIds.length > 0) this.emit("columnWidthsChanged", this.widthsChangedPayload(changedColIds));
    this.emit("rowsChanged", { reason: "group", firstRowIndex: 0, lastRowIndex: this.rowModel.getViewCount() - 1 });
    this.emit("paginationChanged", this.getPaginationInfo());
  }

  // Expand or collapse a single group node, then re-flatten the grouped view (no filter/sort/tree
  // rebuild). When `expanded` is omitted the node's state is toggled.
  toggleGroupExpand(groupId: string, expanded?: boolean, source: "user" | "api" = "api"): void {
    this.applyGroupExpansion({ groupId, expanded }, source);
  }

  // Expand/collapse many group nodes at the cost of a single toggle: one row-model re-flatten,
  // one selection reconcile, one repaint. `groupIds` omitted = every group node.
  setGroupsExpanded(expanded: boolean, groupIds?: string[], source: "user" | "api" = "api"): void {
    this.applyGroupExpansion(groupIds ? { groupIds, expanded } : { all: true, expanded }, source);
  }

  // Expand the group nodes above `level` (all of them for -1) and collapse the rest, as
  // `groupDefaultExpanded` does. Two batch requests (one per direction) inside one mutation scope,
  // so the end-of-mutation work (`modelUpdated`, find refresh) runs once.
  setGroupsExpandedToLevel(level: number, source: "user" | "api" = "api"): void {
    if (this.groupColumns.length === 0 && !this.options.treeData) return;
    const expand: string[] = [];
    const collapse: string[] = [];
    for (const node of this.rowModel.getGroupNodes()) {
      const want = level < 0 || node.level < level;
      if (!!node.isExpanded === want) continue;
      (want ? expand : collapse).push(node.id);
    }
    if (expand.length === 0 && collapse.length === 0) return;
    this.asOneMutation(() => {
      if (collapse.length > 0) this.applyGroupExpansion({ groupIds: collapse, expanded: false }, source);
      if (expand.length > 0) this.applyGroupExpansion({ groupIds: expand, expanded: true }, source);
    });
  }

  private applyGroupExpansion(
    groupExpansion: NonNullable<IRowModelRequestParams["groupExpansion"]>,
    source: "user" | "api",
  ): void {
    if (this.groupColumns.length === 0 && !this.options.treeData) return;
    // The targets' state before the request, so `rowGroupOpened` can name only the nodes that
    // moved — non-expandable groups, unknown ids and nodes already in the state are left out.
    const before = new Map<string, boolean>();
    const targets = groupExpansion.all
      ? this.rowModel.getGroupNodes()
      : (groupExpansion.groupIds ?? (groupExpansion.groupId != null ? [groupExpansion.groupId] : []))
        .map(id => this.rowModel.getRowNode(id));
    for (const node of targets) if (node) before.set(node.id, !!node.isExpanded);
    this.applyRowModelRequest(() => this.createRowModelRequest(
      "group",
      { start: this.pageStartIdx, end: this.pageEndIdx },
      this.getInitialServerSideLoadRange(),
      this.paginationEnabled,
      undefined,
      groupExpansion,
    ));
    // Collapsing a hierarchy can remove enough display rows to invalidate the current page.
    this.clampPageToLastPage();
    this.clearSelectionForColumnChange();
    this.emit("rowsChanged", { reason: "group", firstRowIndex: 0, lastRowIndex: this.rowModel.getViewCount() - 1 });
    this.emit("paginationChanged", this.getPaginationInfo());
    const groupIds: string[] = [];
    let expanded = false;
    for (const [id, was] of before) {
      const now = !!this.rowModel.getRowNode(id)?.isExpanded;
      if (now === was) continue;
      groupIds.push(id);
      expanded = now;
    }
    // One request moves every target the same way (a single toggle moves one node), so the last
    // changed node's state is the event's.
    if (groupIds.length > 0) this.emit("rowGroupOpened", { groupIds, expanded, source });
  }

  getRowGroupColumns(): Column[] {
    return this.groupColumns.slice();
  }

  getPivotMode(): boolean {
    return this.pivotMode;
  }

  /**
   * Whether the pivot has any role filled: a row group, a pivot column, or a value. Pivot mode
   * with none of the three has nothing to display — no group tree to label, no generated columns
   * to fill — so the layout and the row set are both empty and the grid shows its blank-pivot
   * canvas instead (see {@link isPivotUnconfigured}). Roles are stored even while the mode is
   * off, hence the separate mode check there.
   */
  private isPivotConfigured(): boolean {
    return this.groupColumns.length > 0
      || this.pivotColumns.length > 0
      || this.aggregates.length > 0;
  }

  /**
   * Pivot mode is on but nothing is configured yet — the blank canvas an app or the column panel
   * fills in. Public so an app driving its own pivot UI can render the same empty state.
   */
  isPivotUnconfigured(): boolean {
    return this.pivotMode && !this.isPivotConfigured();
  }

  /**
   * Push the configured/unconfigured split down to the column model, which drops the auto-group
   * column while nothing is configured. Layout-affecting, so a change that actually rebuilt the
   * pivot layout is announced like any other pivot-driven column change: an unconfigured pivot's
   * discovery is empty either way, so `onPivotResult` sees an unchanged signature and would emit
   * nothing on its own (clearing the last pivot column with no values is exactly that case).
   */
  private syncPivotConfigured(): void {
    if (!this.columnModel.setPivotConfigured(this.isPivotConfigured())) return;
    this.clearSelectionForColumnChange();
    this.emitColumnsChanged({ reason: "pivot" });
  }

  getPivotColumns(): Column[] {
    return this.pivotColumns.slice();
  }

  /** Descriptors of the current generated pivot leaf columns, in header order. */
  getPivotResultColumns(): PivotResultColumnDescriptor[] {
    const out: PivotResultColumnDescriptor[] = [];
    const walk = (col: Column, path: string[]) => {
      if (col.children.length > 0) {
        for (const child of col.children) walk(child, [...path, col.label]);
        return;
      }
      const measure = parsePivotLeafColId(col.colId);
      out.push({
        colId: col.colId,
        label: col.label,
        groupPath: path,
        valueColId: measure?.valueColId ?? "",
        aggregateType: measure?.type as AggregateKind,
      });
    };
    for (const root of this.columnModel.getPivotResultRoots()) walk(root, []);
    return out;
  }

  /**
   * Turn pivot mode on or off. The mode owns a whole LAYER of state, not just the column layout:
   * off restores the source columns exactly *and* the row groups / values / pivot columns that
   * were in force before the mode turned on, so nothing configured for the pivot view leaks into
   * the flat grid. The pivot view's own layer is stashed on the way out, so turning the mode back
   * on reinstates the configuration the user left rather than starting from scratch.
   *
   * Filters and the quick filter deliberately stay put across the toggle: they select source rows,
   * which means the same thing in both modes.
   */
  /**
   * Why this grid cannot pivot, or null when it can. Tree data (client- or server-side) owns the
   * row hierarchy that pivot would take over. That is fixed for the life of the grid, so callers
   * can treat the answer as static — the UI uses it to hide or disable pivot affordances rather
   * than let users reach a refusal (see IGridCore.isPivotSupported). Both row models pivot: the
   * server-side one asks the server for the values (`IServerSideRequest.pivot`).
   */
  private pivotUnsupportedReason(): string | null {
    if (this.options.treeData) return "Pivot mode cannot be combined with tree data.";
    return null;
  }

  isPivotSupported(): boolean {
    return this.pivotUnsupportedReason() == null;
  }

  /**
   * Report the generated columns' truncation state, latched: every derive runs a discovery, so
   * emitting unconditionally would repeat an identical payload on every edit and every filter,
   * and an app showing a "columns hidden" notice would never learn when to take it down. Firing
   * on change alone makes the event the whole story — it starts, it moves, it ends.
   */
  private setPivotColumnLimit(truncatedColumnCount: number): void {
    if (truncatedColumnCount === this.pivotLimitTruncated) return;
    this.pivotLimitTruncated = truncatedColumnCount;
    this.emit("pivotColumnLimitReached", {
      limited: truncatedColumnCount > 0,
      truncatedColumnCount,
      maxPivotColumns: this.options.maxPivotColumns,
    });
  }

  setPivotMode(on: boolean): void {
    const unsupported = this.pivotUnsupportedReason();
    if (unsupported) {
      console.warn(unsupported);
      return;
    }
    if (on === this.pivotMode) return;
    this.pivotMode = on;
    if (!on) {
      this.stashedPivotLayer = this.capturePivotStateLayer();
      // Sorts on generated columns address columns that cease to exist here. Nothing outside pivot
      // mode can display or clear such an item, and a leftover one silently stops group buckets
      // from sorting, so they leave with the layout that owned them.
      this.dropPivotResultSorts();
      // Restore the source layout, then resynthesize the group display (auto columns, level tags)
      // for the non-pivot world — pivot display had forced singleColumn. The layer restore runs
      // between the two: after setPivotDisplay(false) so colIds resolve against the source
      // columns, before setRowGroupColumns so it synthesizes for the restored group model.
      this.columnModel.setPivotDisplay(false);
      // No base layer recorded (pivot mode came from the grid options, or from a view state that
      // predates the layers) = exit to no roles at all: everything set now belongs to the pivot
      // view, and there is no earlier state to claim it.
      this.restorePivotStateLayer(this.basePivotLayer ?? EMPTY_PIVOT_LAYER);
      this.basePivotLayer = null;
      this.columnModel.setRowGroupColumns(this.groupColumns.slice(), this.options.groupDisplayType, false);
      // Generated pivot columns are gone with the display, and the restored group model may not
      // synthesize an auto-group column at all, so sorts addressing either go with them (see
      // setRowGroupModel). `refreshPivotView` below re-derives with what is left.
      this.reconcileSortModelColumns();
      // The generated columns leave with the mode, so any truncation of them is over. Nothing else
      // reports it: without a discovery to run, onPivotResult never fires on the way out.
      this.setPivotColumnLimit(0);
      this.clearSelectionForColumnChange();
      // Rebuild the row pool / header for the restored column set BEFORE the repaint. Entering
      // pivot needs no such emit here: the layout swaps mid-request via onPivotResult, which
      // emits columnsChanged itself before rows paint.
      this.emitColumnsChanged({ reason: "pivot" });
    } else {
      this.basePivotLayer = this.capturePivotStateLayer();
      if (this.stashedPivotLayer) {
        this.restorePivotStateLayer(this.stashedPivotLayer);
        // The reinstated layer IS the live state now; keeping a copy would report a stale pivot
        // configuration through getPivotStateLayers / captureViewState.
        this.stashedPivotLayer = null;
      }
      this.clearSelectionForColumnChange();
    }
    this.refreshPivotView();
  }

  /**
   * The stashed pivot state layers: the state pivot mode exits to (while it is on) and the pivot
   * configuration it re-enters with (while it is off). Captured into the view state so a restored
   * view toggles the mode exactly like the live grid did.
   */
  getPivotStateLayers(): GridPivotStateLayers {
    return {
      ...(this.basePivotLayer ? { base: clonePivotLayer(this.basePivotLayer) } : {}),
      ...(this.stashedPivotLayer ? { pivot: clonePivotLayer(this.stashedPivotLayer) } : {}),
    };
  }

  /**
   * Replace both stashed layers (a view-state restore). Pure bookkeeping — it changes nothing that
   * is displayed, only what the next `setPivotMode` swaps in, so restores seed it *after* applying
   * the state they carry.
   */
  setPivotStateLayers(layers: GridPivotStateLayers): void {
    this.basePivotLayer = layers.base ? clonePivotLayer(layers.base) : null;
    this.stashedPivotLayer = layers.pivot ? clonePivotLayer(layers.pivot) : null;
  }

  // Snapshot the pivot-swappable role state as one layer, by public colId (see basePivotLayer).
  private capturePivotStateLayer(): GridPivotLayerState {
    const pivotColumnOrder = this.columnModel.getPivotLeafOrder();
    return {
      rowGroupColumns: this.groupColumns.map(col => col.colId),
      aggregateModel: this.getAggregateModelByColId(),
      pivotColumns: this.pivotColumns.map(col => col.colId),
      ...(pivotColumnOrder ? { pivotColumnOrder: pivotColumnOrder.slice() } : {}),
      aggregateScope: this.aggregateScope,
    };
  }

  /**
   * Adopt one layer as the live role state WITHOUT deriving — `setPivotMode`'s single
   * `refreshPivotView()` covers the derive for both directions. Entries whose column no longer
   * resolves drop out, like every other model reconcile.
   */
  private restorePivotStateLayer(layer: GridPivotLayerState): void {
    this.groupColumns = this.resolveRoleColumns(layer.rowGroupColumns, "group");
    this.pivotColumns = this.resolveRoleColumns(layer.pivotColumns, "pivot");
    this.aggregates = this.resolveAggregateModels(
      layer.aggregateModel.map(agg => ({ key: agg.colId, type: agg.type as AggregateKind })),
    );
    this.columnModel.setPivotLeafOrder(layer.pivotColumnOrder ?? null);
    // A layer captured in this session carries its scope; a deserialized one may not (the view
    // state has no scope field), in which case values need at least a page scope to show up.
    const scope = layer.aggregateScope
      ?? (this.aggregates.length > 0 && this.aggregateScope === "none" ? "page" : this.aggregateScope);
    this.aggregateScope = this.normalizeAggregateScope(scope);
    this.rowModel.setAggregateScope(this.aggregateScope);
  }

  // Drop sort items on generated pivot columns (see setPivotMode).
  private dropPivotResultSorts(): void {
    const items = this.sorts.items.filter(item => !item.col.isPivotResultColumn());
    if (items.length === this.sorts.items.length) return;
    this.sorts = new SortModel(items);
  }

  /**
   * Replace the set of columns pivoted on (order = pivot level). Stored even while pivot mode is
   * off; an empty array clears the columns but leaves the mode alone (the degenerate
   * grouped-aggregate view).
   */
  setPivotColumns(colIds: string[]): void {
    // Explicit role edit → reset any manual arrangement (see setAggregateModel).
    this.columnModel.setPivotLeafOrder(null);
    this.pivotColumns = this.resolveRoleColumns(colIds, "pivot");
    this.emit("pivotChanged", { pivotMode: this.pivotMode, pivotColumns: this.pivotColumns.map(c => c.colId) });
    if (!this.pivotMode) return;
    this.refreshPivotView();
  }

  /**
   * Replace the manual arrangement of the generated pivot columns (displayed leaf order by
   * generated colId; null restores the canonical layout). Stored even while pivot mode is off —
   * it applies on the next pivot layout build. Explicit role edits (setAggregateModel /
   * setPivotColumns) reset it.
   */
  setPivotColumnOrder(order: string[] | null): void {
    const changed = this.columnModel.setPivotLeafOrder(order);
    if (!changed || !this.columnModel.isPivotDisplayActive()) return;
    // setPivotLeafOrder already rebuilt the displayed layout; announce it like any other
    // pivot-driven column change so the header/rows repaint against the new tree.
    this.clearSelectionForColumnChange();
    this.emitColumnsChanged({ reason: "pivot" });
    this.emit("rowsChanged", { reason: "pivot", firstRowIndex: 0, lastRowIndex: this.rowModel.getViewCount() - 1 });
  }

  /** The manual arrangement of the generated pivot columns, or null when the layout is canonical. */
  getPivotColumnOrder(): string[] | null {
    return this.columnModel.getPivotLeafOrder();
  }

  // Shared re-derive tail for pivot state changes: one model request (whose onPivotResult call
  // reconciles the generated columns), then autosize + repaint bookkeeping, mirroring
  // setRowGroupModel.
  /**
   * Turn the pivot's total columns on, off or to the other side (`pivotRowTotals`). While pivoted
   * this re-derives the pivot (the generated columns change); otherwise it is stored for later.
   */
  setPivotRowTotals(position: GridOptions["pivotRowTotals"]): void {
    const next = position === "before" || position === "after" ? position : undefined;
    if (next === this.options.pivotRowTotals) return;
    this.options.pivotRowTotals = next;
    if (this.pivotMode) this.refreshPivotView();
  }

  private refreshPivotView(): void {
    this.applyRowModelRequest(() => this.createRowModelRequest("pivot", this.resetPageBlocks(), this.getInitialServerSideLoadRange()));
    const changedColIds = this.autosizeColumns();
    if (changedColIds.length > 0) this.emit("columnWidthsChanged", this.widthsChangedPayload(changedColIds));
    this.emit("rowsChanged", { reason: "pivot", firstRowIndex: 0, lastRowIndex: this.rowModel.getViewCount() - 1 });
    this.emit("paginationChanged", this.getPaginationInfo());
    this.emit("pivotChanged", { pivotMode: this.pivotMode, pivotColumns: this.pivotColumns.map(c => c.colId) });
  }

  // Re-resolve pivot columns against a rebuilt column set (colDef replacement creates new Column
  // instances), mirroring reconcileGroupModelColumns.
  private reconcilePivotModelColumns(): void {
    if (this.pivotColumns.length === 0) return;
    const resolved: Column[] = [];
    const seen = new Set<string>();
    for (const col of this.pivotColumns) {
      const next = this.resolveModelColumn({ col });
      if (!next || !next.pivotable || seen.has(next.instanceID)) continue;
      seen.add(next.instanceID);
      resolved.push(next);
    }
    this.pivotColumns = resolved;
  }

  // The pivot's measures: one entry per aggregate-model item, carrying the live source column.
  // Multiple aggregates of the same column are distinct measures.
  private buildPivotValueEntries(): PivotValueEntry[] {
    const entries: PivotValueEntry[] = [];
    for (const aggregate of this.aggregates) {
      const col = this.columnModel.getById(aggregate.key);
      if (!col || col.isInternal()) continue;
      entries.push({
        column: col,
        instanceID: col.instanceID,
        colId: col.colId,
        label: col.label,
        type: aggregate.type,
      });
    }
    return entries;
  }

  // Switch the visual grouping layout in place. The grouped row tree itself is unchanged, which
  // preserves expansion state; only the synthesized/tagged columns and full-width-row treatment
  // need to be rebuilt by the renderer.
  setGroupDisplayType(groupDisplayType: GroupDisplayType): void {
    if (this.options.groupDisplayType === groupDisplayType) return;

    this.options.groupDisplayType = groupDisplayType;
    this.columnModel.setRowGroupColumns(
      this.groupColumns,
      groupDisplayType,
      this.options.treeData != null,
    );
    // The auto-group column exists only under "singleColumn", so switching away retires it — and
    // with it any sort addressing it (see setRowGroupModel). No re-derive follows: the buckets keep
    // the order they are in (this switch deliberately leaves the row tree alone) until the next
    // request rebuilds them, but the model no longer reports — or captures — a sort on a column
    // that is not there.
    this.reconcileSortModelColumns();
    this.clearSelectionForColumnChange();
    this.emitColumnsChanged({ reason: "group" });

    const changedColIds = this.autosizeColumns();
    if (changedColIds.length > 0) this.emit("columnWidthsChanged", this.widthsChangedPayload(changedColIds));
  }

  setGroupSortMode(groupSortMode: GroupSortMode): void {
    if (this.options.groupSortMode === groupSortMode) return;
    this.options.groupSortMode = groupSortMode;
    if ((this.groupColumns.length === 0 && !this.options.treeData)
      || this.rowModel.getType() !== "clientSide") return;

    this.applyRowModelRequest(() => this.createRowModelRequest(
      "sort",
      { start: this.pageStartIdx, end: this.pageEndIdx },
      this.getInitialServerSideLoadRange(),
    ));
    this.selectionModel.clearAll();
    this.emitSelectionChanged("model");
    this.emit("rowsChanged", {
      reason: "sort",
      firstRowIndex: 0,
      lastRowIndex: this.rowModel.getViewCount() - 1,
    });
    this.emit("paginationChanged", this.getPaginationInfo());
  }

  /**
   * Change the footer rows of a grouped client-side view (`groupTotalRow` / `grandTotalRow`).
   * Presence-based: a supplied key (even `undefined`, which removes those footers) replaces that
   * option; omitted keys keep theirs. Footers are built with the group tree, so a change rebuilds
   * it (expansion state is kept); the cell range is cleared because the rows under it moved, row
   * selection is untouched. The server-side model warns once and ignores both.
   */
  setGroupTotalRows(options: Pick<GridOptions, "groupTotalRow" | "grandTotalRow">): void {
    const has = (key: string) => Object.prototype.hasOwnProperty.call(options, key);
    const groupTotalRow = has("groupTotalRow")
      ? resolveGroupTotalRowPosition(options.groupTotalRow)
      : this.options.groupTotalRow;
    const grandTotalRow = has("grandTotalRow")
      ? resolveGroupTotalRowPosition(options.grandTotalRow)
      : this.options.grandTotalRow;
    if (groupTotalRow === this.options.groupTotalRow && grandTotalRow === this.options.grandTotalRow) return;
    this.options.groupTotalRow = groupTotalRow;
    this.options.grandTotalRow = grandTotalRow;
    this.warnFooterRowsOnServerSide();
    if (this.rowModel.getType() !== "clientSide" || this.groupColumns.length === 0) return;

    this.applyRowModelRequest(() => this.createRowModelRequest(
      "group",
      { start: this.pageStartIdx, end: this.pageEndIdx },
    ));
    this.selectionModel.clearRange();
    this.invalidateGroupSelectionCaches();
    this.emitSelectionChanged("model");
    this.emit("rowsChanged", {
      reason: "group",
      firstRowIndex: 0,
      lastRowIndex: this.rowModel.getViewCount() - 1,
      rowCount: this.rowModel.getViewCount(),
    });
    this.emit("paginationChanged", this.getPaginationInfo());
  }

  /** Change the footer-row label callback (`groupTotalRowLabel`); repaints the visible rows. */
  setGroupTotalRowLabel(groupTotalRowLabel: GridOptions["groupTotalRowLabel"]): void {
    if (this.options.groupTotalRowLabel === groupTotalRowLabel) return;
    this.options.groupTotalRowLabel = groupTotalRowLabel;
    this.emit("rowsChanged", {
      reason: "refresh",
      firstRowIndex: 0,
      lastRowIndex: this.rowModel.getViewCount() - 1,
      rowCount: this.rowModel.getViewCount(),
    });
  }

  // The server-side listing has no slot for synthetic footer rows yet, so the options are ignored
  // there — said once per grid rather than on every request.
  private warnedFooterRowsOnServerSide = false;
  private warnFooterRowsOnServerSide(): void {
    if (this.warnedFooterRowsOnServerSide || this.rowModel.getType() !== "serverSide") return;
    if (this.options.groupTotalRow == null && this.options.grandTotalRow == null) return;
    this.warnedFooterRowsOnServerSide = true;
    console.warn("groupTotalRow / grandTotalRow are client-side row model options; the server-side row model ignores them.");
  }

  /** Change what dragging a generated pivot column does. Read live at drag time — no rebuild. */
  setPivotColumnMoveMode(mode: "measures" | "free"): void {
    this.options.pivotColumnMoveMode = mode;
  }

  setGroupRowsSelectable(groupRowsSelectable: boolean): void {
    if (this.options.groupRowsSelectable === groupRowsSelectable) return;

    this.options.groupRowsSelectable = groupRowsSelectable;
    // A group row may already own a cell/range/row selection. Clear selection when disabling so
    // the grid does not retain a visibly selected row that is no longer a valid selection target.
    if (!groupRowsSelectable) {
      this.selectionModel.clearAll();
      this.emitSelectionChanged("model");
      this.emitFocusChanged(null, "api");
    }
  }

  /**
   * Turn `groupSelectsChildren` on or off on a mounted grid. Leaf selection is kept either way;
   * turning it on drops any group row ids `groupRowsSelectable` had stored, since group rows are
   * then never selected as themselves. Rebinds the rows so group checkboxes repaint their derived
   * state (and the cursor stops on them in the checkbox column).
   */
  setGroupSelectsChildren(groupSelectsChildren: boolean): void {
    if (this.options.groupSelectsChildren === groupSelectsChildren) return;
    this.options.groupSelectsChildren = groupSelectsChildren;
    this.invalidateGroupSelectionCaches();
    this.pruneRemovedRowSelection();
    this.emit("rowsChanged", {
      reason: "refresh",
      firstRowIndex: 0,
      lastRowIndex: this.rowModel.getViewCount() - 1,
      rowCount: this.rowModel.getViewCount(),
    });
  }

  setGetRowHeight(getRowHeight: GridOptions["getRowHeight"]): void {
    if (this.options.getRowHeight === getRowHeight) return;
    this.options.getRowHeight = getRowHeight;
    this.resetRowHeights();
  }

  /** Ask `getRowHeight` again for every row and lay the body out from the answers. */
  resetRowHeights(): void {
    this.rowHeights.resetHeights();
    this.emit("rowsChanged", {
      reason: "refresh",
      firstRowIndex: 0,
      lastRowIndex: this.rowModel.getViewCount() - 1,
      rowCount: this.rowModel.getViewCount(),
    });
  }

  setIsRowSelectable(isRowSelectable: GridOptions["isRowSelectable"]): void {
    if (this.options.isRowSelectable === isRowSelectable) return;
    this.options.isRowSelectable = isRowSelectable;
    // Rows already selected may fail the new predicate; emits selectionChanged when it prunes.
    this.pruneRemovedRowSelection();
    // Rebind visible rows so checkbox cells repaint their disabled state, and refresh the header
    // select-all tri-state (its "all" now spans a different checkable set).
    this.emit("rowsChanged", {
      reason: "refresh",
      firstRowIndex: 0,
      lastRowIndex: this.rowModel.getViewCount() - 1,
      rowCount: this.rowModel.getViewCount(),
    });
  }

  setRowSelectionOptions(rowSelection: GridOptions["rowSelection"]): void {
    const rangeSnapshot = this.captureRangeColumnSnapshot();
    const objectOptions = typeof rowSelection === "object" ? rowSelection : undefined;
    const nextEnabled = objectOptions ? true : isTrue(rowSelection);
    const nextMode = objectOptions?.mode ?? "multiple";
    const nextCheckboxes = !!objectOptions && isTrue(objectOptions.checkboxes);
    const nextHeaderCheckbox = nextCheckboxes
      && nextMode !== "single"
      && (objectOptions?.headerCheckbox ?? true);
    const nextPinnable = objectOptions?.checkboxColumnPinnable ?? true;
    const nextPinned = objectOptions?.checkboxColumnPinned === undefined
      ? "left"
      : objectOptions.checkboxColumnPinned;
    const nextOnClick = isTrue(objectOptions?.enableClickSelection);

    const unchanged = this.options.rowSelection === nextEnabled
      && this.options.rowSelectionMode === nextMode
      && this.options.rowSelectionCheckboxes === nextCheckboxes
      && this.options.rowSelectionHeaderCheckbox === nextHeaderCheckbox
      && this.options.rowSelectionCheckboxColumnPinnable === nextPinnable
      && this.options.rowSelectionCheckboxColumnPinned === nextPinned
      && this.options.rowSelectionOnClick === nextOnClick;
    if (unchanged) return;

    this.options.rowSelection = nextEnabled;
    this.options.rowSelectionMode = nextMode;
    this.options.rowSelectionCheckboxes = nextCheckboxes;
    this.options.rowSelectionHeaderCheckbox = nextHeaderCheckbox;
    this.options.rowSelectionCheckboxColumnPinnable = nextPinnable;
    this.options.rowSelectionCheckboxColumnPinned = nextPinned;
    this.options.rowSelectionOnClick = nextOnClick;

    // Under a server-side select-all these are the loaded selected rows; single mode keeps the
    // first of them as an explicit selection (single mode never holds a select-all).
    const selectedIds = [...this.selectionModel.getSelectedRowIds()];
    if (!nextEnabled && this.selectionModel.hasRowSelection()) {
      this.selectionModel.clearRows();
      this.emitSelectionChanged("model");
    } else if (nextMode === "single"
      && (selectedIds.length > 1 || this.selectionModel.isSelectAllMode())) {
      this.selectionModel.setSelectedRowIds(selectedIds.slice(0, 1), "set");
      this.emitSelectionChanged("model");
    }

    if (this.selectionModel.reconcileActiveColumn()) {
      this.emitSelectionChanged("model");
      this.emitFocusChanged(this.selectionModel.getActiveCell(), "api");
    }

    this.columnModel.updateSelectionCheckboxColumn();
    this.reconcileSelectionAfterColumnDefs(rangeSnapshot, false, false);
    this.emitColumnsChanged({ reason: "defs" });
  }

  getKeyboardNavigationMode(): TreeDataKeyboardNavigationMode {
    return this.options.treeData ? this.keyboardNavigationMode : "grid";
  }

  setKeyboardNavigationMode(
    mode: TreeDataKeyboardNavigationMode,
    source: "api" | "shortcut" | "options" = "api",
  ): void {
    const next = this.options.treeData ? mode : "grid";
    if (this.keyboardNavigationMode === next) return;
    const previousMode = this.keyboardNavigationMode;
    this.keyboardNavigationMode = next;
    if (this.options.treeData) this.options.treeData.keyboardNavigationMode = next;
    this.emit("keyboardNavigationModeChanged", { mode: next, previousMode, source });
  }

  setTreeDataKeyboardNavigationOptions(
    mode: TreeDataKeyboardNavigationMode = "grid",
    enableModeSwitch: boolean = false,
  ): void {
    if (!this.options.treeData) return;
    this.options.treeData.enableKeyboardNavigationModeSwitch = enableModeSwitch;
    this.setKeyboardNavigationMode(mode, "options");
  }

  private navigateTree(command: "expand" | "collapse" | "parent"): void {
    if (!this.options.treeData || this.keyboardNavigationMode !== "hierarchy") return;
    const active = this.selectionModel.getActiveCell();
    const hierarchy = this.columnModel.getHierarchyColumn();
    if (!active || !hierarchy) return;
    const activeColumn = this.columnModel.getLeaves()[active.colIdx];
    if (activeColumn?.instanceID !== hierarchy.instanceID) return;

    const node = active.rowPinned
      ? this.getDisplayedPinnedRow(active.rowPinned, active.row)
      : this.rowModel.getRowNodeAtViewIndex(active.row);
    if (!node) return;

    // Non-expandable groups (pivot mode's deepest level, the pivot grand-total row) ignore
    // keyboard expand/collapse — their children are hidden leaf rows. A server-side tree parent
    // has no materialized children yet, so expandability is the node's declared answer, not its
    // `children` array: Ctrl/Cmd+Right on one expands it and fetches the block.
    if (node.expandable === false) return;
    const expandable = isExpandableNode(node);
    if (command === "expand" || (command === "collapse" && expandable && node.isExpanded)) {
      const targetExpanded = command === "expand";
      if (!expandable || node.isExpanded === targetExpanded) return;
      // Only the tree-data keyboard shortcuts dispatch treeNavigate.
      this.toggleGroupExpand(node.id, targetExpanded, "user");

      // toggleGroupExpand reconciles selection because the visible row set changed. Restore focus
      // to the same hierarchy node, whose page-local index may have changed after page clamping.
      const updated = this.rowModel.getRowNode(node.id);
      const pinnedIndex = active.rowPinned
        ? this.displayedPinnedRows[active.rowPinned].findIndex(row => row.id === node.id)
        : -1;
      const localViewIndex = updated ? updated.viewIndex - this.getPageStartIdx() : -1;
      if (active.rowPinned && pinnedIndex >= 0) {
        this.selectionModel.selectSingleCell(pinnedIndex, active.colIdx, active.rowPinned);
        this.emitSelectionChanged("keyboard");
        this.emitFocusChanged(this.selectionModel.getActiveCell(), "keyboard");
      } else if (localViewIndex >= 0 && localViewIndex < this.rowModel.getViewCount()) {
        this.selectionModel.selectSingleCell(localViewIndex, active.colIdx);
        this.emitSelectionChanged("keyboard");
        this.emitFocusChanged(this.selectionModel.getActiveCell(), "keyboard");
      }
      return;
    }

    // Ctrl/Cmd+Left follows the tree-view fallback: collapse an expanded parent first, then move
    // to the direct parent when the current node is a leaf or is already collapsed.
    if (!node.parentId) return;
    const parent = this.rowModel.getRowNode(node.parentId);
    if (!parent || parent.viewIndex < 0) return;

    const pinnedParentIndex = active.rowPinned
      ? this.displayedPinnedRows[active.rowPinned].findIndex(row => row.id === parent.id)
      : -1;
    if (active.rowPinned && pinnedParentIndex >= 0) {
      this.selectionModel.selectSingleCell(pinnedParentIndex, active.colIdx, active.rowPinned);
      this.emitSelectionChanged("keyboard");
      this.emitFocusChanged(this.selectionModel.getActiveCell(), "keyboard");
      return;
    }

    if (this.paginationEnabled) {
      const pageSize = this.pageEndIdx - this.pageStartIdx;
      if (pageSize <= 0) return;
      const targetPage = Math.floor(parent.viewIndex / pageSize);
      const currentPage = Math.floor(this.pageStartIdx / pageSize);
      if (targetPage !== currentPage) this.applyPagination(targetPage, pageSize, true);
    }

    const localViewIndex = parent.viewIndex - this.getPageStartIdx();
    if (localViewIndex < 0 || localViewIndex >= this.rowModel.getViewCount()) return;
    this.selectionModel.selectSingleCell(localViewIndex, active.colIdx);
    this.emitSelectionChanged("keyboard");
    this.emitFocusChanged(this.selectionModel.getActiveCell(), "keyboard");
  }

  setPinnedRowOptions(options: {
    pinnedTopRowData?: any[];
    pinnedBottomRowData?: any[];
    isRowPinned?: GridOptions["isRowPinned"];
    groupRowsSticky?: boolean;
  }): void {
    if (options.pinnedTopRowData !== undefined) this.options.pinnedTopRowData = options.pinnedTopRowData;
    if (options.pinnedBottomRowData !== undefined) this.options.pinnedBottomRowData = options.pinnedBottomRowData;
    if ("isRowPinned" in options) this.options.isRowPinned = options.isRowPinned;
    if (options.groupRowsSticky !== undefined) this.options.groupRowsSticky = options.groupRowsSticky;
  }

  setRuntimeOptions(options: RuntimeGridOptions): void {
    const cellSelectionBecameDisabled =
      this.options.cellSelection === true && options.cellSelection !== true;
    const columnSelectionBecameDisabled =
      this.options.columnSelection && !options.columnSelection
      && this.selectionModel.getSelectedColumnIds().size > 0;
    const headerNavigationBecameDisabled =
      this.options.headerKeyboardNavigation && !options.headerKeyboardNavigation
      && this.headerFocusColIdx != null;

    Object.assign(this.options, options, {
      asyncTransactionWaitMs: resolveAsyncTransactionWaitMs(options.asyncTransactionWaitMs),
      rowDragManaged: isTrue(options.rowDragManaged),
      rowDragMultiRow: isTrue(options.rowDragMultiRow),
      // Unset falls back to the construction default, which depends on the row model.
      autosizeColumnsOnDataChange: options.autosizeColumnsOnDataChange ?? (this.rowModel.getType() === "serverSide"),
      domLayout: resolveDomLayout(options.domLayout),
    });

    if (cellSelectionBecameDisabled || columnSelectionBecameDisabled) {
      this.selectionModel.clearAll();
      this.emitSelectionChanged("model");
      this.emitFocusChanged(null, "api");
    }
    // Evict a cursor already sitting in the header, mirroring the selection clear above — the
    // seeding gate lives in setHeaderFocus, but a cursor placed before the flip must not survive it.
    if (headerNavigationBecameDisabled) this.setHeaderFocus(null, "api");
  }

  private setSortModelForCol(col: Column, dir: "asc" | "desc" | null = "asc"): boolean {
    const currSortID = this.sorts.id;
    const traverse = (column: Column) => {
      if (column.sortable) this.sorts.updateItem(column, dir);
      if (column.children.length === 0) return;
      for (const child of column.getVisibleLeaves()) {
        traverse(child);
      }
    };

    traverse(col);

    // Clean up any parent columns that are present in the sort model but shouldn't be since their children are now sorted individually
    const parentCols = new Set<Column>();
    for (const sort of this.sorts.items) {
      if (sort.col.children.length > 0) {
        parentCols.add(sort.col);
      }
    }
    this.sorts.bulkUpdate([...parentCols], null);
    return this.sorts.id !== currSortID;
  }

  toggleSort(col: Column, additive: boolean = false) {
    if (!col.sortable) return;
    let curr: SortItem | undefined;
    if (col.children.length > 0) {
      // Find the first child that has a sort applied on and use its dir as reference.
      const children = col.getVisibleLeaves();
      for (const child of children) {
        for (const sort of this.sorts.items) {
          if (sort.col.instanceID === child.instanceID) {
            curr = sort;
            break;
          }
        }
        if (curr) break;
      }
    } else {
      curr = this.sorts.items.find(s => s.col.instanceID === col.instanceID);
    }

    // Advance through the configured sort cycle: a column's order (its own, or inherited from
    // `defaultColDef`) wins, falling back to the built-in default.
    const order = col.sortingOrder ?? ["asc", "desc", null];
    const nextDir = nextSortDir(curr?.dir ?? null, order);

    // A non-additive (plain) sort replaces the whole sort model: clear every other sorted column
    // first, then apply this one. Additive sorts (Ctrl/⌘ icon-click, or the Shift+click shortcut)
    // leave the existing sort model in place and just update this column.
    let clearedIds: string[] = [];
    if (!additive) {
      const keep = new Set(col.getLeaves().map(c => c.instanceID));
      const others = this.sorts.items.map(s => s.col).filter(c => !keep.has(c.instanceID));
      if (others.length > 0) {
        clearedIds = others.flatMap(c => c.getVisibleLeaves().map(l => l.instanceID));
        this.sorts.bulkUpdate(others, null);
      }
    }

    const applied = this.setSortModelForCol(col, nextDir);
    if (!applied && clearedIds.length === 0) return;

    const changedColIds = [
      ...clearedIds,
      ...(col.children.length > 0 ? col.getVisibleLeaves().map(c => c.instanceID) : [col.instanceID]),
    ];
    this.applySortRequest(changedColIds);
  }

  getPageStartIdx(): number {
    return this.paginationEnabled ? this.pageStartIdx : 0;
  }

  getPaginationInfo(): GridEventPaginationChangedParams {
    const pageSize = this.pageEndIdx - this.pageStartIdx;
    // getViewTotalCount, not getRowCount: pagination pages over the filtered view. On the
    // server-side model and while grouping the two are identical; on the client-side model
    // getRowCount ignores filtering and would overcount pages under an active filter.
    const totalRowCount = this.rowModel.getViewTotalCount();
    this.totalPages = pageSize > 0 ? Math.ceil(totalRowCount / pageSize) : 1;
    return {
      paginationEnabled: this.paginationEnabled,
      pageIndex: pageSize <= 0 ? 0 : this.pageStartIdx / pageSize,
      pageSize: pageSize,
      totalRowCount: totalRowCount,
      totalPageCount: this.totalPages,
      totalRowCountKnown: this.rowModel.isTotalRowCountKnown?.() ?? true,
      pageSizes: this.pageSizes,
    };
  }

  /**
   * A row's index in the CURRENT PAGE's view space — the space of `getRowNodeAtViewIndex`, the body
   * slots and `getViewCount` — whichever space the row model stamped on `node.viewIndex`. The two
   * differ under pagination: the client-side model stamps grouped and tree views over the whole
   * flattened list (pagination slices it afterwards), while flat and server-side views stamp the
   * page. Anything that mixes a node's own `viewIndex` with page slots (the sticky ancestor stack)
   * must translate through here.
   *
   * Negative for a row on an earlier page (a group header that scrolled off with the previous page
   * while its children continue on this one), at or past `getViewCount()` for a later page, and
   * undefined when the row holds no slot at all (filtered out, under a collapsed parent).
   * {@link getViewIndexForRowId} is the on-page-only sibling (null for any row off this page).
   */
  getPageViewIndex(node: Pick<IRowNode, "id" | "viewIndex">): number | undefined {
    // Fast path, and the common case: the stamped index already names this row's slot on the page.
    // Negative indexes included — the server-side model stamps rows on earlier pages page-relative
    // (below zero) and resolves them; the identity check keeps the `-1` "no slot" sentinel honest.
    if (this.rowModel.getRowNodeAtViewIndex(node.viewIndex)?.id === node.id) {
      return node.viewIndex;
    }
    const full = this.rowModel.getViewIndexInFullView?.(String(node.id));
    if (full == null) return undefined;
    return full - this.getPageStartIdx();
  }

  getRowNumberForViewIndex(viewIndex: number): number {
    return (this.paginationEnabled ? this.pageStartIdx : 0) + viewIndex + 1;
  }

  private resetPageBlocks(): { start: number, end: number } {
    const pageSize = this.pageEndIdx - this.pageStartIdx;
    this.pageStartIdx = 0;
    this.pageEndIdx = this.pageStartIdx + pageSize;
    return { start: this.pageStartIdx, end: this.pageEndIdx };
  }

  // Page range for a filter/sort/quickFilter model change: reset to page 1 when the trigger is in
  // `resetPageOn`, otherwise keep the current page (the caller clamps afterwards if the change
  // shrank the row count past it). Mutates the page indices — must run BEFORE
  // getInitialServerSideLoadRange(), which reads them.
  private pageRangeFor(trigger: ResetPageTrigger): { start: number; end: number } {
    if (!this.paginationEnabled || this.options.resetPageOn.includes(trigger)) {
      return this.resetPageBlocks();
    }
    return { start: this.pageStartIdx, end: this.pageEndIdx };
  }

  // A model change can remove enough rows to invalidate the current page. Keep the core page range
  // on the last valid page and rebuild the paginated slice so the viewport cannot remain empty with
  // a stale out-of-range offset. Client-side only at the filter call sites — the server-side row
  // count is provisional right after a purge, and its onRows snap-back already clamps once the
  // total pins down.
  private clampPageToLastPage(): void {
    if (!this.paginationEnabled) return;
    const pageSize = this.pageEndIdx - this.pageStartIdx;
    const lastPageIndex = pageSize > 0
      ? Math.max(Math.ceil(this.rowModel.getViewTotalCount() / pageSize) - 1, 0)
      : 0;
    const currentPageIndex = pageSize > 0 ? Math.floor(this.pageStartIdx / pageSize) : 0;
    if (currentPageIndex <= lastPageIndex) return;
    this.pageStartIdx = lastPageIndex * pageSize;
    this.pageEndIdx = this.pageStartIdx + pageSize;
    this.applyRowModelRequest(() => this.createRowModelRequest(
      "pagination",
      { start: this.pageStartIdx, end: this.pageEndIdx },
      this.getInitialServerSideLoadRange(),
      true,
    ));
  }

  applyPagination(pageIdx: number, pageSize: number, enabled: boolean = this.paginationEnabled) {
    // Auto page size owns the size: whatever a caller (the footer, setPagination, a restored state)
    // passes, the page holds the rows that fit the body once that is measured.
    if (this.options.paginationAutoPageSize && this.pageCapacity != null && pageSize !== this.pageCapacity) {
      const firstRow = pageIdx * pageSize;
      pageSize = this.pageCapacity;
      pageIdx = Math.floor(firstRow / pageSize);
    }
    this.paginationEnabled = enabled;
    this.pageStartIdx = pageIdx * pageSize;
    this.pageEndIdx = this.pageStartIdx + pageSize;
    const loadRange = this.getInitialServerSideLoadRange();
    this.applyRowModelRequest(() => this.createRowModelRequest("pagination", { start: this.pageStartIdx, end: this.pageEndIdx }, loadRange, enabled));
  }

  /**
   * Live `pageSize` / `pageSizes` / `paginationAutoPageSize` (`updateGridOptions`). Presence-based:
   * a supplied key — even `undefined`, which restores the default — replaces that option; omitted
   * keys keep theirs. A new page size re-pages from the first page, exactly as `api.setPageSize`
   * does; the size already in force changes nothing. A changed selector list or auto mode alone
   * re-announces `paginationChanged` so the footer rebuilds.
   */
  setPageSizeOptions(options: Pick<GridOptions, "pageSize" | "pageSizes" | "paginationAutoPageSize">): void {
    const has = (key: string) => Object.prototype.hasOwnProperty.call(options, key);
    const current = this.getPaginationInfo();
    const wasAuto = this.options.paginationAutoPageSize;
    if (has("paginationAutoPageSize")) this.options.paginationAutoPageSize = options.paginationAutoPageSize === true;
    const auto = this.options.paginationAutoPageSize;

    let requested: number | undefined;
    if (has("pageSize")) {
      const next = options.pageSize ?? 100;
      if (!Number.isInteger(next) || next <= 0) {
        console.warn(`pageSize must be a positive integer; got ${options.pageSize}. Ignoring.`);
      } else {
        this.options.pageSize = next;
        if (auto) {
          if (next !== current.pageSize) this.warnAutoPageSizeOverride("pageSize");
        } else {
          requested = next;
        }
      }
    }
    // Leaving auto mode hands the page back to the configured size.
    if (wasAuto && !auto && requested === undefined) requested = this.options.pageSize;

    const previousSizes = this.pageSizes;
    if (has("pageSizes")) this.suppliedPageSizes = options.pageSizes ?? undefined;
    if (has("pageSizes") || requested !== undefined) {
      // The size the selector must offer: the one about to be in force (auto mode hides the
      // selector, so its list keeps the configured size rather than the measured one).
      const offered = requested ?? (auto ? this.options.pageSize : current.pageSize);
      // Warn about a missing size only for a list supplied in this very update.
      this.pageSizes = GridCore.resolvePageSizes(offered, this.suppliedPageSizes, has("pageSizes"));
      this.options.pageSizes = this.pageSizes;
    }
    const sizesChanged = previousSizes.length !== this.pageSizes.length
      || previousSizes.some((size, i) => size !== this.pageSizes[i]);

    if (auto && !wasAuto && this.pageCapacity != null && this.pageCapacity !== current.pageSize) {
      this.applyAutoPageSize();
      return;
    }
    if (requested !== undefined && requested !== current.pageSize) {
      this.applyPagination(0, requested, current.paginationEnabled);
      return;
    }
    if (sizesChanged || auto !== wasAuto) this.emit("paginationChanged", this.getPaginationInfo());
  }

  /**
   * The body's height in px, reported by the renderer whenever it changes. Under
   * `paginationAutoPageSize` it decides the page size: the rows of the grid-wide `rowHeight` that
   * fit, at least one. Only a change in that row count re-pages.
   */
  setPageViewportHeight(heightPx: number): void {
    if (!(heightPx > 0)) return;
    const capacity = Math.max(1, Math.floor(heightPx / Math.max(1, this.options.rowHeight)));
    if (capacity === this.pageCapacity) return;
    this.pageCapacity = capacity;
    this.applyAutoPageSize();
  }

  /** Re-page to the measured capacity, keeping the current page's first row on the new page. */
  private applyAutoPageSize(): void {
    if (!this.options.paginationAutoPageSize || this.pageCapacity == null) return;
    const { pageSize, pageIndex, paginationEnabled } = this.getPaginationInfo();
    if (pageSize === this.pageCapacity) return;
    this.applyPagination(pageIndex, pageSize, paginationEnabled);
  }

  isPaginationAutoPageSize(): boolean {
    return this.options.paginationAutoPageSize;
  }

  /** Once per grid: a page size asked for while `paginationAutoPageSize` owns it. */
  warnAutoPageSizeOverride(source: string): void {
    if (this.warnedAutoPageSizeOverride) return;
    this.warnedAutoPageSizeOverride = true;
    console.warn(`${source} is ignored while paginationAutoPageSize is on: the page holds the rows that fit the body.`);
  }

  refreshRows(reason: RowDataChangeReason = "refresh", range: { start: number; end: number } = { start: this.pageStartIdx, end: this.pageEndIdx }) {
    const requestRange = this.paginationEnabled && reason === "viewport"
      ? { start: this.pageStartIdx + range.start, end: this.pageStartIdx + range.end }
      : range;
    const loadRange = reason === "viewport"
      ? this.getServerSideBlockRange(requestRange)
      : this.getInitialServerSideLoadRange();
    this.applyRowModelRequest(() => this.createRowModelRequest(reason, requestRange, loadRange));
  }

  private getInitialServerSideLoadRange(): { start: number; end: number } | undefined {
    if (this.rowModel.getType() !== "serverSide") return undefined;
    if (!this.paginationEnabled) return undefined;
    const blockSize = Math.max(1, this.options.serverSideBlockSize);
    return {
      start: this.pageStartIdx,
      end: Math.min(this.pageEndIdx, this.pageStartIdx + blockSize),
    };
  }

  private getServerSideBlockRange(range: { start: number; end: number }): { start: number; end: number } | undefined {
    if (this.rowModel.getType() !== "serverSide") return undefined;
    const blockSize = Math.max(1, this.options.serverSideBlockSize);
    if (!this.paginationEnabled) {
      const blockStart = Math.floor(range.start / blockSize) * blockSize;
      const blockEnd = Math.ceil(Math.max(range.end, blockStart + 1) / blockSize) * blockSize;
      return { start: blockStart, end: blockEnd };
    }

    const pageOffset = Math.max(0, range.start - this.pageStartIdx);
    const blockStart = this.pageStartIdx + Math.floor(pageOffset / blockSize) * blockSize;
    const blockEnd = this.pageStartIdx + Math.ceil(
      Math.max(range.end - this.pageStartIdx, pageOffset + 1) / blockSize
    ) * blockSize;
    return {
      start: blockStart,
      end: Math.min(this.pageEndIdx, blockEnd),
    };
  }

  setServerSideDataSource(callback: IServerSideDataSource | null) {
    if (this.rowModel.getType() !== "serverSide") {
      console.warn("Setting server-side data source on 'clientSide' row model has no effect.");
      return;
    }
    (this.rowModel as any).serverDataSource = callback;
    // A new data source is a new dataset: a select-all over the old one means nothing here.
    if (this.selectionModel.leaveSelectAll()) this.emitSelectionChanged("model");
    this.refreshRows("refresh");
  }

  // Re-invoke the server-side data source because the server's data changed — distinct from
  // refreshRows, which only re-derives/redraws. Optionally scoped to one group subtree; purge
  // drops affected rows immediately, otherwise current rows stay rendered while replacements load.
  async refreshServerSideData(options?: ServerSideRefreshOptions): Promise<boolean> {
    if (this.rowModel.getType() !== "serverSide" || !this.rowModel.refreshServerSideData) {
      console.warn("refreshServerSideData has no effect on the 'clientSide' row model.");
      return false;
    }
    const result = this.rowModel.refreshServerSideData(options, this.requestIdCounter++);
    // A purge drops the rows synchronously, before the returned promise settles.
    this.clearHistoryOnServerSideStoreReset();
    return result;
  }

  setServerSideAggregationSource(callback: IServerSideDataSource["getAggregates"] | null) {
    if (this.rowModel.getType() !== "serverSide") {
      console.warn("Setting server-side aggregation source on 'clientSide' row model has no effect.");
      return;
    }
    (this.rowModel as any).serverAggregationSource = callback;
    // applyAggregateRequest re-normalizes the scope: clearing the option drops "all" to "page"
    // only when the data source has no getAggregates of its own to fall back on.
    this.applyAggregateRequest("aggregateModel", "dataSource");
  }

  setAggregateScope(scope: AggregateScope) {
    scope = this.normalizeAggregateScope(scope);
    if (this.aggregateScope === scope) return;
    this.aggregateScope = scope;
    this.rowModel.setAggregateScope(scope);
    this.applyAggregateRequest("aggregateScope", "scope");
  }

  setAggregateModel(aggregates: AggregateModel[]) {
    // An explicit role edit resets any manual pivot arrangement — the canonical layout (which
    // this model's order determines) becomes visible again, so the wells/menus stay functional.
    this.columnModel.setPivotLeafOrder(null);
    this.aggregates = this.resolveAggregateModels(aggregates);
    if (this.aggregates.length > 0 && this.aggregateScope === "none") {
      this.aggregateScope = this.normalizeAggregateScope("page");
      this.rowModel.setAggregateScope(this.aggregateScope);
    }
    this.applyAggregateRequest("aggregateModel", "model");
  }

  private applyAggregateRequest(
    reason: "aggregateScope" | "aggregateModel",
    aggregateReason?: IRowModelOnAggregatesParams["reason"],
  ): void {
    const normalizedScope = this.normalizeAggregateScope(this.aggregateScope);
    if (normalizedScope !== this.aggregateScope) {
      this.aggregateScope = normalizedScope;
      this.rowModel.setAggregateScope(normalizedScope);
    }
    this.applyRowModelRequest(() => this.createRowModelRequest(
      reason,
      { start: this.pageStartIdx, end: this.pageEndIdx },
      undefined,
      this.paginationEnabled,
      aggregateReason,
    ));
  }

  /** Whether aggregate scope "all" is unavailable right now — the server-side row model without a
   * server aggregation source (the data source's `getAggregates` or `serverSideAggregationSource`).
   * The client-side model holds every row, so it is never locked. */
  isAggregateScopeLockedToPage(): boolean {
    return this.rowModel.canAggregateWholeDataset?.() === false;
  }

  private normalizeAggregateScope(scope: AggregateScope): AggregateScope {
    if (scope === "all" && this.isAggregateScopeLockedToPage()) return "page";
    return scope;
  }

  getRowIdAtViewIndex(displayedIndex: number): GridId | null {
    return this.rowModel.getRowNodeAtViewIndex(displayedIndex)?.id || null;
  }

  // Whether the row at a view index can hold a cell selection / be a navigation target. Group rows
  // are skipped unless groupRowsSelectable is enabled; all leaf rows are selectable.
  private isViewRowSelectable(viewIdx: number): boolean {
    const node = this.rowModel.getRowNodeAtViewIndex(viewIdx);
    return !node || this.isNodeSelectable(node);
  }

  private isNodeSelectable(node: IRowNode): boolean {
    if (this.isBodyRowPinned(node.id)) return false;
    if (!node.isGroup) return true;
    // While pivoted the group rows ARE the data — the cell cursor and ranges work on them without
    // opting into groupRowsSelectable, which governs group rows in ordinary grouped views (and
    // row-checkability everywhere, see isNodeCheckable).
    return this.options.groupRowsSelectable || this.pivotMode;
  }

  // Whether a cell of `row` can carry an ActionFrame. Group rows follow isNodeSelectable's group
  // clause, so a frame opens exactly where the cell cursor can land; it is not reused wholesale
  // because it also refuses manually pinned body rows, which keep their frames. A full-width group
  // row has one cell, the host standing in for the nominal column, so no other column has a cell
  // there to frame.
  private canHostActionFrame(row: IRowNode, col: Column): boolean {
    if (row.isGroup && !(this.options.groupRowsSelectable || this.pivotMode)) return false;
    if (this.isFullWidthNode(row)) {
      return this.columnModel.getFullWidthNominalLeaf()?.instanceID === col.instanceID;
    }
    return true;
  }

  // Whether a row can be ROW-selected (checked). Narrower than isNodeSelectable, which also decides
  // navigation stops: an app-disabled row (isRowSelectable → false) stays a live cursor target but
  // cannot join the row selection through any route, and pivot rows are cursor targets without
  // becoming checkable.
  private isNodeCheckable(node: IRowNode): boolean {
    if (this.isBodyRowPinned(node.id)) return false;
    // Under groupSelectsChildren a group row is never selected as itself — its check state is
    // derived from its leaves — even where groupRowsSelectable makes it a cell-selection target.
    if (node.isGroup && (!this.options.groupRowsSelectable || this.groupSelectsChildrenActive())) {
      return false;
    }
    // A footer repeats its group's totals; it is never a row of the selection in any mode.
    if (node.footer) return false;
    return this.options.isRowSelectable?.(node) !== false;
  }

  // groupSelectsChildren is in force: the option is on, rows select in "multiple" mode (a subtree
  // is many rows, which single mode cannot hold) and the grid is not pivoted (pivot group rows are
  // the data, and keep today's behaviour).
  private groupSelectsChildrenActive(): boolean {
    return this.options.groupSelectsChildren
      && this.options.rowSelectionMode !== "single"
      && !this.pivotMode;
  }

  // A row whose check gesture stands for a subtree: a group row, or a tree-data parent (a data row
  // that owns children). Tree leaves and ordinary rows select as themselves.
  private isSubtreeSelectionNode(node: IRowNode): boolean {
    if (!this.groupSelectsChildrenActive() || node.footer) return false;
    return node.isGroup || (!!node.isTreeData && isExpandableNode(node));
  }

  /** Whether the body row at `viewIdx` selects as a subtree under `groupSelectsChildren`. */
  isSubtreeSelectionRow(viewIdx: number): boolean {
    const node = this.rowModel.getRowNodeAtViewIndex(viewIdx);
    return !!node && this.isSubtreeSelectionNode(node);
  }

  /**
   * The row ids a check gesture on the body row at `viewIdx` adds or removes under
   * `groupSelectsChildren`, or null when the row is checked as itself (the option is off, or the
   * row is a leaf). A group contributes every checkable descendant leaf, collapsed ones included; a
   * tree parent contributes itself (when checkable) and every checkable descendant. Filtered-out
   * rows never count. The client-side model walks the node's children; the server-side model can
   * only see LOADED rows in the current view, so it scans the group's visible span instead.
   */
  getRowSelectionTargetsAtViewIndex(viewIdx: number): string[] | null {
    const node = this.rowModel.getRowNodeAtViewIndex(viewIdx);
    if (!node || !this.isSubtreeSelectionNode(node)) return null;
    const ids: string[] = [];
    if (this.rowModel.getType() === "serverSide") {
      const end = this.rowModel.getSubtreeEndViewIndex?.(node.id) ?? viewIdx;
      for (let i = viewIdx; i <= end; i++) {
        const row = this.rowModel.getRowNodeAtViewIndex(i);
        if (row && !row.isGroup && this.isNodeCheckable(row)) ids.push(row.id);
      }
      return ids;
    }
    const visit = (row: IRowNode) => {
      if (!row.isGroup && this.isNodeCheckable(row) && this.isFilteredInDataRow(row)) {
        ids.push(row.id);
      }
      if (row.children) for (const child of row.children) visit(child);
    };
    visit(node);
    return ids;
  }

  /**
   * The derived check state of a subtree-selecting row (see getRowSelectionTargetsAtViewIndex):
   * "all" when every one of its selectable rows is selected, "some" when part of them are, "none"
   * when none are, and "empty" when it has no selectable row at all (its checkbox is disabled).
   * Null for a row checked as itself. Drives the group checkbox's tick / dash / disabled paint and
   * `aria-checked`; cached until the selection or the rows change.
   */
  getRowSelectionStateAtViewIndex(viewIdx: number): SubtreeSelectionState | null {
    const node = this.rowModel.getRowNodeAtViewIndex(viewIdx);
    if (!node || !this.isSubtreeSelectionNode(node)) return null;
    const cached = this.groupSelectionStateCache.get(node.id);
    if (cached) return cached;
    const targets = this.getRowSelectionTargetsAtViewIndex(viewIdx) ?? [];
    let count = 0;
    for (const id of targets) if (this.selectionModel.isRowIdSelected(id)) count++;
    const state: SubtreeSelectionState = targets.length === 0
      ? "empty"
      : count === 0 ? "none" : count === targets.length ? "all" : "some";
    this.groupSelectionStateCache.set(node.id, state);
    return state;
  }

  // Grouped leaves are already the filtered rows (the tree is built from them), but a tree-data
  // parent can be on screen only as the ancestor of a match; it must not join the selection, or it
  // would sit outside what select-all covers. Only tree rows need the membership test.
  private isFilteredInDataRow(node: IRowNode): boolean {
    if (!node.isTreeData) return true;
    if (!this.filteredRowIdCache) {
      const ids = new Set<string>();
      this.rowModel.forEachNodeAfterFilterAndSort(row => { if (row) ids.add(row.id); });
      this.filteredRowIdCache = ids;
    }
    return this.filteredRowIdCache.has(node.id);
  }

  private invalidateGroupSelectionCaches(): void {
    this.groupSelectionStateCache.clear();
    this.filteredRowIdCache = null;
  }

  // View-index form of isNodeCheckable. Rows not present (e.g. unloaded server-side slots) cannot
  // be evaluated and count as checkable, matching isViewRowSelectable.
  private isViewRowCheckable(viewIdx: number): boolean {
    const node = this.rowModel.getRowNodeAtViewIndex(viewIdx);
    return !node || this.isNodeCheckable(node);
  }

  // Server-side select-all: the selection becomes "every row minus exclusions" rather than a list,
  // because the grid cannot enumerate rows the server has not sent. Only the filtered scope in
  // multiple mode uses it — a page is finite and single mode holds one row, so both stay explicit.
  private usesServerSideSelectAll(): boolean {
    return this.rowModel.getType() === "serverSide"
      && this.options.selectAllScope !== "page"
      && this.options.rowSelectionMode !== "single";
  }

  // Select-all membership gate for one id. A loaded row must be a checkable DATA row — group rows
  // are never covered by select-all, the same rule as the client-side filtered scope; a row that
  // is not loaded cannot be judged and counts as covered ("all minus exclusions").
  private isRowIdSelectAllCheckable(rowId: string): boolean {
    const node = this.rowModel.getRowNode(rowId);
    return !node || (!node.isGroup && this.isNodeCheckable(node));
  }

  // The loaded rows a select-all covers, in document order: every loaded checkable data row,
  // including rows under collapsed groups and rows cached from other pages.
  private getLoadedSelectAllRowIds(): string[] {
    const ids: string[] = [];
    this.rowModel.forEachNode((node) => {
      if (node && !node.isGroup && this.isNodeCheckable(node)) ids.push(node.id);
    });
    return ids;
  }

  // Ids of every checkable data row in the whole filtered/sorted set (all pages). Group nodes
  // are not part of the flat client-side iteration; on the server-side model this covers loaded
  // rows only.
  private getFilteredSelectableRowIds(): string[] {
    const ids: string[] = [];
    this.rowModel.forEachNodeAfterFilterAndSort((node) => {
      if (node && !node.isGroup && this.isNodeCheckable(node)) ids.push(node.id);
    });
    return ids;
  }

  // Ids of checkable rows in the current rendered page/view. Kept here (rather than relying on
  // SelectionModel.selectAllRows) so single-selection select-all can safely choose just one row.
  // Under groupSelectsChildren a group row on the page contributes its subtree, collapsed leaves
  // included — the same rule as a Shift range over it.
  private getPageSelectableRowIds(): string[] {
    if (this.groupSelectsChildrenActive()) {
      const ids = new Set<string>();
      const viewCount = this.rowModel.getViewCount();
      for (let i = 0; i < viewCount; i++) {
        const subtree = this.getRowSelectionTargetsAtViewIndex(i);
        if (subtree) {
          for (const id of subtree) ids.add(id);
          continue;
        }
        if (!this.isViewRowCheckable(i)) continue;
        const id = this.getRowIdAtViewIndex(i);
        if (id) ids.add(id);
      }
      return [...ids];
    }
    const ids: string[] = [];
    const viewCount = this.rowModel.getViewCount();
    for (let i = 0; i < viewCount; i++) {
      if (!this.isViewRowCheckable(i)) continue;
      const id = this.getRowIdAtViewIndex(i);
      if (id) ids.push(id);
    }
    return ids;
  }

  /**
   * The label a group row shows — its key, then the count the `groupChildCount` option resolves
   * for it. The one owner for every surface that writes a group row (cell renderer, sticky bands,
   * clipboard, both exporters), so none can disagree with another or with the screen. `rowCount`
   * overrides the node's own for a caller that counted itself (the grouped Excel export of a
   * pruned selection walks the leaves it is about to write).
   */
  getGroupRowLabel(node: IRowNode, rowCount: number | undefined = node.childCount): string {
    if (node.footer) return this.getGroupTotalRowLabel(node);
    // `null`, not undefined: the helper's count parameter defaults to the node's own row count,
    // which would turn "no count" back into the badge this option just removed.
    return groupRowLabel(node, this.resolveGroupChildCount(node, rowCount) ?? null);
  }

  // A footer's label: "Total <group label>" / "Grand Total", or what `groupTotalRowLabel` says.
  // The group's label is taken without its count — `groupChildCount` describes the header row, and
  // a "Total EMEA (3)" would read as a fourth row of EMEA.
  private getGroupTotalRowLabel(node: IRowNode): string {
    const grandTotal = !!node.grandTotal;
    const groupLabel = grandTotal || !node.groupNode ? "" : groupRowLabel(node.groupNode, null);
    const defaultLabel = grandTotal ? this.getLocaleText("grandTotal") : this.getLocaleText("groupTotal", { group: groupLabel });
    const custom = this.options.groupTotalRowLabel;
    if (!custom) return defaultLabel;
    const label = custom({
      node,
      groupNode: node.groupNode,
      grandTotal,
      groupLabel,
      defaultLabel,
      aggregates: this.groupAggregatesByColId(node),
    });
    return label == null ? defaultLabel : String(label);
  }

  /**
   * Whether `col` holds the label of the group row `node`: the auto-group or tree column, the
   * level's own column under `"multipleColumns"`, and — for a footer row under `"groupRows"`, which
   * has no group column — the full-width rows' nominal column (the first after the row-number /
   * checkbox columns). Shared by the body cell, which draws the indented label there instead of
   * running the column's renderer, and the group cell value rule, so copy writes what is shown.
   */
  isGroupLabelColumn(col: Column, node: IRowNode): boolean {
    if (col.isAutoGroupColumn() || col.isTreeColumn() || col.groupLevel === node.level) return true;
    return !!node.footer
      && !this.options.treeData
      && this.options.groupDisplayType === "groupRows"
      && this.columnModel.getFullWidthNominalLeaf()?.instanceID === col.instanceID;
  }

  /**
   * What a group row's cell holds for `col`: the aggregate stamped on the node for that column,
   * else the group label when `col` is the group's label column, else the column's
   * `groupValueGetter` result, else nothing. Also a real tree parent's aggregated cell (its
   * aggregate; see `readsGroupCellValue`). Any other data row gets the empty result. The one rule click payloads, menus, the ActionFrame, the body cell and the clipboard
   * read (the clipboard through this method, the rule itself in `groupCellValue`).
   */
  getGroupCellValue(col: Column, node: IRowNode): GroupCellValue {
    return groupCellValue(col, node, {
      isLabelColumn: (c, n) => this.isGroupLabelColumn(c, n),
      aggregateType: c => this.getAggregateType(c),
      groupLabel: n => this.getGroupRowLabel(n),
      groupValueParams: n => this.groupValueGetterParams(n),
    });
  }

  /**
   * The raw value a cell holds, leaf or group: a leaf's `getValue` (its `valueGetter` or data
   * field), a group row's group cell value. The one place that chooses between the two rules, so
   * the API and renderers cannot pick differently for the same cell. Distinct from the older
   * `getCellValue(rowId, colId)`, which addresses a row-model row by column key and reads only the
   * leaf rule.
   */
  getNodeCellValue(col: Column, node: IRowNode): unknown {
    return readsGroupCellValue(col, node) ? this.getGroupCellValue(col, node).value : col.getValue(node);
  }

  /**
   * Change the header heights. Presence-based: a supplied key (even `undefined`, which falls back
   * to the default) replaces that option; omitted keys keep their stated value. Returns whether
   * any resolved height changed — the renderer re-lays the header out only then.
   */
  setHeaderHeights(heights: HeaderHeightOptions): boolean {
    const explicit = { ...this.explicitHeaderHeights };
    for (const key of ["headerHeight", "leafHeaderHeight", "parentHeaderHeight"] as const) {
      if (Object.prototype.hasOwnProperty.call(heights, key)) explicit[key] = heights[key];
    }
    this.explicitHeaderHeights = explicit;
    const next = resolveHeaderHeights(explicit, this.themeHeaderHeight);
    const o = this.options;
    if (
      o.headerHeight === next.headerHeight
      && o.leafHeaderHeight === next.leafHeaderHeight
      && o.parentHeaderHeight === next.parentHeaderHeight
    ) return false;
    Object.assign(o, next);
    return true;
  }

  /** Change what group rows show as their count; repaints the visible group rows. */
  setGroupChildCount(groupChildCount: GridOptions["groupChildCount"]): void {
    const next = groupChildCount ?? true;
    if (this.options.groupChildCount === next) return;
    this.options.groupChildCount = next;
    // Rebind visible rows so group cells repaint with the new count. The sticky bands follow on
    // their own: a group's label is part of their signature. Nothing about the row tree changed.
    this.emit("rowsChanged", {
      reason: "refresh",
      firstRowIndex: 0,
      lastRowIndex: this.rowModel.getViewCount() - 1,
      rowCount: this.rowModel.getViewCount(),
    });
  }

  private resolveGroupChildCount(
    node: IRowNode,
    rowCount: number | undefined,
  ): number | string | null | undefined {
    const policy = this.options.groupChildCount;
    if (policy === false) return null;
    if (typeof policy !== "function") return rowCount;
    return policy({ ...this.groupValueGetterParams(node), rowCount });
  }

  // The params both group-row callbacks (`groupChildCount`, `groupValueGetter`) receive, built in
  // one place so the two cannot disagree about `data` or `aggregates`.
  private groupValueGetterParams(node: IRowNode): GroupValueGetterParams {
    return {
      node,
      // Only a server-side group row has a data row of its own (the listing's GROUP BY row). A
      // client-side group's `data` is a synthetic placeholder that must not leak to the caller.
      data: this.rowModel.getType() === "serverSide" ? node.data : undefined,
      aggregates: this.groupAggregatesByColId(node),
    };
  }

  // A group row's stamped aggregates are keyed by column instance id, which a client cannot
  // address; re-key them by colId for the group-row callbacks.
  private groupAggregatesByColId(node: IRowNode): Record<string, unknown> {
    const out: Record<string, unknown> = {};
    const values = node.aggregateValues;
    if (!values) return out;
    for (const instanceID of Object.keys(values)) {
      const col = this.columnModel.resolve(instanceID);
      if (col) out[col.colId || col.key] = values[instanceID];
    }
    return out;
  }

  // Whether a row node renders as a full-width row: its content spans the whole body width instead
  // of per-column cells. True for group rows in "groupRows" display mode, or any node the
  // isFullWidthRow option opts in. Single source of truth for the renderer.
  isFullWidthNode(node: IRowNode | null | undefined): boolean {
    if (!node) return false;
    // A footer is a multi-cell row in every display: under "groupRows" it is the only place the
    // per-column totals show.
    if (!this.options.treeData && node.isGroup && !node.footer && this.options.groupDisplayType === "groupRows") {
      return true;
    }
    return !!this.options.isFullWidthRow?.(node);
  }

  getViewIndexForRowId(rowId: GridId): number | null {
    const node = this.rowModel.getRowNode(rowId);
    if (!node) return null;

    // `IRowNode.viewIndex` is not one coordinate space across row models: flat CSRM and SSRM stamp
    // page-local slots, while grouped/tree CSRM stamps an index into the full flattened view before
    // pagination. Nodes that leave the current page/filter can also retain an old stamp. Callers of
    // this method all address the rendered page, so try both possible interpretations and trust one
    // only when the current page slot resolves back to the same row. This stays O(1) on repaint and
    // editing paths while making off-page/filtered/collapsed rows reliably return null.
    const viewCount = this.rowModel.getViewCount();
    const pageStart = this.getPageStartIdx();
    const candidates = pageStart === 0
      ? [node.viewIndex]
      : [node.viewIndex, node.viewIndex - pageStart];
    for (const viewIndex of candidates) {
      if (viewIndex < 0 || viewIndex >= viewCount) continue;
      if (this.rowModel.getRowNodeAtViewIndex(viewIndex)?.id === rowId) return viewIndex;
    }
    return null;
  }

  resolveRowPresentation(
    row: IRowNode,
    rowIndex: number,
    rowPinned?: RowPinnedPosition,
  ): RowPresentation | undefined {
    const getter = this.options.getRowPresentation;
    if (!getter) return undefined;
    const params: RowPresentationParams = {
      data: row.data,
      rowId: row.id,
      rowIndex,
      isGroup: !!row.isGroup,
      node: row,
      rowPinned,
    };
    return getter(params) ?? undefined;
  }

  /**
   * Give a row a slot in what is currently displayed: expand its collapsed ancestors and page to it
   * when it lives on another page. Returns where the row sits afterwards — the view index the
   * renderer draws it at, plus the frozen band when the row is mirrored into one — or null when the
   * row has no slot at all (unknown id, excluded by the filter, or, on the server-side model, not
   * loaded). Moves the model only; scrolling to the returned slot is the renderer's half.
   */
  revealRow(rowId: GridId): { viewIndex: number; rowPinned?: RowPinnedPosition } | null {
    // A row mirrored into a frozen band is on screen wherever the body is scrolled, so the band
    // slot is the answer (that band's own scroller may still need to move).
    const pinned = this.getDisplayedPinnedRowRef(rowId);
    if (pinned) return { viewIndex: pinned.rowIndex, rowPinned: pinned.position };

    this.expandAncestorsOf(rowId);

    const fullViewIdx = this.rowModel.getViewIndexInFullView?.(rowId);
    if (fullViewIdx == null || fullViewIdx < 0) return null;

    if (this.paginationEnabled) {
      const pageSize = this.pageEndIdx - this.pageStartIdx;
      if (pageSize <= 0) return null;
      const targetPage = Math.floor(fullViewIdx / pageSize);
      if (targetPage !== Math.floor(this.pageStartIdx / pageSize)) {
        this.applyPagination(targetPage, pageSize, true);
      }
    }

    const viewIndex = fullViewIdx - this.getPageStartIdx();
    if (viewIndex < 0 || viewIndex >= this.rowModel.getViewCount()) return null;
    return { viewIndex };
  }

  // Expand every collapsed group/tree ancestor of a row so it occupies a view slot. Batched into a
  // single expansion request, so even a deep chain costs one re-flatten and one repaint.
  private expandAncestorsOf(rowId: GridId): void {
    if (this.groupColumns.length === 0 && !this.options.treeData) return;
    const node = this.rowModel.getRowNode(rowId);
    if (!node) return;
    const collapsed: string[] = [];
    let parentId = node.parentId;
    while (parentId != null) {
      const parent = this.rowModel.getRowNode(parentId);
      if (!parent) break;
      if (!parent.isExpanded) collapsed.push(parent.id);
      parentId = parent.parentId;
    }
    if (collapsed.length > 0) this.setGroupsExpanded(true, collapsed);
  }

  getCellValue(rowId: GridId, colId: ColId): unknown {
    const row = this.rowModel.getRowNode(rowId);
    if (!row) return null;
    return this.columnModel.getByKey(colId)?.getValue(row) || null;
  }

  getCellDisplayValue(rowId: GridId, colId: ColId): string {
    const col = this.columnModel.getByKey(colId);
    if (!col) return "";
    const row = this.rowModel.getRowNode(rowId);
    if (!row) return "";
    const value = col.getValue(row);
    return col.formatValue(value, row);
  }

  getSortModel(): SortModel {
    return this.sorts;
  }

  getFilterModel(): FilterModel {
    return this.filters;
  }

  getAggregateModel(): AggregateModel[] {
    return this.aggregates.slice();
  }

  /** The aggregate function set on a column (the last one registered, as every surface picks). */
  getAggregateType(col: Column): AggregateKind | undefined {
    for (let i = this.aggregates.length - 1; i >= 0; i--) {
      if (this.aggregates[i].key === col.instanceID) return this.aggregates[i].type;
    }
    return undefined;
  }

  getAggregateScope(): AggregateScope {
    return this.aggregateScope;
  }

  /**
   * The aggregate model keyed by public colId. The model itself keys entries by instanceID, which
   * survives neither a reload nor a columnDefs swap; entries whose column no longer resolves are
   * dropped. This is the form the API, the view state, and the pivot state layers all report.
   */
  getAggregateModelByColId(): ColumnAggregate[] {
    return this.aggregates.flatMap(agg => {
      const col = this.columnModel.getById(agg.key);
      return col ? [{ colId: col.colId, type: agg.type }] : [];
    });
  }

  // ---------------- Selection reads ----------------
  getSelectionRange(): SelectionRange | null {
    return this.selectionModel.getSelectionRange();
  }

  getSelectionAnchor(): CellPos | null {
    return this.selectionModel.getAnchor();
  }

  getActiveCell(): CellPos | null {
    return this.selectionModel.getActiveCell();
  }

  /**
   * Index of the column header holding the keyboard cursor, or null when the cursor is in the body.
   * The header is row 0 of the grid for navigation, but its cursor lives here rather than in the
   * selection model: `active` is a *selection* cursor carrying a 1×1 range that feeds
   * copy/edit/ActionFrame, none of which a header position can do. Mutually exclusive with `active`.
   */
  getHeaderFocusColIdx(): number | null {
    return this.headerFocusColIdx;
  }

  /** The column under the header cursor, or null. */
  getHeaderFocusColumn(): Column | null {
    if (this.headerFocusColIdx == null) return null;
    return this.columnModel.getLeaves()[this.headerFocusColIdx] ?? null;
  }

  /** Utility headers are keyboard stops only when they expose an enabled action. Data column
   * headers remain reachable regardless of whether they currently sort or show a menu. */
  private isHeaderColumnNavigable(col: Column | undefined): boolean {
    if (!col) return false;
    if (col.isRowNumberColumn()) {
      return this.options.rowSelection && this.options.selectAllRowsOnHeaderClick;
    }
    if (col.isSelectionCheckboxColumn()) return this.options.rowSelectionHeaderCheckbox;
    return true;
  }

  /** First column the header keyboard cursor may occupy, or null when there is no such column. */
  getFirstHeaderFocusColIdx(): number | null {
    const idx = this.columnModel.getLeaves().findIndex(col => this.isHeaderColumnNavigable(col));
    return idx < 0 ? null : idx;
  }

  private closestHeaderFocusColIdx(preferred: number): number | null {
    const candidates = this.columnModel.getLeaves()
      .map((col, idx) => this.isHeaderColumnNavigable(col) ? idx : -1)
      .filter(idx => idx >= 0);
    if (candidates.length === 0) return null;
    return candidates.reduce((best, idx) =>
      Math.abs(idx - preferred) < Math.abs(best - preferred) ? idx : best);
  }

  /**
   * Put the keyboard cursor on a header cell, or clear it with `null`. Entering the header clears the
   * *cell* selection — however it was entered, `"mouse"` included — or Ctrl+C would copy a range the
   * cursor is no longer in. The column selection survives, so arrow keys can keep building one.
   */
  setHeaderFocus(colIdx: number | null, reason: "keyboard" | "api" | "mouse" = "keyboard"): void {
    // The choke point for the headerKeyboardNavigation option: every way the cursor can land on a
    // header — focus entering the grid, ArrowUp from the top row, a header click, the API — funnels
    // through here. Clearing (`null`) stays allowed so disabling the option can evict the cursor.
    if (colIdx != null && !this.options.headerKeyboardNavigation) return;
    const leaves = this.columnModel.getLeaves();
    // An inert utility header is not a cursor target. Treat attempts to focus it as a no-op so a
    // pointer click on decorative row numbers cannot dislodge an existing keyboard position.
    if (colIdx != null && !this.isHeaderColumnNavigable(leaves[colIdx])) return;
    const next = colIdx == null ? null : (colIdx >= 0 && colIdx < leaves.length ? colIdx : null);
    if (next === this.headerFocusColIdx) return;
    this.headerFocusColIdx = next;
    if (next != null && this.selectionModel.getActiveCell()) {
      this.selectionModel.clearRange();
      this.emitSelectionChanged(reason);
      this.emitFocusChanged(null, reason);
    }
    this.emit("headerFocusChanged", {
      colIdx: next ?? undefined,
      colId: next == null ? undefined : leaves[next]?.colId,
      colInstanceId: next == null ? undefined : leaves[next]?.instanceID,
      reason,
    });
  }

  /**
   * ArrowUp from the topmost row hands the cursor to the header. Returns true when it took the key.
   * Only fires when there is genuinely no row above: with a pinned-top band present, ArrowUp from body
   * row 0 steps into the band first, and it takes one more press to reach the header.
   */
  tryEnterHeaderFromTop(): boolean {
    // Declined, not consumed: the navigate binding below the enterHeader binding takes the key as
    // an ordinary ArrowUp. (setHeaderFocus would refuse anyway, but this path must report failure —
    // returning true on a refused focus would consume the keystroke while moving nothing.)
    if (!this.options.headerKeyboardNavigation) return false;
    const active = this.selectionModel.getActiveCell();
    if (!active) return false;
    if (active.rowPinned === "bottom") return false;
    if (active.rowPinned === "top") {
      if (active.row !== 0) return false;
    } else {
      const first = this.selectionModel.firstRowPosition();
      if (!first || first.rowPinned || active.row !== first.row) return false;
      if (this.getDisplayedPinnedRowCount("top") > 0) return false;
    }
    const target = this.closestHeaderFocusColIdx(active.colIdx);
    if (target == null) return false;
    this.setHeaderFocus(target, "keyboard");
    return true;
  }

  /** Step the header cursor. `down` hands the cursor back to the body in the same column. */
  navigateHeader(dir: "left" | "right" | "down" | "home" | "end"): void {
    const leaves = this.columnModel.getLeaves();
    const stops = leaves
      .map((col, idx) => this.isHeaderColumnNavigable(col) ? idx : -1)
      .filter(idx => idx >= 0);
    if (stops.length === 0) return;
    const from = this.headerFocusColIdx ?? stops[0];
    if (dir === "down") {
      // The body keyboard cursor is part of cell selection: when that is off ("inert" or "text"
      // mode), ArrowDown has nowhere legal to go and the cursor stays in the header — the header is
      // the grid's whole keyboard surface then.
      if (this.options.cellSelection !== true) return;
      // Down goes to the row directly below the header on screen — the pinned-top band when one is
      // displayed. `firstRowPosition()` prefers the body, answering a different question (where a jump
      // from inside the body lands). There is no modified form: only a plain arrow crosses the
      // header/body boundary, in either direction (see consumeModArrowDown in the header keymap).
      const first = this.getDisplayedPinnedRowCount("top") > 0
        ? { row: 0, rowPinned: "top" as const }
        : this.selectionModel.firstRowPosition();
      if (!first) return;

      let targetColIdx = from;
      // Pinned-band row-number slots are blank and cannot select a body row. Preserve the promise
      // that ArrowDown reaches the next on-screen row by moving to its first real data column.
      if (first.rowPinned && leaves[from]?.isRowNumberColumn()) {
        targetColIdx = leaves.findIndex(col => !col.isLeadingUtilityColumn());
      }
      if (targetColIdx < 0
        || !this.selectionModel.selectSingleCell(first.row, targetColIdx, first.rowPinned)) return;

      // Clear the header only after a valid body target has been selected. This also leaves the
      // cursor in the header when an empty grid has nowhere for ArrowDown to go.
      this.headerFocusColIdx = null;
      this.emit("headerFocusChanged", { reason: "keyboard" });
      this.emitSelectionChanged("keyboard");
      this.emitFocusChanged(this.selectionModel.getActiveCell(), "keyboard");
      return;
    }
    const stopIdx = Math.max(0, stops.indexOf(from));
    const next = dir === "left" ? stops[Math.max(0, stopIdx - 1)]
      : dir === "right" ? stops[Math.min(stops.length - 1, stopIdx + 1)]
        : dir === "home" ? stops[0]
          : stops[stops.length - 1];
    // Clamp rather than wrap: the header is a row, and arrowing off the end of a row does nothing.
    this.setHeaderFocus(next);
  }

  setDisplayedPinnedRows(
    top: IRowNode[],
    bottom: IRowNode[],
    bodyPinnedRowIds?: ReadonlySet<GridId>,
  ): void {
    const active = this.selectionModel.getActiveCell();
    const activeNode = active?.rowPinned
      ? this.displayedPinnedRows[active.rowPinned][active.row] ?? null
      : active
        ? this.rowModel.getRowNodeAtViewIndex(active.row) ?? null
        : null;
    this.displayedPinnedRows = { top: top.slice(), bottom: bottom.slice() };
    this.bodyPinnedRowIds = bodyPinnedRowIds
      ? new Set(bodyPinnedRowIds)
      : new Set(
        [...top, ...bottom]
          .filter(row => row.viewIndex >= 0)
          .map(row => row.id),
      );
    this.bodyPinnedViewIndices = [...this.bodyPinnedRowIds]
      .map(rowId => this.rowModel.getRowNode(rowId)?.viewIndex ?? -1)
      .filter(viewIndex => viewIndex >= 0)
      .sort((left, right) => left - right);
    this.rowHeights.invalidate();

    // Preserve the logical cell while its row crosses a section boundary. This is the row-axis
    // equivalent of retaining the active column while it moves between left/center/right.
    if (active && activeNode) {
      const topIndex = top.findIndex(row => row.id === activeNode.id);
      const bottomIndex = bottom.findIndex(row => row.id === activeNode.id);
      if (topIndex >= 0) {
        this.selectionModel.selectSingleCell(topIndex, active.colIdx, "top");
      } else if (bottomIndex >= 0) {
        this.selectionModel.selectSingleCell(bottomIndex, active.colIdx, "bottom");
      } else if (active.rowPinned) {
        const bodyNode = this.rowModel.getRowNode(activeNode.id);
        const bodyIndex = bodyNode ? bodyNode.viewIndex - this.getPageStartIdx() : -1;
        if (bodyIndex >= 0 && bodyIndex < this.rowModel.getViewCount()) {
          this.selectionModel.selectSingleCell(bodyIndex, active.colIdx);
        }
      }
    }
    this.selectionModel.clampToView();
  }

  getDisplayedPinnedRow(position: RowPinnedPosition, rowIndex: number): IRowNode | null {
    return this.displayedPinnedRows[position][rowIndex] ?? null;
  }

  getDisplayedPinnedRowCount(position: RowPinnedPosition): number {
    return this.displayedPinnedRows[position].length;
  }

  /** Locate a pinned band row by id, with its band position and band-local index. */
  getDisplayedPinnedRowRef(
    rowId: GridId,
  ): { node: IRowNode; position: RowPinnedPosition; rowIndex: number } | null {
    for (const position of ["top", "bottom"] as const) {
      const rowIndex = this.displayedPinnedRows[position].findIndex(node => node.id === rowId);
      if (rowIndex >= 0) {
        return { node: this.displayedPinnedRows[position][rowIndex], position, rowIndex };
      }
    }
    return null;
  }

  // Resolve the row a cell reference addresses: a model row, or — for application-pinned data
  // rows, which never enter the row model — the displayed band row.
  private resolveCellRow(cell: CellRef): IRowNode | null {
    return this.rowModel.getRowNode(cell.rowId)
      ?? this.getDisplayedPinnedRowRef(cell.rowId)?.node
      ?? null;
  }

  /** Resolve row presentation in the coordinate space addressed by a cell reference. */
  private resolveCellRowPresentation(cell: CellRef, row: IRowNode): RowPresentation | undefined {
    if (cell.rowPinned) {
      const pinned = this.getDisplayedPinnedRowRef(cell.rowId);
      return this.resolveRowPresentation(row, pinned?.rowIndex ?? row.viewIndex, cell.rowPinned);
    }
    const viewIndex = this.getViewIndexForRowId(cell.rowId);
    if (viewIndex != null) return this.resolveRowPresentation(row, viewIndex);

    // Application-pinned rows do not enter the row model. Tolerate an API CellRef that identifies
    // one by id but omits rowPinned, while preserving body semantics for mirrored model rows above.
    const pinned = this.getDisplayedPinnedRowRef(cell.rowId);
    return pinned
      ? this.resolveRowPresentation(row, pinned.rowIndex, pinned.position)
      : this.resolveRowPresentation(row, row.viewIndex, row.rowPinned);
  }

  /** One effective editability rule for editor entry and revalidation. */
  private isResolvedCellEditable(cell: CellRef, col: Column, row: IRowNode): boolean {
    if (row.isGroup || !col.isCellEditable(row)) return false;
    const pinned = cell.rowPinned ?? (this.getViewIndexForRowId(cell.rowId) == null
      ? this.getDisplayedPinnedRowRef(cell.rowId)?.position
      : undefined);
    if (pinned && !this.options.pinnedRowsEditable) return false;
    return col.isCellEditable(row, this.resolveCellRowPresentation(cell, row));
  }

  /* ----- Where Tab and the arrow keys go (#53) ----- */

  /** The position a cell reference is displayed at right now, or null when it is not on view. */
  private cellPosition(cell: CellRef): CellPos | null {
    const col = this.resolveCellColumn(cell);
    const colIdx = col ? this.columnModel.getLeaves().findIndex(c => c.instanceID === col.instanceID) : -1;
    if (colIdx < 0) return null;
    const viewIdx = cell.rowPinned ? null : this.getViewIndexForRowId(cell.rowId);
    // A model row pinned into a band leaves its body slot, so a body index counts only for a row
    // the body shows.
    if (viewIdx != null && !this.isBodyRowPinned(cell.rowId)) return { row: viewIdx, colIdx };
    const pinned = this.getDisplayedPinnedRowRef(cell.rowId);
    return pinned ? { row: pinned.rowIndex, colIdx, rowPinned: pinned.position } : null;
  }

  /** The normalized reference for a displayed position; null for a row that is not loaded. */
  private cellAtPosition(pos: CellPos): CellRef | null {
    const col = this.columnModel.getLeaves()[pos.colIdx];
    const rowId = pos.rowPinned
      ? this.getDisplayedPinnedRow(pos.rowPinned, pos.row)?.id
      : this.getRowIdAtViewIndex(pos.row);
    if (!col || rowId == null) return null;
    return this.normalizeCellRef({ rowId, colId: col.colId, rowPinned: pos.rowPinned }, col);
  }

  /** The active cell as a reference, or null (no active cell, or its row is not loaded). */
  getActiveCellRef(): CellRef | null {
    const active = this.selectionModel.getActiveCell();
    return active ? this.cellAtPosition(active) : null;
  }

  /** The cell a plain arrow key would move to from `cell`; `dir` is logical ("right" = next). */
  getAdjacentCell(cell: CellRef, dir: "up" | "down" | "left" | "right"): CellRef | null {
    const from = this.cellPosition(cell);
    const next = from && this.selectionModel.peekStep(from, dir);
    return next ? this.cellAtPosition(next) : null;
  }

  /**
   * The cell after (or before) `cell` in reading order: along the row, then on to the next row,
   * through the pinned top band, the body's displayed rows and the pinned bottom band. Cells a
   * `colSpan` neighbour covers are skipped, and so are group rows. With `editableOnly`, only cells
   * an editor can open on count. Null past the last one; the walk also stops at a row the server
   * has not sent, because what lies past it is unknown.
   */
  getNextTabCell(cell: CellRef, backwards: boolean, editableOnly: boolean): CellRef | null {
    const from = this.cellPosition(cell);
    if (!from) return null;
    const leaves = this.columnModel.getLeaves();
    const step = backwards ? -1 : 1;
    let row: CellPos | null = from;
    while (row) {
      const { rowPinned }: CellPos = row;
      const node = rowPinned
        ? this.getDisplayedPinnedRow(rowPinned, row.row)
        : this.rowModel.getRowNodeAtViewIndex(row.row);
      if (!node) return null;
      const sameRow = row === from;
      let stops: number[] = !editableOnly
        ? this.selectionModel.navigableColIndexes(rowPinned)
        // The column's own flag first: one pass over the columns rules out most of them.
        : node.isGroup ? [] : leaves.map((col, idx) => (col.editable ? idx : -1)).filter(idx => idx >= 0);
      if (sameRow) stops = stops.filter(idx => (backwards ? idx < from.colIdx : idx > from.colIdx));
      if (backwards) stops.reverse();
      if (stops.length > 0) {
        const covered = this.coveredColIndexes(node, row.row);
        for (const colIdx of stops) {
          if (covered.has(colIdx)) continue;
          const pos: CellPos = { ...row, colIdx };
          if (!this.selectionModel.canHoldCursor(pos)) continue;
          const ref = this.cellAtPosition(pos);
          if (!ref) continue;
          if (!editableOnly || this.isResolvedCellEditable(ref, leaves[colIdx], node)) return ref;
        }
      }
      row = this.selectionModel.peekRow(row, step);
    }
    return null;
  }

  /** Leaf indexes hidden behind a `colSpan` neighbour in this row (spans stay within a section). */
  private coveredColIndexes(row: IRowNode, rowIndex: number): Set<number> {
    const covered = new Set<number>();
    const leaves = this.columnModel.getLeaves();
    if (row.isGroup || !leaves.some(col => col.colSpan != null)) return covered;
    let start = 0;
    for (const section of [
      this.columnModel.getLeftLeaves(), this.columnModel.getCenterLeaves(), this.columnModel.getRightLeaves(),
    ]) {
      for (let c = 0; c < section.length;) {
        const col = section[c];
        const raw = col.colSpan
          ? col.colSpan({ value: col.getValue(row), data: row.data, rowId: row.id, rowIndex, colDef: col.col })
          : 1;
        const span = resolveColSpan(raw, section.length - c);
        for (let k = 1; k < span; k++) covered.add(start + c + k);
        c += span;
      }
      start += section.length;
    }
    return covered;
  }

  /**
   * Move the active cell to a cell the application named (or the grid found). Returns false, and
   * moves nothing, when the cell is not on view or cannot hold the cursor.
   */
  focusCellRef(cell: CellRef): boolean {
    const pos = this.cellPosition(cell);
    if (!pos || !this.selectionModel.canHoldCursor(pos)) return false;
    this.dispatch({ type: "focusSet", viewIdx: pos.row, colIdx: pos.colIdx, rowPinned: pos.rowPinned, reason: "keyboard" });
    return true;
  }

  // A5: run the application's pre-commit hook for one proposed write. The hook sees the stored
  // (post-valueParser) form and may veto (REJECT or reject(message) → { rejected }), transform (any
  // other value), or accept (undefined) the write. `cell` must already be normalized (public colId
  // + instance id).
  private beforeCellCommit(
    cell: CellRef,
    row: IRowNode,
    oldValue: unknown,
    value: unknown,
    source: CellCommitSource,
  ): { value: unknown; rejected?: undefined } | { rejected: true; message?: string } {
    const hook = this.options.onBeforeCellCommit;
    if (!hook) return { value };
    const result = hook({
      rowId: cell.rowId,
      colId: cell.colId,
      colInstanceId: cell.colInstanceId,
      data: row.data,
      value,
      oldValue,
      source,
    });
    if (isRejection(result)) return { rejected: true, message: rejectionMessage(result) };
    return { value: result === undefined ? value : result };
  }

  // Write a cell value wherever the row lives: through the row model, or — for application-pinned
  // data rows — directly into the application-provided data object (mirroring setCellValue). A
  // column `valueSetter` replaces the default key write (a dot-path key reaches a nested value).
  // Returns whether anything was written: false for an unknown row, or a setter returning false.
  private writeCellValue(cell: CellRef, col: Column, value: unknown): boolean {
    const setter = col.valueSetter;
    const write = setter
      ? (node: IRowNode) => setter({
        node,
        data: node.data,
        colDef: col.col,
        colId: col.colId,
        key: col.key,
        oldValue: col.getValue(node),
        newValue: value,
      }) === true
      : undefined;
    // A model row answers for itself (a setter's false is final); otherwise an application-pinned
    // row, which never enters the row model.
    if (this.rowModel.getRowNode(cell.rowId)) return this.rowModel.setCellValue(cell.rowId, col.key, value, write);
    const pinned = this.getDisplayedPinnedRowRef(cell.rowId);
    if (pinned) return write ? write(pinned.node) : writeKeyPath(pinned.node.data, col.key, value);
    return this.rowModel.setCellValue(cell.rowId, col.key, value, write);
  }

  // Write one accepted value and say whether the cell changed. A plain column compares the slot
  // it writes (storage space) before the write, so an equal value is a no-op without asking twice.
  // A `valueSetter` column compares what the cell reads before and after the setter (the setter
  // may store something other than the value it was given); a setter returning false is no write.
  // `written` reports whether the write reached the row at all.
  private writeCellChecked(
    cell: CellRef, col: Column, row: IRowNode, oldValue: unknown, value: unknown,
  ): { written: boolean; changed: boolean } {
    if (col.valueSetter) {
      const written = this.writeCellValue(cell, col, value);
      return { written, changed: written && !valuesAreSame(oldValue, col.getValue(row)) };
    }
    const same = valuesAreSame(readKeyPath(row.data, col.key), value);
    const written = this.writeCellValue(cell, col, value);
    return { written, changed: written && !same };
  }

  /* ----- Column id normalization (public colId ⇄ internal instance id) -----
   * Inputs (actions, API arguments, CellRefs) are resolved tolerantly so callers may pass either
   * id space; outputs (event payloads) always carry the public colId with the internal instance
   * id alongside (`colInstanceId(s)`), because split/moved column duplicates can share a colId. */

  // Resolve the column a CellRef addresses: the instance id (if present) wins, then tolerant.
  private resolveCellColumn(cell: CellRef): Column | undefined {
    if (cell.colInstanceId) {
      const byInstance = this.columnModel.getById(cell.colInstanceId);
      if (byInstance) return byInstance;
    }
    return this.columnModel.resolve(cell.colId);
  }

  // Emit-side CellRef normalization: public colId + instance id, whatever the input carried.
  private normalizeCellRef(cell: CellRef, col?: Column): CellRef {
    const resolved = col ?? this.resolveCellColumn(cell);
    if (!resolved) return cell;
    const next: CellRef = { rowId: cell.rowId, colId: resolved.colId, colInstanceId: resolved.instanceID };
    if (cell.rowPinned) next.rowPinned = cell.rowPinned;
    return next;
  }

  // Both event id spaces for a set of columns (dedupes; unresolved entries drop out).
  private eventColIds(cols: Array<Column | undefined>): { colIds: string[]; colInstanceIds: string[] } {
    const colIds = new Set<string>();
    const colInstanceIds = new Set<string>();
    for (const col of cols) {
      if (!col) continue;
      colIds.add(col.colId);
      colInstanceIds.add(col.instanceID);
    }
    return { colIds: [...colIds], colInstanceIds: [...colInstanceIds] };
  }

  // columnWidthsChanged payload from instance ids (empty stays empty = "all visible columns").
  // `final` is false only for the intermediate moves of a resize-handle drag.
  //
  // Every core width event is built here right before it is emitted, so this is also where the
  // flex layout (`ColDef.flex`) follows the change: a non-flex width that moved changes what the
  // flex columns share, and the columns it re-sized ride along in the same event.
  private widthsChangedPayload(instanceIds: string[], final = true): GridEventMap["columnWidthsChanged"] {
    const flexed = this.columnModel.applyFlexLayout();
    const ids = instanceIds.length > 0 && flexed.length > 0 ? [...new Set([...instanceIds, ...flexed])] : instanceIds;
    if (flexed.length > 0 && this.columnResizeDragChanged) for (const id of flexed) this.columnResizeDragChanged.add(id);
    const pair = this.eventColIds(ids.map(id => this.columnModel.getById(id)));
    return { changedColIds: pair.colIds, changedColInstanceIds: pair.colInstanceIds, final, source: this.columnChangeSource };
  }

  // Every columnsChanged goes through here so none can miss its `source`. A column change can
  // change what flex columns share (visibility, pinning, a new def, a group expanding), so the flex
  // layout is re-run first — the listeners lay out the settled widths — and, when it moved any,
  // announced with one `columnWidthsChanged` after.
  private emitColumnsChanged(params: Omit<GridEventColumnsChangedParams, "source">): void {
    const flexed = this.columnModel.applyFlexLayout();
    this.emit("columnsChanged", { ...params, source: this.columnChangeSource });
    if (params.reason === "sort") {
      this.emit("sortChanged", {
        sortModel: this.getSortModel().items.map(item => ({ colId: item.col.colId, dir: item.dir })),
        changedColIds: params.changedColIds,
        changedColInstanceIds: params.changedColInstanceIds,
        source: this.columnChangeSource,
      });
    }
    if (flexed.length > 0) this.emit("columnWidthsChanged", this.widthsChangedPayload(flexed));
  }

  /**
   * The centre viewport width flex columns share, as the renderer measures it after every width
   * pass and on every resize (scrollbar gutter included). A changed width re-lays the flex columns
   * out and emits one `columnWidthsChanged` (`final: true`) when that moved any.
   */
  setFlexViewportWidth(widthPx: number): void {
    if (!this.columnModel.setFlexViewportWidth(widthPx)) return;
    const flexed = this.columnModel.applyFlexLayout();
    if (flexed.length > 0) this.emit("columnWidthsChanged", this.widthsChangedPayload(flexed));
  }

  /**
   * Re-run the flex layout after a width change made outside the core's own paths (the API's
   * width batches). Returns the instance ids of the flex leaves it re-sized.
   */
  applyFlexLayout(): string[] {
    return this.columnModel.applyFlexLayout();
  }

  /**
   * Renderer hook for a resize-handle drag: between begin and end, each `columnResize` emits
   * `columnWidthsChanged` with `final: false`; end emits one trailing `final: true` event naming
   * every column the drag resized (none when the drag never changed a width).
   */
  beginColumnResizeDrag(): void {
    this.columnResizeDragChanged = new Set();
  }

  endColumnResizeDrag(): void {
    const changed = this.columnResizeDragChanged;
    this.columnResizeDragChanged = null;
    // Only the header's resize handle opens a drag, so its settling event is a user change even
    // though it is emitted outside the dispatch of any one columnResize.
    if (changed && changed.size > 0) {
      this.withColumnChangeSource("user", () => {
        this.emit("columnWidthsChanged", this.widthsChangedPayload([...changed], true));
      });
    }
  }

  // columnsChanged payload fields from instance ids.
  private columnsChangedIds(instanceIds: Iterable<string>): { changedColIds: string[]; changedColInstanceIds: string[] } {
    const pair = this.eventColIds([...instanceIds].map(id => this.columnModel.getById(id)));
    return { changedColIds: pair.colIds, changedColInstanceIds: pair.colInstanceIds };
  }

  isBodyRowPinned(rowId: GridId): boolean {
    return this.bodyPinnedRowIds.has(rowId);
  }

  getBodyPinnedRowCountBefore(viewIndex: number): number {
    let low = 0;
    let high = this.bodyPinnedViewIndices.length;
    while (low < high) {
      const middle = (low + high) >>> 1;
      if (this.bodyPinnedViewIndices[middle] < viewIndex) low = middle + 1;
      else high = middle;
    }
    return low;
  }

  getEditingCell(): CellRef | null {
    return this.editingCell;
  }

  getActionFrameCell(): CellRef | null {
    return this.actionFrameCell;
  }

  /** Close any open ActionFrame and emit the close event. No-op when none is open. */
  private closeActionFrameIfOpen(): void {
    if (!this.actionFrameCell) return;
    const cell = this.actionFrameCell;
    this.actionFrameCell = null;
    this.emit("actionFrameChanged", { state: "closed", cell });
  }

  canUndo(): boolean {
    return this.history.canUndo();
  }

  canRedo(): boolean {
    return this.history.canRedo();
  }

  getHistoryState(): GridHistoryState {
    return this.history.getState();
  }

  clearHistory(): void {
    if (this.history.clear()) this.emitHistoryChanged("clear");
  }

  /**
   * Route a step that has already been written to the row data into undo history, honouring any
   * active scope. Returns whether the undo stack moved — the caller announces `historyChanged` only
   * then, and only after its own value/cell events, so a handler reading `getHistoryState()` sees
   * the write and the history state agree.
   */
  private recordHistory(entry: HistoryEntry): boolean {
    if (this.historyScopeMode === "skip") return false;
    if (this.historyScopeMode === "group") {
      this.historyScopeSteps.push(...entry.steps);
      return false;
    }
    return this.history.push(entry);
  }

  /**
   * Run `fn` with undo recording redirected: "group" coalesces every step committed inside it into
   * a single undo entry (pushed on exit, one `historyChanged {reason:"commit"}`), "skip" keeps them
   * out of history entirely. Synchronous — writes made after `fn` returns (in a promise or timer)
   * are outside the scope. Nested scopes inherit the outermost mode rather than opening their own,
   * so a `withUndoGroup` helper called inside `withoutUndoHistory` stays suppressed.
   */
  runInHistoryScope<T>(mode: "group" | "skip", fn: () => T): T {
    if (this.historyScopeMode !== null) return fn();
    this.historyScopeMode = mode;
    this.historyScopeSteps = [];
    try {
      return fn();
    } finally {
      const steps = this.historyScopeSteps;
      this.historyScopeMode = null;
      this.historyScopeSteps = [];
      if (mode === "group" && this.history.push({ label: "group", steps })) {
        this.emitHistoryChanged("commit");
      }
    }
  }

  private emitHistoryChanged(reason: HistoryChangeReason): void {
    this.emit("historyChanged", { reason, ...this.history.getState() });
  }

  /** Instance ids of the selected columns. Returns a COPY — mutating it never affects the grid. */
  getSelectedColumnIds(): Set<string> {
    return new Set(this.selectionModel.getSelectedColumnIds());
  }

  /**
   * Stable ids of the selected rows. Returns a COPY — mutating it never affects the grid. Under a
   * server-side select-all these are the LOADED selected rows only (see getRowSelectionState).
   */
  getSelectedRowIds(): Set<string> {
    return new Set(this.selectionModel.getSelectedRowIds());
  }

  /**
   * Whether the row with this id is row-selected — the per-row form of getSelectedRowIds, cheap
   * enough for the paint path. Under a server-side select-all a row is selected unless excluded
   * (or refused by `isRowSelectable`), which covers rows that load after the select-all.
   */
  isRowSelected(rowId: string): boolean {
    return this.selectionModel.isRowIdSelected(rowId);
  }

  /**
   * Whether any row is selected, or may be: a server-side select-all counts even when every loaded
   * row is excluded, since rows not yet loaded are still covered. Drives the header's "some".
   */
  hasRowSelection(): boolean {
    return this.selectionModel.hasRowSelection();
  }

  /**
   * The row selection as `{ selectAll, toggledRowIds }`: with `selectAll` true, every row of the
   * server's current query except `toggledRowIds`; with it false, exactly `toggledRowIds`. The
   * client-side row model always reports the explicit form.
   */
  getRowSelectionState(): RowSelectionState {
    return {
      selectAll: this.selectionModel.isSelectAllMode(),
      toggledRowIds: [...this.selectionModel.getToggledRowIds()],
    };
  }

  /**
   * Replace the row selection with a `{ selectAll, toggledRowIds }` state (e.g. one restored from
   * the server). `selectAll: true` is kept as a select-all on the server-side row model in its
   * default filtered multiple-selection setup; everywhere else it resolves at once to explicit ids
   * — the select-all scope's selectable rows minus `toggledRowIds` (the first one in single mode).
   * Ids of loaded rows the selection refuses (`isRowSelectable`, group rows) are dropped; on the
   * client-side model unknown ids are dropped too. Emits selectionChanged reason "api".
   */
  setRowSelectionState(state: RowSelectionState): void {
    const toggled = this.validateSelectionRowIds(state.toggledRowIds ?? []);
    if (!state.selectAll) {
      this.applySelectedRowIds(toggled, "set");
    } else if (this.usesServerSideSelectAll()) {
      this.selectionModel.setRowSelectionState(true, toggled);
    } else {
      const excluded = new Set(toggled);
      const ids = this.getSelectAllScopeRowIds().filter(id => !excluded.has(id));
      this.selectionModel.setSelectedRowIds(
        this.options.rowSelectionMode === "single" ? ids.slice(0, 1) : ids,
        "set",
      );
    }
    this.emitSelectionChanged("api");
  }

  private warnedLoadedOnlySelection = new Set<string>();
  /**
   * Say once per surface that a server-side select-all is being read as its LOADED rows (an
   * export or a copy can only write rows the grid holds). A no-op outside select-all mode.
   */
  warnLoadedOnlySelection(surface: "export" | "clipboard"): void {
    if (!this.selectionModel.isSelectAllMode() || this.warnedLoadedOnlySelection.has(surface)) return;
    this.warnedLoadedOnlySelection.add(surface);
    console.warn(
      `Server-side select-all: the ${surface === "export" ? "export" : "copy"} uses the loaded `
      + "selected rows only; rows the server has not sent are not included. Use "
      + "api.getRowSelectionState() to run the operation on the server.",
    );
  }

  /** Currently-selected row nodes (unloaded / no-longer-present ids are omitted). */
  getSelectedNodes(): IRowNode[] {
    const nodes: IRowNode[] = [];
    for (const id of this.selectionModel.getSelectedRowIds()) {
      const node = this.rowModel.getRowNode(id);
      if (node) nodes.push(node);
    }
    return nodes;
  }

  /** Underlying data objects of the currently-selected rows. */
  getSelectedRows(): unknown[] {
    return this.getSelectedNodes().map(n => n.data);
  }

  /** Whether every selectable data row in the select-all scope (filtered set or page) is selected. */
  areAllRowsSelected(): boolean {
    // A server-side select-all with nothing excluded covers every row, loaded or not.
    if (this.selectionModel.isSelectAllMode()) return this.selectionModel.getToggledRowIds().size === 0;
    // A page holding a collapsed group also holds that group's hidden leaves under
    // groupSelectsChildren, which the view-row scan of the selection model cannot see.
    if (this.options.selectAllScope === "page" && !this.groupSelectsChildrenActive()) {
      return this.selectionModel.areAllRowsSelected();
    }
    const ids = this.options.selectAllScope === "page"
      ? this.getPageSelectableRowIds()
      : this.getFilteredSelectableRowIds();
    if (ids.length === 0) return false;
    const selected = this.selectionModel.getSelectedRowIds();
    return ids.every(id => selected.has(id));
  }

  /** Select every selectable data row in the select-all scope (filtered set or page). */
  selectAllRows(): void {
    this.setAllRowsSelected(true, "api");
  }

  private setAllRowsSelected(
    selected: boolean,
    reason: "mouse" | "keyboard" | "api",
  ): void {
    if (!selected) {
      this.selectionModel.clearRows();
      this.emitSelectionChanged(reason);
      return;
    }
    // On the server-side model "filtered" means every row the server would return, not the rows
    // that happen to be loaded: select-all mode with no exclusions.
    if (this.usesServerSideSelectAll()) {
      this.selectionModel.setRowSelectionState(true, []);
      this.emitSelectionChanged(reason);
      return;
    }
    const ids = this.getSelectAllScopeRowIds();
    this.selectionModel.setSelectedRowIds(
      this.options.rowSelectionMode === "single" ? ids.slice(0, 1) : ids,
      "set",
    );
    this.emitSelectionChanged(reason);
  }

  // The select-all scope's selectable row ids as an explicit list (page or filtered set).
  private getSelectAllScopeRowIds(): string[] {
    return this.options.selectAllScope === "page"
      ? this.getPageSelectableRowIds()
      : this.getFilteredSelectableRowIds();
  }

  // Ids an API call may put into the stored selection. Client-side: known checkable rows only.
  // Server-side: ids are taken verbatim (the row may not be loaded) unless the row IS loaded and
  // refused — a refused row counts as unselected and is never stored, in either mode.
  private validateSelectionRowIds(rowIds: GridId[]): GridId[] {
    if (this.rowModel.getType() === "serverSide") {
      return rowIds.filter(id => {
        const node = this.rowModel.getRowNode(id);
        return node == null || this.isNodeCheckable(node);
      });
    }
    return rowIds.filter(id => {
      const node = this.rowModel.getRowNode(id);
      return node != null && this.isNodeCheckable(node);
    });
  }

  /**
   * Programmatic row selection by stable row id. Unknown / non-selectable ids are dropped on the
   * client-side row model; the server-side model accepts ids verbatim (rows may not be loaded)
   * except loaded rows the selection refuses. Under a server-side select-all "add" takes ids out
   * of the exclusions, "remove" adds them, and "set" leaves select-all for exactly these ids.
   */
  selectRowsById(rowIds: GridId[], mode: "set" | "add" | "remove" = "set"): void {
    this.applySelectedRowIds(this.validateSelectionRowIds(rowIds), mode);
    this.emitSelectionChanged("api");
  }

  // The store half of selectRowsById (ids already validated), shared with setRowSelectionState.
  private applySelectedRowIds(validated: GridId[], mode: "set" | "add" | "remove"): void {
    if (this.options.rowSelectionMode === "single" && mode !== "remove") {
      const first = validated[0];
      // An empty additive request is a no-op; an empty set request still clears the selection.
      if (first !== undefined) this.selectionModel.setSelectedRowIds([first], "set");
      else if (mode === "set") this.selectionModel.setSelectedRowIds([], "set");
    } else {
      this.selectionModel.setSelectedRowIds(validated, mode);
    }
  }

  /** Clear the row selection. */
  deselectAllRows(): void {
    this.setAllRowsSelected(false, "api");
  }

  // The cursor stays on its cell beside the selected rows. On a data cell with no row selected (the
  // last one was just toggled off) it is an ordinary cell selection again, so copy has a target.
  private placeCursorAfterRowSelect(cursor: CellPos): void {
    if (this.columnModel.getLeaves()[cursor.colIdx]?.isLeadingUtilityColumn()) {
      this.selectionModel.focusUtilityCell(cursor);
    } else {
      this.selectionModel.selectSingleCell(cursor.row, cursor.colIdx, cursor.rowPinned);
    }
  }

  /** Whether a row-selection gesture on this body row would select anything (loaded rows only). */
  isRowSelectableAtViewIndex(viewIdx: number): boolean {
    const node = this.rowModel.getRowNodeAtViewIndex(viewIdx);
    if (!node) return false;
    const subtree = this.getRowSelectionTargetsAtViewIndex(viewIdx);
    return subtree ? subtree.length > 0 : this.isNodeCheckable(node);
  }

  /**
   * Whether the cursor rests on a data cell while rows, not cells, are selected
   * (`enableClickSelection`). There is no range to show where it is, so it is always painted.
   */
  isDetachedCellCursor(): boolean {
    return this.selectionModel.isDetachedCellCursor();
  }

  isCellInActiveSelection(viewIdx: number, colIdx: number, rowId: string, colId: string, rowPinned?: "top" | "bottom"): boolean {
    return this.selectionModel.isCellInActiveSelection(viewIdx, colIdx, rowId, colId, rowPinned);
  }

  getSelectionSnapshot(resolveIds = false): SelectionSnapshot {
    return this.selectionModel.getSnapshot(resolveIds);
  }

  /** Prune column selection to still-existing columns (called after column model rebuilds). */
  pruneColumnSelection() {
    this.selectionModel.pruneColumns();
    // The header cursor is a leaf index, so hiding, removing or reordering columns can leave it past
    // the end — or on a column the user never put it on. Clamped here rather than when the defs
    // change, because this runs after the new leaves are in place; doing it earlier compares against
    // the old column list and silently does nothing.
    if (this.headerFocusColIdx == null) return;
    const next = this.closestHeaderFocusColIdx(this.headerFocusColIdx);
    if (next == null) this.setHeaderFocus(null, "api");
    else if (next !== this.headerFocusColIdx) this.setHeaderFocus(next, "api");
  }

  /** Clamp the active range/anchor to the current view bounds (called after view recompute). */
  clampSelectionToView() {
    this.selectionModel.clampToView();
  }

  // Event handling
  on<E extends GridEventName>(event: E, handler: GridEventHandler<E>): Unsubscribe {
    if (!this.eventHandlers.has(event)) {
      this.eventHandlers.set(event, []);
    }
    this.eventHandlers.get(event)!.push(handler as GridEventHandler<GridEventName>);
    return () => {
      this.off(event, handler);
    };
  }

  off<E extends GridEventName>(eventType: E, handler: GridEventHandler<E>) {
    if (!this.eventHandlers.has(eventType)) return;
    const handlers = this.eventHandlers.get(eventType)!;
    const idx = handlers.indexOf(handler as GridEventHandler<GridEventName>);
    if (idx >= 0) {
      handlers.splice(idx, 1);
    }
  }

  // Run `fn` as one mutation, like a dispatch: work deferred with `afterDispatch` runs once, after it.
  private asOneMutation(fn: () => void): void {
    this.dispatchDepth++;
    try {
      fn();
    } finally {
      this.dispatchDepth--;
    }
    if (this.dispatchDepth === 0) this.flushAfterDispatch();
  }

  dispatch(action: GridAction): void {
    this.dispatchDepth++;
    // A column action states its own source — omitted is "api", so an API call made from inside a
    // user-gesture listener still reports "api". Other actions inherit the enclosing scope.
    const prevSource = this.columnChangeSource;
    if (COLUMN_CHANGE_ACTION_TYPES.has(action.type)) {
      this.columnChangeSource = (action as { source?: ColumnChangeSource }).source ?? "api";
    }
    try {
      this.dispatchAction(action);
    } finally {
      this.dispatchDepth--;
      this.columnChangeSource = prevSource;
    }
    // Outside any enclosing dispatch now, so anything a listener deferred to the end of the burst
    // runs here — still synchronously, before this call returns.
    if (this.dispatchDepth === 0) this.flushAfterDispatch();
  }

  /**
   * Run `fn` with `source` stamped on every `columnsChanged` / `columnWidthsChanged` it emits that
   * is not under a column action stating its own source. For UI paths that change columns through
   * core methods instead of a dispatch (the filter popup), so their events report `"user"`.
   */
  withColumnChangeSource<T>(source: ColumnChangeSource, fn: () => T): T {
    const prev = this.columnChangeSource;
    this.columnChangeSource = source;
    try {
      return fn();
    } finally {
      this.columnChangeSource = prev;
    }
  }

  /**
   * Run `fn` once the dispatch in progress has finished — synchronously, before `dispatch` returns,
   * and once no matter how many times it was asked for. One mutation commonly emits several events
   * (a pivot-mode toggle emits `columnsChanged`, `aggregateChanged` and `pivotChanged` from inside
   * one dispatch), and a listener whose response is a full rebuild would otherwise pay for each of
   * them; requesting the same function reference collapses that into one run at the end, when the
   * state has settled. Pass a STABLE reference (a bound method or an arrow property) — dedup is by
   * identity.
   *
   * Called outside a dispatch (a DOM event handler, a row-model callback), it runs `fn` immediately,
   * so "the state is settled when the call returns" holds either way.
   */
  afterDispatch(fn: () => void): void {
    if (this.dispatchDepth === 0 && !this.flushingAfterDispatch) {
      fn();
      return;
    }
    this.pendingAfterDispatch.add(fn);
  }

  // Drain the queue, including anything the callbacks add while it drains. Re-entrant calls are
  // ignored: a callback that dispatches would otherwise start a second drain over the same queue.
  private flushAfterDispatch(): void {
    if (this.flushingAfterDispatch) return;
    this.flushingAfterDispatch = true;
    try {
      while (this.pendingAfterDispatch.size > 0) {
        const pending = [...this.pendingAfterDispatch];
        this.pendingAfterDispatch.clear();
        for (const fn of pending) fn();
      }
    } finally {
      this.flushingAfterDispatch = false;
    }
  }

  private dispatchAction(action: GridAction): void {
    switch (action.type) {
      case "init":
        this.emit("viewportChanged", {
          scrollTopPx: 0,
          scrollLeftPx: 0,
          rowHeightPx: this.options.rowHeight,
          overscanRowCount: this.options.overscanRowCount,
          viewportWidthPx: 0,
          viewportHeightPx: 0,
          firstRowIndex: 0,
          lastRowIndex: 0,
        });
        break;
      case "columnDefsSet":
        // The imperative door (api.setColumnDefs). Every call is a conscious, complete statement of
        // the columns — the empty array included ("the columns are now none") — so it claims the
        // same caller ownership `setColumnDefsFromProps` stamps on non-empty prop defs: from here
        // on, a server-sent schema (applyServerSideColumnDefs) is ignored until the application
        // releases ownership with `updateGridOptions({ columnDefs: undefined })`. Without the stamp
        // an SSRM response's ride-along schema would silently replace definitions supplied this way
        // but not those supplied through props — the same defs, different survival.
        this.schemaSource = "props";
        this.serverSchemaVersion = undefined;
        this.serverSchemaSignature = undefined;
        this.setColumnDefs(action.defs);
        break;
      case "columnStateSet":
        this.applyColumnState(action.state, action.defaultState);
        break;
      case "columnStateReset":
        this.resetColumnState();
        break;
      // Handle other action types as needed
      case "overlayShow":
        this.emit("overlayShow", { overlayType: action.overlayType });
        break;
      case "themeFontSet":
        this.textMeasureParams = { headerFont: action.headerFont, cellFont: action.cellFont };
        let themeFontChangedColIds: string[] = [];
        // A header-height change re-lays the header out with the same fonts and columns, so the
        // widths a re-autosize would compute are the ones already in place.
        if (action.reason !== "visibility" && action.reason !== "pin" && action.reason !== "headerHeight") {
          themeFontChangedColIds = this.autosizeColumns(false);
        }
        this.emit("columnWidthsChanged", this.widthsChangedPayload(themeFontChangedColIds));
        break;
      case "rowDataSet":
        this.setRowData(action.rows);
        break;
      case "rowTransactionApply":
        this.applyTransaction({
          add: action.add as RowData[] | undefined,
          addIndex: action.addIndex,
          update: action.update as { rowId: GridId; row: RowData }[] | undefined,
          remove: action.remove as GridId[] | undefined,
        });
        break;
      case "columnAutosize":
        const autosizedColIds = this.autosizeColumn(action.colId);
        if (autosizedColIds.length > 0) {
          this.emit("columnWidthsChanged", this.widthsChangedPayload(autosizedColIds));
        }
        break;
      case "columnResize": {
        // An explicit resize fixes a flex column at the width it is given (AG Grid's rule).
        const resizeTarget = this.columnModel.resolve(action.colId);
        if (resizeTarget && !resizeTarget.isLeadingUtilityColumn()) this.columnModel.clearFlex([resizeTarget]);
        const resizedColIds = this.columnModel.resizeColumn(action.colId, action.widthPx);
        if (resizedColIds.length > 0) {
          const dragChanged = this.columnResizeDragChanged;
          if (dragChanged) resizedColIds.forEach(id => dragChanged.add(id));
          this.emit("columnWidthsChanged", this.widthsChangedPayload(resizedColIds, dragChanged == null));
        }
        break;
      }
      case "sortModelSet":
        this.setSortModel(action.sortItems);
        break;
      case "filterModelSet":
        this.setFilterModel(action.filterModel);
        break;
      case "quickFilterSet":
        this.setQuickFilter(action.text, {
          matchMode: action.matchMode,
          caseSensitive: action.caseSensitive,
          behavior: action.behavior,
        });
        break;
      case "findNavigate":
        if (action.direction === "next") this.findNext();
        else this.findPrevious();
        break;
      case "columnPin":
        this.columnModel.setPinneds(action.colIds, action.pinned);
        {
          const pair = this.eventColIds(action.colIds.map(id => this.columnModel.resolve(id)));
          this.emitColumnsChanged({ reason: "pin", changedColIds: pair.colIds, changedColInstanceIds: pair.colInstanceIds });
        }
        this.emit("rowsChanged", { reason: "pin", firstRowIndex: 0, lastRowIndex: this.rowModel.getViewCount() - 1 });
        break;
      case "columnVisibility":
        this.columnModel.toggleVisibility(action.colIds, action.hidden);
        this.clearSelectionForColumnChange();
        {
          const pair = this.eventColIds(action.colIds.map(id => this.columnModel.resolve(id)));
          this.emitColumnsChanged({ reason: "visibility", changedColIds: pair.colIds, changedColInstanceIds: pair.colInstanceIds });
        }
        this.emit("rowsChanged", { reason: "visibility", firstRowIndex: 0, lastRowIndex: this.rowModel.getViewCount() - 1 });
        break;
      case "columnMove":
        this.columnModel.moveColumnTo(action.colId, action.toIndex, action.toSection);
        this.clearSelectionForColumnChange();
        {
          const pair = this.eventColIds([this.columnModel.resolve(action.colId)]);
          this.emitColumnsChanged({ reason: "order", changedColIds: pair.colIds, changedColInstanceIds: pair.colInstanceIds });
        }
        this.emit("rowsChanged", { reason: "order", firstRowIndex: 0, lastRowIndex: this.rowModel.getViewCount() - 1 });
        break;
      case "columnsMove": {
        // The batch form of columnMove: the same events, once, and none when nothing moved.
        const movedIds = this.columnModel.moveColumnsToIndex(action.colIds, action.toIndex);
        if (movedIds.length === 0) break;
        this.clearSelectionForColumnChange();
        const pair = this.eventColIds(movedIds.map(id => this.columnModel.getById(id)));
        this.emitColumnsChanged({ reason: "order", changedColIds: pair.colIds, changedColInstanceIds: pair.colInstanceIds });
        this.emit("rowsChanged", { reason: "order", firstRowIndex: 0, lastRowIndex: this.rowModel.getViewCount() - 1 });
        break;
      }
      case "addSparklineColumn": {
        const colId = action.newColId || `sparkline_${crypto.randomUUID()}`;
        const selectedColumns = action.colIds
          .map(id =>
            this.columnModel.getById(id) ??
            this.columnModel.getByColId(id) ??
            this.columnModel.getByKey(id),
          )
          .filter((col): col is Column => !!col && col.children.length === 0);
        if (selectedColumns.length === 0) break;

        const targetColumn =
          this.columnModel.getById(action.targetColId) ??
          this.columnModel.getByColId(action.targetColId) ??
          this.columnModel.getByKey(action.targetColId) ??
          selectedColumns[0];

        // Formatter precedence is deliberately based on explicitly-declared formatters. Runtime
        // Column.valueFormatter may already contain a datatype default, which must not outrank an
        // explicit formatter on another selected column.
        const explicitFormatterSource = targetColumn.col.valueFormatter
          ? targetColumn
          : selectedColumns.find(col => !!col.col.valueFormatter);
        const formatterSource = explicitFormatterSource ?? targetColumn;
        const pointFormatter =
          explicitFormatterSource?.col.valueFormatter ??
          getFormatterByType(targetColumn.type);

        const colDef: ColDef = {
          colId,
          label: this.getLocaleText("sparklineColumn"),
          width: 120,
          sortable: false,
          filter: false,
          groupable: false,
          resizable: true,
          movable: true,
          hideable: true,
          valueGetter: row =>
            selectedColumns.map(col => [col.label, col.getValue(row)] as const),
          // A group row's series is the selected columns' group values (their aggregates), so a
          // sparkline over summed columns draws the group's sums; a column without an aggregate
          // gives an undefined point the renderer drops.
          groupValueGetter: ({ node }) =>
            selectedColumns.map(col => [col.label, this.getGroupCellValue(col, node).value] as const),
          cellRenderer: SparklineRenderer,
          cellRendererParams: {
            type: action.sparklineType,
            showPoints: true,
            ...(pointFormatter
              ? {
                  tooltipValueFormatter: ({
                    xValue,
                    yValue,
                    rowNode,
                  }: {
                    xValue: unknown;
                    yValue: number;
                    rowNode: IRowNode;
                  }) =>
                    `${String(xValue)}: ${pointFormatter({
                      value: yValue,
                      row: rowNode,
                      col: formatterSource,
                    })}`,
                }
              : {}),
          } as SparklineParams,
        };
        const allRows: IRowNode[] = [];
        this.rowModel.forEachNode((node: IRowNode) => allRows.push(node));
        const instanceID = this.columnModel.addColumnDef(colDef, "center", this.measureCtx, this.textMeasureParams, allRows);
        this.emitColumnsChanged({ reason: "add", ...this.columnsChangedIds([instanceID]) });
        this.emit("rowsChanged", { reason: "add", firstRowIndex: 0, lastRowIndex: this.rowModel.getViewCount() - 1 });
        break;
      }
      case "paginationSet":
        this.applyPagination(action.pageIndex, action.pageSize, action.enabled);
        break;
      case "aggregateModelSet":
        this.setAggregateModel(action.aggregateModels);
        break;
      case "rowGroupSet":
        this.setRowGroupModel(action.colIds);
        break;
      case "pivotModeSet":
        this.setPivotMode(action.on);
        break;
      case "pivotColumnsSet":
        this.setPivotColumns(action.colIds);
        break;
      case "pivotColumnOrderSet":
        this.setPivotColumnOrder(action.order);
        break;
      case "groupToggleExpand":
        this.toggleGroupExpand(action.groupId, action.expanded, action.source ?? "api");
        break;
      case "groupSetExpanded":
        this.setGroupsExpanded(action.expanded, action.groupIds, action.source ?? "api");
        break;
      case "keyboardNavigationModeSet":
        this.setKeyboardNavigationMode(action.mode, action.source);
        break;
      case "treeNavigate":
        this.navigateTree(action.command);
        break;
      case "headerAction":
        const col = this.columnModel.resolve(action.colId);
        // The auto-group column supports header actions like a regular column (toggleSort gates on
        // col.sortable); only the row-number column stays inert.
        if (!col || col.isRowNumberColumn()) return;
        switch (action.action) {
          // filterClick / menuClick / click change no core state: the renderer opens the filter
          // or menu itself.
          case "toggleSort":
            this.toggleSort(col, action.additive ?? false);
            break;
          case "toggleGroupExpand":
            if (this.columnModel.toggleGroupExpansion(col.instanceID)) {
              this.afterColumnGroupExpansionChange([col]);
            }
            break;
        }
        break;
      case "columnGroupStateSet": {
        const changed = this.columnModel.setColumnGroupState(action.groups)
          .map(id => this.columnModel.resolve(id))
          .filter((col): col is Column => col != null);
        if (changed.length > 0) this.afterColumnGroupExpansionChange(changed);
        break;
      }
      case "headerFocusSet":
        this.setHeaderFocus(action.colIdx, action.reason ?? "api");
        break;
      case "headerNavigate":
        this.navigateHeader(action.dir);
        break;
      case "navigate": {
        const active = this.selectionModel.navigate(action.dir, {
          extend: !!action.extend,
          jump: action.jump,
          pageRows: action.pageRows,
        });
        this.emitSelectionChanged("keyboard");
        this.emitFocusChanged(active, "keyboard");
        break;
      }
      case "navigateCorner": {
        const active = this.selectionModel.navigateToCorner(action.corner, !!action.extend);
        this.emitSelectionChanged("keyboard");
        this.emitFocusChanged(active, "keyboard");
        break;
      }
      case "selectAll": {
        const active = this.selectionModel.selectAll();
        this.emitSelectionChanged("keyboard");
        this.emitFocusChanged(active, "keyboard");
        break;
      }
      case "focusSet": {
        const ok = this.selectionModel.selectSingleCell(
          action.viewIdx,
          action.colIdx,
          action.rowPinned,
        );
        if (ok) {
          this.emitSelectionChanged(action.reason ?? "api");
          this.emitFocusChanged(this.selectionModel.getActiveCell(), action.reason ?? "api");
        }
        break;
      }
      case "rangeSelectSet": {
        if (action.mode === "extend") {
          this.selectionModel.updateRange(action.viewIdx, action.colIdx, action.rowPinned);
        } else {
          this.selectionModel.startFromCell({
            viewIdx: action.viewIdx,
            colIdx: action.colIdx,
            rowPinned: action.rowPinned,
          });
        }
        this.emitSelectionChanged("mouse");
        this.emitFocusChanged(this.selectionModel.getActiveCell(), "mouse");
        break;
      }
      case "rowSelectSet":
        const cursor = action.focus ?? (action.preserveFocus ? this.selectionModel.getActiveCell() : null);
        this.selectionModel.toggleRow(
          action.viewIdx,
          this.options.rowSelectionMode === "single" && action.mode !== "set" ? "replace" : action.mode,
        );
        if (cursor) this.placeCursorAfterRowSelect(cursor);
        this.emitSelectionChanged(action.reason ?? "mouse");
        if (cursor) this.emitFocusChanged(cursor, action.reason ?? "mouse");
        break;
      case "rowSelectAll":
        this.setAllRowsSelected(action.selected, action.reason ?? "api");
        break;
      case "rowSelectByIds":
        this.selectRowsById(action.rowIds, action.mode ?? "set");
        break;
      case "columnSelectSet":
        this.selectionModel.toggleColumn(action.colId, action.mode ?? "toggle");
        this.emitSelectionChanged("mouse");
        break;
      case "selectionClear":
        switch (action.what ?? "all") {
          case "range": this.selectionModel.clearRange(); break;
          case "rows": this.selectionModel.clearRows(); break;
          case "columns": this.selectionModel.clearColumns(); break;
          default: this.selectionModel.clearAll(); break;
        }
        this.emitSelectionChanged("api");
        break;
      case "editStart": {
        const col = this.resolveCellColumn(action.cell);
        const row = this.resolveCellRow(action.cell);
        if (!col || !row || !this.isResolvedCellEditable(action.cell, col, row)) break;
        // Editing and ActionFrame are mutually exclusive: opening the editor closes any open frame.
        this.closeActionFrameIfOpen();
        const cell = this.normalizeCellRef(action.cell, col);
        this.editingCell = cell;
        this.emit("editingChanged", { state: "started", cell, charPress: action.charPress });
        break;
      }
      case "actionFrameOpen": {
        const col = this.resolveCellColumn(action.cell);
        const row = this.rowModel.getRowNode(action.cell.rowId);
        if (!col || !row || !this.canHostActionFrame(row, col)) break;
        // No frame to show if the column has no form component (a `defaultColDef` value, if any,
        // has already been merged onto the column).
        if (!col.actionFrameComponent) break;
        // A frame and an inline edit can't be open on the grid at once — cancel any active edit.
        if (this.editingCell) {
          const editing = this.editingCell;
          this.editingCell = null;
          this.emit("editingChanged", { state: "cancelled", cell: editing });
        }
        this.actionFrameCell = this.normalizeCellRef(action.cell, col);
        this.emit("actionFrameChanged", { state: "opened", cell: this.actionFrameCell });
        break;
      }
      case "actionFrameClose": {
        this.closeActionFrameIfOpen();
        break;
      }
      case "editCommit": {
        const col = this.resolveCellColumn(action.cell);
        const row = this.resolveCellRow(action.cell);
        const activeEditor = this.editingCell;
        this.editingCell = null;
        if (!col || !row) {
          this.emit("editingChanged", { state: "stopped", cell: action.cell });
          break;
        }
        const cell = this.normalizeCellRef(action.cell, col);
        const committingActiveEditor = activeEditor?.rowId === cell.rowId
          && activeEditor.colInstanceId === cell.colInstanceId;
        // Row presentation is dynamic. If the row became locked while its editor was open, close
        // the editor without writing. Direct API writes have no active editor and intentionally
        // continue to bypass user editability, matching the existing column-editability contract.
        if (committingActiveEditor && !this.isResolvedCellEditable(cell, col, row)) {
          this.emit("editingChanged", { state: "cancelled", cell });
          break;
        }
        // #48: a refused commit from the open editor keeps it open (and the cell editing), so the
        // user can fix the text or press Escape. Every other refused write closes as before.
        const keepEditorOpen = committingActiveEditor && action.fromEditor === true;
        const oldValue = col.getValue(row);
        const proposed = action.parsed
          ? action.value
          : col.parseValue(String(action.value ?? ""), row, oldValue);
        // The column refused the text (its valueParser, or the built-in parser for its type): the
        // same outcome as a hook veto, reported with the text that was refused.
        if (isRejection(proposed)) {
          if (keepEditorOpen) this.editingCell = activeEditor;
          this.emit("editingChanged", {
            state: "rejected", cell, value: action.value, oldValue, message: rejectionMessage(proposed),
          });
          break;
        }
        const hooked = this.beforeCellCommit(cell, row, oldValue, proposed, "edit");
        if (hooked.rejected) {
          // Vetoed: nothing is written, recorded, or reported as a value change. The open editor
          // stays (invalid) for an editor commit; otherwise it tears down and the cell repaints.
          if (keepEditorOpen) this.editingCell = activeEditor;
          this.emit("editingChanged", { state: "rejected", cell, value: proposed, oldValue, message: hooked.message });
          break;
        }
        const newValue = hooked.value;
        // B7 readOnlyEdit: the application owns the write — run the full pipeline and report the
        // accepted value (editingChanged + cellValueChanged), but leave the row object untouched
        // and keep the step out of undo history (there is nothing of ours to undo).
        const readOnly = this.options.readOnlyEdit;
        // A no-op write still commits the editor but is not a value change — no cellValueChanged,
        // no undo step (see writeCellChecked for how each kind of column decides). readOnlyEdit
        // writes nothing, so there is nothing to compare — always report. A valueSetter that
        // declines (returns false) writes nothing, so the cell is not repainted either.
        let changed = readOnly;
        let written = false;
        let recordedStep = false;
        if (!readOnly) {
          ({ changed, written } = this.writeCellChecked(cell, col, row, oldValue, newValue));
          if (!col.valueSetter) written = true;
          if (changed && !this.applyingHistory) {
            recordedStep = this.recordHistory({ label: "edit", steps: [cellStep({ cell, oldValue, newValue })] });
          }
        }
        // Emit editingChanged first so the editor tears down (and returns focus to the grid root)
        // while its input still holds focus. cellsChanged repaints the cell afterwards; doing it
        // first would detach the focused input and drop keyboard focus to <body>.
        this.emit("editingChanged", { state: "committed", cell, value: newValue, oldValue });
        if (changed) {
          this.emit("cellValueChanged", { cell, oldValue, value: newValue, source: "edit" });
        }
        if (!readOnly && written) {
          this.emit("cellsChanged", {
            reason: "editCommit",
            rowIds: [cell.rowId],
            colIds: [col.colId],
            colInstanceIds: [col.instanceID],
          });
          if (!this.applyingHistory) this.reevaluateAfterEdit(new Set([col.instanceID]));
        }
        if (recordedStep) this.emitHistoryChanged("commit");
        break;
      }
      case "editCancel": {
        this.editingCell = null;
        this.emit("editingChanged", { state: "cancelled", cell: this.normalizeCellRef(action.cell) });
        break;
      }
      case "cellsCommit": {
        const changedRowIds = new Set<string>();
        const changedColIds = new Set<string>();
        const recorded: CellEdit[] = [];
        const source: CellCommitSource = action.reason === "cut" ? "cut"
          : action.reason === "clear" ? "clear"
            : action.reason === "fill" ? "fill"
              : action.reason === "api" ? "edit"
                : "paste";
        for (const edit of action.edits) {
          const col = this.resolveCellColumn(edit.cell);
          const row = this.resolveCellRow(edit.cell);
          if (!col || !row) continue;
          const cell = this.normalizeCellRef(edit.cell, col);
          const oldValue = col.getValue(row);
          const proposed = edit.parsed
            ? edit.value
            : col.parseValue(String(edit.value ?? ""), row, oldValue);
          // Text the column refused, and vetoed cells, drop out of the batch: not written, not
          // recorded, no event. The rest of the block keeps its alignment.
          if (isRejection(proposed)) continue;
          const hooked = this.beforeCellCommit(cell, row, oldValue, proposed, source);
          if (hooked.rejected) continue;
          // Unchanged cells (see writeCellChecked) drop out of recorded[] — and with it the
          // batch's undo entry, events, repaint, and re-evaluation; so does a failed write.
          const nextValue = hooked.value;
          // B7 readOnlyEdit: report every accepted cell but write none (see editCommit).
          const changed = this.options.readOnlyEdit
            || this.writeCellChecked(edit.cell, col, row, oldValue, nextValue).changed;
          if (!changed) continue;
          changedRowIds.add(edit.cell.rowId);
          changedColIds.add(col.instanceID);
          recorded.push({ cell, oldValue, newValue: nextValue });
        }
        let recordedBatch = false;
        if (!this.options.readOnlyEdit && !this.applyingHistory && recorded.length > 0) {
          const label = action.reason === "cut" ? "cut"
            : action.reason === "clear" ? "clear"
              : action.reason === "fill" ? "fill"
                : action.reason === "api" ? "api"
                  : "paste";
          recordedBatch = this.recordHistory({ label, steps: recorded.map(cellStep) });
        }
        if (changedRowIds.size > 0) {
          for (const edit of recorded) {
            this.emit("cellValueChanged", { cell: edit.cell, oldValue: edit.oldValue, value: edit.newValue, source });
          }
          if (!this.options.readOnlyEdit) {
            const pair = this.columnsChangedIds(changedColIds);
            this.emit("cellsChanged", {
              reason: "editCommit",
              rowIds: [...changedRowIds],
              colIds: pair.changedColIds,
              colInstanceIds: pair.changedColInstanceIds,
            });
            if (!this.applyingHistory) this.reevaluateAfterEdit(changedColIds);
          }
        }
        if (recordedBatch) this.emitHistoryChanged("commit");
        break;
      }
      case "undo": {
        const entry = this.history.popUndo();
        if (!entry) break;
        this.applyHistoryEntry(entry, "undo");
        this.emitHistoryChanged("undo");
        break;
      }
      case "redo": {
        const entry = this.history.popRedo();
        if (!entry) break;
        this.applyHistoryEntry(entry, "redo");
        this.emitHistoryChanged("redo");
        break;
      }
      default:
        console.warn(`Unhandled action type: ${action.type}`);
    }
  }

  /**
   * Apply one history entry in the given direction. The structural steps (row order, sort model)
   * collapse to the state the entry leaves behind on that side — undo walks the steps backwards,
   * so the earliest step's `before` wins; redo forwards, so the latest step's `after` wins — and
   * are applied first with one re-derive. Cell steps follow; they are keyed by row id and column,
   * so they land the same whatever order the rows are in.
   */
  private applyHistoryEntry(entry: HistoryEntry, dir: "undo" | "redo"): void {
    const steps = dir === "undo" ? entry.steps.slice().reverse() : entry.steps;
    const edits: CellEdit[] = [];
    let order: GridId[] | undefined;
    let sort: HistorySortItem[] | undefined;
    for (const step of steps) {
      if (step.kind === "cell") edits.push(step);
      else if (step.kind === "rowOrder") order = dir === "undo" ? step.before : step.after;
      else sort = dir === "undo" ? step.before : step.after;
    }
    if (order || sort) {
      this.applyingHistory = true;
      try {
        this.applyRowArrangement(order, sort);
      } finally {
        this.applyingHistory = false;
      }
    }
    if (edits.length > 0) this.applyHistoryEdits(edits, dir);
  }

  // Apply an undo (write oldValue) or redo (write newValue) step: write each cell directly (no
  // re-parse — the recorded values are already the stored form), emit one cellsChanged, and select
  // the affected cells so the change is visible. Guarded so these writes aren't re-recorded.
  private applyHistoryEdits(edits: CellEdit[], dir: "undo" | "redo"): void {
    this.applyingHistory = true;
    const changedRowIds = new Set<string>();
    const changedColIds = new Set<string>();
    const applied: CellEdit[] = [];
    try {
      for (const edit of edits) {
        const col = this.resolveCellColumn(edit.cell);
        if (!col) continue;
        const value = dir === "undo" ? edit.oldValue : edit.newValue;
        if (this.writeCellValue(edit.cell, col, value)) {
          changedRowIds.add(edit.cell.rowId);
          changedColIds.add(col.instanceID);
          applied.push({ ...edit, cell: this.normalizeCellRef(edit.cell, col) });
        }
      }
    } finally {
      this.applyingHistory = false;
    }
    if (changedRowIds.size === 0) return;

    // Report each write in the direction it happened: an undo takes the cell from newValue back
    // to oldValue, so oldValue/value are swapped relative to the recorded edit.
    for (const edit of applied) {
      this.emit("cellValueChanged", {
        cell: edit.cell,
        oldValue: dir === "undo" ? edit.newValue : edit.oldValue,
        value: dir === "undo" ? edit.oldValue : edit.newValue,
        source: dir,
      });
    }
    const pair = this.columnsChangedIds(changedColIds);
    this.emit("cellsChanged", {
      reason: "editCommit",
      rowIds: [...changedRowIds],
      colIds: pair.changedColIds,
      colInstanceIds: pair.changedColInstanceIds,
    });
    // Re-sort/re-filter first (rows may move), then place selection using the new view indices.
    this.reevaluateAfterEdit(changedColIds, false);
    this.selectHistoryCells(edits);
  }

  // Select the bounding rectangle of the affected cells (single cell → a 1×1 selection) so an
  // undo/redo scrolls into view and is visibly highlighted. Cells not currently in view (filtered
  // out / unloaded) are skipped; if none are resolvable, selection is left unchanged.
  private selectHistoryCells(edits: CellEdit[]): void {
    const leaves = this.columnModel.getLeaves();
    let minRow = Infinity, maxRow = -Infinity, minCol = Infinity, maxCol = -Infinity;
    for (const edit of edits) {
      const viewIdx = this.getViewIndexForRowId(edit.cell.rowId);
      const editCol = this.resolveCellColumn(edit.cell);
      const colIdx = editCol ? leaves.findIndex(c => c.instanceID === editCol.instanceID) : -1;
      if (viewIdx == null || colIdx < 0) continue;
      minRow = Math.min(minRow, viewIdx); maxRow = Math.max(maxRow, viewIdx);
      minCol = Math.min(minCol, colIdx); maxCol = Math.max(maxCol, colIdx);
    }
    if (!Number.isFinite(minRow)) return;

    this.selectionModel.startFromCell({ viewIdx: minRow, colIdx: minCol });
    if (maxRow > minRow || maxCol > minCol) {
      this.selectionModel.updateRange(maxRow, maxCol);
    }
    this.emitSelectionChanged("api");
    this.emitFocusChanged(this.selectionModel.getActiveCell(), "api");
  }

  /**
   * After a cell edit commits, re-run the active sort and/or filter if any edited column
   * participates in them, so an edited row moves to its correct sorted position or drops out of a
   * filtered view. Gated by the reevaluateOnEdit option and client-side row model only.
   *
   * Selection follows the active cell's row: its view index is re-resolved after the re-eval and
   * the active cell is re-selected (scrolls into view). If that row was filtered out, the range is
   * cleared instead.
   */
  private reevaluateAfterEdit(changedColIds: Set<string>, followSelection = true): boolean {
    if (this.rowModel.getType() !== "clientSide") return false;
    // Pivot mode displays only derived aggregates, so any committed write re-derives — including
    // under reevaluateOnEdit: false, whose "keep the edited row in place" contract has nothing to
    // keep in place here (source rows are not displayed; without the re-derive the write would be
    // invisible). This is what keeps pivot cells live against cell edits.
    const pivotEdit = this.pivotMode;
    if (!pivotEdit && !this.options.reevaluateOnEdit) return false;

    const inFilter = this.filters.items.some(i => changedColIds.has(i.col.instanceID));
    const inSort = this.sorts.items.some(i => changedColIds.has(i.col.instanceID));
    if (!inFilter && !inSort && !pivotEdit) return false;

    // Remember which row the active cell is on so we can follow it to its new position.
    const active = followSelection ? this.selectionModel.getActiveCell() : null;
    const activeColIdx = active?.colIdx ?? null;
    const activeRowId = active ? this.getRowIdAtViewIndex(active.row) : null;

    // "filter" re-runs both filter and sort; "sort" re-runs sort only; a pivot-only re-derive
    // uses "pivot" (full re-derive, like "group").
    const reason = inFilter ? "filter" : inSort ? "sort" : "pivot";
    this.applyRowModelRequest(() => this.createRowModelRequest(
      reason,
      { start: this.pageStartIdx, end: this.pageEndIdx },
      this.getInitialServerSideLoadRange(),
    ));
    this.emit("rowsChanged", { reason });

    // Re-place selection on the edited row's new view index, or clear it if the row left the view.
    // Skipped when followSelection is false (undo/redo restores its own multi-cell selection after).
    if (followSelection && activeRowId != null && activeColIdx != null) {
      const newViewIdx = this.getViewIndexForRowId(activeRowId);
      if (newViewIdx != null) {
        this.selectionModel.selectSingleCell(newViewIdx, activeColIdx);
        this.emitSelectionChanged("model");
        this.emitFocusChanged(this.selectionModel.getActiveCell(), "api");
      } else {
        this.selectionModel.clearRange();
        this.emitSelectionChanged("model");
      }
    }
    return true;
  }

  private emitSelectionChanged(reason: "mouse" | "keyboard" | "api" | "model"): void {
    // Group check states derive from the selection; every selection mutation funnels through here.
    this.groupSelectionStateCache.clear();
    const snapshot = this.selectionModel.getSnapshot();
    const current = new Set(snapshot.selectedRowIds);
    const added = snapshot.selectedRowIds.filter(id => !this.lastEmittedSelectedRowIds.has(id));
    const removed = [...this.lastEmittedSelectedRowIds].filter(id => !current.has(id));
    // Advance before emitting so a selection change made by an event handler gets a correct delta.
    this.lastEmittedSelectedRowIds = current;
    this.emit("selectionChanged", {
      snapshot,
      delta: { added, removed },
      reason,
    });
  }

  /** Remove client-side row ids that no longer exist after an authoritative data mutation. */
  // Drop selected ids that no longer belong in the selection: rows removed from the model, and
  // rows the app's isRowSelectable predicate now disables (their data may have changed under the
  // selection). Skipped on the server-side model, where an absent node just means "not loaded".
  // Group ids go too under groupSelectsChildren, which never stores a group row as itself.
  // The cell selection to put back on its rows once a sort or filter has moved them: only under
  // `selectionPersistence: "keep"`, and only client-side, where the rows are in place as soon as the
  // request returns. Null = the change clears it.
  private captureCellSelection(): CellSelectionAnchors | null {
    if (this.options.selectionPersistence !== "keep" || this.rowModel.getType() !== "clientSide") return null;
    return this.selectionModel.captureCellSelection();
  }

  // A filter / quick-filter change discards the row selection per `selectionPersistence`. A
  // server-side select-all ends either way: its "all" was the old query's rows, and carrying it
  // over would silently select rows the user never saw. ("keep" keeps explicit ids only.)
  private clearRowSelectionForFilterChange(): void {
    if (this.options.selectionPersistence !== "keep") this.selectionModel.clearRows();
    else this.selectionModel.leaveSelectAll();
  }

  // A server-side caller that KNOWS rows were removed (a transaction) passes their ids: those
  // leave the stored set in either mode — a removed row is no longer selected, nor excluded.
  private pruneRemovedRowSelection(removedRowIds?: Iterable<GridId>): void {
    if (this.rowModel.getType() === "serverSide") {
      if (removedRowIds && this.selectionModel.forgetRowIds(removedRowIds)) {
        this.emitSelectionChanged("model");
      }
      return;
    }
    const groupsDerived = this.groupSelectsChildrenActive();
    const stale = [...this.selectionModel.getSelectedRowIds()]
      .filter(id => {
        const node = this.rowModel.getRowNode(id);
        return node == null
          || (groupsDerived && node.isGroup)
          || this.options.isRowSelectable?.(node) === false;
      });
    if (stale.length === 0) return;
    this.selectionModel.setSelectedRowIds(stale, "remove");
    this.emitSelectionChanged("model");
  }

  private clearSelectionForColumnChange(): void {
    this.selectionModel.clearRange();
    this.selectionModel.clearColumns();
    this.emitSelectionChanged("model");
  }

  private captureRangeColumnSnapshot(): RangeColumnSnapshot | null {
    const range = this.selectionModel.getSelectionRange();
    const anchor = this.selectionModel.getAnchor();
    const active = this.selectionModel.getActiveCell();
    if (!range || !anchor || !active) return null;

    const leaves = this.columnModel.getLeaves();
    const lookup = this.columnModel.leafColumnLookup;
    return {
      layout: leaves.map(col => ({
        // Synthesized columns may be recreated during reconciliation; their stable internal colId
        // identifies the same logical column. User columns retain their instance IDs by colId/key.
        id: col.isInternal() ? col.colId : col.instanceID,
        section: lookup.get(col.instanceID)?.section ?? "center",
      })),
    };
  }

  /**
   * Preserve a cell range across a colDef refresh only when the entire visible column layout is
   * unchanged. Any insertion/removal/hide, sequence change, or pin-region change clears the range,
   * guaranteeing that a range can never be reinterpreted or split into discontiguous pieces.
   */
  private reconcileSelectionAfterColumnDefs(
    snapshot: RangeColumnSnapshot | null,
    rowOrderChanged: boolean,
    filterChanged: boolean,
  ): void {
    // Match ordinary filter changes: the cell range always clears, while row ids survive only
    // under selectionPersistence:"keep". Treat the model change as observable even when there was
    // no selection, matching applyFilters()/setQuickFilter().
    let changed = filterChanged;

    if (filterChanged) {
      this.selectionModel.clearRange();
      this.clearRowSelectionForFilterChange();
    }

    if (snapshot && !filterChanged) {
      if (rowOrderChanged) {
        this.selectionModel.clearRange();
        changed = true;
      } else {
        const lookup = this.columnModel.leafColumnLookup;
        const nextLayout = this.columnModel.getLeaves().map(col => ({
          id: col.isInternal() ? col.colId : col.instanceID,
          section: lookup.get(col.instanceID)?.section ?? "center",
        }));
        const layoutUnchanged = nextLayout.length === snapshot.layout.length
          && nextLayout.every((entry, idx) =>
            entry.id === snapshot.layout[idx].id
            && entry.section === snapshot.layout[idx].section);

        if (!layoutUnchanged) {
          this.selectionModel.clearRange();
          changed = true;
        }
      }
    }

    const visibleColumnIds = new Set<string>();
    for (const id of this.selectionModel.getSelectedColumnIds()) {
      const col = this.columnModel.getById(id);
      if (col && !col.hidden && col.getVisibleLeaves().length > 0) visibleColumnIds.add(id);
    }
    changed = this.selectionModel.retainSelectedColumns(visibleColumnIds) || changed;
    if (changed) this.emitSelectionChanged("model");
  }

  /**
   * The body cursor and the header cursor are mutually exclusive. Enforced at this funnel, which every
   * body-cursor path already goes through, rather than at each call site: relying on call sites to know
   * about the header cursor is what left the ring painted after a click (`rangeSelectSet`) while arrow
   * keys carried on walking the header.
   */
  private clearHeaderFocusForBodyCursor(reason: "mouse" | "keyboard" | "api"): void {
    if (this.headerFocusColIdx == null) return;
    this.headerFocusColIdx = null;
    this.emit("headerFocusChanged", { reason });
  }

  private emitFocusChanged(active: CellPos | null, reason: "mouse" | "keyboard" | "api"): void {
    if (active) this.clearHeaderFocusForBodyCursor(reason);
    const params: GridEventFocusChangedParams = { reason };
    if (active) {
      params.viewIdx = active.row;
      params.colIdx = active.colIdx;
      params.rowPinned = active.rowPinned;
      const rowId = active.rowPinned
        ? this.getDisplayedPinnedRow(active.rowPinned, active.row)?.id ?? null
        : this.getRowIdAtViewIndex(active.row);
      const col = this.columnModel.getLeaves()[active.colIdx];
      if (rowId && col) {
        params.next = { rowId, colId: col.colId, colInstanceId: col.instanceID, rowPinned: active.rowPinned };
      }
    }
    this.emit("focusChanged", params);
  }

  emit<E extends GridEventName>(eventType: E, args: GridEventMap[E]): void {
    // The find index is derived from the displayed rows and their values, so anything that changes
    // those invalidates it. Hooked here, ahead of the no-handlers bail-out, because this is the one
    // funnel every such change passes through — a row transaction, a sort, an expansion toggle, a
    // cell edit and a column-visibility change would otherwise each need their own hook, and one
    // missed hook means stale highlights. afterDispatch collapses the several events of one
    // mutation into a single re-scan.
    if (this.findWantsRefresh() && FIND_INVALIDATING_EVENTS.has(eventType)) {
      this.afterDispatch(this.refreshFindMatchesAfterDispatch);
    }
    if (!this.eventHandlers.has(eventType)) return;
    const handlers = this.eventHandlers.get(eventType)!;
    for (const handler of handlers) {
      this.rowModel.getViewCount();
      handler(args);
    }
  }

  onLoadingStart(id: number) {
    if (this.requestIdCounter - id > 1) {
      // This means a newer request has already been made, so we can ignore this loading start.
      return;
    }
    this.emit("overlayShow", { overlayType: "loading" });
  }

  onServerSideSchema(id: number, params: { columns: ColDef[]; schemaVersion?: string }) {
    if (this.requestIdCounter - id > 1) {
      return;
    }
    this.applyServerSideColumnDefs(params.columns, params.schemaVersion);
  }

  onRows(id: number, params: IRowModelOnRowsParams) {
    if (params.reason !== "viewport" && this.requestIdCounter - id > 1) {
      // This means a newer request has already been made, so we can ignore these rows.
      return;
    }
    // Provisional "next page" navigation can land beyond the true end: once a server-side count
    // pins and the current page start falls past it, snap back to the last real page.
    if (this.paginationEnabled
      && this.rowModel.getType() === "serverSide"
      && (this.rowModel.isTotalRowCountKnown?.() ?? true)) {
      const rowCount = this.rowModel.getRowCount();
      const pageSize = this.pageEndIdx - this.pageStartIdx;
      if (rowCount > 0 && pageSize > 0 && this.pageStartIdx >= rowCount) {
        const lastPageIndex = Math.max(Math.ceil(rowCount / pageSize) - 1, 0);
        this.applyPagination(lastPageIndex, pageSize, true);
        if (params.rowSetChanged) this.emitRowDataUpdated("serverSide");
        return;
      }
    }
    if (params.reason === "init" || params.reason === "refresh") {
      const isFirstRefresh = params.reason === "init" || !this.firstRefreshSeen;
      if (params.reason === "refresh") this.firstRefreshSeen = true;
      const shouldAutosize = isFirstRefresh || this.options.autosizeColumnsOnDataChange;
      if (shouldAutosize) {
        const changedColIds = this.autosizeColumns();
        if (changedColIds.length > 0) {
          this.emit("columnWidthsChanged", this.widthsChangedPayload(changedColIds));
        }
      }
    } else if (params.reason === "aggregateModel" && this.groupColumns.length > 0) {
      // Aggregate model changed while grouping: re-fit columns to the new per-group totals.
      const changedColIds = this.autosizeColumns();
      if (changedColIds.length > 0) {
        this.emit("columnWidthsChanged", this.widthsChangedPayload(changedColIds));
      }
    }
    this.emit("rowsChanged", {
      reason: params.reason,
      firstRowIndex: params.visibleStart,
      lastRowIndex: params.visibleEnd,
      rowCount: params.rowCount,
    });
    this.emit("paginationChanged", this.getPaginationInfo());
    if (params.rowSetChanged) this.emitRowDataUpdated("serverSide");
  }

  onAggregates(_id: number, params: IRowModelOnAggregatesParams) {
    this.emit("aggregateChanged", {
      reason: params.reason,
      scope: params.scope,
      aggregateModel: params.aggregateModel,
      valuesAvailable: params.valuesAvailable,
    });
  }

  // Pushed by the row model mid-request, after pivot discovery and BEFORE onRows: reconcile the
  // generated pivot columns and hand back generated-leaf colId → instanceID so the model stamps
  // group-node aggregateValues the cell renderer can read directly. An unchanged discovery is a
  // no-op (no layout rebuild, no event), so per-request reconciles don't thrash the header.
  onPivotResult(_id: number, discovery: PivotDiscovery): PivotResolution {
    this.lastPivotDiscovery = discovery;
    return this.reconcilePivotResultColumns(discovery, false);
  }

  private reconcilePivotResultColumns(discovery: PivotDiscovery, force: boolean): PivotResolution {
    const defs = buildPivotResultColDefs({
      discovery,
      pivotColumns: this.pivotColumns,
      pivotResultColumnDef: this.options.pivotResultColumnDef,
      totalLabel: resolveLocaleText(this.options, "pivotTotal"),
    });
    const { resolution, changed } = this.columnModel.setPivotResultColumns(defs, force);
    if (changed) {
      this.clearSelectionForColumnChange();
      // Rows paint right after this returns — the renderer rebuilds its pool/header on this event
      // first, so cells exist for every generated leaf.
      this.emitColumnsChanged({ reason: "pivot" });
    }
    this.setPivotColumnLimit(discovery.truncatedLeafCount);
    return resolution;
  }

  /**
   * Column defs were replaced while the pivot layout is displayed: rebuild the generated columns
   * from the last discovery, now, so what they inherit from their sources (formatter, formatter
   * options, type) follows the new defs. Not left to the next discovery: a defs swap that changes
   * no role triggers none on the server-side model, and the client-side one would find the same
   * ids and labels and keep the old columns. Generated instances are reused by colId, so the
   * instanceIDs group rows are stamped under stay valid and nothing refetches.
   */
  private refreshPivotResultColumnDefs(): void {
    if (!this.pivotMode || !this.lastPivotDiscovery || !this.columnModel.isPivotDisplayActive()) return;
    this.reconcilePivotResultColumns(this.lastPivotDiscovery, true);
  }

  /**
   * The body renderer's drawn window, `[start, end)` in view indices (page-local while paginating,
   * like every rendered-row coordinate). Forwarded to the row model's `setRenderedRange`, which only
   * the server-side model implements: it keeps the blocks around the window out of its
   * `serverSideMaxBlocks` eviction even when nothing in the window is missing.
   */
  noteRenderedRowRange(start: number, end: number): void {
    this.rowModel.setRenderedRange?.({ start, end });
  }

  /**
   * The body renderer painted `rowCount` loaded rows. The first call with any emits
   * `firstDataRendered` — once per grid, deferred past the dispatch in progress so a handler sees
   * the settled state (and may call the API) rather than running mid-repaint.
   */
  noteBodyRowsPainted(rowCount: number): void {
    if (this.firstDataRenderedEmitted || rowCount === 0 || this.destroyed) return;
    this.firstDataRenderedEmitted = true;
    this.afterDispatch(this.emitFirstDataRendered);
  }

  private readonly emitFirstDataRendered = (): void => {
    if (this.destroyed) return;
    this.emit("firstDataRendered", { rowCount: this.rowModel.getViewTotalCount() });
  };

  /**
   * How many row-model requests have failed (`onError`) on this grid. The renderer compares it
   * against the value it last saw to drop its server-side pending-range keys after a failure, so a
   * failed block is requested again the next time it is needed (scrolling over the gap) instead of
   * staying "pending" until a refresh. Never triggers a retry by itself.
   */
  getRowRequestFailureCount(): number {
    return this.rowRequestFailureCount;
  }

  onLoadingEnd(id: number) {
    if (this.requestIdCounter - id > 1) {
      // This means a newer request has already been made, so we can ignore this loading end.
      return;
    }
    this.emit("overlayShow", { overlayType: "none" });
  }

  onError(id: number, err: unknown) {
    // Counted before the staleness check: whatever the renderer marked as pending for this request
    // is no longer in flight either way, and must be requestable again on the next demand.
    this.rowRequestFailureCount++;
    if (this.requestIdCounter - id > 1) {
      return;
    }
    this.emit("overlayShow", { overlayType: "none" });
    this.emit("error", {
      code: "row_model_error",
      message: err instanceof Error ? err.message : "Row model request failed.",
      details: err,
    });
  }

  destroy(): void {
    this.destroyed = true;
    // Row mutations happen when applyTransactionAsync is called, but a destroyed grid must not emit
    // a delayed model/render notification. Settle callers with their already-known mutation result.
    this.flushAsyncTransactions();
  }

}

/** `GridOptions.domLayout`, with anything but "autoHeight" meaning the default. */
function resolveDomLayout(value: unknown): DomLayout {
  return value === "autoHeight" ? "autoHeight" : "normal";
}
