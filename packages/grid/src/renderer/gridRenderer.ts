import type { HeaderHeightOptions } from "../core/headerGeometry";
import { AggregateKind } from "../interfaces/aggregate";
import { GridAnnouncer } from "./announcer";
import { ActiveDescendantTracker, headerAriaRowCount } from "./aria";
import { centerCellAt, RowPoolDef } from "./types";
import { isTrue } from "../misc";
import { ExportOptions } from "../export/export";
import type { ExcelMultipleSheetsParams, ExcelSheetData } from "../interfaces/exportParams";
import { ServerSideAggregationSource } from "../ssrm/serverSide";
import { IServerSideDataSource } from "../interfaces/serverSide";
import { ServerSideRefreshOptions } from "../interfaces/iRowModel";
import { Column } from "../column/column";
import { div } from "./element";
import { GridCore } from "../core/core";
import { GridApiConfigController, GridApiShortcutController, IGridAPI, RowScrollPosition } from "../interfaces/iGridAPI";
import { GridRendererCoreEventBinder } from "./coreEventBinder";
import { ExportRenderer } from "./exportRenderer";
import { GridIconMap } from "../theme/icons";
import type { GridTheme } from "../theme/theme";
import { injectGridStyles, resolveStyleTarget } from "../theme/inject";
import { GridModelChangeHandler } from "./modelChangeHandler";
import {
  GridEventAggregateChangedParams,
  GridEventCellsChangedParams,
  GridEventPaginationChangedParams,
  GridEventQuickFilterFindChangedParams,
  GridEventViewportChangedParams,
  Unsubscribe,
} from "../events/events";
import { MenuCoordinator } from "../menu/coordinator";
import { MenuRenderer } from "./menuRenderer";
import { FilterMenuCoordinator } from "../filter/filterMenuCoordinator";
import { AggregateCalculator } from "./aggregate/calculator";
import { AggregateModelController } from "./aggregate/modelController";
import { AggregateRowBuilder } from "./aggregate/rowBuilder";
import { AggregateRowRenderer } from "./aggregate/wrapper";
import { BodyCellRenderer } from "./body/cellRenderer";
import { CellRefreshReason } from "./renderer";
import { BodyPoolSizer } from "./body/poolSizer";
import { BodyRowHoverRenderer } from "./body/rowHover";
import { BodyColumnHoverRenderer } from "./body/columnHover";
import { FloatingAnchor } from "./floating/floatingAnchor";
import { BodyTooltipRenderer } from "./tooltip/bodyTooltipRenderer";
import { ActionFrameRenderer } from "./actionFrame/actionFrameRenderer";
import { resolveGridToolbarOptions, resolveTooltipOptions } from "../interfaces/gridOptions";
import type {
  ColumnPanelOptions,
  GridOptions,
  GridToolbarOptions,
  RuntimeGridOptions,
  TooltipOptions,
} from "../interfaces/gridOptions";
import type { SavedViewsOptions } from "../interfaces/gridView";
import { BodyRowPoolRenderer } from "./body/rowPool";
import { BodyViewportRenderer } from "./body/viewport";
import { BodyWindowRenderer } from "./body/window";
import { BodyMenuOpener } from "./bodyMenuOpener";
import { ColumnMenuOpener } from "./columnMenuOpener";
import { ColumnInteractionRenderer } from "./header/columnInteraction";
import { HeaderInteractionHandler } from "./header/interactionHandler";
import { HeaderRenderer } from "./header/renderer";
import { IconRenderer } from "./iconRenderer";
import { ThemeRenderer } from "./themeRenderer";
import { GridInteractionEventBinder } from "./interaction/eventBinder";
import { KeyboardBinding, KeyboardRouter } from "./interaction/keyboardRouter";
import { AppShortcutRegistry } from "./interaction/shortcutPolicy";
import { FilterUpdateHandler } from "./filterUpdateHandler";
import { ColumnLayoutRenderer, measureVerticalScrollbarGutter } from "./layout/columnLayout";
import { PinnedSectionLayoutRenderer } from "./layout/pinnedSectionLayout";
import { inlineEnd, inlineOffset, inlineStart, resolveRtl, scrollStart, setScrollStart } from "./layout/direction";
import { LoadingOverlayRenderer } from "./overlay/loading";
import { NoRowsOverlayRenderer } from "./overlay/noRows";
import { QuickFilterWidget } from "./quickFilter/quickFilterWidget";
import type { QuickFilterRestoreState } from "./quickFilter/quickFilterWidget";
import type { QuickFilterOptions } from "../interfaces/gridOptions";
import { PaginationRenderer } from "./pagination/renderer";
import { SheetsRenderer } from "./sheets/sheetsRenderer";
import { RootAttachmentRenderer } from "./rootAttachment";
import { HorizontalScrollRenderer } from "./scroll/horizontal";
import { GridScrollSyncRenderer } from "./scroll/sync";
import { SelectionRenderer } from "./selection/selectionRenderer";
import { FindHighlightRenderer } from "./quickFilter/findHighlightRenderer";
import { planOcclusionEscape } from "./quickFilter/findOcclusion";
import type { OcclusionAxis } from "./quickFilter/findOcclusion";
import { CellEditRenderer } from "./editing/cellEditRenderer";
import { ClipboardRenderer } from "./clipboard/clipboardRenderer";
import { FillHandleController } from "./fill/fillHandleController";
import { RowDragController } from "./rowDrag/rowDragController";
import { ServerSideController } from "./serverSideController";
import { ColumnPanelRenderer } from "./columnPanel/columnPanelRenderer";
import { GridToolbarRenderer } from "./toolbar/gridToolbarRenderer";
import { PinnedRowsRenderer } from "./pinnedRows/pinnedRowsRenderer";
import { findLiveCellElement } from "./pinnedRows/liveCellElement";
import { CellFlasher } from "./body/cellFlash";

export class GridRenderer {
  _menuRenderer: MenuRenderer;
  _coreEventBinder: GridRendererCoreEventBinder;
  _modelChangeHandler: GridModelChangeHandler;
  _exportRenderer: ExportRenderer;
  _columnMenuOpener: ColumnMenuOpener;
  _bodyMenuOpener: BodyMenuOpener | null = null;
  /** The body offsets the last `bodyScroll` reported, to drop echo ticks that moved nothing. */
  private _lastBodyScroll = { top: 0, left: 0 };
  _filterUpdateHandler: FilterUpdateHandler;
  _aggregateCalculator: AggregateCalculator;
  _aggregateModelController: AggregateModelController;
  _aggregateRowBuilder: AggregateRowBuilder;
  _aggregateRowRenderer: AggregateRowRenderer;
  _serverSideController: ServerSideController;
  _iconRenderer: IconRenderer;
  _themeRenderer: ThemeRenderer;
  _bodyCellRenderer: BodyCellRenderer;
  _bodyPoolSizer: BodyPoolSizer;
  _bodyRowHoverRenderer: BodyRowHoverRenderer;
  _bodyColumnHoverRenderer: BodyColumnHoverRenderer;
  _tooltipFloating: FloatingAnchor;
  _bodyTooltipRenderer: BodyTooltipRenderer;
  // Live tooltip config. Seeded from core options at construction; updated in place by
  // setTooltipOptions so the React wrapper can reconfigure tooltips without remounting the grid.
  _tooltipOptions: boolean | TooltipOptions | undefined;
  _actionFrameFloating: FloatingAnchor;
  _editorFloating: FloatingAnchor;
  _actionFrameRenderer: ActionFrameRenderer;
  _headerRenderer: HeaderRenderer;
  _paginationRenderer: PaginationRenderer;
  _sheetsRenderer!: SheetsRenderer;
  private _pivotHintEl!: HTMLDivElement;
  private _pivotHintDisposers: Unsubscribe[] = [];
  _bodyRowPoolRenderer: BodyRowPoolRenderer;
  _bodyViewportRenderer: BodyViewportRenderer;
  _bodyWindowRenderer: BodyWindowRenderer;
  _pinnedRowsRenderer: PinnedRowsRenderer;
  _columnInteractionRenderer: ColumnInteractionRenderer;
  _headerInteractionHandler: HeaderInteractionHandler;
  private _keyboardRouter: KeyboardRouter;
  // Assigned inside buildKeyboardRouter (called from the constructor).
  private _appShortcuts!: AppShortcutRegistry;
  _columnLayoutRenderer: ColumnLayoutRenderer;
  _pinnedSectionLayoutRenderer: PinnedSectionLayoutRenderer;
  _interactionEventBinder: GridInteractionEventBinder;
  _loadingOverlayRenderer: LoadingOverlayRenderer;
  _noRowsOverlayRenderer: NoRowsOverlayRenderer;
  _quickFilterWidget?: QuickFilterWidget;
  private _quickFilterFloatingHost: HTMLDivElement;
  _columnPanelRenderer: ColumnPanelRenderer;
  _toolbarRenderer: GridToolbarRenderer;
  private _quickFilterOptions?: boolean | QuickFilterOptions;
  private _toolbarOptions?: GridToolbarOptions;
  // React can reconcile quick-filter options and toolbar placement in consecutive layout effects.
  // Keep the focus-transfer intent alive through that synchronous batch even if the browser briefly
  // falls back to <body> between the two widget rebuilds.
  private _quickFilterFocusRestorePending = false;
  _rootAttachmentRenderer: RootAttachmentRenderer;
  _horizontalScrollRenderer: HorizontalScrollRenderer;
  _scrollSyncRenderer: GridScrollSyncRenderer;
  _selectionRenderer: SelectionRenderer;
  _findHighlightRenderer: FindHighlightRenderer;
  _cellEditRenderer: CellEditRenderer;
  _clipboardRenderer: ClipboardRenderer;
  _fillHandle: FillHandleController;
  _rowDrag: RowDragController;
  rowHeight: number = 43;
  height?: number;

  _measureCtx: CanvasRenderingContext2D | null;
  _columnWidths: Map<string, {
    width: number;
    minWidth?: number;
    maxWidth?: number;
    fixed?: boolean;
  }>;

  _leafColumns: Column[];
  _leafColumnLookup: Map<string, { section: "left" | "center" | "right"; globalIndex: number; localIndex: number }>;
  _leftLeafOrder: number[];
  _centerLeafOrder: number[];
  _rightLeafOrder: number[];

  // DOM elements
  root: HTMLDivElement;
  // Shared by every renderer that paints the active cell (body pool, pinned bands) — one tracker
  // per grid, because they arbitrate ownership of a single root attribute between themselves.
  _activeDescendant: ActiveDescendantTracker;
  /** sr-only live region for sort/selection/loading. Distinct from the visible toast below. */
  _announcer: GridAnnouncer;
  private _keyboardNavigationAnnouncer: HTMLDivElement;
  private _keyboardNavigationAnnouncementTimer?: ReturnType<typeof setTimeout>;
  _aggregateLeadingCells: HTMLDivElement[];
  _aggregateLeftCells: HTMLDivElement[];
  _aggregateCells: HTMLDivElement[];
  _aggregateRightCells: HTMLDivElement[];
  _aggregateVisible: boolean;

  _leadingLeafColumns: Column[] = [];
  _leftPinnedColumns: Column[] = [];
  _leftPinnedLeafColumns: Column[] = [];
  _rightPinnedColumns: Column[] = [];
  _rightPinnedLeafColumns: Column[] = [];
  _centerColumns: Column[] = [];
  _centerLeafColumns: Column[] = [];

  _poolSize: number = 0;
  _startIndex: number = 0;
  _rowPool: RowPoolDef[];
  private readonly _cellFlasher = new CellFlasher();
  private _serverSidePendingRangeKeys: Set<string> = new Set();

  private get rowModel() {
    return this.core.getRowModel();
  }

  _measureCache: Map<string, Map<string, number>>;

