/** The rules of a release. Everything that touches git, GitHub or npm is passed in, so tests can replace it. */
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { appendFileSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

/** The published packages, in publishing order: the patterns need the SDK. */
export const PACKAGES = [
  { name: '@takazudo/zudo-patterns-sdk', folder: 'packages/sdk' },
  { name: '@takazudo/zudo-patterns', folder: 'packages/patterns' },
];
export const FIRST_VERSION = '0.1.0';
export const REPOSITORY_URL = 'git+https://github.com/Takazudo/zudo-patterns.git';

export const tarballName = (name, version) => `${name.replace('@', '').replace('/', '-')}-${version}.tgz`;
export const tarballNames = (version) => PACKAGES.map(({ name }) => tarballName(name, version));
export const integrityOf = (file) => `sha512-${createHash('sha512').update(readFileSync(file)).digest('base64')}`;

/** Runs a program and returns its output. A failure throws an error with `stderr`. */
export const run = (program, args, options = {}) =>
  execFileSync(program, args, { cwd: root, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'], ...options }).trim();

export function option(name) {
  const index = process.argv.indexOf(`--${name}`);
  return index === -1 ? undefined : process.argv[index + 1];
}

export function report(text) {
  console.log(text);
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${text}\n\n`);
}

const numbers = (version) => version.replace(/^v/, '').split('-')[0].split('.').map(Number);

export function compareVersions(a, b) {
  const [left, right] = [numbers(a), numbers(b)];
  const index = left.findIndex((value, position) => value !== right[position]);
  return index === -1 ? 0 : left[index] - right[index];
}

/** major, minor, patch or null for one commit message. */
export function levelOf(message) {
  const header = message.match(/^(\w+)(?:\([^)]*\))?(!)?: /);
  if (!header) return null;
  if (header[2] || /^BREAKING[ -]CHANGE: /m.test(message)) return 'major';
  if (header[1] === 'feat') return 'minor';
  return ['fix', 'perf', 'revert'].includes(header[1]) ? 'patch' : null;
}

/** The version after `last`, or null when no commit asks for a release. */
export function nextVersion(last, messages) {
  const levels = new Set(messages.map(levelOf));
  const level = ['major', 'minor', 'patch'].find((candidate) => levels.has(candidate));
  if (!level) return null;
  if (!last) return FIRST_VERSION;
  const [major, minor, patch] = numbers(last);
  if (level === 'major') return `${major + 1}.0.0`;
  return level === 'minor' ? `${major}.${minor + 1}.0` : `${major}.${minor}.${patch + 1}`;
}

/**
 * Decides what a run on `head` has to do.
 *
 * - A new version when commits since the last tag ask for one.
 * - Otherwise the last release again, so that a repeated run can finish it.
 * - Nothing when a newer commit was released already.
 *
 * `pack` says if the GitHub release still has to be made.
 *
 * @param {{ head: string, git: (...args: string[]) => string, isReleased: (version: string) => boolean }} context
 */
export function makePlan({ head, git, isReleased }) {
  const isAncestor = (older, newer) => git('merge-base', older, newer) === older;
  const tag = git('tag', '--list', 'v*')
    .split('\n')
    .filter((name) => /^v\d+\.\d+\.\d+$/.test(name))
    .sort(compareVersions)
    .at(-1);
  const tagged = tag && git('rev-parse', `${tag}^{commit}`);

  if (tag && tagged !== head) {
    if (isAncestor(head, tagged)) return { reason: `${tag} already contains this commit` };
    if (!isAncestor(tagged, head)) throw new Error(`${tag} is not part of this branch`);
  }

  const messages = git(
    'log', '--no-merges', '--full-history', '--format=%B%x00',
    tag ? `${tag}..${head}` : head,
    '--', ...PACKAGES.map(({ folder }) => folder),
  )
    .split('\0')
    .map((message) => message.trim())
    .filter(Boolean);
  const version = nextVersion(tag, messages);
  if (version) {
    const changes = messages.filter(levelOf).map((message) => message.split('\n')[0]);
    return { version, sha: head, changes, pack: true, reason: `new version after ${tag ?? 'no release'}` };
  }
  if (!tag) return { reason: 'no commit asks for a release' };
  const last = tag.slice(1);
  return {
    version: last,
    sha: tagged,
    changes: [],
    pack: !isReleased(last),
    reason: `no commit asks for a release after ${tag}, so this run only finishes it`,
  };
}

/**
 * Makes the GitHub release and with it the tag. The release stays a draft until
 * it has both files, so a published release is always complete.
 *
 * @param {{ version: string, sha: string, notes: string, files: string[], github: {
 *   tagCommit: (tag: string) => string | null,
 *   releases: () => Array<{ id: number, tag_name: string, draft: boolean, assets: Array<{ name: string }> }>,
 *   remove: (id: number) => void,
 *   createDraft: (tag: string, sha: string, notes: string, files: string[]) => void,
 *   publish: (tag: string) => void,
 * } }} context
 */
export function releaseOnGithub({ version, sha, notes, files, github }) {
  const tag = `v${version}`;
  const tagged = github.tagCommit(tag);
  if (tagged && tagged !== sha) throw new Error(`${tag} was released from another commit, ${tagged}`);

  const existing = github.releases().filter((release) => release.tag_name === tag);
  const published = existing.find((release) => !release.draft);
  if (published) {
    if (isComplete(published, version)) return 'present';
    throw new Error(`The published release ${tag} has not both files. Delete it on GitHub and run this again.`);
  }
  for (const draft of existing) github.remove(draft.id);
  github.createDraft(tag, sha, notes, files);
  github.publish(tag);
  return 'created';
}

export const isComplete = (release, version) =>
  tarballNames(version).every((name) => release.assets.some((asset) => asset.name === name));

/** What npm says without its list of packed files, which is thousands of lines long. */
export const npmProblem = (stderr) =>
  String(stderr).split('\n').filter((line) => !/^npm notice/.test(line)).join('\n').trim();

/** npm needed 6 minutes to show 0.4.0. 24 pauses of 20 seconds are 8 minutes. */
const LOOKS_FOR_A_LATE_VERSION = 24;

/**
 * Publishes each package that npm does not have yet.
 *
 * @param {{ version: string, packages: Array<{ name: string, file: string, integrity: string }>, npm: {
 *   integrity: (name: string, version: string) => string | null,
 *   latest: (name: string) => string | null,
 *   publish: (file: string, distTag: string) => void,
 *   pause: () => void,
 * } }} context
 */
export function publishToNpm({ version, packages, npm }) {
  const otherContent = (name) => new Error(`${name}@${version} on npm is not the file of the GitHub release`);
  // Look at all of them first, so that a wrong state is found before anything is published.
  const states = packages.map((entry) => {
    const latest = npm.latest(entry.name);
    if (!latest) throw new Error(`${entry.name} is not on npm yet. Follow docs/first-publish.md.`);
    const present = npm.integrity(entry.name, version);
    if (present && present !== entry.integrity) {
      throw otherContent(entry.name);
    }
    return { ...entry, latest, present };
  });
  /** Until npm shows a version that another run has just sent, it refuses it in more than one way. */
  const appearsLate = ({ name, integrity }) => {
    for (let look = 0; look < LOOKS_FOR_A_LATE_VERSION; look++) {
      npm.pause();
      const late = npm.integrity(name, version);
      if (late && late !== integrity) throw otherContent(name);
      if (late) return true;
    }
    return false;
  };
  return states.map(({ name, file, integrity, latest, present }) => {
    if (present) return `${name}@${version} is on npm already`;
    // Finishing an old release must not move "latest" back.
    const distTag = compareVersions(latest, version) > 0 ? 'previous' : 'latest';
    try {
      npm.publish(file, distTag);
    } catch (error) {
      const known = /previously published|EPUBLISHCONFLICT/i.test(String(error));
      if (!known && !appearsLate({ name, integrity })) throw error;
      return `${name}@${version} is on npm already`;
    }
    return `${name}@${version} published as ${distTag}`;
  });
}
