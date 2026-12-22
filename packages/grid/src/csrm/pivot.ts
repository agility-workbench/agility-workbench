import { Column } from "../column/column";
import { IRowNode } from "../interfaces/iRowNode";
import { AggregateCalculator } from "../aggregate/calculator";
import {
  PivotDiscovery,
  PivotPathNode,
  PivotResolution,
  PivotRowTotalsPosition,
  PivotValueEntry,
  appendPivotPathKey,
  pivotLeafColIdFromKey,
} from "../interfaces/pivot";
import { BLANK_GROUP_KEY, groupKeyForValue } from "./rowGroup";

export interface DiscoverPivotParams<Row = any> {
  // Filtered+sorted leaf nodes, in display order.
  leaves: IRowNode<Row>[];
  // Pivot columns in level order (outermost first). May be empty (degenerate root-path pivot).
  pivotColumns: Column[];
  valueEntries: PivotValueEntry[];
  // Cap on generated leaf columns. Truncation keeps the first ⌊max / valueEntries⌋ paths (at
  // least one) in header order and prunes the rest.
  maxPivotColumns: number;
  // `pivotRowTotals`: also generate a total column per value entry (see PivotDiscovery.rowTotals).
  rowTotals?: PivotRowTotalsPosition;
}

export interface DiscoverPivotResult {
  discovery: PivotDiscovery;
  // Encoded pivot path per leaf node id ("" when there are no pivot columns).
  leafPathKeys: Map<string, string>;
  // Encoded deepest-level paths kept after truncation, in header order.
  includedPaths: string[];
}

// One pass over the filtered leaves: stamp each leaf's encoded pivot path and build the ordered
// distinct-path tree the generated header is made of. Sibling order is pivotComparator, else the
// column's sort comparator, else collator order — ascending, blanks always last (mirroring the
// set-filter blank policy). Runs before the group tree is built so the core can reconcile the
// generated columns first (see IRowModelListener.onPivotResult).
export function discoverPivot<Row = any>(params: DiscoverPivotParams<Row>): DiscoverPivotResult {
  const { leaves, pivotColumns, valueEntries, maxPivotColumns, rowTotals } = params;
  const leafPathKeys = new Map<string, string>();
  const emptyDiscovery = (): PivotDiscovery => ({
    roots: [],
    valueEntries,
    pivotColumnCount: pivotColumns.length,
    truncatedLeafCount: 0,
  });

  // No measures — nothing to generate, so skip the leaf pass entirely (the header renders the
  // "choose an aggregate" empty state instead).
  if (valueEntries.length === 0) {
    return { discovery: emptyDiscovery(), leafPathKeys, includedPaths: [] };
  }

  // No pivot columns: every leaf lives at the root path — one generated leaf per value entry.
  if (pivotColumns.length === 0) {
    for (const leaf of leaves) leafPathKeys.set(leaf.id, "");
    return { discovery: emptyDiscovery(), leafPathKeys, includedPaths: [""] };
  }

  const rootChildren = new Map<string, PivotTrieNode>();
  for (const leaf of leaves) {
    let level = rootChildren;
    let pathKey = "";
    for (const col of pivotColumns) {
      const raw = col.getValue(leaf);
      const key = groupKeyForValue(raw);
      pathKey = appendPivotPathKey(pathKey, key);
      let node = level.get(key);
      if (!node) {
        node = { key, value: raw, firstLeaf: leaf, children: new Map() };
        level.set(key, node);
      }
      level = node.children;
    }
    leafPathKeys.set(leaf.id, pathKey);
  }

  const { discovery, includedPaths } = finishPivotDiscovery({
    rootChildren: [...rootChildren.values()],
    pivotColumns,
    valueEntries,
    maxPivotColumns,
    rowTotals,
  });
  return { discovery, leafPathKeys, includedPaths };
}

/** One distinct pivot value during discovery, before ordering: the shape both row models build. */
export interface PivotTrieNode {
  key: string;
  value: any;
  /** A representative leaf for `sortComparator` calls that read the row node. Absent on the
   * server-side model, which never holds the leaves a pivot value came from. */
  firstLeaf?: IRowNode;
  children: Map<string, PivotTrieNode>;
}

/**
 * Order and cap a discovered pivot-value tree — the half of discovery both row models share, so a
 * pivot's header comes out the same whichever model found the values. Sibling order is
 * pivotComparator, else the column's sort comparator, else collator order — ascending, blanks always
 * last (mirroring the set-filter blank policy). Truncation keeps the first ⌊max / valueEntries⌋
 * paths (at least one) in header order and prunes the rest.
 */
