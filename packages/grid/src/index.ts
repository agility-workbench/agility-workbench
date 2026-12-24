export type { IGridCore } from "./interfaces/iGridCore";
export type {
  ExcelExportCellParams,
  ExcelExportCellProcessor,
  ExcelExportCellResult,
  ExcelExportCellStyle,
  ExcelExportRowType,
  ExcelBorderEdge,
  ExcelBorderLineStyle,
  ExcelStyleMap,
  ExcelSheetData,
  ExcelMultipleSheetsParams,
  CsvExportRowType,
  CsvExportCellParams,
  CsvExportCellProcessor,
  CsvExportHeaderParams,
  CsvExportHeaderProcessor,
  CsvExtraContent,
  ExportParams,
  ExportScope,
  IGridAPI,
  NavDir,
  RowScrollPosition,
  // Inputs and results of the typed sort / pagination / sizing / repaint methods.
  ColumnWidthItem,
  FlashCellsParams,
  PaginationUpdate,
  RedrawRowsParams,
  RefreshCellsParams,
  SortModelItem,
  // Inputs of api.scrollTo / api.addSparklineColumn.
  GridScrollPosition,
  AddSparklineColumnParams,
} from "./interfaces/iGridAPI";
export type { SortDir, SortItemUpdate } from "./interfaces/sort";
// The column model behind `api.getColumnModel()`.
export type { IColumnModel } from "./interfaces/iColumnModel";
// The shape `api.getColumnState()` returns and `applyColumnState` accepts.
export type { ColumnState } from "./interfaces/iGridCore";
// The derived selection state of a group row's checkbox under `groupSelectsChildren`.
export type { SubtreeSelectionState } from "./core/selectionModel";
export type {
  CellPos, CellRef, RowSelectionState, SelectionKind, SelectionRange, SelectionSnapshot,
} from "./interfaces/selection";
// `Column` and `FilterModel` (below) are classes, but only their *shapes* are public
// API: consumers receive instances from the grid and never construct them. Plain
// `export type { Column }` is not enough here — tsup's declaration bundler inlines the
// class into the bundled .d.ts/.d.cts and re-emits it in the final export list without
// the `type` modifier, advertising a runtime value that neither the ESM nor the CJS
// build exports. Re-exporting through a type alias keeps the declarations honest.
import type { Column as ColumnClass } from "./column/column";
export type Column = ColumnClass;
export type { GridAction } from "./events/action";
/** Integration seam (createGrid / initDomRenderer plumbing), outside the semver contract: use `createGrid` and `IGridAPI`. */
export { GridCore } from "./core/core";
/** Integration seam (createGrid / initDomRenderer plumbing), outside the semver contract: use `createGrid` and `IGridAPI`. */
export { GridRenderer } from "./renderer/gridRenderer";
export { SparklineRenderer } from "./cellRenderers/sparklineRenderer";
export type {
  SparklineData,
  SparklineParams,
  SparklineTuple,
  SparklineTooltipValueFormatterParams,
  SparklineXValue,
} from "./cellRenderers/sparklineRenderer";
/** Integration seam (createGrid / initDomRenderer plumbing), outside the semver contract: use `createGrid` and `IGridAPI`. */
export { CanvasMeasurer, initDomRenderer } from "./renderer";
export { createGrid } from "./createGrid";
export type { CreateGridOptions } from "./createGrid";

// Extension-point surface consumed by framework bindings (e.g. the React wrapper).
export { isClassRenderer } from "./renderer/renderer";
export type {
  CellRenderer,
  CellRendererClass,
  CellRendererFn,
  CellRendererParams,
  CellRefreshReason,
  ICellRenderer,
} from "./renderer/renderer";
export { isClassHeaderComponent } from "./renderer/header/headerComponent";
export type {
  HeaderComponent,
  HeaderComponentClass,
  HeaderComponentFn,
  HeaderComponentParams,
  IHeaderComponent,
} from "./renderer/header/headerComponent";
export { isClassTooltipComponent } from "./renderer/tooltip/tooltipComponent";
export type {
  TooltipComponent,
  TooltipComponentClass,
  TooltipComponentFn,
  TooltipComponentParams,
  ITooltipComponent,
} from "./renderer/tooltip/tooltipComponent";
export { isClassActionFrameComponent } from "./renderer/actionFrame/actionFrameComponent";
export type {
  ActionFrameComponent,
  ActionFrameComponentClass,
  ActionFrameComponentFn,
  ActionFrameComponentParams,
  IActionFrameComponent,
} from "./renderer/actionFrame/actionFrameComponent";
export type {
  IBodyMenuAdapter,
  IMenuAdapter,
  MenuItem,
} from "./interfaces";
export type { BodyMenuContext } from "./menu";
export type { ColumnMenuContext } from "./menu";
export { isFalse, isTrue, valuesAreSame } from "./misc";

