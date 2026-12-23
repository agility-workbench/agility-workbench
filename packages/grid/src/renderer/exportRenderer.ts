import { Column } from "../column/column";
import { GRAND_TOTAL_ROW_ID, groupFooterNodeId } from "../csrm/rowGroup";
import { GridCore } from "../core/core";
import { createRowIdFactory, IRowNode } from "../interfaces/iRowNode";
import { PinnedRangeSegment, SelectionRange } from "../interfaces/selection";
import {
  exportCSV as downloadCSV,
  exportExcel as downloadExcel,
  buildCSV,
  buildMultiSheetXlsx,
  buildSheetData,
  buildXlsx,
  CsvWriteOptions,
  downloadXlsx,
  ExportConfig,
  ExportOptions,
  ExportScope,
  PinnedGroupRow,
} from "../export/export";
import type { ExcelExportRowType, ExcelMultipleSheetsParams, ExcelSheetData } from "../interfaces/exportParams";
import type { CellClassParams } from "../interfaces/column";
import type { RowPinnedPosition, RowPresentation } from "../interfaces/gridOptions";

/** A class result (string with spaces, array, or falsy) as single class tokens. */
function classTokens(result: string | string[] | null | undefined): string[] {
  if (!result) return [];
  return (Array.isArray(result) ? result : [result])
    .flatMap(value => (typeof value === "string" ? value.split(/\s+/) : []))
    .filter(Boolean);
}


/** Append every data-bearing node under `node` (pre-order) to `out`. */
function collectLeafData(node: IRowNode, out: any[]): void {
  if (!node.isGroup) out.push(node.data);
  for (const child of node.children ?? []) {
    collectLeafData(child, out);
  }
}

/**
 * Prune a group tree to the subset the user selected, keyed by node id:
 *  - A selected GROUP node → kept with its entire subtree (selecting a group means "all under it").
 *  - A selected LEAF → kept.
 *  - An unselected group with a selected descendant → kept as a context header, holding only the
 *    kept descendants.
 *  - Anything else → dropped.
 * Returns pruned root-level nodes (may be empty if nothing matched).
 */
function pruneGroupTree(roots: IRowNode[], selected: Set<string>): IRowNode[] {
  // Returns a pruned copy of `node` if it (or a descendant) is selected, else null. `ancestor
  // selected` means an ancestor group was selected, so this whole subtree is included wholesale.
  const prune = (node: IRowNode, ancestorSelected: boolean): IRowNode | null => {
    const selfSelected = ancestorSelected || selected.has(node.id);

    const hierarchyNode = node.isGroup || !!node.children?.length;
    if (!hierarchyNode) {
      return selfSelected ? node : null;
    }

    if (selfSelected) {
      return node; // whole subtree included; keep the original node (children intact)
    }

    // Not selected — keep only if some descendant survives.
    const keptChildren: IRowNode[] = [];
    for (const child of node.children ?? []) {
      const kept = prune(child, false);
      if (kept) keptChildren.push(kept);
    }
    if (keptChildren.length === 0) return null;
    // Shallow clone so we can narrow children without mutating the live model node. Recompute the
    // leaf count so the displayed "(N)" reflects the kept subset, not the original group size.
    const leaves: any[] = [];
    for (const c of keptChildren) {
      collectLeafData(c, leaves);
    }
    return { ...node, children: keptChildren, childCount: leaves.length };
  };

  const out: IRowNode[] = [];
  for (const root of roots) {
    const kept = prune(root, false);
    if (kept) out.push(kept);
  }
  return out;
}

interface ExportRendererParams {
  core: GridCore;
  leafColumns: () => Column[];
  columnWidths: () => Map<string, {
    width: number;
    minWidth?: number;
    maxWidth?: number;
    fixed?: boolean;
  }>;
  selectionRange: () => SelectionRange | null;
  selectedColumnIDs: () => Set<string>;
}

export class ExportRenderer {
  constructor(private params: ExportRendererParams) { }

  exportCSV(options: ExportOptions = {}) {
    this.performExport("csv", options);
  }

