# @takazudo/zudo-patterns-sdk

Everything a deterministic canvas pattern is made with: the `PatternGenerator` type, a seeded random generator, noise, colour schemes, parameters and drawing helpers. The collection [`@takazudo/zudo-patterns`](https://github.com/Takazudo/zudo-patterns) is written with it, and you can use it for patterns of your own.

```ts
import { createRandom, hashString, COLOR_SCHEMES, type PatternGenerator } from '@takazudo/zudo-patterns-sdk';

const dots: PatternGenerator = {
  name: 'dots',
  displayName: 'Dots',
  description: 'Random dots',
  generate(ctx, { width, height, rand, colorScheme }) {
    ctx.fillStyle = colorScheme.palette[0];
    ctx.fillRect(0, 0, width, height);
    for (let i = 0; i < 40; i++) {
      ctx.fillStyle = colorScheme.palette[1 + (i % 7)];
      ctx.fillRect(rand() * width, rand() * height, 8, 8);
    }
  },
};

dots.generate(canvas.getContext('2d'), {
  width: canvas.width,
  height: canvas.height,
  rand: createRandom(hashString('my seed')),
  colorScheme: COLOR_SCHEMES[0],
});
```

| Subpath | Holds |
|---|---|
| `.` | types, seeded random, noise, colours, colour schemes, parameters, modulation |
| `./setup` | colour setup and granularity parameters |
| `./illustration` | helpers for hand-made looking shapes: brush strokes, torn edges, paper grain |
| `./seed-grid` | nearest-seed search for cell patterns |
| `./gpu-parity` | hash and noise functions that match the shader library |
| `./glsl` | the shader library and `assembleShader` |

The package has no DOM or Node.js dependency. Exports marked `@internal` can change in any release.

MIT
