#!/usr/bin/env node
/**
 * Publishes the files of a GitHub release to npm. It runs in release.yml, where
 * npm signs in with the identity of the workflow (Trusted Publishing).
 *
 *   node scripts/release/npm.mjs --version <version> --files <folder>
 */
import path from 'node:path';
import { PACKAGES, integrityOf, npmProblem, option, publishToNpm, report, run, tarballName } from './lib.mjs';

const version = option('version');
const packages = PACKAGES.map(({ name }) => {
  const file = path.resolve(option('files'), tarballName(name, version));
  return { name, file, integrity: integrityOf(file) };
});

/** A field from the registry, or null when the package or version does not exist. */
function view(spec, field) {
  try {
    return run('npm', ['view', spec, field, '--prefer-online']) || null;
  } catch (error) {
    if (/E404/.test(error.stderr)) return null;
    throw error;
  }
}

const results = publishToNpm({
  version,
  packages,
  npm: {
    integrity: (name, wanted) => view(`${name}@${wanted}`, 'dist.integrity'),
    latest: (name) => view(name, 'dist-tags.latest'),
    publish: (file, distTag) => {
      try {
        console.log(run('npm', ['publish', file, '--access', 'public', '--provenance', '--tag', distTag]));
      } catch (error) {
        const problem = npmProblem(error.stderr);
        console.error(problem);
        throw new Error(problem);
      }
    },
    pause: () => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 20_000),
  },
});
report(results.map((line) => `- ${line}`).join('\n'));
