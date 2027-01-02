import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import type { Catalog, LibraryEntry, PatternInfo, SourceText } from '../workbench/protocol.ts';
import { PatternDescriber } from './describe.ts';
import {
  bundlePatternFile,
  bundleSdk,
  bundleSeriesData,
  changedPatternSlugs,
  findPatternFile,
  rawImportPlugin,
  registeredFiles,
} from './load-pattern.ts';
import { REPO_ROOT, SOURCE_CONDITION } from './series.ts';

const WORKBENCH = fileURLToPath(new URL('../workbench/', import.meta.url));
const BRAND = path.join(REPO_ROOT, 'brand/dist');
const IMAGES = ['mark.svg', 'favicon.svg', 'favicon-16x16.png', 'favicon-32x32.png', 'social-card.png'];
const SCRIPTS = ['app', 'render-worker', 'theme'] as const;
const STYLES = ['tokens', 'styles'] as const;
const HTML_TAG = '<html lang="en">';

/** A static host knows the type only from the extension, so every address has one of these. */
const TYPES: Readonly<Record<string, string>> = {
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.html': 'text/html',
  '.css': 'text/css',
  '.js': 'text/javascript',
  '.json': 'application/json',
};

export const contentType = (address: string): string => TYPES[path.posix.extname(address)] ?? 'text/plain';

export const messageOf = (error: unknown): string => (error instanceof Error ? error.message : String(error));

export interface LabAnswersOptions {
  /** Patterns to list. Default: those changed against `main`. */
  listSlugs?: () => string[];
  /** Makes the page the published site, which shows this text instead of the state of the server. */
  siteLabel?: string;
}

async function bundleWorkbench(entry: (typeof SCRIPTS)[number]): Promise<string> {
  const result = await build({
    entryPoints: [path.join(WORKBENCH, `${entry}.ts`)],
    bundle: true,
    conditions: [SOURCE_CONDITION],
    format: entry === 'theme' ? 'iife' : 'esm',
    platform: 'browser',
    write: false,
    logLevel: 'silent',
    plugins: [rawImportPlugin],
  });
  return result.outputFiles[0].text;
}

const escapeAttribute = (text: string) => text.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');

/**
 * Everything the page loads, as a pure function of the checkout. The lab server
 * sends these answers and `build-site.ts` writes them to files, so both show the same.
 */
export class LabAnswers {
  private readonly cache = new Map<string, Promise<unknown>>();
  private readonly describer = new PatternDescriber();
  private readonly listSlugs: () => string[];
  private readonly siteLabel: string | undefined;

  constructor({ listSlugs = changedPatternSlugs, siteLabel }: LabAnswersOptions = {}) {
    this.listSlugs = listSlugs;
    this.siteLabel = siteLabel;
  }

  /** The body for an address, or null when there is none. Throws `UnknownPatternError` for an unknown pattern. */
  async answer(pathname: string): Promise<string | Buffer | null> {
    const image = IMAGES.find((file) => pathname === `/img/${file}`);
    if (image) return readFile(path.join(BRAND, image));
    if (pathname === '/' || pathname === '/index.html') return this.page();
    if (pathname === '/api/catalog.json') return JSON.stringify(await this.catalog());
    const [, name, extension] = /^\/([\w-]+)\.(js|css)$/.exec(pathname) ?? [];
    const script = extension === 'js' && SCRIPTS.find((known) => known === name);
    if (script) return this.cached(pathname, () => bundleWorkbench(script));
    if (extension === 'css' && STYLES.some((known) => known === name))
      return readFile(path.join(WORKBENCH, `${name}.css`), 'utf8');
    const sdkFile = /^\/sdk\/([\w-]+\.js)$/.exec(pathname)?.[1];
    if (sdkFile) return (await this.sdk()).get(sdkFile) ?? null;
    const module = /^\/modules\/([a-z0-9-]+)\.js$/.exec(pathname)?.[1];
    if (module) return this.browserModule(module);
    const [, kind, slug] = /^\/api\/(patterns|sources)\/([a-z0-9-]+)\.json$/.exec(pathname) ?? [];
    if (!slug) return null;
    return JSON.stringify(await (kind === 'patterns' ? this.info(slug) : this.sources(slug)));
  }

