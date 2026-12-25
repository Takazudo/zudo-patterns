---
name: extend-families
description: Add the same number of new patterns to every pattern family. Use for "add N patterns to each family" or to grow the whole collection evenly.
argument-hint: <patterns per family, default 5> [static|animated]
---

# Extend every family

This is large: 5 patterns for each of about 40 families are 200 patterns. Say the total before you start. For 20 patterns in all, use `draw-20-patterns`.

## 1. Plan

- Read the families from the family table in `packages/patterns/src` when you start. Do not use a list from memory.
- For each family, list the patterns it has, then write one line for each new idea: slug, what a person recognizes, the nearest existing pattern, and how it stays different. Crowded families such as stripes, dots and checks need the most care.
- Drop every idea that is only another colour, angle, density or line width.
- Default is static.

## 2. Split

One piece of work is one family. Pieces do not depend on each other. Each one owns its new pattern files and one new registry file, and touches nothing else:

- new files in `packages/patterns/src/patterns`
- one `registry/extend-<family>-<number>.ts` that lists them

The shared tables (index, families, dates, granularity, oversample) and all generated files are changed once, at the end, by one hand. That avoids conflicts.

## 3. Draw

Every pattern goes through steps 2 and 3 of the skill `draw-pattern`. Someone who did not draw it looks at the sheets of each family next to its existing patterns and sends back what is weak or too similar.

## 4. Bring together

1. Register all of them as `packages/patterns/CLAUDE.md` says, and run `pnpm gen`.
2. The number of registered patterns grew by exactly the planned number, and no existing pattern changed.
3. `pnpm typecheck && pnpm guards && pnpm check:gen`, the tests of the new patterns, then a pull request.

One pull request for about 50 patterns can still be reviewed. Make several for more.
