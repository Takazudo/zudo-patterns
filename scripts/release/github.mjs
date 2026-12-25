#!/usr/bin/env node
/**
 * Makes the tag and the GitHub release with both packages.
 *
 *   node scripts/release/github.mjs --version <version> --sha <commit> --files <folder>
 *
 * CHANGES holds a JSON list with the lines for the release notes.
 */
import path from 'node:path';
import { github } from './github-api.mjs';
import { integrityOf, option, releaseOnGithub, report, tarballNames } from './lib.mjs';

const version = option('version');
const files = tarballNames(version).map((name) => path.resolve(option('files'), name));
const notes = [
  ...JSON.parse(process.env.CHANGES || '[]').map((change) => `- ${change}`),
  '',
  '| File | Integrity |',
  '|---|---|',
  ...files.map((file) => `| \`${path.basename(file)}\` | \`${integrityOf(file)}\` |`),
].join('\n');

const result = releaseOnGithub({ version, sha: option('sha'), notes, files, github });
report(`GitHub release v${version}: ${result}`);
