import { Console } from 'node:console';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { RENDER_LIMIT_MS, runChecks, type CheckResult } from '../checks.ts';
import { renderMonoSheet } from '../contact-sheet.ts';
import { EXTRA_LIMIT_MS } from '../extra-checks.ts';
import { changedPatternSlugs, loadPattern, type LoadedPattern } from '../load-pattern.ts';
import { REPO_ROOT } from '../series.ts';

const MONO_DIR = path.join(REPO_ROOT, '.pattern-lab/mono');

const HELP = `Usage: pnpm check [<slug>...] [--mono] [--wide] [--small] [--fuzz] [--calm] [--limit <ms>] [--json]

Checks patterns from their source files. They do not have to be registered.
Without a slug it uses the patterns changed since this branch left main.

  --mono        also look for colours from outside the palette, with a grey and a blue
                palette, and write a picture of both to .pattern-lab/mono/<slug>.png
  --wide        also time banners and tall frames, at granularity 1 and 4 (limit: ${EXTRA_LIMIT_MS} ms)
  --small       also look for small pictures that go nearly empty, up to granularity 5
  --fuzz        also try odd sizes and the ends of all sliders (limit: ${EXTRA_LIMIT_MS} ms)
  --calm        also require 40% calm space and a readable title
  --limit <ms>  slowest accepted render at 1200x1200 (default: ${RENDER_LIMIT_MS})
  --json        print the results as JSON`;

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    mono: { type: 'boolean', default: false },
    wide: { type: 'boolean', default: false },
    small: { type: 'boolean', default: false },
    fuzz: { type: 'boolean', default: false },
    calm: { type: 'boolean', default: false },
    limit: { type: 'string', default: String(RENDER_LIMIT_MS) },
    json: { type: 'boolean', default: false },
    help: { type: 'boolean', short: 'h' },
  },
});
if (values.help) {
  console.log(HELP);
  process.exit(0);
}
const renderLimitMs = Number(values.limit);
if (!(renderLimitMs > 0)) throw new Error(`--limit needs a number of milliseconds, got "${values.limit}"`);
const slugs = positionals.length > 0 ? positionals : changedPatternSlugs();
if (slugs.length === 0) {
  console.error(`No changed patterns found.\n\n${HELP}`);
  process.exit(1);
}

// Only the report may go to stdout. A pattern being debugged may print too.
if (values.json) globalThis.console = new Console(process.stderr);

async function writeMonoSheet(slug: string, loaded: LoadedPattern): Promise<void> {
  await mkdir(MONO_DIR, { recursive: true });
  const file = path.join(MONO_DIR, `${slug}.png`);
  await writeFile(file, renderMonoSheet(loaded).toBuffer('image/png'));
  console.log(`\n${file}`);
}

const report: { slug: string; results: CheckResult[] }[] = [];
for (const slug of slugs) {
  let results: CheckResult[];
  try {
    const loaded = await loadPattern(slug);
    const { mono, wide, small, fuzz, calm } = values;
    results = runChecks(loaded, { mono, wide, small, fuzz, calm, renderLimitMs });
    if (mono) await writeMonoSheet(slug, loaded);
  } catch (error) {
    results = [{ id: 'load', status: 'fail', detail: error instanceof Error ? error.message : String(error) }];
  }
  report.push({ slug, results });
  if (values.json) continue;
  console.log(`\n${slug}`);
  for (const { status, id, detail } of results) console.log(`  ${status.toUpperCase()}  ${id}: ${detail}`);
}
const failed = report.filter(({ results }) => results.some(({ status }) => status === 'fail')).map(({ slug }) => slug);
if (values.json) process.stdout.write(`${JSON.stringify(report)}\n`);
else console.log(failed.length > 0 ? `\nFailed: ${failed.join(', ')}` : `\nAll ${slugs.length} passed`);
process.exitCode = failed.length > 0 ? 1 : 0;
