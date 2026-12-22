#!/usr/bin/env node
// Checks that the docs name everything the public types declare, so a new option, field, method,
// event, export or theme parameter cannot ship undocumented. The keys are read from the packages'
// own declarations through the TypeScript compiler (packages/grid/src/index.ts, and the bindings'
// entry points for their exports), so only exported names are checked.
//
// On a named page (paths under apps/docs/docs):
//   - GridOptions → api/grid-options.mdx; ColDef → api/column-definitions.mdx; IGridAPI and
//     IRowNode → api/grid-api.mdx; the component contracts → api/components.mdx; theme params and
//     icon names → examples/theming.mdx; filterParams → examples/filtering.mdx; GridViewState →
//     examples/toolbar-and-views.mdx; menu contexts → examples/menus.mdx; export params →
//     examples/export.mdx
//   - grid-options.mdx's "Updatable" / "Creation-only" lists match UPDATABLE_OPTION_KEYS and the
//     derived creation-only set exactly
//   - every GridEventMap event has a `### \`name\`` heading in api/events.mdx (one heading may
//     cover two events: "### `a` and `b`"), and every field of its payload is named under it
//   - every runtime export of the three packages is named in api/exports.mdx
// Anywhere on the site:
//   - every field of every other exported object type (internal types, classes, arrays, maps and
//     the locale key map excepted; see below)
//
// "Named" means the name appears as a whole word inside an inline code span on the page: `key`,
// `key(…)`, `api.key(…)`, `parent.key`, `{ a, key, b }`. Fenced code blocks do not count.

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const srcIndex = path.join(repoRoot, "packages/grid/src/index.ts");
const docsRoot = path.join(repoRoot, "apps/docs/docs");

const compilerOptions = {
  strict: true,
  target: ts.ScriptTarget.ES2022,
  module: ts.ModuleKind.ESNext,
  moduleResolution: ts.ModuleResolutionKind.Bundler,
  jsx: ts.JsxEmit.ReactJSX,
  noEmit: true,
  skipLibCheck: true,
};
const program = ts.createProgram([srcIndex], compilerOptions);
const checker = program.getTypeChecker();
const moduleSymbol = checker.getSymbolAtLocation(program.getSourceFile(srcIndex));
const coreExports = checker.getExportsOfModule(moduleSymbol);
const exportsByName = new Map(coreExports.map((s) => [s.name, s]));

const resolve = (symbol, c = checker) => (symbol.flags & ts.SymbolFlags.Alias ? c.getAliasedSymbol(symbol) : symbol);

function exportedType(name) {
  const symbol = exportsByName.get(name);
  if (!symbol) throw new Error(`${name} is not exported from packages/grid/src/index.ts`);
  return checker.getDeclaredTypeOfSymbol(resolve(symbol));
}

/** Property names of an object type; none for primitives, literal unions and functions. */
function propertyNames(type) {
  const parts = type.isUnion() ? type.types : [type];
  if (parts.some((t) => !(t.flags & ts.TypeFlags.Object) && !(t.flags & ts.TypeFlags.Intersection))) return [];
  return checker.getPropertiesOfType(type).map((p) => p.name).filter((n) => !n.startsWith("__"));
}

/** The string-literal members of a union type (an icon-name list). */
const literalMembers = (type) => (type.isUnion() ? type.types : [type])
  .filter((t) => t.isStringLiteral()).map((t) => t.value);

const escape = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
// A name counts when it appears as a whole word inside an inline code span (never across a line,
// so fenced code blocks do not count): `key`, `api.key(…)`, `{ a, key, b }`, `parent.key`.
const names = (text, key) =>
  new RegExp("`[^`\\n]*(?<![\\w$-])" + escape(key) + "(?![\\w$-])[^`\\n]*`").test(text);

const readPage = (file) => fs.readFileSync(path.join(docsRoot, file), "utf8");
const allDocs = (() => {
  const texts = [];
  (function walk(dir) {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (/\.mdx?$/.test(entry.name) && entry.name !== "changelog.md") texts.push(fs.readFileSync(full, "utf8"));
    }
  })(docsRoot);
  return texts.join("\n");
})();

const problems = [];

