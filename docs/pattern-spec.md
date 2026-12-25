# Pattern specification

What every pattern must do. Tests and guards check most of it. For animated patterns, read [animated-pattern-contract.md](animated-pattern-contract.md) as well, and for pictures of things [illustrated-patterns.md](illustrated-patterns.md).

## The object

A pattern is a `PatternGenerator` from `@takazudo/zudo-patterns-sdk`. It draws on a Canvas 2D context.

```ts
import { getParam, getStaticParamKeys, randomizeDefaults, type ParamDef, type PatternGenerator } from '@takazudo/zudo-patterns-sdk';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'columns', label: 'Columns', min: 10, max: 40, step: 1, defaultValue: 20 },
  granularityParam(),
];

// scheme-mode: semantic
export const myPattern: PatternGenerator = {
  name: 'my-pattern',
  displayName: 'My Pattern',
  description: 'Squares in a loose grid',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const tile = Math.max(width, height) / getParam(options, paramDefs, 'columns') / granularity;
    for (let y = -tile; y < height + tile; y += tile) {
      for (let x = -tile; x < width + tile; x += tile) {
        ctx.fillStyle = fgColors[Math.floor(rand() * fgColors.length)];
        ctx.fillRect(x, y, tile * 0.9, tile * 0.9);
      }
    }
  },
};
```

- `name` is the slug: lower case with hyphens, the same as the file name, unique in the collection. It is public, so it does not change later.
- `displayName` has at most 100 characters, `description` at most 300. Both are unique.
- A static pattern has no `animatable`, `gpu` or `perfScore`.

## The order of the first lines

1. `randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs))` gives every seed its own settings.
2. `setupPatternRender(ctx, options)` fills the background and returns `bg` and the shuffled `fgColors`.

The order matters, because both draw numbers from `rand`. The fourth argument is always `getStaticParamKeys(paramDefs)`, never a list written by hand. A guard checks this.

## The same seed draws the same picture

- `options.rand` is the only source of randomness. No `Math.random()`, no clock.
- Draw the same number of random numbers whatever the settings are. Take the number first, then decide:

  ```ts
  const jitter = rand() * spacing;
  if (density > 0.5) x += jitter;
  ```

  Otherwise a small move of one control changes everything that is drawn after it. For a part with a variable number of draws, take its own stream with `forkRand(rand)` from `./illustration`.
- Every slider and every select takes one random number, the granularity slider too. A toggle takes none. A new control therefore changes the pictures of existing seeds. Put it at the end of `paramDefs`.

Pictures may change between versions of the package. Inside one version they never do.

## Colours

- Use `bg` and `fgColors` only. No fixed colours, no reading of `palette` past them. `darken`, `lighten` and `withAlpha` of a palette colour are fine.
- A palette can have as few as two colours. Index with `fgColors[i % fgColors.length]` and make sure the picture still reads with one foreground colour.
- Rows and columns often start before the canvas, so `i` can be negative. Then use `fgColors[wrapIndex(i, fgColors.length)]` with `wrapIndex` from `./setup`. A negative `%` gives `undefined`, and a canvas ignores that and keeps the colour it had before.
- `palette[0]` can be light or dark. For shadows on a surface use `reliefShadow` and `reliefEdgeHighlight` from `./setup`.
- A comment right above the export names how the pattern uses colours:

  | Comment | Meaning |
  |---|---|
  | `// scheme-mode: semantic` | background and the shuffled foreground colours |
  | `// scheme-mode: minimal-2` | the first two palette colours only |
  | `// scheme-mode: indexed` | fixed positions in the palette |
  | `// scheme-mode: cyclic` | the shuffled colours in sequence. The object then needs `schemeMode: 'cyclic'` too |

## Controls

- Read every value with `getParam(options, paramDefs, key)`. It checks and limits the value. Never read `options.params` directly.
- Turn the constants that shape the picture into controls: counts, sizes, angles, densities. A control must change the look clearly. There is no minimum number.
- `colorOffsetParam()` from `./setup` is the ready-made control for rotating the colours.
- Every pattern that has a scale needs a granularity control. See [granularity.md](granularity.md).

## The whole canvas, at every size

- Draw to all edges. A grid starts before 0 and ends after `width` and `height`.
- Skip elements that lie completely outside.
- The picture must not be empty at 64×64 and must work at 600×600, 1200×630 and 300×300.
- For depth, draw from back to front, and a shadow before the surface that casts it.

## Speed

- Work on tiles or shapes, not on pixels. Where pixels are needed, write into one `ImageData` and parse colours once before the loop.
- The work per pixel must have a fixed limit. A simulation runs at most about `width * height` steps.
- `pnpm check` measures the time and fails a slow pattern.

## Registering

Drawing and checking a pattern needs no registration. When it looks right, register it as described in [../packages/patterns/CLAUDE.md](../packages/patterns/CLAUDE.md).
