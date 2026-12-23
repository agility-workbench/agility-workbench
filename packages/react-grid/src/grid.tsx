import React, { useLayoutEffect, useRef } from "react";
import { GridProps } from "./interface";
import { createGrid } from "@agility-workbench/grid";
import { getGridOptions } from "./factory";
import { bridgeToolbarItems } from "./toolbarBridge";
import type { IGridAPI } from "@agility-workbench/grid";
import { ReactBodyMenuAdapter } from "./BodyMenuAdapter";
import { ReactMenuAdapter } from "./MenuAdapter";
import { adaptReactColumnDefs } from "./cellRenderer";
import { adaptReactGetRowPresentation } from "./cellRenderer";
import {
  type CreationSnapshot,
  isDevelopment,
  snapshotCreationOnlyProps,
  warnOnCreationOnlyChanges,
} from "./creationOnlyProps";

type GridInstance = {
  api: IGridAPI;
  destroyed: boolean;
  /** The server-side data source createGrid was handed (identity only), so the data-source effect
   * can tell a changed prop from the one the grid already bootstrapped from. */
  appliedServerSideDataSource: unknown;
  /** Development only: the creation-only props this instance was created with, and the props
   * already warned about (each warns once per instance). */
  creationOnly: { snapshot: CreationSnapshot; warned: Set<string> } | null;
};

function assignRef<T>(ref: React.ForwardedRef<T> | undefined, value: T | null): void {
  if (!ref) return;
  if (typeof ref === "function") {
    ref(value);
    return;
  }
  ref.current = value;
}

function destroyInstance(instance: GridInstance): void {
  if (instance.destroyed) return;
  instance.destroyed = true;

  // createGrid's api.destroy() performs the whole guarded teardown (detach → renderer.destroy →
  // core.destroy → api cleanup) in that order, exactly once. The flag above keeps this wrapper
  // idempotent too, since React can run the cleanup twice.
  try {
    instance.api.destroy();
  } catch { }
}

/**
 * The `<Grid>` component's call signature. `React.forwardRef` drops type parameters, so the
 * component is re-typed with this generic signature: `<Grid<Trade> columnDefs={…} />` types the
 * row as `Trade`, and the `ref` / `apiRef` handle as `IGridAPI<Trade>`. Without a type argument
 * the row type comes from typed `columnDefs`, else it is `any`, as before.
 */
export type GridComponent = (<TData = any>(
  props: GridProps<TData> & React.RefAttributes<IGridAPI<TData> | null>,
) => React.ReactElement | null) & { displayName?: string };