  /** Build and download the workbook; rejects when building it fails. */
  async exportExcel(options: ExportOptions = {}): Promise<void> {
    const config = this.buildExportConfig(options);
    if (!config) return;
    await downloadExcel(config, options.fileName ?? this.defaultExportFileName("excel", options));
  }

  /**
   * For menu and toolbar items, which have no caller to hand a rejection to: export, logging a
   * failure instead.
   */
  exportExcelFromUi(options: ExportOptions = {}): void {
    this.exportExcel(options).catch(err => console.error("Excel export failed", err));
  }

  /** Capture the current view as one worksheet. null if nothing to export. */
  getSheetDataForExcel(options: ExportOptions = {}): ExcelSheetData | null {
    const config = this.buildExportConfig(options);
    if (!config) return null;
    return buildSheetData(config);
  }

  /** One workbook from captured sheets. null when there are none. */
  async getMultipleSheetsAsExcel(params: ExcelMultipleSheetsParams): Promise<Uint8Array | null> {
    if (!params?.data?.length) return null;
    return buildMultiSheetXlsx(params.data);
  }

  async exportMultipleSheetsAsExcel(params: ExcelMultipleSheetsParams): Promise<void> {
    const bytes = await this.getMultipleSheetsAsExcel(params);
    if (bytes) downloadXlsx(bytes, params.fileName ?? "grid-export.xlsx");
  }

  /** Build the CSV text for the current state + options without downloading. null if nothing to export. */
  getDataAsCsv(options: ExportOptions = {}): string | null {
    const config = this.buildExportConfig(options);
    if (!config) return null;
    return buildCSV(config);
  }

  /** Build the .xlsx bytes for the current state + options without downloading. null if nothing to export. */
  async getDataAsExcel(options: ExportOptions = {}): Promise<Uint8Array | null> {
    const config = this.buildExportConfig(options);
    if (!config) return null;
    return buildXlsx(config);
  }

  exportColumnCSV(columnIDs: string[] | null = []) {
    const selectedColumns = columnIDs || [...this.params.selectedColumnIDs()];
    let fileName = "Export";
    if (selectedColumns.length == 1) {
      fileName = this.params.core.getColumnModel().getById(selectedColumns[0])?.label || fileName;
    }
    this.performExport("csv", {
      scope: "all",
      columnIds: selectedColumns,
      fileName: fileName,
    });
  }

  exportColumnXLSX(columnIDs: string[] | null = []) {
    const selectedColumns = columnIDs || [...this.params.selectedColumnIDs()];
    let fileName = "Export";
    if (selectedColumns.length == 1) {
      fileName = this.params.core.getColumnModel().getById(selectedColumns[0])?.label || fileName;
    }
    this.performExport("excel", {
      scope: "all",
      columnIds: selectedColumns,
      fileName: fileName,
    });
  }

  private performExport(format: "csv" | "excel", options: ExportOptions = {}) {
    const config = this.buildExportConfig(options);
    if (!config) return;

    const fileName = options.fileName ?? this.defaultExportFileName(format, options);
    if (format === "csv") {
      downloadCSV(config, fileName);
    } else {
      // Menu-driven exports have no caller to hand a rejection to, so it is logged here.
      downloadExcel(config, fileName).catch(err => console.error("Excel export failed", err));
    }
  }

