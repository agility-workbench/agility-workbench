import { Column } from "../column/column";
import { IRowNode } from "../interfaces/iRowNode";
import { SortModel } from "../interfaces/sort";
import { GroupSortMode, GroupTotalRowPosition } from "../interfaces/gridOptions";

// Placeholder group key used when a grouped column's value is null/undefined/empty.
export const BLANK_GROUP_KEY = "(Blanks)";

/**
 * The bucket key a raw cell value groups under: blank (null, undefined, or the empty string)
 * collapses to {@link BLANK_GROUP_KEY}, everything else stringifies. One rule for row grouping,
 * pivot discovery, and their server-side equivalents — so a value that groups as a blank pivots as
 * one too, and the set filter's "empty means blank" policy holds at every end.
 */
export function groupKeyForValue(value: unknown): string {
  return value == null || value === "" ? BLANK_GROUP_KEY : String(value);
}

// Stable, position-independent id for a group node, derived from its key path (root → node).
// Because it depends only on content, the same group gets the same id across data refreshes, so
// per-group expansion state survives setRowData / transactions. The "g:" prefix guarantees no
// collision with data-row ids.
export function groupNodeId(path: string[]): string {
  return "g:" + path.map(encodeURIComponent).join("/");
}

// Footer ids hang a suffix off the group id. "#" is one of the characters encodeURIComponent always
// escapes, so no group key can spell a suffix of its own and collide with a footer.
/** Stable id of the footer (subtotal) row of the group whose id is `groupId`. */
export function groupFooterNodeId(groupId: string): string {
  return `${groupId}#footer`;
}

/** Stable id of the grand-total row (`grandTotalRow`). */
export const GRAND_TOTAL_ROW_ID = "g:#grandTotal";

/**
 * The footer row of `group`: a synthetic, non-expandable group node at the group's level that
 * repeats its key and shares its aggregate object (see `IRowNode.footer`). `parentId` is the group
 * itself, not the group's parent, so everything that measures a group's block by ancestry — the
 * sticky push-out above all — counts the footer as the block's last (or second) row.
 */
export function createGroupFooterNode<Row = any>(group: IRowNode<Row>): IRowNode<Row> {
  return {
    id: groupFooterNodeId(group.id),
    data: { __group: true } as any,
    viewIndex: -1,
    selected: false,
    type: "group",
    isGroup: true,
    footer: true,
    groupNode: group,
    level: group.level,
    isExpanded: false,
    expandable: false,
    groupKey: group.groupKey,
    groupValue: group.groupValue,
    aggregateValues: group.aggregateValues,
    parentId: group.id,
  };
}

/** The root-level grand-total row, carrying the totals over every filtered leaf. */
export function createGrandTotalNode<Row = any>(aggregateValues: IRowNode["aggregateValues"]): IRowNode<Row> {
  return {
    id: GRAND_TOTAL_ROW_ID,
    data: { __group: true } as any,
    viewIndex: -1,
    selected: false,
    type: "group",
    isGroup: true,
    footer: true,
    grandTotal: true,
    level: 0,
    isExpanded: false,
    expandable: false,
    aggregateValues,
  };
}

/** Where {@link flattenGroupTree} places footer rows; omitted = no footers. */
export interface FlattenFooters<Row = any> {
  /** Position of each expanded group's footer; undefined = no group footers. */
  groupTotalRow?: GroupTotalRowPosition;
  /** The footer node of a group (built once per tree rebuild, so its identity is stable). */
  footerOf: (group: IRowNode<Row>) => IRowNode<Row> | undefined;
  /** The grand-total row and where it goes; omitted = none. */
  grandTotal?: { node: IRowNode<Row>; position: GroupTotalRowPosition };
}

export interface BuildGroupTreeParams<Row = any> {
  // Leaf nodes already filtered and sorted, in display order.
  leaves: IRowNode<Row>[];
  // Columns to group by, in grouping-level order (index 0 = top level).
  groupColumns: Column[];
  // Active leaf sort model. A sort on a grouping column also controls that group level's bucket
  // direction; grouping must not replace an explicit descending sort with its ascending fallback.
  sortModel?: SortModel;
  // Local keeps sorts at their own level; hierarchy propagates grouped sorts to ancestors; global
  // preserves first-seen bucket order for any non-current-level sort.
  groupSortMode?: GroupSortMode;
  // Expansion overrides keyed by group node id. Absent → falls back to defaultExpanded.
  expansion: Map<string, boolean>;
  // Levels expanded by default: 0 = none, N = first N levels, -1 = all.
  defaultExpanded: number;
  // Optional per-group aggregate computation over a group's full leaf-descendant set.
  computeAggregates?: (leaves: IRowNode<Row>[]) => { [key: string]: any } | undefined;
  // Pivot mode: leaf rows never display. Deepest-level group nodes are created non-expandable
  // (expandable: false, forced collapsed) so the flatten skips their leaf children and the
  // renderer draws no chevron.
  hideLeafRows?: boolean;
}

