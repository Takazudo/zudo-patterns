# zudo-patterns

A public collection of deterministic canvas patterns and the SDK they are made with, published as two npm packages with one version.

| Folder | What it is |
|---|---|
| `packages/sdk` | `@takazudo/zudo-patterns-sdk`: types, seeded random, noise, colours, controls, GLSL library, drawing helpers. No DOM, no `node:*`. It must not know anything about the collection |
| `packages/patterns` | `@takazudo/zudo-patterns`: all patterns, shaders, registry, metadata. See its `CLAUDE.md` before you register a pattern |
| `packages/lab` | private: live preview, contact sheets, checks. See its `CLAUDE.md` |
| `scripts` | code generation, guards, package check, `release/` |
| `docs` | the rules for authors, see below |

## Everyone can read this repository

No names of people, no private links, no notes about other projects, in code, docs, commits, pull requests and comments. `pgen#123` in a comment is a reference to the project the patterns came from. Keep those that are there, add no new ones.

## Commands

Versions of Node.js and pnpm are pinned in `mise.toml`. Install with `pnpm install --frozen-lockfile`.

| Command | What it does |
|---|---|
| `pnpm new <slug>` | creates a pattern file |
| `pnpm lab [<slug>…]` | live preview of patterns in the browser |
| `pnpm lab:build` | writes the same viewer as files for the website |
| `pnpm sheet [<slug>…]` | contact sheets as PNG. Without a slug: what changed on this branch |
| `pnpm check [<slug>…]` | mechanical checks of patterns |
| `pnpm gen` | writes all generated files. `pnpm check:gen` fails when one is stale |
| `pnpm typecheck`, `pnpm guards` | types, static rules |
| `pnpm test <part of a file name>` | tests. The whole suite is large, run what you changed and leave the rest to CI |
| `pnpm build`, then `pnpm pack:check` | builds and tests both packages as a consumer gets them |
| `pnpm build`, then `pnpm check:shaders` | compiles every shader in Chrome. `CHROME_PATH` names another Chrome |

Never edit a file whose name or first line says that it is generated.

## The way of a pattern

1. Read `docs/pattern-spec.md`. The skill `draw-pattern` has the steps, `draw-pattern-set` those for many at once.
2. Create it, draw it in the lab, look at the sheet, repeat. Passing checks do not make a pattern good. Look at the small pictures above all.
3. Register it, run `pnpm gen`, and run the tests for it.
4. Open a pull request to `main`. CI adds the contact sheets of the changed patterns as an artifact, and a comment links to a preview of the viewer.
5. A merge to `main` releases by itself.

## Commits and pull requests

- The type of a commit decides the version: `feat` for a new pattern or a changed look, `fix` for a repair, `!` for anything that breaks an import. See `docs/releasing.md`.
- `main` is changed by pull requests only. `CI passed` must be green.
- Never weaken a test, raise a limit or skip a check to get green.
- Workflows run on `ubuntu-latest`, never on `pull_request_target`, with `contents: read` and actions pinned to a commit.

## Docs

| File | Read it when |
|---|---|
| `docs/pattern-spec.md` | you draw or change any pattern |
| `docs/illustrated-patterns.md` | the pattern shows things, or you judge a pattern |
| `docs/granularity.md` | you add the granularity control or register a pattern |
| `docs/animated-pattern-contract.md` | the pattern moves |
| `docs/animated-glsl-pattern-authoring.md` | you write a shader |
| `docs/param-modulation.md` | you move a control over time |
| `docs/releasing.md` | a release fails, or you choose a commit type |
| `docs/viewer-site.md` | the website of the viewer or a preview fails, or you change how it is published |
| `docs/first-publish.md` | a new package has to go to npm for the first time |