const ON_PAGE = [
  ["GridOptions", "api/grid-options.mdx"],
  ["ColDef", "api/column-definitions.mdx"],
  ["IGridAPI", "api/grid-api.mdx"],
  ["IRowNode", "api/grid-api.mdx"],
  ["CellRendererParams", "api/components.mdx"],
  ["ICellRenderer", "api/components.mdx"],
  ["ICellEditorParams", "api/components.mdx"],
  ["ICellEditor", "api/components.mdx"],
  ["HeaderComponentParams", "api/components.mdx"],
  ["IHeaderComponent", "api/components.mdx"],
  ["TooltipComponentParams", "api/components.mdx"],
  ["ITooltipComponent", "api/components.mdx"],
  ["ActionFrameComponentParams", "api/components.mdx"],
  ["IActionFrameComponent", "api/components.mdx"],
  ["SetFilterValueComponentParams", "api/components.mdx"],
  ["SetFilterGroupComponentParams", "api/components.mdx"],
  ["SetFilterSpecialValueComponentParams", "api/components.mdx"],
  ["GridThemeParams", "examples/theming.mdx"],
  ["FilterParams", "examples/filtering.mdx"],
  ["GridViewState", "examples/toolbar-and-views.mdx"],
  ["ColumnMenuContext", "examples/menus.mdx"],
  ["BodyMenuContext", "examples/menus.mdx"],
  ["RowInsertionMenuParams", "examples/menus.mdx"],
  ["ExportParams", "examples/export.mdx"],
  ["ExcelExportCellParams", "examples/export.mdx"],
  ["ExcelExportCellResult", "examples/export.mdx"],
  ["ExcelExportCellStyle", "examples/export.mdx"],
];
for (const [typeName, file] of ON_PAGE) {
  const text = readPage(file);
  for (const key of propertyNames(exportedType(typeName))) {
    if (!names(text, key)) problems.push(`${file}: ${typeName}.${key} is not documented`);
  }
}
{
  const text = readPage("examples/theming.mdx");
  for (const icon of literalMembers(exportedType("GridIconName"))) {
    if (!names(text, icon)) problems.push(`examples/theming.mdx: icon "${icon}" is not listed`);
  }
}

// Every other exported object type: each field named somewhere on the site. Left out on purpose:
// event payloads (checked per event below); the internal types the exports page lists as outside
// semver; classes (their public surface is documented where they are used: `Column` reaches
// components as `colDef`, the renderer classes are named on the exports page); arrays and maps;
// and `GridLocaleText`, whose complete key list is the exported DEFAULT_LOCALE_TEXT.
{
  const onPage = new Set(ON_PAGE.map(([t]) => t));
  const INTERNAL = /^(GridEvent|Resolved|Runtime|IGridCore$|IRowModel$|IColumnModel$|GridAction$|Pivot(Discovery|PathNode|Resolution|ValueEntry)$|GridLocaleText$)/;
  for (const symbol of coreExports) {
    const name = symbol.name;
    if (onPage.has(name) || INTERNAL.test(name)) continue;
    const target = resolve(symbol);
    if (target.flags & ts.SymbolFlags.Class) continue;
    if (!(target.flags & (ts.SymbolFlags.Interface | ts.SymbolFlags.TypeAlias))) continue;
    const type = checker.getDeclaredTypeOfSymbol(target);
    const parts = type.isUnion() ? type.types : [type];
    if (parts.some((t) => checker.isArrayType(t) || checker.isTupleType(t))) continue;
    if (parts.some((t) => (t.getSymbol()?.flags ?? 0) & ts.SymbolFlags.Class)) continue;
    if (type.getSymbol()?.name === "Map" || type.aliasSymbol?.name === "Map") continue;
    for (const key of propertyNames(type)) {
      if (/^on[A-Z]/.test(key) || key === "api") continue;
      if (!names(allDocs, key)) problems.push(`docs: ${name}.${key} is not documented anywhere`);
    }
  }
}

// Every runtime export of the three packages is named on the exports page.
{
  const text = readPage("api/exports.mdx");
  const valueExports = (entry) => {
    const p = ts.createProgram([entry], compilerOptions);
    const c = p.getTypeChecker();
    return c.getExportsOfModule(c.getSymbolAtLocation(p.getSourceFile(entry)))
      .filter((s) => resolve(s, c).flags & ts.SymbolFlags.Value)
      .map((s) => s.name);
  };
  const values = new Set([
    ...coreExports.filter((s) => resolve(s).flags & ts.SymbolFlags.Value).map((s) => s.name),
    ...valueExports(path.join(repoRoot, "packages/react-grid/src/index.ts")),
    ...valueExports(path.join(repoRoot, "packages/angular-grid/src/public-api.ts")),
  ]);
  for (const name of values) {
    if (!names(text, name)) problems.push(`api/exports.mdx: export ${name} is not listed`);
  }
}