  constructor(
    private core: GridCore,
    private api: IGridAPI,
    menuCoordinator: MenuCoordinator,
    filterMenuCoordinator: FilterMenuCoordinator,
    createBodyMenuCoordinator?: (
      exporter: import("../menu/bodyMenuService").BodyMenuExportTarget,
      clipboard: import("../menu/bodyMenuService").BodyMenuClipboardTarget,
      pinning: import("../menu/bodyMenuService").BodyMenuPinningTarget,
    ) => import("../menu/bodyMenuCoordinator").BodyMenuCoordinator,
  ) {
    this._measureCtx = null;
    this._measureCache = new Map();
    this._columnWidths = new Map();

    // DOM skeleton
    this.root = div("pte-root");
    this.root.dataset.pteGridId = this.core.id;
    this.root.dataset.keyboardNavigationMode = this.core.getKeyboardNavigationMode();
    this.root.style.position = "relative";
    this.root.tabIndex = 0;
    // A forced direction is written on the root now; an inherited one is read once the root is in
    // a document (see the `rtl` getter), since a detached element has no computed direction.
    if (this.core.options.enableRtl != null) this.root.dir = this.core.options.enableRtl ? "rtl" : "ltr";
    // ARIA: the root is the single focusable element and therefore THE grid — so it
    // is also where aria-activedescendant names the active cell. Counts are refreshed by
    // _refreshAriaCounts whenever data or columns change.
    this.root.setAttribute("role", "grid");
    // A grid must have an accessible name, and only the application knows what this one is called.
    this._applyGridLabel();
    this._activeDescendant = new ActiveDescendantTracker(this.root);
    this._keyboardNavigationAnnouncer = div("pte-grid-announcer");
    this._keyboardNavigationAnnouncer.setAttribute("role", "status");
    this._keyboardNavigationAnnouncer.setAttribute("aria-live", "polite");
    this._keyboardNavigationAnnouncer.setAttribute("aria-atomic", "true");
    this.root.appendChild(this._keyboardNavigationAnnouncer);
    // The toast above is visible and hidden while idle, so AT never sees it. This second region is
    // sr-only and carries the grid's state announcements.
    this._announcer = new GridAnnouncer(this.root, (key, values) => this.core.getLocaleText(key, values));
    // In "text" cell-selection mode, revert body cells to native browser text selection (like a
    // plain HTML table). A root class scopes the user-select/cursor override to this grid instance.
    if (this.core.options.cellSelection === "text") {
      this.root.classList.add("pte-text-selection");
    }
    // Reveal column header buttons only on header hover/focus (a root class scopes the CSS to this
    // grid instance). Off by default → buttons are always visible.
    if (this.core.options.showColumnButtonsOnHover) {
      this.root.classList.add("pte-column-buttons-on-hover");
    }
    // domLayout "autoHeight": the root grows to its rows (CSS); the body's ResizeObserver then
    // sizes the pool to every row, so the window covers the whole page.
    this.root.classList.toggle("pte-dom-auto-height", this.core.options.domLayout === "autoHeight");
    this._warnAutoHeightConflicts();
    this._rootAttachmentRenderer = new RootAttachmentRenderer(this.root);
    this._iconRenderer = new IconRenderer(this.root, this.core.id);
    this._themeRenderer = new ThemeRenderer(this.root);
    this.setTheme(this.core.getOptions().theme);
    this.setIcons(this.core.getOptions().icons);

    // The command lookup closes over the router, which is built later in this constructor; menus
    // only open long after both exist.
    this._menuRenderer = new MenuRenderer(this.root, (command) =>
      this._keyboardRouter.getShortcutInfo().find(row => row.command === command)?.chord ?? null,
      (key, values) => this.core.getLocaleText(key, values));
    this._coreEventBinder = new GridRendererCoreEventBinder({
      core: this.core,
      setLoading: (isLoading) => this.setLoading(isLoading),
      setEmpty: (isEmpty) => this.setEmpty(isEmpty),
      buildPaginationControls: () => this.buildPaginationControls(),
      maybeUpdatePoolSize: (params) => this._maybeUpdatePoolSize(params),
      onColumnsChanged: (params) => {
        this._modelChangeHandler.onColumnsChanged(params);
        this._pinnedRowsRenderer?.render(undefined, true);
        if (params.reason === "sort") this._announceSort();
      },
      onColumnWidthsChanged: (params) => {
        this._modelChangeHandler.onColumnWidthsChanged(params);
        this._pinnedRowsRenderer?.render(undefined, true);
        // A settled width can re-wrap an autoHeaderHeight label (drag frames are left to the
        // header's own ResizeObserver) and an autoHeight cell.
        if (params.final) {
          this._headerRenderer.remeasureAutoHeight();
          this._bodyWindowRenderer.measureAutoHeights();
        }
      },
      onDataChanged: (params) => {
        this._modelChangeHandler.onDataChanged(params);
        // Filter/sort/pagination changes move rows through the select-all scope.
        this._headerRenderer.refreshSelectAllCheckbox();
        this._pinnedRowsRenderer?.render(undefined, true);
        this._refreshAriaCounts();
      },
      onAggregateChanged: (params) => this._onAggregateChanged(params),
      updatePaginationControls: (params) => this._updatePaginationControls(params),
      renderAggregateRow: () => this._renderAggregateRow(),
      onSelectionChanged: () => {
        this._selectionRenderer.onSelectionChanged();
        this._pinnedRowsRenderer?.refreshSelectionStyles();
        this._headerRenderer.refreshSelectAllCheckbox();
        this._announceSelection();
      },
      onFocusChanged: (params) => {
        this._selectionRenderer.onFocusChanged(params.viewIdx, params.colIdx, params.rowPinned);
        this._pinnedRowsRenderer?.refreshSelectionStyles();
        if (params.viewIdx != null && params.colIdx != null && !params.rowPinned) {
          this._bodyTooltipRenderer.onFocusChanged(params.viewIdx, params.colIdx, params.reason);
        }
      },
      onHeaderFocusChanged: (params) => this._onHeaderFocusChanged(params.colIdx ?? null),
      onEditingChanged: (params) => this._cellEditRenderer.onEditingChanged(params),
      onCellsChanged: (params) => this._onCellsChanged(params),
      onQuickFilterFindChanged: (params) => this._onQuickFilterFindChanged(params),
      onKeyboardNavigationModeChanged: ({ mode }) => {
        this.root.dataset.keyboardNavigationMode = mode;
        this._keyboardNavigationAnnouncer.textContent =
          this.core.getLocaleText(mode === "hierarchy" ? "hierarchyNavigationMode" : "gridNavigationMode");
        this._keyboardNavigationAnnouncer.classList.add("is-visible");
        if (this._keyboardNavigationAnnouncementTimer) {
          clearTimeout(this._keyboardNavigationAnnouncementTimer);
        }
        this._keyboardNavigationAnnouncementTimer = setTimeout(() => {
          this._keyboardNavigationAnnouncer.classList.remove("is-visible");
          this._keyboardNavigationAnnouncementTimer = undefined;
        }, 2000);
      },
    });
    this._modelChangeHandler = new GridModelChangeHandler({
      core: this.core,
      serverSidePendingRangeKeys: this._serverSidePendingRangeKeys,
      recomputeView: () => {
        this._bodyViewportRenderer.recomputeView();
        this.core.clampSelectionToView();
        // A new view can hold shorter rows than the pool was sized for.
        if (this._poolSize > 0 && !this.core.rowHeights.isUniform()) this._maybeUpdatePoolSize();
      },
      updateWindow: (forcePatch, scrollSrc) => this._bodyWindowRenderer.update(forcePatch, scrollSrc),
      resetScrollPosition: () => this._bodyViewportRenderer.resetScrollPosition(),
      updatePaginationControls: (params?: GridEventPaginationChangedParams) => this._updatePaginationControls(params),
      refreshSortIndicators: () => this._headerRenderer.refreshSortIndicators(),
      setFilterIndicators: () => this._headerRenderer.setFilterIndicators(),
      buildRowPool: () => this._buildRowPool(),
      buildHeaderDOM: (reason) => this._buildHeaderDOM(reason),
      updateColumnWidths: (colIDs) => this._columnLayoutRenderer.updateColumnWidths(colIDs),
      refreshCellsForColumns: (colIDs, reason) => this._refreshCellsForColumns(colIDs, reason),
      refreshSelectionStyles: () => this._selectionRenderer?.refreshSelectionStyles(),
    });
    this._clipboardRenderer = new ClipboardRenderer({
      core: this.core,
      root: this.root,
    });
    this._findHighlightRenderer = new FindHighlightRenderer({
      core: this.core,
      rowPool: () => this._rowPool,
      startIndex: () => this._startIndex,
      leafColumns: () => this._leafColumns,
    });
    this._fillHandle = new FillHandleController({
      core: this.core,
      root: this.root,
      leafColumns: () => this._leafColumns,
      refreshSelection: () => this._selectionRenderer.refreshSelectionStyles(),
      announce: (message) => this._announcer.announce(message),
    });
    // Expose the keyboard fills on the public API (api.fillDown / fillRight / canFillDown /
    // canFillRight). Probed structurally to avoid a renderer→api import cycle, matching the
    // exporter hook below.
    const apiWithFill = this.api as unknown as {
      setFillController?: (c: {
        canFillDown: () => boolean;
        canFillRight: () => boolean;
        fillDown: () => number;
        fillRight: () => number;
      }) => void;
    };
    apiWithFill.setFillController?.({
      canFillDown: () => this._fillHandle.canFillDown(),
      canFillRight: () => this._fillHandle.canFillRight(),
      fillDown: () => this._fillHandle.fillDown(),
      fillRight: () => this._fillHandle.fillRight(),
    });
    this._rowDrag = new RowDragController({
      core: this.core,
      root: this.root,
      body: () => this._bodyViewportRenderer.getRefs().body,
      bodyFrame: () => this._bodyViewportRenderer.getRefs().bodyFrame,
      leafColumns: () => this._leafColumns,
      announce: (message) => this._announcer.announce(message),
    });
    this._selectionRenderer = new SelectionRenderer({
      core: this.core,
      root: this.root,
      activeDescendant: this._activeDescendant,
      clipboard: () => this._clipboardRenderer,
      fill: () => this._fillHandle,
      rowDrag: () => this._rowDrag,
      rowPool: () => this._rowPool,
      startIndex: () => this._startIndex,
      leafColumns: () => this._leafColumns,
      ensureCellVisible: (viewIdx, colIdx, rowPinned) =>
        this._ensureCellVisible(viewIdx, colIdx, rowPinned),
      viewportRows: () => {
        const body = this._bodyViewportRenderer.getRefs().body;
        const h = body.clientHeight;
        const heights = this.core.rowHeights;
        if (heights.isUniform()) return Math.max(1, Math.floor(h / this.rowHeight));
        // Variable heights: a page is the rows the viewport shows now.
        return Math.max(1, heights.indexAt(body.scrollTop + h) - heights.indexAt(body.scrollTop));
      },
      scrollers: () => {
        const refs = this._bodyViewportRenderer.getRefs();
        return { body: refs.body, center: refs.centerSpacer };
      },
    });
    // Popup editors: above tooltips and the ActionFrame, below menus.
    this._editorFloating = new FloatingAnchor(this.root, 9860);
    this._cellEditRenderer = new CellEditRenderer({
      popup: this._editorFloating,
      renderWindow: () => this._bodyWindowRenderer?.update(false),
      findBodyCellEl: (rowId, colIdx) =>
        findLiveCellElement(this.core, this._bodyViewportRenderer.getRefs().body, rowId, colIdx),
      cellClip: (section, rowPinned) => {
        const refs = this._bodyViewportRenderer.getRefs();
        const vertical = (rowPinned ? this.root : refs.body).getBoundingClientRect();
        const horizontal = (section === "center" ? refs.centerSpacer : this.root).getBoundingClientRect();
        return { left: horizontal.left, right: horizontal.right, top: vertical.top, bottom: vertical.bottom };
      },
      core: this.core,
      root: this.root,
      rowPool: () => this._rowPool,
      startIndex: () => this._startIndex,
      leafColumnLookup: () => this._leafColumnLookup,
      leafColumns: () => this._leafColumns,
      ensureCellVisible: (viewIdx, colIdx, rowPinned) => this._ensureCellVisible(viewIdx, colIdx, rowPinned),
      findPinnedCellEl: (position, rowIndex, colIdx) =>
        this._pinnedRowsRenderer?.findCellElement(position, rowIndex, colIdx) ?? null,
      repaintCell: (rowId, colId) => this._repaintCell(rowId, colId),
      api: () => this.api,
      announce: (message) => this._announcer.announce(message),
    });
    // `api.stopEditing()` with no value commits the open editor's own value (probed structurally,
    // like the fill controller above).
    const apiWithEdit = this.api as unknown as { setEditController?: (c: { commitEditor: () => void }) => void };
    apiWithEdit.setEditController?.({ commitEditor: () => this._cellEditRenderer.commitEditor() });
    this._exportRenderer = new ExportRenderer({
      core: this.core,
      leafColumns: () => this._leafColumns,
      columnWidths: () => this._columnWidths,
      selectionRange: () => this.core.getSelectionRange(),
      selectedColumnIDs: () => this.core.getSelectedColumnIds(),
    });
    // Wire the column header menu's "Export as CSV/Excel" items to the exporter (built above).
    menuCoordinator.setExportTarget({
      exportColumnCSV: (colIDs) => this._exportRenderer.exportColumnCSV(colIDs),
      exportColumnXLSX: (colIDs) => this._exportRenderer.exportColumnXLSX(colIDs),
    });
    // Expose programmatic export on the public API (api.exportDataAsCsv / exportDataAsExcel). The
    // setExporter hook lives on the concrete GridAPI, not the IGridAPI interface (internal wiring),
    // so probe for it structurally to avoid a renderer→api import cycle.
    const apiWithExporter = this.api as unknown as {
      setExporter?: (e: {
        exportCSV: (p: ExportOptions) => void;
        exportExcel: (p: ExportOptions) => Promise<void>;
        getDataAsCsv: (p: ExportOptions) => string | null;
        getDataAsExcel: (p: ExportOptions) => Promise<Uint8Array | null>;
        getSheetDataForExcel: (p: ExportOptions) => ExcelSheetData | null;
        exportMultipleSheetsAsExcel: (p: ExcelMultipleSheetsParams) => Promise<void>;
        getMultipleSheetsAsExcel: (p: ExcelMultipleSheetsParams) => Promise<Uint8Array | null>;
      }) => void;
    };
    apiWithExporter.setExporter?.({
      exportCSV: (params) => this._exportRenderer.exportCSV(params),
      exportExcel: (params) => this._exportRenderer.exportExcel(params),
      getDataAsCsv: (params) => this._exportRenderer.getDataAsCsv(params),
      getDataAsExcel: (params) => this._exportRenderer.getDataAsExcel(params),
      getSheetDataForExcel: (params) => this._exportRenderer.getSheetDataForExcel(params),
      exportMultipleSheetsAsExcel: (params) => this._exportRenderer.exportMultipleSheetsAsExcel(params),
      getMultipleSheetsAsExcel: (params) => this._exportRenderer.getMultipleSheetsAsExcel(params),
    });
    this._columnMenuOpener = new ColumnMenuOpener({
      core: this.core,
      menuCoordinator,
      filterMenuCoordinator,
      menuRenderer: this._menuRenderer,
      selectedColumnIDs: () => this.core.getSelectedColumnIds(),
    });
    if (createBodyMenuCoordinator) {
      const bodyMenuCoordinator = createBodyMenuCoordinator(
        {
          exportCSV: (opts) => this._exportRenderer.exportCSV(opts),
          exportExcel: (opts) => this._exportRenderer.exportExcelFromUi(opts),
        },
        {
          // The menu copies through the same builder as Ctrl/Cmd+C, with the selection it opened on
          // and the clicked cell as the fallback when nothing is selected.
          copySelection: ({ includeHeaders, ctx }) => this._clipboardRenderer.copy({
            // Plain Copy follows `clipboard.copyHeaders`; Copy with headers always includes them.
            withHeaders: includeHeaders ? true : undefined,
            selection: ctx.selection,
            fallbackCell: { colId: ctx.colId, node: ctx.node },
          }),
          cutSelection: () => this._clipboardRenderer.cut(),
          // No paste event behind a menu click: read the async clipboard; a refusal emits `error`.
          pasteSelection: () => void this._clipboardRenderer.paste("menu"),
          hasEditableCells: () => this._clipboardRenderer.hasEditableCells(),
          canFillDown: () => this._fillHandle.canFillDown(),
          canFillRight: () => this._fillHandle.canFillRight(),
          fillDown: () => this._fillHandle.fillDown(),
          fillRight: () => this._fillHandle.fillRight(),
          fillAlternatives: (ctx) => this._fillHandle.fillAlternatives(ctx),
          refill: (mode) => this._fillHandle.refill(mode),
        },
        {
          // Deferred: _pinnedRowsRenderer is constructed after the menu wiring; menu clicks run
          // long after both exist.
          setRowPinned: (rowId, position) => this._pinnedRowsRenderer.setRowPinned(rowId, position),
        },
      );
      this._bodyMenuOpener = new BodyMenuOpener({
        core: this.core,
        root: this.root,
        bodyMenuCoordinator,
        menuRenderer: this._menuRenderer,
      });
    }
    this._filterUpdateHandler = new FilterUpdateHandler({
      core: this.core,
      setFilterIndicators: () => this._headerRenderer.setFilterIndicators(),
      recomputeView: () => this._bodyViewportRenderer.recomputeView(),
      updateWindow: (forcePatch, scrollSrc) => this._bodyWindowRenderer.update(forcePatch, scrollSrc),
    });
    this._aggregateCalculator = new AggregateCalculator();
    this._aggregateModelController = new AggregateModelController({
      core: this.core,
      leafColumns: () => this._leafColumns,
      selectedColumnIDs: () => this.core.getSelectedColumnIds(),
      markAggregatesDirty: () => this._markAggregatesDirty(),
      requestServerAggregates: () => undefined,
      renderAggregateRow: () => this._renderAggregateRow(),
    });
    this._serverSideController = new ServerSideController({
      core: this.core,
      markAggregatesDirty: () => this._markAggregatesDirty(),
      renderAggregateRow: () => this._renderAggregateRow(),
    });
    this._bodyCellRenderer = new BodyCellRenderer(this.api);

    this._headerRenderer = new HeaderRenderer({
      core: this.core,
      root: this.root,
      api: this.api,
      getBodyFrame: () => this._bodyViewportRenderer.getRefs().bodyFrame,
      getContainerEl: () => this._rootAttachmentRenderer.getContainerEl(),
      openColumnMenu: (colID, anchorEl) => this._columnMenuOpener.openColumnMenu("columnMenuButton", colID, { anchorEl }),
      openColumnFilter: (colID, anchorEl) => this._columnMenuOpener.openFilterMenu(colID, anchorEl),
      // autoHeaderHeight grew or shrank the header: what setHeaderHeights re-lays out, minus the
      // rebuild (the header already wrote its new geometry).
      onHeightChanged: () => {
        if (!this._columnLayoutRenderer) return;
        this._columnLayoutRenderer.updateScrollStrip();
        this._pinnedRowsRenderer?.updateLayout();
        this._maybeUpdatePoolSize();
      },
    });
    const headerRefs = this._headerRenderer.getRefs();

    this._bodyViewportRenderer = new BodyViewportRenderer({
      core: this.core,
      root: this.root,
      onVerticalScrollbarVisibilityChanged: (visible) => {
        this._columnLayoutRenderer?.setVerticalScrollbarVisible(visible);
        this._pinnedRowsRenderer?.setBodyVerticalScrollbarVisible(visible);
        // The scrollbar's gutter came out of (or went back to) the centre without resizing the body,
        // so no ResizeObserver reports it. Deferred past the view pass that noticed it — a width pass
        // from inside recomputeView would re-enter it — but still before the frame paints.
        this._scheduleFlexViewportSync();
      },
    });
    const bodyWrapper = this._bodyViewportRenderer.getRefs();
    this._pinnedRowsRenderer = new PinnedRowsRenderer({
      core: this.core,
      api: this.api,
      root: this.root,
      activeDescendant: this._activeDescendant,
      bodyFrame: bodyWrapper.bodyFrame,
      rowHeight: () => this.rowHeight,
      bodyCellRenderer: this._bodyCellRenderer,
      findHighlights: () => this._findHighlightRenderer,
      onHeightChanged: () => {
        this._bodyViewportRenderer.recomputeView();
        requestAnimationFrame(() => this._maybeUpdatePoolSize());
      },
      onBodyPartitionChanged: () => {
        this._bodyWindowRenderer?.update(true, undefined);
        this._selectionRenderer?.refreshSelectionStyles();
      },
      forwardWheel: (deltaX, deltaY) => {
        bodyWrapper.body.scrollTop += deltaY;
        if (deltaX) bodyWrapper.centerSpacer.scrollLeft += deltaX;
      },
      onStickyRebuilt: () => this._followAnchoredCells(),
      onBandsRendered: () => this._refreshAriaCounts(),
    });
    const apiWithPinnedRows = this.api as unknown as {
      setPinnedRowsController?: (controller: {
        setPinnedTopRowData: (rows: any[]) => void;
        setPinnedBottomRowData: (rows: any[]) => void;
        setRowPinned: (rowId: string, position: "top" | "bottom" | null) => void;
      }) => void;
    };
    apiWithPinnedRows.setPinnedRowsController?.(this._pinnedRowsRenderer);
    const apiWithRowPresentation = this.api as unknown as {
      setRowPresentationController?: (controller: {
        refreshRowPresentation: () => void;
      }) => void;
    };
    apiWithRowPresentation.setRowPresentationController?.({
      refreshRowPresentation: () => this.refreshRowPresentation(),
    });
    // Expose repaints and the rendered window on the public API (api.refreshCells / redrawRows /
    // flashCells / getFirstDisplayedRowIndex / sizeColumnsToFit). Probed structurally to avoid a
    // renderer→api import cycle, matching the exporter hook above.
    const apiWithRender = this.api as unknown as {
      setRenderController?: (controller: {
        refreshCells: (params: { rowIds?: Set<string>; colInstanceIds?: Set<string>; rebuild: boolean }) => void;
        redrawRows: (rowIds?: Set<string>) => void;
        flashCells: (params: {
          rowIds?: Set<string>;
          colInstanceIds?: Set<string>;
          flashMs: number;
          fadeMs: number;
        }) => void;
        getRenderedRange: () => { first: number; last: number } | null;
        getCenterViewportWidth: () => number;
      }) => void;
    };
    apiWithRender.setRenderController?.({
      refreshCells: ({ rowIds, colInstanceIds, rebuild }) => this.refreshRenderedCells(rowIds, colInstanceIds, rebuild),
      redrawRows: (rowIds) => this.refreshRenderedCells(rowIds, undefined, true),
      flashCells: (params) => this.flashRenderedCells(params),
      getRenderedRange: () => this.getRenderedRange(),
      getCenterViewportWidth: () => this._bodyViewportRenderer.getRefs().centerSpacer.clientWidth,
    });
    // Expose scrolling on the public API (api.ensureRowVisible / ensureColumnVisible /
    // ensureCellVisible): the core resolves a row id to a view slot, the renderer owns the scrollers.
    // Probed structurally to avoid a renderer→api import cycle, matching the exporter hook above.
    const apiWithScroll = this.api as unknown as {
      setScrollController?: (c: {
        ensureRowVisible: (
          viewIdx: number,
          rowPinned?: "top" | "bottom",
          position?: RowScrollPosition,
        ) => void;
        ensureColumnVisible: (colIdx: number) => void;
        scrollTo: (position: { topPx?: number; leftPx?: number }) => void;
      }) => void;
    };
    apiWithScroll.setScrollController?.({
      ensureRowVisible: (viewIdx, rowPinned, position) =>
        this.ensureRowVisible(viewIdx, rowPinned, position),
      ensureColumnVisible: (colIdx) => this.ensureColumnVisible(colIdx),
      scrollTo: (position) => this.scrollTo(position),
    });
    // Expose live reconfiguration on the public API (api.updateGridOptions). The api routes each
    // option to its owner; this hands it the renderer-owned half. Probed structurally to avoid a
    // renderer→api import cycle, matching the exporter hook above.
    const apiWithConfig = this.api as unknown as {
      setConfigController?: (controller: GridApiConfigController) => void;
    };
    apiWithConfig.setConfigController?.({
      setToolbarOptions: (options) => this.setToolbarOptions(options),
      setQuickFilterOptions: (options) => this.setQuickFilterOptions(options),
      setTooltipOptions: (options) => this.setTooltipOptions(options),
      setColumnPanelOptions: (options) => this.setColumnPanelOptions(options),
      setSavedViewsOptions: (options) => this.setSavedViewsOptions(options),
      setSheetsOptions: (options) => this.setSheetsOptions(options),
      setRowSelectionOptions: (options) => this.setRowSelectionOptions(options),
      setPinnedRowOptions: (options) => this.setPinnedRowOptions(options),
      togglePagination: (enabled) => this.togglePagination(enabled),
      setPaginationControls: (options) => this.setPaginationControls(options),
      setStatusBarOptions: (options) => this.setStatusBarOptions(options),
      setTheme: (theme) => this.setTheme(theme),
      setHeaderHeights: (heights) => this.setHeaderHeights(heights),
      setIcons: (icons) => this.setIcons(icons),
      setRuntimeOptions: (options) => this.setRuntimeOptions(options),
      setServerSideDataSource: (dataSource) => this.setServerSideDataSource(dataSource),
      setServerSideAggregation: (source) => this.setServerSideAggregation(source),
    });
    this._bodyRowHoverRenderer = new BodyRowHoverRenderer(this.root);
    this._bodyColumnHoverRenderer = new BodyColumnHoverRenderer(bodyWrapper.body);
    // Tooltips sit below the menu band (menus use 9999+) so a column/context menu covers a tooltip.
    this._tooltipFloating = new FloatingAnchor(this.root, 9800);
    this._tooltipOptions = this.core.options.tooltip;
    this._bodyTooltipRenderer = new BodyTooltipRenderer({
      core: this.core,
      api: this.api,
      root: this.root,
      body: bodyWrapper.body,
      stickyRows: this._pinnedRowsRenderer.getStickyRoot(),
      headerWrapper: headerRefs.wrapper,
      floating: this._tooltipFloating,
      leafColumns: () => this._leafColumns,
      getColumnById: (id) => this.core.getColumnModel().resolve(id),
      options: () => resolveTooltipOptions(this._tooltipOptions),
    });
    // Expose programmatic tooltip control on the public API (api.showTooltip / hideTooltip). Probe
    // structurally to avoid a renderer→api import cycle, matching the exporter hook above.
    const apiWithTooltip = this.api as unknown as {
      setTooltipController?: (c: {
        showBodyTooltip: (viewIdx: number, colIdx: number) => void;
        hideTooltip: () => void;
      }) => void;
    };
    apiWithTooltip.setTooltipController?.({
      showBodyTooltip: (viewIdx, colIdx) => this._bodyTooltipRenderer.showBodyTooltip(viewIdx, colIdx),
      hideTooltip: () => this._bodyTooltipRenderer.hideTooltip(),
    });
    // ActionFrame popover sits above tooltips (9800) but below menus (9999+) so a menu/filter opened
    // from within the frame still layers on top, and a hover tooltip on the same cell stays under it.
    this._actionFrameFloating = new FloatingAnchor(this.root, 9850);
    this._actionFrameRenderer = new ActionFrameRenderer({
      core: this.core,
      api: this.api,
      body: bodyWrapper.body,
      root: this.root,
      floating: this._actionFrameFloating,
      leafColumns: () => this._leafColumns,
      getColumnById: (id) => this.core.getColumnModel().resolve(id),
      ensureCellVisible: (viewIdx, colIdx) => this._ensureCellVisible(viewIdx, colIdx),
    });
    this._aggregateRowRenderer = new AggregateRowRenderer(this.root, this.rowHeight, (e) => {
      e.stopPropagation();
      this._aggregateModelController.setAggregateScope("none");
    }, (column, activeType, anchorEl) => {
      this._columnMenuOpener.openAggregateMenu(column.instanceID, activeType, anchorEl);
    }, (key, values) => this.core.getLocaleText(key, values));
    const aggregateRefs = this._aggregateRowRenderer.getRefs();
    this._aggregateLeadingCells = [];
    this._aggregateLeftCells = [];
    this._aggregateCells = [];
    this._aggregateRightCells = [];
    this._aggregateVisible = false;
    this._aggregateRowBuilder = new AggregateRowBuilder({
      rowHeight: () => this.rowHeight,
      leafColumnLookup: () => this._leafColumnLookup,
      aggregateRowRenderer: this._aggregateRowRenderer,
      leadingLeafColumns: () => this._leadingLeafColumns,
      leftPinnedLeafColumns: () => this._leftPinnedLeafColumns,
      centerLeafColumns: () => this._centerLeafColumns,
      rightPinnedLeafColumns: () => this._rightPinnedLeafColumns,
      ariaIdPrefix: () => this.core.id,
    });

    this._horizontalScrollRenderer = new HorizontalScrollRenderer(this.root);
    const horizontalScroll = this._horizontalScrollRenderer.getRefs();

    this._bodyRowPoolRenderer = new BodyRowPoolRenderer({
      core: this.core,
      rowHeight: () => this.rowHeight,
      leadingViewport: bodyWrapper.leadingViewport,
      leftViewport: bodyWrapper.leftViewport,
      centerViewport: bodyWrapper.centerViewport,
      rightViewport: bodyWrapper.rightViewport,
    });
    this._columnInteractionRenderer = new ColumnInteractionRenderer({
      core: this.core,
      root: this.root,
      headerHeight: () => this._headerRenderer.getGeometry().total,
      headerWrapper: headerRefs.wrapper,
      leftHeader: headerRefs.left,
      centerHeader: headerRefs.center,
      rightHeader: headerRefs.right,
      body: bodyWrapper.body,
      leftSpacer: bodyWrapper.leftSpacer,
      centerSpacer: bodyWrapper.centerSpacer,
      rightSpacer: bodyWrapper.rightSpacer,
      leafColumnLookup: () => this._leafColumnLookup,
    });
    this._headerInteractionHandler = new HeaderInteractionHandler({
      core: this.core,
      root: this.root,
      selectedColumnIDs: () => this.core.getSelectedColumnIds(),
      toggleColumnSelection: (colID, mode) => this.core.dispatch({ type: "columnSelectSet", colId: colID, mode }),
      openColumnMenu: (trigger, colID, anchor) => this._columnMenuOpener.openColumnMenu(trigger, colID, anchor),
      openColumnFilter: (colID, anchorEl) => this._columnMenuOpener.openFilterMenu(colID, anchorEl),
      focusFloatingFilter: (instanceID) => this._headerRenderer.focusFloatingFilter(instanceID),
    });
    // After both cursor handlers exist: the router registers their bindings, and a duplicate chord
    // within one scope throws here rather than surfacing as a keystroke that quietly does the wrong
    // thing.
    this._keyboardRouter = this.buildKeyboardRouter();
    // Expose application shortcuts on the public API (api.registerShortcut /
    // api.getKeyboardShortcuts). Probed structurally to avoid a renderer→api import cycle,
    // matching the exporter hook above.
    const apiWithShortcuts = this.api as unknown as {
      setShortcutController?: (controller: GridApiShortcutController) => void;
    };
    apiWithShortcuts.setShortcutController?.({
      register: (shortcut) => this._appShortcuts.register(shortcut),
      getShortcuts: () => this._keyboardRouter.getShortcutInfo(),
    });
    this._interactionEventBinder = new GridInteractionEventBinder({
      root: this.root,
      headerWrapper: headerRefs.wrapper,
      body: bodyWrapper.body,
      // Includes the sticky overlay: a docked group row takes clicks, double-clicks and the context
      // menu exactly as the body row it covers.
      pinnedRowContainers: this._pinnedRowsRenderer.getInteractionRoots(),
      onHeaderMouseDown: (e) => this._columnInteractionRenderer.onHeaderMouseDown(e),
      onHeaderContextMenu: (e) => this._headerInteractionHandler.onHeaderContextMenu(e),
      onHeaderDoubleClick: (e) => this._columnInteractionRenderer.onHeaderDoubleClick(e),
      onCellMouseDown: (e) => this._selectionRenderer.onCellMouseDown(e),
      onCellClick: (e) => this._selectionRenderer.onCellClick(e),
      onCellDoubleClick: (e) => this._selectionRenderer.onCellDoubleClick(e),
      onBodyContextMenu: (e) => this._bodyMenuOpener?.onBodyContextMenu(e),
      onColumnResizeMouseMove: (e) => this._columnInteractionRenderer.onColumnResizeMouseMove(e),
      onColumnDragMouseMove: (e) => this._columnInteractionRenderer.onColumnDragMouseMove(e),
      onCellMouseMove: (e) => this._selectionRenderer.onCellMouseMove(e),
      onColumnResizeMouseUp: () => this._columnInteractionRenderer.onColumnResizeMouseUp(),
      onColumnDragMouseUp: () => this._columnInteractionRenderer.onColumnDragMouseUp(),
      onCellMouseUp: (e) => this._selectionRenderer.onCellMouseUp(e),
      shouldSuppressClick: () => this._columnInteractionRenderer.consumeSuppressClick(),
      onClick: (e) => this._headerInteractionHandler.onDocumentClick(e),
      onKeyDown: (e) => this._onKeyDown(e),
      onRootFocus: () => this._onRootFocus(),
      // Touch / pen gestures (renderer/interaction/touchGestures.ts).
      isFillHandleTarget: (target) => this._fillHandle.isHandleTarget(target),
      isFillDragging: () => this._fillHandle.isDragging(),
      onFillTouchMove: (target) => this._fillHandle.updateDrag(this._selectionRenderer.getCellLocation(target)),
      onFillCancel: () => this._fillHandle.cancelDrag(),
      isRowDragHandleTarget: (target) => this._rowDrag.isHandleTarget(target),
      onRowDragTouchStart: (e) => this._rowDrag.beginPress(e.target, e.clientX, e.clientY),
      onRowDragTouchMove: (e) => this._rowDrag.move(e.clientX, e.clientY),
      onRowDragTouchEnd: () => this._rowDrag.release(),
      onRowDragCancel: () => this._rowDrag.cancel("interrupted"),
      isColumnResizing: () => this._columnInteractionRenderer.isResizing(),
      onColumnDragCancel: () => this._columnInteractionRenderer.cancelColumnDrag(),
    });
    this._columnLayoutRenderer = new ColumnLayoutRenderer({
      core: this.core,
      root: this.root,
      bodyFrame: bodyWrapper.bodyFrame,
      bodyScroller: () => bodyWrapper.body,
      // Probed inside the grid, not on document.body: the grid's scrollers sit under different
      // rules than the page around them, so a probe outside it measures the wrong scrollbar.
      verticalScrollbarGutter: () => measureVerticalScrollbarGutter(this.root),
      rowPool: () => this._rowPool,
      leadingViewport: bodyWrapper.leadingViewport,
      leftViewport: bodyWrapper.leftViewport,
      centerViewport: bodyWrapper.centerViewport,
      rightViewport: bodyWrapper.rightViewport,
      leadingSpacer: bodyWrapper.leadingSpacer,
      leftSpacer: bodyWrapper.leftSpacer,
      centerSpacer: bodyWrapper.centerSpacer,
      rightSpacer: bodyWrapper.rightSpacer,
      leadingHeader: headerRefs.leading,
      leftHeader: headerRefs.left,
      centerHeader: headerRefs.center,
      rightHeader: headerRefs.right,
      headerWrapper: headerRefs.wrapper,
      floatingFilterSections: headerRefs.floating,
      hScrollContainer: horizontalScroll.container,
      hScrollLeadingParent: horizontalScroll.leadingParent,
      hScrollLeftParent: horizontalScroll.leftParent,
      hScrollParent: horizontalScroll.centerParent,
      hScrollRightParent: horizontalScroll.rightParent,
      hScrollerLeft: horizontalScroll.leftScroller,
      hScroller: horizontalScroll.centerScroller,
      hScrollerRight: horizontalScroll.rightScroller,
      aggregateLeading: aggregateRefs.leading,
      aggregateLeadingCells: () => this._aggregateLeadingCells,
      aggregateLeft: aggregateRefs.left,
      aggregateLeftCells: () => this._aggregateLeftCells,
      aggregateCenterRow: () => this._aggregateRowRenderer.getCenterRow(),
      aggregateCenterCells: () => this._aggregateCells,
      aggregateRight: aggregateRefs.right,
      aggregateRightCells: () => this._aggregateRightCells,
      updateVerticalScrollLayout: () => this._bodyViewportRenderer.recomputeView(),
      updatePinnedRowsLayout: () => this._pinnedRowsRenderer.updateLayout(),
      afterColumnWidths: () => {
        // A width change (resize drag, autosize, flex) moves columns in or out of the viewport
        // without a pool rebuild.
        this._bodyWindowRenderer?.syncColumns();
        this._bodyWindowRenderer?.refreshFullWidthWidths();
        this._followAnchoredCells();
      },
      syncFlexViewport: () => this._syncFlexViewport(),
    });
    this._pinnedSectionLayoutRenderer = new PinnedSectionLayoutRenderer({
      root: this.root,
      leftHeader: headerRefs.left,
      rightHeader: headerRefs.right,
      hScrollLeftParent: horizontalScroll.leftParent,
      hScrollRightParent: horizontalScroll.rightParent,
      leftSpacer: bodyWrapper.leftSpacer,
      rightSpacer: bodyWrapper.rightSpacer,
      aggregateLeft: aggregateRefs.left,
      aggregateRight: aggregateRefs.right,
      floatingLeft: headerRefs.floating.left,
      floatingRight: headerRefs.floating.right,
      // Observed next to the root: toolbar, sheet tabs and pagination resize the body inside a
      // fixed root, and every step below depends on the body's size, not the root's.
      body: bodyWrapper.body,
      // The grid's ONE resize path, after the clamp. Order matters: the strip decides the body's
      // height, which decides the vertical scrollbar (recomputeView) and the pool; full-width rows
      // and bands size from the sections the steps before them settled; the ActionFrame follows
      // its cell last. Every step writes nothing when its inputs are unchanged, so the observer's
      // re-entry after the strip toggles settles in one pass.
      onResize: () => {
        // A root attached while its container was still detached resolves an inherited direction
        // here, the first time it has a size — i.e. once it is in a document.
        void this.rtl;
        this._columnLayoutRenderer.updateScrollStrip();
        // paginationAutoPageSize sizes pages from the body's height (the strip has just settled
        // it). The footer's own height does not depend on the page size, so re-paging here cannot
        // feed back into another resize; the core re-pages only when the row count that fits moves.
        // Under domLayout "autoHeight" the body's height FOLLOWS the page size, so it cannot decide it.
        if (this.core.options.domLayout !== "autoHeight") {
          this.core.setPageViewportHeight(bodyWrapper.body.clientHeight);
        }
        this._bodyViewportRenderer.recomputeView();
        // Before the core's first viewportChanged there is no pool to resize; that event sizes it.
        if (this._poolSize > 0) this._maybeUpdatePoolSize();
        // A wider or narrower centre section shows more or fewer columns.
        this._bodyWindowRenderer?.syncColumns();
        this._bodyWindowRenderer?.refreshFullWidthWidths();
        this._pinnedRowsRenderer.updateLayout();
        this._followAnchoredCells();
        // Last: a wider or narrower centre re-shares the flex columns (a no-op without any), and
        // the width pass that starts runs every step above again over the new widths.
        this._syncFlexViewport();
      },
    });
    this._scrollSyncRenderer = new GridScrollSyncRenderer({
      body: bodyWrapper.body,
      leadingSpacer: bodyWrapper.leadingSpacer,
      leftSpacer: bodyWrapper.leftSpacer,
      centerSpacer: bodyWrapper.centerSpacer,
      rightSpacer: bodyWrapper.rightSpacer,
      hScrollLeft: horizontalScroll.leftSpacer,
      hScrollCenter: horizontalScroll.centerSpacer,
      hScrollRight: horizontalScroll.rightSpacer,
      leftHeader: headerRefs.left,
      centerHeader: headerRefs.center,
      rightHeader: headerRefs.right,
      aggregateLeft: aggregateRefs.left,
      aggregateCenter: aggregateRefs.center,
      aggregateRight: aggregateRefs.right,
      floatingLeft: headerRefs.floating.left,
      floatingCenter: headerRefs.floating.center,
      floatingRight: headerRefs.floating.right,
      onHorizontalSync: (left, center, right) => {
        this._pinnedRowsRenderer.syncHorizontal(left, center, right);
        // Column virtualization: the centre's rendered columns follow its scroll offset, through the
        // same frame-batched window update the vertical scroll uses (the echoes coalesce into it).
        this._scrollSyncRenderer.scheduleWindowUpdate(bodyWrapper.body);
        // The ActionFrame popover is position: fixed; horizontal scroll moves its cell under it.
        this._followAnchoredCells();
      },
      // The body's vertical scroll and the centre section's horizontal offset, reported once per
      // movement: the header, scrollbar strip and centre section echo each other's scrollLeft, so
      // a tick that moved neither offset is one of those echoes and is dropped.
      onScroll: () => {
        const top = bodyWrapper.body.scrollTop;
        // Pixels from the inline-START edge (≥ 0 in either direction; an RTL scroller's own
        // scrollLeft runs negative), which is what bodyScroll's scrollLeftPx documents.
        const left = scrollStart(bodyWrapper.centerSpacer, this.rtl);
        const last = this._lastBodyScroll;
        const vertical = top !== last.top;
        const horizontal = left !== last.left;
        if (!vertical && !horizontal) return;
        this._lastBodyScroll = { top, left };
        this.core.emit("bodyScroll", {
          scrollTopPx: top,
          scrollLeftPx: left,
          direction: vertical && horizontal ? "both" : vertical ? "vertical" : "horizontal",
        });
      },
      onWindowUpdate: (scrollSrc) => {
        this._bodyWindowRenderer.update(false, scrollSrc);
        this._pinnedRowsRenderer.render(scrollSrc.scrollTop);
        this._pinnedRowsRenderer.syncHorizontal(
          bodyWrapper.leftSpacer.scrollLeft,
          bodyWrapper.centerSpacer.scrollLeft,
          bodyWrapper.rightSpacer.scrollLeft,
        );
        // Keep a persistent ActionFrame pinned to its (possibly recycled) cell across scroll. Runs
        // after the sticky render above, so a mirror rebuilt this frame is the one re-stamped.
        this._followAnchoredCells();
      },
    });
    this._bodyWindowRenderer = new BodyWindowRenderer({
      core: this.core,
      rowPool: () => this._rowPool,
      body: bodyWrapper.body,
      centerSpacer: bodyWrapper.centerSpacer,
      leadingViewport: bodyWrapper.leadingViewport,
      leftViewport: bodyWrapper.leftViewport,
      centerViewport: bodyWrapper.centerViewport,
      rightViewport: bodyWrapper.rightViewport,
      serverSidePendingRangeKeys: this._serverSidePendingRangeKeys,
      setStartIndex: (startIndex) => {
        this._startIndex = startIndex;
      },
      renderCell: (cell, row, col, cellRendererMap, viewIndex, rowNumber, rowPresentation) =>
        this._bodyCellRenderer.renderCell(
          cell, row, col, cellRendererMap, viewIndex, rowNumber, "data", rowPresentation,
        ),
      renderFullWidthCell: (slot, row, viewIndex, rowNumber, rowPresentation) =>
        this._bodyCellRenderer.renderFullWidthCell(
          slot.fullWidthCellEl, row, slot.cellRendererInstances, viewIndex, rowNumber, rowPresentation,
        ),
      clearFullWidthCell: (slot) => this._bodyCellRenderer.clearFullWidthCell(slot.fullWidthCellEl, slot.cellRendererInstances),
      releaseCellRenderers: (slot) => this._bodyCellRenderer.releaseColumnRenderers(
        [...(slot.leadingCellEls ?? []), ...slot.leftCellEls, ...slot.cellEls, ...slot.rightCellEls],
        slot.cellRendererInstances,
      ),
      applyCellStateToSlot: (slot, viewIndex) => {
        this._selectionRenderer.applySelectionToSlot(slot, viewIndex);
        this._findHighlightRenderer.applyToSlot(slot, viewIndex);
      },
      rtl: () => this.rtl,
      keepCenterColumns: () => {
        const keep: number[] = [];
        const colId = this._cellEditRenderer?.getBodyEditColumnId();
        const meta = colId ? this._leafColumnLookup.get(colId) : undefined;
        if (meta?.section === "center") keep.push(meta.localIndex);
        // An autoHeight column decides its rows' heights, so it is measured wherever it scrolls.
        const leaves = this.core.getColumnModel().getCenterLeaves();
        for (let i = 0; i < leaves.length; i++) if (leaves[i].autoHeight) keep.push(i);
        return keep;
      },
      reconcileCenter: (slot, cols) => this._bodyRowPoolRenderer.reconcileCenter(slot, cols),
      restoreFillHandle: () => this._fillHandle.restoreHandle(),
      onContentHeightChanged: () => {
        this._bodyViewportRenderer.recomputeView();
        this._pinnedRowsRenderer?.refreshRowHeights();
      },
    });
    // A web font arriving after the first paint re-wraps every autoHeight cell.
    (document as Document & { fonts?: FontFaceSet }).fonts?.addEventListener?.("loadingdone", this._onFontsLoaded);

    this._paginationRenderer = new PaginationRenderer({
      core: this.core,
      root: this.root,
      resetScrollPosition: () => this._bodyViewportRenderer.resetScrollPosition(),
      setAggregateScope: (scope) => this._aggregateModelController.setAggregateScope(scope),
      hasSheetTabs: () => this._sheetsRenderer?.isEnabled() === true,
      menuRenderer: this._menuRenderer,
      // The sheet strip's "+" takes its turn in the footer's ladder: it is the last control the
      // footer gives up, and the overflow menu offers the action once the button is gone. Read
      // through callbacks because the sheets renderer is constructed after this one.
      sheetAdd: {
        canAdd: () => this._sheetsRenderer?.canAddPivotSheet() === true,
        add: () => this._sheetsRenderer?.addPivotSheetFromMenu(),
        setDisplaced: (displaced) => this._sheetsRenderer?.setAddButtonDisplaced(displaced),
      },
    });
    this._bodyPoolSizer = new BodyPoolSizer({
      core: this.core,
      rowHeight: () => this.rowHeight,
      height: () => this.height,
      getContainerEl: () => this._rootAttachmentRenderer.getContainerEl(),
      body: bodyWrapper.body,
      headerWrapper: headerRefs.wrapper,
      hScrollContainer: horizontalScroll.container,
      paginator: this._paginationRenderer.getElement(),
      getAggregateRowHeight: () => this._getAggregateRowHeight(),
    });
    // this.buildPaginationControls();

    this._leafColumns = [];
    this._leafColumnLookup = new Map();
    this._leftLeafOrder = [];
    this._centerLeafOrder = [];
    this._rightLeafOrder = [];

    // Overlays
    this._loadingOverlayRenderer = new LoadingOverlayRenderer(this.root, this.core.options.loadingMessage);
    this._noRowsOverlayRenderer = new NoRowsOverlayRenderer(this.root);

    this._toolbarOptions = this.core.getOptions().toolbar;
    this._toolbarRenderer = new GridToolbarRenderer({
      core: this.core,
      api: this.api,
      root: this.root,
      menuRenderer: this._menuRenderer,
      options: this.core.getOptions().toolbar,
      savedViews: this.core.getOptions().savedViews,
      exportCSV: options => this._exportRenderer.exportCSV(options),
      exportExcel: options => this._exportRenderer.exportExcelFromUi(options),
    });
    // Sheet tabs live in the footer's left zone; the pagination renderer owns the footer element
    // and keeps that zone intact across its own rebuilds.
    this._sheetsRenderer = new SheetsRenderer({
      core: this.core,
      api: this.api,
      host: this._paginationRenderer.getTabsZone(),
      menuRenderer: this._menuRenderer,
      options: this.core.getOptions().sheets,
      onEnabledChange: () => this._paginationRenderer.refreshVisibility(),
      onActiveTabChange: () => this._applyGridLabel(),
      // Resolved at call time: the column panel is constructed after this renderer.
      openColumnPanel: () => this._columnPanelRenderer?.openPanel(),
    });
    // Pivot-mode hint for the "no value columns" empty state: pivot on, but no aggregates chosen,
    // so the header shows only the group column. Points at the action that adds values.
    this._pivotHintEl = div("pte-header-pivot-hint");
    this._pivotHintEl.textContent = this.core.options.pivotNoValuesMessage;
    headerRefs.wrapper.appendChild(this._pivotHintEl);
    const updatePivotHint = () => {
      this._pivotHintEl.classList.toggle(
        "visible",
        this.core.getPivotMode()
          && this.core.getAggregateModel().length === 0
          // Nothing configured at all = the blank canvas: no header to hint under, and the
          // empty-state overlay already says what to do (see emptyMessage).
          && !this.core.isPivotUnconfigured(),
      );
    };
    updatePivotHint();
    this._pivotHintDisposers = [
      this.core.on("pivotChanged", updatePivotHint),
      this.core.on("aggregateChanged", updatePivotHint),
      // Row groups are the third role the blank-canvas test reads, and they arrive as a column
      // change rather than a pivot one — adding the first group turns the canvas into a hint.
      this.core.on("columnsChanged", updatePivotHint),
    ];

    // This zero-height host participates in the root's column flow immediately after the header.
    // Its absolutely-positioned child can overlay the rows below the header without measuring
    // detached DOM or being clipped by the header.
    this._quickFilterFloatingHost = div("pte-quick-filter-floating-host");
    headerRefs.wrapper.insertAdjacentElement("afterend", this._quickFilterFloatingHost);
    // Quick filter (global search). Only mounted when enabled and the model is client-side. The
    // toolbar is constructed first because it may provide the widget's alternative host.
    this._quickFilterOptions = this.core.getOptions().quickFilter;
    this._buildQuickFilterWidget();
    this._columnPanelRenderer = new ColumnPanelRenderer({
      core: this.core,
      root: this.root,
      options: this.core.getOptions().columnPanel,
      onLayoutChange: () => {
        // Opening changes the flex content width. Re-apply the current column boxes and viewport
        // window after the browser has resolved that docked width.
        requestAnimationFrame(() => {
          this._maybeUpdatePoolSize();
          this._columnLayoutRenderer?.updateColumnWidths();
          this._bodyWindowRenderer?.update(true, undefined);
        });
      },
      toolbar: this._toolbarRenderer,
      menuCoordinator,
      menuRenderer: this._menuRenderer,
    });
    menuCoordinator.setColumnPanelTarget({
      openColumnPanel: () => this._columnPanelRenderer.openPanel(),
    });

    // Create a pooled set of row nodes
    // this._poolSize = this._bodyPoolSizer.computePoolSize(...);
    this._rowPool = []; // [{ rowEl, cellEls[], rowIndexEl? }]
    // this._buildHeaderDOM();
    // this._buildRowPool();

    // Events
    this._pinnedSectionLayoutRenderer.bind();
    this._scrollSyncRenderer.bind();
    this._interactionEventBinder.bind();
    if (this.core.options.rowHover) this._bodyRowHoverRenderer.bind();
    if (this.core.options.columnHover) this._bodyColumnHoverRenderer.bind();
    if (resolveTooltipOptions(this._tooltipOptions).enabled) this._bodyTooltipRenderer.bind();
    this._actionFrameRenderer.bind();

    // initial
    // requestAnimationFrame(() => this._maybeUpdatePoolSize());
    // this._bodyViewportRenderer.recomputeView();
    // this._columnLayoutRenderer.updateColumnWidths();
    // this._bodyWindowRenderer.update(true, undefined);
    this._coreEventBinder.bind();
  }

