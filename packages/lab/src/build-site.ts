import { existsSync } from 'node:fs';
import { lstat, mkdir, mkdtemp, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises';
import { availableParallelism } from 'node:os';
import path from 'node:path';
import { LabAnswers, messageOf, type LabAnswersOptions } from './answers.ts';

/** Cloudflare takes 20,000 files on the free plan and 25 MiB a file. */
export const SITE_LIMITS = { files: 18_000, bytes: 25 * 1024 * 1024 };
const MAX_NAMED_ERRORS = 20;

export interface BuildSiteOptions extends Pick<LabAnswersOptions, 'listSlugs'> {
  outDir: string;
  docsDir: string;
  /** What the page shows where the lab shows the state of its server. */
  label: string;
  limits?: typeof SITE_LIMITS;
}

export interface SiteSummary {
  files: number;
  bytes: number;
  patterns: number;
  changed: number;
}

/** Only an older site may be replaced. A mistyped folder must not lose its files. */
async function assertReplaceable(outDir: string): Promise<void> {
  if (!existsSync(outDir) || (await readdir(outDir)).length === 0) return;
  const page = await readFile(path.join(outDir, 'index.html'), 'utf8').catch(() => '');
  if (!/<html [^>]*data-site=/.test(page)) throw new Error(`${outDir} is not empty and holds no older site`);
}

async function eachAtOnce<T>(items: readonly T[], work: (item: T) => Promise<void>): Promise<void> {
  const rest = items.values();
  const worker = async () => {
    for (const item of rest) await work(item);
  };
  await Promise.all(Array.from({ length: availableParallelism() * 2 }, worker));
}

/** Reject ambiguous URL paths before joining them to the draft directory. */
export function checkAddresses(addresses: string[]): void {
  const files = new Set<string>();
  for (const address of addresses) {
    if (!/^\/[\w.-]+(?:\/[\w.-]+)*$/.test(address) || address.split('/').some((part) => part === '.' || part === '..'))
      throw new Error(`Unsafe site address: ${address}`);
    if (files.has(address)) throw new Error(`Duplicate site address: ${address}`);
    files.add(address);
  }
}

async function documentation(dir: string): Promise<string[]> {
  if (!(await lstat(dir)).isDirectory()) throw new Error('Expected a documentation directory');
  const files: string[] = [];
  for (const entry of await readdir(dir, { recursive: true, withFileTypes: true })) {
    if (entry.isDirectory()) continue;
    if (!entry.isFile()) throw new Error(`Unexpected documentation entry: ${entry.name}`);
    const file = path.relative(dir, path.join(entry.parentPath, entry.name));
    files.push('/doc/' + file.split(path.sep).join('/'));
  }
  if (!files.includes('/doc/index.html')) throw new Error('Missing /doc/index.html');
  return files;
}

/** Writes the viewer as files for a static host. Writes nothing when a single pattern is broken. */
export async function buildSite({ outDir, docsDir, label, listSlugs, limits = SITE_LIMITS }: BuildSiteOptions): Promise<SiteSummary> {
  await assertReplaceable(outDir);
  await mkdir(path.dirname(outDir), { recursive: true });
  const answers = new LabAnswers({ listSlugs, siteLabel: label });
  const draft = await mkdtemp(`${outDir}-`);
  try {
    const { library, patterns: changed, listError } = await answers.catalog();
    if (listError) throw new Error(`The catalogue has an error: ${listError}`);
    const slugs = [...new Set([...library, ...changed].map(({ slug }) => slug))];
    if (slugs.length === 0) throw new Error('The series has no registered pattern');
    const viewer = await answers.addresses(slugs);
    const docs = await documentation(docsDir);
    const addresses = [...viewer, ...docs];
    checkAddresses(addresses);
    const docFiles = new Set(docs);
    if (addresses.length > limits.files)
      throw new Error(`The site has ${addresses.length} files, the limit is ${limits.files}`);

    const errors: string[] = [];
    let bytes = 0;
    await eachAtOnce(slugs, async (slug) => {
      const { error } = await answers.info(slug);
      if (error) errors.push(`${slug}: ${error}`);
    });
    await eachAtOnce(errors.length > 0 ? [] : addresses, async (address) => {
      try {
        const body = docFiles.has(address)
          ? await readFile(path.join(docsDir, address.slice('/doc/'.length)))
          : await answers.answer(address);
        if (body === null) throw new Error('no answer');
        const size = Buffer.byteLength(body);
        if (size > limits.bytes) throw new Error(`${size} bytes, the limit is ${limits.bytes}`);
        bytes += size;
        const file = path.join(draft, address);
        await mkdir(path.dirname(file), { recursive: true });
        await writeFile(file, body, { flag: 'wx' });
      } catch (error) {
        errors.push(`${address}: ${messageOf(error)}`);
      }
    });
    if (errors.length > 0) {
      const more = errors.length > MAX_NAMED_ERRORS ? [`and ${errors.length - MAX_NAMED_ERRORS} more`] : [];
      throw new Error(['The site is not complete:', ...errors.slice(0, MAX_NAMED_ERRORS), ...more].join('\n'));
    }
    const previous = draft + '-previous';
    const replacing = existsSync(outDir);
    if (replacing) await rename(outDir, previous);
    try {
      await rename(draft, outDir);
    } catch (error) {
      if (replacing) await rename(previous, outDir);
      throw error;
    }
    if (replacing) await rm(previous, { recursive: true, force: true });
    return { files: addresses.length, bytes, patterns: slugs.length, changed: changed.length };
  } finally {
    await rm(draft, { recursive: true, force: true });
    await answers.close();
  }
}