  private buildExportConfig(options: ExportOptions): ExportConfig | null {
    if (this.params.core.getPivotMode()) {
      return this.buildPivotExportConfig(options);
    }

    const scope = this.resolveExportScope(options);
    const columns = this.exportColumns(options, scope);
    if (!columns.length) return null;

    const groupColumns = this.params.core.getRowGroupColumns();
    const grouped = groupColumns.length > 0 || !!this.params.core.getOptions().treeData;

    if (grouped) {
      return this.buildGroupedExportConfig(options, scope, columns, groupColumns);
    }

    let rows: any[] = [];
    let selectionRange = null;
    let selectedColumnIDs: Set<string> | undefined;

    if (scope === "selection" && this.params.selectionRange()) {
      // Pass the FULL view rows (view-index aligned) + the range; export.ts slices rows AND columns
      // by the range in one place (resolveRows/resolveColumns). Pre-slicing here would double-slice.
      rows = this.getRowsForExport(false);
      selectionRange = { ...this.params.selectionRange()! };
    } else if (scope === "selection" && this.params.core.getSelectedRowIds().size > 0) {
      // Row-id selection persists across pages, so honor the FULL filtered/sorted set — not just
      // the current page's view. A server-side select-all can only export its loaded rows.
      this.params.core.warnLoadedOnlySelection("export");
      const selectedRowIds = this.params.core.getSelectedRowIds();
      this.params.core.getRowModel().forEachNodeAfterFilterAndSort((node) => {
        if (node && !node.isGroup && selectedRowIds.has(node.id)) rows.push(node.data);
      });
    } else if (scope === "selectedColumns") {
      rows = this.getRowsForExport(true);
      selectedColumnIDs = this.params.selectedColumnIDs();
    } else if (scope === "selection") {
      return null;
    } else {
      rows = this.getRowsForExport(true);
    }

    const { pinnedTopRows, pinnedBottomRows } = this.pinnedRowsForExport(scope);
    if ((!rows || rows.length === 0) && pinnedTopRows.length === 0 && pinnedBottomRows.length === 0) {
      return null;
    }

    // Include the aggregate footer only when the grid is actually showing aggregates on-screen
    // (scope !== "none"). A flat range/selection export skips it, since the footer's formulas span
    // whole-column ranges, not an arbitrary block.
    const aggregates =
      scope !== "selection" && this.params.core.getAggregateScope() !== "none"
        ? this.params.core.getAggregateModel()
        : undefined;

    return {
      rows,
      columns,
      pinnedTopRows,
      pinnedBottomRows,
      selectionRange,
      selectedColumnIDs,
      aggregates,
      ...this.commonExportConfig(options),
      ...this.serverSideExportConfig(),
      ...this.buildSpanResolvers(),
    };
  }

  /**
   * The server-side row model holds only the rows the client has fetched, so its exports carry the
   * aggregate numbers the grid displays rather than recomputing them over the exported rows (see
   * `ExportConfig.serverSide`). Empty for the client-side model, whose rows are the whole dataset.
   */
  private serverSideExportConfig(): Pick<ExportConfig, "serverSide"> {
    const rowModel = this.params.core.getRowModel();
    if (rowModel.getType() !== "serverSide") return {};
    return { serverSide: { aggregateValues: rowModel.getAggregateValues() } };
  }

  /**
   * What every export config carries whatever its shape: the caller's pass-through options, plus
   * the column tree and measured widths. The tree is what makes the nested header shared rather
   * than per-shape — the exporter derives each column's ancestor path from it, so a grouped header
   * and a generated pivot header are laid out by the same code (the pivot path differs only in
   * which columns are admitted, see `pivotExport`).
   */
  private commonExportConfig(options: ExportOptions): Pick<
    ExportConfig,
    "columnIds" | "includeHeaders" | "processCellForExcel" | "columnTree" | "columnWidths" | "groupLabel"
    | "groupCellValue" | "aggFuncs" | "sheetName" | "excelStyles" | "cellClasses" | "headerStyle"
    | "autoFilter" | keyof CsvWriteOptions
  > {
    return {
      columnIds: options.columnIds,
      includeHeaders: options.includeHeaders,
      processCellForExcel: options.processCellForExcel,
      // Excel-only workbook options; the CSV writer never reads them.
      sheetName: options.sheetName,
      excelStyles: options.excelStyles,
      cellClasses: options.excelStyles ? this.buildCellClassResolver() : undefined,
      headerStyle: options.headerStyle,
      autoFilter: options.autoFilter,
      // CSV-only output options; the Excel writer never reads them.
      columnSeparator: options.columnSeparator,
      lineEnding: options.lineEnding,
      includeBom: options.includeBom,
      suppressQuotes: options.suppressQuotes,
      processCellForCsv: options.processCellForCsv,
      processHeaderForCsv: options.processHeaderForCsv,
      prependContent: options.prependContent,
      appendContent: options.appendContent,
      columnTree: this.params.core.getColumnModel().getColumns(),
      columnWidths: this.params.columnWidths(),
      // Group header labels come from the grid's own resolver so the sheet shows the count the
      // screen shows (the `groupChildCount` option), whatever shape the export takes.
      groupLabel: (node, rowCount) => this.params.core.getGroupRowLabel(node, rowCount),
      // Likewise the group cell value rule, for the header cells a `groupValueGetter` fills.
      groupCellValue: (col, node) => this.params.core.getGroupCellValue(col, node),
      // Aggregate entries may name custom functions; the footer/subtotal cells compute them.
      aggFuncs: this.params.core.getOptions().aggFuncs,
    };
  }

