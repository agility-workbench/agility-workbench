#!/usr/bin/env node
// Checks that the API reference pages under apps/docs/docs/api name everything the public types
// declare, so a new option, column field, API method, event or payload field cannot ship
// undocumented:
//
//   - every `GridOptions` key is named in grid-options.mdx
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