  attach(container: HTMLElement) {
    this._rootAttachmentRenderer.attach(container);
    // Resolve an inherited direction now that the root can compute one (and write it on the root).
    void this.rtl;
    this._injectStyles();
  }

  /**
   * Deliver the base stylesheet to whichever root this grid ended up in. Runs
   * after attach so `getRootNode()` can see the real context — a shadow tree
   * needs its own copy, since document styles do not cross the boundary.
   */
  private _injectStyles() {
    const options = this.core.getOptions();
    if (options.suppressStyleInjection) return;
    const target = resolveStyleTarget(this.root);
    if (!target) return;
    injectGridStyles(target, { nonce: options.styleNonce });
  }

  detach() {
    this._rootAttachmentRenderer.detach();
  }

  private _flexSyncing = false;
  private _flexSyncScheduled = false;
  private _destroyedForFlex = false;

  /**
   * Report the centre viewport width to the core for `ColDef.flex` columns (core re-shares them and,
   * when a width moved, emits the `columnWidthsChanged` whose width pass calls back in here). Read
   * only while a centre column has a flex weight, so grids without flex never force a layout read
   * for it. Re-entrant calls from that nested pass are dropped; instead the outer call re-reads the
   * width until it stops moving (the pass can toggle the scrollbar strip, and with it the vertical
   * scrollbar's gutter). Bounded, so a layout that never settles cannot spin.
   */
  private _syncFlexViewport(): void {
    if (this._flexSyncing || this._destroyedForFlex || !this.core) return;
    const model = this.core.getColumnModel();
    if (!model.getCenterLeaves().some(col => col.getFlex() != null)) return;
    const spacer = this._bodyViewportRenderer?.getRefs().centerSpacer;
    if (!spacer) return;
    this._flexSyncing = true;
    try {
      for (let i = 0; i < 3; i++) {
        const before = model.getCenterLeaves().map(col => col.computedWidth).join();
        // clientWidth ROUNDS a fractional box (a 812.5px centre reads 813), and a flex layout one
        // pixel wider than the box overflows it by half a pixel: floor the real width instead.
        const rectWidth = spacer.getBoundingClientRect().width;
        const width = rectWidth > 0 ? Math.min(spacer.clientWidth, Math.floor(rectWidth)) : spacer.clientWidth;
        this.core.setFlexViewportWidth(width);
        if (model.getCenterLeaves().map(col => col.computedWidth).join() === before) break;
      }
    } finally {
      this._flexSyncing = false;
    }
  }

