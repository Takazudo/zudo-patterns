import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  FIRST_VERSION, PACKAGES, REPOSITORY_URL, compareVersions, levelOf, makePlan, nextVersion, npmProblem, publishToNpm, releaseOnGithub, root, tarballNames,
} from '../lib.mjs';

describe('version choice', () => {
  it.each([
    ['feat: a', 'minor'],
    ['feat(sdk): a', 'minor'],
    ['fix: a', 'patch'],
    ['perf: a', 'patch'],
    ['feat!: a', 'major'],
    ['refactor(sdk)!: a', 'major'],
    ['fix: a\n\nBREAKING CHANGE: b', 'major'],
    ['docs: a', null],
    ['ci: a', null],
    ['chore: feat: a', null],
    ['Merge pull request #1 from a/b', null],
    ['feature: a', null],
  ])('%j is %s', (message, level) => expect(levelOf(message)).toBe(level));

  it.each([
    [undefined, ['feat!: a'], FIRST_VERSION],
    [undefined, ['docs: a'], null],
    ['v0.1.9', ['fix: a', 'feat: b', 'docs: c'], '0.2.0'],
    ['v0.9.9', ['fix: a'], '0.9.10'],
    ['v0.9.9', ['fix: a', 'feat!: b'], '1.0.0'],
    ['v1.2.3', ['docs: a', 'ci: b'], null],
  ])('after %s, %j gives %s', (last, messages, version) => expect(nextVersion(last, messages)).toBe(version));

  it('compares numbers, not text', () => {
    expect(['v0.10.0', 'v0.9.0', 'v0.0.0-stage'].sort(compareVersions)).toEqual(['v0.0.0-stage', 'v0.9.0', 'v0.10.0']);
  });
});

describe('plan', () => {
  let dir: string;
  const git = (...args: string[]) =>
    execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', '-c', 'tag.gpgsign=false', ...args], {
      cwd: dir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'],
    }).trim();
  let count = 0;
  const commit = (message: string, file = `${PACKAGES[0].folder}/a.ts`) => {
    mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
    writeFileSync(path.join(dir, file), String(count++));
    git('add', '-A');
    git('commit', '-qm', message);
    return git('rev-parse', 'HEAD');
  };
  const plan = (head: string, isReleased = (_version: string) => true) => makePlan({ head, git, isReleased });

  beforeEach(() => {
    dir = mkdtempSync(path.join(tmpdir(), 'release-test-'));
    git('init', '-q', '-b', 'main');
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it('starts with the first version', () => {
    const head = commit('feat: a');
    expect(plan(head)).toMatchObject({ version: FIRST_VERSION, sha: head, pack: true, changes: ['feat: a'] });
  });

  it('counts the commits of a merged branch', () => {
    commit('feat: a');
    git('tag', 'v0.1.0');
    git('checkout', '-qb', 'topic');
    commit('feat: from the branch', `${PACKAGES[1].folder}/b.ts`);
    git('checkout', '-q', 'main');
    commit('docs: a', 'README.md');
    git('merge', '-q', '--no-ff', '-m', 'Merge pull request #2 from a/topic', 'topic');
    expect(plan(git('rev-parse', 'HEAD'))).toMatchObject({ version: '0.2.0', changes: ['feat: from the branch'] });
  });

  it('ignores commits outside the published packages', () => {
    commit('feat: a');
    git('tag', 'v0.1.0');
    const head = commit('feat(lab): a', 'packages/lab/a.ts');
    expect(plan(head)).toMatchObject({ version: '0.1.0', pack: false });
  });

  it('a repeated run on a released commit finishes the same version', () => {
    const head = commit('feat: a');
    git('tag', 'v0.1.0');
    expect(plan(head, () => false)).toMatchObject({ version: '0.1.0', sha: head, pack: true });
    expect(plan(head, () => true)).toMatchObject({ version: '0.1.0', sha: head, pack: false });
  });

  it('two merges close together: the newer run releases both, the older one does nothing', () => {
    commit('feat: a');
    git('tag', 'v0.1.0');
    const older = commit('feat: b');
    const newer = commit('fix: c');
    expect(plan(newer)).toMatchObject({ version: '0.2.0', sha: newer, changes: ['fix: c', 'feat: b'] });
    git('tag', 'v0.2.0', newer);
    expect(plan(older)).toEqual({ reason: 'v0.2.0 already contains this commit' });
  });

  it('two merges close together: the older run first', () => {
    commit('feat: a');
    git('tag', 'v0.1.0');
    const older = commit('feat: b');
    const newer = commit('fix: c');
    expect(plan(older)).toMatchObject({ version: '0.2.0', sha: older });
    git('tag', 'v0.2.0', older);
    expect(plan(newer)).toMatchObject({ version: '0.2.1', sha: newer });
  });

  it('refuses a commit that the last release is not part of', () => {
    commit('feat: a');
    git('checkout', '-qb', 'other');
    const other = commit('feat: b');
    git('checkout', '-q', 'main');
    commit('feat: c');
    git('tag', 'v0.2.0');
    expect(() => plan(other)).toThrow('not part of this branch');
  });
});

