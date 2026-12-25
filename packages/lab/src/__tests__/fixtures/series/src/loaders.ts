import type { PatternGenerator } from '@takazudo/zudo-patterns-sdk';

export const PATTERN_LOADERS: Readonly<Record<string, () => Promise<PatternGenerator>>> = Object.freeze({
  "plain-squares": () => import("./patterns/plain-squares.js").then((m) => m.plainSquares),
  "sliding-bands": () => import("./patterns/sliding-bands.js").then((m) => m.slidingBands),
  "tall-bars": () => import("./patterns/bars.js").then((m) => m.tallBars),
  "wide-bars": () => import("./patterns/bars.js").then((m) => m.wideBars),
});