  /**
   * Pivot-mode export: the on-screen pivot table, whole. Columns are the auto-group column plus
   * the generated value leaves under their nested pivot header (the ordinary column-tree header
   * layout renders the nesting); rows are the group nodes of every level in pre-order, expanded or
   * not, with each cell reading the node's stamped aggregate. Selection scopes don't subset a
   * pivot export — the aggregates only mean anything as a table — but an explicit `columnIds`
   * filter (the auto-group column's header-menu export) is honored.
   */
  private buildPivotExportConfig(options: ExportOptions): ExportConfig | null {
    const columnModel = this.params.core.getColumnModel();
    const autoGroup = columnModel.getHierarchyColumn();
    const pivotLeaves = columnModel.getLeaves().filter(col => col.isPivotResultColumn());
    const columns = [...(autoGroup ? [autoGroup] : []), ...pivotLeaves];
    if (columns.length === 0) return null;

    const rowModel = this.params.core.getRowModel();
    const roots = rowModel.getHierarchyRoots?.()
      ?? rowModel.getGroupNodes().filter(node => node.level === 0);
    // Footer rows the screen shows (`groupTotalRow` / `grandTotalRow` while pivoted) export in the
    // same places: a group's footer around its sub-groups, the grand total first or last.
    const { groupTotalRow, grandTotalRow } = this.params.core.getOptions();
    const rows: IRowNode[] = [];
    const walk = (node: IRowNode) => {
      rows.push(node);
      const subGroups = (node.children ?? []).filter(child => child.isGroup);
      const footer = groupTotalRow && subGroups.length > 0
        ? rowModel.getRowNode(groupFooterNodeId(node.id))
        : undefined;
      if (footer && groupTotalRow === "top") rows.push(footer);
      for (const child of subGroups) walk(child);
      if (footer && groupTotalRow === "bottom") rows.push(footer);
    };
    for (const root of roots) walk(root);
    if (rows.length === 0) return null;
    const grandTotal = grandTotalRow ? rowModel.getRowNode(GRAND_TOTAL_ROW_ID) : undefined;
    if (grandTotal) {
      if (grandTotalRow === "top") rows.unshift(grandTotal);
      else rows.push(grandTotal);
    }

    return {
      rows,
      columns,
      pivotExport: true,
      ...this.commonExportConfig(options),
    };
  }

