#!/usr/bin/env node
/**
 * Packs the public packages, installs the tarballs in an empty folder and
 * checks what a consumer gets. Build first: `pnpm build`.
 *
 *   node scripts/pack-check.mjs [--out <folder for the tarballs>]
 */
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const outIndex = process.argv.indexOf('--out');
const out = outIndex === -1 ? path.join(root, '.pack') : path.resolve(process.argv[outIndex + 1]);

const SDK = '@takazudo/zudo-patterns-sdk';
const SOURCE_CONDITION = 'zudo-patterns-source';

/** Subpaths that must never reach pattern code. */
const DATA_ENTRIES = {
  '@takazudo/zudo-patterns': [
    './names',
    './families',
    './catalog',
    './search-metadata',
    './oversample',
    './dates',
    './viewport-safety',
  ],
};

const problems = [];
const expect = (condition, message) => {
  if (!condition) problems.push(message);
};

const listFiles = (dir, prefix = '') =>
  readdirSync(path.join(dir, prefix), { withFileTypes: true }).flatMap((entry) => {
    const relative = path.posix.join(prefix, entry.name);
    return entry.isDirectory() ? listFiles(dir, relative) : [relative];
  });

const withoutComments = (source) =>
  ts.transpileModule(source, {
    compilerOptions: { removeComments: true, target: ts.ScriptTarget.ESNext, module: ts.ModuleKind.ESNext },
  }).outputText;

/** An output file and every local file it imports, static or dynamic. */
function localGraph(file, seen = new Set()) {
  if (seen.has(file)) return seen;
  seen.add(file);
  for (const { fileName } of ts.preProcessFile(readFileSync(file, 'utf8'), true, true).importedFiles) {
    if (fileName.startsWith('.')) localGraph(path.resolve(path.dirname(file), fileName), seen);
  }
  return seen;
}

