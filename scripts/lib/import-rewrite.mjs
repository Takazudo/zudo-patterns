/**
 * Text rewrites for files that come from a pgen checkout.
 *
 * Every function is pure and gives the same output for the same input, so a
 * second import of the same commit produces no diff.
 */
import ts from 'typescript';

export const SDK_PACKAGE = '@takazudo/zudo-patterns-sdk';
export const CORE_PACKAGE = '@takazudo/pattern-gen-core';

/** pgen core modules that belong to the SDK, by file name without extension. */
export const SDK_CORE_MODULES = [
  'types',
  'frame-types',
  'hash',
  'seeded-random',
  'noise',
  'color-utils',
  'css-color',
  'color-schemes',
  'scheme-id',
  'scheme-resolve',
  'wcag-contrast',
  'array-utils',
  'param-utils',
  'randomize-defaults',
  'param-modulation',
  'modulation-profile',
  'pattern-render-context',
  'animation-timing',
  'pattern-kind',
  'perf-score',
  'pattern-revision',
];

/** pgen shared drawing modules: old file name → [SDK file name, SDK subpath]. */
export const SDK_DRAWING_MODULES = {
  _setup: ['setup', 'setup'],
  _illustration: ['illustration', 'illustration'],
  '_seed-grid': ['seed-grid', 'seed-grid'],
  '_gpu-parity-hash': ['gpu-parity-hash', 'gpu-parity'],
  '_gpu-parity-noise': ['gpu-parity-noise', 'gpu-parity'],
};

const escapeRegExp = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

const drawingNames = Object.keys(SDK_DRAWING_MODULES).map(escapeRegExp).join('|');
const coreNames = SDK_CORE_MODULES.map(escapeRegExp).join('|');

/** Files of the patterns package with a new name, by module specifier. */
const LOCAL_RENAMES = {
  'pattern-search-metadata': 'search-metadata',
  'pattern-loaders.generated': 'loaders',
  'viewport-safety-manifest': 'viewport-safety',
  'pattern-created-dates': 'dates',
  'pattern-oversample-compensation': 'oversample',
  'pattern-families': 'families',
};

/** Repository paths that moved, most specific first. */
const PATH_REWRITES = [
  [
    new RegExp(`packages/generators/src/(${drawingNames})\\.ts`, 'g'),
    (_, name) => `packages/sdk/src/${SDK_DRAWING_MODULES[name][0]}.ts`,
  ],
  [new RegExp(`packages/core/src/(${coreNames})\\.ts`, 'g'), (_, name) => `packages/sdk/src/${name}.ts`],
  [/packages\/generators\/src\/pattern-search-metadata\.ts/g, 'packages/patterns/src/search-metadata.ts'],
  [/packages\/generators\/src\/pattern-loaders\.generated\.ts/g, 'packages/patterns/src/loaders.ts'],
  [/packages\/generators\/src\/viewport-safety-manifest\.ts/g, 'packages/patterns/src/viewport-safety.ts'],
  [/packages\/generators\/src\/pattern-created-dates\.ts/g, 'packages/patterns/src/dates.ts'],
  [/packages\/core\/src\/pattern-oversample-compensation\.ts/g, 'packages/patterns/src/oversample.ts'],
  [/packages\/core\/src\/pattern-families\.ts/g, 'packages/patterns/src/families.ts'],
  [/packages\/core\/src\/pattern-names\.ts/g, 'packages/patterns/src/names.ts'],
  [/packages\/core\/src\/pattern-catalog\.generated\.ts/g, 'packages/patterns/src/catalog.ts'],
  [/packages\/gpu-runtime\/src\/glsl/g, 'packages/sdk/src/glsl'],
  [/packages\/generators\/src/g, 'packages/patterns/src'],
  [/packages\/generators\/__tests__/g, 'packages/patterns/__tests__'],
  [/packages\/generators\b/g, 'packages/patterns'],
  [/doc\/src\/content\/docs\/internal\/(pattern-spec|animated-pattern-contract|animated-glsl-pattern-authoring)\.mdx?/g, 'docs/$1.md'],
  [/doc\/src\/content\/docs\/internal\/param-modulation-architecture\.mdx?/g, 'docs/param-modulation.md'],
  [/doc\/src\/content\/docs\/internal\/pattern-granularity-refactor\.mdx?/g, 'docs/granularity.md'],
  [/doc\/src\/content\/docs\/internal\/granularity-root-audit\.mdx?/g, 'scripts/granularity-center-root.json'],
  [/@takazudo\/pattern-gen-gpu-runtime\/glsl/g, `${SDK_PACKAGE}/glsl`],
  [/\bpnpm (?:run )?(?:pattern-index:generate|gen:(?:pattern-[a-z-]+|viewport-safety))/g, 'pnpm gen'],
  [/\bpnpm (?:run )?check:(?:pattern-[a-z-]+|viewport-safety)/g, 'pnpm check:gen'],
  [/\bpnpm (?:run )?pattern:(lab|sheet|check|new)\b/g, 'pnpm $1'],
  [/\bscripts\/(?:generate-pattern-(?:index|dates|loaders|search-metadata)|gen-viewport-safety-manifest)\.mjs/g, 'scripts/gen.mjs'],
  [/\bscripts\/check-(?:pattern-index|viewport-safety-manifest)\.mjs/g, 'scripts/gen.mjs --check'],
];