export function finishPivotDiscovery(params: {
  rootChildren: PivotTrieNode[];
  pivotColumns: Column[];
  valueEntries: PivotValueEntry[];
  maxPivotColumns: number;
  rowTotals?: PivotRowTotalsPosition;
}): { discovery: PivotDiscovery; includedPaths: string[] } {
  const { rootChildren, pivotColumns, valueEntries, maxPivotColumns, rowTotals } = params;
  const flat = (includedPaths: string[]) => ({
    discovery: { roots: [], valueEntries, pivotColumnCount: pivotColumns.length, truncatedLeafCount: 0 },
    includedPaths,
  });
  // No measures: nothing to generate. No pivot columns: one generated leaf per measure, at the
  // root path.
  if (valueEntries.length === 0) return flat([]);
  if (pivotColumns.length === 0) return flat([""]);

  const sortSiblings = (nodes: PivotTrieNode[], col: Column): PivotTrieNode[] => {
    const pivotCmp = col.pivotComparator;
    const sortCmp = col.getComparator();
    const collator = col.getCollator();
    return nodes.sort((a, b) => {
      const aBlank = a.key === BLANK_GROUP_KEY;
      const bBlank = b.key === BLANK_GROUP_KEY;
      if (aBlank || bBlank) return aBlank && bBlank ? 0 : aBlank ? 1 : -1;
      if (pivotCmp) return pivotCmp(a.value, b.value);
      // No representative leaf on the server-side model: the comparator gets the values alone
      // (ColDef.pivotComparator documents this).
      if (sortCmp) return sortCmp(a.value, b.value, a.firstLeaf as IRowNode, b.firstLeaf as IRowNode);
      return collator.compare(a.key, b.key);
    });
  };

  const toPathNode = (node: PivotTrieNode, level: number): PivotPathNode => ({
    key: node.key,
    value: node.value,
    children: level + 1 < pivotColumns.length
      ? sortSiblings([...node.children.values()], pivotColumns[level + 1]).map(c => toPathNode(c, level + 1))
      : [],
  });
  let roots = sortSiblings(rootChildren.slice(), pivotColumns[0]).map(n => toPathNode(n, 0));

  // Every path carries a value (blanks included) at every pivot level, so the tree has uniform
  // depth: deepest-level nodes ARE the paths.
  const allPaths: string[] = [];
  const collect = (node: PivotPathNode, prefix: string) => {
    const key = appendPivotPathKey(prefix, node.key);
    if (node.children.length === 0) allPaths.push(key);
    else node.children.forEach(c => collect(c, key));
  };
  roots.forEach(r => collect(r, ""));

  const maxPaths = Math.max(1, Math.floor(maxPivotColumns / valueEntries.length));
  let includedPaths = allPaths;
  let truncatedLeafCount = 0;
  if (allPaths.length > maxPaths) {
    includedPaths = allPaths.slice(0, maxPaths);
    truncatedLeafCount = (allPaths.length - maxPaths) * valueEntries.length;
    const kept = new Set(includedPaths);
    const prune = (nodes: PivotPathNode[], prefix: string): PivotPathNode[] =>
      nodes
        .map((n): PivotPathNode | null => {
          const key = appendPivotPathKey(prefix, n.key);
          if (n.children.length === 0) return kept.has(key) ? n : null;
          const children = prune(n.children, key);
          return children.length > 0 ? { ...n, children } : null;
        })
        .filter((n): n is PivotPathNode => n !== null);
    roots = prune(roots, "");
  }

  return {
    discovery: {
      roots,
      valueEntries,
      pivotColumnCount: pivotColumns.length,
      truncatedLeafCount,
      // Totals only mean something across pivot values; with none discovered there is nothing to sum.
      ...(rowTotals && roots.length > 0 ? { rowTotals } : {}),
    },
    includedPaths,
  };
}

// Every generated leaf colId a discovery implies, in header order.
export function enumeratePivotLeafColIds(discovery: PivotDiscovery): string[] {
  if (discovery.valueEntries.length === 0) return [];
  const out: string[] = [];
  const emit = (pathKey: string) => {
    for (const entry of discovery.valueEntries) out.push(pivotLeafColIdFromKey(pathKey, entry.colId, entry.type));
  };
  if (discovery.pivotColumnCount === 0) {
    emit("");
    return out;
  }
  const walk = (node: PivotPathNode, prefix: string) => {
    const key = appendPivotPathKey(prefix, node.key);
    if (node.children.length === 0) emit(key);
    else node.children.forEach(c => walk(c, key));
  };
  // Total columns are the root-path leaves, before or after the pivot paths.
  if (discovery.rowTotals === "before") emit("");
  discovery.roots.forEach(r => walk(r, ""));
  if (discovery.rowTotals === "after") emit("");
  return out;
}