// "Changing options after creation" in grid-options.mdx: its Updatable and Creation-only lists
// must match UPDATABLE_OPTION_KEYS / CREATION_ONLY_OPTION_KEYS exactly. The lists are read from
// the array literals in gridOptions.ts (spreads followed); creation-only is every GridOptions key
// in neither UPDATABLE_OPTION_KEYS nor MODEL_STATE_OPTION_KEYS, as the source derives it. `on*`
// callbacks are covered by the page's "Every `on*` callback" sentence instead of by name.
{
  const optionsFile = program.getSourceFile(path.join(repoRoot, "packages/grid/src/interfaces/gridOptions.ts"));
  const arrays = new Map();
  optionsFile.forEachChild(function visit(node) {
    if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.initializer) {
      let init = node.initializer;
      while (ts.isAsExpression(init) || ts.isSatisfiesExpression(init) || ts.isParenthesizedExpression(init)) {
        init = init.expression;
      }
      if (ts.isArrayLiteralExpression(init)) arrays.set(node.name.text, init);
    }
    node.forEachChild(visit);
  });
  const keysOf = (name) => {
    const literal = arrays.get(name);
    if (!literal) throw new Error(`gridOptions.ts has no array literal named ${name}`);
    return literal.elements.flatMap((el) => {
      if (ts.isStringLiteral(el)) return [el.text];
      if (ts.isSpreadElement(el) && ts.isIdentifier(el.expression)) return keysOf(el.expression.text);
      throw new Error(`${name}: cannot read element ${el.getText()}`);
    });
  };
  const allKeys = propertyNames(exportedType("GridOptions"));
  const updatable = new Set(keysOf("UPDATABLE_OPTION_KEYS").filter((k) => allKeys.includes(k)));
  const modelState = new Set(keysOf("MODEL_STATE_OPTION_KEYS"));
  const creationOnly = new Set(allKeys.filter((k) => !updatable.has(k) && !modelState.has(k)));

  const text = readPage("api/grid-options.mdx");
  const sectionText = (heading) => {
    const start = text.indexOf(`\n${heading}\n`);
    if (start < 0) return null;
    const rest = text.slice(start + heading.length + 2);
    const end = rest.search(/\n#{2,3} /);
    return end < 0 ? rest : rest.slice(0, end);
  };
  const listed = (body) => new Set([...body.matchAll(/`([A-Za-z]+)`/g)].map((m) => m[1]).filter((k) => allKeys.includes(k)));
  const compare = (heading, expected, exempt = () => false) => {
    const body = sectionText(heading);
    if (body == null) {
      problems.push(`grid-options.mdx: no "${heading}" section`);
      return;
    }
    const got = listed(body);
    for (const k of expected) {
      if (!got.has(k) && !exempt(k)) problems.push(`grid-options.mdx: "${heading}" does not list ${k}`);
    }
    for (const k of got) {
      if (!expected.has(k)) problems.push(`grid-options.mdx: "${heading}" lists ${k}, which is not ${heading === "### Updatable" ? "updatable" : "creation-only"}`);
    }
  };
  compare("### Updatable", new Set([...updatable, ...modelState]));
  const creationBody = sectionText("### Creation-only") ?? "";
  const callbacksCovered = creationBody.includes("Every `on*` callback");
  compare("### Creation-only", creationOnly, (k) => callbacksCovered && /^on[A-Z]/.test(k));
}

// Events: one section per event, holding every payload field.
const eventsText = readPage("api/events.mdx");
const sections = new Map();
{
  const headings = [...eventsText.matchAll(/^#{2,3} .*$/gm)];
  headings.forEach((match, i) => {
    const end = i + 1 < headings.length ? headings[i + 1].index : eventsText.length;
    if (!match[0].startsWith("### ")) return;
    const body = eventsText.slice(match.index, end);
    for (const [, name] of match[0].matchAll(/`([A-Za-z]+)`/g)) sections.set(name, body);
  });
}
const eventMap = exportedType("GridEventMap");
for (const eventSymbol of checker.getPropertiesOfType(eventMap)) {
  const event = eventSymbol.name;
  const section = sections.get(event);
  if (!section) {
    problems.push(`events.mdx: event "${event}" has no ### \`${event}\` heading`);
    continue;
  }
  const payload = checker.getTypeOfSymbolAtLocation(eventSymbol, eventSymbol.valueDeclaration);
  for (const field of propertyNames(payload)) {
    if (!names(section, field)) problems.push(`events.mdx: ${event} payload field "${field}" is not documented`);
  }
}

// MDX parses a bare `<word>` in prose or a table as a JSX tag, so "Total <measure>" outside backticks
// fails the Docusaurus build (and nothing else catches it). Flag every lowercase tag outside code
// spans and fenced blocks that is not real HTML.
const HTML_TAGS = new Set(["a", "b", "br", "code", "details", "div", "em", "hr", "i", "img", "kbd", "li", "ol",
  "p", "pre", "span", "strong", "sub", "summary", "sup", "table", "tbody", "td", "th", "thead", "tr", "ul"]);
(function walk(dir) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) { walk(full); continue; }
    if (!entry.name.endsWith(".mdx")) continue;
    const text = fs.readFileSync(full, "utf8")
      .replace(/^(```|~~~)[\s\S]*?^\1.*$/gm, (block) => block.replace(/[^\n]/g, " "));
    text.split("\n").forEach((line, i) => {
      for (const match of line.replace(/`[^`]*`/g, "").matchAll(/<\/?([a-z][\w.-]*)/g)) {
        if (HTML_TAGS.has(match[1])) continue;
        problems.push(`${path.relative(docsRoot, full)}:${i + 1}: bare <${match[1]}> outside backticks parses as a JSX tag and breaks the MDX build — wrap it in backticks`);
      }
    });
  }
})(docsRoot);

if (problems.length > 0) {
  console.error(`check:docs — ${problems.length} undocumented item(s):`);
  for (const p of problems) console.error(`  ${p}`);
  console.error("\nAdd them to the reference page named, or remove them from the public type.");
  process.exit(1);
}
console.log("check:docs — the docs name every public option, field, method, event, payload field, export, theme parameter and icon.");