  /** Every address that the page can ask for, given these patterns. */
  async addresses(slugs: readonly string[]): Promise<string[]> {
    return [
      '/index.html',
      ...IMAGES.map((file) => `/img/${file}`),
      ...STYLES.map((name) => `/${name}.css`),
      ...SCRIPTS.map((name) => `/${name}.js`),
      ...[...(await this.sdk()).keys()].map((file) => `/sdk/${file}`),
      '/api/catalog.json',
      ...slugs.flatMap((slug) => [`/api/patterns/${slug}.json`, `/api/sources/${slug}.json`, `/modules/${slug}.js`]),
    ];
  }

  async info(slug: string): Promise<PatternInfo> {
    return (await this.read(slug)).info;
  }

  async catalog(): Promise<Catalog> {
    const errors: string[] = [];
    const orNone = <T>(none: T) => (error: unknown): T => {
      errors.push(messageOf(error));
      return none;
    };
    const known = await this.library().catch(orNone<Pick<Catalog, 'library' | 'families'>>({ families: [], library: [] }));
    const slugs = await Promise.resolve().then(this.listSlugs).catch(orNone<string[]>([]));
    const patterns = await Promise.all(slugs.map((slug) => this.info(slug).catch(orNone(null))));
    return {
      ...known,
      patterns: patterns.filter((pattern) => pattern !== null),
      ...(errors.length > 0 && { listError: errors.join('\n') }),
    };
  }

  /** Forget everything, because files changed. */
  clear(): void {
    this.cache.clear();
  }

  close(): Promise<void> {
    return this.describer.close();
  }

  private cached<T>(key: string, create: () => Promise<T>): Promise<T> {
    const known = this.cache.get(key) as Promise<T> | undefined;
    if (known) return known;
    const created = create();
    this.cache.set(key, created);
    created.catch(() => {
      if (this.cache.get(key) === created) this.cache.delete(key);
    });
    return created;
  }

  private async page(): Promise<string> {
    const mark = await readFile(path.join(BRAND, 'mark.svg'), 'utf8');
    const html = (await readFile(path.join(WORKBENCH, 'index.html'), 'utf8'))
      .replace('<!-- mark -->', mark.trim());
    if (this.siteLabel === undefined) return html.replace('href="/doc/"', 'href="https://zudo-patterns.zudolab.dev/doc/"');
    if (!html.includes(HTML_TAG)) throw new Error(`index.html has no ${HTML_TAG}`);
    const label = escapeAttribute(this.siteLabel);
    return html.replace(HTML_TAG, () => `${HTML_TAG.slice(0, -1)} data-site="${label}">`);
  }

  private sdk(): Promise<Map<string, string>> {
    return this.cached('sdk', bundleSdk);
  }

  private registered(): Promise<Map<string, string>> {
    return this.cached('registered', async () => registeredFiles());
  }

  /** Every registered pattern, with what the series' generated data files say about it. */
  private library(): Promise<Pick<Catalog, 'library' | 'families'>> {
    return this.cached('library', async () => {
      const data = await bundleSeriesData();
      const { families, entries } = data ? await this.describer.readLibrary(data) : { families: [], entries: [] };
      const known = new Map(entries.map((entry) => [entry.slug, entry]));
      const unknown = (slug: string): LibraryEntry => ({ slug, displayName: slug, family: '', animated: false });
      const slugs = [...(await this.registered()).keys()].sort();
      return { families, library: slugs.map((slug) => known.get(slug) ?? unknown(slug)) };
    });
  }

  /** What a pattern says about itself, and the files it is made of. One bundle gives both. */
  private read(slug: string): Promise<{ info: PatternInfo; files: string[] }> {
    return this.cached(`pattern:${slug}`, async () => {
      const file = findPatternFile(slug);
      const sourcePath = path.relative(REPO_ROOT, file);
      const base = { slug, sourcePath, registered: (await this.registered()).has(slug) };
      let files = [sourcePath];
      try {
        const bundle = await bundlePatternFile(file);
        files = bundle.files;
        return { info: { ...base, ...(await this.describer.describe(slug, bundle.code)) }, files };
      } catch (error) {
        const nothing = { displayName: slug, description: '', paramDefs: [], gpu: false };
        return { info: { ...base, ...nothing, error: messageOf(error) }, files };
      }
    });
  }

  private async sources(slug: string): Promise<SourceText[]> {
    const { files } = await this.read(slug);
    return Promise.all(
      files.map(async (name) => ({ path: name, content: await readFile(path.join(REPO_ROOT, name), 'utf8') })),
    );
  }

  private browserModule(slug: string): Promise<string> {
    return this.cached(
      `module:${slug}`,
      async () => (await bundlePatternFile(findPatternFile(slug), { sharedSdk: true })).code,
    );
  }
}