describe('GitHub release', () => {
  const files = tarballNames('0.1.0');
  const assets = files.map((name) => ({ name }));
  function fakeGithub(releases: Array<{ id: number; tag_name: string; draft: boolean; assets: Array<{ name: string }> }>, tagged: string | null = null) {
    const calls: string[] = [];
    return {
      calls,
      tagCommit: () => tagged,
      releases: () => releases,
      remove: (id: number) => calls.push(`remove ${id}`),
      createDraft: (tag: string, sha: string, _notes: string, attached: string[]) => calls.push(`draft ${tag} ${sha} ${attached.length}`),
      publish: (tag: string) => calls.push(`publish ${tag}`),
    };
  }
  const release = (github: ReturnType<typeof fakeGithub>) =>
    releaseOnGithub({ version: '0.1.0', sha: 'aaa', notes: '', files, github: github as never });

  it('is published only after both files are attached', () => {
    const github = fakeGithub([]);
    expect(release(github)).toBe('created');
    expect(github.calls).toEqual(['draft v0.1.0 aaa 2', 'publish v0.1.0']);
  });
  it('replaces a draft that a broken run left behind', () => {
    const github = fakeGithub([{ id: 7, tag_name: 'v0.1.0', draft: true, assets: assets.slice(1) }]);
    expect(release(github)).toBe('created');
    expect(github.calls).toEqual(['remove 7', 'draft v0.1.0 aaa 2', 'publish v0.1.0']);
  });
  it('changes nothing when the release is there', () => {
    const github = fakeGithub([{ id: 7, tag_name: 'v0.1.0', draft: false, assets }], 'aaa');
    expect(release(github)).toBe('present');
    expect(github.calls).toEqual([]);
  });
  it('refuses a tag on another commit', () => {
    const github = fakeGithub([], 'bbb');
    expect(() => release(github)).toThrow('another commit');
    expect(github.calls).toEqual([]);
  });
});

describe('npm', () => {
  const packages = PACKAGES.map(({ name }) => ({ name, file: `${name}.tgz`, integrity: `sha512-${name}` }));
  function fakeNpm(latest: string | null, present: Record<string, string> = {}, error?: unknown) {
    const published: string[] = [];
    return {
      published,
      pause: () => {},
      latest: () => latest,
      integrity: (name: string) => present[name] ?? null,
      publish: (file: string, distTag: string) => {
        if (error) throw error;
        published.push(`${file} ${distTag}`);
      },
    };
  }
  const publish = (npm: ReturnType<typeof fakeNpm>) => publishToNpm({ version: '0.2.0', packages, npm });

  it('publishes the SDK first', () => {
    const npm = fakeNpm('0.1.0');
    publish(npm);
    expect(npm.published).toEqual(packages.map(({ file }) => `${file} latest`));
  });
  it('a second run publishes only what is missing', () => {
    const npm = fakeNpm('0.2.0', { [packages[0].name]: packages[0].integrity });
    publish(npm);
    expect(npm.published).toEqual([`${packages[1].file} latest`]);
  });
  it('publishes nothing when one package has other content on npm', () => {
    const npm = fakeNpm('0.2.0', { [packages[1].name]: 'sha512-other' });
    expect(() => publish(npm)).toThrow('is not the file of the GitHub release');
    expect(npm.published).toEqual([]);
  });
  it('does not move latest back', () => {
    const npm = fakeNpm('0.3.0');
    publish(npm);
    expect(npm.published.every((call) => call.endsWith(' previous'))).toBe(true);
  });
  it('accepts that npm shows a new version late, but no other error', () => {
    expect(publish(fakeNpm('0.1.0', {}, new Error('You cannot publish over the previously published versions')))[0]).toContain('already');
    expect(() => publish(fakeNpm('0.1.0', {}, new Error('403')))).toThrow('403');
  });
  it.each([
    ['the same file', (name: string) => `sha512-${name}`, null],
    ['another file', () => 'sha512-other', 'is not the file of the GitHub release'],
  ])('waits for a version that another run has just sent: %s', (_what, arrives, problem) => {
    const present: Record<string, string> = {};
    let pauses = 0;
    const npm = { ...fakeNpm('0.1.0', present, new Error('409 Conflict')), pause: () => {
      if (++pauses === 5) for (const { name } of packages) present[name] = arrives(name);
    } };
    if (problem) expect(() => publish(npm)).toThrow(problem);
    else expect(publish(npm).every((line) => line.endsWith('is on npm already'))).toBe(true);
  });
  it('shows what npm says without the list of files', () => {
    expect(npmProblem('npm notice 1kB a.js\nnpm error code E409\nnpm notice\nnpm error 409 Conflict\n')).toBe('npm error code E409\nnpm error 409 Conflict');
  });
  it('explains what to do before the packages exist', () => {
    expect(() => publish(fakeNpm(null))).toThrow('docs/first-publish.md');
  });
});

