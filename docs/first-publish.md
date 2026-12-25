# First publish to npm

**Done for both packages.** 0.2.0 was sent by hand, 0.3.0 was the first release that published itself. You need this page again only for a new package, such as another pattern series. Use its name in the commands then.

For the npm owner of the `@takazudo` scope. Do this once per package, after its first GitHub release exists. From then on every release publishes by itself.

npm can only trust a workflow for a package that exists. So the first version is sent by hand, and it is the file of the GitHub release, not a new build.

## You need

- an npm account that may publish in `@takazudo`, with two-factor authentication
- npm 11.15.0 or newer and Node.js 22.14.0 or newer (`npm install -g npm@latest`)
- `gh`, signed in with admin rights on this repository

Sign in with `npm login` in the browser. Do not create a token, and do not put a password or code in a chat, a file or a repository secret.

## Steps

1. Get the two files of the newest release into an empty folder.

   ```bash
   gh release download --repo Takazudo/zudo-patterns --pattern '*.tgz' --dir zudo-patterns-first
   cd zudo-patterns-first && ls
   ```

   You see `takazudo-zudo-patterns-sdk-<version>.tgz` and `takazudo-zudo-patterns-<version>.tgz`.

2. Send both to npm, the SDK first.

   ```bash
   npm login
   npm stage publish ./takazudo-zudo-patterns-sdk-*.tgz --access public
   npm stage publish ./takazudo-zudo-patterns-[0-9]*.tgz --access public
   ```

   They wait for approval now. Until then npm shows an empty version `0.0.0-stage`.

3. Approve both, the SDK first: on npmjs.com under *Staged Packages*, or with `npm stage list` and `npm stage approve <id>`. npm asks for your second factor.

4. Let npm trust the release workflow. Upper and lower case matter.

   ```bash
   npm trust github @takazudo/zudo-patterns-sdk --repo Takazudo/zudo-patterns --file release.yml --env npm-publish --allow-publish
   npm trust github @takazudo/zudo-patterns --repo Takazudo/zudo-patterns --file release.yml --env npm-publish --allow-publish
   ```

5. Allow the environment for `main` only, then switch publishing on.

   ```bash
   gh api -X PUT repos/Takazudo/zudo-patterns/environments/npm-publish \
     -F 'deployment_branch_policy[protected_branches]=false' -F 'deployment_branch_policy[custom_branch_policies]=true'
   gh api -X POST repos/Takazudo/zudo-patterns/environments/npm-publish/deployment-branch-policies -f name=main
   gh variable set NPM_PUBLISH_ENABLED --body true --repo Takazudo/zudo-patterns
   ```

   For another package in this repository both are set already.

6. **Within 2 days**, let one release go through. An unused trust setting expires after that. Merge any pull request with a `feat` or `fix` in `packages/sdk` or `packages/patterns`.

   A manual run is not enough here: the last version is on npm already, so the run has nothing to publish.

## Check

```bash
npm view @takazudo/zudo-patterns-sdk version
npm view @takazudo/zudo-patterns version
```

Right after a release npm can still answer with the old version or a 404. Wait some minutes before you look for a fault. Then both show the new version, and the page of each package on npmjs.com shows its provenance with this repository.

## When it fails

| What you see | What to do |
|---|---|
| The npm job is skipped | `gh variable list --repo Takazudo/zudo-patterns` must show `NPM_PUBLISH_ENABLED` as `true` |
| 403 or 404 while publishing | Compare the repository, `release.yml` and `npm-publish` in `npm trust list <package>` with step 4 |
| The trust setting expired | `npm trust revoke <package> --id=<id>`, then step 4 again. Then run the failed npm job again |
| One package is published, the other is not | Repair the cause and run the failed job again. It sends only the missing one |

## Sources

- https://docs.npmjs.com/staged-publishing
- https://docs.npmjs.com/trusted-publishers
- https://docs.npmjs.com/cli/v12/commands/npm-trust/