  /**
   * Build the body-spanning resolvers the exporter uses to reproduce the grid's on-screen merges:
   *  - getCellColSpan: evaluates a column's own `colSpan` callback for a row (same CellClassParams
   *    the body renderer builds), so the export merges exactly where the grid does.
   *  - isFullWidthRow: true for rows the grid renders full-width (group rows in "groupRows" mode, or
   *    the grid's isFullWidthRow opt-ins), via the core's single predicate.
   *  - fullWidthText: the label the grid shows in a full-width row (group "<key> (<count>)", else
   *    the row's isFullWidthRow content isn't text-representable here, so empty).
   * All three take the row's underlying data; a node is reconstructed for the grid callbacks, with a
   * real data-derived id when the grid uses getRowId/rowIdKey (so rowId-dependent callbacks match).
   * Returns an empty object when neither feature is configured (keeps the original fast path).
   */
  private buildSpanResolvers(): Partial<ExportConfig> {
    const opts = this.params.core.getOptions();
    const anyColSpan = this.params.core.getColumnModel().getLeaves().some(c => c.colSpan != null);
    const anyFullWidth = opts.groupDisplayType === "groupRows" || opts.isFullWidthRow != null;
    if (!anyColSpan && !anyFullWidth) return {};

    // When the grid derives ids from data (getRowId / rowIdKey), a leaf row's id is a pure function
    // of its data — reproduce it so `colSpan`/`isFullWidthRow` callbacks that key off rowId behave
    // the same in export as on screen. (The auto "r_N" fallback is opaque and not data-derivable, so
    // rowId stays "" for those grids — nothing meaningful to key on anyway.)
    const idOf = (opts.getRowId || opts.rowIdKey) ? createRowIdFactory(opts) : null;

    // Reconstruct the row node from its data so the grid callbacks see a node. Export flattens rows
    // to node.data; a nested { data } (already a node) is used as-is, otherwise a leaf stub is built
    // with the real, data-derived id when available.
    const nodeFor = (rowData: any): IRowNode => {
      if (rowData && typeof rowData === "object" && "data" in rowData) return rowData as IRowNode;
      const id = idOf && rowData != null ? idOf(rowData) : "";
      return { data: rowData, isGroup: false, level: 0, id, viewIndex: -1, selected: false, type: "leaf", isExpanded: false } as IRowNode;
    };

    const resolvers: Partial<ExportConfig> = {};
    if (anyColSpan) {
      resolvers.getCellColSpan = (rowData, col, rowIndex) => {
        if (!col.colSpan) return 1;
        const node = nodeFor(rowData);
        return col.colSpan({ value: col.getValue(node), data: node.data, rowId: node.id, rowIndex, colDef: col.col });
      };
    }
    if (anyFullWidth) {
      resolvers.isFullWidthRow = (rowData) => this.params.core.isFullWidthNode(nodeFor(rowData));
      resolvers.fullWidthText = (rowData) => {
        const node = nodeFor(rowData);
        if (node.isGroup) return this.params.core.getGroupRowLabel(node);
        return "";
      };
    }
    return resolvers;
  }

  /**
   * Build the export config for a row-grouped grid. The export is driven by the group tree (outline
   * levels + per-group subtotals), pruned to what the user selected:
   *  - Row selection (incl. selected group rows) → its selectedRowIds.
   *  - Cell range → the group/leaf node ids the rectangle covers, plus its column span.
   *  - Nothing selected (or the selection resolves to no nodes) → the full tree.
   * `groupMode` ("tree" | "leaves") chooses the grouped-outline layout or a flat leaf dump.
   */
  private buildGroupedExportConfig(
    options: ExportOptions,
    scope: ExportScope,
    columns: Column[],
    groupColumns: Column[],
  ): ExportConfig | null {
    const rowModel = this.params.core.getRowModel();
    const allRoots = rowModel.getHierarchyRoots?.()
      ?? rowModel.getGroupNodes().filter(node => node.level === 0);
    if (allRoots.length === 0) return null;

    // Resolve the active selection to a set of selected node ids + an optional column-id filter +
    // whether the (singleColumn) group column falls within the selection.
    const { nodeIds, columnIds, includeGroupColumn } = this.resolveGroupedSelection(scope, columns);

    // Prune the tree to the selection (empty selection → full tree).
    const groupRoots = nodeIds && nodeIds.size > 0 ? pruneGroupTree(allRoots, nodeIds) : allRoots;
    if (groupRoots.length === 0) return null;

    // Leaf data drives the empty-guard and (in leaves mode) the grand total. A server-side tree
    // may hold no leaves at all — every root a collapsed group — and still have group rows to write.
    const serverSide = this.serverSideExportConfig();
    const leafData: any[] = [];
    for (const root of groupRoots) collectLeafData(root, leafData);
    if (leafData.length === 0 && !serverSide.serverSide) return null;

    const aggregates =
      this.params.core.getAggregateScope() !== "none"
        ? this.params.core.getAggregateModel()
        : undefined;

    const { pinnedTopRows, pinnedBottomRows } = this.pinnedRowsForExport(scope);
    const treeAggregates = serverSide.serverSide ? {} : this.treeAggregateExportConfig(groupRoots);

    return {
      rows: leafData,
      columns,
      pinnedTopRows,
      pinnedBottomRows,
      selectedColumnIDs: scope === "selectedColumns" ? this.params.selectedColumnIDs() : undefined,
      aggregates,
      ...this.commonExportConfig(options),
      // A cell range narrows the export to the columns it covers, overriding the caller's list.
      columnIds: columnIds ?? options.columnIds,
      groupRoots,
      groupColumns,
      groupDisplayType: this.params.core.getOptions().groupDisplayType,
      treeData: !!this.params.core.getOptions().treeData,
      // Only surface the synthesized group column when the selection actually covers it — a cell
      // range that excludes the group column must not conjure it back into the export.
      autoGroupColumn: includeGroupColumn
        ? this.params.core.getColumnModel().getHierarchyColumn()
        : undefined,
      groupMode: options.groupMode ?? "tree",
      ...serverSide,
      ...treeAggregates,
      // Leaf-row colSpan is honored in grouped exports too; full-width (group) rows keep their
      // existing SUBTOTAL-header layout, so only getCellColSpan is meaningful here.
      ...this.buildSpanResolvers(),
    };
  }

