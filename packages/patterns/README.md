# @takazudo/zudo-patterns

A large collection of deterministic patterns for the canvas, from geometric tiles to illustrated scenes. The same seed always draws the same picture. Many patterns are animated and also come as a WebGL2 shader.

![Twelve patterns from the collection](https://raw.githubusercontent.com/Takazudo/zudo-patterns/main/docs/images/patterns.png)

```bash
npm install @takazudo/zudo-patterns @takazudo/zudo-patterns-sdk
```

```ts
import { PATTERN_LOADERS } from '@takazudo/zudo-patterns/loaders';
import { COLOR_SCHEMES, createRandom, hashString } from '@takazudo/zudo-patterns-sdk';

const pattern = await PATTERN_LOADERS['truchet']();
pattern.generate(canvas.getContext('2d'), {
  width: canvas.width,
  height: canvas.height,
  rand: createRandom(hashString('my seed')),
  colorScheme: COLOR_SCHEMES[0],
});
```

| Subpath | Holds |
|---|---|
| `.` | every pattern in one file, for Node.js |
| `./loaders` | one `import()` per pattern, for the browser |
| `./names`, `./families`, `./catalog`, `./search-metadata`, `./dates`, `./viewport-safety` | data about the patterns, without pattern code |
| `./oversample` | parameter compensation for a render on a larger canvas |

A pattern may look different after an update. Pin the exact version when a picture must not change.

MIT
