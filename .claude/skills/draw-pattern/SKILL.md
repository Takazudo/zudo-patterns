---
name: draw-pattern
description: Draw one new pattern for the collection, from the idea to the pull request. Use for "add a pattern", "new pattern", "draw a pattern of …", or when a file in packages/patterns/src/patterns is created.
argument-hint: <idea or slug>
---

# Draw one pattern

Read `docs/pattern-spec.md` first, and `docs/animated-pattern-contract.md` with `docs/animated-glsl-pattern-authoring.md` when it moves. They hold the rules. This is the order of work.

## 1. Find an idea that is not there yet

- Search the slugs and descriptions in `packages/patterns/src` for the subject and its synonyms.
- Look at the two or three nearest patterns: `pnpm sheet <slug>`.
- Say in one sentence what a person recognizes at once. Another colour, angle, density or line width of an existing pattern is not a new pattern.

## 2. Draw

```bash
pnpm new <slug>
pnpm lab <slug>
```

For hand-made looking pictures, start from the helpers in `@takazudo/zudo-patterns-sdk/illustration`: `tossLayout`, `wobblyPolygon`, `bristleStroke`, `tornEdge`, `paperGrain`, `forkRand`.

An animated pattern starts from the example in `docs/animated-glsl-pattern-authoring.md`.

## 3. Look, repair, look again

```bash
pnpm sheet <slug> --compare <nearest slug>
pnpm check <slug>
```

Open the sheet and judge it yourself:

- Is the subject clear in the 300 pixel pictures?
- Do all seeds look good, not only the first?
- Does it work with a dark palette, a light one and one with 2 colours?
- Is it clearly different from its neighbour?
- Do granularity 0.5 and 3 still look like the same pattern?

Expect several rounds. A failing check is repaired in the pattern, never in the check.

## 4. Register

Follow "Registering a pattern" in `packages/patterns/CLAUDE.md`, then:

```bash
pnpm gen
pnpm typecheck && pnpm guards && pnpm check:gen
pnpm test <the tests that packages/patterns/CLAUDE.md names>
```

With a shader also `pnpm build && pnpm check:shaders`.

## 5. Pull request

Commit as `feat: add <slug>`. Say in the pull request what the pattern shows and which neighbour it was compared with. CI draws the sheet again as an artifact.
