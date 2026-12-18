#!/usr/bin/env node
// Checks that the API reference pages under apps/docs/docs/api name everything the public types
// declare, so a new option, column field, API method, event or payload field cannot ship
// undocumented:
//
//   - every `GridOptions` key is named in grid-options.mdx
//   - grid-options.mdx's "Updatable" / "Creation-only" lists match UPDATABLE_OPTION_KEYS and the
//     derived creation-only set exactly
//   - every `ColDef` key is named in column-definitions.mdx
//   - every `IGridAPI` member is named in grid-api.mdx
//   - every `GridEventMap` event has a `### \`name\`` heading in events.mdx (one heading may cover
//     two events: "### `a` and `b`"), and every field of its payload is named under that heading
//
// "Named" means written in backticks: `key`, `key(…)`, `key: …`, `key?`, or `api.key(…)`. The
// keys are read from the package's own declarations through the TypeScript compiler, starting at
// packages/grid/src/index.ts, so only exported types are checked.

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const srcIndex = path.join(repoRoot, "packages/grid/src/index.ts");
const docsDir = path.join(repoRoot, "apps/docs/docs/api");

const program = ts.createProgram([srcIndex], {
  strict: true,
  target: ts.ScriptTarget.ES2022,
  module: ts.ModuleKind.ESNext,
  moduleResolution: ts.ModuleResolutionKind.Bundler,
  noEmit: true,
  skipLibCheck: true,
});
const checker = program.getTypeChecker();
const moduleSymbol = checker.getSymbolAtLocation(program.getSourceFile(srcIndex));
const exportsByName = new Map(checker.getExportsOfModule(moduleSymbol).map((s) => [s.name, s]));

function exportedType(name) {
  let symbol = exportsByName.get(name);
  if (!symbol) throw new Error(`${name} is not exported from packages/grid/src/index.ts`);
  if (symbol.flags & ts.SymbolFlags.Alias) symbol = checker.getAliasedSymbol(symbol);
  return checker.getDeclaredTypeOfSymbol(symbol);
}

const propertyNames = (type) => checker.getPropertiesOfType(type).map((p) => p.name);

const escape = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const names = (text, key) => new RegExp("`(?:api\\.)?" + escape(key) + "(?:`|[(:?<\\s])").test(text);

const readPage = (file) => fs.readFileSync(path.join(docsDir, file), "utf8");

const problems = [];

for (const [typeName, file] of [
  ["GridOptions", "grid-options.mdx"],
  ["ColDef", "column-definitions.mdx"],
  ["IGridAPI", "grid-api.mdx"],
]) {
  const text = readPage(file);
  const missing = propertyNames(exportedType(typeName)).filter((key) => !names(text, key));
  for (const key of missing) problems.push(`${file}: ${typeName}.${key} is not documented`);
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

  const text = readPage("grid-options.mdx");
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
const eventsText = readPage("events.mdx");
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

if (problems.length > 0) {
  console.error(`check:docs — ${problems.length} undocumented item(s):`);
  for (const p of problems) console.error(`  ${p}`);
  console.error("\nAdd them to the reference page named, or remove them from the public type.");
  process.exit(1);
}
console.log("check:docs — the API reference pages name every option, column field, API member, event and payload field.");
