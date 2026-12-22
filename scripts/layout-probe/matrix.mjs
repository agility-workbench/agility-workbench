// The case matrix for `npm run probe:layout`. Every case is a config for the vanilla harness
// (apps/vanilla-playground/layout-matrix.ts) plus the extra transition sequences worth running on
// it; every case gets the width ladder and the height steps. Sequence names map to functions in
// run.mjs. `known` lists violations a case is expected to raise at given steps (a filed finding
// that is not a layout defect); they are reported as "known" and do not fail the run.

export const WIDTH_LADDER = [1400, 1200, 1000, 800, 650, 520, 420, 360];
export const HEIGHT_STEPS = [320, 180];
export const SMOKE_WIDTHS = [1400, 900, 520];

export const CASES = [
  { name: "flat", config: {} },
  { name: "flat-left", config: { pinned: "left" } },
  { name: "flat-right", config: { pinned: "right" } },
  {
    name: "flat-both",
    config: { pinned: "both" },
    sequences: ["scrolled", "pinToggle", "hideToggle", "themeSwap", "headerHeight", "hiddenMount", "bodyScroll", "window", "growTall"],
  },
  { name: "flat-both-few-rows", config: { pinned: "both", rows: 6 }, sequences: ["headerHeight"] },
  { name: "flat-both-empty", config: { pinned: "both", rows: 0 } },
  { name: "flat-both-wide-pins", config: { pinned: "both", pinnedWidth: "wide" }, sequences: ["scrolled", "window"] },
  { name: "groups2-both", config: { columns: "groups2", pinned: "both" }, sequences: ["groupToggle", "hideToggle", "scrolled"] },
  { name: "groups3-both", config: { columns: "groups3", pinned: "both", headerHeight: 36 }, sequences: ["groupToggle", "headerHeight"] },
  { name: "many-both", config: { columns: "many", pinned: "both" }, sequences: ["scrolled", "hiddenMount"] },
  // ~200 centre columns: column virtualization renders a window of them, so the body rows hold
  // fewer cells than the header and every visible header cell still needs its body cell.
  { name: "huge-both", config: { columns: "huge", pinned: "both" }, sequences: ["scrolled", "window"] },
  { name: "row-numbers-checkboxes-left", config: { pinned: "both", rowNumbers: true, checkboxes: "left" }, sequences: ["scrolled"] },
  { name: "checkboxes-right", config: { pinned: "both", checkboxes: "right" } },
  { name: "checkboxes-unpinned", config: { pinned: "left", checkboxes: "unpinned" } },
  { name: "aggregates", config: { pinned: "both", aggregates: true }, sequences: ["scrolled", "headerHeight"] },
  { name: "pagination", config: { pinned: "both", pagination: true } },
  // domLayout "autoHeight": the root grows to its rows (60, more than the 320px height step holds),
  // the body never scrolls vertically and every row is drawn; with pagination, a page of them.
  { name: "dom-auto-height", config: { pinned: "both", rows: 60, domAutoHeight: true }, sequences: ["scrolled"] },
  { name: "dom-auto-height-paged", config: { pinned: "both", rows: 300, pagination: true, domAutoHeight: true, toolbar: true } },
  // paginationAutoPageSize: at every width and height the page is exactly the rows that fit the
  // body — no vertical scrollbar, and less than one row of room left (auto-page-* checks).
  {
    name: "pagination-auto-page-size",
    config: { pinned: "both", pagination: true, autoPageSize: true, toolbar: true },
    sequences: ["growTall"],
  },
  { name: "pinned-rows", config: { pinned: "both", pinnedRows: "both" }, sequences: ["scrolled", "bodyScroll", "hiddenMount", "growTall"] },
  {
    name: "kitchen",
    config: {
      columns: "groups2", pinned: "both", rowNumbers: true, checkboxes: "left", aggregates: true,
      pinnedRows: "both", pagination: true, toolbar: true,
    },
    sequences: ["scrolled", "themeSwap", "headerHeight", "hiddenMount", "window", "growTall"],
    // Toolbar + two header levels + three pinned rows + aggregate row + strip + pagination is
    // 364px of fixed chrome; below that the body has nothing left. Filed as A3.14 (the bands
    // should yield before the body) — reported as known, not as a failure.
    known: [{ steps: /^(height@(320|180)|growTall@300)$/, ids: ["stack-overflow", "body-collapsed", "root-overflow"], reason: "A3.14 fixed chrome taller than the root" }],
  },
  { name: "grouping", config: { grouping: "singleColumn" } },
  { name: "grouping-both-sticky", config: { pinned: "both", grouping: "sticky" }, sequences: ["bodyScroll", "scrolled"] },
  { name: "grouping-group-rows", config: { pinned: "both", grouping: "groupRows" }, sequences: ["bodyScroll", "scrolled"] },
  { name: "full-width-rows", config: { pinned: "both", fullWidth: true }, sequences: ["bodyScroll"] },
  { name: "theme-dark", config: { pinned: "both", theme: "dark" } },
  { name: "theme-custom-heights", config: { pinned: "both", theme: "custom" }, sequences: ["headerHeight", "themeSwap"] },
  { name: "explicit-heights", config: { columns: "groups2", pinned: "both", headerHeight: 60, rowHeight: 28 } },
  {
    name: "toolbar-pagination-aggregates",
    config: { pinned: "left", toolbar: true, pagination: true, aggregates: true },
    // 192px of fixed chrome in a 180px root: the same A3.14 question as the kitchen case.
    known: [{ steps: /^height@180$/, ids: ["stack-overflow", "body-collapsed", "root-overflow"], reason: "A3.14 fixed chrome taller than the root" }],
  },
  { name: "no-vertical-scroll-right-pin", config: { pinned: "right", rows: 5 } },
  // wrapHeaderText + autoHeaderHeight on every leaf and group: measured level heights must keep the
  // wrapper, every section's cells, the body frame and the pinned sections in step.
  {
    name: "wrap-header",
    config: { columns: "groups2", pinned: "both", headerWrap: true },
    sequences: ["headerHeight", "scrolled", "hideToggle"],
    // Two wrapped levels are ~200px of fixed chrome; at the two smallest heights the body keeps
    // its floor instead of the chrome yielding (the same A3.14 shape as the kitchen case).
    known: [{ steps: /^height@(320|180)$/, ids: ["stack-overflow", "body-collapsed", "root-overflow"], reason: "A3.14 fixed chrome taller than the root" }],
  },
  // floatingFilter: a second header row of filter controls under the levels. Its sections mirror
  // the header's (width, clamp, scrollbar lane, scroll) and each cell sits under its leaf.
  {
    name: "floating-filter-both",
    config: { pinned: "both", floatingFilter: true },
    sequences: ["scrolled", "pinToggle", "hideToggle", "headerHeight", "window", "floatingToggle"],
  },
  // getRowHeight: rows of three heights in every section, band and the sticky stack. row-flow and
  // row-y catch a window translated to the wrong top or a fragment left at the default height.
  {
    name: "variable-rows-both",
    config: { pinned: "both", rowNumbers: true, checkboxes: "left", variableRows: true },
    sequences: ["scrolled", "bodyScroll", "pinToggle", "window"],
  },
  { name: "variable-rows-pinned-rows", config: { pinned: "left", pinnedRows: "both", variableRows: true }, sequences: ["scrolled", "bodyScroll"] },
  { name: "variable-rows-sticky", config: { pinned: "both", grouping: "sticky", variableRows: true }, sequences: ["scrolled", "bodyScroll", "groupToggle"] },
  { name: "variable-rows-full-width", config: { pinned: "both", fullWidth: true, variableRows: true }, sequences: ["scrolled", "bodyScroll"] },
  { name: "variable-rows-rtl", config: { pinned: "both", variableRows: true, rtl: true }, sequences: ["scrolled", "bodyScroll"] },
  // autoHeight + wrapText on Notes (pinned right) and Owner (centre): rows measured from content in
  // real layout. row-y catches pinned fragments left at another height than the centre's.
  {
    name: "auto-height-both",
    config: { pinned: "both", autoHeight: true },
    sequences: ["scrolled", "bodyScroll", "pinToggle", "hideToggle", "themeSwap", "window"],
  },
  { name: "auto-height-huge", config: { columns: "huge", pinned: "both", autoHeight: true }, sequences: ["scrolled", "bodyScroll"] },
  { name: "auto-height-pinned-rows", config: { pinned: "right", pinnedRows: "both", autoHeight: true }, sequences: ["bodyScroll"] },
  { name: "auto-height-sticky", config: { pinned: "both", grouping: "sticky", autoHeight: true }, sequences: ["bodyScroll", "groupToggle"] },
  { name: "auto-height-variable-rtl", config: { pinned: "both", autoHeight: true, variableRows: true, rtl: true }, sequences: ["bodyScroll"] },
  { name: "floating-filter-groups2", config: { columns: "groups2", pinned: "both", floatingFilter: true }, sequences: ["groupToggle", "scrolled"] },
  { name: "floating-filter-huge", config: { columns: "huge", pinned: "both", floatingFilter: true }, sequences: ["scrolled"] },
  {
    name: "floating-filter-rtl",
    config: { pinned: "both", floatingFilter: true, rtl: true },
    sequences: ["scrolled", "pinToggle", "hideToggle", "floatingToggle"],
  },
  // Measured (wrapped, auto-height) levels above the floating row: the row moves down with them.
  {
    name: "floating-filter-wrap",
    config: { columns: "groups2", pinned: "both", headerWrap: true, floatingFilter: true },
    sequences: ["headerHeight", "hideToggle", "floatingToggle"],
    known: [{ steps: /^height@(320|180)$/, ids: ["stack-overflow", "body-collapsed", "root-overflow"], reason: "A3.14 fixed chrome taller than the root" }],
  },
  {
    name: "floating-filter-kitchen",
    config: {
      columns: "groups2", pinned: "both", rowNumbers: true, checkboxes: "left", aggregates: true,
      pinnedRows: "both", pagination: true, toolbar: true, floatingFilter: true,
    },
    sequences: ["scrolled", "themeSwap", "headerHeight", "hiddenMount", "window", "growTall"],
    // The kitchen case's chrome plus the floating row: the same A3.14 known entry.
    known: [{ steps: /^(height@(320|180)|growTall@300)$/, ids: ["stack-overflow", "body-collapsed", "root-overflow"], reason: "A3.14 fixed chrome taller than the root" }],
  },
  // enableRtl: the same layout mirrored — pinned "left" at the right edge, the vertical scrollbar
  // lane on the left, horizontal scroll from the right (scrollLeft runs negative). The invariants
  // compare along the inline axis and read the lane as inline-end padding.
  {
    name: "rtl-flat-both",
    config: { pinned: "both", rtl: true },
    sequences: ["scrolled", "pinToggle", "hideToggle", "window", "bodyScroll"],
  },
  // Column virtualization mirrored: the rendered window is computed from the start-relative offset.
  { name: "rtl-huge-both", config: { columns: "huge", pinned: "both", rtl: true }, sequences: ["scrolled", "window"] },
  { name: "rtl-groups2-both", config: { columns: "groups2", pinned: "both", rtl: true }, sequences: ["groupToggle", "scrolled"] },
  { name: "rtl-row-numbers-checkboxes-left", config: { pinned: "both", rowNumbers: true, checkboxes: "left", rtl: true }, sequences: ["scrolled"] },
  { name: "rtl-aggregates", config: { pinned: "both", aggregates: true, rtl: true }, sequences: ["scrolled"] },
  { name: "rtl-pinned-rows", config: { pinned: "both", pinnedRows: "both", rtl: true }, sequences: ["scrolled", "bodyScroll"] },
  { name: "rtl-grouping-both-sticky", config: { pinned: "both", grouping: "sticky", rtl: true }, sequences: ["bodyScroll", "scrolled"] },
  {
    name: "rtl-kitchen",
    config: {
      columns: "groups2", pinned: "both", rowNumbers: true, checkboxes: "left", aggregates: true,
      pinnedRows: "both", pagination: true, toolbar: true, rtl: true,
    },
    sequences: ["scrolled", "themeSwap", "headerHeight", "hiddenMount", "window", "growTall"],
    // The kitchen case's chrome, mirrored: same A3.14 known entry.
    known: [{ steps: /^(height@(320|180)|growTall@300)$/, ids: ["stack-overflow", "body-collapsed", "root-overflow"], reason: "A3.14 fixed chrome taller than the root" }],
  },
  // ColDef.flex (#25): Account/Owner/Notes share the centre width the fixed columns leave. Down the
  // ladder the centre shrinks until the flex mins no longer fit and it scrolls; flex-gap /
  // flex-overflow check that whenever they fit the columns fill the centre exactly. The sequences
  // move the vertical scrollbar's gutter (few rows → growTall), the pinned sections (pinToggle pins
  // a flex column), the visible set (hideToggle) and the header fonts (themeSwap).
  {
    name: "flex",
    config: { flex: true },
    sequences: ["pinToggle", "hideToggle", "themeSwap", "hiddenMount", "window", "growTall"],
  },
  {
    name: "flex-both",
    config: { flex: true, pinned: "both", aggregates: true, pinnedRows: "both" },
    sequences: ["scrolled", "pinToggle", "window"],
    // Header + three pinned rows + aggregate row + footer outgrow a 180px root: A3.14, as in kitchen.
    known: [{ steps: /^height@180$/, ids: ["stack-overflow", "body-collapsed", "root-overflow"], reason: "A3.14 fixed chrome taller than the root" }],
  },
  { name: "flex-few-rows", config: { flex: true, pinned: "left", rows: 5 }, sequences: ["growTall"] },
  { name: "flex-groups2", config: { flex: true, columns: "groups2", pinned: "left", floatingFilter: true }, sequences: ["groupToggle", "hideToggle"] },
  { name: "flex-huge", config: { flex: true, columns: "huge", pinned: "both" }, sequences: ["scrolled"] },
  { name: "rtl-flex", config: { flex: true, pinned: "both", rtl: true }, sequences: ["pinToggle", "hideToggle", "window"] },
];
