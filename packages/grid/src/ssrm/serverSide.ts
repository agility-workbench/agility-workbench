import { ServerSideDataError, type ServerSideDataErrorReason } from "./serverSideDataError";
import { CachedBlock, resolveMaxBlocks, selectBlocksToEvict } from "./blockCache";
import { IRowModel, IRowModelRequestParams, RowModelType, RowTransaction, RowTransactionResult, ServerSideRefreshOptions } from "../interfaces/iRowModel";
import { createRowIdFactory, IRowNode, isExpandableNode } from "../interfaces/iRowNode";
import { AggregateKind, AggregateModel, AggregateScope, AggregateType } from "../interfaces/aggregate";
import { GridOptions, TreeDataServerOptions } from "../interfaces/gridOptions";
import { IRowModelListener } from "../interfaces/iRowModelListener";
import { AggregateCalculator } from "../aggregate/calculator";
import { Column } from "../column/column";
import { writeKeyPath } from "../column/keyPath";
import { BLANK_GROUP_KEY, groupKeyForValue, groupNodeId } from "../csrm/rowGroup";
import { labelFor } from "../csrm/treeData";
import { identityPivotResolution, PIVOT_TOTAL_GROUP_ID } from "../csrm/pivot";
import { isPivotResultColId, PivotDiscovery, PivotRequestState } from "../interfaces/pivot";
import { resolveLocaleText } from "../interfaces/locale";
import { resolveServerPivotFields, serializeServerPivot } from "./serverPivot";
import {
  IServerSideAggregationRequest,
  IServerSideDataSource,
  IServerSideFilter,
  IServerSideGroupKey,
  IServerSideQuickFilter,
  IServerSideRequest,
  IServerSideResult,
  IServerSideSort,
  IServerSideTreeParent,
} from "../interfaces/serverSide";

export type ServerSideRequest = IServerSideRequest;
export type ServerSideResult = IServerSideResult;
export type ServerSideDataSource = IServerSideDataSource;
export type ServerSideAggregationRequest = IServerSideAggregationRequest;
export type ServerSideAggregationSource = NonNullable<IServerSideDataSource["getAggregates"]>;

// The children of one parent ("listing"). The root listing (id "") holds top-level rows: group
// rows while grouping is active, tree roots in tree mode, leaf rows otherwise. Child listings
// exist only for parents that have been expanded (or default-expanded) — nothing below a collapsed
// parent is ever requested.
interface ChildListing<Row> {
  /** Owning parent node id; "" for the root listing. */
  id: string;
  /** Raw-value path sent to the server (empty for root, and always empty in tree mode). */
  groupKeys: IServerSideGroupKey[];
  /** Display-key path (stringified values / blank placeholder) used to derive child node ids.
   * Empty in tree mode, where child ids come from the rows themselves. */
  path: string[];
  /** Tree mode only: the parent this listing asks the server about (absent on the root listing).
   * Its `path` is the row-id chain root→parent, which also gives the listing's depth. */
  treeParent?: IServerSideTreeParent;
  /** Loaded child nodes keyed by child index within this listing. */
  nodes: Map<number, IRowNode<Row>>;
  /** Immediate children discovered so far; equals the exact count once `counted`. */
  knownCount: number;
  /** True once the server reported totalRows or a short block pinned the end. */
  counted: boolean;
  /** Block start indices with an in-flight request (dedupes concurrent fetches). */
  inFlight: Set<number>;
  /** Block start → last-use stamp (see `serverSideMaxBlocks`). Stamped when a block's rows are
   * ingested and whenever a viewport scan touches it; read only by the eviction pass. */
  blockUse: Map<number, number>;
  /** Bumped by a transaction that shifts this listing's child indices. A fetch started under an
   * older value answers for pre-transaction indices, so its rows are discarded on arrival. */
  epoch: number;
}

// One contiguous run of a listing's child indices in the flattened display list. Runs break only
// at loaded expanded parents (whose own row ends a run and whose subtree is spliced in after), so
// the segment count is proportional to the number of expanded parents, not the row count.
interface FlatSegment {
  listingId: string;
  childStart: number;
  childEnd: number;
  flatStart: number;
}

const ROOT_LISTING_ID = "";

