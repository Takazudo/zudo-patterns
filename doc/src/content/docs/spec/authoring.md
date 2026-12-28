---
title: Contribute a pattern
description: Preview a new generator, inspect its contact sheet and register it.
---

## Draw before registering

Use the Node.js and pnpm versions in [mise.toml](https://github.com/Takazudo/zudo-patterns/blob/main/mise.toml). From a branch off main, run these commands at the repository root.

```sh
pnpm install --frozen-lockfile
pnpm new my-pattern
pnpm lab my-pattern
```

Edit `packages/patterns/src/patterns/my-pattern.ts` and follow the [rendering rules](../rendering/). For [animation](../animation/), add a sibling fragment shader and an animated test. Run the following in a second terminal.

```sh
pnpm sheet my-pattern
pnpm check my-pattern
```

## Read the sheet

Check every edge, especially at 64×64 and 1200×630. Extend tiles past the frame and skip fully hidden shapes. Bound work per pixel. Move each control and watch for unrelated elements jumping.

For [illustrated patterns](https://github.com/Takazudo/zudo-patterns/blob/main/docs/illustrated-patterns.md), build a readable silhouette with a large subject, supporting shapes and small details. Vary arrangement across seeds. Separate overlapping forms with background gaps in two-colour palettes. Inspect dark backgrounds, wide crops and dense settings. Use original drawn shapes and avoid fonts and external images. A passing check cannot judge whether the subject reads at thumbnail size.

## Register the slug

Follow the [registration guide](https://github.com/Takazudo/zudo-patterns/blob/main/packages/patterns/CLAUDE.md). Add the export name and relative JS path to `scripts/pattern-index-data.mjs`. In the collection's `src` directory, assign a family in `families.ts` and record the scale key and compensation law in `oversample.ts`.

```sh
pnpm gen
pnpm test param-schema-snapshot -u
pnpm typecheck
pnpm guards
pnpm check:gen
pnpm test registry param-schema two-color-render
pnpm build
node scripts/param-smoke.mjs my-pattern
```

Review the generated diff, including dates and snapshots. Regenerate after source edits and keep unrelated changes out. Run the remaining tests listed in the registration guide and `pnpm check:shaders` for shaders after building.

## Open a pull request

Use a `feat` commit for a new pattern or changed appearance. Describe the seed and sizes you inspected in a pull request to main. Review CI's sheet artifact and the viewer preview when available. Wait for required checks. Merges can [release automatically](https://github.com/Takazudo/zudo-patterns/blob/main/docs/releasing.md).

[Return to the pattern viewer](https://zudo-patterns.zudolab.dev/)
