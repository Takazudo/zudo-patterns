# Releasing

Nobody releases by hand. Every push to `main` starts `.github/workflows/release.yml`:

1. CI runs on the commit. When it is red, nothing else happens.
2. The version is worked out from the last tag and the commits since then.
3. Both packages are built and packed once with that version, and tested as a consumer installs them.
4. The tag and a GitHub release with both files are made.
5. The same files go to npm. The repository variable `NPM_PUBLISH_ENABLED` is `true` for that, any other value stops publishing. npm knows the workflow through Trusted Publishing, so there is no token.

Both packages always have the same version. `package.json` in the repository keeps a placeholder, and nothing is committed back.

## What a commit does

Only commits that change `packages/sdk` or `packages/patterns` count.

| Commit | Release |
|---|---|
| `feat: …` | minor, 0.3.1 becomes 0.4.0 |
| `fix: …`, `perf: …`, `revert: …` | patch, 0.3.1 becomes 0.3.2 |
| `feat!: …` or a line `BREAKING CHANGE: …` in the text | major, 0.3.1 becomes 1.0.0 |
| `docs`, `ci`, `test`, `chore`, `refactor`, `build` | none |

A pattern that looks different for the same seed is a `feat`. An export that is renamed or removed, or a pattern that is removed, is a breaking change. The commit that removes a pattern names its slug, as in ``feat!: remove `old-slug` ``, otherwise `pnpm guards` fails.

A change that comes from elsewhere, such as a newer dependency in the lockfile, does not release by itself. It goes out with the next `feat` or `fix`.

## Look before you merge

```bash
git fetch --tags && node scripts/release/check.mjs
```

This needs a signed-in `gh` and says what the current commit would release. On GitHub, *Actions → Release → Run workflow* with *dry run* on also builds and packs.

## When a release stops halfway

Repeat it. Every step looks first at what is there and does only the rest.

- Run the failed jobs again, or
- *Actions → Release → Run workflow* on `main` with *dry run* off. When no new version is due, it finishes the last one.

| Message | Meaning |
|---|---|
| `… was released from another commit` | An older run was repeated after a newer one had released. Nothing to do |
| `… has not both files` | Someone changed a published release. Delete the release on GitHub, not the tag, and run again |
| `… is not the file of the GitHub release` | npm has this version with other content. Never replace it. Merge a `fix` for a new version |
| `… is not on npm yet` | A new package needs [first-publish.md](first-publish.md) once |

Just after a release, `npm view` can show the old version for some minutes. That is no failure when the npm job is green. The run of the next merge can meet the same delay: when npm refuses a version, the job waits up to 8 minutes for it to appear, and only then fails.

A version on npm cannot be replaced. A bad release is repaired with a new one.

## Two merges close together

One release runs at a time. When more wait, GitHub keeps only the newest and marks the others as cancelled. The newest contains their commits, so nothing is lost.

## Why the workflow is built like this

- The release is not started by `workflow_run`. Such a run carries the newest commit of `main` in its identity, not the one that was tested, and the npm provenance would name the wrong commit. `release.yml` calls `ci.yml` as a reusable workflow, so the tested, the packed and the signed commit are one.
- npm checks the name of the workflow file that was started, and the environment. The publish job therefore stays in `release.yml`, in the environment `npm-publish`.
- Only the job that makes the GitHub release may write to the repository, and only the npm job gets an identity token. Neither of them installs dependencies.
- npm gets the files from the GitHub release, so a later run sends the same bytes.