  /**
   * Client-side tree data whose parents carry aggregates: the real parents by row data (so the
   * CSV and the Excel rows write their aggregated cells as the grid shows them) and the grid
   * footer's current values (so the sheet's footer says what the screen's says). Empty otherwise.
   */
  private treeAggregateExportConfig(roots: IRowNode[]): Pick<ExportConfig, "treeParents" | "footerValues"> {
    if (!this.params.core.getOptions().treeData) return {};
    const treeParents = new Map<object, IRowNode>();
    let anyAggregates = false;
    const walk = (node: IRowNode) => {
      if (node.aggregateValues && node.children?.length) {
        anyAggregates = true;
        if (!node.isGroup && node.data && typeof node.data === "object") treeParents.set(node.data, node);
      }
      for (const child of node.children ?? []) walk(child);
    };
    for (const root of roots) walk(root);
    if (!anyAggregates) return {};
    return { treeParents, footerValues: this.params.core.getRowModel().getAggregateValues() };
  }

  /**
   * Resolve the active selection (for a grouped grid) to:
   *  - `nodeIds`: the selected view-node ids (null → export the whole tree),
   *  - `columnIds`: for a cell range, the exportable columns its column span covers,
   *  - `includeGroupColumn`: whether the singleColumn group column is in scope (a cell range that
   *    excludes it must not have the group column prepended back).
   */
  private resolveGroupedSelection(
    scope: ExportScope,
    exportableColumns: Column[],
  ): { nodeIds: Set<string> | null; columnIds: string[] | undefined; includeGroupColumn: boolean } {
    const rowModel = this.params.core.getRowModel();

    // An explicit row selection spans all columns, so the group heading column remains in scope.
    const selectedRowIds = this.params.core.getSelectedRowIds();
    if (scope === "selection" && selectedRowIds.size > 0) {
      this.params.core.warnLoadedOnlySelection("export");
      return { nodeIds: new Set(selectedRowIds), columnIds: undefined, includeGroupColumn: true };
    }

    // Cell range: collect the node ids the row span covers, and map the column span to column ids.
    const range = this.params.selectionRange();
    if (scope === "selection" && range) {
      const nodeIds = new Set<string>();
      for (let i = range.rowStart; i <= range.rowEnd; i++) {
        const node = rowModel.getRowNodeAtViewIndex(i);
        if (node) nodeIds.add(node.id);
      }
      // Global leaf indices (getLeaves) → exportable columns' instanceIDs within [colStart,colEnd].
      const allLeaves = this.params.core.getColumnModel().getLeaves();
      const exportable = new Set(exportableColumns.map(c => c.instanceID));
      const columnIds: string[] = [];
      for (let c = range.colStart; c <= range.colEnd; c++) {
        const leaf = allLeaves[c];
        if (leaf && exportable.has(leaf.instanceID)) columnIds.push(leaf.instanceID);
      }
      // The synthesized group column (singleColumn mode) is only in scope if its global leaf index
      // falls inside the range's column span.
      const autoGroup = this.params.core.getColumnModel().getHierarchyColumn();
      const autoGroupIdx = autoGroup
        ? this.params.core.getColumnModel().leafColumnLookup.get(autoGroup.instanceID)?.globalIndex
        : undefined;
      const includeGroupColumn =
        autoGroupIdx != null && autoGroupIdx >= range.colStart && autoGroupIdx <= range.colEnd;

      return { nodeIds, columnIds: columnIds.length ? columnIds : undefined, includeGroupColumn };
    }

    return { nodeIds: null, columnIds: undefined, includeGroupColumn: true };
  }