export interface GroupTreeResult<Row = any> {
  // Top-level group nodes (each with nested children).
  roots: IRowNode<Row>[];
  // Every group node created, keyed by id — lets the model resolve group ids for focus/selection.
  groupNodesById: Map<string, IRowNode<Row>>;
}

// Build a multi-level group tree from an ordered list of leaf nodes. Runs after filter + sort, so
// leaves keep the active sort order within each bucket. Group buckets use the grouping column's
// active sort direction when it has one, otherwise they fall back to ascending comparator order.
export function buildGroupTree<Row = any>(params: BuildGroupTreeParams<Row>): GroupTreeResult<Row> {
  const {
    leaves,
    groupColumns,
    sortModel,
    groupSortMode = "local",
    expansion,
    defaultExpanded,
    computeAggregates,
    hideLeafRows = false,
  } = params;
  const groupNodesById = new Map<string, IRowNode<Row>>();

  const isExpandedByDefault = (level: number): boolean =>
    defaultExpanded === -1 || level < defaultExpanded;

  const build = (
    nodes: IRowNode<Row>[],
    level: number,
    parentPath: string[],
  ): IRowNode<Row>[] => {
    const col = groupColumns[level];

    // Partition into buckets by group key, preserving first-seen order.
    const order: string[] = [];
    const buckets = new Map<string, { value: any; nodes: IRowNode<Row>[] }>();
    for (const node of nodes) {
      const rawValue = col.getValue(node);
      const key = groupKeyForValue(rawValue);
      let bucket = buckets.get(key);
      if (!bucket) {
        bucket = { value: rawValue, nodes: [] };
        buckets.set(key, bucket);
        order.push(key);
      }
      bucket.nodes.push(node);
    }

    // An explicit grouping-column sort always controls this level. Otherwise local mode uses stable
    // ascending group-key order, while global mode may retain the sorted leaves' first-seen order.
    const comparator = col.getComparator();
    const collator = col.getCollator();
    const matchesColumn = (item: SortModel["items"][number], candidate: Column) =>
      item.col.instanceID === candidate.instanceID
      || item.col.colId === candidate.colId
      || item.col.key === candidate.key
      || item.key === candidate.colId
      || item.key === candidate.key;
    // A sort on the synthesized auto-group column ("singleColumn" display mode) has no leaf values
    // of its own — it means "order the group buckets", and controls every grouping level at once.
    const groupSort = sortModel?.items.find(item => item.col.isAutoGroupColumn() || matchesColumn(item, col));
    // Per-bucket aggregate values, computed before bucket ordering so an aggregate sort can order
    // buckets by them. Same work as computing at node creation, just earlier.
    const valuesByKey = computeAggregates
      ? new Map(order.map(key => [key, computeAggregates(buckets.get(key)!.nodes)]))
      : undefined;
    // A sort on an aggregated column means "order the buckets by their aggregate for it", at every
    // level (each level's bucket carries its own aggregate). That covers generated pivot columns
    // and, outside pivot, any column with an aggregate on the group rows — the leaves under each
    // group still sort by their own values. It competes with a group-column sort by sort-model
    // position: whichever the user sorted first wins.
    let aggregatedIds: Set<string> | undefined;
    const isAggregated = (candidate: Column) => {
      if (candidate.isPivotResultColumn()) return true;
      if (!valuesByKey) return false;
      aggregatedIds ??= new Set([...valuesByKey.values()].flatMap(values => Object.keys(values ?? {})));
      return aggregatedIds.has(candidate.instanceID);
    };
    const aggregateSort = sortModel?.items.find(item => item.dir !== null && !item.col.isAutoGroupColumn()
      && !groupColumns.some(groupCol => matchesColumn(item, groupCol)) && isAggregated(item.col));
    const useAggregateSort = aggregateSort != null && valuesByKey != null
      && (!groupSort || sortModel!.items.indexOf(aggregateSort) < sortModel!.items.indexOf(groupSort));
    const hasDescendantGroupSort = sortModel?.items.some(item =>
      groupColumns.slice(level + 1).some(groupCol => matchesColumn(item, groupCol))
    ) ?? false;
    const direction = groupSort?.dir === "desc" ? -1 : 1;
    // The leaves already carry the complete sort order. Retaining first-seen bucket order propagates
    // that order upward: hierarchy mode does so only for a sorted descendant grouping level, while
    // global mode does so for any active non-current-level sort.
    const preserveGlobalLeafOrder =
      !groupSort && !useAggregateSort && (
        (groupSortMode === "hierarchy" && hasDescendantGroupSort)
        || (groupSortMode === "global" && (sortModel?.items.length ?? 0) > 0)
      );

    if (useAggregateSort) {
      const aggregateDirection = aggregateSort!.dir === "desc" ? -1 : 1;
      const sortCol = aggregateSort!.col;
      // The values compared are the aggregates, not leaf values: a ColDef comparator gets them with a
      // representative row of each group (as the pivot header order does); the inferred comparator
      // gets them with no node, so it compares the values handed in instead of reading the leaf's.
      const userComparator = sortCol.userComparator;
      const inferredComparator = userComparator ? null : sortCol.getComparator();
      order.sort((a, b) => {
        const va = valuesByKey!.get(a)?.[sortCol.instanceID];
        const vb = valuesByKey!.get(b)?.[sortCol.instanceID];
        // Buckets with no value for the sorted column go last regardless of direction.
        if (va == null && vb == null) return 0;
        if (va == null) return 1;
        if (vb == null) return -1;
        if (userComparator) {
          return userComparator(va, vb, buckets.get(a)!.nodes[0], buckets.get(b)!.nodes[0]) * aggregateDirection;
        }
        if (inferredComparator) {
          return inferredComparator(va, vb, undefined as unknown as IRowNode, undefined as unknown as IRowNode) * aggregateDirection;
        }
        if (typeof va === "number" && typeof vb === "number") return (va - vb) * aggregateDirection;
        return collator.compare(String(va), String(vb)) * aggregateDirection;
      });
    } else if (!preserveGlobalLeafOrder) {
      order.sort((a, b) => {
        const ba = buckets.get(a)!;
        const bb = buckets.get(b)!;
        if (comparator) {
          return comparator(ba.value, bb.value, ba.nodes[0], bb.nodes[0]) * direction;
        }
        return collator.compare(a, b) * direction;
      });
    }

    const lastLevel = level === groupColumns.length - 1;
    return order.map((key) => {
      const bucket = buckets.get(key)!;
      const path = [...parentPath, key];
      const id = groupNodeId(path);
      const children = lastLevel ? bucket.nodes : build(bucket.nodes, level + 1, path);
      for (const child of children) child.parentId = id;
      const leafRowsHidden = hideLeafRows && lastLevel;
      const groupNode: IRowNode<Row> = {
        id,
        // Synthetic data so Column.getValue on any column is safe on a group row.
        data: { __group: true } as any,
        viewIndex: -1,
        selected: false,
        type: "group",
        isGroup: true,
        level,
        // A group whose only children are hidden leaf rows can never open: forced collapsed so
        // the flatten skips the leaves even if a pre-pivot expansion entry says "expanded".
        isExpanded: leafRowsHidden ? false : (expansion.get(id) ?? isExpandedByDefault(level)),
        expandable: leafRowsHidden ? false : undefined,
        children,
        childCount: bucket.nodes.length,
        groupKey: key,
        groupValue: bucket.value,
        aggregateValues: valuesByKey?.get(key),
      };
      groupNodesById.set(id, groupNode);
      return groupNode;
    });
  };

  const roots = groupColumns.length === 0 ? [] : build(leaves, 0, []);
  for (const root of roots) delete root.parentId;
  return { roots, groupNodesById };
}