/** How many entries of the ascending array `sorted` are below `value` (binary search). */
function countBelow(sorted: number[], value: number): number {
  let lo = 0;
  let hi = sorted.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (sorted[mid] < value) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

export class ServerSideRowModel<Row extends object = any> implements IRowModel<Row> {
  private listings: Map<string, ChildListing<Row>> = new Map();
  private nodesMap: Map<string, IRowNode<Row>> = new Map();
  private segments: FlatSegment[] = [];
  private flatTotal = 0;
  private totalKnown = true;
  // Exclusive flat end of each expanded loaded parent's subtree (its own row, descendants, and any
  // probe slot). Rebuilt with the segments; lets the sticky overlay know where a parent's block
  // ends without its rows being loaded.
  private subtreeEndFlat: Map<string, number> = new Map();

  // Per-group expansion overrides (group node id → expanded). Survives purges so sorting/filtering
  // and refreshes keep the expanded tree; ids are content-derived paths, so they stay stable.
  private expansion: Map<string, boolean> = new Map();

  private groupBy: Column[] = [];
  private viewStartRow = 0;
  private viewEndRow = 0;
  private paginate = false;

  private aggregateScope: AggregateScope = "all";
  private aggregates: AggregateModel[] = [];
  private leafColumns: Column[] = [];
  private aggregateValues: Map<string, any> = new Map();
  private aggregateCalculator = new AggregateCalculator();
  private aggregateRequestSeq = 0;
  // The last whole-dataset totals asked of the server, by request (see fetchServerTotals): block
  // arrivals, page moves and expansion re-run the footer, but none of them changes the totals.
  private serverTotals: { key: string; owner: unknown; values: Promise<Record<string, any>> } | null = null;
  // Bumped when the server's data may have changed under an unchanged request (a refresh, a
  // transaction); together with storeGeneration it is part of every totals cache key.
  private totalsEpoch = 0;

  // Bumped on every purge; block responses from an older generation are dropped.
  private storeGeneration = 0;
  private lastRequestParams: IRowModelRequestParams | null = null;
  // Highest request id the core has handed us. Async completions report with THIS id, not the id
  // that started the fetch: the core drops callbacks whose id trails its counter by more than one,
  // and a renderer-issued viewport request can bump the counter while a block is in flight (e.g.
  // expanding a group emits rows synchronously, the renderer immediately requests the missing
  // children, and the expand fetch's own id is stale by the time it resolves). Data staleness is
  // guarded by storeGeneration here, not by ids.
  private latestRequestId = -1;
  // Number of in-flight block fetches; the loading overlay shows on 0→1 and hides on →0 so
  // concurrent fetches can't strand or flicker it.
  private loadingDepth = 0;
  private warnedNoRowId = false;

  private readonly blockSize: number;
  // Block cache cap (`serverSideMaxBlocks`); undefined keeps every block until a purge.
  private readonly maxBlocks?: number;
  // Monotonic clock behind the per-block last-use stamps.
  private useClock = 0;
  // Where the user is looking, for the eviction pass's "never in or next to the viewport" rule.
  // The renderer's drawn window (view indices) when it reports one, else the flat range of the
  // newest viewport request — the renderer asks for the first missing block inside its window, so
  // that block plus one block either side covers the window.
  private renderedRange: { start: number; end: number } | null = null;
  private lastViewportRange: { start: number; end: number } | null = null;
  // The window the current fill is loading (flat range, before page clamping): set by every
  // request that fills a target window (init, refresh, sort, filter, page, expand, transaction),
  // cleared once a pass over it finds nothing left to fetch. Every chained completion fills THIS
  // window, never the one its own (possibly superseded) request named, and eviction never drops a
  // block inside it — otherwise a cap smaller than the window evicts what the chain re-requests
  // next, without end.
  private fillRange: { start: number; end: number } | null = null;
  // Fetches started by a fill (non-viewport) still awaiting their response; a fill retires only
  // when none remain and a pass issues nothing new.
  private fillFetchesInFlight = 0;
  // Bumped per dispatched fetch, so a fill pass can tell whether it asked for anything.
  private fetchSeq = 0;
  private getId: (row: Row) => string;
  // Server-side tree data: the hierarchy is the rows' own (`hasChildren` per row, children fetched
  // per parent), not a column-value grouping. Fixed at construction — the relationship mode
  // decides the row shape and cannot change on a mounted grid.
  private readonly treeOptions?: TreeDataServerOptions<Row>;

  // Pivot mode (`params.pivot` present). The server names the generated columns' fields on its
  // root responses (`pivotFields`); `pivotStamps` maps each kept field to the generated leaf's
  // instanceID, which is what group rows are stamped under (see buildGroupAggregates), and
  // `pivotFieldByColId` turns a sort on a generated column back into the server's field.
  private pivot: PivotRequestState | null = null;
  // Everything the rows and generated columns are derived from: a change is a structural reload.
  private pivotSignature = "";
  private pivotStamps: Map<string, string> = new Map();
  private pivotFieldByColId: Map<string, string> = new Map();
  private warnedPivotFields = false;
  private readonly pivotTotalLabel: string;

  constructor(
    private opts: GridOptions,
    readonly listener: IRowModelListener,
    public serverDataSource?: IServerSideDataSource,
    public serverAggregationSource?: IServerSideDataSource["getAggregates"],
  ) {
    this.getId = createRowIdFactory(opts);
    this.blockSize = Math.max(1, opts.serverSideBlockSize ?? opts.pageSize ?? 100);
    this.maxBlocks = resolveMaxBlocks(opts.serverSideMaxBlocks);
    this.treeOptions = opts.treeData?.mode === "server"
      ? opts.treeData as TreeDataServerOptions<Row>
      : undefined;
    this.pivotTotalLabel = resolveLocaleText(opts, "pivotTotal");
  }

  private get treeMode(): boolean {
    return this.treeOptions != null;
  }

  getType(): RowModelType {
    return "serverSide";
  }

  /**
   * Mirror a change the application has already made on the server into the loaded store, without
   * a refetch. The grid tells the server nothing: later block fetches must agree with the result.
   *
   * - remove: a loaded row leaves its listing, later child indices shift down and the listing's
   *   count drops; a group row or tree parent takes its loaded subtree with it. Unloaded ids are
   *   skipped and not counted (purge with `refreshServerSideData` to drop them from the server's
   *   answer instead).
   * - update: a loaded row's `data` is replaced on the same node (id, selection, focus, pins and
   *   expansion stay). A group row re-reads its server-stamped aggregates and child count from the
   *   new data; nothing else is recomputed — a leaf update does not touch its group's aggregates.
   *   A row's place in the hierarchy never moves through an update (remove + add does that).
   * - add: inserted into the one listing `tx.route` names, at `tx.addIndex` (append when omitted);
   *   later indices shift up. An id already loaded is an update of that row, as client-side.
   *
   * A structural change discards fetches still in flight for the listings it shifted (their rows
   * are at pre-transaction indices) and the follow-up "transaction" request re-requests whatever
   * the view is missing. Pure updates leave in-flight fetches alone.
   */
  applyTransaction(tx: RowTransaction<Row>): RowTransactionResult {
    // The application changed rows on the server: totals asked for before may be stale.
    this.totalsEpoch++;
    const shifted = new Set<ChildListing<Row>>();
    const removed = tx.remove?.length ? this.removeLoadedRows(tx.remove, shifted) : 0;
    let updated = 0;
    for (const { rowId, row } of tx.update ?? []) {
      if (this.updateLoadedRow(rowId, row)) updated++;
    }
    let added = 0;
    if (tx.add?.length) {
      const result = this.addRowsToListing(tx, shifted);
      added = result.added;
      updated += result.updated;
    }
    if (shifted.size > 0) {
      for (const listing of shifted) {
        listing.epoch++;
        // Clear the dedupe set so the re-request is not mistaken for the discarded fetch.
        listing.inFlight.clear();
      }
      this.rebuildFlat();
    }
    return { added, updated, removed };
  }

  diffRows(_rows: Row[]): null {
    // The server owns the row set, so there is nothing local to diff against; the core falls back
    // to a replacement. Both wrappers skip rowData entirely on this model.
    return null;
  }

  isValid(): boolean {
    return this.serverDataSource?.getRows != null;
  }

  // Direct data replacement (api.setRowData on a server-side grid): the rows become the fully
  // counted root listing at the current level (group rows when grouping is active).
  setRows(rows: Row[], totalRows: number = rows.length, startRow: number = 0, replace: boolean = true) {
    if (replace) this.purgeStore();
    const root = this.getOrCreateListing(ROOT_LISTING_ID, [], []);
    this.ingestRows(root, rows, startRow, { totalRows });
    root.counted = true;
    this.rebuildFlat();
  }

  async refreshData(): Promise<boolean> {
    if (!this.lastRequestParams) return false;
    this.applyRequest({ ...this.lastRequestParams, reason: "refresh" });
    return true;
  }

  getRowCount(): number {
    return this.flatTotal;
  }

  isTotalRowCountKnown(): boolean {
    return this.totalKnown;
  }

  forEachNode(callback: (node: IRowNode, idx: number) => void): void {
    // All loaded DATA rows in document order, regardless of expansion (mirrors the client-side
    // model, whose forEachNode skips synthetic group nodes). A server tree parent is a data row
    // that also owns children, so it is both visited and descended into.
    let idx = 0;
    // Listings on the walk's current path: tree ids the server failed to keep unique can make a
    // listing reachable from its own descendant, and it is descended into once, not without end.
    const onPath = new Set<string>();
    const walk = (listing: ChildListing<Row> | undefined) => {
      if (!listing || onPath.has(listing.id)) return;
      onPath.add(listing.id);
      for (const childIdx of this.sortedIndices(listing)) {
        const node = listing.nodes.get(childIdx)!;
        if (!node.isGroup) callback(node, idx++);
        walk(this.listings.get(node.id));
      }
      onPath.delete(listing.id);
    };
    walk(this.listings.get(ROOT_LISTING_ID));
  }

  forEachNodeAfterFilterAndSort(callback: (node: IRowNode, idx: number) => void): void {
    // Visible flattened order: group rows and leaves of expanded subtrees, collapsed ones skipped.
    let idx = 0;
    for (const seg of this.segments) {
      const listing = this.listings.get(seg.listingId);
      if (!listing) continue;
      for (let childIdx = seg.childStart; childIdx < seg.childEnd; childIdx++) {
        const node = listing.nodes.get(childIdx);
        if (node) callback(node, idx);
        idx++;
      }
    }
  }

  forEachNodeAfterFilter(callback: (node: IRowNode, idx: number) => void): void {
    // Filtering and sorting are both applied by the server before rows enter the local cache, so
    // there is no distinct pre-sort order to traverse. Match the post-filter-and-sort view.
    this.forEachNodeAfterFilterAndSort(callback);
  }

  getGroupNodes(): IRowNode[] {
    const out: IRowNode[] = [];
    for (const listing of this.listings.values()) {
      for (const node of listing.nodes.values()) {
        // Tree mode has no synthetic group rows at all: its addressable hierarchy nodes are the
        // loaded data rows that own children — the same set the client-side tree model reports
        // here — so saved-view expansion capture/restore keys on parents on both row models.
        if (this.treeMode ? isExpandableNode(node) : node.isGroup) out.push(node);
      }
    }
    return out;
  }

  /**
   * The hierarchy as displayed, as a snapshot: clones of the loaded root nodes, each expanded
   * parent carrying clones of its listing's loaded children, recursively. A collapsed parent
   * carries none (the grid shows none), and a slot that was never fetched is simply absent — so
   * the exporter, this method's consumer, writes exactly the rows the store holds in the shape the
   * user sees. Live nodes are never given a `children` array: `isExpandableNode` and the sticky
   * stack read it, and a server parent's chevron comes from `expandable`, not from materialized
   * children.
   */
  getHierarchyRoots(): IRowNode[] {
    const root = this.listings.get(ROOT_LISTING_ID);
    if (!root) return [];
    const roots = this.snapshotListing(root, new Set());
    // Tree mode: every loaded top-level row is a hierarchy root (a root leaf is a one-node tree).
    if (this.treeMode) return roots;
    if (this.groupBy.length === 0 && !this.pivot) return [];
    return roots.filter(n => n.isGroup);
  }

  private snapshotListing(listing: ChildListing<Row>, onPath: Set<string>): IRowNode<Row>[] {
    // Listings on the walk's current path, exactly as forEachNode keeps them: tree ids the server
    // failed to keep unique can make a listing reachable from its own descendant.
    onPath.add(listing.id);
    const out: IRowNode<Row>[] = [];
    // The same slot bound as the flattening, so a row past a listing's known end stays unseen.
    const slots = listing.knownCount + (listing.counted ? 0 : 1);
    for (const childIdx of this.sortedIndices(listing)) {
      if (childIdx >= slots) break;
      const node = listing.nodes.get(childIdx)!;
      const clone: IRowNode<Row> = { ...node };
      const children = isExpandableNode(node) && node.isExpanded ? this.listings.get(node.id) : undefined;
      if (children && !onPath.has(children.id)) clone.children = this.snapshotListing(children, onPath);
      out.push(clone);
    }
    onPath.delete(listing.id);
    return out;
  }

  getViewCount() {
    if (!this.paginate) return this.flatTotal;
    return Math.max(0, Math.min(this.flatTotal, this.viewEndRow) - this.viewStartRow);
  }

  getViewTotalCount() {
    // Server-side filtering happens on the server, so the flattened total already reflects it.
    // It may be an estimate while a listing is open-ended — `isTotalRowCountKnown()` reports that,
    // and callers that must not guess (aria-rowcount) check it.
    return this.flatTotal;
  }

  getRowNodeAt(index: number): IRowNode<Row> | undefined {
    return this.getRowNodeAtViewIndex(index);
  }

  getRowNodeAtViewIndex(viewRowIndex: number): IRowNode<Row> | undefined {
    const flatIdx = (this.paginate ? this.viewStartRow : 0) + viewRowIndex;
    const seg = this.findSegment(flatIdx);
    if (!seg) return undefined;
    const listing = this.listings.get(seg.listingId);
    return listing?.nodes.get(seg.childStart + (flatIdx - seg.flatStart));
  }

  getRowNode(id: string): IRowNode<Row> | undefined {
    return this.nodesMap.get(id);
  }

  getViewIndexInFullView(id: string): number | undefined {
    const node = this.nodesMap.get(id);
    if (!node || node.viewIndex < 0) return undefined;
    // Only slots inside the current window get their (page-local) viewIndex restamped, so a node the
    // store still holds from an earlier page or an out-of-window block carries a stale one. The
    // server owns the row order, so there is nothing to recompute from here: confirm the slot really
    // is this row's and otherwise report "no slot" rather than guessing.
    if (this.getRowNodeAtViewIndex(node.viewIndex)?.id !== id) return undefined;
    return (this.paginate ? this.viewStartRow : 0) + node.viewIndex;
  }

  // View index of an expandable row's last visible descendant (its own index when collapsed or
  // empty) — a group node, or a tree parent in tree mode.
  // Derived from the flattened spans, so it stays correct when the group's rows are not loaded —
  // the sticky overlay needs the block end of groups whose children are still lazy blocks. For an
  // uncounted listing the span ends at the probe slot and extends as blocks arrive.
  getSubtreeEndViewIndex(groupId: string): number | undefined {
    const node = this.nodesMap.get(groupId);
    if (!node || !isExpandableNode(node)) return undefined;
    const end = this.subtreeEndFlat.get(groupId);
    if (end == null) return node.viewIndex;
    const viewOffset = this.paginate ? this.viewStartRow : 0;
    return end - 1 - viewOffset;
  }

  // Root-first chain of the loaded ancestor nodes owning a view slot (group nodes, or tree parents
  // in tree mode), excluding the slot's own row. Resolves through the segment index, so it works
  // for slots whose row data has not loaded yet (a parent is always loaded before its
  // descendants).
  getAncestorChainAtViewIndex(viewRowIndex: number): IRowNode<Row>[] {
    const flatIdx = (this.paginate ? this.viewStartRow : 0) + viewRowIndex;
    const seg = this.findSegment(flatIdx);
    if (!seg) return [];
    const chain: IRowNode<Row>[] = [];
    let id: string | undefined = seg.listingId || undefined;
    while (id) {
      const node = this.nodesMap.get(id);
      if (!node) break;
      chain.push(node);
      id = node.parentId;
    }
    return chain.reverse();
  }

  setCellValue(rowId: string, key: string, value: any, write?: (node: IRowNode<Row>) => boolean): boolean {
    const node = this.nodesMap.get(rowId);
    if (!node) return false;
    // A column `valueSetter` writes the row itself; otherwise the key (or its dot path) takes it.
    return write ? write(node) : writeKeyPath(node.data, key, value);
  }

  applyRequest(params: IRowModelRequestParams): void {
    this.latestRequestId = Math.max(this.latestRequestId, params.id);
    if (params.reason !== "viewport") {
      this.lastRequestParams = params;
    }
    this.aggregateScope = this.normalizeAggregateScope(params.aggregateScope);
    this.aggregates = params.aggregates.slice();
    this.leafColumns = params.leafColumns.slice();
    this.pivot = params.pivot ?? null;
    const pivotSignature = this.computePivotSignature(params);
    const pivotChanged = pivotSignature !== this.pivotSignature;

    if (params.reason === "aggregateScope"
      // A measure edit while pivoted changes the generated columns: only an unchanged pivot (an
      // aggregate request for some other reason) is footer-only.
      || (params.reason === "aggregateModel" && (this.pivot ? !pivotChanged : this.groupBy.length === 0))) {
      // Footer-only change: no per-group values to refetch.
      void this.reAggregate(params.id, params.reason === "aggregateScope" ? "aggregateScope" : "aggregateModel", params.aggregateReason);
      return;
    }
    if (this.aggregates.length > 0) {
      this.aggregateRequestSeq++;
    }

    if (params.reason === "viewport") {
      this.paginate = params.paginate;
      this.lastViewportRange = { start: params.range.start, end: params.range.end };
      const range = params.loadRange ?? params.range;
      this.ensureRange(params, range.start, range.end);
      return;
    }

    this.paginate = params.paginate;
    this.viewStartRow = params.paginate ? params.range.start : 0;
    this.viewEndRow = params.paginate ? params.range.end : Number.MAX_SAFE_INTEGER;

    if (params.reason === "group" && params.groupExpansion) {
      this.applyGroupExpansion(params);
      return;
    }

    if (params.reason === "pagination" || params.reason === "page") {
      // A new page opens at its top: the previous page's viewport request no longer says where the
      // user is looking (the eviction pass falls back to the page's first block).
      this.lastViewportRange = null;
      // Page moves reuse cached blocks; only missing ones are fetched.
      this.rebuildFlat();
      this.emitRows(params, params.reason);
      this.startFill(params);
      void this.reAggregate(params.id, "aggregateModel", params.aggregateReason ?? "rows");
      return;
    }

    if (params.reason === "transaction") {
      // applyTransaction already edited the store in place; this request only re-derives and
      // repaints. No purge — that would throw away exactly the rows the transaction kept — and the
      // store generation stays put, so the core keeps the edit history (as client-side does).
      this.rebuildFlat();
      this.emitRows(params, "transaction");
      // Refill where the user is looking, not the core's page range (row 0 when not paginating):
      // the discarded in-flight blocks and any slot a removal pulled into view.
      this.startFill(params, this.lookWindow(params.loadRange ?? params.range));
      void this.reAggregate(params.id, "aggregateModel", params.aggregateReason ?? "rows");
      return;
    }

    // Structural reload: init / refresh / sort / filter / grouping model change / aggregate model
    // change while grouped. The block store is invalidated wholesale; expansion state survives and
    // expanded-but-visible subtrees re-fetch lazily as the renderer finds their rows missing.
    this.groupBy = params.groupColumns.slice();
    this.purgeStore();
    if (pivotChanged) {
      const entering = this.pivotSignature === "";
      // The fields a server named answer for the old measures; the next root response names them
      // afresh. On a change within pivot mode the generated columns stay laid out meanwhile and
      // are reconciled when it arrives.
      this.pivotSignature = pivotSignature;
      this.pivotStamps = new Map();
      this.pivotFieldByColId = new Map();
      // Entering pivot mode: swap to the pivot layout now rather than when the first response
      // lands, so the source columns do not stay on screen over a pending pivot. Nothing is
      // discovered yet — with pivot columns that is no generated column at all, without them the
      // one-per-measure columns the response will fill.
      if (entering && this.pivot) {
        this.reportPivotDiscovery({
          roots: [],
          valueEntries: this.pivot.valueEntries,
          pivotColumnCount: this.pivot.columns.length,
          truncatedLeafCount: 0,
        });
      }
    }
    if (this.isPivotUnconfigured()) {
      // Pivot mode with no role filled shows nothing, so there is nothing to ask the server: an
      // empty discovery clears the generated layout, and an empty counted root is the whole view.
      this.reportPivotDiscovery({ roots: [], valueEntries: [], pivotColumnCount: 0, truncatedLeafCount: 0 });
      this.getOrCreateListing(ROOT_LISTING_ID, [], []).counted = true;
      this.rebuildFlat();
      this.emitRows(params, params.reason, true);
      void this.reAggregate(params.id, "aggregateModel", params.aggregateReason ?? "rows");
      return;
    }
    this.rebuildFlat();
    if (!this.isValid()) {
      this.listener.onError(params.id, new Error("Server-side row model requires a data source."));
      return;
    }
    this.startFill(params);
  }

  /** "" outside pivot mode; otherwise the pivot inputs the rows and generated columns come from. */
  private computePivotSignature(params: IRowModelRequestParams): string {
    const pivot = params.pivot;
    if (!pivot) return "";
    return JSON.stringify([
      params.groupColumns.map(col => col.key),
      pivot.columns.map(col => col.key),
      pivot.valueEntries.map(entry => [entry.column.key, entry.colId, entry.type]),
      pivot.maxPivotColumns,
      // Total columns change the fields the server returns, so toggling them reloads.
      pivot.columns.length > 0 ? pivot.rowTotals ?? null : null,
    ]);
  }

  /** Pivot mode with no row group, no pivot column and no value (the blank-pivot canvas). */
  private isPivotUnconfigured(): boolean {
    return this.pivot != null
      && this.groupBy.length === 0
      && this.pivot.columns.length === 0
      && this.pivot.valueEntries.length === 0;
  }

  /** Ungrouped pivot: the root listing is the single grand-total row. */
  private isPivotTotalListing(listing: ChildListing<Row>): boolean {
    return this.pivot != null && this.groupBy.length === 0 && listing.id === ROOT_LISTING_ID;
  }

  // Hand the core a discovery (it reconciles the generated columns and answers colId →
  // instanceID) and keep the field → instanceID stamps group rows are filled from.
  private reportPivotDiscovery(discovery: PivotDiscovery, fieldByColId: Map<string, string> = new Map()): void {
    const resolution = this.listener.onPivotResult
      ? this.listener.onPivotResult(this.latestRequestId, discovery)
      : identityPivotResolution(discovery);
    const stamps = new Map<string, string>();
    for (const [colId, field] of fieldByColId) stamps.set(field, resolution.get(colId) ?? colId);
    this.pivotStamps = stamps;
    this.pivotFieldByColId = fieldByColId;
  }

  // A root response while pivoting: its `pivotFields` declare the generated columns.
  private applyPivotFields(result: IServerSideResult | undefined): void {
    const pivot = this.pivot!;
    const fields = result?.pivotFields;
    if (!Array.isArray(fields)) {
      if (!this.warnedPivotFields) {
        this.warnedPivotFields = true;
        console.warn(
          "Server-side pivot: a root response carried no pivotFields, so the generated columns were "
          + "left as they were. Return the complete pivotFields list on every root-listing response "
          + "while request.pivot is present.",
        );
      }
      return;
    }
    const { discovery, fieldByColId, ignoredCount } = resolveServerPivotFields(fields, pivot);
    if (ignoredCount > 0 && !this.warnedPivotFields) {
      this.warnedPivotFields = true;
      console.warn(
        `Server-side pivot: ignored ${ignoredCount} pivotFields entr${ignoredCount === 1 ? "y" : "ies"} `
        + "naming a measure that was not requested (valueKey + aggregate must match request.pivot.values) "
        + "or carrying a pivotKeys array of the wrong length (one value per request.pivot.pivotBy key).",
      );
    }
    this.reportPivotDiscovery(discovery, fieldByColId);
  }

  /**
   * Bumped whenever loaded listings are discarded wholesale (a structural reload — init, refresh,
   * sort, filter, grouping — or a purge refresh). The core clears edit history when it moves: the
   * rows those edits were recorded against are gone. A soft refresh refetches in place and does
   * not move it.
   */
  getStoreGeneration(): number {
    return this.storeGeneration;
  }

  setAggregateScope(scope: AggregateScope): void {
    this.aggregateScope = this.normalizeAggregateScope(scope);
  }

  getAggregateValues(): Map<string, any> {
    return new Map(this.aggregateValues);
  }

  // Re-invoke the data source for the whole store, one group subtree (`groupKeys`), or one row's
  // subtree (`rowId`, server tree data) — see IGridAPI.refreshServerSideData. purge=true drops
  // affected rows immediately; purge=false keeps them rendered while blocks in the current view
  // refetch and swap in place (off-view blocks are dropped and lazily reload on scroll).
  async refreshServerSideData(options: ServerSideRefreshOptions | undefined, requestId: number): Promise<boolean> {
    if (!this.isValid()) return false;
    this.latestRequestId = Math.max(this.latestRequestId, requestId);
    // A refresh re-asks the server for its data, totals included.
    this.totalsEpoch++;
    const purge = options?.purge === true;
    const targetId = this.resolveRefreshTarget(options);
    const target = this.listings.get(targetId);
    // A named subtree the store does not hold: an unknown group path, or a row whose children have
    // never been fetched (nothing below a collapsed parent is loaded, so there is nothing to
    // refresh). Say so rather than silently refreshing the whole store.
    if (targetId !== ROOT_LISTING_ID && !target) return false;

    // Which listings the target subtree covers. Deliberately an ancestor walk over `parentId`, not
    // a string-prefix test on listing ids: group ids are "/"-joined display paths, but tree
    // listings are keyed by the app's own row ids, which say nothing about ancestry. Resolved up
    // front so dropping a listing (which unregisters its nodes) cannot break a later chain walk.
    const affected = Array.from(this.listings.values()).filter(listing => this.inSubtree(listing, targetId));

    if (purge) {
      for (const listing of affected) {
        if (this.listings.has(listing.id)) this.dropListing(listing);
      }
      this.storeGeneration++;
      this.rebuildFlat();
      this.emitRows({ id: requestId } as IRowModelRequestParams, "refresh", true);
      // "refresh" (not "viewport") so completed blocks chain ensureViewRange and expanded
      // subtrees reload without waiting for the renderer's missing-row scan.
      this.startFill({ ...this.viewportParams(requestId), reason: "refresh" });
      return true;
    }

    // Soft refresh: refetch view-intersecting blocks in place, drop the rest of the subtree's
    // loaded blocks so stale off-screen rows cannot linger (they reload lazily on scroll).
    const viewBlocks = this.collectViewBlocks();
    const params = this.viewportParams(requestId);
    for (const listing of affected) {
      // Dropping a node takes its child listings with it, so a deeper entry in the snapshot can
      // already be gone by the time the loop reaches it.
      if (!this.listings.has(listing.id)) continue;
      const keep = viewBlocks.get(listing.id) ?? new Set<number>();
      for (const childIdx of Array.from(listing.nodes.keys())) {
        const block = Math.floor(childIdx / this.blockSize) * this.blockSize;
        if (!keep.has(block)) this.dropNodeAt(listing, childIdx);
      }
      for (const block of keep) {
        this.fetchBlock(listing, block, params, true);
      }
    }
    if (targetId === ROOT_LISTING_ID && !this.listings.has(ROOT_LISTING_ID)) {
      this.ensureViewRange(params);
    }
    return true;
  }

  /**
   * Listing id the refresh is scoped to: a group path (`groupKeys`), a row's children listing
   * (`rowId`, server tree data), or the root listing when neither is given. The two scopes address
   * different stores — a store is either grouped or a tree — so asking for both is a caller bug
   * worth saying out loud rather than resolving by precedence in silence.
   */
  private resolveRefreshTarget(options: ServerSideRefreshOptions | undefined): string {
    if (options?.groupKeys?.length) {
      if (options.rowId != null) {
        console.warn("refreshServerSideData takes groupKeys or rowId, not both; ignoring rowId.");
      }
      return groupNodeId(options.groupKeys.map(k => this.toDisplayKey(k.value)));
    }
    if (options?.rowId != null) return options.rowId;
    return ROOT_LISTING_ID;
  }

  /** Whether a listing sits at or below the target listing, by walking its owner's ancestors. */
  private inSubtree(listing: ChildListing<Row>, targetId: string): boolean {
    if (targetId === ROOT_LISTING_ID) return true;
    let id: string | undefined = listing.id || undefined;
    while (id) {
      if (id === targetId) return true;
      id = this.nodesMap.get(id)?.parentId;
    }
    return false;
  }

  destroy(): void {
    this.listings.clear();
    this.nodesMap.clear();
    this.segments = [];
  }

  // ---------------------------------------------------------------------------------------------
  // Store maintenance

  private purgeStore(): void {
    this.listings.clear();
    this.nodesMap.clear();
    this.segments = [];
    this.subtreeEndFlat.clear();
    this.flatTotal = 0;
    this.storeGeneration++;
  }

  private dropListing(listing: ChildListing<Row>): void {
    // Unregister first: a listing reachable from its own descendant (tree ids the server failed to
    // keep unique) is then dropped once instead of recursing without end.
    this.listings.delete(listing.id);
    for (const node of listing.nodes.values()) {
      this.unregisterNode(node);
      const child = this.listings.get(node.id);
      if (child) this.dropListing(child);
    }
  }

  private dropNodeAt(listing: ChildListing<Row>, childIdx: number): void {
    const node = listing.nodes.get(childIdx);
    if (!node) return;
    listing.nodes.delete(childIdx);
    this.unregisterNode(node);
    const child = this.listings.get(node.id);
    if (child) this.dropListing(child);
  }

  /** Remove a node's id → node entry, but only while it still points at this node: during a soft
   * refresh a row that moved to another parent is already registered from its new slot by the
   * time its old slot is dropped, and that fresher registration must survive. */
  private unregisterNode(node: IRowNode<Row>): void {
    if (this.nodesMap.get(node.id) === node) this.nodesMap.delete(node.id);
  }

  private getOrCreateListing(
    id: string,
    groupKeys: IServerSideGroupKey[],
    path: string[],
    treeParent?: IServerSideTreeParent,
  ): ChildListing<Row> {
    let listing = this.listings.get(id);
    if (!listing) {
      listing = {
        id, groupKeys, path, treeParent,
        nodes: new Map(), knownCount: 0, counted: false, inFlight: new Set(), blockUse: new Map(),
        epoch: 0,
      };
      this.listings.set(id, listing);
      return listing;
    }
    // Re-point an existing listing at the parent row currently loaded in its slot: a refetch of the
    // parent's block hands back a fresh row object, and the request carries that object as
    // `treeParent.data`.
    if (treeParent) listing.treeParent = treeParent;
    return listing;
  }

  /** Depth of a listing's children: root children are level 0, and the row-id path to a tree
   * parent has exactly as many entries as its children have ancestors. */
  private listingLevel(listing: ChildListing<Row>): number {
    return listing.treeParent?.path.length ?? 0;
  }

  private sortedIndices(listing: ChildListing<Row>): number[] {
    return Array.from(listing.nodes.keys()).sort((a, b) => a - b);
  }

  // ---------------------------------------------------------------------------------------------
  // Transactions (see applyTransaction)

  /** Drop the loaded rows among `ids` from their listings and close the gaps. Returns how many
   * were loaded (and so removed); descendants dropped with a removed parent are not counted. */
  private removeLoadedRows(ids: string[], shifted: Set<ChildListing<Row>>): number {
    // Resolve every slot before dropping anything: dropping a parent takes its child listing, and
    // a row named alongside its own parent must still count as removed.
    const byListing = new Map<ChildListing<Row>, number[]>();
    const slotIndex = new Map<ChildListing<Row>, Map<IRowNode<Row>, number>>();
    let removed = 0;
    for (const id of new Set(ids)) {
      const node = this.nodesMap.get(id);
      if (!node) continue;
      const listing = this.listings.get(node.parentId ?? ROOT_LISTING_ID);
      if (!listing) continue;
      let index = slotIndex.get(listing);
      if (!index) {
        index = new Map(Array.from(listing.nodes, ([childIdx, n]) => [n, childIdx] as const));
        slotIndex.set(listing, index);
      }
      const childIdx = index.get(node);
      if (childIdx == null) continue;
      let slots = byListing.get(listing);
      if (!slots) {
        slots = [];
        byListing.set(listing, slots);
      }
      slots.push(childIdx);
      removed++;
    }
    for (const [listing, slots] of byListing) {
      // Gone with a parent removed in this same transaction: nothing left to shift.
      if (this.listings.get(listing.id) !== listing) continue;
      slots.sort((a, b) => a - b);
      for (const childIdx of slots) this.dropNodeAt(listing, childIdx);
      this.reindexListing(listing, childIdx => childIdx - countBelow(slots, childIdx));
      listing.knownCount = Math.max(0, listing.knownCount - slots.length);
      shifted.add(listing);
    }
    return removed;
  }

  /** Replace a loaded row's data on its existing node. False when the id is not loaded. */
  private updateLoadedRow(id: string, row: Row): boolean {
    const node = this.nodesMap.get(id);
    if (!node) return false;
    node.data = row;
    if (node.isGroup) {
      // Server-stamped values ride on the group row's own data: re-read them, compute nothing.
      node.aggregateValues = this.buildGroupAggregates(row);
      node.childCount = this.opts.getGroupChildCount?.(row) ?? undefined;
    } else if (this.treeOptions && node.isTreeData) {
      node.treeKey = labelFor(this.treeOptions, { id, data: row });
      // Later child-block requests carry the parent's row; send the current one.
      const children = this.listings.get(id);
      if (children?.treeParent) children.treeParent = { ...children.treeParent, data: row };
    }
    return true;
  }

  /** Insert `tx.add` into the listing `tx.route` names. Rows whose id is already loaded update that
   * row instead (as client-side); a repeat within the batch updates the earlier entry. */
  private addRowsToListing(
    tx: RowTransaction<Row>,
    shifted: Set<ChildListing<Row>>,
  ): { added: number; updated: number } {
    const listing = this.resolveRouteListing(tx.route);
    if (!listing) return { added: 0, updated: 0 };
    let updated = 0;
    const fresh: Row[] = [];
    const freshAt = new Map<string, number>();
    for (const row of tx.add ?? []) {
      const id = this.childRowId(listing, row);
      if (this.updateLoadedRow(id, row)) {
        updated++;
      } else if (freshAt.has(id)) {
        fresh[freshAt.get(id)!] = row;
        updated++;
      } else {
        freshAt.set(id, fresh.length);
        fresh.push(row);
      }
    }
    if (fresh.length === 0) return { added: 0, updated };

    const requested = tx.addIndex;
    const explicit = requested != null && Number.isFinite(requested);
    const at = explicit ? Math.max(Math.trunc(requested), 0) : listing.knownCount;
    // An open-ended listing only knows its loaded frontier, not its end: rows placed at or past
    // the frontier by an append would sit mid-dataset. They appear when scrolling reaches them.
    if (!listing.counted && (!explicit || at > listing.knownCount)) return { added: 0, updated };
    const insertAt = Math.min(at, listing.knownCount);

    if (this.treeOptions) {
      // The same id rules a fetched block obeys, checked before anything shifts so a refused
      // batch leaves the listing exactly as it was.
      try {
        this.checkTreeRowIds(listing, fresh);
      } catch (err) {
        console.warn("applyTransaction: rows refused for server-side tree data.", err);
        return { added: 0, updated };
      }
    }

    const n = fresh.length;
    this.reindexListing(listing, childIdx => (childIdx >= insertAt ? childIdx + n : childIdx));
    listing.knownCount += n;
    // The fetch path builds the nodes: ids, group/tree shape, aggregate stamping, parent links,
    // expansion defaults, and a block-use stamp (an add is a use).
    this.ingestRows(listing, fresh, insertAt, {});
    shifted.add(listing);
    return { added: n, updated };
  }

  /** The listing a transaction's `route` addresses, when it is loaded. */
  private resolveRouteListing(route: any[] | undefined): ChildListing<Row> | undefined {
    if (!route || route.length === 0) return this.listings.get(ROOT_LISTING_ID);
    if (this.treeMode) return this.listings.get(String(route[route.length - 1]));
    // Deeper than the grouping goes: there is no such listing.
    if (route.length > this.groupBy.length) return undefined;
    return this.listings.get(groupNodeId(route.map(value => this.toDisplayKey(value))));
  }

  /** The id a row would get as a child of `listing`, by the same rules `ingestRows` applies. */
  private childRowId(listing: ChildListing<Row>, row: Row): string {
    const groupCol = this.groupBy[listing.groupKeys.length];
    if (this.isGroupLevel(listing) && groupCol) {
      return groupNodeId([...listing.path, this.toDisplayKey((row as any)[groupCol.key])]);
    }
    return this.getId(row);
  }

  /**
   * Move a listing's loaded nodes to new child indices. The cache cap's last-use stamps move with
   * the rows: each new block takes the freshest stamp of the old blocks its rows came from, so a
   * shift neither protects a cold block nor exposes a hot one to eviction.
   */
  private reindexListing(listing: ChildListing<Row>, nextIndex: (childIdx: number) => number): void {
    const nodes = new Map<number, IRowNode<Row>>();
    const blockUse = new Map<number, number>();
    for (const [childIdx, node] of listing.nodes) {
      const next = nextIndex(childIdx);
      nodes.set(next, node);
      const stamp = listing.blockUse.get(Math.floor(childIdx / this.blockSize) * this.blockSize);
      if (stamp == null) continue;
      const block = Math.floor(next / this.blockSize) * this.blockSize;
      blockUse.set(block, Math.max(blockUse.get(block) ?? 0, stamp));
    }
    listing.nodes = nodes;
    listing.blockUse = blockUse;
  }

  // ---------------------------------------------------------------------------------------------
  // Flattening

  // Rebuild the flat segment index over expanded listings. An uncounted listing contributes one
  // phantom slot past its loaded edge; the renderer sees a missing row there and requests its
  // block, which is how open-ended listings extend (and eventually pin) their count.
  private rebuildFlat(): void {
    this.segments = [];
    this.subtreeEndFlat.clear();
    let flat = 0;
    let known = true;
    const viewOffset = this.paginate ? this.viewStartRow : 0;

    const walk = (listing: ChildListing<Row>) => {
      if (!listing.counted) known = false;
      const slots = listing.knownCount + (listing.counted ? 0 : 1);
      let cursor = 0;
      for (const childIdx of this.sortedIndices(listing)) {
        if (childIdx >= slots) break;
        const node = listing.nodes.get(childIdx)!;
        if (!isExpandableNode(node) || !node.isExpanded) continue;
        // Tree ids the server failed to keep unique can make one listing reachable from two
        // parents; a row whose id is already on the path being walked would splice its own
        // ancestor's subtree into itself without end. It stays a plain row here, chevron and all.
        if (this.treeMode && listing.treeParent?.path.includes(node.id)) continue;
        // Segment covering [cursor, childIdx] — ends with the expanded parent's own row — then the
        // parent's subtree spliced in directly after.
        this.pushSegment(listing, cursor, childIdx + 1, flat, viewOffset);
        flat += childIdx + 1 - cursor;
        cursor = childIdx + 1;
        walk(this.treeMode
          ? this.getOrCreateListing(node.id, [], [], {
            id: node.id,
            path: [...(listing.treeParent?.path ?? []), node.id],
            data: node.data,
          })
          : this.getOrCreateListing(
            node.id,
            [...listing.groupKeys, { key: this.groupBy[listing.groupKeys.length]?.key ?? "", value: node.groupValue ?? null }],
            [...listing.path, node.groupKey ?? BLANK_GROUP_KEY],
          ));
        this.subtreeEndFlat.set(node.id, flat);
      }
      if (cursor < slots) {
        this.pushSegment(listing, cursor, slots, flat, viewOffset);
        flat += slots - cursor;
      }
    };

    const root = this.listings.get(ROOT_LISTING_ID);
    if (root) {
      walk(root);
    } else {
      known = false;
    }
    this.flatTotal = flat;
    this.totalKnown = known;
  }

  private pushSegment(listing: ChildListing<Row>, childStart: number, childEnd: number, flatStart: number, viewOffset: number): void {
    if (childEnd <= childStart) return;
    this.segments.push({ listingId: listing.id, childStart, childEnd, flatStart });
    for (let childIdx = childStart; childIdx < childEnd; childIdx++) {
      const node = listing.nodes.get(childIdx);
      if (node) node.viewIndex = flatStart + (childIdx - childStart) - viewOffset;
    }
  }

  private findSegment(flatIdx: number): FlatSegment | undefined {
    if (flatIdx < 0 || flatIdx >= this.flatTotal) return undefined;
    let lo = 0;
    let hi = this.segments.length - 1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      const seg = this.segments[mid];
      if (flatIdx < seg.flatStart) {
        hi = mid - 1;
      } else if (flatIdx >= seg.flatStart + (seg.childEnd - seg.childStart)) {
        lo = mid + 1;
      } else {
        return seg;
      }
    }
    return undefined;
  }

  // ---------------------------------------------------------------------------------------------
  // Expansion

  private isExpandedByDefault(level: number): boolean {
    const depth = this.opts.groupDefaultExpanded ?? 0;
    return depth === -1 || level < depth;
  }

  private applyGroupExpansion(params: IRowModelRequestParams): void {
    const { groupId, groupIds, all, expanded } = params.groupExpansion!;
    const targetIds = all
      ? this.nodesMap.keys()
      : groupIds ?? (groupId != null ? [groupId] : []);
    let changed = 0;
    let anyExpanded = false;
    for (const id of targetIds) {
      const node = this.nodesMap.get(id);
      // Tree parents expand through the same door as group rows; non-expandable rows (plain
      // leaves, and anything flagged expandable: false) ignore the request.
      if (!node || !isExpandableNode(node)) continue;
      const next = expanded ?? !node.isExpanded;
      this.expansion.set(id, next);
      node.isExpanded = next;
      changed++;
      if (next) anyExpanded = true;
    }
    if (changed === 0) return;
    this.rebuildFlat();
    this.emitRows(params, "group");
    if (anyExpanded) this.startFill(params);
    void this.reAggregate(params.id, "aggregateModel", params.aggregateReason ?? "rows");
  }

  // ---------------------------------------------------------------------------------------------
  // Fetching

  // Fetch whatever is missing to display the given flat range: for every listing the range
  // intersects, request the blocks with unloaded child indices. Uncounted listings expose a
  // phantom slot at their edge, so probing past the loaded frontier falls out of the same scan.
  private ensureRange(params: IRowModelRequestParams, flatStart: number, flatEnd: number): void {
    if (!this.isValid()) return;
    const start = Math.max(0, flatStart);
    const end = Math.min(this.flatTotal, flatEnd);
    for (const seg of this.segments) {
      const segEnd = seg.flatStart + (seg.childEnd - seg.childStart);
      if (segEnd <= start || seg.flatStart >= end) continue;
      const listing = this.listings.get(seg.listingId);
      if (!listing) continue;
      const fromChild = seg.childStart + Math.max(0, start - seg.flatStart);
      const toChild = seg.childStart + Math.min(seg.childEnd - seg.childStart, end - seg.flatStart);
      const blocks = new Set<number>();
      for (let childIdx = fromChild; childIdx < toChild; childIdx++) {
        if (!listing.nodes.has(childIdx)) {
          blocks.add(Math.floor(childIdx / this.blockSize) * this.blockSize);
        }
      }
      // A scan that touches a loaded block counts as a use: it is what the user is looking at.
      if (this.maxBlocks != null) {
        for (let b = Math.floor(fromChild / this.blockSize) * this.blockSize; b < toChild; b += this.blockSize) {
          if (listing.blockUse.has(b)) listing.blockUse.set(b, ++this.useClock);
        }
      }
      for (const block of blocks) {
        this.fetchBlock(listing, block, params);
      }
    }
  }

  private ensureViewRange(params: IRowModelRequestParams): void {
    if (this.flatTotal === 0 && !this.totalKnown) {
      // Nothing known yet (fresh store): the root listing's first block bootstraps everything.
      const root = this.getOrCreateListing(ROOT_LISTING_ID, [], []);
      this.fetchBlock(root, 0, params);
      return;
    }
    const { start, end } = this.fillBounds(params.loadRange ?? params.range);
    this.ensureRange(params, start, end);
  }

  // The flat slots a fill of `range` scans: clamped to the page while paginating. A page start
  // beyond the known frontier (provisional "next" navigation) probes the tail phantom; each arrival
  // re-enters the fill until the page fills or the count pins.
  private fillBounds(range: { start: number; end: number }): { start: number; end: number } {
    const start = this.paginate ? Math.max(range.start, this.viewStartRow) : range.start;
    const end = this.paginate ? Math.min(range.end, this.viewEndRow) : range.end;
    const probeStart = this.paginate && start >= this.flatTotal ? Math.max(0, this.flatTotal - 1) : start;
    return { start: probeStart, end: Math.max(end, probeStart + 1) };
  }

  /** Make `range` (default: the request's load range) the window being filled, and fill it. */
  private startFill(params: IRowModelRequestParams, range = params.loadRange ?? params.range): void {
    this.fillRange = { start: range.start, end: range.end };
    this.continueFill(params);
  }

  /** One fill pass: fetch whatever the fill window still misses; retire the fill when nothing is
   * missing and none of its fetches are outstanding (from then on the cap may evict there). */
  private continueFill(params: IRowModelRequestParams): void {
    if (!this.fillRange) return;
    const before = this.fetchSeq;
    this.ensureViewRange({ ...params, range: this.fillRange, loadRange: undefined });
    if (this.fetchSeq === before && this.fillFetchesInFlight === 0) {
      this.fillRange = null;
      // The window no longer protects its blocks: bring a cache the fill pushed over the cap back
      // down now rather than on some later completion. (Viewport blocks stay pinned, so nothing
      // on screen goes, and nothing re-requests what this drops — the fill is over.)
      this.enforceBlockLimit();
    }
  }

  private fetchBlock(listing: ChildListing<Row>, blockStart: number, params: IRowModelRequestParams, force = false): void {
    if (!this.isValid()) return;
    if (listing.inFlight.has(blockStart)) return;
    const requestedEnd = blockStart + this.blockSize;
    if (!force) {
      // Skip only when every index the block covers is loaded. An uncounted listing's phantom slot
      // (index knownCount) is never loaded, so frontier blocks always fetch — that's the probe.
      const upper = listing.counted ? Math.min(requestedEnd, listing.knownCount) : requestedEnd;
      let missing = false;
      for (let childIdx = blockStart; childIdx < upper; childIdx++) {
        if (!listing.nodes.has(childIdx)) {
          missing = true;
          break;
        }
      }
      if (!missing) return;
    }

    this.warnIfNoRowIdStrategy();
    const generation = this.storeGeneration;
    // Sorts on generated columns the server has not named a field for yet: they cannot travel on
    // this request (see serializeSorts), so its rows come back in some other order.
    const sortsAwaitingField = this.pivotSortsAwaitingField((this.lastRequestParams ?? params).sortModel);
    const epoch = listing.epoch;
    const isFill = params.reason !== "viewport";
    this.fetchSeq++;
    if (isFill) this.fillFetchesInFlight++;
    listing.inFlight.add(blockStart);
    if (++this.loadingDepth === 1) {
      this.listener.onLoadingStart(this.latestRequestId);
    }

    const request: IServerSideRequest = {
      filters: this.serializeFilters((this.lastRequestParams ?? params).filterModel),
      sorts: this.serializeSorts((this.lastRequestParams ?? params).sortModel),
      startRow: blockStart,
      endRow: requestedEnd,
      groupBy: this.groupBy.map(col => col.key),
      groupKeys: listing.groupKeys,
      // While pivoting the measures travel in `pivot.values`, and the values come back per field.
      aggregates: this.isGroupLevel(listing) && !this.pivot ? this.serializeAggregates() : [],
      ...(this.pivot ? { pivot: serializeServerPivot(this.pivot) } : {}),
      // Tree mode only, and only below the root: the key stays off the root request entirely so
      // "children of nothing" reads as absent rather than as an empty parent.
      ...(listing.treeParent ? { treeParent: listing.treeParent } : {}),
      ...this.serializeQuickFilter((this.lastRequestParams ?? params).quickFilter),
    };

    void (async () => {
      try {
        const result = await new Promise<IServerSideResult>((resolve, reject) => {
          const maybePromise = this.serverDataSource!.getRows({
            request,
            success: resolve,
            error: reject,
          });
          Promise.resolve(maybePromise)
            .then((maybeResult) => {
              if (maybeResult && typeof maybeResult === "object") {
                resolve(maybeResult);
              }
            })
            .catch(reject);
        });

        // A transaction cleared the dedupe set; a re-request may own this entry now.
        if (listing.epoch === epoch) listing.inFlight.delete(blockStart);
        if (isFill) this.fillFetchesInFlight--;
        const settled = --this.loadingDepth === 0;
        // A purge (generation), or a transaction that shifted this listing's indices (epoch): the
        // rows answer for slots that no longer exist as asked. The transaction's own request
        // re-asks for whatever the view is missing.
        if (generation !== this.storeGeneration || epoch !== listing.epoch) {
          if (settled) this.listener.onLoadingEnd(this.latestRequestId);
          return;
        }
        // The listing was dropped (its parent row left the store — a soft refresh displaced it),
        // or dropped and recreated by a later expand: this response belongs to an object nothing
        // points at any more. (Block-cache eviction never causes this: a parent whose subtree has
        // a fetch in flight is not evicted.) Ingesting it would
        // resurrect the old listing over the live one, so it is dropped; the live listing fetches
        // its own blocks. The root is exempt: only a purge replaces it, and that moves the
        // generation.
        const live = this.listings.get(listing.id);
        if (live ? live !== listing : listing.id !== ROOT_LISTING_ID) {
          if (settled) this.listener.onLoadingEnd(this.latestRequestId);
          return;
        }

        if (listing.id === ROOT_LISTING_ID && result?.columns?.length) {
          this.listener.onServerSideSchema?.(this.latestRequestId, {
            columns: result.columns,
            schemaVersion: result.schemaVersion,
          });
        }

        // Before the rows are ingested: they are stamped under the instanceIDs this reconciles.
        if (this.pivot && listing.id === ROOT_LISTING_ID) {
          this.applyPivotFields(result);
          // A sort this request had to leave off (its column's field was unknown — the pivot was
          // just reconfigured) is sendable now: ask again, sorted, rather than paint rows in an
          // order the header's sort indicator does not describe. Once only: the re-request carries
          // the field, and a column the response did not name stays unsortable.
          if (sortsAwaitingField.some(colId => this.pivotFieldByColId.has(colId)) && this.lastRequestParams) {
            this.applyRequest({ ...this.lastRequestParams, id: this.latestRequestId, reason: "sort" });
            if (settled && this.loadingDepth === 0) this.listener.onLoadingEnd(this.latestRequestId);
            return;
          }
        }

        this.listings.set(listing.id, listing);
        let rows = (result?.rows ?? []) as Row[];
        let totalRows = result?.totalRows;
        if (this.isPivotTotalListing(listing)) {
          // The grand-total row: exactly one, whatever the server sent.
          rows = rows.slice(0, 1);
          totalRows = rows.length;
        }
        this.ingestRows(listing, rows, blockStart, {
          totalRows,
          requestedCount: requestedEnd - blockStart,
        });
        this.rebuildFlat();
        // Only here — after a completion, on fresh segments — never mid-scan: a scan that evicted
        // could drop a block it is about to read. A fill still running keeps its window pinned.
        this.enforceBlockLimit();
        this.emitRows(params, params.reason, true);
        void this.reAggregate(this.latestRequestId, "aggregateModel", params.aggregateReason ?? "rows");
        // Keep filling the target window BEFORE deciding whether the overlay can hide: expansion
        // fan-out and provisional page jumps need more blocks than one response covers, and any
        // chained fetch re-raises loadingDepth so the overlay stays up across the whole fill. After
        // emitRows on purpose: the renderer's missing-row scan runs inside that emit and asks for
        // what is on screen first; the fill then skips blocks already in flight.
        if (isFill) this.continueFill(params);
        if (settled && this.loadingDepth === 0) {
          this.listener.onLoadingEnd(this.latestRequestId);
        }
      } catch (err) {
        if (listing.epoch === epoch) listing.inFlight.delete(blockStart);
        if (isFill) this.fillFetchesInFlight--;
        const settled = --this.loadingDepth === 0;
        // A superseded fetch's failure is as stale as its rows would have been.
        if (generation !== this.storeGeneration || epoch !== listing.epoch) {
          if (settled) this.listener.onLoadingEnd(this.latestRequestId);
          return;
        }
        this.listener.onError(this.latestRequestId, err);
        if (settled) this.listener.onLoadingEnd(this.latestRequestId);
      }
    })();
  }

  /**
   * Without `getRowId`/`rowIdKey` a row's id is minted per object, and every block refetch hands
   * back new objects — so ids change under selection, refresh-in-place and undo history. The
   * fallback stays (a read-only grid can live with it); the first load says so, once per grid.
   */
  private warnIfNoRowIdStrategy(): void {
    if (this.warnedNoRowId || this.opts.getRowId || this.opts.rowIdKey) return;
    this.warnedNoRowId = true;
    console.warn(
      "Server-side row model without getRowId or rowIdKey: row ids are regenerated on every block "
      + "refetch, so selection, refresh-in-place and undo history cannot follow rows. Set rowIdKey "
      + "or getRowId to a stable server key.",
    );
  }

  private isGroupLevel(listing: ChildListing<Row>): boolean {
    // Tree mode has no group levels at all: rows are data rows the whole way down, so no request
    // ever carries aggregates.
    if (this.treeMode) return false;
    if (this.isPivotTotalListing(listing)) return true;
    return listing.groupKeys.length < this.groupBy.length;
  }

  private ingestRows(
    listing: ChildListing<Row>,
    rows: Row[],
    startRow: number,
    counts: { totalRows?: number; requestedCount?: number },
  ): void {
    const isGroupLevel = this.isGroupLevel(listing);
    const level = listing.groupKeys.length;
    const groupCol = this.groupBy[level];
    // Tree rows: every id in the block is checked before any row enters the store, so a bad block
    // is rejected whole and the listing is left exactly as it was.
    const treeIds = this.treeOptions ? this.checkTreeRowIds(listing, rows) : undefined;

    // A pivot never shows leaf rows: its deepest row-group level does not expand.
    const pivotLastLevel = this.pivot != null && level === this.groupBy.length - 1;

    rows.forEach((raw, i) => {
      const childIdx = startRow + i;
      let node: IRowNode<Row>;
      if (isGroupLevel && this.isPivotTotalListing(listing)) {
        node = {
          id: PIVOT_TOTAL_GROUP_ID,
          data: raw,
          viewIndex: -1,
          selected: this.nodesMap.get(PIVOT_TOTAL_GROUP_ID)?.selected ?? false,
          type: "group",
          isGroup: true,
          level: 0,
          isExpanded: false,
          expandable: false,
          childCount: this.opts.getGroupChildCount?.(raw) ?? undefined,
          groupKey: this.pivotTotalLabel,
          groupValue: this.pivotTotalLabel,
          aggregateValues: this.buildGroupAggregates(raw),
        };
      } else if (isGroupLevel && groupCol) {
        const value = (raw as any)[groupCol.key];
        const key = groupKeyForValue(value);
        const id = groupNodeId([...listing.path, key]);
        node = {
          id,
          data: raw,
          viewIndex: -1,
          selected: this.nodesMap.get(id)?.selected ?? false,
          type: "group",
          isGroup: true,
          level,
          isExpanded: pivotLastLevel ? false : this.expansion.get(id) ?? this.isExpandedByDefault(level),
          ...(pivotLastLevel ? { expandable: false } : {}),
          childCount: this.opts.getGroupChildCount?.(raw) ?? undefined,
          groupKey: key,
          groupValue: value,
          parentId: listing.id === ROOT_LISTING_ID ? undefined : listing.id,
          aggregateValues: this.buildGroupAggregates(raw),
        };
      } else if (this.treeOptions) {
        // Server tree row: an ordinary data row (selectable, editable, exportable) that may also
        // own children. `expandable: true` is the whole chevron contract — the children live in a
        // lazy child listing that does not exist until the row is first expanded — so it must not
        // be inferred from a `children` array that never materializes here.
        const id = treeIds![i];
        const treeLevel = this.listingLevel(listing);
        const expandable = this.treeOptions.hasChildren(raw) ? true : undefined;
        node = {
          id,
          data: raw,
          viewIndex: -1,
          selected: this.nodesMap.get(id)?.selected ?? false,
          type: "leaf",
          isGroup: false,
          isTreeData: true,
          level: treeLevel,
          treeKey: labelFor(this.treeOptions, { id, data: raw }),
          expandable,
          isExpanded: this.expansion.get(id) ?? (expandable === true && this.isExpandedByDefault(treeLevel)),
          parentId: listing.id === ROOT_LISTING_ID ? undefined : listing.id,
        };
      } else {
        const id = this.getId(raw);
        node = {
          id,
          data: raw,
          viewIndex: -1,
          selected: this.nodesMap.get(id)?.selected ?? false,
          type: "leaf",
          isGroup: false,
          level: 0,
          isExpanded: false,
          parentId: listing.id === ROOT_LISTING_ID ? undefined : listing.id,
        };
      }
      // Same node id at the same slot (a refetch): keep the child listing so an expanded subtree
      // survives its parent block's refresh — group listings and tree-child listings alike. A
      // different id displaces the old node and its subtree.
      const existing = listing.nodes.get(childIdx);
      if (existing && existing.id !== node.id) {
        this.dropNodeAt(listing, childIdx);
      } else if (existing) {
        this.nodesMap.delete(existing.id);
      }
      listing.nodes.set(childIdx, node);
      this.nodesMap.set(node.id, node);
    });

    // Stamp the blocks this response filled: a completed fetch is the block's freshest use.
    for (
      let b = Math.floor(startRow / this.blockSize) * this.blockSize;
      b < startRow + rows.length;
      b += this.blockSize
    ) {
      listing.blockUse.set(b, ++this.useClock);
    }

    if (counts.totalRows != null) {
      listing.knownCount = counts.totalRows;
      listing.counted = true;
    } else if (counts.requestedCount != null && rows.length < counts.requestedCount) {
      // Short block: the listing ends here.
      listing.knownCount = startRow + rows.length;
      listing.counted = true;
    } else {
      listing.knownCount = Math.max(listing.knownCount, startRow + rows.length);
    }
    // Drop any stale nodes past a pinned end (e.g. the dataset shrank on refresh).
    if (listing.counted) {
      for (const childIdx of Array.from(listing.nodes.keys())) {
        if (childIdx >= listing.knownCount) this.dropNodeAt(listing, childIdx);
      }
    }
  }

  /**
   * The ids of a block of tree rows, or a thrown data error if the block may not enter the store.
   *
   * A tree row's id is structural: it is also the key of the row's children listing and of its
   * expansion entry, and `parentId` links resolve through the node map by id. An id that repeats
   * one of the row's own ancestors would therefore make a subtree contain itself — the flatten
   * walk would recurse until the stack overflowed, and every `parentId` walk (here, in the core,
   * in the sticky-rows renderer) would cycle — and two siblings with one id would share a single
   * subtree. Both are caught with certainty: a row can never legitimately be its own ancestor, and
   * one response never legitimately lists an id twice. The fetch's catch reports the
   * `ServerSideDataError` through onError as an `error` event (it is the event's `details`), and
   * the block is rejected whole — skipping the offender alone would leave a hole at its slot that
   * the renderer would fetch again forever.
   *
   * The same id under two DIFFERENT parents is deliberately accepted: part-way through a soft
   * refresh, a row that moved between folders is legitimately present twice until the old parent's
   * block arrives. The ancestor check walks the node map exactly as `parentId` walks do, which
   * keeps that map free of cycles no matter what else the server repeats; the listing walks
   * (rebuildFlat, forEachNode, dropListing) tolerate the shared listing on their own.
   */
  private checkTreeRowIds(listing: ChildListing<Row>, rows: Row[]): string[] {
    const ancestors: string[] = [];
    for (let id: string | undefined = listing.id || undefined; id; id = this.nodesMap.get(id)?.parentId) {
      ancestors.push(id);
    }
    const parentId = listing.id === ROOT_LISTING_ID ? undefined : listing.id;
    const path = ancestors.slice().reverse();
    const refuse = (reason: ServerSideDataErrorReason, rowId: string, row: Row) =>
      new ServerSideDataError({ reason, rowId, parentId, path, row });
    const seen = new Set<string>();
    return rows.map(raw => {
      const id = this.getId(raw);
      // "" is the root listing's own id: a row with an empty id would alias the root.
      if (id === ROOT_LISTING_ID) throw refuse("empty_row_id", id, raw);
      if (ancestors.includes(id)) throw refuse("row_id_repeats_ancestor", id, raw);
      if (seen.has(id)) throw refuse("row_id_repeats_sibling", id, raw);
      seen.add(id);
      return id;
    });
  }

  private buildGroupAggregates(raw: Row): { [key: string]: any } | undefined {
    if (this.pivot) return this.buildPivotValues(raw);
    if (this.aggregates.length === 0) return undefined;
    const out: { [key: string]: any } = {};
    let any = false;
    for (const aggregate of this.aggregates) {
      const col = this.leafColumns.find(c => c.instanceID === aggregate.key || c.key === aggregate.key);
      if (!col) continue;
      const value = (raw as any)[col.key];
      if (value === undefined) continue;
      out[col.instanceID] = value;
      any = true;
    }
    return any ? out : undefined;
  }

  // A pivot group row's cells: each declared field's value under its generated leaf's instanceID.
  private buildPivotValues(raw: any): { [key: string]: any } | undefined {
    const out: { [key: string]: any } = {};
    let any = false;
    for (const [field, instanceID] of this.pivotStamps) {
      const value = raw?.[field];
      if (value === undefined) continue;
      out[instanceID] = value;
      any = true;
    }
    return any ? out : undefined;
  }

  private emitRows(
    params: IRowModelRequestParams,
    reason: IRowModelRequestParams["reason"],
    rowSetChanged = false,
  ): void {
    const viewOffset = this.paginate ? this.viewStartRow : 0;
    let visibleStart = 0;
    let visibleEnd = this.getViewCount();
    if (reason === "viewport" && params.range) {
      // Echo the requested window so the renderer's pending-range bookkeeping matches its key.
      visibleStart = Math.max(0, params.range.start - viewOffset);
      visibleEnd = Math.max(0, params.range.end - viewOffset);
    }
    // Report with the newest id the core has issued: async block completions must not be treated
    // as stale just because the renderer requested another block while this one was in flight.
    this.listener.onRows(Math.max(params.id, this.latestRequestId), {
      reason,
      rows: [],
      rowCount: this.flatTotal,
      visibleStart,
      visibleEnd,
      ...(rowSetChanged ? { rowSetChanged } : {}),
    });
  }

  private viewportParams(requestId: number): IRowModelRequestParams {
    const base = this.lastRequestParams;
    return {
      ...(base ?? ({} as IRowModelRequestParams)),
      id: requestId,
      reason: "viewport",
      paginate: this.paginate,
      range: { start: this.viewStartRow, end: this.paginate ? this.viewEndRow : this.viewStartRow + Math.max(this.blockSize, this.getViewCount()) },
      loadRange: undefined,
    };
  }

  // Blocks (listing id → block starts) intersecting the current view window, for soft refresh.
  private collectViewBlocks(): Map<string, Set<number>> {
    const start = this.paginate ? this.viewStartRow : 0;
    const end = this.paginate ? Math.min(this.viewEndRow, this.flatTotal) : this.flatTotal;
    return this.blocksInFlatRange(start, end);
  }

  // Blocks (listing id → block starts) holding any slot of the flat range [start, end).
  private blocksInFlatRange(start: number, end: number): Map<string, Set<number>> {
    const out = new Map<string, Set<number>>();
    for (const seg of this.segments) {
      const segEnd = seg.flatStart + (seg.childEnd - seg.childStart);
      if (segEnd <= start || seg.flatStart >= end) continue;
      const fromChild = seg.childStart + Math.max(0, start - seg.flatStart);
      const toChild = seg.childStart + Math.min(seg.childEnd - seg.childStart, end - seg.flatStart);
      let blocks = out.get(seg.listingId);
      if (!blocks) {
        blocks = new Set();
        out.set(seg.listingId, blocks);
      }
      const firstBlock = Math.floor(fromChild / this.blockSize) * this.blockSize;
      for (let b = firstBlock; b < toChild; b += this.blockSize) {
        blocks.add(b);
      }
    }
    return out;
  }

  // ---------------------------------------------------------------------------------------------
  // Block cache cap (serverSideMaxBlocks)

  /**
   * The rendered window in view indices (page-local while paginating), reported by the renderer.
   * The eviction pass never drops a block in it or one block either side; without a report it
   * falls back to the newest viewport request.
   */
  setRenderedRange(range: { start: number; end: number }): void {
    this.renderedRange = { start: range.start, end: range.end };
  }

  /**
   * Evict least-recently-used blocks until at most `serverSideMaxBlocks` are loaded across all
   * listings. A block is one `blockSize` range of one listing's child indices, loaded while it
   * holds at least one row. Never evicted (but counted toward the cap): blocks in or one block
   * either side of the viewport, blocks inside the window a fill is still loading (see
   * `fillRange` — a cap smaller than that window lets the cache exceed it until the fill is done,
   * rather than evicting what the fill re-requests next), blocks with a fetch in flight, and
   * blocks holding an expanded parent or a parent whose subtree has a fetch in flight — dropping
   * that row would orphan a live child listing. With nothing evictable the cache stays over the
   * cap; the completion that finishes the fill brings it back down.
   *
   * Eviction removes rows only. Counts (`knownCount`/`counted`), the expansion map, the flattened
   * layout and sticky spans (both derive from expanded rows and counts, and expanded rows are
   * never evicted), the pager total and the selection (kept by id in the core) are untouched, so
   * an evicted range shows as missing rows and refetches through the renderer's missing-row scan.
   * A collapsed parent's cached children go with its row and refetch on the next expand.
   */
  private enforceBlockLimit(): void {
    const max = this.maxBlocks;
    if (max == null) return;
    const blocks: CachedBlock[] = [];
    for (const listing of this.listings.values()) {
      const starts = new Set<number>();
      for (const childIdx of listing.nodes.keys()) {
        starts.add(Math.floor(childIdx / this.blockSize) * this.blockSize);
      }
      for (const start of starts) {
        blocks.push({ listingId: listing.id, start, lastUse: listing.blockUse.get(start) ?? 0, pinned: false });
      }
    }
    if (blocks.length <= max) return;

    const pinnedView = this.viewportBlocks();
    const pinnedFill = this.fillBlocks();
    const busy = this.busyParents();
    for (const block of blocks) {
      const listing = this.listings.get(block.listingId)!;
      block.pinned = listing.inFlight.has(block.start)
        || pinnedView.get(block.listingId)?.has(block.start) === true
        || pinnedFill.get(block.listingId)?.has(block.start) === true
        || this.holdsLiveParent(listing, block.start, busy);
    }
    for (const block of selectBlocksToEvict(blocks, max)) {
      const listing = this.listings.get(block.listingId);
      // Evicting a collapsed parent takes its cached child listing along, so a block chosen later
      // in this pass can already be gone.
      if (!listing) continue;
      for (let childIdx = block.start; childIdx < block.start + this.blockSize; childIdx++) {
        this.dropNodeAt(listing, childIdx);
      }
      listing.blockUse.delete(block.start);
    }
  }

  // Blocks in the viewport and one block either side: the flat window is widened by a block's
  // worth of rows each way, which also reaches across a listing boundary (a parent's row above the
  // first visible child, the next sibling group below the last).
  private viewportBlocks(): Map<string, Set<number>> {
    const offset = this.paginate ? this.viewStartRow : 0;
    const window = this.lookWindow({ start: offset, end: offset + this.blockSize });
    return this.blocksInFlatRange(
      Math.max(0, window.start - this.blockSize),
      Math.max(window.start, window.end) + this.blockSize,
    );
  }

  // Blocks the running fill still needs (none once it retires). Evicting one would only have the
  // fill's next pass fetch it again — the eviction/refetch loop a small cap would otherwise spin.
  private fillBlocks(): Map<string, Set<number>> {
    if (!this.fillRange) return new Map();
    const { start, end } = this.fillBounds(this.fillRange);
    return this.blocksInFlatRange(start, end);
  }

  // Flat window the user is looking at: the renderer's drawn window when it reports one, else the
  // newest viewport request, else `fallback`.
  private lookWindow(fallback: { start: number; end: number }): { start: number; end: number } {
    const offset = this.paginate ? this.viewStartRow : 0;
    if (this.renderedRange) {
      return { start: offset + this.renderedRange.start, end: offset + this.renderedRange.end };
    }
    return this.lastViewportRange ?? fallback;
  }

  // Ids of rows whose child listing, or any listing below it, has a fetch in flight. Evicting such
  // a row would drop the listing that fetch is filling.
  private busyParents(): Set<string> {
    const busy = new Set<string>();
    for (const listing of this.listings.values()) {
      if (listing.inFlight.size === 0) continue;
      for (let id: string | undefined = listing.id || undefined; id && !busy.has(id);) {
        busy.add(id);
        id = this.nodesMap.get(id)?.parentId;
      }
    }
    return busy;
  }

  private holdsLiveParent(listing: ChildListing<Row>, start: number, busy: Set<string>): boolean {
    for (let childIdx = start; childIdx < start + this.blockSize; childIdx++) {
      const node = listing.nodes.get(childIdx);
      if (!node) continue;
      if ((isExpandableNode(node) && node.isExpanded) || busy.has(node.id)) return true;
    }
    return false;
  }

  private toDisplayKey(value: any): string {
    return groupKeyForValue(value);
  }

  // ---------------------------------------------------------------------------------------------
  // Serialization

  private createAggregationFilters(): IServerSideFilter[] {
    const params = this.lastRequestParams;
    return params ? this.serializeFilters(params.filterModel) : [];
  }

  private serializeFilters(filterModel: IRowModelRequestParams["filterModel"] | undefined): IServerSideFilter[] {
    if (!filterModel) return [];
    const filtersByKey = new Map<string, IServerSideFilter>();
    for (const item of filterModel.items) {
      filtersByKey.set(item.col.key, {
        key: item.col.key,
        filters: item.filters.map(filter => ({
          type: filter.type,
          values: filter.values,
          ...(filter.mode ? { mode: filter.mode } : {}),
        })),
        join: item.join,
      });
    }
    return Array.from(filtersByKey.values());
  }

  /** `{ quickFilter }` while a search is active, `{}` otherwise — the key stays off the request
   * entirely when the box is empty, so "no search" never reads as a search for nothing. */
  private serializeQuickFilter(
    quickFilter: IRowModelRequestParams["quickFilter"] | undefined,
  ): { quickFilter?: IServerSideQuickFilter } {
    if (!quickFilter || quickFilter.text.trim() === "") return {};
    return {
      quickFilter: {
        text: quickFilter.text,
        mode: quickFilter.matchMode,
        caseSensitive: quickFilter.caseSensitive,
      },
    };
  }

  /** colIds of the sorted generated columns that have no server field yet. */
  private pivotSortsAwaitingField(sortModel: IRowModelRequestParams["sortModel"] | undefined): string[] {
    if (!this.pivot || !sortModel) return [];
    return sortModel.items
      .map(item => item.col.colId)
      .filter(colId => isPivotResultColId(colId) && !this.pivotFieldByColId.has(colId));
  }

  private serializeSorts(sortModel: IRowModelRequestParams["sortModel"] | undefined): IServerSideSort[] {
    if (!sortModel) return [];
    const sortsByKey = new Map<string, IServerSideSort>();
    for (const item of sortModel.items) {
      // A generated pivot column sorts by the field the server named it; one the server has not
      // named (yet) has nothing to sort by.
      const key = isPivotResultColId(item.col.colId)
        ? this.pivotFieldByColId.get(item.col.colId)
        : item.col.key;
      if (key == null) continue;
      sortsByKey.set(key, { key, dir: item.dir });
    }
    return Array.from(sortsByKey.values());
  }

  /**
   * Configured aggregates on the wire, keyed by column key (core keys them by instance id). One
   * entry per column, last wins: the request contract puts each aggregated value on the group row
   * under its own column key, so a duplicate key has nowhere to land. The aggregate model itself
   * may legally carry several types for one column (a client-side pivot measure set), and the
   * grand-total request already collapses those the same way — see buildServerAggregateRequest,
   * whose keyed Map is what the group rows would otherwise disagree with.
   */
  private serializeAggregates(): AggregateModel[] {
    const byKey = new Map<string, AggregateModel>();
    for (const aggregate of this.aggregates) {
      const col = this.leafColumns.find(c => c.instanceID === aggregate.key || c.key === aggregate.key);
      if (col) byKey.set(col.key, { key: col.key, type: aggregate.type });
    }
    return Array.from(byKey.values());
  }

  // ---------------------------------------------------------------------------------------------
  // Aggregation (grand totals — unchanged contract; grouping does not affect these)

  private async reAggregate(
    requestId: number,
    reason: "aggregateScope" | "aggregateModel" = "aggregateModel",
    aggregateReason?: IRowModelRequestParams["aggregateReason"],
  ): Promise<void> {
    this.aggregateValues.clear();
    const requestSeq = ++this.aggregateRequestSeq;
    if (this.pivot) {
      if (this.aggregateScope !== "none") await this.aggregatePivot(requestSeq);
    } else if (this.aggregateScope !== "none" && this.aggregates.length > 0) {
      if (this.aggregateScope === "all" && this.canAggregateWholeDataset()) {
        await this.requestServerAggregates(requestSeq);
      } else {
        this.calculateLocalAggregates();
      }
    }

    if (requestSeq !== this.aggregateRequestSeq) return;
    this.listener.onAggregates(requestId, {
      reason: aggregateReason ?? (reason === "aggregateScope" ? "scope" : "model"),
      scope: this.aggregateScope,
      aggregateModel: this.aggregates.slice(),
      valuesAvailable: this.aggregateValues.size > 0,
    });
  }

  /**
   * The footer while pivoting: grand totals per GENERATED column. "page" means the same as "all"
   * here, as client-side — the page holds group rows, not a leaf subset. An ungrouped pivot's one
   * row already is the grand total; otherwise only the server can total its source rows (summing
   * the loaded group rows would be wrong for avg, median or distinct counts), so without an
   * aggregation source the footer stays empty.
   */
  private async aggregatePivot(requestSeq: number): Promise<void> {
    if (this.groupBy.length === 0) {
      const total = this.nodesMap.get(PIVOT_TOTAL_GROUP_ID)?.aggregateValues;
      this.aggregateValues = new Map(Object.entries(total ?? {}));
      return;
    }
    const aggregationSource = this.resolveAggregationSource();
    if (!aggregationSource || this.pivotStamps.size === 0) return;
    const params = this.lastRequestParams;
    try {
      const values = await this.fetchServerTotals(aggregationSource, {
        aggregates: [],
        aggregateScope: "all",
        filters: this.createAggregationFilters(),
        ...this.serializeQuickFilter(params?.quickFilter),
        sorts: [],
        startRow: undefined,
        endRow: undefined,
        pivot: serializeServerPivot(this.pivot!),
      });
      if (requestSeq !== this.aggregateRequestSeq) return;
      for (const [field, instanceID] of this.pivotStamps) {
        const value = values[field];
        if (value != null) this.aggregateValues.set(instanceID, value);
      }
    } catch (err) {
      if (requestSeq !== this.aggregateRequestSeq) return;
      this.aggregateValues.clear();
      console.error("Failed to fetch server-side aggregates", err);
    }
  }

  /**
   * Whole-dataset totals for `request`, asked of the server once per distinct request. The footer
   * re-runs on every block arrival, page move and expansion, but the totals depend only on what the
   * request says (filters, quick filter, measures, pivot) and on the server's data — so an identical
   * request reuses the answer, or the fetch still in flight, until the store is purged
   * (storeGeneration), a refresh or transaction says the data may have changed (totalsEpoch), or a
   * different source answers (the option set or cleared, a new data source). A failed fetch is
   * forgotten, so the next footer run asks again.
   */
  private fetchServerTotals(
    aggregationSource: ServerSideAggregationSource,
    request: IServerSideAggregationRequest,
  ): Promise<Record<string, any>> {
    const key = `${this.storeGeneration}:${this.totalsEpoch}:${JSON.stringify(request)}`;
    // resolveAggregationSource wraps the data source's method afresh on every call, so the source
    // is identified by what it wraps.
    const owner = this.serverAggregationSource ?? this.serverDataSource;
    if (this.serverTotals?.key === key && this.serverTotals.owner === owner) return this.serverTotals.values;
    const values = this.invokeAggregationSource(aggregationSource, request)
      .then(result => (result?.values ?? result ?? {}) as Record<string, any>);
    const entry = { key, owner, values };
    this.serverTotals = entry;
    values.catch(() => {
      if (this.serverTotals === entry) this.serverTotals = null;
    });
    return values;
  }

  private invokeAggregationSource(
    aggregationSource: ServerSideAggregationSource,
    request: IServerSideAggregationRequest,
  ): Promise<any> {
    return new Promise<any>((resolve, reject) => {
      const maybePromise = aggregationSource({ request, success: resolve, error: reject });
      Promise.resolve(maybePromise)
        .then((maybeResult) => {
          if (maybeResult && typeof maybeResult === "object") resolve(maybeResult);
        })
        .catch(reject);
    });
  }

  private calculateLocalAggregates(): void {
    const rows = this.getAggregateRows();
    this.aggregateValues = this.aggregateCalculator.calculateAggregates(this.leafColumns, this.aggregates, rows);
  }

  private getAggregateRows(): IRowNode<Row>[] {
    const rows: IRowNode<Row>[] = [];
    if (this.aggregateScope === "all") {
      this.forEachNode((node) => rows.push(node as IRowNode<Row>));
      return rows;
    }
    for (let i = 0; i < this.getViewCount(); i++) {
      const node = this.getRowNodeAtViewIndex(i);
      if (node && !node.isGroup) rows.push(node);
    }
    return rows;
  }

  /**
   * Whole-dataset totals come from the server: the explicit `serverSideAggregationSource` when one
   * is set, else the data source's own `getAggregates`. The data source's method is invoked AS a
   * method of that object, so a class-based source keeps its `this`.
   */
  private resolveAggregationSource(): ServerSideAggregationSource | undefined {
    if (this.serverAggregationSource) return this.serverAggregationSource;
    const source = this.serverDataSource;
    if (source?.getAggregates) return params => source.getAggregates!(params);
    return undefined;
  }

  canAggregateWholeDataset(): boolean {
    return this.resolveAggregationSource() !== undefined;
  }

  private async requestServerAggregates(requestSeq: number): Promise<void> {
    const aggregationSource = this.resolveAggregationSource();
    if (!aggregationSource) return;
    const aggregates = this.buildServerAggregateRequest();
    if (aggregates.length === 0) return;
    const params = this.lastRequestParams;

    try {
      const valuesObj = await this.fetchServerTotals(aggregationSource, {
        aggregates,
        aggregateScope: "all",
        filters: this.createAggregationFilters(),
        ...this.serializeQuickFilter(params?.quickFilter),
        sorts: params ? this.serializeSorts(params.sortModel) : [],
        startRow: undefined,
        endRow: undefined,
      });

      if (requestSeq !== this.aggregateRequestSeq) return;
      for (const col of this.leafColumns) {
        const value = valuesObj?.[col.instanceID] ?? valuesObj?.[col.key];
        if (value != null) this.aggregateValues.set(col.instanceID, value);
      }
    } catch (err) {
      if (requestSeq !== this.aggregateRequestSeq) return;
      this.aggregateValues.clear();
      console.error("Failed to fetch server-side aggregates", err);
    }
  }

  private buildServerAggregateRequest(): AggregateModel[] {
    const aggregateMap = new Map(this.aggregates.map(a => [a.key, a.type]));
    const aggregates: AggregateModel[] = [];
    for (const col of this.leafColumns) {
      const type = aggregateMap.get(col.instanceID) ?? this.getDefaultAggregateOp(col);
      aggregates.push({ key: col.key, type });
    }
    return aggregates;
  }

  // The calculator has no registry here, so it trusts any name: the server computes aggregates.
  private getDefaultAggregateOp(col: Column): AggregateKind {
    return this.aggregateCalculator.getDefaultType(col);
  }

  private normalizeAggregateScope(scope: AggregateScope): AggregateScope {
    if (scope === "all" && !this.canAggregateWholeDataset()) return "page";
    return scope;
  }
}