  /**
   * The columns an export starts from: the displayed leaves, or every leaf in column order (hidden
   * ones included) when the caller asks for all columns or names a hidden one in `columnIds`. A
   * cell range keeps the displayed leaves, since its column indices count displayed columns.
   */
  private exportColumns(options: ExportOptions, scope: ExportScope): Column[] {
    const displayed = this.params.leafColumns()?.length ? this.params.leafColumns().slice() : [];
    if (scope === "selection" && this.params.selectionRange()) return displayed;
    const columnModel = this.params.core.getColumnModel();
    const everyLeaf = [
      ...columnModel.getLeadingColumns(),
      ...columnModel.getLeftColumns(),
      ...columnModel.getCenterColumns(),
      ...columnModel.getRightColumns(),
    ].flatMap(col => col.getLeaves()).filter(col => !col.isInternal());
    const ids = options.columnIds ?? [];
    const namesHidden = ids.length > 0 && everyLeaf.some(col =>
      col.hidden && (ids.includes(col.instanceID) || ids.includes(col.colId) || ids.includes(col.key)));
    return options.allColumns || namesHidden ? everyLeaf : displayed;
  }

  /**
   * The classes each data cell wears on screen, for `excelStyles`: the row's (`getRowClass`, then
   * the row presentation's `rowClass`), then the cell's (the presentation's `cellClass` where the
   * column inherits it, then the column's `cellClass`). Rows are matched back to their nodes so the
   * callbacks see what the body renderer gives them.
   */
  private buildCellClassResolver(): NonNullable<ExportConfig["cellClasses"]> {
    const core = this.params.core;
    const nodeByData = new Map<any, IRowNode>();
    core.getRowModel().forEachNode(node => {
      if (!node.isGroup && node.data != null && !nodeByData.has(node.data)) nodeByData.set(node.data, node);
    });
    for (const position of ["top", "bottom"] as const) {
      for (let i = 0; ; i++) {
        const node = core.getDisplayedPinnedRow(position, i);
        if (!node) break;
        if (!node.isGroup && node.data != null && !nodeByData.has(node.data)) nodeByData.set(node.data, node);
      }
    }
    const { getRowClass } = core.getOptions();
    // Per segment, since a data object can sit both in a band and in the body (a pinned model row).
    type RowInfo = { node: IRowNode; presentation?: RowPresentation; rowClasses: string[] };
    const cache = new Map<ExcelExportRowType, Map<any, RowInfo>>();
    const rowInfo = (rowData: any, rowIndex: number, rowType: ExcelExportRowType): RowInfo => {
      let segment = cache.get(rowType);
      if (!segment) cache.set(rowType, segment = new Map());
      const cached = segment.get(rowData);
      if (cached) return cached;
      const node: IRowNode = nodeByData.get(rowData)
        ?? ({ data: rowData, isGroup: false, level: 0, id: "", viewIndex: rowIndex, selected: false, type: "leaf", isExpanded: false } as IRowNode);
      const rowPinned: RowPinnedPosition | undefined =
        rowType === "pinnedTop" ? "top" : rowType === "pinnedBottom" ? "bottom" : undefined;
      const viewIndex = rowPinned ? rowIndex : (node.viewIndex >= 0 ? node.viewIndex : rowIndex);
      const presentation = core.resolveRowPresentation(node, viewIndex, rowPinned);
      const info: RowInfo = {
        node,
        presentation,
        rowClasses: [
          ...classTokens(getRowClass?.({ data: node.data, rowId: node.id, rowIndex: viewIndex, isGroup: false, node })),
          ...classTokens(presentation?.rowClass),
        ],
      };
      segment.set(rowData, info);
      return info;
    };
    return (rowData, col, rowIndex, rowType) => {
      const { node, presentation, rowClasses } = rowInfo(rowData, rowIndex, rowType);
      const inherited = col.inheritsRowPresentation("cellClass") ? classTokens(presentation?.cellClass) : [];
      let own: string[] = [];
      if (col.cellClass != null) {
        if (typeof col.cellClass === "function") {
          const params: CellClassParams = {
            value: core.getNodeCellValue(col, node),
            data: node.data,
            rowId: node.id,
            rowIndex: node.viewIndex >= 0 ? node.viewIndex : rowIndex,
            colDef: col.col,
            rowPresentation: presentation,
            node,
            isGroup: false,
          };
          own = classTokens(col.cellClass(params));
        } else {
          own = classTokens(col.cellClass);
        }
      }
      return [...rowClasses, ...inherited, ...own];
    };
  }