// Fallback for a listener without onPivotResult (model-level tests, wrappers-in-progress):
// generated colIds double as instanceIDs.
export function identityPivotResolution(discovery: PivotDiscovery): PivotResolution {
  const map: PivotResolution = new Map();
  for (const colId of enumeratePivotLeafColIds(discovery)) map.set(colId, colId);
  return map;
}

export interface PivotStamperParams {
  leafPathKeys: Map<string, string>;
  includedPaths: string[];
  valueEntries: PivotValueEntry[];
  // Live source value columns keyed by instanceID; aggregate computation reads through these.
  valueColumns: Map<string, Column>;
  resolution: PivotResolution;
  calculator: AggregateCalculator;
  // Stamp the total columns (root path) over every leaf of a bucket that has a pivot path.
  rowTotals?: boolean;
}

export type PivotValueStamper = (bucketLeaves: IRowNode[]) => { [key: string]: any };

// Build the per-group-bucket value computation buildGroupTree runs as its computeAggregates
// callback: partition the bucket's leaves by pivot path, run the aggregate per (path × value
// entry), and key the result by the resolved instanceID so the existing group-row cell paint
// (row.aggregateValues[col.instanceID]) works unchanged. Pivot cells always aggregate SOURCE
// rows — never child aggregates — so avg/median stay correct at every level. A path absent from
// a bucket produces no entry (the cell renders blank).
export function createPivotValueStamper(params: PivotStamperParams): PivotValueStamper {
  const { leafPathKeys, includedPaths, valueEntries, valueColumns, resolution, calculator, rowTotals } = params;
  const included = new Set(includedPaths);
  // The total columns' address is the root path, which no leaf has while pivot columns exist.
  const totals = rowTotals === true && !included.has("");

  // Resolve each (path × value entry) to its stamping key and source column once, up front.
  const cellsByPath = new Map<string, { stampKey: string; col: Column; type: PivotValueEntry["type"] }[]>();
  for (const pathKey of totals ? [...includedPaths, ""] : includedPaths) {
    const cells: { stampKey: string; col: Column; type: PivotValueEntry["type"] }[] = [];
    for (const entry of valueEntries) {
      const col = valueColumns.get(entry.instanceID);
      if (!col) continue;
      const leafColId = pivotLeafColIdFromKey(pathKey, entry.colId, entry.type);
      cells.push({ stampKey: resolution.get(leafColId) ?? leafColId, col, type: entry.type });
    }
    cellsByPath.set(pathKey, cells);
  }

  return (bucketLeaves: IRowNode[]) => {
    const byPath = new Map<string, IRowNode[]>();
    const all: IRowNode[] = [];
    for (const leaf of bucketLeaves) {
      const key = leafPathKeys.get(leaf.id);
      if (key == null) continue;
      // Totals run over every pivot value, truncated ones included: a total is the bucket's.
      if (totals) all.push(leaf);
      if (!included.has(key)) continue;
      let rows = byPath.get(key);
      if (!rows) byPath.set(key, rows = []);
      rows.push(leaf);
    }
    if (totals && all.length > 0) byPath.set("", all);
    const out: { [key: string]: any } = {};
    for (const [pathKey, rows] of byPath) {
      for (const cell of cellsByPath.get(pathKey)!) {
        out[cell.stampKey] = calculator.calculateAggregate(cell.col, cell.type, rows);
      }
    }
    return out;
  };
}

// The synthesized single group row an ungrouped pivot displays (its aggregateValues are also the
// footer aggregate row's source). Stable id so expansion/selection maps never collide with data.
export const PIVOT_TOTAL_GROUP_ID = "g:__pivotTotal__";

export function buildPivotTotalRoot<Row = any>(
  leaves: IRowNode<Row>[],
  aggregateValues: { [key: string]: any } | undefined,
  label = "Total",
): IRowNode<Row> {
  return {
    id: PIVOT_TOTAL_GROUP_ID,
    data: { __group: true } as any,
    viewIndex: -1,
    selected: false,
    type: "group",
    isGroup: true,
    level: 0,
    isExpanded: false,
    expandable: false,
    children: leaves,
    childCount: leaves.length,
    groupKey: label,
    groupValue: label,
    aggregateValues,
  };
}
