import { mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { CORE_PACKAGE, SDK_CORE_MODULES, SDK_PACKAGE, replaceOnce, rewriteFile } from './import-rewrite.mjs';
import { TESTS_IN_SDK } from './import-sdk.mjs';

/** pgen core modules that are part of the patterns package. */
const CORE_MODULES = {
  'pattern-families': 'families',
  'pattern-oversample-compensation': 'oversample',
  'pattern-names': 'names',
};

const CORE_TESTS = [
  'oversample-param-context',
  'pattern-oversample-compensation',
  'static20-v2-pattern-oversample-compensation',
  'static20-v3-pattern-oversample-compensation',
];

/** Tests that stay in pgen, with the reason. */
const TESTS_LEFT_OUT = new Map([
  ['src/patterns/__tests__/migrate-batch4-ogp-render.test.ts', 'tests a composition migration of pgen core'],
  ['src/patterns/__tests__/wave6-unify-confirm.test.ts', 'tests a composition migration of pgen core'],
  ...[...TESTS_IN_SDK].map((file) => [file, 'moved to the SDK with its module']),
]);

const TEXT_FILE = /\.(ts|frag|glsl|txt|md|mjs)$/;

async function listFiles(dir, prefix = '') {
  const files = [];
  for (const entry of await readdir(path.join(dir, prefix), { withFileTypes: true })) {
    const relative = path.posix.join(prefix, entry.name);
    if (entry.isDirectory()) files.push(...(await listFiles(dir, relative)));
    else files.push(relative);
  }
  return files.sort();
}

const exportedNames = (source) =>
  [...source.matchAll(/^export (?:const|function|type|interface) (\w+)/gm)].map((match) => match[1]);

function cut(source, from, to, label) {
  const start = source.indexOf(from);
  const end = source.indexOf(to, start);
  if (start === -1 || end === -1) throw new Error(`${label}: the part to cut was not found:\n${from}`);
  return source.slice(0, start) + source.slice(end);
}

/**
 * Only the uniform part of pgen's compile test. The shaders are compiled in a
 * browser instead, because the `gl` package has no build for Node 26.
 */
function uniformPart(source) {
  const label = 'compile-registry.test.ts';
  let result = cut(source, '/**\n * Registry-driven headless GLSL', "import { describe, it, expect", label);
  result = cut(result, "import { FULLSCREEN_VERTEX_SHADER }", "import { bindUniforms", label);
  result = cut(result, '// ---------------------------------------------------------------------------\n// Headless GL availability', '// ---------------------------------------------------------------------------\n// Collect GPU', label);
  result = cut(result, '  let glContext: WebGL2RenderingContext', "  it('patternRegistry contains", label);
  result = cut(result, "  if (gpuPatterns.length > 0) {\n    describe('headless WebGL2", '  // ---------------------------------------------------------------------------\n  // Select-param', label);
  result = cut(result, '  // Deliberately uses the mock GL context', '  // Scoped to patterns', label);
  result = replaceOnce(result, 'describe, it, expect, beforeAll', 'describe, it, expect', label);
  result = replaceOnce(result, '  assembleShader,\n', '', label);
  result = replaceOnce(result, 'registry-driven GLSL compile test', 'GPU uniforms of the registry', label);
  result = replaceOnce(result, "from '../uniforms.js'", "from './webgl/uniforms.js'", label);
  result = replaceOnce(result, "from './mock-webgl2.js'", "from './webgl/mock-webgl2.js'", label);
  return replaceOnce(result, "from '@takazudo/pattern-gen-generators'", "from '../index.js'", label);
}

/** The bullet lists of the audit document, as data for the center-root guard. */
function centerRootManifest(markdown) {
  const manifest = { 'FIX-GRID': [], 'FIX-CPU-NOISE': [], 'FIX-GPU-TWIN': [] };
  let current = null;
  for (const line of markdown.split(/\r?\n/)) {
    const heading = line.match(/^##\s+(\S.*?)\s*$/);
    if (heading) current = manifest[heading[1]] ?? null;
    const bullet = line.match(/^-\s+([a-z0-9][a-z0-9-]*)\s*$/);
    if (current && bullet) current.push(bullet[1]);
  }
  return `${JSON.stringify(manifest, null, 2)}\n`;
}

export async function importPatterns({ pgen, root }) {
  const generators = path.join(pgen, 'packages/generators');
  const core = path.join(pgen, 'packages/core/src');
  const gpuRuntime = path.join(pgen, 'packages/gpu-runtime/src');
  const target = path.join(root, 'packages/patterns');

  // These folders hold imported files only, so a file removed in pgen goes too.
  for (const dir of ['src/patterns', 'src/__tests__', '__tests__']) {
    await rm(path.join(target, dir), { recursive: true, force: true });
  }

  const symbolModule = new Map();
  for (const [file, name] of Object.entries(CORE_MODULES)) {
    for (const symbol of exportedNames(await readFile(path.join(core, `${file}.ts`), 'utf8'))) {
      symbolModule.set(symbol, `src/${name}.js`);
    }
  }
  const sdkSymbols = new Set();
  for (const file of SDK_CORE_MODULES) {
    for (const symbol of exportedNames(await readFile(path.join(core, `${file}.ts`), 'utf8'))) sdkSymbols.add(symbol);
  }

  const localSymbols = (to) =>
    new Map(
      [...symbolModule].map(([symbol, file]) => {
        const relative = path.posix.relative(path.posix.dirname(to), file);
        return [symbol, relative.startsWith('.') ? relative : `./${relative}`];
      }),
    );

  let count = 0;
  const copy = async (from, to, edit = (source) => source, prepare = (source) => source) => {
    const output = path.join(target, to);
    await mkdir(path.dirname(output), { recursive: true });
    if (!TEXT_FILE.test(from)) {
      await writeFile(output, edit(await readFile(from)));
    } else {
      const source = prepare(await readFile(from, 'utf8'));
      const result = edit(rewriteFile(source, path.basename(from).replace(/\.txt$/, ''), localSymbols(to)));
      for (const [, names] of result.matchAll(new RegExp(`import(?:\\s+type)?\\s*\\{([^}]*)\\}\\s*from\\s*['"]${SDK_PACKAGE}['"]`, 'g'))) {
        for (const entry of names.replace(/\/\/.*$/gm, '').split(',')) {
          const symbol = entry.trim().replace(/^type\s+/, '').split(/\s+as\s+/)[0];
          if (symbol && !sdkSymbols.has(symbol)) throw new Error(`${from}: the SDK does not export ${symbol}`);
        }
      }
      await writeFile(output, result);
    }
    count += 1;
  };

  const files = await listFiles(generators);
  for (const file of files) {
    const isPattern = file.startsWith('src/patterns/');
    const isTest = file.startsWith('__tests__/') || file.startsWith('src/__tests__/');
    if ((!isPattern && !isTest) || TESTS_LEFT_OUT.has(file) || file === 'src/patterns/index.ts') continue;
    await copy(
      path.join(generators, file),
      file,
      path.basename(file) === 'perf-score-history.json'
        ? (data) => String(data).replace(/^ {2}"\$schema": .*\n/m, '')
        : undefined,
    );
  }
  for (const file of ['static-expansion-30.ts', 'kirakira-static-30.ts']) {
    await copy(path.join(generators, 'src', file), `src/${file}`);
  }
  await copy(path.join(generators, 'src/pattern-created-dates.ts'), 'src/dates.ts');

  const coreModulesToPackage = (source) =>
    source.replace(new RegExp(`(['"])\\./(?:${SDK_CORE_MODULES.join('|')})\\.js\\1`, 'g'), `$1${CORE_PACKAGE}$1`);
  for (const file of ['pattern-families', 'pattern-oversample-compensation']) {
    await copy(path.join(core, `${file}.ts`), `src/${CORE_MODULES[file]}.ts`, undefined, coreModulesToPackage);
  }
  for (const name of CORE_TESTS) {
    await copy(path.join(core, '__tests__', `${name}.test.ts`), `src/__tests__/${name}.test.ts`, undefined, (source) =>
      source.replace(/(['"])\.\.\/(?:index|types)\.js\1/g, `$1${CORE_PACKAGE}$1`),
    );
  }

  await copy(
    path.join(gpuRuntime, '__tests__/compile-registry.test.ts'),
    'src/__tests__/gpu-uniforms.test.ts',
    undefined,
    uniformPart,
  );
  for (const file of ['uniforms.ts', '__tests__/mock-webgl2.ts']) {
    await copy(path.join(gpuRuntime, file), `src/__tests__/webgl/${path.basename(file)}`);
  }

  await writeFile(
    path.join(root, 'scripts/pattern-index-data.mjs'),
    rewriteFile(await readFile(path.join(pgen, 'scripts/pattern-index-data.mjs'), 'utf8'), 'pattern-index-data.mjs'),
  );
  await writeFile(
    path.join(root, 'scripts/granularity-center-root.json'),
    centerRootManifest(await readFile(path.join(pgen, 'doc/src/content/docs/internal/granularity-root-audit.md'), 'utf8')),
  );
  return `${count + 2} files`;
}
