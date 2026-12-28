// zudo-doc emits its collection under /docs, inside the configured base.
// Mount that collection directly at /doc/ alongside the stock assets.
import { execFileSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { copyFile, mkdir, readdir, readFile, rename, rmdir, writeFile } from 'node:fs/promises';

const out = process.argv[2] ?? 'dist';
execFileSync('zfb', ['build', '--outdir', out], { stdio: 'inherit' });
const root = pathToFileURL(out + '/');
// zudo-doc prefixes icon paths with /doc/. Keep standalone builds self-contained.
await mkdir(new URL('img/', root), { recursive: true });
for (const name of ['mark.svg', 'favicon.svg', 'favicon-16x16.png', 'favicon-32x32.png']) {
  await copyFile(new URL('../brand/dist/' + name, import.meta.url), new URL('img/' + name, root));
}
const pages = new URL('docs/', root);
const existing = new Set(await readdir(root));
for (const name of await readdir(pages)) {
  if (existing.has(name)) throw new Error(`Documentation route collides with ${name}`);
  await rename(new URL(name, pages), new URL(name, root));
}
await rmdir(pages);
for (const file of await readdir(root, { recursive: true })) {
  if (!file.endsWith('.html') && file !== 'search-index.json') continue;
  const url = new URL(file, root);
  const body = await readFile(url, 'utf8');
  await writeFile(url, body.replaceAll('/doc/docs/', '/doc/')
    // Keep the viewer on the same origin in PR previews and local builds.
    .replace(/href=(["']?)https:\/\/zudo-patterns\.zudolab\.dev\/\1(?=[\s>])/g, 'href="/"'));
}

// Keep zfb's output manifest consistent with the static files.
const manifest = new URL('__zfb/routes.json', root);
const data = JSON.parse(await readFile(manifest, 'utf8'));
for (const route of data.routes) {
  if (!route.output.startsWith('docs/')) continue;
  route.output = route.output.slice('docs/'.length);
  route.url = route.url.slice('/docs'.length) || '/';
}
await writeFile(manifest, JSON.stringify(data, null, 2) + '\n');
