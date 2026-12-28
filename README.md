<h1>
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="brand/dist/lockup-white.svg">
    <img src="brand/dist/lockup.svg" alt="zudo-patterns" width="320">
  </picture>
</h1>

About 3,000 patterns for a canvas, from plain stripes to octopuses. The same seed always draws the same picture.

**See them all, drawn live: <https://zudo-patterns.zudolab.dev>**

[Read the documentation](https://zudo-patterns.zudolab.dev/doc/)

![Twelve patterns from the collection](https://raw.githubusercontent.com/Takazudo/zudo-patterns/main/docs/images/patterns.png)

| Package | Holds |
|---|---|
| [`@takazudo/zudo-patterns`](packages/patterns) | the patterns, their shaders and their descriptions |
| [`@takazudo/zudo-patterns-sdk`](packages/sdk) | what a pattern is made with: types, seeded random, noise, colours, controls, drawing helpers |

## Draw one

```bash
npm install @takazudo/zudo-patterns @takazudo/zudo-patterns-sdk
```

```js
import { PATTERN_LOADERS } from '@takazudo/zudo-patterns/loaders';
import { COLOR_SCHEMES, createRandom, getEffectiveParams, getStaticParamKeys, hashString } from '@takazudo/zudo-patterns-sdk';

const pattern = await PATTERN_LOADERS['truchet']();
const canvas = document.querySelector('canvas');
const { width, height } = canvas;
const seed = hashString('any text');
const defs = pattern.paramDefs ?? [];
const params = getEffectiveParams(seed, defs, createRandom, getStaticParamKeys(defs));
pattern.generate(canvas.getContext('2d'), { width, height, rand: createRandom(seed), colorScheme: COLOR_SCHEMES[0], params });
```

Change the text for another picture, `COLOR_SCHEMES[0]` for other colours, or a value in `params` for another setting. `pattern.paramDefs` lists the settings. In Node.js, the [`canvas`](https://www.npmjs.com/package/canvas) package gives you the context.

`PATTERN_LOADERS` loads one pattern at a time. For names, families and search words without any drawing code, see the [entries of the package](packages/patterns).

A pattern may look different in another version of the package. Pin the exact version when a picture has to stay the same.

## Draw a new pattern

You need the Node.js and pnpm versions of `mise.toml`.

```bash
pnpm install
pnpm new my-pattern     # creates packages/patterns/src/patterns/my-pattern.ts
pnpm lab my-pattern     # live preview, reloads when you save
pnpm sheet my-pattern   # one picture with many seeds, colours and sizes
pnpm check my-pattern   # mechanical checks
```

The rules are in [docs/pattern-spec.md](docs/pattern-spec.md), and [docs/animated-pattern-contract.md](docs/animated-pattern-contract.md) for patterns that move. [CLAUDE.md](CLAUDE.md) describes the whole way to a pull request, for people and for coding agents.

## A series of your own

The SDK does not know the collection. Any object of the type `PatternGenerator` works with it, in your own package, and draws in every app that draws these patterns:

```ts
import type { PatternGenerator } from '@takazudo/zudo-patterns-sdk';

export const dots: PatternGenerator = {
  name: 'dots',
  displayName: 'Dots',
  description: 'Dots in random places',
  generate(ctx, { width, height, rand, colorScheme }) {
    ctx.fillStyle = colorScheme.palette[0];
    ctx.fillRect(0, 0, width, height);
    for (let i = 0; i < 40; i++) {
      ctx.fillStyle = colorScheme.palette[1 + (i % (colorScheme.palette.length - 1))];
      ctx.beginPath();
      ctx.arc(rand() * width, rand() * height, 12, 0, Math.PI * 2);
      ctx.fill();
    }
  },
};
```

## License

MIT