  private _scheduleFlexViewportSync(): void {
    if (this._flexSyncScheduled) return;
    this._flexSyncScheduled = true;
    queueMicrotask(() => {
      this._flexSyncScheduled = false;
      this._syncFlexViewport();
    });
  }

  /** Switch between the two `domLayout` modes on a live grid. */
  private _applyDomLayout(): void {
    const autoHeight = this.core.options.domLayout === "autoHeight";
    this.root.classList.toggle("pte-dom-auto-height", autoHeight);
    this._warnAutoHeightConflicts();
    // The body stops (or starts) scrolling: the window restarts at the top and the pool resizes
    // to the new body height (the ResizeObserver follows up once the layout settles).
    const body = this._bodyViewportRenderer?.getRefs().body;
    if (autoHeight && body) body.scrollTop = 0;
    this._bodyViewportRenderer?.recomputeView();
    if (this._poolSize > 0) this._maybeUpdatePoolSize();
  }

  private _autoHeightWarned = false;
  private _warnAutoHeightConflicts(): void {
    if (this._autoHeightWarned || this.core.options.domLayout !== "autoHeight") return;
    if (!this.core.isPaginationAutoPageSize()) return;
    this._autoHeightWarned = true;
    console.warn("paginationAutoPageSize is ignored under domLayout \"autoHeight\": the grid's height follows its rows, so it cannot decide the page size.");
  }