  private resolveExportScope(options: ExportOptions): ExportScope {
    if (options.scope) return options.scope;
    if (options.columnIds && options.columnIds.length > 0) return "all";
    const range = this.params.selectionRange();
    if (range && (range.rowEnd >= range.rowStart || range.pinnedTop || range.pinnedBottom)) {
      return "selection";
    }
    if (this.params.core.hasRowSelection()) return "selection";
    if (this.params.selectedColumnIDs().size > 0) return "selectedColumns";
    return "all";
  }

  /**
   * The pinned band rows an export should include, in band order. For a cell-range selection the
   * range's pinned segments decide; every other scope exports the full bands (row-id selections
   * can't cover band rows, so they contribute none). A pinned group row (and the ancestors pinned
   * with it) has no data object, so it travels as a {@link PinnedGroupRow}.
   */
  private pinnedRowsForExport(scope: ExportScope): { pinnedTopRows: any[]; pinnedBottomRows: any[] } {
    const range = scope === "selection" ? this.params.selectionRange() : null;
    const rowIdSelection = scope === "selection" && !range;
    const collect = (position: "top" | "bottom") => {
      const rows: any[] = [];
      if (rowIdSelection) return rows;
      const segment: PinnedRangeSegment | undefined = range
        ? (position === "top" ? range.pinnedTop : range.pinnedBottom)
        : undefined;
      if (range && !segment) return rows;
      for (let i = segment?.start ?? 0; segment == null || i <= segment.end; i++) {
        const node = this.params.core.getDisplayedPinnedRow(position, i);
        if (!node) break;
        // A group row has no data object: the marker carries its node, written as the band shows it.
        rows.push(node.isGroup ? new PinnedGroupRow(node) : node.data);
      }
      return rows;
    };
    return { pinnedTopRows: collect("top"), pinnedBottomRows: collect("bottom") };
  }

  private getRowsForExport(includeAllRows: boolean): any[] {
    const rows: any[] = [];
    if (includeAllRows) {
      this.params.core.getRowModel().forEachNodeAfterFilterAndSort((node) => {
        rows.push(node.data);
      });
      return rows;
    }

    for (let i = 0; i < this.params.core.getRowModel().getViewCount(); i++) {
      const node = this.params.core.getRowModel().getRowNodeAtViewIndex(i);
      if (node) rows.push(node.data);
    }
    return rows;
  }

  private defaultExportFileName(format: "csv" | "excel", options: ExportOptions): string {
    const ext = format === "csv" ? "csv" : "xlsx";
    if (this.params.core.getPivotMode()) return `grid-pivot.${ext}`;
    if (options.columnIds && options.columnIds.length === 1) {
      const col = this.params.core.getColumnModel().getById(options.columnIds[0]);
      if (col) return `${col.label ?? col.key}.${ext}`;
    }
    const scope = this.resolveExportScope(options);
    if (scope === "selection") return `grid-selection.${ext}`;
    if (scope === "selectedColumns") return `grid-columns.${ext}`;
    return `grid-all.${ext}`;
  }
}
