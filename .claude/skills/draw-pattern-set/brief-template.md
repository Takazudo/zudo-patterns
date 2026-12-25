# Brief for one worker

Copy the part below the line, fill in every `<…>` and remove what does not apply. It points to the rules instead of repeating them, so that they are written once.

---

# Draw <ten> <static|animated> patterns: <theme>

You draw these patterns and nothing else. Others draw the rest of the set at the same time.

**Start:** commit `<commit>`, on a branch of your own. `pnpm install --frozen-lockfile`.

**Read first:** `CLAUDE.md`, `docs/pattern-spec.md`, `docs/granularity.md`, `docs/illustrated-patterns.md`, `packages/sdk/src/illustration.ts`. For animated patterns also `docs/animated-pattern-contract.md` and `docs/animated-glsl-pattern-authoring.md`. Then two or three finished patterns, for the expected quality: `<slug>`, `<slug>`, `<slug>`.

## The patterns

### Batch <number>

| Slug | Family | Recognized by | Made of | Controls | Neighbours | Must not become |
|---|---|---|---|---|---|---|
| `<slug>` | `<family>` | | | | | |

### Batch <number>

(the same table)

Slugs, families and control names are fixed. How a pattern is made is a suggestion. When it does not look good, draw it another way and say why in the report.

## Files you own

- `packages/patterns/src/patterns/<slug>.ts`, and `<slug>.frag` for a shader
- `packages/patterns/src/patterns/registry/<set>-b<number>.ts`, one per batch, in table order. Model: `creative50r9-b10.ts`
- `packages/patterns/src/patterns/__tests__/<set>-b<number>-direct.test.ts`, one per batch. Model: `creative50r9-b10-direct.test.ts`

Touch nothing else, and do not run `pnpm gen`. Checks that ask for a registration fail on your branch until all patterns are registered together. That is expected. When something shared blocks you, report it and go on with the next pattern.

## Work

Follow steps 2 and 3 of `.claude/skills/draw-pattern/SKILL.md` for each pattern. For each batch:

```bash
pnpm check <slugs> --mono --wide --small --fuzz
pnpm test <set>-b<number>
pnpm typecheck
```

Commit after each batch as `feat: draw <slugs>` and push your branch. Do not open a pull request.

## Report

- branch and commit
- for each pattern: the five points under "Accepted when" in `docs/illustrated-patterns.md`, the **oversample law**, tested on a canvas of 3 times the size, and the **granularity minimum**. Whoever registers the patterns did not draw them and needs both
- results of checks and tests, with the time of every pattern that misses the limit of `--wide`
- weak spots and open questions

Someone else then looks at every picture and may send some back.
