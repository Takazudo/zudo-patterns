# The viewer on the web

The viewer of `pnpm lab` is also a website, without a login. `.github/workflows/site.yml` builds and publishes it as static files on Cloudflare Workers.

| When | What happens |
|---|---|
| push to `main` | <https://zudo-patterns.zudolab.dev> shows the new commit |
| pull request opened or pushed to | its preview is made or replaced, and a comment on the pull request has the URL. The filter *Changed on this branch* shows what the pull request changes |
| pull request closed | its preview is removed |

The top of the page names the commit, for example `main · 22ddd3c` or `PR 14 · 22ddd3c`.

A pull request from a fork gets no preview, because GitHub gives its run no secrets. Its site is still built, so a broken one is seen. The built folder is the artifact `site` of the run.

The site is separate from the release: a failing deployment does not stop npm, and the other way round.

## Build it yourself

```bash
pnpm lab:build                                    # writes .pattern-lab/site/
python3 -m http.server -d .pattern-lab/site 8080  # any file server will do
```

The static site includes the English specification at `/doc/`. Edit the Markdown in
`doc/src/content/docs/`. The author references stay in `docs/`. Run
`pnpm --dir doc check` for schema and TypeScript checks and `pnpm --dir doc build`
for a standalone build in `doc/dist/`. Serve that directory at `/doc/`.

The static CLI builds the private workspace once into a temporary directory.
`doc/build.mjs` moves the framework's `docs/` collection to the mount root and
updates links, canonical URLs, local search and the route manifest. Check
`/doc/`, a direct reload of `/doc/spec/rendering/`, search and the link back to
`/` after framework upgrades. The live lab skips this build.

`pnpm lab:build --out "$RUNNER_TEMP/site" --label "$LABEL"` stages the viewer
and documentation together. Both count towards the same limits. A failed
documentation build or an unsafe or duplicate path leaves the previous site intact.
After the draft replaces the site, cleanup failures produce a warning with the
remaining path. The new site stays live. A leftover `-previous` directory may
be incomplete, so check the published site before removing that directory.

The build takes about a minute. It fails, and writes nothing, when a pattern does not load, the catalogue has an error, or the site comes near the limits of Cloudflare: more than 18,000 files, or a file above 25 MiB. Each pattern is three files.

## Settings

| Kind | Name | Value |
|---|---|---|
| repository variable | `CLOUDFLARE_DEPLOY_ENABLED` | `true` publishes. Anything else skips every job that talks to Cloudflare, and the site is only built |
| repository secret | `CLOUDFLARE_API_TOKEN` | may edit Workers scripts, and Workers routes of the domain |
| repository secret | `CLOUDFLARE_ACCOUNT_ID` | the account that holds the domain |

The Worker, its domain and its preview URLs are in `packages/lab/wrangler.jsonc`. It has no code and no bindings. The workflow creates it, so do not connect the repository in the Cloudflare dashboard as well.

**To switch it off**, set `CLOUDFLARE_DEPLOY_ENABLED` to `false`. What is already published stays until somebody deletes the Worker `zudo-patterns`. Previews of pull requests that close in the meantime also stay.

## When a deployment fails

- *Actions → Site → Run workflow* on `main` publishes it again.
- `… does not show …` after a deployment: a new address needs some minutes for its certificate, so run the job again. A redirect means that Cloudflare Access protects the address.
- Previews use `wrangler preview`, which is in beta. Read its release notes before you raise the version of Wrangler.