describe('release.yml', () => {
  const workflow = readFileSync(path.join(root, '.github/workflows/release.yml'), 'utf8');

  /** Evaluates the `if:` of every job, in order, for the given results. */
  function simulate({ event = 'push', ref = 'refs/heads/main', repository = 'Takazudo/zudo-patterns', dry = false, enabled = '', pack = 'true', results = {} as Record<string, string> }) {
    const needs: Record<string, { result: string; outputs: Record<string, string> }> = {};
    const jobs = workflow.slice(workflow.indexOf('\njobs:')).split(/\n(?= {2}[a-z]+:\n)/).slice(1);
    for (const job of jobs) {
      const name = job.match(/^ {2}([a-z]+):/)![1];
      const folded = job.match(/\n {4}if: >-\n((?: {6}.*\n)+)/)?.[1];
      const condition = (folded ?? job.match(/\n {4}if: (.*)/)![1]).trim().replace(/^"|"$/g, '').replace(/\s+/g, ' ');
      const runs = new Function('needs', 'github', 'inputs', 'vars', 'cancelled', `return ${condition}`)(
        needs, { event_name: event, ref, repository }, { dry_run: dry }, { NPM_PUBLISH_ENABLED: enabled }, () => false,
      );
      const result = runs ? (results[name] ?? 'success') : 'skipped';
      needs[name] = { result, outputs: name === 'plan' && result === 'success' ? { version: '0.1.0', pack } : {} };
    }
    return Object.fromEntries(Object.entries(needs).map(([name, { result }]) => [name, result]));
  }

  it('releases a green commit on main, without npm until it is enabled', () => {
    expect(simulate({})).toEqual({ ci: 'success', plan: 'success', pack: 'success', github: 'success', npm: 'skipped' });
    expect(simulate({ enabled: 'true' }).npm).toBe('success');
  });
  it.each(['failure', 'cancelled', 'skipped'])('does nothing when CI is %s', (ci) => {
    const nothing = { plan: 'skipped', pack: 'skipped', github: 'skipped', npm: 'skipped' };
    expect(simulate({ enabled: 'true', results: { ci } })).toMatchObject(nothing);
    expect(simulate({ enabled: 'true', event: 'workflow_dispatch', results: { ci } })).toMatchObject(nothing);
  });
  it('a dry run ends after packing', () => {
    expect(simulate({ enabled: 'true', event: 'workflow_dispatch', dry: true })).toEqual({
      ci: 'skipped', plan: 'success', pack: 'success', github: 'skipped', npm: 'skipped',
    });
  });
  it('does nothing on another branch or in a fork', () => {
    for (const place of [{ ref: 'refs/heads/topic' }, { repository: 'someone/zudo-patterns' }]) {
      expect(new Set(Object.values(simulate({ enabled: 'true', event: 'workflow_dispatch', ...place })))).toEqual(new Set(['skipped']));
    }
  });
  it('sends nothing to npm when packing or the GitHub release failed', () => {
    for (const job of ['pack', 'github']) expect(simulate({ enabled: 'true', results: { [job]: 'failure' } }).npm).toBe('skipped');
  });
  it('finishes npm alone when the GitHub release is there', () => {
    expect(simulate({ enabled: 'true', pack: 'false' })).toMatchObject({ pack: 'skipped', github: 'skipped', npm: 'success' });
  });
  it('never starts from a pull request and gives each right to one job', () => {
    expect(workflow).not.toMatch(/pull_request|workflow_run:/);
    expect(workflow.match(/contents: write/g)).toHaveLength(1);
    expect(workflow.match(/id-token: write/g)).toHaveLength(1);
  });
});

it('every published manifest names this repository exactly', () => {
  for (const { folder } of PACKAGES) {
    const { repository } = JSON.parse(readFileSync(path.join(root, folder, 'package.json'), 'utf8'));
    expect(repository).toEqual({ type: 'git', url: REPOSITORY_URL, directory: folder });
  }
});