  _maybeUpdatePoolSize(params?: GridEventViewportChangedParams) {
    const rowHeightPx = params?.rowHeightPx ?? this.core.getOptions().rowHeight ?? this.rowHeight;
    const overscanRowCount = params?.overscanRowCount ?? this.core.getOptions().overscanRowCount ?? 0;
    this.rowHeight = rowHeightPx;
    // The pool must hold every row one viewport can show, so with `getRowHeight` it is sized for
    // the shortest row in the view.
    const poolRowHeight = this.core.rowHeights.isUniform() ? rowHeightPx : this.core.rowHeights.minHeight();
    const poolSize = this._bodyPoolSizer.computePoolSize(poolRowHeight, overscanRowCount);
    if (poolSize === this._poolSize) return;
    this._poolSize = poolSize;
    this._rebuildRowPool();
    this._columnLayoutRenderer.updateColumnWidths();
    this._bodyWindowRenderer.update(true, undefined);
    this.buildPaginationControls();
  }

  // ---------------- Public API ----------------
  togglePagination(pagination: boolean) {
    this._paginationRenderer.togglePagination(pagination);
  }

  setPaginationControls(options: GridOptions["paginationControls"]) {
    this._paginationRenderer.setPaginationControls(options);
  }

  setStatusBarOptions(options: GridOptions["statusBar"]) {
    this.core.options.statusBar = options;
    this._paginationRenderer.setStatusBar(options);
  }

  // Build (or skip building) the quick-filter widget from the currently-stored options. A prior
  // widget, if any, must be destroyed by the caller first. `restore` carries live search state
  // across a rebuild. The widget is mounted whenever it is enabled, on either row model: under the
  // server-side model the search text travels to the server as `request.quickFilter`.
  private _buildQuickFilterWidget(restore?: QuickFilterRestoreState, restoreFocus = false): void {
    const inToolbar = resolveGridToolbarOptions(this._toolbarOptions).quickFilter;
    const widget = new QuickFilterWidget({
      core: this.core,
      focusGrid: () => this.root.focus(),
      root: inToolbar ? this._toolbarRenderer.getQuickFilterHost() : this._quickFilterFloatingHost,
      options: inToolbar && !this._quickFilterOptions ? true : this._quickFilterOptions,
      presentation: inToolbar ? "toolbar" : "floating",
      restore,
    });
    if (widget.isEnabled()) {
      this._quickFilterWidget = widget;
      // A rebuild can happen before a pending debounce fires. Preserve the visible value as the
      // authoritative state instead of silently reverting the rows to the last committed query.
      // The behavior is re-committed on the same terms: the rebuilt widget may have taken a newly
      // configured `behavior`, and the core would otherwise keep filtering (or highlighting) under
      // the old one.
      const behavior = widget.getBehavior();
      if (restore
        && (this.core.getQuickFilterText() !== restore.text
          || this.core.getQuickFilterBehavior() !== behavior)) {
        this.core.dispatch({
          type: "quickFilterSet",
          text: restore.text,
          matchMode: restore.matchMode,
          caseSensitive: restore.caseSensitive,
          behavior,
        });
      }
      if (restoreFocus) widget.restoreFocus();
    } else {
      widget.destroy();
      this._quickFilterWidget = undefined;
      // No widget means no way to see or clear a filter — so a config that disables the quick filter
      // must not leave rows silently hidden by a previously-active search.
      if (this.core.getQuickFilterText() !== "") {
        this.core.dispatch({ type: "quickFilterSet", text: "" });
      }
      if (restoreFocus) this.root.focus();
    }
  }

  // Reconfigure the quick filter at runtime without remounting the grid. Because the widget builds
  // its DOM (popover, layout rows, indicator pill) and resolves its options once at construction,
  // a config change is applied by tearing the widget down and rebuilding it in place — carrying the
  // live search state over so an active filter isn't disturbed. This also handles the
  // enabled↔disabled transitions.
  /** Reconfigure tooltips live (mode, interactivity, delays, enable/disable) without remounting.
   * Any visible tooltip is dismissed so the next hover picks up the new config. */
  setTooltipOptions(options: boolean | TooltipOptions | undefined) {
    this._tooltipOptions = options;
    // Keep the mirrored value on core.options in sync so anything reading it there agrees.
    (this.core.options as { tooltip: boolean | TooltipOptions | undefined }).tooltip = options;
    this._bodyTooltipRenderer.hideNow();
    if (resolveTooltipOptions(options).enabled) {
      this._bodyTooltipRenderer.bind();
    } else {
      this._bodyTooltipRenderer.unbind();
    }
  }

  setQuickFilterOptions(options: boolean | QuickFilterOptions | undefined) {
    this._quickFilterOptions = options;
    const restoreFocus = this._captureQuickFilterFocusIntent();
    const restore = this._quickFilterWidget?.captureState();
    this._quickFilterWidget?.destroy();
    this._quickFilterWidget = undefined;
    this._buildQuickFilterWidget(restore, restoreFocus);
  }

  setColumnPanelOptions(options: boolean | ColumnPanelOptions | undefined) {
    (this.core.options as { columnPanel: boolean | ColumnPanelOptions | undefined }).columnPanel = options;
    this._columnPanelRenderer.setOptions(options);
  }

  setToolbarOptions(options: GridToolbarOptions | undefined) {
    const wasInToolbar = resolveGridToolbarOptions(this._toolbarOptions).quickFilter;
    const willBeInToolbar = resolveGridToolbarOptions(options).quickFilter;
    const restore = wasInToolbar !== willBeInToolbar
      ? this._quickFilterWidget?.captureState()
      : undefined;
    const restoreFocus = wasInToolbar !== willBeInToolbar
      && this._captureQuickFilterFocusIntent();
    if (wasInToolbar !== willBeInToolbar) {
      this._quickFilterWidget?.destroy();
      this._quickFilterWidget = undefined;
    }
    this._toolbarOptions = options;
    (this.core.options as { toolbar: GridToolbarOptions }).toolbar = options ?? {};
    this._toolbarRenderer.setOptions(options);
    if (wasInToolbar !== willBeInToolbar) this._buildQuickFilterWidget(restore, restoreFocus);
  }

  private _captureQuickFilterFocusIntent(): boolean {
    const restoreFocus =
      this._quickFilterFocusRestorePending || (this._quickFilterWidget?.containsFocus() ?? false);
    if (restoreFocus && !this._quickFilterFocusRestorePending) {
      this._quickFilterFocusRestorePending = true;
      queueMicrotask(() => {
        this._quickFilterFocusRestorePending = false;
      });
    }
    return restoreFocus;
  }

  setSheetsOptions(options: GridOptions["sheets"]) {
    this._sheetsRenderer.setOptions(options);
    this._paginationRenderer.refreshVisibility();
  }

  setSavedViewsOptions(options: SavedViewsOptions | undefined) {
    (this.core.options as { savedViews: SavedViewsOptions | undefined }).savedViews = options;
    this._toolbarRenderer.setSavedViewsOptions(options);
  }

  setPinnedRowOptions(options: {
    pinnedTopRowData?: any[];
    pinnedBottomRowData?: any[];
    isRowPinned?: import("../interfaces/gridOptions").GridOptions["isRowPinned"];
    groupRowsSticky?: boolean;
  }) {
    this._pinnedRowsRenderer.setOptions(options);
  }

  /** Reconfigure row selection and its utility column while retaining this renderer/core/API. */
  setRowSelectionOptions(options: import("../interfaces/gridOptions").GridOptions["rowSelection"]) {
    this.core.setRowSelectionOptions(options);
    this._refreshAriaCounts();
  }

  /** Apply the non-structural grid options that the React wrapper supports declaratively at runtime. */
  setRuntimeOptions(options: RuntimeGridOptions) {
    const previous = { ...this.core.options };
    // An overlay message passed as undefined means "back to the default", as it does at creation.
    options = {
      ...options,
      loadingMessage: options.loadingMessage ?? this.core.getLocaleText("loading"),
      noRowsMessage: options.noRowsMessage ?? this.core.getLocaleText("noRows"),
    };
    this.core.setRuntimeOptions(options);

    if (previous.loadingMessage !== options.loadingMessage) {
      this._loadingOverlayRenderer.setMessage(options.loadingMessage);
    }
    // The empty-state text is chosen per empty report; re-run it so a grid already showing the
    // overlay picks up the new wording now rather than on its next data change.
    if (previous.noRowsMessage !== options.noRowsMessage && this._noRowsOverlayRenderer.getEmpty()) {
      this.setEmpty(true);
    }

    if (previous.rowHover !== options.rowHover) {
      if (options.rowHover) this._bodyRowHoverRenderer.bind();
      else this._bodyRowHoverRenderer.destroy();
    }
    if (previous.columnHover !== options.columnHover) {
      if (options.columnHover) this._bodyColumnHoverRenderer.bind();
      else this._bodyColumnHoverRenderer.destroy();
    }

    this.root.classList.toggle("pte-text-selection", options.cellSelection === "text");
    this.root.classList.toggle("pte-column-buttons-on-hover", options.showColumnButtonsOnHover);
    if (previous.domLayout !== this.core.options.domLayout) this._applyDomLayout();

    if (previous.ariaLabel !== options.ariaLabel || previous.ariaLabelledBy !== options.ariaLabelledBy) {
      this._applyGridLabel();
    }
    // Column selection is one of the routes that makes the grid multi-selectable.
    if (previous.columnSelection !== options.columnSelection
      || previous.cellSelection !== options.cellSelection
      || previous.rangeSelection !== options.rangeSelection) {
      this._refreshAriaCounts();
    }

    const rowPaintChanged =
      previous.zebraRows !== options.zebraRows
      || previous.getRowClass !== options.getRowClass
      || previous.getRowStyle !== options.getRowStyle
      || previous.getRowPresentation !== options.getRowPresentation;
    // isRowDraggable decides which rows paint a row-drag grip.
    if (rowPaintChanged || previous.isRowDraggable !== options.isRowDraggable) this.refreshRowPresentation();

    // The fill handle's grip is painted with the selection, and a gesture in flight under a
    // configuration that no longer allows it is abandoned rather than completed.
    const fillChanged = previous.fillHandle !== options.fillHandle
      || previous.rangeSelection !== options.rangeSelection
      || previous.cellSelection !== options.cellSelection;
    if (fillChanged) this._fillHandle.cancelDrag();
    // A row drag in flight is NOT cancelled by a change to the row-drag options: the dragged rows
    // are fixed at drag start and the drop reads rowDragManaged when it happens. The bindings
    // re-send these options on every render (an inline `isRowDraggable` arrow is a new function
    // each time, and a handler that sets state from rowDragStart re-renders mid-drag), so
    // cancelling here interrupted every drag in a typical React app.

    // The floating filter row adds or removes a header row: the header (and its height budget)
    // rebuilds, the widths re-flow into the new sections, and every body row's aria-rowindex shifts
    // by one, so the window repaints and the counts follow.
    if (previous.floatingFilter !== options.floatingFilter) {
      this._buildHeaderDOM("floatingFilter");
      this._columnLayoutRenderer.updateColumnWidths();
      this._maybeUpdatePoolSize();
      this._bodyWindowRenderer.update(true, undefined);
      this._refreshAriaCounts();
    }
    if (previous.highlightActiveCell !== options.highlightActiveCell || fillChanged) {
      this._selectionRenderer.refreshSelectionStyles();
    }
    if (previous.bodyContextMenu !== options.bodyContextMenu && options.bodyContextMenu === false) {
      this._menuRenderer.close(0);
    }
  }

