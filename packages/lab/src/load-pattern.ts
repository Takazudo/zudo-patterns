import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { build, transform, type Plugin } from 'esbuild';
import type {
  PatternGenerator,
  createRandom,
  getEffectiveParams,
  getStaticParamKeys,
  hashString,
} from '@takazudo/zudo-patterns-sdk';
import { pickPattern } from './pick-pattern.ts';
import { REPO_ROOT, SERIES, SOURCE_CONDITION, seriesEntry } from './series.ts';

const SDK = '@takazudo/zudo-patterns-sdk';
/** SDK files that hold drawing code. They belong to a pattern's source as much as its own file. */
const DRAWING_FILES = /^packages\/sdk\/src\/(setup|illustration|seed-grid|gpu-parity[a-z-]*)\.ts$/;

/** The parts of the SDK that the lab needs around `generate()`. */
export interface CoreRuntime {
  createRandom: typeof createRandom;
  getEffectiveParams: typeof getEffectiveParams;
  getStaticParamKeys: typeof getStaticParamKeys;
  hashString: typeof hashString;
}

export interface SourceFile {
  /** Path relative to the repository root. */
  path: string;
  /** JavaScript with types and comments removed. */
  code: string;
}

export interface LoadedPattern {
  slug: string;
  pattern: PatternGenerator;
  core: CoreRuntime;
  /** The pattern's file and every drawing file it imports. */
  sources: SourceFile[];
}

/** GLSL twins are imported with Vite's `?raw` suffix. */
export const rawImportPlugin: Plugin = {
  name: 'raw-import',
  setup(builder) {
    builder.onResolve({ filter: /\?raw$/ }, (args) => ({
      path: path.resolve(args.resolveDir, args.path.replace(/\?raw$/, '')),
      namespace: 'raw',
    }));
    builder.onLoad({ filter: /.*/, namespace: 'raw' }, async (args) => ({
      contents: await readFile(args.path, 'utf8'),
      loader: 'text',
    }));
  },
};

