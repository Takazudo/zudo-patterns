import './use-fixture-series.ts';
import { mkdir, mkdtemp, stat, symlink, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { Catalog, PatternInfo, SourceText } from '../../workbench/protocol.ts';
import { contentType } from '../answers.ts';
import { SITE_LIMITS, buildSite, checkAddresses, type SiteSummary } from '../build-site.ts';

// Inject filesystem failures deterministically, including when running as root.
vi.mock(import('node:fs/promises'), async (original) => {
  const fs = await original();
  return { ...fs, rename: vi.fn(fs.rename), rm: vi.fn(fs.rm) };
});

const REGISTERED = ['plain-squares', 'sliding-bands', 'tall-bars', 'wide-bars'];
let folder: string;
let site: string;
let docsDir: string;
let summary: SiteSummary;

const build = (options: Partial<Parameters<typeof buildSite>[0]> = {}) =>
  buildSite({ docsDir, outDir: site, label: 'PR 14 · "22ddd3c" <b>', listSlugs: () => ['broken-shader', 'tall-bars'], ...options });
const read = (file: string) => readFile(path.join(site, file), 'utf8');
const readJson = async <T>(file: string) => JSON.parse(await read(file)) as T;

beforeAll(async () => {
  folder = await mkdtemp(path.join(tmpdir(), 'lab-site-'));
  site = path.join(folder, 'site');
  docsDir = await mkdtemp(path.join(tmpdir(), 'lab-doc-'));
  await mkdir(path.join(docsDir, 'spec'));
  await writeFile(path.join(docsDir, 'index.html'), 'Quick start');
  await writeFile(path.join(docsDir, 'spec/index.html'), 'Specification');
  summary = await build();
});
afterAll(async () => {
  for (const dir of [folder, docsDir]) await rm(dir, { recursive: true, force: true });
});

describe('the site as files', () => {
  it('has three files for every registered and every changed pattern', async () => {
    for (const slug of [...REGISTERED, 'broken-shader']) {
      expect(await readJson<PatternInfo>(`api/patterns/${slug}.json`)).toMatchObject({ slug });
      expect((await readJson<SourceText[]>(`api/sources/${slug}.json`))[0].content).toContain('PatternGenerator');
      expect(await read(`modules/${slug}.js`)).toContain('patternModule');
    }
    expect(summary).toMatchObject({ patterns: 5, changed: 2 });
  });
  it('lists all patterns and the changed ones', async () => {
    const { library, patterns, listError } = await readJson<Catalog>('api/catalog.json');
    expect(library.map(({ slug }) => slug)).toEqual(REGISTERED);
    expect(patterns.map(({ slug }) => slug)).toEqual(['broken-shader', 'tall-bars']);
    expect(listError).toBeUndefined();
  });
  it('holds every file that the page and the patterns load', async () => {
    const page = await read('index.html');
    const linked = [...page.matchAll(/(?:src|href)="(\/[^"]+)"/g)].map(([, file]) => file);
    expect(linked).toEqual(expect.arrayContaining(['/app.js', '/styles.css', '/theme.js', '/tokens.css']));
    const module = await read('modules/sliding-bands.js');
    const imported = [...module.matchAll(/from "(\/sdk\/[\w-]+\.js)"/g)].map(([, file]) => file);
    expect(imported.length).toBeGreaterThan(0);
    for (const file of [...linked, ...imported, 'render-worker.js']) expect(await read(file.endsWith('/') ? file + 'index.html' : file), file).not.toBe('');
  });
  it('gives every file an extension that a static host knows', async () => {
    const entries = await readdir(site, { recursive: true, withFileTypes: true });
    const files = entries.filter((entry) => entry.isFile()).map(({ name }) => name);
    expect(files).toHaveLength(summary.files);
    expect(files.filter((name) => contentType(name) === 'text/plain')).toEqual([]);
  });
  it('counts nested documentation and every byte in the combined site', async () => {
    expect(await read('doc/index.html')).toBe('Quick start');
    expect(await read('doc/spec/index.html')).toBe('Specification');
    const entries = await readdir(site, { recursive: true, withFileTypes: true });
    let bytes = 0;
    for (const entry of entries) {
      if (entry.isFile()) bytes += (await stat(path.join(entry.parentPath, entry.name))).size;
    }
    expect(summary.bytes).toBe(bytes);
  });
  it('writes the label on the page as text', async () => {
    expect(await read('index.html')).toContain('<html lang="en" data-site="PR 14 · &quot;22ddd3c&quot; &lt;b>">');
  });
});

describe('a build that must not go out', () => {
  it.each([
    ['a pattern that does not load', { listSlugs: () => ['throws-on-load'] }, /throws-on-load: .*toUpperCase/s],
    ['an error in the catalogue', { listSlugs: () => ['no-such-pattern'] }, /catalogue.*no-such-pattern/],
    ['too many files', { limits: { ...SITE_LIMITS, files: 10 } }, /the limit is 10$/],
    ['a file that is too large', { limits: { ...SITE_LIMITS, bytes: 100_000 } }, /sdk\/chunk-\w+\.js: \d+ bytes, the limit is 100000/],
  ])('fails on %s and leaves the last site alone', async (_name, options, reason) => {
    const before = await read('index.html');
    await expect(build({ label: 'broken', ...options })).rejects.toThrow(reason);
    expect(await read('index.html')).toBe(before);
    expect(await readdir(folder)).toEqual(['site']);
  });
  it('rejects duplicate or unsafe addresses', () => {
    expect(() => checkAddresses(['/doc/index.html', '/doc/index.html'])).toThrow(/Duplicate/);
    for (const file of ['/../escape', '/doc//a', '/doc/./a', '/doc/%2e%2e/a', 'relative', '/doc/a\\b'])
      expect(() => checkAddresses([file])).toThrow(/Unsafe/);
  });
  it('keeps the last site if documentation is missing, unsafe or exceeds either limit', async () => {
    const dir = await mkdtemp(path.join(tmpdir(), 'bad-doc-'));
    const before = await read('index.html');
    try {
      await expect(build({ docsDir: dir })).rejects.toThrow(/Missing/);
      await expect(build({ limits: { ...SITE_LIMITS, files: summary.files - 1 } })).rejects.toThrow(/limit/);
      await writeFile(path.join(dir, 'index.html'), Buffer.alloc(2_000_001));
      await expect(build({ docsDir: dir, limits: { ...SITE_LIMITS, bytes: 2_000_000 } }))
        .rejects.toThrow(/doc\/index.html: 2000001 bytes/);
      await symlink(site, path.join(dir, 'link'));
      await expect(build({ docsDir: dir })).rejects.toThrow(/Unexpected documentation entry/);
      expect(await read('index.html')).toBe(before);
      expect(await read('doc/spec/index.html')).toBe('Specification');
      expect(await readdir(folder)).toEqual(['site']);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
  it('restores the previous site if the draft cannot be published', async () => {
    const before = await read('index.html');
    const fs = await vi.importActual<typeof import('node:fs/promises')>('node:fs/promises');
    vi.mocked(rename).mockImplementationOnce(fs.rename).mockRejectedValueOnce(new Error('publish failed'));
    await expect(build({ label: 'broken' })).rejects.toThrow('publish failed');
    expect(await read('index.html')).toBe(before);
    expect(await read('doc/index.html')).toBe('Quick start');
    expect(await readdir(folder)).toEqual(['site']);
  });
  it('reports cleanup separately after publishing the new viewer and docs', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      await writeFile(path.join(docsDir, 'index.html'), 'Updated guide');
      vi.mocked(rm).mockRejectedValueOnce(new Error('EACCES'));
      await expect(build({ label: 'updated' })).resolves.toMatchObject({ files: summary.files });
      expect(await read('index.html')).toContain('data-site="updated"');
      expect(await read('doc/index.html')).toBe('Updated guide');
      const previous = (await readdir(folder)).find((name) => name.endsWith('-previous'));
      expect(previous).toBeDefined();
      expect(warn).toHaveBeenCalledWith(expect.stringContaining(path.join(folder, previous!)));
      expect(warn).toHaveBeenCalledWith(expect.stringContaining('EACCES'));
    } finally {
      warn.mockRestore();
      await writeFile(path.join(docsDir, 'index.html'), 'Quick start');
      for (const name of await readdir(folder)) {
        if (name.endsWith('-previous')) await rm(path.join(folder, name), { recursive: true });
      }
    }
  });
  it('replaces an older site, but no other folder', async () => {
    await build({ label: 'newer' });
    expect(await read('index.html')).toContain('data-site="newer"');
    const other = await mkdtemp(path.join(tmpdir(), 'not-a-site-'));
    try {
      await writeFile(path.join(other, 'notes.txt'), 'keep me');
      await expect(build({ outDir: other })).rejects.toThrow(/holds no older site/);
      expect(await readdir(other)).toEqual(['notes.txt']);
    } finally {
      await rm(other, { recursive: true, force: true });
    }
  });
});
