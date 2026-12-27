---
title: Rendering and controls
description: Build a PatternGenerator and preserve the recipe for a drawing.
---

## Generator and canvas

A [PatternGenerator](https://github.com/Takazudo/zudo-patterns/blob/main/packages/sdk/src/types.ts) supplies a stable slug (`name`), a human-readable `displayName`, a `description` and a synchronous `generate(ctx, options)` that paints into a Canvas 2D context. Collection names match the file stem. Keep display names and descriptions unique and within 100 and 300 characters respectively.

Start with a clean context. Pass the backing buffer's `width` and `height`, a fresh `rand` function and a `colorScheme`. The optional `params` maps keys to numbers. The [quick start](../../) supplies every setting. Static entries omit `animatable`, `gpu` and `perfScore`. See [animation](../animation/) for frame inputs and optional capabilities.

## Seeds and defaults

The optional `paramDefs` array defines controls by key, label and default value. Sliders declare min, max and step. Select options pair numeric values with labels. Toggles store 0 or 1. A slider's declared default can differ from the effective value for a seed. Compute the latter with `getEffectiveParams`, then apply user overrides.

For a new static generator with controls, follow this order inside `generate`. The SDK exports the parameter helpers and its `/setup` entry provides the canvas helpers.

```ts
const { rand } = options;
options = randomizeDefaults(
  options, paramDefs, rand, getStaticParamKeys(paramDefs),
);
const { bg, fgColors } = setupPatternRender(ctx, options);
const columns = getParam(options, paramDefs, 'columns');
```

Use `getParam` for validated values. Each slider and select consumes one draw, including a static granularity slider. Toggles consume none. Keep the draw count stable across control changes. For example, draw jitter before testing whether to apply it. Use `forkRand(rand)` from the SDK's `/illustration` entry for a variable-length branch. Never use the clock or `Math.random()`.

## Palette and scale

Setup fills the background and shuffles the foreground. Allow a single foreground colour. Use `wrapIndex(i, fgColors.length)` for rows that start below zero. Derive shading from the palette. Document the colour strategy above the export with a `scheme-mode` comment. A cyclic sequence also needs `schemeMode: 'cyclic'` for shader replay. An absent flag alone cannot tell you how an older generator picks colours.

Add `granularityParam()` for scalable drawings (0.2–5, default 1). An existing scale slider can carry “Granularity” in its label instead, as in [Truchet](https://github.com/Takazudo/zudo-patterns/blob/main/packages/patterns/src/patterns/truchet.ts). A flat fill needs neither. Apply scale once. Divide grid spacing by granularity, multiply noise frequency by it or multiply scatter count by its square and cap the work. Anchor grids with `centeredGridOrigin` and sampled coordinates with `centeredCoord`.

For larger drawing buffers, use `withOversampleCompensation` from the collection's `/oversample` entry. The registered law multiplies granularity for canvas-relative tiles (`mul`), divides for a growing central figure (`div`) or leaves fixed-pixel sizes alone (`none`). Avoid clamping the compensated value again. Compare a 400 px drawing with a compensated 1200 px drawing at 3×.

[Pattern specification](https://github.com/Takazudo/zudo-patterns/blob/main/docs/pattern-spec.md) · [Granularity rules](https://github.com/Takazudo/zudo-patterns/blob/main/docs/granularity.md)

[Return to the pattern viewer](https://zudo-patterns.zudolab.dev/)