// Pre-order flatten of a group tree into the flat display list: each group node, then (if expanded)
// its children. Collapsed subtrees are skipped. `viewIndex` is stamped as nodes are appended.
// With `footers`, an expanded group's footer row goes directly under its header ("top") or after
// its last visible descendant ("bottom"), and the grand total opens or closes the list. A collapsed
// group shows no footer: its header row already carries the same totals.
export function flattenGroupTree<Row = any>(roots: IRowNode<Row>[], footers?: FlattenFooters<Row>): IRowNode<Row>[] {
  const out: IRowNode<Row>[] = [];
  const push = (node: IRowNode<Row>) => {
    node.viewIndex = out.length;
    out.push(node);
  };
  const position = footers?.groupTotalRow;
  const walk = (nodes: IRowNode<Row>[]) => {
    for (const node of nodes) {
      push(node);
      if ((node.isGroup || node.isTreeData) && node.isExpanded && node.children) {
        const footer = position && node.isGroup ? footers!.footerOf(node) : undefined;
        if (footer && position === "top") push(footer);
        walk(node.children);
        if (footer && position === "bottom") push(footer);
      }
    }
  };
  const grandTotal = footers?.grandTotal;
  if (grandTotal?.position === "top") push(grandTotal.node);
  walk(roots);
  if (grandTotal?.position === "bottom") push(grandTotal.node);
  return out;
}
