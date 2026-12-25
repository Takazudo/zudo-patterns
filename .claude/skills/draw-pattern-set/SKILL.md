---
name: draw-pattern-set
description: Add a set of new patterns of one kind, planned, drawn, reviewed and merged together. Use for "make 20 patterns", "add 50 patterns" or any curated batch.
argument-hint: <count> [static|animated] [wishes]
---

# Draw a set of patterns

`<count>` patterns in all, static unless the request says animated. Everything else in the request is a wish for the ideas. For the same number in every family, use `extend-families`.

One person or session leads: it plans, integrates and opens the pull request. Drawing can be split.

## 1. Note the numbers

Registered patterns, static, animated: count the entries of `packages/patterns/src/search-metadata.ts` by `kind`. At the end, one kind and the total are higher by the count, and the other kind is the same.

## 2. Choose the ideas

Check every idea against the whole collection, by subject and synonyms: names in `search-metadata.ts`, descriptions in `packages/patterns/src/patterns`. Spread the set over many families. Up to about 20 patterns, that is one for each family. Write a table:

| Column | What it says |
|---|---|
| slug, family | new name, existing family |
| recognized by | what a person sees at once |
| made of | how it is drawn, with a limit on the work |
| controls | what can be changed |
| neighbours | the nearest existing patterns |
| must not become | how it could end up as one of them |

For animated ones also the motion, and why the loop closes. Motion added to a still idea is not enough.

Look at the finished table with fresh eyes, or have someone else do it, and replace weak ideas now. That is cheaper than repairing drawings.

## 3. Split

| Workers | Split |
|---|---|
| several in parallel | ten patterns each, two batches of five |
| only you | groups of 2 or 3, one after the other |

Every five patterns are one batch: a registry file `registry/<set>-b<number>.ts` and a direct test `__tests__/<set>-b<number>-direct.test.ts`. `<set>` is a short name that no registry file has yet.

Fill in [brief-template.md](brief-template.md) for each worker. All start from the same commit. A worker owns only its pattern and shader files, its registry files and its direct tests, pushes a branch and opens no pull request. Shared tables and generated files have one owner, the lead, because parallel edits to them always conflict.

## 4. Draw

Every pattern goes through steps 2 and 3 of the skill `draw-pattern`, then its batch gets the direct test. Working alone, follow the brief as well.

## 5. Review by someone who did not draw

Merge the branches, then look at every pattern:

```bash
pnpm sheet --overview <slugs>
pnpm sheet <slug> --compare <neighbour> --compare <neighbour>
pnpm check <slugs> --mono --wide --small --fuzz
```

- Judge by the five points under "Accepted when" in `docs/illustrated-patterns.md`. The overview shows which patterns are weaker than the rest.
- Look at faces and hands at 3 times zoom, and at people at 300 pixels. That is where mistakes hide.
- For animated ones also look at the start, the quarters and the end of the loop, on the canvas and with the shader.

Write one line per pattern: what was expected, what is there, accepted or not. Tests cannot decide whether a pattern is good or new. Weak ones go back to whoever drew them, and are judged again after the repair.

When a mistake can happen again, add the rule to `docs/illustrated-patterns.md`, not to the next brief.

## 6. Integrate once

1. Register all of them in one change, as in `packages/patterns/CLAUDE.md`. Laws and granularity minimums come from the workers' reports.
2. For a static set, write one test `__tests__/<set>-integration.test.ts` with `describeStaticBatches`. Model: `creative50r9-integration.test.ts`.
3. Run `pnpm gen`. Exactly the new slugs were added, and no existing entry changed.
4. Run the checks and tests that `packages/patterns/CLAUDE.md` names, and `pnpm test <set>`.

## 7. Pull request

`feat: add <count> <kind> patterns`, with the table and the review lines. Above about 50 patterns, make several. Done when it is merged, the numbers are right and the release has run.
