# The patterns

One file per pattern in `src/patterns`, with a `.frag` file next to it when it has a shader. A pattern imports from `@takazudo/zudo-patterns-sdk` and its subpaths, and from nothing else outside. The rules are in `docs/pattern-spec.md`.

`src/index.ts` and `src/loaders.ts` contain pattern code. All other entries of the package are data and must never import a pattern, because apps load them where code is too large. `pnpm pack:check` tests it.

## Registering a pattern

You can draw and check a pattern without registering it. To add it to the collection:

1. **Order.** Add `{ name: 'myPattern', file: './my-pattern.js' }` to `scripts/pattern-index-data.mjs`, where it should appear. For several patterns, list them in a new file in `src/patterns/registry/` and add one entry with `spread: true`.
2. **Family.** Add the slug to `PATTERN_FAMILY_BY_NAME` in `src/families.ts`, below the others of that family. No test finds a missing one, so check it yourself.
3. **Granularity.** In `src/oversample.ts`, add the key of the granularity control to `GRANULARITY_PARAM_KEY_TABLE` and the law to `OVERSAMPLE_TABLE`. `docs/granularity.md` explains the three laws.
4. **Generated files.** Run `pnpm gen`. It writes `src/patterns/index.ts`, `names.ts`, `catalog.ts`, `search-metadata.ts`, `loaders.ts`, `viewport-safety.ts` and `dates.ts`. A new pattern gets today's date.
5. **Tests.**
   - A pattern without a test file of its own goes into `src/patterns/__tests__/smoke-chunk-manifest.ts`, where `SMOKE_BASELINE_PATTERN_COUNT` rises too. An animated one always goes into `animated-contract-manifest.ts`.
   - `pnpm test param-schema-snapshot -u`. The diff must contain your patterns only.
   - Raise the numbers of patterns that tests pin. This finds them: `git grep -nE '\b<old total>\b' -- packages/patterns '*.test.ts'`. The viewport safety test counts four more than the registry. The integration tests also pin the number of static patterns, of animated ones and of shaders.

Then run what covers it:

```bash
pnpm typecheck && pnpm guards && pnpm check:gen
pnpm test registry-count viewport-safety pattern-created-dates pattern-search-metadata param-schema metadata-limits keyset-parity manifest integration smoke-chunk-guard two-color-render
```

`node scripts/param-smoke.mjs <slug>` after `pnpm build` moves every control and reports the ones that change nothing.

## Revisions

Every pattern has a revision in `catalog.ts`, made from its source, the files it imports and the drawing helpers of the SDK. Any edit changes it, so run `pnpm gen` after an edit. When a change elsewhere in the SDK alters pictures, such as noise, random numbers or colours, raise `PATTERN_ENGINE_REVISION` in `packages/sdk/src/pattern-revision.ts` in the same pull request.

## Do not

- rename or remove a slug without a breaking-change commit, because apps store it
- edit a generated file
- import one pattern into another. Shared code belongs in the SDK