  /**
   * `api.refreshCells` / `api.redrawRows`: repaint the rendered cells of the given rows (undefined =
   * every rendered row) and columns (undefined = every column, by visible-leaf instance id). With
   * `rebuild` each affected custom renderer instance is destroyed first, so it is created afresh
   * instead of refreshed. The frozen bands and sticky mirrors are small and rebuilt whole, so they
   * are re-rendered when any targeted row could be in one (a band row, or a group row a sticky
   * mirror may be showing) — always when no rows are named.
   */
  refreshRenderedCells(rowIds: Set<string> | undefined, colInstanceIds: Set<string> | undefined, rebuild: boolean) {
    this._bodyTooltipRenderer.hideNow();
    this._refreshCellsForColumns(colInstanceIds ? [...colInstanceIds] : [], "data", { rowIds, rebuild });
    const rowModel = this.core.getRowModel();
    const touchesBands = !rowIds || [...rowIds].some(id =>
      this.core.getDisplayedPinnedRowRef(id) != null || rowModel.getRowNode(id)?.isGroup === true);
    if (touchesBands) this._pinnedRowsRenderer.render(undefined, true);
  }

  /** The page-relative view-index range of the body's rendered window (overscan included). */
  getRenderedRange(): { first: number; last: number } | null {
    if (!this._rowPool || this._rowPool.length === 0) return null;
    const total = this.core.getRowModel().getViewCount();
    const first = this._startIndex;
    const last = Math.min(total, first + this._rowPool.length) - 1;
    return last >= first ? { first, last } : null;
  }

  /**
   * `api.flashCells`: highlight the live element of each targeted cell — a band row's cell in its
   * band, a docked group row's sticky mirror, else the pooled body cell (a full-width row only
   * through its host, which carries the nominal column). Cells not rendered are skipped.
   */
  flashRenderedCells(params: {
    rowIds?: Set<string>;
    colInstanceIds?: Set<string>;
    flashMs: number;
    fadeMs: number;
  }) {
    const model = this.core.getColumnModel();
    const colIdxs: number[] = [];
    for (const col of model.getLeaves()) {
      if (col.isLeadingUtilityColumn()) continue;
      if (params.colInstanceIds && !params.colInstanceIds.has(col.instanceID)) continue;
      const meta = model.leafColumnLookup.get(col.instanceID);
      if (meta) colIdxs.push(meta.globalIndex);
    }
    if (colIdxs.length === 0) return;
    const rowIds = params.rowIds ? [...params.rowIds] : this.api.getRenderedNodes().map(node => String(node.id));
    const body = this._bodyViewportRenderer.getRefs().body;
    const flashed = new Set<HTMLElement>();
    for (const rowId of rowIds) {
      const band = this.core.getDisplayedPinnedRowRef(rowId);
      for (const colIdx of colIdxs) {
        const el = band
          ? this._pinnedRowsRenderer.findCellElement(band.position, band.rowIndex, colIdx)
          : findLiveCellElement(this.core, body, rowId, colIdx);
        // A full-width host answers for every column of its row; flash it once.
        if (!el || flashed.has(el)) continue;
        flashed.add(el);
        this._cellFlasher.flash(el, params.flashMs, params.fadeMs);
      }
    }
  }

  /** Repaint visible body rows and rebuild pinned/sticky bands from fresh row defaults. */
  refreshRowPresentation() {
    this._bodyTooltipRenderer.hideNow();
    this._bodyWindowRenderer.update(true, undefined);
    this._pinnedRowsRenderer.render(undefined, true);
  }

  // Grid-level keydown. The listener is bound to the grid root (see GridInteractionEventBinder), so
  // this only fires when focus is inside the grid — the same rule that lets selection preempt Ctrl+A.
  // Ctrl/Cmd+F is claimed here (preventing the browser's native find) to summon the quick filter,
  // then everything else falls through to selection/keyboard navigation.
  _onKeyDown(e: KeyboardEvent) {
    this._keyboardRouter.handleKeyDown(e);
  }

  /**
   * Build the keyboard router: the scope chain, then every subsystem's bindings.
   *
   * The chain replaces what used to be the order of `if`s in `_onKeyDown`. Two scopes are blocking
   * because their owner takes the whole keyboard: an open cell editor (Enter/Tab/Escape/arrows are
   * the editor's), and any embedded form control — column filter inputs, the filter type/op
   * `<select>`, join radios, the quick-filter box — whose keydowns bubble to the root and would
   * otherwise have Arrows, Home/End and Backspace/Delete stolen by grid navigation, leaving fields
   * that can be typed into but never edited or cleared.
   *
   * `headerCursor` is not blocking: a key with no header meaning still reaches the grid's own
   * chords. It is gated on the event originating at the root itself, where that cursor lives — DOM
   * focus never leaves the root in the activedescendant model, so a keydown from anywhere else came
   * from a real control inside the grid and belongs to it.
   */
  private buildKeyboardRouter(): KeyboardRouter {
    const isFormControl = (e: KeyboardEvent): boolean => {
      const target = e.target as HTMLElement | null;
      return !!target && (target.tagName === "INPUT" || target.tagName === "TEXTAREA"
        || target.tagName === "SELECT" || target.isContentEditable);
    };

    const router = new KeyboardRouter([
      { scope: "editor", isActive: () => this.core.getEditingCell() != null, blocking: true },
      { scope: "embeddedControl", isActive: isFormControl, blocking: true },
      // Application shortcuts registered with `override: true`: ahead of every built-in the user
      // could mean to shadow, behind the two blocking scopes no shortcut may take the keyboard
      // from. Reserved chords are refused at registration, so nothing here can break navigation.
      { scope: "appOverride", isActive: () => true },
      {
        scope: "headerCursor",
        isActive: (e) => e.target === this.root && this.core.getHeaderFocusColIdx() != null,
      },
      // The body keyboard cursor is part of cell selection. When cellSelection is `false` (inert
      // cells) or `"text"` (native text selection), the scope goes dark as a unit: navigation,
      // Home/End, paging, select-all, clipboard, editing keys, and keyboard row selection all
      // operate on or through the cursor, so none of them has a coherent meaning without it. This is
      // what makes those chords available to application shortcuts on a display-only grid.
      { scope: "bodyCursor", isActive: () => this.core.options.cellSelection === true },
      { scope: "grid", isActive: () => true },
      { scope: "app", isActive: () => true },
    ]);

    router.register([
      // Claimed at grid scope so it works from the header cursor too, and to keep the browser's
      // native find dialog shut. The quick-filter input claims the same chord locally, because it
      // stops propagation before this router ever sees the key.
      {
        id: "quickFilter",
        chord: "mod+f",
        scope: "grid",
        label: this.core.getLocaleText("shortcutQuickFilter"),
        when: () => this._quickFilterWidget != null,
        run: () => this._quickFilterWidget!.show(),
      },
      // Spreadsheet-convention sheet switching. Only live while the tab strip is enabled (the
      // `when` gate follows live option changes); the body cursor's paging bindings deliberately
      // leave Mod+PageUp/PageDown alone, so no built-in is shadowed. `run` declines at either end
      // of the strip, handing the chord back to the browser.
      {
        id: "sheets.next",
        chord: "mod+pagedown",
        scope: "grid",
        label: this.core.getLocaleText("shortcutNextSheet"),
        when: () => this._sheetsRenderer?.isEnabled() === true,
        run: () => this._sheetsRenderer.activateAdjacent(1),
      },
      {
        id: "sheets.previous",
        chord: "mod+pageup",
        scope: "grid",
        label: this.core.getLocaleText("shortcutPreviousSheet"),
        when: () => this._sheetsRenderer?.isEnabled() === true,
        run: () => this._sheetsRenderer.activateAdjacent(-1),
      },
    ]);
    router.register(this._headerInteractionHandler.keyboardBindings());
    router.register(this._selectionRenderer.keyboardBindings());

    // Application shortcuts (api.registerShortcut) validate against the live options — reservation
    // is a predicate over the current configuration, not a static list.
    this._appShortcuts = new AppShortcutRegistry(router, () => this.core.options);
    return router;
  }

  /** Every registered keyboard binding, innermost scope first. For diagnostics and tests. */
  getKeyboardBindings(): readonly KeyboardBinding[] {
    return this._keyboardRouter.getBindings();
  }

  setLoading(isLoading: boolean) {
    const next = isTrue(isLoading);
    if (this._loadingOverlayRenderer.getLoading() === next) return;
    this._loadingOverlayRenderer.setLoading(next);
    // aria-busy tells AT the grid's content is in flux, so it can hold off describing rows that are
    // about to be replaced. Set on the root — the element carrying role="grid".
    if (next) this.root.setAttribute("aria-busy", "true");
    else this.root.removeAttribute("aria-busy");
    this._announcer.loadingChanged(next, this.core.getRowModel().getViewCount());
  }

  /**
   * Paint the header cursor and name it for AT. The tracker takes any element with an id and header
   * cells are keyed on the column's instanceID, so a columnheader can be the activedescendant exactly
   * as a gridcell can (verified in Chrome). `this` owns the claim rather than a pool slot: the header
   * has no recycling, so nothing else repaints over it.
   */
  private _onHeaderFocusChanged(colIdx: number | null) {
    const el = this._headerRenderer.setActiveHeader(colIdx);
    if (el) this._activeDescendant.claim(el, this);
    else this._activeDescendant.release(this);
    if (colIdx != null) this.ensureColumnVisible(colIdx);
  }

  /**
   * Where the keyboard cursor lands when focus enters the grid: back where it was, or the first column
   * header on a first visit. The surrounding chrome — toolbar, paginator, quick filter — is all
   * tab-reachable, so leaving and returning is routine and losing your place each time would be tiring.
   * With headerKeyboardNavigation off, setHeaderFocus (the option's choke point) refuses the seed and
   * the grid takes focus with no cursor anywhere; the first arrow key seeds the body cursor instead
   * (when cell selection allows one).
   */
  private _onRootFocus() {
    if (this.core.getActiveCell() || this.core.getHeaderFocusColIdx() != null) return;
    const first = this.core.getFirstHeaderFocusColIdx();
    if (first == null) return;
    this.core.setHeaderFocus(first, "keyboard");
  }

  /** Announce the sort model in reading order (primary first). */
  /**
   * A find-state change: repaint the highlights everywhere a data cell can be drawn, tell the
   * widget its counter moved, and — when the user stepped to another match — scroll that match into
   * view and say where they are.
   *
   * The core has already done the model half of revealing the match (expanded its ancestors, paged
   * to it), so the row has a slot by the time this runs.
   */
  private _onQuickFilterFindChanged(params: GridEventQuickFilterFindChangedParams) {
    this._findHighlightRenderer.refresh();
    this._pinnedRowsRenderer?.refreshFindHighlights();
    this._quickFilterWidget?.onFindChanged(params);
    if (params.reason !== "navigate") return;
    const match = params.activeMatch;
    if (!match) {
      this._announcer.announce(this.core.getLocaleText("findNoMatches"));
      return;
    }
    const viewIdx = this.core.getViewIndexForRowId(match.rowId);
    const colIdx = this._leafColumns.findIndex(col => col.instanceID === match.colInstanceId);
    if (colIdx >= 0) this._revealFindMatch(match.rowId, viewIdx, colIdx);
    this._announcer.announce(this.core.getLocaleText("findMatchOfTotal", { index: params.activeIndex, total: params.matchCount }));
  }

  /**
   * Bring the active find match into view AND out from under the floating quick-filter widget.
   *
   * "In view" alone is not enough in find mode: the widget is a control surface the user keeps
   * operating while reading the cells, so a match under it is unreachable — they cannot dismiss the
   * widget to look without losing next/previous. Scrolling is the preferred escape, but it runs out
   * exactly where the widget's default placement sits (the top row at `scrollTop: 0`, the last
   * column at maximum `scrollLeft`, pinned columns and frozen bands, none of which can move); there
   * the widget yields instead. See `findOcclusion` for the geometry.
   */
  private _revealFindMatch(
    rowId: string,
    viewIdx: number | null,
    colIdx: number,
    allowDodge = true,
  ): void {
    // A null view index means the row is not in the body pool — it is mirrored into a frozen band,
    // where it is on screen wherever the body is scrolled, so only the column may need moving.
    if (viewIdx != null) this._ensureCellVisible(viewIdx, colIdx);
    else this.ensureColumnVisible(colIdx);

    const widget = this._quickFilterWidget;
    const occluder = widget?.getOccluderRect();
    if (!widget || !occluder) return;
    // Measured AFTER the reveal above: assigning scrollTop/scrollLeft updates them synchronously, so
    // these read the position the match was just scrolled to without waiting for the row pool to
    // re-render at it.
    const plan = planOcclusionEscape(
      this._findMatchVerticalAxis(rowId, viewIdx, colIdx, occluder),
      this._findMatchHorizontalAxis(colIdx, occluder),
    );
    if (!plan) return;

    if (plan.scroll) {
      const refs = this._bodyViewportRenderer.getRefs();
      // Only the center section scrolls horizontally, which is also the only case that reports a
      // movable horizontal axis.
      if (plan.scroll.axis === "vertical") refs.body.scrollTop = plan.scroll.offset;
      else setScrollStart(refs.centerSpacer, this.rtl, plan.scroll.offset);
      return;
    }

    // Nothing can be scrolled clear, so the widget moves. Re-run once — never twice, hence the
    // flag — because the far edge may itself cover the match on a grid only just wide enough for
    // the flip, and from there a scroll may finish the job.
    if (allowDodge && widget.dodge()) this._revealFindMatch(rowId, viewIdx, colIdx, false);
  }

  /**
   * Where the match's row sits relative to the body viewport, and whether scrolling can move it.
   * Null when it cannot be established, which tells the planner to leave the grid alone.
   */
  private _findMatchVerticalAxis(
    rowId: string,
    viewIdx: number | null,
    colIdx: number,
    occluder: DOMRect,
  ): OcclusionAxis | null {
    const refs = this._bodyViewportRenderer.getRefs();
    const bodyRect = refs.body.getBoundingClientRect();
    const occluderStart = occluder.top - bodyRect.top;
    const occluderEnd = occluder.bottom - bodyRect.top;

    // A row docked in a pinned or sticky band has no body slot and no scroll that can move it, so
    // its position has to be measured off the band itself. Bands are small and never virtualized,
    // so the cell is there to measure whenever the row really is banded.
    if (viewIdx == null) {
      const banded = this._bandedCellRect(rowId, colIdx);
      if (!banded) return null;
      return {
        targetStart: banded.top - bodyRect.top,
        targetSize: banded.height,
        viewportSize: refs.body.clientHeight,
        occluderStart,
        occluderEnd,
        scroll: null,
      };
    }

    // Body positions are compacted for application-pinned model rows, exactly as in ensureRowVisible.
    const rowTop = this.core.rowHeights.topOf(viewIdx);
    return {
      targetStart: rowTop - refs.body.scrollTop,
      targetSize: this._bodyRowHeight(viewIdx),
      viewportSize: refs.body.clientHeight,
      occluderStart,
      occluderEnd,
      scroll: {
        current: refs.body.scrollTop,
        max: Math.max(0, refs.body.scrollHeight - refs.body.clientHeight),
      },
    };
  }

