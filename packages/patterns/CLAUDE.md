# The patterns

One file per pattern in `src/patterns`, with a `.frag` file next to it when it has a shader. A pattern imports from `@takazudo/zudo-patterns-sdk` and its subpaths, and from nothing else outside. The rules are in `docs/pattern-spec.md`.

`src/index.ts` and `src/loaders.ts` contain pattern code. All other entries of the package are data and must never import a pattern, because apps load them where code is too large. `pnpm pack:check` tests it.

## Registering a pattern

You can draw and check a pattern without registering it. To add it to the collection:

1. **Order.** Add `{ name: 'myPattern', file: './my-pattern.js' }` to `scripts/pattern-index-data.mjs`, where it should appear. For several patterns, list them in a new file in `src/patterns/registry/` and add one entry with `spread: true`.
2. **Family.** Add the slug to `PATTERN_FAMILY_BY_NAME` in `src/families.ts`, below the others of that family.
3. **Granularity.** In `src/oversample.ts`, add the key of the granularity control to `GRANULARITY_PARAM_KEY_TABLE` and the law to `OVERSAMPLE_TABLE`. `docs/granularity.md` explains the three laws.
4. **Generated files.** Run `pnpm gen`. It writes `src/patterns/index.ts`, `names.ts`, `catalog.ts`, `search-metadata.ts`, `loaders.ts`, `viewport-safety.ts` and `dates.ts`. A new pattern gets today's date.
5. **Snapshot.** Run `pnpm test param-schema-snapshot -u`. The diff must contain your patterns only.

The smoke test and the contract test for shaders take every registered pattern by themselves.

`pnpm gen` takes the first line `  name: '…'` with two spaces of indent as the name of the pattern. Use another key, such as `title`, in other objects of the file. The viewport-safety test fails otherwise.

Then run what covers it:

```bash
pnpm typecheck && pnpm guards && pnpm check:gen
pnpm test registry viewport-safety pattern-created-dates pattern-search-metadata param-schema metadata-limits keyset-parity manifest integration smoke-chunk-guard two-color-render
```

`node scripts/param-smoke.mjs <slug>` after `pnpm build` moves every control and reports the ones that change nothing.

## Revisions

Every pattern has a revision in `catalog.ts`, made from its source, the files it imports and the drawing helpers of the SDK. Any edit changes it, so run `pnpm gen` after an edit. When a change elsewhere in the SDK alters pictures, such as noise, random numbers or colours, raise `PATTERN_ENGINE_REVISION` in `packages/sdk/src/pattern-revision.ts` in the same pull request.

## Do not

- rename or remove a slug without a breaking-change commit, because apps store it. The commit names the slug: ``BREAKING CHANGE: remove `old-slug` ``. `pnpm guards` compares with the last release
- edit a generated file
- import one pattern into another. Shared code belongs in the SDK

## Adoption dates

`scripts/pattern-dates.json` is the editable ledger. Each pair is
`[createdDate, updatedDate]`. The legacy section is reserved for the initial
import. Only there may an unknown date be null. For new IDs, `pnpm gen`
initializes both dates to today in Asia/Tokyo. Check the adoption day before
merge. For design, drawing, semantic or variation changes, set the second
date to the adoption day and run `pnpm gen`. Keep the pair on a rename.
Formatting, migrations and regeneration alone leave both dates unchanged.

The adoption evidence in `scripts/pattern-date-baseline.json` is fixed at
e315981. Do not extend it for new patterns. A missing row for an existing ID
is an error. Recover the pair from its adoption record. New IDs go in
`registered`, and neither date may be later than today in Tokyo.