export { REJECT, reject } from "./interfaces/gridOptions";
export type { CellRejection } from "./interfaces/gridOptions";
export {
  CREATION_ONLY_OPTION_KEYS,
  MODEL_STATE_OPTION_KEYS,
  UPDATABLE_OPTION_KEYS,
  isCreationOnlyGridOption,
} from "./interfaces/gridOptions";
export type {
  GridOptions,
  // Accepted by `api.updateGridOptions`; `RuntimeGridOptions` is the slice it applies as a unit.
  UpdatableGridOptions,
  RuntimeGridOptions,
  CellValueChangedParams,
  BeforeCellCommitParams,
  CellCommitSource,
  RowSelectionOptions,
  SortChangedParams,
  ResetPageTrigger,
  RowDataMode,
  RowClassParams,
  GetRowClass,
  GetRowStyle,
  RowPresentation,
  RowPresentationParams,
  RowTooltipPresentation,
  RowAccessibilityPresentation,
  GetRowPresentation,
  GroupDisplayType,
  GroupSortMode,
  TreeDataKeyboardNavigationMode,
  TreeDataKeyboardNavigationOptions,
  TreeDataOptions,
  TreeDataPathOptions,
  TreeDataParentOptions,
  TreeDataChildrenOptions,
  TreeDataServerOptions,
  RowPinnedPosition,
  IsRowPinnedParams,
  CellSelectionMode,
  FillHandleOptions,
  FillHandleMode,
  FillHandleDirection,
  FillAxis,
  FillLineMode,
  FillTrigger,
  FillOperationParams,
  FillOperationResult,
  TabToNextCellParams,
  NavigateToNextCellParams,
  PaginationControl,
  PaginationControlsOptions,
  AggregateScopeControlOptions,
  ResolvedAggregateScopeControlOptions,
  PaginationPageSelection,
  ResolvedPaginationControlsOptions,
  BodyContextMenuGetter,
  GroupChildCountGetter,
  GroupChildCountParams,
  GroupTotalRowPosition,
  GroupTotalRowLabelParams,
  GetRowHeight,
  RowHeightParams,
  RowInsertionMenuOptions,
  RowInsertionMenuParams,
  QuickFilterOptions,
  QuickFilterPositionOptions,
  QuickFilterMatchMode,
  QuickFilterBehavior,
  ColumnPanelOptions,
  ColumnPanelTrigger,
  GridToolbarOptions,
  ToolbarItem,
  StatusBarOptions,
  StatusBarPanel,
  StatusBarAggregate,
  InitialSortItem,
  SortingOrder,
  ShowSortPriority,
  SortIconVisibility,
  TooltipOptions,
  TooltipColumnOptions,
  TooltipMode,
  TooltipPlacement,
  ActionFrameOptions,
  ActionFramePlacement,
} from "./interfaces/gridOptions";
export type {
  GridPivotLayerState,
  GridPivotStateLayers,
  GridViewAggregateState,
  GridViewColumnGroupState,
  GridViewFilterState,
  GridViewGroupExpansionState,
  GridViewPaginationState,
  GridViewQuickFilterSettings,
  GridViewRowPinnedState,
  GridViewSortState,
  GridViewState,
  SavedGridView,
  SavedViewsOptions,
  GridSheet,
  SheetsOptions,
  SheetTabColor,
} from "./interfaces/gridView";
export type { QuickFilterFindMatch, QuickFilterFindState } from "./interfaces/find";
export type {
  PivotDiscovery,
  PivotPathNode,
  PivotResolution,
  PivotResultColumnDescriptor,
  PivotRowTotalsPosition,
  PivotValueEntry,
} from "./interfaces/pivot";
export type { GridIconMap, GridIconName, GridIconSource } from "./theme/icons";
export { getIconClassName } from "./theme/icons";

