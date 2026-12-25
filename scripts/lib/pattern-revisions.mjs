/**
 * Per-pattern revision ids (pgen#6618).
 *
 * A pattern's revision is `<engine>.<hash>`. `engine` is the hand-bumped
 * PATTERN_ENGINE_REVISION in packages/sdk/src/pattern-revision.ts. `hash` covers
 * the file that defines the pattern and every file it reaches: relative imports,
 * `?raw` shaders, and the drawing subpaths of the SDK (`./setup`,
 * `./illustration` and so on). The main entry of the SDK is not followed,
 * because the engine revision stands for it. Any edit in that closure changes
 * the revision, also a refactor that draws the same picture.
 */
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import path from 'node:path';

const SDK = '@takazudo/zudo-patterns-sdk';

const SPECIFIER_PATTERNS = [
  /\bfrom\s+'([^']+)'/g,
  /\bimport\s+'([^']+)'/g,
  /\bimport\(\s*'([^']+)'\s*\)/g,
];

/** Specifiers a source file imports (static, side-effect and dynamic). */
export function importSpecifiers(source) {
  const found = new Set();
  for (const pattern of SPECIFIER_PATTERNS) {
    for (const match of source.matchAll(pattern)) found.add(match[1]);
  }
  return [...found];
}

async function resolveRelative(fromFile, specifier) {
  const target = path.resolve(path.dirname(fromFile), specifier.replace(/\?raw$/, ''));
  const candidates = /\.js$/.test(target)
    ? [target.replace(/\.js$/, '.ts'), target]
    : [target, `${target}.ts`, path.join(target, 'index.ts')];
  for (const candidate of candidates) {
    try {
      await readFile(candidate);
      return candidate;
    } catch { /* try the next spelling */ }
  }
  throw new Error(`pattern-revisions: cannot resolve '${specifier}' from ${fromFile}`);
}

/** Builds a memoised `closureHash(file)` for the files of a workspace. */
export async function createClosureHasher(root) {
  const sdkDir = path.join(root, 'packages/sdk');
  const { exports } = JSON.parse(await readFile(path.join(sdkDir, 'package.json'), 'utf8'));
  const sdkIndex = path.join(sdkDir, exports['.']['zudo-patterns-source']);
  const sources = new Map();
  const edges = new Map();
  const hashes = new Map();

  async function resolve(file, specifier) {
    if (specifier.startsWith('.')) return resolveRelative(file, specifier);
    if (!specifier.startsWith(`${SDK}/`)) return null;
    const entry = exports[`.${specifier.slice(SDK.length)}`];
    if (!entry) throw new Error(`pattern-revisions: the SDK has no subpath '${specifier}' (${file})`);
    return path.join(sdkDir, entry['zudo-patterns-source']);
  }

  async function load(file) {
    if (sources.has(file)) return;
    const source = await readFile(file, 'utf8');
    sources.set(file, source);
    const next = [];
    for (const specifier of importSpecifiers(source)) {
      const resolved = await resolve(file, specifier);
      if (resolved !== null && resolved !== sdkIndex) next.push(resolved);
    }
    edges.set(file, next);
    for (const child of next) await load(child);
  }

  return async function closureHash(file) {
    if (hashes.has(file)) return hashes.get(file);
    await load(file);
    const closure = new Set();
    const stack = [file];
    while (stack.length > 0) {
      const current = stack.pop();
      if (closure.has(current)) continue;
      closure.add(current);
      stack.push(...(edges.get(current) ?? []));
    }
    const hash = createHash('sha256');
    for (const member of [...closure].sort()) {
      hash.update(path.relative(root, member).split(path.sep).join('/'));
      hash.update('\0');
      hash.update(sources.get(member));
      hash.update('\0');
    }
    const digest = hash.digest('hex').slice(0, 10);
    hashes.set(file, digest);
    return digest;
  };
}

/** Reads PATTERN_ENGINE_REVISION from packages/sdk/src/pattern-revision.ts. */
export async function readEngineRevision(root) {
  const source = await readFile(path.join(root, 'packages/sdk/src/pattern-revision.ts'), 'utf8');
  const match = source.match(/export const PATTERN_ENGINE_REVISION = (\d+);/);
  if (!match) throw new Error('pattern-revisions: PATTERN_ENGINE_REVISION not found');
  return Number(match[1]);
}
