---
title: Draw a pattern
description: Render a reproducible Truchet tile design with the collection and the SDK.
---

[Browse the pattern viewer](https://zudo-patterns.zudolab.dev/) to pick a design. To draw one in your app, start with Truchet. Each tile takes its orientation from a seeded stream, so you can save the recipe and draw it again.

## Install both packages

```sh
npm install --save-exact @takazudo/zudo-patterns @takazudo/zudo-patterns-sdk
```

Keep both packages at the same exact version and commit the lockfile. An update can change a picture. Save the slug, seed text, palette, dimensions and control values alongside the version.

## Draw Truchet

Add a canvas to the page. Its width and height set the drawing buffer in pixels.

```html
<canvas width="600" height="600"></canvas>
```

Run this module after the canvas exists, using a bundler that resolves npm imports.

```js
import { PATTERN_LOADERS } from '@takazudo/zudo-patterns/loaders';
import {
  COLOR_SCHEMES, createRandom, getEffectiveParams,
  getStaticParamKeys, hashString,
} from '@takazudo/zudo-patterns-sdk';

const pattern = await PATTERN_LOADERS['truchet']();
const canvas = document.querySelector('canvas');
const { width, height } = canvas;
const seed = hashString('any text');
const defs = pattern.paramDefs ?? [];
const params = getEffectiveParams(
  seed, defs, createRandom, getStaticParamKeys(defs),
);
pattern.generate(canvas.getContext('2d'), {
  width, height, rand: createRandom(seed),
  colorScheme: COLOR_SCHEMES[0], params,
});
```

Change the text to rearrange the tiles. Keep it fixed and change the colour scheme to explore palettes. Recreate the random stream on every draw, even if only the colours changed.

## Choose what to load

Use the collection's `/names`, `/families`, `/catalog` and `/search-metadata` entries to build a picker without loading drawing code. Call the selected function from `/loaders` when you need the generator. The collection root imports the full set.

The SDK works independently. You can implement a [generator](./spec/rendering/) in your own package, add [animation](./spec/animation/) or [contribute a pattern](./spec/authoring/) to the collection.

[Collection entry points](https://github.com/Takazudo/zudo-patterns/tree/main/packages/patterns) · [SDK](https://github.com/Takazudo/zudo-patterns/tree/main/packages/sdk)