export type { GridTheme, GridThemeParams } from "./theme/theme";
export { createTheme, themeLight, themeDark } from "./theme/theme";
export type { PteVarName } from "./theme/cssVars.generated";
export { injectGridStyles, areGridStylesInjected } from "./theme/inject";
export type { InjectGridStylesOptions } from "./theme/inject";

export type { MultiColumnMenuItemsGetter } from "./interfaces/gridOptions";
export { ColumnType, NON_DEFAULTABLE_COLDEF_KEYS } from "./interfaces/column";
export type {
  CellRendererAlias, ColDef, ColumnInitialFilter, ColumnMenuItemsGetter, DefaultColDef, GroupValueGetterParams,
  EditableCallbackParams, ExporterOptions, RowDragCallbackParams, ValueSetterParams,
} from "./interfaces/column";
export { AggregateType } from "./interfaces/aggregate";
export type {
  AggregateFunction, AggregateFunctionParams, AggregateKind, AggregateModel, AggregateScope,
  ColumnAggregate,
} from "./interfaces/aggregate";
export { FilterType } from "./interfaces/filter";
export type {
  ComparatorFn,
  Filter,
  FilterAction,
  FilterDef,
  FilterInputType,
  FilterItem,
  FilterOption,
  FilterParams,
  SetFilterMode,
} from "./interfaces/filter";
// Type-aliased for the same declaration-bundler reason as `Column` above.
import type { FilterModel as FilterModelClass } from "./interfaces/filter";
export type FilterModel = FilterModelClass;
export type { FilterValueAsyncSource, FilterValueAsyncSourceParams } from "./filter/types";
export type { SetFilterComparable, SetFilterComparator, SetFilterSelection } from "./filter/setFilterCore";
export type { SetFilterTreeNode } from "./filter/setFilterTree";
export type {
  ISetFilterComponent,
  SetFilterComponent,
  SetFilterComponentClass,
  SetFilterComponentFn,
  SetFilterGroupComponent,
  SetFilterGroupComponentParams,
  SetFilterSpecialValueComponent,
  SetFilterSpecialValueComponentParams,
  SetFilterValueComponent,
  SetFilterValueComponentParams,
} from "./renderer/filter/setFilterValueComponent";
export {
  createSetFilterComponentRuntime,
  isClassSetFilterComponent,
} from "./renderer/filter/setFilterValueComponent";

export type {
  CellValueChangeSource,
  GridEventAggregateChangedParams,
  GridEventCellClickedParams,
  GridEventCellDoubleClickedParams,
  GridEventCellValueChangedParams,
  GridEventFilterChangedParams,
  GridEventQuickFilterFindChangedParams,
  GridEventHistoryChangedParams,
  HistoryChangeReason,
  GridEventRowClickedParams,
  GridEventRowDoubleClickedParams,
  GridEventCellsChangedParams,
  GridEventColumnWidthsChangedParams,
  ColumnChangeSource,
  GridEventColumnsChangedParams,
  GridEventEditingChangedParams,
  GridEventErrorParams,
  GridEventFocusChangedParams,
  GridEventHeaderFocusChangedParams,
  GridEventHandler,
  GridEventMap,
  GridEventModelUpdatedParams,
  GridEventName,
  GridEventOverlayShowParams,
  GridEventPaginationChangedParams,
  GridEventPivotChangedParams,
  GridEventPivotColumnLimitReachedParams,
  GridEventRowsChangedParams,
  GridEventSelectionChangedParams,
  GridEventTooltipParams,
  GridEventActionFrameParams,
  GridEventKeyboardNavigationModeChangedParams,
  GridEventViewportChangedParams,
  GridEventRowGroupOpenedParams,
  GridEventColumnGroupOpenedParams,
  GridEventFirstDataRenderedParams,
  GridEventRowDataUpdatedParams,
  RowDataUpdatedReason,
  GridEventBodyScrollParams,
  GridEventRowDragStartParams,
  GridEventRowDragMoveParams,
  GridEventRowDragEndParams,
  GridEventRowDragCancelParams,
  GridEventSortChangedParams,
  RowDragTarget,
  Unsubscribe,
} from "./events/events";

