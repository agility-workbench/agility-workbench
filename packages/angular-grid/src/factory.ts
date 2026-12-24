import { GridOptions } from "@agility-workbench/grid";
import type { NgAdapters } from "./adapters";
import type { AwbGrid } from "./grid.component";

function setIfDefined<K extends keyof GridOptions>(
  options: GridOptions,
  key: K,
  value: GridOptions[K] | null,
): void {
  if (value != null) options[key] = value;
}

/**
 * Snapshot the component's inputs into core GridOptions. Mirrors the React wrapper's
 * `getGridOptions(props)`, reading Angular signal inputs instead of props. Event callbacks are
 * bridged separately by the component (they become Angular outputs).
 */
export function getGridOptions(grid: AwbGrid, adapters: NgAdapters): GridOptions {
  const options: GridOptions = {};
  setIfDefined(options, "headerHeight", grid.headerHeight());
  setIfDefined(options, "leafHeaderHeight", grid.leafHeaderHeight());
  setIfDefined(options, "parentHeaderHeight", grid.parentHeaderHeight());
  setIfDefined(options, "rowHeight", grid.rowHeight());
  setIfDefined(options, "getRowHeight", grid.getRowHeight());
  setIfDefined(options, "pinnedTopRowData", grid.pinnedTopRowData());
  setIfDefined(options, "pinnedBottomRowData", grid.pinnedBottomRowData());
  setIfDefined(options, "getRowId", grid.getRowId());
  setIfDefined(options, "rowIdKey", grid.rowIdKey());
  setIfDefined(options, "rowDataMode", grid.rowDataMode());
  setIfDefined(options, "asyncTransactionWaitMs", grid.asyncTransactionWaitMs());
  setIfDefined(options, "overscanRowCount", grid.overscanRowCount());
  setIfDefined(options, "columnVirtualization", grid.columnVirtualization());
  setIfDefined(options, "overscanColumnCount", grid.overscanColumnCount());
  setIfDefined(options, "enableRtl", grid.enableRtl());
  setIfDefined(options, "minResizeWidth", grid.minResizeWidth());
  setIfDefined(options, "maxColumnWidth", grid.maxColumnWidth());
  setIfDefined(options, "pivotMode", grid.pivotMode());
  setIfDefined(options, "pivotColumns", grid.pivotColumns());
  setIfDefined(options, "maxPivotColumns", grid.maxPivotColumns());
  setIfDefined(options, "pivotColumnMoveMode", grid.pivotColumnMoveMode());
  setIfDefined(options, "autosizeColumnsOnDataChange", grid.autosizeColumnsOnDataChange());
  setIfDefined(options, "allowExportAsCSV", grid.allowExportAsCSV());
  setIfDefined(options, "allowExportAsExcel", grid.allowExportAsExcel());
  setIfDefined(options, "pagination", grid.pagination());
  setIfDefined(options, "paginationControls", grid.paginationControls());
  setIfDefined(options, "rowNumbers", grid.rowNumbers());
  setIfDefined(options, "rowHover", grid.rowHover());
  setIfDefined(options, "columnHover", grid.columnHover());
  setIfDefined(options, "zebraRows", grid.zebraRows());
  setIfDefined(options, "domLayout", grid.domLayout());
  setIfDefined(options, "getRowClass", grid.getRowClass());
  setIfDefined(options, "getRowStyle", grid.getRowStyle());
  setIfDefined(
    options,
    "getRowPresentation",
    adapters.adaptGetRowPresentation(grid.getRowPresentation()),
  );
  setIfDefined(options, "ariaLabel", grid.ariaLabel());
  setIfDefined(options, "ariaLabelledBy", grid.ariaLabelledBy());
  setIfDefined(options, "highlightActiveCell", grid.highlightActiveCell());
  setIfDefined(options, "rowSelection", grid.rowSelection());
  setIfDefined(options, "cellSelection", grid.cellSelection());
  setIfDefined(options, "rangeSelection", grid.rangeSelection());
  setIfDefined(options, "fillHandle", grid.fillHandle());
  setIfDefined(options, "floatingFilter", grid.floatingFilter());
  setIfDefined(options, "clipboard", grid.clipboard());
  setIfDefined(options, "columnSelection", grid.columnSelection());
  setIfDefined(options, "headerKeyboardNavigation", grid.headerKeyboardNavigation());
  setIfDefined(options, "showColumnButtonsOnHover", grid.showColumnButtonsOnHover());
  setIfDefined(options, "selectAllRowsOnHeaderClick", grid.selectAllRowsOnHeaderClick());
  setIfDefined(options, "selectAllScope", grid.selectAllScope());
  setIfDefined(options, "selectionPersistence", grid.selectionPersistence());
  setIfDefined(options, "clearSelectionOnBodyClick", grid.clearSelectionOnBodyClick());
  setIfDefined(options, "resetPageOn", grid.resetPageOn());
  setIfDefined(options, "pageSize", grid.pageSize());
  setIfDefined(options, "pageSizes", grid.pageSizes());
  setIfDefined(options, "paginationAutoPageSize", grid.paginationAutoPageSize());
  setIfDefined(options, "serverSideBlockSize", grid.serverSideBlockSize());
  setIfDefined(options, "serverSideMaxBlocks", grid.serverSideMaxBlocks());
  setIfDefined(options, "rowModelType", grid.rowModelType());
  setIfDefined(options, "getGroupChildCount", grid.getGroupChildCount());
  setIfDefined(options, "groupChildCount", grid.groupChildCount());
  setIfDefined(options, "groupTotalRow", grid.groupTotalRow());
  setIfDefined(options, "grandTotalRow", grid.grandTotalRow());
  setIfDefined(options, "groupTotalRowLabel", grid.groupTotalRowLabel());
  setIfDefined(options, "pivotRowTotals", grid.pivotRowTotals());
  setIfDefined(options, "paginationUnknownTotalTooltip", grid.paginationUnknownTotalTooltip());
  setIfDefined(options, "undoLimit", grid.undoLimit());
  setIfDefined(options, "editTrigger", grid.editTrigger());
  setIfDefined(options, "readOnlyEdit", grid.readOnlyEdit());
  setIfDefined(options, "initialSort", grid.initialSort());
  setIfDefined(options, "initialFilterModel", grid.initialFilterModel());
  setIfDefined(options, "showSortPriority", grid.showSortPriority());
  setIfDefined(options, "pinnedRowsEditable", grid.pinnedRowsEditable());
  setIfDefined(options, "rowPinningMenu", grid.rowPinningMenu());
  setIfDefined(options, "rowInsertionMenu", grid.rowInsertionMenu());
  setIfDefined(options, "suppressKeyboardEdit", grid.suppressKeyboardEdit());
  setIfDefined(options, "suppressTypeToEdit", grid.suppressTypeToEdit());
  setIfDefined(options, "moveAfterEdit", grid.moveAfterEdit());
  setIfDefined(options, "commitOnBlur", grid.commitOnBlur());
  setIfDefined(options, "reevaluateOnEdit", grid.reevaluateOnEdit());
  setIfDefined(options, "groupDisplayType", grid.groupDisplayType());
  setIfDefined(options, "groupDefaultExpanded", grid.groupDefaultExpanded());
  setIfDefined(options, "groupSortMode", grid.groupSortMode());
  setIfDefined(options, "treeData", grid.treeData());
  setIfDefined(options, "groupRowsSelectable", grid.groupRowsSelectable());
  setIfDefined(options, "groupSelectsChildren", grid.groupSelectsChildren());
  setIfDefined(options, "aggFuncs", grid.aggFuncs());
  setIfDefined(options, "isRowSelectable", grid.isRowSelectable());
  setIfDefined(options, "rowDragManaged", grid.rowDragManaged());
  setIfDefined(options, "rowDragMultiRow", grid.rowDragMultiRow());
  setIfDefined(options, "isRowDraggable", grid.isRowDraggable());
  setIfDefined(options, "isRowPinned", grid.isRowPinned());
  setIfDefined(options, "groupRowsSticky", grid.groupRowsSticky());
  setIfDefined(options, "isFullWidthRow", grid.isFullWidthRow());
  setIfDefined(options, "tooltip", grid.tooltip());
  setIfDefined(options, "quickFilter", grid.quickFilter());
  setIfDefined(options, "columnPanel", grid.columnPanel());
  setIfDefined(options, "toolbar", grid.toolbar());
  setIfDefined(options, "statusBar", grid.statusBar());
  setIfDefined(options, "savedViews", grid.savedViews());
  setIfDefined(options, "sheets", grid.sheets());
  setIfDefined(options, "loadingMessage", grid.loadingMessage());
  setIfDefined(options, "noRowsMessage", grid.noRowsMessage());
  setIfDefined(options, "pivotNoValuesMessage", grid.pivotNoValuesMessage());
  setIfDefined(options, "pivotEmptyMessage", grid.pivotEmptyMessage());
  setIfDefined(options, "defaultFormatterOptions", grid.defaultFormatterOptions());
  setIfDefined(options, "localeText", grid.localeText());
  setIfDefined(options, "getLocaleText", grid.getLocaleText());
  setIfDefined(options, "filterDebounceMs", grid.filterDebounceMs());
  setIfDefined(options, "cellFlashDuration", grid.cellFlashDuration());
  setIfDefined(options, "cellFadeDuration", grid.cellFadeDuration());
  setIfDefined(options, "icons", grid.icons());
  setIfDefined(options, "theme", grid.theme());
  setIfDefined(options, "suppressStyleInjection", grid.suppressStyleInjection());
  setIfDefined(options, "styleNonce", grid.styleNonce());

  const fullWidthCellRenderer = grid.fullWidthCellRenderer();
  if (fullWidthCellRenderer != null) {
    options.fullWidthCellRenderer = adapters.adaptCellRenderer(fullWidthCellRenderer);
  }
  const defaultColDef = grid.defaultColDef();
  if (defaultColDef != null) options.defaultColDef = adapters.adaptDefaultColDef(defaultColDef);
  // The partial defs the grid layers over its synthesized columns carry component fields too.
  const groupColumnDef = grid.groupColumnDef();
  if (groupColumnDef != null) options.groupColumnDef = adapters.adaptPartialColDef(groupColumnDef);
  const pivotResultColumnDef = grid.pivotResultColumnDef();
  if (pivotResultColumnDef != null) {
    options.pivotResultColumnDef = adapters.adaptPartialColDef(pivotResultColumnDef);
  }

  // Forward only the boolean intent to core: false disables the menu (native menu shows);
  // everything else (true / omitted / a function) leaves core at its "show menu" default and lets
  // the body-menu adapter apply the function arm (so TemplateRef slots are handled). This avoids
  // running a user callback twice (once in core, once in the adapter).
  if (grid.bodyContextMenu() === false) options.bodyContextMenu = false;

  // The multi-column getter runs in core, before the column-menu adapter (which then renders any
  // TemplateRef slots it returned). `false` at creation is core's hard veto (no adapter runs) and is
  // forwarded as-is; otherwise a stable bridge reads the input signal on every open, so the latest
  // function is called (omitted keeps the built-ins, a later `false` yields no items).
  if (grid.multiColumnMenu() === false) {
    options.multiColumnMenu = false;
  } else {
    options.multiColumnMenu = (params) => {
      const opt = grid.multiColumnMenu();
      if (opt === false) return [];
      if (typeof opt !== "function") return params.items;
      return opt(params as Parameters<typeof opt>[0]) as typeof params.items;
    };
  }

  if (grid.rowModelType() === "serverSide") {
    setIfDefined(options, "serverSideDataSource", grid.serverSideDataSource());
    setIfDefined(options, "serverSideAggregationSource", grid.serverSideAggregationSource());
  }

  return options;
}