  /**
   * Where the match's column sits relative to its own section, and whether scrolling can move it.
   * Coordinates are per-section on purpose: a pinned column's box is its section's, and the center's
   * escape has to stay inside the center section rather than slide under a pinned one.
   */
  private _findMatchHorizontalAxis(colIdx: number, occluder: DOMRect): OcclusionAxis | null {
    const col = this._leafColumns[colIdx];
    if (!col) return null;
    const meta = this._leafColumnLookup.get(col.instanceID);
    if (!meta) return null;
    const refs = this._bodyViewportRenderer.getRefs();
    const spacer = meta.section === "center"
      ? refs.centerSpacer
      : meta.section === "left" ? refs.leftSpacer : refs.rightSpacer;
    // Located by identity rather than by the lookup's localIndex: the leading row-number gutter is
    // recorded under the "left" section but is not among its leaves, and a find match never lands
    // there anyway, so a miss is the honest answer.
    const leaves = this.core.getColumnModel().getLeavesBySection(meta.section);
    const localIdx = leaves.findIndex(leaf => leaf.instanceID === col.instanceID);
    if (localIdx < 0) return null;

    let colLeft = 0;
    for (let i = 0; i < localIdx; i++) colLeft += leaves[i].computedWidth;

    // Everything on this axis is measured along the inline axis from the section's start edge, so
    // the planner's "start"/"end" are the same columns in either direction.
    const rtl = this.rtl;
    const spacerRect = spacer.getBoundingClientRect();
    return {
      targetStart: colLeft - scrollStart(spacer, rtl),
      targetSize: col.computedWidth,
      viewportSize: spacer.clientWidth,
      occluderStart: inlineOffset(inlineStart(occluder, rtl), spacerRect, rtl),
      occluderEnd: inlineOffset(inlineEnd(occluder, rtl), spacerRect, rtl),
      // Pinned sections do not scroll at all (ensureColumnVisible declines them too), so an occluded
      // pinned cell goes straight to the dodge.
      scroll: meta.section !== "center" ? null : {
        current: scrollStart(spacer, rtl),
        max: Math.max(0, spacer.scrollWidth - spacer.clientWidth),
      },
    };
  }

  /**
   * The rect of the match's cell as drawn in a pinned or sticky band, if it is drawn in one. The row
   * is matched on its id rather than selected for: a band holds several rows, and `data-row-id`
   * carries values the app supplies, which have no business being interpolated into a selector.
   */
  private _bandedCellRect(rowId: string, colIdx: number): DOMRect | null {
    const rows = this.root.querySelectorAll<HTMLElement>(".pte-pinned-row");
    for (let i = 0; i < rows.length; i++) {
      if (rows[i].dataset.rowId !== rowId) continue;
      // A band row is per-section, like a body row, so the cell is in whichever one holds the column.
      const cell = rows[i].querySelector<HTMLElement>(`.pte-cell[data-col-idx="${colIdx}"]`);
      if (cell) return cell.getBoundingClientRect();
    }
    return null;
  }

  private _announceSort() {
    this._announcer.sortChanged(
      this.core.getSortModel().items.map(item => ({ label: item.col.label, dir: item.dir })),
    );
  }

  /**
   * Announce the size of the selection. Row and column selection are counted directly; a cell
   * range is reported by its dimensions, and a single-cell range says nothing at all because
   * aria-activedescendant already moves AT onto that cell.
   */
  private _announceSelection() {
    const range = this.core.getSelectionRange();
    this._announcer.selectionChanged({
      rows: this.core.getSelectedRowIds().size,
      columns: this.core.getSelectedColumnIds().size,
      range: range
        ? {
          rows: Math.abs(range.rowEnd - range.rowStart) + 1,
          columns: Math.abs(range.colEnd - range.colStart) + 1,
        }
        : null,
    });
  }

  setEmpty(isEmpty: boolean) {
    if (!isEmpty) {
      this._noRowsOverlayRenderer.setEmpty(false);
      return;
    }
    // Recomputed on every empty report, not just on the transition into empty: the reason can
    // change while the grid stays empty (entering pivot mode on a grid whose filters already
    // matched nothing), and a stale message is worse than none.
    this._noRowsOverlayRenderer.setMessage(this.emptyMessage());
    this._noRowsOverlayRenderer.setEmpty(true);
  }

  // Why the grid is showing nothing, in the user's words.
  private emptyMessage(): string {
    // An unconfigured pivot is empty by construction — no roles, so no columns and no rows. It
    // outranks the filter wording: filters are not why there is nothing to see.
    if (this.core.isPivotUnconfigured()) return this.core.options.pivotEmptyMessage;
    // Otherwise tailor it: an active search/filter reads differently from a genuinely empty dataset.
    const quick = this.core.getQuickFilterText().trim();
    if (quick !== "") return this.core.getLocaleText("noRowsMatchSearch", { text: quick });
    if (this.core.getFilterModel().items.length > 0) return this.core.getLocaleText("noRowsMatchFilters");
    return this.core.options.noRowsMessage;
  }

  setIcons(icons?: GridIconMap) {
    this._iconRenderer.setIcons(icons);
  }

  /** Apply only the theme's CSS variables (not its icons). Use when the caller
   * reconciles icons separately (e.g. the React wrapper merging live props). */
  setThemeVars(theme?: GridTheme) {
    this._themeRenderer.setTheme(theme);
    // A theme's font and padding change how tall a wrapped autoHeaderHeight label is, and how tall
    // an autoHeight row is.
    this._headerRenderer?.remeasureAutoHeight();
    this._bodyWindowRenderer?.measureAutoHeights();
  }

  private readonly _onFontsLoaded = () => this._bodyWindowRenderer?.measureAutoHeights();

  /** Apply a theme's CSS variables and its icon overrides. Icons explicitly set via
   * `options.icons` take precedence over icons carried by the theme. */
  setTheme(theme?: GridTheme) {
    this.setThemeVars(theme);
    const icons = { ...theme?.getIcons(), ...this.core.getOptions().icons };
    if (Object.keys(icons).length > 0) this.setIcons(icons);
  }

  /**
   * Apply changed header heights (presence-based, see `GridCore.setHeaderHeights`): re-lay the
   * header out, re-fit the body frame under it, and re-measure the row pool for the body's new
   * height. A no-op when the resolved heights did not change.
   */
  setHeaderHeights(heights: HeaderHeightOptions) {
    if (!this.core.setHeaderHeights(heights)) return;
    this._buildHeaderDOM("headerHeight");
    this._columnLayoutRenderer.updateColumnWidths();
    this._maybeUpdatePoolSize();
  }

  setServerSideDataSource(dataSource?: IServerSideDataSource) {
    this._serverSideController.setDataSource(dataSource);
  }

  setServerSideAggregation(aggregation?: ServerSideAggregationSource) {
    this._serverSideController.setAggregation(aggregation);
  }

  refreshServerSideData(options?: ServerSideRefreshOptions): Promise<boolean> {
    return this._serverSideController.refreshData(options);
  }

  exportCSV(options: ExportOptions = {}) {
    this._exportRenderer.exportCSV(options);
  }

  exportExcel(options: ExportOptions = {}) {
    this._exportRenderer.exportExcel(options);
  }

  destroy() {
    // A flex sync queued for after the current view pass must not touch a torn-down grid.
    this._destroyedForFlex = true;
    (document as Document & { fonts?: FontFaceSet }).fonts?.removeEventListener?.("loadingdone", this._onFontsLoaded);
    if (this._keyboardNavigationAnnouncementTimer) {
      clearTimeout(this._keyboardNavigationAnnouncementTimer);
      this._keyboardNavigationAnnouncementTimer = undefined;
    }
    this._announcer.destroy();
    this._coreEventBinder.destroy();
    this._cellEditRenderer.destroy();
    this._menuRenderer.close(0);
    this._quickFilterWidget?.destroy();
    this._quickFilterFloatingHost.remove();
    this._columnPanelRenderer.destroy();
    this._toolbarRenderer.destroy();
    this._sheetsRenderer.destroy();
    this._paginationRenderer.destroy();
    for (const dispose of this._pivotHintDisposers) dispose();
    this._pivotHintDisposers = [];
    this._interactionEventBinder.destroy();
    this._fillHandle.destroy();
    this._rowDrag.destroy();
    this._cellFlasher.destroy();
    this._clipboardRenderer.destroy();
    this._bodyRowHoverRenderer.destroy();
    this._bodyColumnHoverRenderer.destroy();
    this._bodyTooltipRenderer.destroy();
    this._actionFrameRenderer.destroy();
    this._editorFloating.destroy();
    this._headerRenderer.destroy();
    this._destroyRowPool();
    this._pinnedRowsRenderer.destroy();
    this._pinnedSectionLayoutRenderer.destroy();
    this._rootAttachmentRenderer.destroy();
  }

  _aggregate(colID: string, aggType?: AggregateKind) {
    this._aggregateModelController.aggregate(colID, aggType);
  }

  _aggregateSelectedColumns(aggType: AggregateKind) {
    this._aggregateModelController.aggregateSelectedColumns(aggType);
  }

  _clearAggregates() {
    this._aggregateModelController.clearAggregates();
  }

  _markAggregatesDirty() {
    return;
  }

  _onAggregateChanged(params: GridEventAggregateChangedParams) {
    this._updatePaginationControls();
    this._paginationRenderer.updateAggregateControls(params);
    this._ensureAggregateRowBuilt();
    this._renderAggregateRow();
  }

  _renderAggregateRow() {
    this._syncLeafColumns();
    this._aggregateModelController.pruneAggregates();
    const aggregateMap = this._aggregateModelController.getAggregateMap();
    const aggregateScope = this.core.getAggregateScope();
    const shouldShow = aggregateScope !== "none" && aggregateMap.size > 0;
    const wasVisible = this._aggregateVisible;
    this._aggregateVisible = shouldShow;

    this._aggregateRowRenderer.setVisible(shouldShow);
    // The aggregate row counts toward aria-rowcount while shown, and a rebuild replaces its element.
    this._refreshAriaCounts();

    if (!shouldShow) {
      if (wasVisible !== shouldShow) {
        this._columnLayoutRenderer.updateColumnWidths();
        this._maybeUpdatePoolSize();
      }
      return;
    }

    const typeFor = (col: Column) => this._aggregateModelController.getAggregateOpForColumn(col);
    const values = new Map<string, string>();
    const rawValues = this.rowModel.getAggregateValues();
    for (const col of this._leafColumns) {
      if (col.hidden) continue;
      const raw = rawValues.get(col.instanceID);
      const display = raw == null ? "" : this._aggregateCalculator.formatAggregateDisplay(col, raw, typeFor(col));
      values.set(col.instanceID, display ?? "");
    }

    this._aggregateRowRenderer.renderCells(this._aggregateLeadingCells, this._leadingLeafColumns, typeFor, values);
    this._aggregateRowRenderer.renderCells(this._aggregateLeftCells, this._leftPinnedLeafColumns, typeFor, values);
    this._aggregateRowRenderer.renderCells(this._aggregateCells, this._centerLeafColumns, typeFor, values);
    this._aggregateRowRenderer.renderCells(this._aggregateRightCells, this._rightPinnedLeafColumns, typeFor, values);

    if (wasVisible !== shouldShow) {
      this._columnLayoutRenderer.updateColumnWidths();
      this._maybeUpdatePoolSize();
    }
  }

  _getAggregateRowHeight(): number {
    return this._aggregateVisible ? this.rowHeight : 0;
  }

  // ---------------- Internals: DOM build ----------------
  _buildHeaderDOM(reason: string) {
    this._syncLeafColumns();
    this._headerRenderer.buildDOM(reason);
    this.core.pruneColumnSelection();
    this._selectionRenderer.applyColumnSelectionStyles();
    this._pinnedRowsRenderer?.render(undefined, true);
    // The rebuild replaced every header cell, so the keyboard cursor's painted class and the
    // activedescendant id both point at detached elements.
    const el = this._headerRenderer.restoreActiveHeader();
    if (el) this._activeDescendant.claim(el, this);
    else this._activeDescendant.release(this);
  }

  private buildPaginationControls() {
    this._paginationRenderer.buildControls();
  }

  _updatePaginationControls(params?: GridEventPaginationChangedParams) {
    this._paginationRenderer.updateControls(params);
  }

  _buildAggregateRow() {
    this._syncLeafColumns();
    const result = this._aggregateRowBuilder.build();
    this._aggregateLeadingCells = result.leadingCells;
    this._aggregateLeftCells = result.leftCells;
    this._aggregateCells = result.centerCells;
    this._aggregateRightCells = result.rightCells;
    this._columnLayoutRenderer.updateColumnWidths();
    this._pinnedRowsRenderer.updateLayout();
    this._renderAggregateRow();
  }

  private _ensureAggregateRowBuilt() {
    this._syncLeafColumns();
    if (
      this._aggregateLeadingCells.length > 0
      || this._aggregateLeftCells.length > 0
      || this._aggregateCells.length > 0
      || this._aggregateRightCells.length > 0
      || this._leafColumns.length === 0
    ) {
      return;
    }
    this._buildAggregateRow();
  }

  private _syncLeafColumns() {
    const columnModel = this.core.getColumnModel();
    this._leafColumns = columnModel.getLeaves();
    this._leafColumnLookup = columnModel.leafColumnLookup;
    this._leadingLeafColumns = columnModel.getLeadingLeaves();
    this._leftPinnedLeafColumns = columnModel.getLeftLeaves();
    this._centerLeafColumns = columnModel.getCenterLeaves();
    this._rightPinnedLeafColumns = columnModel.getRightLeaves();
  }

  // Re-render a single cell's content in place from the current row data. Used to reflect a
  // committed edit and to restore a cell when its editor is torn down.
  _repaintCell(rowId: string, colId: string) {
    const viewIdx = this.core.getViewIndexForRowId(rowId);
    // Accept either id space (payloads carry the public colId; internal callers pass instance ids).
    const col = this.core.getColumnModel().resolve(colId);
    const lookup = col ? this._leafColumnLookup.get(col.instanceID) : undefined;
    // Pinned band rows (application data rows) have no body view index — rebuild the bands so the
    // edited/restored cell content re-renders there.
    if (viewIdx == null && this.core.getDisplayedPinnedRowRef(rowId)) {
      this._pinnedRowsRenderer?.render(undefined, true);
      return;
    }
    if (viewIdx == null || !lookup) return;
    const slot = this._rowPool[viewIdx - this._startIndex];
    if (!slot) return;
    const row = this.core.getRowModel().getRowNode(rowId);
    if (!col || !row) return;
    // A full-width row's per-column cells are hidden under its host; there is no cell to paint.
    if (this.core.isFullWidthNode(row)) return;
    // A centre column outside the slot's column window has no cell; it renders when it scrolls in.
    const cell = lookup.section === "center"
      ? centerCellAt(slot, lookup.localIndex)
      : (lookup.section === "left" ? slot.leftCellEls : slot.rightCellEls)?.[lookup.localIndex];
    if (!cell) return;
    this._bodyCellRenderer.renderCell(cell, row, col, slot.cellRendererInstances, viewIdx);
    // renderCell replaces the cell's children; the handle lives among them.
    this._fillHandle.restoreHandle();
  }

  _onCellsChanged(params: GridEventCellsChangedParams) {
    // A single-cell repaint can't re-resolve colSpan geometry (span width + covered-cell hiding
    // depend on the row's values and neighbours). When any column spans, repaint the whole window
    // once so patchCells recomputes spans for the changed rows.
    if (this.core.getColumnModel().getLeaves().some((col) => col.colSpan != null)) {
      this._bodyWindowRenderer.update(true, undefined);
      if (params.rowIds.some(rowId => this.core.getDisplayedPinnedRowRef(rowId))) {
        this._pinnedRowsRenderer?.render(undefined, true);
      }
      return;
    }
    for (const rowId of params.rowIds) {
      for (const colId of params.colInstanceIds) {
        this._repaintCell(rowId, colId);
      }
    }
    // New values can need another number of lines in an autoHeight cell.
    this._bodyWindowRenderer.measureAutoHeights();
  }

