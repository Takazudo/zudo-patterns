import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import {
  SDK_CORE_MODULES,
  SDK_DRAWING_MODULES,
  SDK_PACKAGE,
  replaceOnce,
  rewriteFile,
} from './import-rewrite.mjs';

const CORE_TESTS = [
  'animation-timing',
  'color-utils',
  'css-color',
  'get-effective-params',
  'granularity-randomize',
  'modulation-profile',
  'modulation-timesec-parity',
  'noise',
  'param-modulation',
  'param-modulation-routing',
  'param-randomize-invariants',
  'pattern-kind',
  'scheme-resolve',
  'seeded-random',
  'wcag-contrast',
];

const DRAWING_TESTS = [
  'src/__tests__/illustration.test.ts',
  'src/__tests__/setup-pattern-colors-prng-stability-4363.test.ts',
  'src/patterns/__tests__/seed-grid.test.ts',
  'src/patterns/__tests__/gpu-parity-hash.test.ts',
];

/** Tests of pgen's generators package that moved to the SDK with their module. */
export const TESTS_IN_SDK = new Set(DRAWING_TESTS);

/** Inside the SDK the package's own specifiers become relative ones. */
function toRelativeSpecifiers(source, prefix) {
  let result = source.replaceAll(`'${SDK_PACKAGE}'`, `'${prefix}index.js'`);
  for (const [file, subpath] of Object.values(SDK_DRAWING_MODULES)) {
    result = result.replaceAll(`'${SDK_PACKAGE}/${subpath}'`, `'${prefix}${file}.js'`);
  }
  return result;
}

/** `GenerateOptions` describes pgen's command line, so it stays there. */
function dropGenerateOptions(source) {
  const start = source.indexOf('\n/**\n * CLI-level options parsed from command-line arguments.');
  if (start === -1) throw new Error('types.ts: GenerateOptions was not found');
  const end = source.indexOf('\n}\n', start) + 3;
  const removed = source.slice(start, end);
  if (!removed.includes('export interface GenerateOptions {')) {
    throw new Error('types.ts: the CLI options block has a new shape');
  }
  let result = source.slice(0, start) + source.slice(end);
  result = replaceOnce(result, "import type { ContrastBrightness } from './contrast-brightness.js';\n", '', 'types.ts');
  return replaceOnce(result, "import type { HslAdjust } from './hsl-adjust.js';\n", '', 'types.ts');
}

function shareRenderContextKey(source) {
  const label = 'pattern-render-context.ts';
  let result = replaceOnce(
    source,
    "Symbol('patternRenderContext')",
    `Symbol.for(\n  '${SDK_PACKAGE}/render-context',\n)`,
    label,
  );
  result = replaceOnce(
    result,
    ' * The key is intentionally module-private and symbol-backed. Persisted/user\n',
    ' * The key is a registered symbol, so two copies of this package in one bundle\n' +
      ' * read each other\'s context. It is not a string key: persisted/user\n',
    label,
  );
  return replaceOnce(
    result,
    ' * @internal Attach a sanitized renderer context without changing public params.\n' +
      ' * Only core render-boundary helpers call this; it is deliberately not exported\n' +
      ' * from the package entry point.\n',
    ' * @internal Attach a sanitized renderer context without changing public params.\n' +
      ' * Only render-boundary helpers call this. It is exported because the\n' +
      ' * oversample function lives in the patterns package.\n',
    label,
  );
}

const CORE_EDITS = {
  types: dropGenerateOptions,
  'pattern-render-context': shareRenderContextKey,
};

export async function importSdk({ pgen, root }) {
  const target = path.join(root, 'packages/sdk/src');
  const core = path.join(pgen, 'packages/core/src');
  const generators = path.join(pgen, 'packages/generators');
  const glsl = path.join(pgen, 'packages/gpu-runtime/src/glsl');
  let count = 0;

  const copy = async (from, to, edit = (source) => source) => {
    const source = await readFile(from, 'utf8');
    const output = path.join(target, to);
    await mkdir(path.dirname(output), { recursive: true });
    await writeFile(output, edit(rewriteFile(source, path.basename(from))));
    count += 1;
  };

  for (const name of SDK_CORE_MODULES) await copy(path.join(core, `${name}.ts`), `${name}.ts`, CORE_EDITS[name]);
  for (const name of CORE_TESTS) {
    await copy(path.join(core, '__tests__', `${name}.test.ts`), `__tests__/${name}.test.ts`);
  }
  for (const [name, [file]] of Object.entries(SDK_DRAWING_MODULES)) {
    await copy(path.join(generators, 'src', `${name}.ts`), `${file}.ts`, (source) => toRelativeSpecifiers(source, './'));
  }
  for (const test of DRAWING_TESTS) {
    await copy(path.join(generators, test), `__tests__/${path.basename(test)}`, (source) =>
      toRelativeSpecifiers(source, '../'),
    );
  }

  for (const file of ['assemble.ts', 'index.ts', 'glsl-raw.d.ts', 'UNIFORMS.md']) {
    await copy(path.join(glsl, file), `glsl/${file}`);
  }
  for (const file of await readdir(path.join(glsl, 'lib'))) await copy(path.join(glsl, 'lib', file), `glsl/lib/${file}`);
  for (const file of await readdir(path.join(glsl, '__tests__'))) {
    await copy(path.join(glsl, '__tests__', file), `glsl/__tests__/${file}`);
  }
  return `${count} files`;
}
