#!/usr/bin/env node
/**
 * Says which release the current commit makes. Changes nothing.
 *
 *   node scripts/release/check.mjs
 */
import { appendFileSync } from 'node:fs';
import { github } from './github-api.mjs';
import { isComplete, makePlan, report, run } from './lib.mjs';

const plan = makePlan({
  head: run('git', ['rev-parse', 'HEAD']),
  git: (...args) => run('git', args),
  isReleased: (version) =>
    github.releases().some((release) => release.tag_name === `v${version}` && !release.draft && isComplete(release, version)),
});

const { version = '', sha = '', changes = [], pack = false, reason } = plan;
report(`${version ? `**v${version}**` : '**No release**'}: ${reason}`);
if (changes.length > 0) report(changes.map((change) => `- ${change}`).join('\n'));
if (version && process.env.NPM_PUBLISH_ENABLED !== 'true') {
  report('npm is skipped, because the repository variable NPM_PUBLISH_ENABLED is not `true`. See docs/first-publish.md.');
}
if (process.env.GITHUB_OUTPUT) {
  const outputs = { version, sha, pack, changes: JSON.stringify(changes) };
  appendFileSync(process.env.GITHUB_OUTPUT, Object.entries(outputs).map(([key, value]) => `${key}=${value}\n`).join(''));
}