/** Slug to source file for registered patterns. A few files are not named after their pattern. */
export function registeredFiles(): Map<string, string> {
  const file = seriesEntry('./loaders');
  if (!file) return new Map();
  return new Map(
    [...readFileSync(file, 'utf8').matchAll(/^\s*["']([^"']+)["']: \(\) => import\(["'](.+?)\.js["']\)/gm)].map(
      ([, slug, module]) => [slug, path.join(path.dirname(file), `${module}.ts`)],
    ),
  );
}

export class UnknownPatternError extends Error {}

/** Find a pattern's source file. It does not have to be registered. */
export function findPatternFile(slug: string): string {
  if (!/^[a-z][a-z0-9]*(-[a-z0-9]+)*$/.test(slug)) throw new UnknownPatternError(`Not a pattern slug: "${slug}"`);
  const own = path.join(REPO_ROOT, SERIES.patterns, `${slug}.ts`);
  if (existsSync(own)) return own;
  const registered = registeredFiles().get(slug);
  if (registered) return registered;
  throw new UnknownPatternError(`No pattern file for "${slug}". Expected ${path.relative(REPO_ROOT, own)}`);
}

export interface PatternBundle {
  /** One ES module: `patternModule` (the file's exports) and the `CoreRuntime` functions. */
  code: string;
  /** The pattern's file first, then every drawing file it imports, relative to the repository root. */
  files: string[];
}

/** Leaves the SDK out of a bundle and imports it from the workbench server instead. */
const sharedSdkPlugin: Plugin = {
  name: 'shared-sdk',
  setup(builder) {
    builder.onResolve({ filter: new RegExp(`^${SDK}(/|$)`) }, (args) => ({
      path: `/sdk/${args.path.slice(SDK.length + 1) || 'index'}.js`,
      external: true,
    }));
  },
};

export interface BundleOptions {
  /** Import the SDK from `/sdk/`, so a page that opens thousands of patterns loads it once. */
  sharedSdk?: boolean;
}

/** Bundle one pattern file against the SDK source. Needs no package build. */
export async function bundlePatternFile(file: string, { sharedSdk = false }: BundleOptions = {}): Promise<PatternBundle> {
  const result = await build({
    stdin: {
      contents: [
        `export * as patternModule from ${JSON.stringify(file)};`,
        `export { createRandom, getEffectiveParams, getStaticParamKeys, hashString } from '${SDK}';`,
      ].join('\n'),
      resolveDir: path.join(REPO_ROOT, 'packages/lab'),
      loader: 'ts',
    },
    absWorkingDir: REPO_ROOT,
    bundle: true,
    conditions: [SOURCE_CONDITION],
    format: 'esm',
    platform: 'browser',
    write: false,
    metafile: true,
    logLevel: 'silent',
    plugins: [rawImportPlugin, ...(sharedSdk ? [sharedSdkPlugin] : [])],
  });
  const own = path.relative(REPO_ROOT, file);
  const imported = Object.keys(result.metafile.inputs).filter(
    (input) => input !== own && (input.startsWith(`${SERIES.src}/`) || DRAWING_FILES.test(input)),
  );
  return { code: result.outputFiles[0].text, files: [own, ...imported] };
}

/** The SDK as ES modules for the page: file name to code. */
export async function bundleSdk(): Promise<Map<string, string>> {
  const folder = path.join(REPO_ROOT, 'packages/sdk');
  const { exports } = JSON.parse(await readFile(path.join(folder, 'package.json'), 'utf8')) as {
    exports: Record<string, Record<string, string>>;
  };
  const result = await build({
    entryPoints: Object.entries(exports).map(([subpath, targets]) => ({
      in: path.join(folder, targets[SOURCE_CONDITION]),
      out: subpath.slice(2) || 'index',
    })),
    outdir: '/sdk',
    bundle: true,
    splitting: true,
    format: 'esm',
    platform: 'browser',
    write: false,
    logLevel: 'silent',
    plugins: [rawImportPlugin],
  });
  return new Map(result.outputFiles.map((file) => [path.basename(file.path), file.text]));
}

/** The names, families and kinds of the registered patterns as one module, without pattern code. */
export async function bundleSeriesData(): Promise<string | null> {
  const families = seriesEntry('./families');
  const metadata = seriesEntry('./search-metadata');
  if (!families || !metadata) return null;
  const result = await build({
    stdin: {
      contents: [
        `export { PATTERN_FAMILIES } from ${JSON.stringify(families)};`,
        `export { PATTERN_SEARCH_METADATA } from ${JSON.stringify(metadata)};`,
      ].join('\n'),
      resolveDir: REPO_ROOT,
      loader: 'ts',
    },
    bundle: true,
    conditions: [SOURCE_CONDITION],
    format: 'esm',
    write: false,
    logLevel: 'silent',
  });
  return result.outputFiles[0].text;
}

/** Bundle one pattern file and load it into this process. */
export async function loadPatternFile(file: string, slug: string): Promise<LoadedPattern> {
  const { code, files } = await bundlePatternFile(file);
  const outdir = await mkdtemp(path.join(tmpdir(), 'pattern-lab-'));
  try {
    const outfile = path.join(outdir, 'pattern.mjs');
    await writeFile(outfile, code);
    const { patternModule, ...core } = (await import(pathToFileURL(outfile).href)) as CoreRuntime & {
      patternModule: Record<string, unknown>;
    };
    const sources = await Promise.all(
      files.map(async (input) => {
        const source = await readFile(path.resolve(REPO_ROOT, input), 'utf8');
        const { code: stripped } = await transform(source, { loader: 'ts', legalComments: 'none' });
        return { path: input, code: stripped };
      }),
    );
    return { slug, pattern: pickPattern(patternModule, slug), core, sources };
  } finally {
    await rm(outdir, { recursive: true, force: true });
  }
}

export function loadPattern(slug: string): Promise<LoadedPattern> {
  return loadPatternFile(findPatternFile(slug), slug);
}

/** Patterns whose file or shader was added or edited since this branch left `main`, uncommitted ones included. */
export function changedPatternSlugs(base = 'origin/main'): string[] {
  const git = (...args: string[]) =>
    execFileSync('git', args, { cwd: REPO_ROOT, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  const dir = SERIES.patterns;
  const forkPoint = git('merge-base', base, 'HEAD').trim();
  const files = [
    ...git('diff', '--name-only', '--diff-filter=d', forkPoint, '--', dir).split('\n'),
    ...git('ls-files', '--others', '--exclude-standard', '--', dir).split('\n'),
  ];
  const changed = files
    .filter((file) => path.posix.dirname(file) === dir && /^[a-z0-9-]+\.(ts|frag)$/.test(path.posix.basename(file)))
    .filter((file) => path.posix.basename(file) !== 'index.ts')
    // A shader has the name of the pattern file it belongs to.
    .map((file) => path.join(REPO_ROOT, file.replace(/\.frag$/, '.ts')));
  return slugsInFiles([...new Set(changed)].filter((file) => existsSync(file)));
}

/** The registered patterns defined in these files. An unregistered file is named after its pattern. */
export function slugsInFiles(files: readonly string[]): string[] {
  const slugsByFile = Map.groupBy(registeredFiles(), ([, file]) => file);
  return files
    .flatMap((file) => slugsByFile.get(file)?.map(([slug]) => slug) ?? [path.basename(file, '.ts')])
    .sort();
}