export type { GridHistoryState } from "./core/historyModel";

export type {
  IRowModel,
  RowDataDiff,
  RowModelType,
  RowMoveResult,
  RowMoveTarget,
  RowTransaction,
  RowTransactionResult,
  ServerSideRefreshOptions,
} from "./interfaces/iRowModel";
export type { IRowNode } from "./interfaces/iRowNode";
export type { GroupCellValue } from "./core/groupCellValue";

export type {
  IServerSideAggregationParams,
  IServerSideAggregationRequest,
  IServerSideAggregationResult,
  IServerSideDataSource,
  IServerSideFilter,
  IServerSideGetRowsParams,
  IServerSideGroupKey,
  IServerSidePivot,
  IServerSidePivotField,
  IServerSideQuickFilter,
  IServerSideRequest,
  IServerSideResult,
  IServerSideSort,
  IServerSideTreeParent,
} from "./interfaces/serverSide";

/** Integration seam (the core's server-side row model), outside the semver contract: configure it through `serverSideDataSource` and `IGridAPI`. */
export { ServerSideRowModel } from "./ssrm/serverSide";
export { ServerSideDataError, isServerSideDataError } from "./ssrm/serverSideDataError";
export type { ServerSideDataErrorReason } from "./ssrm/serverSideDataError";

export type {
  DefaultFormatterOptions,
  FormatterOptions,
  FormatterOptionsParams,
  NumberFormatStyle,
  ValueFormatterParams,
  ValueParserParams,
} from "./column/formatters";

export type {
  CellEditor,
  CellEditorAlias,
  CellEditorClass,
  ICellEditor,
  ICellEditorFn,
  ICellEditorParams,
  SelectCellEditorParams,
  SelectEditorOption,
  SelectValueSource,
  SelectValueAsyncParams,
} from "./renderer/editing/cellEditor";

export { ChangeFlashCellRenderer } from "./cellRenderers/changeFlashRenderer";
export { BooleanCellRenderer } from "./cellRenderers/booleanRenderer";
export type { ChangeFlashParams, FlashDirection } from "./cellRenderers/changeFlashRenderer";
// Built-in renderers reachable by alias (`cellRenderer: "link" | "image" | "progress" | "rating"`).
export { LinkCellRenderer } from "./cellRenderers/linkRenderer";
export type { LinkCellRendererParams } from "./cellRenderers/linkRenderer";
export { ImageCellRenderer } from "./cellRenderers/imageRenderer";
export type { ImageCellRendererParams } from "./cellRenderers/imageRenderer";
export { ProgressCellRenderer } from "./cellRenderers/progressRenderer";
export type {
  ProgressCellRendererCallbackParams, ProgressCellRendererParams,
} from "./cellRenderers/progressRenderer";
export { RatingCellRenderer } from "./cellRenderers/ratingRenderer";
export type { RatingCellRendererParams } from "./cellRenderers/ratingRenderer";

// Keyboard chords: the display formatter for menu accelerators and shortcut references, and the
// spec type application shortcuts are written against.
export { formatChord, isMacPlatform } from "./renderer/interaction/keyChord";
export type { ChordSpec, ModifierState } from "./renderer/interaction/keyChord";
// Application shortcuts (api.registerShortcut) and the shortcut table (api.getKeyboardShortcuts).
export type { GridShortcut } from "./renderer/interaction/shortcutPolicy";
export type { KeyboardScope, KeyboardShortcutInfo } from "./renderer/interaction/keyboardRouter";

// Localization: the typed key set, its English defaults, and the callback shape behind
// `GridOptions.localeText` / `getLocaleText` and `api.getLocaleText`.
export { DEFAULT_LOCALE_TEXT } from "./interfaces/locale";
export type { GetLocaleText, GridLocaleKey, GridLocaleText, LocaleTextParams } from "./interfaces/locale";
export type {
  ClipboardOptions, CopySelectionOptions, ProcessCellForClipboardParams, ProcessCellFromClipboardParams,
  ProcessHeaderForClipboardParams,
} from "./interfaces/clipboard";
