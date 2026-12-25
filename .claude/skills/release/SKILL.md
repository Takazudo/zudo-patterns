---
name: release
description: Check, explain or repair a release of the two npm packages. Use for "release", "publish", "which version comes next", or when the Release workflow is red.
---

# Release

A merge to `main` releases by itself. There is no version to write and no tag to push. `docs/releasing.md` explains the workflow and its messages.

**What would be released?** `git fetch --tags origin main && node scripts/release/check.mjs` on the commit in question.

**Force a release?** Merge a `feat` or `fix` that changes `packages/sdk` or `packages/patterns`. Do not make a tag by hand.

**A run is red.**

1. `gh run list --repo Takazudo/zudo-patterns --workflow release.yml --limit 5`, then `gh run view <id> --log-failed`.
2. CI failed: repair it with a normal pull request. Nothing was released.
3. A later job failed: find the message in `docs/releasing.md`, repair the cause and run the failed jobs again. Every step does only what is missing.

**Is it complete?** The GitHub release has two `.tgz` files, and `npm view <package> version` shows the same version for both packages. npm can need some minutes for that.

Ask the owner before you delete a release or a tag, deprecate a version, or change `NPM_PUBLISH_ENABLED`, the environment `npm-publish` or the trust settings on npm.
