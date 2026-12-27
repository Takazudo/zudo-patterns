import { execFileSync } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { messageOf } from '../answers.ts';
import { buildSite } from '../build-site.ts';
import { REPO_ROOT } from '../series.ts';

const { values } = parseArgs({
  options: { out: { type: 'string' }, label: { type: 'string' }, help: { type: 'boolean', short: 'h' } },
});
if (values.help) {
  console.log(`Usage: pnpm lab:build [--out <dir>] [--label <text>]

Writes the documentation and viewer with all registered patterns as files for a static host.
Default folder: .pattern-lab/site/. The page shows the label, by default the
current commit.`);
  process.exit(0);
}

const outDir = path.resolve(values.out ?? path.join(REPO_ROOT, '.pattern-lab/site'));
const label =
  values.label ?? execFileSync('git', ['rev-parse', '--short=7', 'HEAD'], { cwd: REPO_ROOT, encoding: 'utf8' }).trim();
const started = performance.now();
const docsDir = await mkdtemp(path.join(tmpdir(), 'pattern-doc-'));
try {
  execFileSync('pnpm', ['--dir', 'doc', 'build', docsDir], { cwd: REPO_ROOT, stdio: 'inherit' });
  const { files, bytes, patterns, changed } = await buildSite({ outDir, docsDir, label });
  const seconds = ((performance.now() - started) / 1000).toFixed(0);
  console.log(`${outDir}
${patterns} patterns, ${changed} changed on this branch. ${files} files, ${(bytes / 1024 / 1024).toFixed(0)} MiB, ${seconds} s.`);
} catch (error) {
  console.error(messageOf(error));
  process.exitCode = 1;
} finally {
  await rm(docsDir, { recursive: true, force: true });
}