export function rewritePaths(source) {
  let result = source;
  for (const [pattern, replacement] of PATH_REWRITES) result = result.replace(pattern, replacement);
  return result;
}

const IMPORT_FROM_CORE = new RegExp(
  `(import|export)(\\s+type)?\\s*\\{([^}]*)\\}\\s*from\\s*(['"])${escapeRegExp(CORE_PACKAGE)}\\4;?`,
  'g',
);

/**
 * Point module specifiers at the SDK. `localSymbols` maps a core export that is
 * now part of the patterns package to a specifier that is valid in this file.
 */
export function rewriteImports(source, localSymbols = new Map()) {
  let result = source.replace(IMPORT_FROM_CORE, (whole, keyword, type = '', names, quote) => {
    const entries = names
      .replace(/\/\/.*$/gm, '')
      .split(',')
      .map((entry) => entry.trim())
      .filter(Boolean);
    const localBySpecifier = new Map();
    const sdkEntries = [];
    for (const entry of entries) {
      const symbol = entry.replace(/^type\s+/, '').split(/\s+as\s+/)[0];
      const specifier = localSymbols.get(symbol);
      if (specifier === undefined) sdkEntries.push(entry);
      else localBySpecifier.set(specifier, [...(localBySpecifier.get(specifier) ?? []), entry]);
    }
    if (localBySpecifier.size === 0) {
      return whole.replace(`${quote}${CORE_PACKAGE}${quote}`, `${quote}${SDK_PACKAGE}${quote}`);
    }
    const statement = (list, specifier) =>
      `${keyword}${type} { ${list.join(', ')} } from ${quote}${specifier}${quote};`;
    return [
      ...(sdkEntries.length > 0 ? [statement(sdkEntries, SDK_PACKAGE)] : []),
      ...[...localBySpecifier].map(([specifier, list]) => statement(list, specifier)),
    ].join('\n');
  });
  result = result.replaceAll(CORE_PACKAGE, SDK_PACKAGE);
  result = result.replace(
    new RegExp(`((['"])(?:\\.{1,2}/)+(?:src/)?)(${Object.keys(LOCAL_RENAMES).map(escapeRegExp).join('|')})\\.js\\2`, 'g'),
    (_, prefix, quote, name) => `${prefix}${LOCAL_RENAMES[name]}.js${quote}`,
  );
  return result.replace(
    new RegExp(`(['"])(?:\\.{1,2}/)+(${drawingNames})\\.js\\1`, 'g'),
    (_, quote, name) => `${quote}${SDK_PACKAGE}/${SDK_DRAWING_MODULES[name][1]}${quote}`,
  );
}

// pgen issue numbers have four digits. A longer or hexadecimal run is a colour.
const ISSUE_NUMBER = /(^|[^\w&#])#(\d{4})(?![\da-fA-F])/g;

export function rewriteIssueNumbersInText(text) {
  return text.replace(ISSUE_NUMBER, '$1pgen#$2');
}

function scriptCommentRanges(source, fileName) {
  const file = ts.createSourceFile(fileName, source, ts.ScriptTarget.Latest, false);
  const ranges = new Map();
  const add = (list) => {
    for (const range of list ?? []) ranges.set(range.pos, range.end);
  };
  const visit = (node) => {
    const children = node.getChildren(file);
    if (children.length > 0) {
      children.forEach(visit);
      return;
    }
    // Template and JSX text can look like a comment, so only trivia is read.
    add(ts.getLeadingCommentRanges(source, node.getFullStart()));
    if (node.kind < ts.SyntaxKind.FirstTemplateToken || node.kind > ts.SyntaxKind.TemplateMiddle) {
      add(ts.getTrailingCommentRanges(source, node.getEnd()));
    }
  };
  visit(file);
  return [...ranges].sort(([a], [b]) => a - b);
}

function shaderCommentRanges(source) {
  return [...source.matchAll(/\/\/[^\n]*|\/\*[\s\S]*?\*\//g)].map((match) => [
    match.index,
    match.index + match[0].length,
  ]);
}

/** `#1234` in a comment → `pgen#1234`. Strings stay as they are. */
export function rewriteIssueNumbers(source, fileName) {
  if (!ISSUE_NUMBER.test(source)) return source;
  ISSUE_NUMBER.lastIndex = 0;
  if (/\.(md|txt)$/.test(fileName)) return rewriteIssueNumbersInText(source);
  const ranges = /\.(frag|glsl)$/.test(fileName)
    ? shaderCommentRanges(source)
    : scriptCommentRanges(source, fileName);
  let result = '';
  let last = 0;
  for (const [start, end] of ranges) {
    result += source.slice(last, start) + rewriteIssueNumbersInText(source.slice(start, end));
    last = end;
  }
  return result + source.slice(last);
}

export function rewriteFile(source, fileName, localSymbols) {
  return rewriteIssueNumbers(rewritePaths(rewriteImports(source, localSymbols)), fileName);
}

/** Replace text that must be there exactly once, or stop the import. */
export function replaceOnce(source, search, replacement, label) {
  const parts = source.split(search);
  if (parts.length !== 2) {
    throw new Error(`${label}: expected the text once, found it ${parts.length - 1} times:\n${search}`);
  }
  return parts.join(replacement);
}
