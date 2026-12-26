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

### Pattern dates

Every row of `PATTERN_SEARCH_METADATA` includes `createdDate` (first adoption) and
`updatedDate` (latest substantive change, initially the adoption day). Both are
Tokyo calendar days (`YYYY-MM-DD`) or `null` for missing historical evidence.
The `./dates` entry exports `getPatternCreatedDate` and `getPatternUpdatedDate`.
Both return `undefined` for missing dates or unregistered IDs.

The original 2,954 creation dates come from the ledger at 9bed7a0. Earlier
updates are unknown. Later additions use the day they reached main, through
e315981. The palette repairs at 6bf4803 and the drawing change to
`layer-cake-architects` at 655fbcd count as updates.