export const Grid = React.forwardRef<IGridAPI | null, GridProps>(
  function Grid(props, forwardedRef) {
    const hostRef = useRef<HTMLDivElement | null>(null);
    const instanceRef = useRef<GridInstance | null>(null);
    const onGridReadyRef = useRef(props.onGridReady);
    const getColumnMenuItemsRef = useRef(props.getColumnMenuItems);
    const bodyContextMenuRef = useRef(props.bodyContextMenu);
    const multiColumnMenuRef = useRef(props.multiColumnMenu);
    const onCellClickedRef = useRef(props.onCellClicked);
    const onRowClickedRef = useRef(props.onRowClicked);
    const onCellDoubleClickedRef = useRef(props.onCellDoubleClicked);
    const onRowDoubleClickedRef = useRef(props.onRowDoubleClicked);
    const onCellValueChangedRef = useRef(props.onCellValueChanged);
    const onSelectionChangedRef = useRef(props.onSelectionChanged);
    const onSortChangedRef = useRef(props.onSortChanged);
    const onColumnsChangedRef = useRef(props.onColumnsChanged);
    const onPaginationChangedRef = useRef(props.onPaginationChanged);
    const onErrorRef = useRef(props.onError);
    const onFilterChangedRef = useRef(props.onFilterChanged);
    const onQuickFilterFindChangedRef = useRef(props.onQuickFilterFindChanged);
    const onHistoryChangedRef = useRef(props.onHistoryChanged);
    const onColumnWidthsChangedRef = useRef(props.onColumnWidthsChanged);
    const onEditingChangedRef = useRef(props.onEditingChanged);
    const onFocusChangedRef = useRef(props.onFocusChanged);
    const onHeaderFocusChangedRef = useRef(props.onHeaderFocusChanged);
    const onRowsChangedRef = useRef(props.onRowsChanged);
    const onPivotChangedRef = useRef(props.onPivotChanged);
    const onPivotColumnLimitReachedRef = useRef(props.onPivotColumnLimitReached);
    const onModelUpdatedRef = useRef(props.onModelUpdated);
    const onViewportChangedRef = useRef(props.onViewportChanged);
    const onCellsChangedRef = useRef(props.onCellsChanged);
    const onAggregateChangedRef = useRef(props.onAggregateChanged);
    const onOverlayShowRef = useRef(props.onOverlayShow);
    const onTooltipShowRef = useRef(props.onTooltipShow);
    const onTooltipHideRef = useRef(props.onTooltipHide);
    const onActionFrameChangedRef = useRef(props.onActionFrameChanged);
    const onKeyboardNavigationModeChangedRef = useRef(props.onKeyboardNavigationModeChanged);
    const onRowGroupOpenedRef = useRef(props.onRowGroupOpened);
    const onColumnGroupOpenedRef = useRef(props.onColumnGroupOpened);
    const onFirstDataRenderedRef = useRef(props.onFirstDataRendered);
    const onRowDataUpdatedRef = useRef(props.onRowDataUpdated);
    const onBodyScrollRef = useRef(props.onBodyScroll);
    const onRowDragStartRef = useRef(props.onRowDragStart);
    const onRowDragMoveRef = useRef(props.onRowDragMove);
    const onRowDragEndRef = useRef(props.onRowDragEnd);
    const onRowDragCancelRef = useRef(props.onRowDragCancel);
    const onBeforeCellCommitRef = useRef(props.onBeforeCellCommit);
    const toolbarPropRef = useRef(props.toolbar);
    const isExternalFilterPresentRef = useRef(props.isExternalFilterPresent);
    const doesExternalFilterPassRef = useRef(props.doesExternalFilterPass);
    const fillOperationRef = useRef(props.fillOperation);
    const tabToNextCellRef = useRef(props.tabToNextCell);
    const navigateToNextCellRef = useRef(props.navigateToNextCell);

    onGridReadyRef.current = props.onGridReady;
    getColumnMenuItemsRef.current = props.getColumnMenuItems;
    bodyContextMenuRef.current = props.bodyContextMenu;
    multiColumnMenuRef.current = props.multiColumnMenu;
    onCellClickedRef.current = props.onCellClicked;
    onRowClickedRef.current = props.onRowClicked;
    onCellDoubleClickedRef.current = props.onCellDoubleClicked;
    onRowDoubleClickedRef.current = props.onRowDoubleClicked;
    onCellValueChangedRef.current = props.onCellValueChanged;
    onSelectionChangedRef.current = props.onSelectionChanged;
    onSortChangedRef.current = props.onSortChanged;
    onColumnsChangedRef.current = props.onColumnsChanged;
    onPaginationChangedRef.current = props.onPaginationChanged;
    onErrorRef.current = props.onError;
    onFilterChangedRef.current = props.onFilterChanged;
    onQuickFilterFindChangedRef.current = props.onQuickFilterFindChanged;
    onHistoryChangedRef.current = props.onHistoryChanged;
    onColumnWidthsChangedRef.current = props.onColumnWidthsChanged;
    onEditingChangedRef.current = props.onEditingChanged;
    onFocusChangedRef.current = props.onFocusChanged;
    onHeaderFocusChangedRef.current = props.onHeaderFocusChanged;
    onRowsChangedRef.current = props.onRowsChanged;
    onPivotChangedRef.current = props.onPivotChanged;
    onPivotColumnLimitReachedRef.current = props.onPivotColumnLimitReached;
    onModelUpdatedRef.current = props.onModelUpdated;
    onViewportChangedRef.current = props.onViewportChanged;
    onCellsChangedRef.current = props.onCellsChanged;
    onAggregateChangedRef.current = props.onAggregateChanged;
    onOverlayShowRef.current = props.onOverlayShow;
    onTooltipShowRef.current = props.onTooltipShow;
    onTooltipHideRef.current = props.onTooltipHide;
    onActionFrameChangedRef.current = props.onActionFrameChanged;
    onKeyboardNavigationModeChangedRef.current = props.onKeyboardNavigationModeChanged;
    onRowGroupOpenedRef.current = props.onRowGroupOpened;
    onColumnGroupOpenedRef.current = props.onColumnGroupOpened;
    onFirstDataRenderedRef.current = props.onFirstDataRendered;
    onRowDataUpdatedRef.current = props.onRowDataUpdated;
    onBodyScrollRef.current = props.onBodyScroll;
    onRowDragStartRef.current = props.onRowDragStart;
    onRowDragMoveRef.current = props.onRowDragMove;
    onRowDragEndRef.current = props.onRowDragEnd;
    onRowDragCancelRef.current = props.onRowDragCancel;
    onBeforeCellCommitRef.current = props.onBeforeCellCommit;
    toolbarPropRef.current = props.toolbar;
    isExternalFilterPresentRef.current = props.isExternalFilterPresent;
    doesExternalFilterPassRef.current = props.doesExternalFilterPass;
    fillOperationRef.current = props.fillOperation;
    tabToNextCellRef.current = props.tabToNextCell;
    navigateToNextCellRef.current = props.navigateToNextCell;

    // Create, attach, announce, and destroy the lifecycle-sensitive grid resources
    // from the layout effect so React render stays pure and StrictMode can replay it safely.
    useLayoutEffect(() => {
      const host = hostRef.current;
      if (!host) return;

      const options = getGridOptions(props);
      if (props.toolbar) options.toolbar = bridgeToolbarItems(props.toolbar, () => toolbarPropRef.current);
      // Stable bridges keep the core subscriptions intact while always invoking the latest React
      // callback supplied by the parent.
      options.onCellClicked = (ev) => onCellClickedRef.current?.(ev);
      options.onRowClicked = (ev) => onRowClickedRef.current?.(ev);
      options.onCellDoubleClicked = (ev) => onCellDoubleClickedRef.current?.(ev);
      options.onRowDoubleClicked = (ev) => onRowDoubleClickedRef.current?.(ev);
      options.onCellValueChanged = (ev) => onCellValueChangedRef.current?.(ev);
      options.onSelectionChanged = (ev) => onSelectionChangedRef.current?.(ev);
      options.onSortChanged = (ev) => onSortChangedRef.current?.(ev);
      options.onColumnsChanged = (ev) => onColumnsChangedRef.current?.(ev);
      options.onPaginationChanged = (ev) => onPaginationChangedRef.current?.(ev);
      options.onError = (ev) => onErrorRef.current?.(ev);
      options.onFilterChanged = (ev) => onFilterChangedRef.current?.(ev);
      options.onQuickFilterFindChanged = (ev) => onQuickFilterFindChangedRef.current?.(ev);
      options.onHistoryChanged = (ev) => onHistoryChangedRef.current?.(ev);
      options.onColumnWidthsChanged = (ev) => onColumnWidthsChangedRef.current?.(ev);
      options.onEditingChanged = (ev) => onEditingChangedRef.current?.(ev);
      options.onFocusChanged = (ev) => onFocusChangedRef.current?.(ev);
      options.onHeaderFocusChanged = (ev) => onHeaderFocusChangedRef.current?.(ev);
      options.onRowsChanged = (ev) => onRowsChangedRef.current?.(ev);
      options.onPivotChanged = (ev) => onPivotChangedRef.current?.(ev);
      options.onPivotColumnLimitReached = (ev) => onPivotColumnLimitReachedRef.current?.(ev);
      options.onModelUpdated = (ev) => onModelUpdatedRef.current?.(ev);
      options.onViewportChanged = (ev) => onViewportChangedRef.current?.(ev);
      options.onCellsChanged = (ev) => onCellsChangedRef.current?.(ev);
      options.onAggregateChanged = (ev) => onAggregateChangedRef.current?.(ev);
      options.onOverlayShow = (ev) => onOverlayShowRef.current?.(ev);
      options.onTooltipShow = (ev) => onTooltipShowRef.current?.(ev);
      options.onTooltipHide = (ev) => onTooltipHideRef.current?.(ev);
      options.onActionFrameChanged = (ev) => onActionFrameChangedRef.current?.(ev);
      options.onKeyboardNavigationModeChanged = (ev) => onKeyboardNavigationModeChangedRef.current?.(ev);
      options.onRowGroupOpened = (ev) => onRowGroupOpenedRef.current?.(ev);
      options.onColumnGroupOpened = (ev) => onColumnGroupOpenedRef.current?.(ev);
      options.onFirstDataRendered = (ev) => onFirstDataRenderedRef.current?.(ev);
      options.onRowDataUpdated = (ev) => onRowDataUpdatedRef.current?.(ev);
      options.onBodyScroll = (ev) => onBodyScrollRef.current?.(ev);
      options.onRowDragStart = (ev) => onRowDragStartRef.current?.(ev);
      options.onRowDragMove = (ev) => onRowDragMoveRef.current?.(ev);
      options.onRowDragEnd = (ev) => onRowDragEndRef.current?.(ev);
      options.onRowDragCancel = (ev) => onRowDragCancelRef.current?.(ev);
      // Value-returning hook: an absent callback returns undefined, which core reads as "accept".
      options.onBeforeCellCommit = (params) => onBeforeCellCommitRef.current?.(params);
      // External filter: an absent predicate pair reads as "not present"; the latest props decide
      // each pass, and `api.refreshExternalFilter()` asks for one.
      options.isExternalFilterPresent = () =>
        !!isExternalFilterPresentRef.current?.() && doesExternalFilterPassRef.current != null;
      options.doesExternalFilterPass = (node) => doesExternalFilterPassRef.current?.(node) ?? true;
      // Same shape: an absent callback returns undefined, which the fill reads as "the grid's value".
      options.fillOperation = (params) => fillOperationRef.current?.(params);
      // Absent callbacks return undefined, which core reads as "the default".
      options.tabToNextCell = (params) => tabToNextCellRef.current?.(params);
      options.navigateToNextCell = (params) => navigateToNextCellRef.current?.(params);
      // `false` at mount is core's hard veto (no adapter runs) and stays as forwarded. Otherwise a
      // stable bridge reads the latest prop: a function customizes, omitted keeps the built-ins, and
      // a later `false` yields no items.
      if (props.multiColumnMenu !== false) {
        options.multiColumnMenu = (params) => {
          const opt = multiColumnMenuRef.current;
          if (opt === false) return [];
          if (typeof opt !== "function") return params.items;
          return opt(params as Parameters<typeof opt>[0]) as typeof params.items;
        };
      }

      // columnDefs / rowData are deliberately NOT passed to createGrid: the two mount effects below
      // apply them in this same commit (init → columnDefs → rowData, the order createGrid itself
      // uses), so mount and update share one code path.
      const api = createGrid(host, {
        ...options,
        menuAdapter: new ReactMenuAdapter({
          getColumnMenuItems: (params) => getColumnMenuItemsRef.current?.(params) ?? params.items,
        }),
        bodyMenuAdapter: new ReactBodyMenuAdapter({
          // Only the function arm customizes items here; boolean modes (default / native-menu) are
          // handled via core options forwarded by getGridOptions. Read the ref so the callback stays
          // reactive to prop changes without recreating the grid instance.
          getBodyMenuItems: (params) => {
            const opt = bodyContextMenuRef.current;
            return typeof opt === "function" ? opt(params) : params.items;
          },
        }),
      });
      const instance: GridInstance = {
        api,
        destroyed: false,
        appliedServerSideDataSource: options.serverSideDataSource,
        creationOnly: isDevelopment()
          ? { snapshot: snapshotCreationOnlyProps(props), warned: new Set() }
          : null,
      };
      instanceRef.current = instance;

      assignRef(forwardedRef, api);
      assignRef(props.apiRef, api);
      // onGridReady is NOT announced here — see the announce effect below the columnDefs / rowData
      // effects. The refs are assigned now, so imperative access is available as early as ever.

      return () => {
        if (instanceRef.current === instance) {
          instanceRef.current = null;
        }

        assignRef(forwardedRef, null);
        assignRef(props.apiRef, null);
        destroyInstance(instance);
      };
      // Only recreate the instance for true mount/unmount lifecycle changes.
      // Ordinary prop changes are synchronized by the effects below.
      // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);

    useLayoutEffect(() => {
      const api = instanceRef.current?.api ?? null;
      assignRef(forwardedRef, api);
      assignRef(props.apiRef, api);

      return () => {
        assignRef(forwardedRef, null);
        assignRef(props.apiRef, null);
      };
    }, [forwardedRef, props.apiRef]);

    // Forward data / columnDefs to core on change (NOT on scroll).
    useLayoutEffect(() => {
      const api = instanceRef.current?.api;
      if (!api) return;
      // Presence-based: an undefined prop still carries the key, releasing caller ownership of the
      // schema exactly as setColumnDefsFromProps(undefined) did.
      api.updateGridOptions({ columnDefs: adaptReactColumnDefs(props.columnDefs) });

      // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [props.columnDefs]);

    useLayoutEffect(() => {
      const api = instanceRef.current?.api;
      if (!api) return;
      if (props.rowModelType === "serverSide") return;
      api.setRowData(props.rowData ?? props.data ?? []);

      // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [props.data, props.rowData, props.rowModelType]);

    // Announce the grid only once its schema and rows are in — declared AFTER the columnDefs and
    // rowData effects, which run first because layout effects of one commit run in declaration
    // order. Announcing from the creation effect made `onGridReady` fire against a grid with no
    // columns, so every colId-addressed call in it (row groups, aggregates, pivot columns, sorts,
    // column state) resolved to nothing and was silently dropped. Still the same commit, still
    // synchronous, still before paint — and still ahead of the option-sync effects below, so
    // prop-driven options keep winning over imperative mount-time calls.
    const announcedRef = useRef<GridInstance | null>(null);
    useLayoutEffect(() => {
      const instance = instanceRef.current;
      // Identity, not a boolean: StrictMode replays mount with a NEW instance, which must be
      // announced too, while a re-run against an already-announced instance must not fire twice.
      if (!instance || announcedRef.current === instance) return;
      announcedRef.current = instance;
      onGridReadyRef.current?.(instance.api);

      return () => {
        announcedRef.current = null;
      };
      // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);

    // Creation-only props are read once, by createGrid above; a later change to one is ignored. In
    // development, say so (once per prop) instead of letting the change vanish silently. Runs after
    // every render: the comparison is against the creation snapshot, not the previous render.
    useLayoutEffect(() => {
      const creationOnly = instanceRef.current?.creationOnly;
      if (!creationOnly) return;
      warnOnCreationOnlyChanges(props, creationOnly.snapshot, creationOnly.warned);
    });

    // groupDisplayType changes the synthesized grouping columns and whether group nodes render as
    // full-width rows. Reconcile it explicitly so declarative prop changes do not require a key/remount.
    useLayoutEffect(() => {
      instanceRef.current?.api.updateGridOptions({ groupDisplayType: props.groupDisplayType });
    }, [props.groupDisplayType]);

    useLayoutEffect(() => {
      instanceRef.current?.api.updateGridOptions({ groupSortMode: props.groupSortMode });
    }, [props.groupSortMode]);

    useLayoutEffect(() => {
      instanceRef.current?.api.updateGridOptions({ groupRowsSelectable: props.groupRowsSelectable });
    }, [props.groupRowsSelectable]);

    useLayoutEffect(() => {
      instanceRef.current?.api.updateGridOptions({ groupChildCount: props.groupChildCount });
    }, [props.groupChildCount]);

    // Both footer options are restated together: the core rebuilds the group tree once.
    useLayoutEffect(() => {
      instanceRef.current?.api.updateGridOptions({
        groupTotalRow: props.groupTotalRow,
        grandTotalRow: props.grandTotalRow,
      });
    }, [props.groupTotalRow, props.grandTotalRow]);

    useLayoutEffect(() => {
      instanceRef.current?.api.updateGridOptions({ groupTotalRowLabel: props.groupTotalRowLabel });
    }, [props.groupTotalRowLabel]);

    useLayoutEffect(() => {
      instanceRef.current?.api.updateGridOptions({ pivotRowTotals: props.pivotRowTotals });
    }, [props.pivotRowTotals]);

    // Header heights resolve against each other (an unset level height follows headerHeight), so
    // all three are restated together; an undefined prop falls back. Unchanged heights are a no-op.
    useLayoutEffect(() => {
      instanceRef.current?.api.updateGridOptions({
        headerHeight: props.headerHeight,
        leafHeaderHeight: props.leafHeaderHeight,
        parentHeaderHeight: props.parentHeaderHeight,
      });
    }, [props.headerHeight, props.leafHeaderHeight, props.parentHeaderHeight]);

    useLayoutEffect(() => {
      instanceRef.current?.api.updateGridOptions({ pivotColumnMoveMode: props.pivotColumnMoveMode });
    }, [props.pivotColumnMoveMode]);

    // pivotMode / pivotColumns are live props, but they are NOT updateGridOptions keys: core seeds
    // them once from the creation options (when the columnDefs land) and owns them as model state
    // afterwards, so later prop changes go through the API setters. Creation already applied the
    // initial value, so — like rowSelection below — these reconcile only subsequent changes; that
    // also keeps them from overwriting roles an app assigned in onGridReady.
    const pivotModeMountedRef = useRef(false);
    useLayoutEffect(() => {
      if (!pivotModeMountedRef.current) {
        pivotModeMountedRef.current = true;
        return;
      }
      if (props.pivotMode == null) return;
      instanceRef.current?.api.setPivotMode(props.pivotMode);
    }, [props.pivotMode]);

    const pivotColumnsKey = JSON.stringify(props.pivotColumns ?? null);
    const pivotColumnsMountedRef = useRef(false);
    useLayoutEffect(() => {
      if (!pivotColumnsMountedRef.current) {
        pivotColumnsMountedRef.current = true;
        return;
      }
      if (props.pivotColumns == null) return;
      instanceRef.current?.api.setPivotColumns(props.pivotColumns);
      // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [pivotColumnsKey]);

    useLayoutEffect(() => {
      instanceRef.current?.api.updateGridOptions({ isRowSelectable: props.isRowSelectable });
    }, [props.isRowSelectable]);

    useLayoutEffect(() => {
      instanceRef.current?.api.updateGridOptions({ getRowHeight: props.getRowHeight });
    }, [props.getRowHeight]);

    const rowSelectionKey = JSON.stringify(props.rowSelection ?? null);
    const rowSelectionMountedRef = useRef(false);
    useLayoutEffect(() => {
      // Creation already applied the initial value; reconcile only subsequent content changes.
      if (!rowSelectionMountedRef.current) {
        rowSelectionMountedRef.current = true;
        return;
      }
      instanceRef.current?.api.updateGridOptions({ rowSelection: props.rowSelection });
      // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [rowSelectionKey]);

    useLayoutEffect(() => {
      // Both keys are always supplied so each restates its current value rather than being read
      // back off the core (the API's presence-based contract).
      instanceRef.current?.api.setTreeDataKeyboardNavigationOptions({
        keyboardNavigationMode: props.treeData?.keyboardNavigationMode,
        enableKeyboardNavigationModeSwitch: props.treeData?.enableKeyboardNavigationModeSwitch ?? false,
      });
    }, [
      props.treeData?.keyboardNavigationMode,
      props.treeData?.enableKeyboardNavigationModeSwitch,
    ]);

    useLayoutEffect(() => {
      instanceRef.current?.api.updateGridOptions({
        pinnedTopRowData: props.pinnedTopRowData,
        pinnedBottomRowData: props.pinnedBottomRowData,
        isRowPinned: props.isRowPinned,
        groupRowsSticky: props.groupRowsSticky,
      });
    }, [
      props.pinnedTopRowData,
      props.pinnedBottomRowData,
      props.isRowPinned,
      props.groupRowsSticky,
    ]);

    useLayoutEffect(() => {
      instanceRef.current?.api.updateGridOptions({
        rowHover: props.rowHover ?? true,
        columnHover: props.columnHover ?? false,
        zebraRows: props.zebraRows ?? false,
        getRowClass: props.getRowClass,
        getRowStyle: props.getRowStyle,
        getRowPresentation: adaptReactGetRowPresentation(props.getRowPresentation),
        ariaLabel: props.ariaLabel,
        ariaLabelledBy: props.ariaLabelledBy,
        highlightActiveCell: props.highlightActiveCell ?? false,
        cellSelection: props.cellSelection ?? true,
        rangeSelection: props.rangeSelection ?? true,
        fillHandle: props.fillHandle ?? true,
        floatingFilter: props.floatingFilter ?? false,
        columnSelection: props.columnSelection ?? true,
        headerKeyboardNavigation: props.headerKeyboardNavigation ?? true,
        showColumnButtonsOnHover: props.showColumnButtonsOnHover ?? false,
        // Function-valued customization is resolved through bodyContextMenuRef by the adapter.
        // Core only owns whether the browser-native mode disables the grid menu entirely.
        bodyContextMenu: props.bodyContextMenu === false ? false : true,
        editTrigger: props.editTrigger ?? "doubleClick",
        readOnlyEdit: props.readOnlyEdit ?? false,
        pinnedRowsEditable: props.pinnedRowsEditable ?? false,
        rowPinningMenu: props.rowPinningMenu ?? false,
        rowInsertionMenu: props.rowInsertionMenu,
        suppressKeyboardEdit: props.suppressKeyboardEdit ?? false,
        suppressTypeToEdit: props.suppressTypeToEdit ?? false,
        moveAfterEdit: props.moveAfterEdit ?? true,
        commitOnBlur: props.commitOnBlur ?? true,
        asyncTransactionWaitMs: props.asyncTransactionWaitMs ?? 16,
        loadingMessage: props.loadingMessage,
        noRowsMessage: props.noRowsMessage,
        rowDragManaged: props.rowDragManaged ?? false,
        rowDragMultiRow: props.rowDragMultiRow ?? false,
        isRowDraggable: props.isRowDraggable,
        autosizeColumnsOnDataChange: props.autosizeColumnsOnDataChange,
        domLayout: props.domLayout,
      });
    }, [
      props.rowHover,
      props.columnHover,
      props.zebraRows,
      props.getRowClass,
      props.getRowStyle,
      props.getRowPresentation,
      props.ariaLabel,
      props.ariaLabelledBy,
      props.highlightActiveCell,
      props.cellSelection,
      props.rangeSelection,
      props.fillHandle,
      props.floatingFilter,
      props.columnSelection,
      props.headerKeyboardNavigation,
      props.showColumnButtonsOnHover,
      props.bodyContextMenu,
      props.editTrigger,
      props.readOnlyEdit,
      props.pinnedRowsEditable,
      props.rowPinningMenu,
      props.rowInsertionMenu,
      props.suppressKeyboardEdit,
      props.suppressTypeToEdit,
      props.moveAfterEdit,
      props.commitOnBlur,
      props.asyncTransactionWaitMs,
      props.loadingMessage,
      props.noRowsMessage,
      props.rowDragManaged,
      props.rowDragMultiRow,
      props.isRowDraggable,
      props.autosizeColumnsOnDataChange,
      props.domLayout,
    ]);

    useLayoutEffect(() => {
      const instance = instanceRef.current;
      if (!instance || props.rowModelType !== "serverSide") return;
      if (!props.serverSideDataSource) return;
      // createGrid already asked the server for the first block with the creation-time source;
      // re-applying the same object would purge the store and fetch it again. Only a changed prop
      // goes through updateGridOptions (which refetches, as a new source must).
      if (props.serverSideDataSource === instance.appliedServerSideDataSource) return;
      instance.appliedServerSideDataSource = props.serverSideDataSource;
      instance.api.updateGridOptions({ serverSideDataSource: props.serverSideDataSource });

      // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [props.rowModelType, props.serverSideDataSource]);

    useLayoutEffect(() => {
      const instance = instanceRef.current;
      if (!instance || props.rowModelType !== "serverSide") return;
      if (!props.serverSideAggregationSource) return;
      instance.api.updateGridOptions({ serverSideAggregationSource: props.serverSideAggregationSource });

      // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [props.rowModelType, props.serverSideAggregationSource]);

    useLayoutEffect(() => {
      const api = instanceRef.current?.api;
      if (!api) return;

      api.dispatch({ type: "overlayShow", overlayType: props.loading ? "loading" : "none" });

      // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [props.loading]);

    useLayoutEffect(() => {
      instanceRef.current?.api.updateGridOptions({ pagination: props.pagination });
    }, [props.pagination]);

    const paginationControlsKey = JSON.stringify(props.paginationControls ?? null);
    const paginationControlsMountedRef = useRef(false);
    useLayoutEffect(() => {
      if (!paginationControlsMountedRef.current) {
        paginationControlsMountedRef.current = true;
        return;
      }
      instanceRef.current?.api.updateGridOptions({ paginationControls: props.paginationControls });
      // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [paginationControlsKey]);

    // Page sizes reconcile live; createGrid already applied the creation values, so the first run
    // is skipped (re-applying the creation pageSize would also undo a size the user picked in the
    // footer). An inline `pageSizes` array compares by contents.
    const pageSizeMountedRef = useRef(false);
    useLayoutEffect(() => {
      if (!pageSizeMountedRef.current) {
        pageSizeMountedRef.current = true;
        return;
      }
      instanceRef.current?.api.updateGridOptions({ pageSize: props.pageSize });
    }, [props.pageSize]);

    const pageSizesKey = JSON.stringify(props.pageSizes ?? null);
    const pageSizesMountedRef = useRef(false);
    useLayoutEffect(() => {
      if (!pageSizesMountedRef.current) {
        pageSizesMountedRef.current = true;
        return;
      }
      instanceRef.current?.api.updateGridOptions({ pageSizes: props.pageSizes });
      // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [pageSizesKey]);

    const autoPageSizeMountedRef = useRef(false);
    useLayoutEffect(() => {
      if (!autoPageSizeMountedRef.current) {
        autoPageSizeMountedRef.current = true;
        return;
      }
      instanceRef.current?.api.updateGridOptions({ paginationAutoPageSize: props.paginationAutoPageSize ?? false });
    }, [props.paginationAutoPageSize]);

    // Reconfigure the quick filter live (anchor, clearOnClose, mode, popover controls, enable/disable)
    // without remounting the grid. Serialized so an inline-object `quickFilter` prop doesn't rebuild
    // the widget on every render — only when the config's contents actually change.
    const quickFilterKey = JSON.stringify(props.quickFilter ?? null);
    const quickFilterMountedRef = useRef(false);
    useLayoutEffect(() => {
      // Skip the mount run: the widget is already built with these options by the create effect.
      // Only a genuine post-mount change should trigger a rebuild.
      if (!quickFilterMountedRef.current) {
        quickFilterMountedRef.current = true;
        return;
      }
      instanceRef.current?.api.updateGridOptions({ quickFilter: props.quickFilter });
      // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [quickFilterKey]);

    // Reconfigure tooltips live (mode, interactivity, delays, enable/disable) without remounting.
    // Serialized so an inline-object `tooltip` prop doesn't reconfigure on every render — only when
    // the config's contents actually change. Skip the mount run (create effect already applied it).
    const tooltipKey = JSON.stringify(props.tooltip ?? null);
    const tooltipMountedRef = useRef(false);
    useLayoutEffect(() => {
      if (!tooltipMountedRef.current) {
        tooltipMountedRef.current = true;
        return;
      }
      instanceRef.current?.api.updateGridOptions({ tooltip: props.tooltip });
      // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [tooltipKey]);

    // The docked column panel can be enabled/disabled or resized without recreating the grid.
    const columnPanelKey = JSON.stringify(props.columnPanel ?? null);
    const columnPanelMountedRef = useRef(false);
    useLayoutEffect(() => {
      if (!columnPanelMountedRef.current) {
        columnPanelMountedRef.current = true;
        return;
      }
      instanceRef.current?.api.updateGridOptions({ columnPanel: props.columnPanel });
      // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [columnPanelKey]);

    // Toolbar sections are independently opt-in and reconcile in place. An empty/omitted config
    // removes the toolbar unless another feature (currently the Columns trigger) is hosted there.
    const toolbarKey = JSON.stringify(props.toolbar ?? null);
    const toolbarMountedRef = useRef(false);
    useLayoutEffect(() => {
      if (!toolbarMountedRef.current) {
        toolbarMountedRef.current = true;
        return;
      }
      instanceRef.current?.api.updateGridOptions({
        toolbar: bridgeToolbarItems(props.toolbar, () => toolbarPropRef.current),
      });
      // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [toolbarKey]);

    // The status bar holds data only (no callbacks), so its JSON is its identity.
    const statusBarKey = JSON.stringify(props.statusBar ?? null);
    const statusBarMountedRef = useRef(false);
    useLayoutEffect(() => {
      if (!statusBarMountedRef.current) {
        statusBarMountedRef.current = true;
        return;
      }
      instanceRef.current?.api.updateGridOptions({ statusBar: props.statusBar });
      // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [statusBarKey]);

    // Saved views are application-owned. Reconcile a new list/callback object in place so a
    // persistence update immediately refreshes the Views menu without remounting the grid.
    useLayoutEffect(() => {
      instanceRef.current?.api.updateGridOptions({ savedViews: props.savedViews });
    }, [props.savedViews]);

    // Sheet tabs are application-owned the same way: a new list/callback object re-syncs the tab
    // strip in place (no view state is applied by a sync — see SheetsOptions).
    useLayoutEffect(() => {
      instanceRef.current?.api.updateGridOptions({ sheets: props.sheets });
    }, [props.sheets]);

    // Theme vars and icons are reconciled together: props.icons override any icons
    // carried by props.theme, so recompute the merged set whenever either changes. The merge is
    // done here (not left to the API's theme/icon resolution) because that resolution reads
    // creation-time icons off the core's options, not the current prop.
    useLayoutEffect(() => {
      instanceRef.current?.api.updateGridOptions({
        theme: props.theme,
        icons: { ...props.theme?.getIcons(), ...props.icons },
      });
    }, [props.theme, props.icons]);

    return (
      <div
        ref={hostRef}
        className={props.className}
        style={{
          position: "relative",
          width: "100%",
          height: "100%",
          overflow: "hidden",
          ...props.style,
        }}
      />
    );
  }
) as GridComponent;
