---
name: draw-20-patterns
description: Add exactly 20 new patterns of one kind, planned, drawn, reviewed and merged as one set. Use for "make 20 patterns" or a curated batch.
argument-hint: <static|animated> [wishes]
---

# Draw 20 patterns

20 patterns in all, all static or all animated. When the kind is missing, ask for it. Everything else in the request is a wish for the ideas.

## 1. Note the numbers

Registered patterns, static, animated. At the end, one kind and the total are 20 higher and the other kind is the same.

## 2. Choose the ideas

One pattern each for 20 different families, unless the request says otherwise. Write a table:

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

## 3. Draw in small groups

2 or 3 patterns each, with the skill `draw-pattern`, steps 2 and 3. A group owns only its pattern, shader and test files.

## 4. Register once

One change for all 20, as in `packages/patterns/CLAUDE.md`, then `pnpm gen`. Check that exactly the 20 slugs were added and nothing else in the generated files changed, apart from new entries.

## 5. Review by someone who did not draw them

For every pattern a sheet next to all its neighbours: three seeds, 600×600 and 1200×630, granularity 1 and 3, a rich palette and one with 2 colours, default and changed controls. For animated ones also the start, the quarters and the end of the loop, on the canvas and with the shader.

Write one line per pattern: what was expected, what is there, accepted or not. Tests cannot decide whether a pattern is new. After a repair, draw and judge that pattern again.

## 6. Pull request

`feat: add 20 <kind> patterns`, with the table and the review lines. Done when it is merged, the numbers are right and the release has run.