function checkPackage(name, dir) {
  const manifestText = readFileSync(path.join(dir, 'package.json'), 'utf8');
  const manifest = JSON.parse(manifestText);
  const files = listFiles(dir);

  expect(!manifestText.includes(SOURCE_CONDITION), `${name}: the manifest has the ${SOURCE_CONDITION} condition`);
  expect(!manifestText.includes('"development"'), `${name}: the manifest has a development condition`);
  expect(!manifestText.includes('workspace:'), `${name}: the manifest has a workspace: range`);
  expect(manifest.license === 'MIT' && manifest.type === 'module', `${name}: license or type is wrong`);
  expect('sideEffects' in manifest, `${name}: sideEffects is not set`);
  for (const file of ['README.md', 'LICENSE']) expect(files.includes(file), `${name}: ${file} is missing`);
  for (const file of files) {
    expect(!/\.map$|^src\/|__tests__/.test(file), `${name}: ${file} must not be published`);
    if (!file.endsWith('.js')) continue;
    const source = readFileSync(path.join(dir, file), 'utf8');
    expect(!source.includes('sourceMappingURL'), `${name}: ${file} points at a source map`);
    if (name !== SDK) {
      expect(!source.includes(`${SDK}/render-context`), `${name}: ${file} contains the SDK`);
      expect(!/\bfunction (createRandom|hashString|setupPatternColors)\d*\(/.test(source), `${name}: ${file} contains the SDK`);
    }
  }
  for (const [subpath, conditions] of Object.entries(manifest.exports)) {
    for (const target of Object.values(conditions)) {
      expect(files.includes(target.replace(/^\.\//, '')), `${name}: ${subpath} points at ${target}, which is not packed`);
    }
  }
  for (const subpath of DATA_ENTRIES[name] ?? []) {
    const entry = path.join(dir, manifest.exports[subpath].default);
    for (const file of localGraph(entry)) {
      expect(
        !withoutComments(readFileSync(file, 'utf8')).includes('generate('),
        `${name}: ${subpath} reaches pattern code in ${path.relative(dir, file)}`,
      );
    }
  }
  return Object.keys(manifest.exports).map((subpath) => path.posix.join(name, subpath));
}

const packages = readdirSync(path.join(root, 'packages'))
  .map((folder) => path.join(root, 'packages', folder))
  .filter((dir) => existsSync(path.join(dir, 'package.json')))
  .map((dir) => ({ dir, manifest: JSON.parse(readFileSync(path.join(dir, 'package.json'), 'utf8')) }))
  .filter(({ manifest }) => !manifest.private);

const versions = new Set(packages.map(({ manifest }) => manifest.version));
expect(versions.size === 1, `The packages do not share one version: ${[...versions].join(', ')}`);

if (outIndex === -1) rmSync(out, { recursive: true, force: true });
mkdirSync(out, { recursive: true });
const tarballs = {};
for (const { dir, manifest } of packages) {
  expect(existsSync(path.join(dir, 'dist')), `${manifest.name}: dist is missing, run pnpm build`);
  execFileSync('pnpm', ['pack', '--pack-destination', out], { cwd: dir, stdio: ['ignore', 'ignore', 'inherit'] });
  const file = path.join(out, `${manifest.name.replace('@', '').replace('/', '-')}-${manifest.version}.tgz`);
  tarballs[manifest.name] = file;
  console.log(`${path.basename(file)}  ${(statSync(file).size / 1024).toFixed(0)} KB`);
}

const consumer = mkdtempSync(path.join(tmpdir(), 'zudo-patterns-pack-'));
try {
  writeFileSync(
    path.join(consumer, 'package.json'),
    JSON.stringify({
      name: 'consumer',
      private: true,
      type: 'module',
      dependencies: Object.fromEntries(Object.entries(tarballs).map(([name, file]) => [name, `file:${file}`])),
    }),
  );
  execFileSync('npm', ['install', '--ignore-scripts', '--no-audit', '--no-fund', '--loglevel=error'], {
    cwd: consumer,
    stdio: 'inherit',
  });

  const specifiers = packages.flatMap(({ manifest }) =>
    checkPackage(manifest.name, path.join(consumer, 'node_modules', manifest.name)),
  );

  writeFileSync(
    path.join(consumer, 'import-all.mjs'),
    `for (const specifier of ${JSON.stringify(specifiers)}) {
  const module = await import(specifier);
  if (Object.keys(module).length === 0) throw new Error(specifier + ' exports nothing');
}
`,
  );
  execFileSync(process.execPath, ['import-all.mjs'], { cwd: consumer, stdio: 'inherit' });

  if (tarballs['@takazudo/zudo-patterns']) {
    writeFileSync(
      path.join(consumer, 'render.mjs'),
      `import { patternsByName } from '@takazudo/zudo-patterns';
import { PATTERN_LOADERS } from '@takazudo/zudo-patterns/loaders';
import { COLOR_SCHEMES, createRandom, hashString } from '${SDK}';
import canvasModule from ${JSON.stringify(createRequire(path.join(root, 'package.json')).resolve('canvas'))};

const render = (pattern) => {
  const canvas = canvasModule.createCanvas(160, 90);
  pattern.generate(canvas.getContext('2d'), {
    width: 160,
    height: 90,
    rand: createRandom(hashString('pack-check')),
    colorScheme: COLOR_SCHEMES[0],
  });
  return Buffer.from(canvas.getContext('2d').getImageData(0, 0, 160, 90).data);
};
const eager = render(patternsByName.get('truchet'));
const lazy = render(await PATTERN_LOADERS.truchet());
if (new Set(new Uint32Array(eager.buffer, eager.byteOffset, eager.length / 4)).size < 2) throw new Error('The picture is blank');
if (!eager.equals(lazy)) throw new Error('The lazy pattern draws another picture');
`,
    );
    execFileSync(process.execPath, ['render.mjs'], { cwd: consumer, stdio: 'inherit' });
  }

  writeFileSync(
    path.join(consumer, 'types.ts'),
    specifiers.map((specifier, index) => `import * as m${index} from '${specifier}';\nvoid m${index};\n`).join(''),
  );
  const tsc = createRequire(path.join(root, 'package.json')).resolve('typescript/bin/tsc');
  for (const [module, moduleResolution] of [['ESNext', 'Bundler'], ['NodeNext', 'NodeNext']]) {
    writeFileSync(
      path.join(consumer, 'tsconfig.json'),
      JSON.stringify({
        compilerOptions: {
          module, moduleResolution, target: 'ES2022', lib: ['ES2022', 'DOM'], types: [], strict: true, noEmit: true,
        },
        files: ['types.ts'],
      }),
    );
    try {
      execFileSync(process.execPath, [tsc, '-p', '.'], { cwd: consumer, stdio: 'inherit' });
    } catch {
      problems.push(`The type declarations fail with moduleResolution ${moduleResolution}`);
    }
  }
} finally {
  rmSync(consumer, { recursive: true, force: true });
}

if (problems.length > 0) {
  console.error(`\npack:check failed:\n${problems.map((problem) => `  ${problem}`).join('\n')}`);
  process.exit(1);
}
console.log(`pack:check passed for ${packages.length} package(s).`);
