import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { renderContactSheet, renderOverview } from '../contact-sheet.ts';
import { changedPatternSlugs, loadPattern } from '../load-pattern.ts';
import { REPO_ROOT } from '../series.ts';

const HELP = `Usage: pnpm sheet [<slug>...] [--compare <slug>]... [--out <dir>]
       pnpm sheet --overview [<slug>...] [--out <dir>]

Writes <dir>/<slug>.png, one review sheet per pattern. Patterns do not have to be registered.
Without a slug it uses the patterns changed since this branch left main.

  --overview        write one picture instead, <dir>/overview.png, with one row per pattern
  --compare <slug>  also show this existing pattern (repeat for more)
  --out <dir>       output folder (default: .pattern-lab/sheets)`;

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    overview: { type: 'boolean', default: false },
    compare: { type: 'string', multiple: true, default: [] },
    out: { type: 'string', default: path.join(REPO_ROOT, '.pattern-lab/sheets') },
    help: { type: 'boolean', short: 'h' },
  },
});
if (values.help) {
  console.log(HELP);
  process.exit(0);
}
if (values.overview && values.compare.length > 0) throw new Error('--overview has no --compare. List the other patterns as well.');
const slugs = positionals.length > 0 ? positionals : changedPatternSlugs();
if (slugs.length === 0) {
  console.error(`No changed patterns found.\n\n${HELP}`);
  process.exit(1);
}
const out = path.resolve(values.out);
await mkdir(out, { recursive: true });
if (values.overview) {
  const file = path.join(out, 'overview.png');
  await writeFile(file, renderOverview(await Promise.all(slugs.map(loadPattern))).toBuffer('image/png'));
  console.log(file);
} else {
  const neighbours = await Promise.all(values.compare.map(loadPattern));
  for (const slug of slugs) {
    const file = path.join(out, `${slug}.png`);
    await writeFile(file, renderContactSheet(await loadPattern(slug), neighbours).toBuffer('image/png'));
    console.log(file);
  }
}