  // Re-invoke the cell renderer for every visible cell of the given columns, telling each renderer
  // *why* (e.g. "resize") so it can decide whether it needs to redraw. The grid is renderer-agnostic
  // — it can't know a resize is a no-op for plain text but matters to a pixel-drawing renderer like
  // the sparkline — so it just reports the reason and lets the renderer opt in.
  //
  // An empty `changedColIds` means "all columns" (matching the columnWidthsChanged convention), so
  // fall back to re-rendering every visible cell in that case.
  //
  // `opts` serves api.refreshCells / redrawRows: `rowIds` limits the repaint to those rows, and
  // `rebuild` destroys each affected custom renderer instance first so it is created anew.
  _refreshCellsForColumns(
    changedColIds: string[],
    reason: CellRefreshReason,
    opts?: { rowIds?: Set<string>; rebuild?: boolean },
  ) {
    const changed = changedColIds.length > 0 ? new Set(changedColIds) : null;
    const columnModel = this.core.getColumnModel();
    const rowModel = this.core.getRowModel();
    const rowIds = opts?.rowIds;

    if (opts?.rebuild) {
      for (let i = 0; i < this._rowPool.length; i++) {
        const row = rowModel.getRowNodeAtViewIndex(this._startIndex + i);
        if (!row || (rowIds && !rowIds.has(String(row.id)))) continue;
        const instances = this._rowPool[i].cellRendererInstances;
        // A full-width row's only instance is its host's; a normal row keys instances by column.
        const fullWidth = this.core.isFullWidthNode(row);
        for (const [key, rec] of instances) {
          if (!fullWidth && changed && !changed.has(key)) continue;
          rec.runtime.destroy();
          instances.delete(key);
        }
      }
    }

    // colSpan geometry is resolved per-row in patchCells and depends on column widths and cell
    // values — a targeted single-cell repaint can't recompute it. When any column spans, fall back
    // to a full window repaint so widths and covered-cell visibility stay consistent.
    if (columnModel.getLeaves().some((col) => col.colSpan != null)) {
      this._bodyWindowRenderer.update(true, undefined);
      return;
    }
    const sections: { leaves: Column[]; cells: (slot: RowPoolDef) => HTMLDivElement[] | undefined }[] = [
      { leaves: columnModel.getLeadingLeaves(), cells: (s) => s.leadingCellEls },
      { leaves: columnModel.getLeftLeaves(), cells: (s) => s.leftCellEls },
      { leaves: columnModel.getCenterLeaves(), cells: (s) => s.cellEls },
      { leaves: columnModel.getRightLeaves(), cells: (s) => s.rightCellEls },
    ];

    for (let i = 0; i < this._rowPool.length; i++) {
      const viewIdx = this._startIndex + i;
      const slot = this._rowPool[i];
      const row = rowModel.getRowNodeAtViewIndex(viewIdx);
      if (!row) continue;
      if (rowIds && !rowIds.has(String(row.id))) continue;
      // A row mirrored into a frozen band has a hidden body slot; the band repaints it (an API
      // repaint re-renders the bands itself).
      if (opts && this.core.isBodyRowPinned(row.id)) continue;
      const rowNumber = this.core.getRowNumberForViewIndex(viewIdx);
      // Resolve once per row so every refreshed cell observes the same presentation snapshot.
      const rowPresentation = this._bodyWindowRenderer.refreshRowStyling(slot, row, viewIdx);

      // A full-width row paints only its host; painting the hidden per-column cells beneath it would
      // mount renderer instances nobody sees. Repaint the host so its renderer still observes data
      // and resize refreshes.
      if (this.core.isFullWidthNode(row)) {
        this._bodyCellRenderer.renderFullWidthCell(
          slot.fullWidthCellEl, row, slot.cellRendererInstances, viewIdx, rowNumber, rowPresentation, reason,
        );
        continue;
      }

      for (const section of sections) {
        const cells = section.cells(slot);
        if (!cells) continue;
        // Cell arrays only hold non-hidden leaves, in order — mirror that alignment. The centre's
        // holds only its column window: cells[c] is centre leaf centerCols[c], and a column
        // outside the window has nothing to refresh.
        const isCenter = cells === slot.cellEls;
        const count = isCenter ? cells.length : section.leaves.length;
        let c = 0;
        for (let k = 0; k < count; k++) {
          const col = isCenter ? section.leaves[slot.centerCols[k]] : section.leaves[k];
          if (!col || col.hidden) continue;
          const cell = cells[isCenter ? k : c++];
          if (!cell) continue;
          if (changed && !changed.has(col.instanceID)) continue;
          this._bodyCellRenderer.renderCell(
            cell, row, col, slot.cellRendererInstances, viewIdx, rowNumber, reason, rowPresentation,
          );
        }
      }

    }
    this._fillHandle.restoreHandle();
  }

  _ensureCellVisible(
    viewIdx: number,
    colIdx: number,
    rowPinned?: "top" | "bottom",
  ) {
    this.ensureRowVisible(viewIdx, rowPinned);
    this.ensureColumnVisible(colIdx);
  }

  /**
   * Scroll a row into view vertically. Split out of `_ensureCellVisible` for `api.ensureRowVisible`,
   * which has no column to move to. `position` is where the row should end up: "auto" scrolls the
   * minimum needed and leaves an already-visible row alone, the others place it deliberately even
   * when it is on screen already (a "jump to row" flow wants the row where the eye is).
   */
  ensureRowVisible(
    viewIdx: number,
    rowPinned?: "top" | "bottom",
    position: RowScrollPosition = "auto",
  ) {
    if (rowPinned) {
      this._pinnedRowsRenderer.ensureCellVisible(rowPinned, viewIdx);
      return;
    }

    const refs = this._bodyViewportRenderer.getRefs();
    // Under domLayout "autoHeight" the body does not scroll and every row is drawn: the page (or
    // whichever ancestor scrolls) brings the row into view instead.
    if (this.core.options.domLayout === "autoHeight") {
      const rowEl = refs.centerViewport.querySelector<HTMLElement>(`[data-view-idx="${viewIdx}"]`);
      rowEl?.scrollIntoView?.({
        block: position === "auto" ? "nearest" : position === "top" ? "start" : position === "bottom" ? "end" : "center",
        inline: "nearest",
      });
      return;
    }
    // Body positions are compacted for application-pinned model rows, and the effective viewport top
    // is inset by the sticky ancestor chain that will dock above the row — otherwise the row would
    // technically be in view but sitting hidden underneath the overlay.
    const rowTop = this.core.rowHeights.topOf(viewIdx);
    const rowHeight = this._bodyRowHeight(viewIdx);
    const clearance = this._pinnedRowsRenderer.stickyClearance(viewIdx);
    const viewH = refs.body.clientHeight;
    const st = refs.body.scrollTop;

    if (position === "auto") {
      // A click, double-click or right-click on a docked group row's sticky mirror addresses the
      // row the user sees, which is in view; its body copy above the viewport is not the target.
      if (this._pinnedRowsRenderer.isDockedUnderPointer(viewIdx)) return;
      if (rowTop - clearance < st) {
        refs.body.scrollTop = Math.max(0, rowTop - clearance);
      } else if (rowTop + rowHeight > st + viewH) {
        refs.body.scrollTop = rowTop + rowHeight - viewH;
      }
      return;
    }

    const desired = position === "top"
      ? rowTop
      : position === "bottom"
        ? rowTop + rowHeight - viewH
        : rowTop - (viewH - rowHeight) / 2;
    // `rowTop - clearance` is the largest scrollTop that still keeps the row clear of the sticky
    // overlay, so it caps every placement — in a viewport too short to honor the request, docking
    // just below the overlay beats sliding the row underneath it. The browser clamps the far end.
    refs.body.scrollTop = Math.max(0, Math.min(rowTop - clearance, desired));
  }

  /**
   * Set the body's scroll offsets (`api.scrollTo`). The vertical one is the body scroller's, the
   * horizontal one the centre section's; the browser clamps each to its range, and the scroll
   * listeners that follow a user scroll (header sync, row-window repaint) take it from there.
   * `leftPx` is measured from the inline-START edge (the right edge in RTL), like bodyScroll's
   * `scrollLeftPx`, so the same value means the same columns in either direction.
   */
  scrollTo(position: { topPx?: number; leftPx?: number }) {
    const refs = this._bodyViewportRenderer.getRefs();
    if (position.topPx != null) refs.body.scrollTop = Math.max(0, position.topPx);
    if (position.leftPx != null) setScrollStart(refs.centerSpacer, this.rtl, position.leftPx);
  }

  /**
   * Scroll a column into view horizontally. Split out of `_ensureCellVisible` for the header cursor,
   * which moves along a row with no vertical dimension. Only center-section columns scroll; leading and
   * pinned columns are always visible.
   */
  ensureColumnVisible(colIdx: number) {
    const col = this._leafColumns[colIdx];
    if (!col) return;
    const meta = this._leafColumnLookup.get(col.instanceID);
    if (!meta || meta.section !== "center" || col.centralPosition == null) return;

    const refs = this._bodyViewportRenderer.getRefs();
    const centerLeaves = this.core.getColumnModel().getCenterLeaves();
    // Offsets from the section's inline-start edge (direction.ts), so this holds in RTL too.
    let colStart = 0;
    for (let i = 0; i < col.centralPosition; i++) {
      colStart += centerLeaves[i].computedWidth;
    }
    const colWidth = col.computedWidth;
    const viewW = refs.centerSpacer.clientWidth;
    const rtl = this.rtl;
    const offset = scrollStart(refs.centerSpacer, rtl);
    let moved = false;
    if (colStart < offset) {
      setScrollStart(refs.centerSpacer, rtl, colStart);
      moved = true;
    } else if (colStart + colWidth > offset + viewW) {
      setScrollStart(refs.centerSpacer, rtl, colStart + colWidth - viewW);
      moved = true;
    }
    // Column virtualization: render the target column now rather than on the next frame, so a
    // keyboard move or an editor opening on it finds its cell (and the root's
    // aria-activedescendant resolves) straight away. The header/strip echo follows on the scroll
    // events as usual.
    if (moved) this._bodyWindowRenderer?.syncColumns();
  }

  /**
   * The grid's resolved inline direction, fixed for its life. `enableRtl` decides when set;
   * otherwise it is the direction the root inherits from the page, read the first time it is asked
   * for after the root is connected (a detached root reads as LTR and is not cached). Every
   * horizontal offset the renderer reads or writes goes through renderer/layout/direction.ts with
   * this flag, never through a bare `scrollLeft` or `rect.left` comparison.
   */
  get rtl(): boolean {
    if (this._rtl !== null) return this._rtl;
    const forced = this.core.options.enableRtl;
    if (forced != null) return (this._rtl = forced);
    if (!this.root.isConnected) return false;
    this._rtl = resolveRtl(this.root, undefined);
    // Frozen onto the root: the stylesheet's `[dir="rtl"]` rules, portaled layers and every
    // sub-renderer (layout/direction.ts `isRtl`) read the attribute, and a page that flips its own
    // `dir` later does not flip a live grid (the direction is creation-only, like `enableRtl`).
    this.root.dir = this._rtl ? "rtl" : "ltr";
    return this._rtl;
  }
  private _rtl: boolean | null = null;

  /** Whatever floats over a cell (an ActionFrame, a popup editor) follows it: cells move and recycle. */
  private _followAnchoredCells() {
    this._actionFrameRenderer?.onWindowUpdate();
    this._cellEditRenderer?.onWindowUpdate();
  }

  _buildRowPool() {
    this._syncLeafColumns();
    this._destroyRowPool();
    // Built with the centre's current column window (every column while the body is unmeasured);
    // later window updates and width passes reconcile it.
    this._rowPool = this._bodyRowPoolRenderer.build(
      this._poolSize,
      this._bodyWindowRenderer?.computeColumnWindow().cols,
    );

    this._buildAggregateRow();
    this._refreshAriaCounts();
  }

  // Dataset-scoped ARIA dimensions: rowcount = header + full view row count
  // (virtualization/pagination-independent) + data band rows + the aggregate row while shown;
  // colcount = visible leaf columns.
  //
  // Row indexes: the header is 1 (the floating filter row, while shown, is 2) and a body row is its
  // absolute display number + the header rows (2..N+1, or 3..N+2; stamped by the body window). A model row pinned into a band keeps its body slot's index (it is one of
  // the N). Data band rows (pinnedTop/BottomRowData) and the aggregate row are numbered AFTER the
  // body — top band, bottom band, then the aggregate row — not in visual order: a body row's index
  // is its visible row number, which must not shift when rows are pinned. The sticky overlay is
  // aria-hidden (its rows are second copies of body rows) and is neither counted nor indexed.
  private _refreshAriaCounts() {
    const rowModel = this.core.getRowModel();
    // A grid can legitimately display no columns (every column hidden, or an unconfigured pivot).
    // aria-colcount takes a positive count or -1 for "unknown" — 0 is invalid, so report -1.
    const colCount = this.core.getColumnModel().leafColumnLookup.size;
    this.root.setAttribute("aria-colcount", String(colCount > 0 ? colCount : -1));
    // aria-rowcount is the size of the WHOLE set, not of what is currently rendered or paged to,
    // and `aria-rowindex` counts absolutely across pages (`getRowNumberForViewIndex` adds the page
    // offset). Using the page size here made page 2 of 10 report 11 rows with indices 12-21 — every
    // index past the declared count. Filtering does belong in the number, which is why this is
    // `getViewTotalCount()` and not `getRowCount()`.
    //
    // -1 means "count unknown" and is the honest answer while the server-side model's total is
    // still an estimate; publishing the estimate as exact tells AT the last row is reachable when
    // it may not be.
    //
    // With the body's total unknown, the rows after it have no honest index either: bands and the
    // aggregate row then carry none.
    const totalKnown = rowModel.isTotalRowCountKnown?.() ?? true;
    const afterBody = totalKnown ? rowModel.getViewTotalCount() + headerAriaRowCount(this.core.options) + 1 : null;
    const afterBands = this._pinnedRowsRenderer?.stampAriaRowIndexes(afterBody) ?? afterBody;
    const aggregateRow = this._aggregateRowRenderer?.getCenterRow();
    if (aggregateRow) {
      if (this._aggregateVisible && afterBands != null) {
        aggregateRow.setAttribute("aria-rowindex", String(afterBands));
      } else {
        aggregateRow.removeAttribute("aria-rowindex");
      }
    }
    const lastIndex = afterBands == null ? null : afterBands - (this._aggregateVisible ? 0 : 1);
    this.root.setAttribute("aria-rowcount", lastIndex == null ? "-1" : String(lastIndex));
    // More than one thing can be selected at once when cells can be dragged into a range, row
    // selection is in multiple mode, or columns can be selected (column selection accumulates, and
    // selecting a column marks all of its cells selected). Cell selection set to "text"/false
    // leaves the row/column routes.
    const multi = (this.core.options.cellSelection === true && !!this.core.options.rangeSelection)
      || (!!this.core.options.rowSelection && this.core.options.rowSelectionMode === "multiple")
      || !!this.core.options.columnSelection;
    this.root.setAttribute("aria-multiselectable", String(multi));
  }

  /**
   * The grid's accessible name. `aria-labelledby` wins when both are set, which is how the two
   * attributes resolve anyway; both are removed when unset so a cleared option does not leave a
   * stale name behind.
   */
  private _applyGridLabel() {
    const { ariaLabel, ariaLabelledBy } = this.core.options;
    // With sheet tabs mounted and no application-supplied name, the active tab names the grid —
    // AT then reads which sheet the grid is showing. An explicit label/labelledby always wins.
    const sheetTabId = !ariaLabel && !ariaLabelledBy
      ? this._sheetsRenderer?.getActiveTabElementId() ?? null
      : null;
    const labelledBy = ariaLabelledBy || sheetTabId;
    if (labelledBy) this.root.setAttribute("aria-labelledby", labelledBy);
    else this.root.removeAttribute("aria-labelledby");
    if (ariaLabel && !labelledBy) this.root.setAttribute("aria-label", ariaLabel);
    else this.root.removeAttribute("aria-label");
  }

  /** A body row's height for scrolling; a row that holds no body place (pinned) counts as one row. */
  private _bodyRowHeight(viewIdx: number): number {
    return this.core.rowHeights.heightAt(viewIdx) || this.rowHeight;
  }

  _rebuildRowPool() {
    // If columns change frequently, you’d do smarter diffing.
    this._buildRowPool();
  }

  private _destroyRowPool(): void {
    for (const slot of this._rowPool) {
      for (const record of slot.cellRendererInstances.values()) record.runtime.destroy();
      slot.cellRendererInstances.clear();
    }
    this._rowPool = [];
  }

}
