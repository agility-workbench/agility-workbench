import { GridOptions } from "@agility-workbench/grid";
import { GridProps } from "./interface";
import {
  adaptCellRenderer,
  adaptReactDefaultColDef,
  adaptReactGetRowPresentation,
  adaptReactPartialColumnDef,
} from "./cellRenderer";

function setIfDefined<K extends keyof GridOptions>(
  options: GridOptions,
  key: K,
  value: GridOptions[K] | null,
): void {
  if (value != null) options[key] = value;
}

/**
 * Snapshot the props into core GridOptions. Explicit `false`/`0` values are forwarded (only
 * null/undefined fall back to core defaults). Mirrors the Angular wrapper's `getGridOptions`.
 * The component replaces the `on*` event callbacks, `onBeforeCellCommit`, `fillOperation`, and a
 * function-valued `multiColumnMenu` with stable-ref bridges, so the latest prop is always called.
 */
export function getGridOptions(props: GridProps): GridOptions {
  const options: GridOptions = {};
  setIfDefined(options, "headerHeight", props.headerHeight);
  setIfDefined(options, "leafHeaderHeight", props.leafHeaderHeight);
  setIfDefined(options, "parentHeaderHeight", props.parentHeaderHeight);
  setIfDefined(options, "rowHeight", props.rowHeight);
  setIfDefined(options, "getRowHeight", props.getRowHeight);
  setIfDefined(options, "pinnedTopRowData", props.pinnedTopRowData);
  setIfDefined(options, "pinnedBottomRowData", props.pinnedBottomRowData);
  setIfDefined(options, "getRowId", props.getRowId);
  setIfDefined(options, "rowIdKey", props.rowIdKey);
  setIfDefined(options, "rowDataMode", props.rowDataMode);
  setIfDefined(options, "asyncTransactionWaitMs", props.asyncTransactionWaitMs);
  setIfDefined(options, "overscanRowCount", props.overscanRowCount);
  setIfDefined(options, "columnVirtualization", props.columnVirtualization);
  setIfDefined(options, "overscanColumnCount", props.overscanColumnCount);
  setIfDefined(options, "enableRtl", props.enableRtl);
  setIfDefined(options, "minResizeWidth", props.minResizeWidth);
  setIfDefined(options, "maxColumnWidth", props.maxColumnWidth);
  setIfDefined(options, "pivotMode", props.pivotMode);
  setIfDefined(options, "pivotColumns", props.pivotColumns);
  setIfDefined(options, "maxPivotColumns", props.maxPivotColumns);
  setIfDefined(options, "pivotColumnMoveMode", props.pivotColumnMoveMode);
  setIfDefined(options, "autosizeColumnsOnDataChange", props.autosizeColumnsOnDataChange);
  setIfDefined(options, "allowExportAsCSV", props.allowExportAsCSV);
  setIfDefined(options, "allowExportAsExcel", props.allowExportAsExcel);
  setIfDefined(options, "pagination", props.pagination);
  setIfDefined(options, "paginationControls", props.paginationControls);
  setIfDefined(options, "rowNumbers", props.rowNumbers);
  setIfDefined(options, "rowHover", props.rowHover);
  setIfDefined(options, "columnHover", props.columnHover);
  setIfDefined(options, "zebraRows", props.zebraRows);
  setIfDefined(options, "domLayout", props.domLayout);
  setIfDefined(options, "getRowClass", props.getRowClass);
  setIfDefined(options, "getRowStyle", props.getRowStyle);
  setIfDefined(options, "getRowPresentation", adaptReactGetRowPresentation(props.getRowPresentation));
  setIfDefined(options, "onCellClicked", props.onCellClicked);
  setIfDefined(options, "onRowClicked", props.onRowClicked);
  setIfDefined(options, "onCellDoubleClicked", props.onCellDoubleClicked);
  setIfDefined(options, "onRowDoubleClicked", props.onRowDoubleClicked);
  setIfDefined(options, "onCellValueChanged", props.onCellValueChanged);
  setIfDefined(options, "onSelectionChanged", props.onSelectionChanged);
  setIfDefined(options, "onSortChanged", props.onSortChanged);
  setIfDefined(options, "onColumnsChanged", props.onColumnsChanged);
  setIfDefined(options, "onPaginationChanged", props.onPaginationChanged);
  setIfDefined(options, "onError", props.onError);
  setIfDefined(options, "onFilterChanged", props.onFilterChanged);
  setIfDefined(options, "onQuickFilterFindChanged", props.onQuickFilterFindChanged);
  setIfDefined(options, "onHistoryChanged", props.onHistoryChanged);
  setIfDefined(options, "onColumnWidthsChanged", props.onColumnWidthsChanged);
  setIfDefined(options, "onEditingChanged", props.onEditingChanged);
  setIfDefined(options, "onFocusChanged", props.onFocusChanged);
  setIfDefined(options, "onHeaderFocusChanged", props.onHeaderFocusChanged);
  setIfDefined(options, "onRowsChanged", props.onRowsChanged);
  setIfDefined(options, "onPivotChanged", props.onPivotChanged);
  setIfDefined(options, "onPivotColumnLimitReached", props.onPivotColumnLimitReached);
  setIfDefined(options, "onModelUpdated", props.onModelUpdated);
  setIfDefined(options, "onViewportChanged", props.onViewportChanged);
  setIfDefined(options, "onCellsChanged", props.onCellsChanged);
  setIfDefined(options, "onAggregateChanged", props.onAggregateChanged);
  setIfDefined(options, "onOverlayShow", props.onOverlayShow);
  setIfDefined(options, "onTooltipShow", props.onTooltipShow);
  setIfDefined(options, "onTooltipHide", props.onTooltipHide);
  setIfDefined(options, "onActionFrameChanged", props.onActionFrameChanged);
  setIfDefined(options, "onKeyboardNavigationModeChanged", props.onKeyboardNavigationModeChanged);
  setIfDefined(options, "onRowGroupOpened", props.onRowGroupOpened);
  setIfDefined(options, "onColumnGroupOpened", props.onColumnGroupOpened);
  setIfDefined(options, "onFirstDataRendered", props.onFirstDataRendered);
  setIfDefined(options, "onRowDataUpdated", props.onRowDataUpdated);
  setIfDefined(options, "onBodyScroll", props.onBodyScroll);
  setIfDefined(options, "onRowDragStart", props.onRowDragStart);
  setIfDefined(options, "onRowDragMove", props.onRowDragMove);
  setIfDefined(options, "onRowDragEnd", props.onRowDragEnd);
  setIfDefined(options, "onRowDragCancel", props.onRowDragCancel);
  setIfDefined(options, "rowDragManaged", props.rowDragManaged);
  setIfDefined(options, "rowDragMultiRow", props.rowDragMultiRow);
  setIfDefined(options, "isRowDraggable", props.isRowDraggable);
  setIfDefined(options, "ariaLabel", props.ariaLabel);
  setIfDefined(options, "ariaLabelledBy", props.ariaLabelledBy);
  setIfDefined(options, "highlightActiveCell", props.highlightActiveCell);
  setIfDefined(options, "rowSelection", props.rowSelection);
  setIfDefined(options, "cellSelection", props.cellSelection);
  setIfDefined(options, "rangeSelection", props.rangeSelection);
  setIfDefined(options, "fillHandle", props.fillHandle);
  setIfDefined(options, "floatingFilter", props.floatingFilter);
  setIfDefined(options, "clipboard", props.clipboard);
  setIfDefined(options, "columnSelection", props.columnSelection);
  setIfDefined(options, "headerKeyboardNavigation", props.headerKeyboardNavigation);
  setIfDefined(options, "showColumnButtonsOnHover", props.showColumnButtonsOnHover);
  setIfDefined(options, "selectAllRowsOnHeaderClick", props.selectAllRowsOnHeaderClick);
  setIfDefined(options, "selectAllScope", props.selectAllScope);
  setIfDefined(options, "selectionPersistence", props.selectionPersistence);
  setIfDefined(options, "clearSelectionOnBodyClick", props.clearSelectionOnBodyClick);
  setIfDefined(options, "resetPageOn", props.resetPageOn);
  setIfDefined(options, "pageSize", props.pageSize);
  setIfDefined(options, "pageSizes", props.pageSizes);
  setIfDefined(options, "paginationAutoPageSize", props.paginationAutoPageSize);
  setIfDefined(options, "serverSideBlockSize", props.serverSideBlockSize);
  setIfDefined(options, "serverSideMaxBlocks", props.serverSideMaxBlocks);
  setIfDefined(options, "rowModelType", props.rowModelType);
  setIfDefined(options, "getGroupChildCount", props.getGroupChildCount);
  setIfDefined(options, "groupChildCount", props.groupChildCount);
  setIfDefined(options, "groupTotalRow", props.groupTotalRow);
  setIfDefined(options, "grandTotalRow", props.grandTotalRow);
  setIfDefined(options, "groupTotalRowLabel", props.groupTotalRowLabel);
  setIfDefined(options, "pivotRowTotals", props.pivotRowTotals);
  setIfDefined(options, "paginationUnknownTotalTooltip", props.paginationUnknownTotalTooltip);
  setIfDefined(options, "undoLimit", props.undoLimit);
  setIfDefined(options, "editTrigger", props.editTrigger);
  setIfDefined(options, "readOnlyEdit", props.readOnlyEdit);
  setIfDefined(options, "initialSort", props.initialSort);
  setIfDefined(options, "initialFilterModel", props.initialFilterModel);
  setIfDefined(options, "showSortPriority", props.showSortPriority);
  setIfDefined(options, "pinnedRowsEditable", props.pinnedRowsEditable);
  setIfDefined(options, "rowPinningMenu", props.rowPinningMenu);
  setIfDefined(options, "rowInsertionMenu", props.rowInsertionMenu);
  setIfDefined(options, "suppressKeyboardEdit", props.suppressKeyboardEdit);
  setIfDefined(options, "suppressTypeToEdit", props.suppressTypeToEdit);
  setIfDefined(options, "moveAfterEdit", props.moveAfterEdit);
  setIfDefined(options, "commitOnBlur", props.commitOnBlur);
  setIfDefined(options, "reevaluateOnEdit", props.reevaluateOnEdit);
  setIfDefined(options, "groupDisplayType", props.groupDisplayType);
  setIfDefined(options, "groupDefaultExpanded", props.groupDefaultExpanded);
  setIfDefined(options, "groupSortMode", props.groupSortMode);
  setIfDefined(options, "treeData", props.treeData);
  setIfDefined(options, "groupRowsSelectable", props.groupRowsSelectable);
  setIfDefined(options, "groupSelectsChildren", props.groupSelectsChildren);
  setIfDefined(options, "aggFuncs", props.aggFuncs);
  setIfDefined(options, "isRowSelectable", props.isRowSelectable);
  setIfDefined(options, "isRowPinned", props.isRowPinned);
  setIfDefined(options, "groupRowsSticky", props.groupRowsSticky);
  setIfDefined(options, "isFullWidthRow", props.isFullWidthRow);
  setIfDefined(options, "tooltip", props.tooltip);
  setIfDefined(options, "quickFilter", props.quickFilter);
  setIfDefined(options, "columnPanel", props.columnPanel);
  setIfDefined(options, "toolbar", props.toolbar);
  setIfDefined(options, "statusBar", props.statusBar);
  setIfDefined(options, "savedViews", props.savedViews);
  setIfDefined(options, "sheets", props.sheets);
  setIfDefined(options, "loadingMessage", props.loadingMessage);
  setIfDefined(options, "noRowsMessage", props.noRowsMessage);
  setIfDefined(options, "pivotNoValuesMessage", props.pivotNoValuesMessage);
  setIfDefined(options, "pivotEmptyMessage", props.pivotEmptyMessage);
  setIfDefined(options, "defaultFormatterOptions", props.defaultFormatterOptions);
  setIfDefined(options, "localeText", props.localeText);
  setIfDefined(options, "getLocaleText", props.getLocaleText);
  setIfDefined(options, "filterDebounceMs", props.filterDebounceMs);
  setIfDefined(options, "cellFlashDuration", props.cellFlashDuration);
  setIfDefined(options, "cellFadeDuration", props.cellFadeDuration);
  setIfDefined(options, "icons", props.icons);
  setIfDefined(options, "theme", props.theme);

  if (props.fullWidthCellRenderer != null) {
    options.fullWidthCellRenderer = adaptCellRenderer(props.fullWidthCellRenderer);
  }
  if (props.defaultColDef != null) options.defaultColDef = adaptReactDefaultColDef(props.defaultColDef);
  // The partial defs the grid layers over its synthesized columns carry component fields too.
  if (props.groupColumnDef != null) {
    options.groupColumnDef = adaptReactPartialColumnDef(props.groupColumnDef);
  }
  if (props.pivotResultColumnDef != null) {
    options.pivotResultColumnDef = adaptReactPartialColumnDef(props.pivotResultColumnDef);
  }

  // Forward only the boolean intent to core: false disables the menu (native menu shows); everything
  // else (true / omitted / a function) leaves core at its "show menu" default and lets the React
  // body-menu adapter apply the function arm (so React-node slots are handled). This avoids running
  // a user callback twice (once in core, once in the adapter).
  if (props.bodyContextMenu === false) options.bodyContextMenu = false;

  // Unlike bodyContextMenu, the multi-column getter runs in core (before the column-menu adapter,
  // which then normalizes any React-node slots it returned), so it is forwarded as-is.
  if (props.multiColumnMenu != null) {
    options.multiColumnMenu = props.multiColumnMenu as GridOptions["multiColumnMenu"];
  }

  if (props.rowModelType === "serverSide") {
    setIfDefined(options, "serverSideDataSource", props.serverSideDataSource);
    setIfDefined(options, "serverSideAggregationSource", props.serverSideAggregationSource);
  }

  setIfDefined(options, "suppressStyleInjection", props.suppressStyleInjection);
  setIfDefined(options, "styleNonce", props.styleNonce);

  return options;
}
