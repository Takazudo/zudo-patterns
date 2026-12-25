import type { ParamDef, PatternGenerator } from '@takazudo/zudo-patterns-sdk';
import {
  contrastRatio,
  createRandom,
  getParam,
  getStaticParamKeys,
  lerpColor,
  randomizeDefaults,
} from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, type Rand, withoutColor } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'itemSize', label: 'Item Size', min: 0.5, max: 1.8, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'varietyMix', label: 'Variety', min: 0, max: 1, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'neatness', label: 'Neatness', min: 0, max: 1, step: 0.05, defaultValue: 0.95 },
  granularityParam({ min: 0.7 }),
];

const TAU = Math.PI * 2;
const BOARD = 12;

type Cell = readonly [x: number, y: number, w: number, h: number];
/** Ways to pack one 12 x 12 board. Mirrored and turned copies give the variety. */
const BOARDS: readonly (readonly Cell[])[] = [
  [
    [0, 0, 5, 7], [5, 0, 1.5, 12], [6.5, 0, 3.4, 6.3], [9.9, 0, 2.1, 3.1], [9.9, 3.1, 2.1, 3.2], [6.5, 6.3, 5.5, 1.3],
    [6.5, 7.6, 1.8, 4.4], [8.3, 7.6, 3.7, 4.4], [0, 7, 2.5, 2.5], [2.5, 7, 2.5, 2.5], [0, 9.5, 5, 2.5],
  ],
  [
    [0, 0, 12, 1.9], [0, 1.9, 4.6, 4.4], [0, 6.3, 4.6, 5.7], [4.6, 1.9, 1.4, 10.1], [6, 1.9, 1.4, 10.1], [7.4, 1.9, 4.6, 5.8],
    [7.4, 7.7, 1.9, 4.3], [9.3, 7.7, 2.7, 2.1], [9.3, 9.8, 2.7, 2.2],
  ],
  [
    [0, 0, 3.7, 7], [3.7, 0, 8.3, 1.4], [3.7, 1.4, 8.3, 1.4], [3.7, 2.8, 4, 4.2], [7.7, 2.8, 4.3, 5.8], [0, 7, 3.7, 2.3],
    [0, 9.3, 3.7, 2.7], [3.7, 7, 1.9, 5], [5.6, 7, 2.1, 2.5], [5.6, 9.5, 2.1, 2.5], [7.7, 8.6, 4.3, 3.4],
  ],
];

interface Look {
  main: string;
  second: string;
  third: string;
  bg: string;
  ink: string;
}
/** Draws upright, centred on (0, 0), in a box `w` wide and `h` high. */
type Item = (ctx: CanvasRenderingContext2D, w: number, h: number, look: Look, rand: Rand) => void;

function placeRandom(seed: number, a: number, b: number): Rand {
  let hash = seed ^ Math.imul(a + 1013, 0x9e3779b1) ^ Math.imul(b + 2017, 0x85ebca6b);
  hash = Math.imul(hash ^ (hash >>> 15), 0x2c1b3c6d);
  return createRandom((hash ^ (hash >>> 13)) >>> 0);
}

function box(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, radius: number, color: string) {
  const r = Math.min(radius, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
  ctx.fillStyle = color;
  ctx.fill();
}

function shape(ctx: CanvasRenderingContext2D, color: string, points: readonly (readonly [number, number])[]) {
  ctx.fillStyle = color;
  ctx.beginPath();
  points.forEach(([x, y], i) => (i === 0 ? ctx.moveTo(x, y) : ctx.lineTo(x, y)));
  ctx.closePath();
  ctx.fill();
}

function disc(ctx: CanvasRenderingContext2D, x: number, y: number, r: number, color: string) {
  ctx.fillStyle = color;
  ctx.beginPath();
  ctx.arc(x, y, r, 0, TAU);
  ctx.fill();
}

function line(ctx: CanvasRenderingContext2D, color: string, width: number, points: readonly (readonly [number, number])[]) {
  ctx.strokeStyle = color;
  ctx.lineWidth = width;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  ctx.beginPath();
  points.forEach(([x, y], i) => (i === 0 ? ctx.moveTo(x, y) : ctx.lineTo(x, y)));
  ctx.stroke();
}

const pencil: Item = (ctx, w, h, look) => {
  const t = Math.min(w * 0.72, h * 0.12);
  const top = -h / 2;
  const cone = t * 1.45;
  box(ctx, -t / 2, h / 2 - t * 0.85, t, t * 0.85, t * 0.28, look.second);
  box(ctx, -t / 2, h / 2 - t * 1.45, t, t * 0.55, 0, look.ink);
  ctx.fillStyle = look.bg;
  ctx.fillRect(-t / 2, h / 2 - t * 1.22, t, t * 0.08);
  const from = top + cone;
  const length = h / 2 - t * 1.52 - from;
  ctx.fillStyle = look.main;
  ctx.fillRect(-t / 2, from, t, length);
  ctx.fillStyle = look.third;
  ctx.fillRect(-t * 0.2, from, t * 0.1, length);
  ctx.fillRect(t * 0.12, from, t * 0.1, length);
  shape(ctx, look.ink, [[-t / 2, from], [0, top], [t / 2, from]]);
  shape(ctx, look.bg, [[-t * 0.42, from - t * 0.05], [-t * 0.17, top + cone * 0.42], [t * 0.17, top + cone * 0.42], [t * 0.42, from - t * 0.05]]);
};

const ruler: Item = (ctx, w, h, look) => {
  const t = Math.min(w * 0.86, h * 0.16);
  box(ctx, -t / 2, -h / 2, t, h, t * 0.12, look.main);
  const marks = Math.max(8, Math.round(h / (t * 0.19)));
  ctx.fillStyle = look.third;
  for (let i = 1; i < marks; i++) {
    const long = i % 10 === 0 ? 0.56 : i % 5 === 0 ? 0.42 : 0.24;
    ctx.fillRect(-t / 2, -h / 2 + (i * h) / marks - t * 0.022, t * long, t * 0.045);
  }
  disc(ctx, t * 0.22, h / 2 - t * 0.32, t * 0.11, look.bg);
};

const pen: Item = (ctx, w, h, look) => {
  const t = Math.min(w * 0.62, h * 0.1);
  shape(ctx, look.ink, [[-t * 0.36, -h / 2 + t * 1.3], [-t * 0.07, -h / 2], [t * 0.07, -h / 2], [t * 0.36, -h / 2 + t * 1.3]]);
  box(ctx, -t / 2, -h / 2 + t * 1.3, t, h * 0.56, t * 0.15, look.main);
  box(ctx, -t * 0.58, -h * 0.02, t * 1.16, h * 0.52, t * 0.32, look.second);
  box(ctx, t * 0.12, h * 0.1, t * 0.22, h * 0.34, t * 0.1, contrastingColor(look.second, [look.bg, look.ink]));
};

const brush: Item = (ctx, w, h, look) => {
  const t = Math.min(w * 0.8, h * 0.11);
  ctx.fillStyle = look.second;
  ctx.beginPath();
  ctx.moveTo(0, -h / 2);
  ctx.bezierCurveTo(t * 0.2, -h / 2 + t * 0.7, t * 0.62, -h / 2 + t * 1.1, t * 0.34, -h / 2 + t * 2);
  ctx.lineTo(-t * 0.34, -h / 2 + t * 2);
  ctx.bezierCurveTo(-t * 0.62, -h / 2 + t * 1.1, -t * 0.2, -h / 2 + t * 0.7, 0, -h / 2);
  ctx.fill();
  box(ctx, -t * 0.34, -h / 2 + t * 2.05, t * 0.68, t * 0.95, 0, look.ink);
  ctx.fillStyle = look.main;
  ctx.beginPath();
  ctx.moveTo(-t * 0.32, -h / 2 + t * 3.05);
  ctx.quadraticCurveTo(-t * 0.6, -h * 0.05, -t * 0.12, h / 2);
  ctx.lineTo(t * 0.12, h / 2);
  ctx.quadraticCurveTo(t * 0.6, -h * 0.05, t * 0.32, -h / 2 + t * 3.05);
  ctx.closePath();
  ctx.fill();
};

const scissors: Item = (ctx, w, h, look) => {
  const s = Math.min(w / 0.62, h) * 0.98;
  const pivot = s * 0.04;
  for (const side of [-1, 1]) {
    // Each blade runs through the pivot to the handle on the other side.
    shape(ctx, side < 0 ? look.ink : contrastingColor(look.bg, [look.third === look.bg ? look.ink : look.third, look.ink], 1.5), [
      [side * s * 0.13, -s * 0.5],
      [side * s * 0.035, -s * 0.42],
      [-side * s * 0.055, pivot + s * 0.03],
      [-side * s * 0.09, pivot + s * 0.13],
      [-side * s * 0.03, pivot + s * 0.13],
      [side * s * 0.06, pivot - s * 0.02],
    ]);
    ctx.strokeStyle = look.main;
    ctx.lineWidth = s * 0.075;
    ctx.beginPath();
    ctx.ellipse(-side * s * 0.16, pivot + s * 0.265, s * 0.1, s * 0.155, side * 0.32, 0, TAU);
    ctx.stroke();
  }
  disc(ctx, 0, pivot, s * 0.032, look.bg);
};

const clip: Item = (ctx, w, h, look) => {
  const s = Math.min(w / 0.46, h) * 0.84;
  const a = s * 0.2;
  ctx.strokeStyle = look.main;
  ctx.lineWidth = s * 0.06;
  ctx.lineCap = 'round';
  ctx.beginPath();
  ctx.moveTo(a * 0.45, -s * 0.18);
  ctx.lineTo(a * 0.45, s * 0.2);
  ctx.arc(-a * 0.05, s * 0.2, a * 0.5, 0, Math.PI);
  ctx.lineTo(-a * 0.55, -s * 0.28);
  ctx.arc(a * 0.2, -s * 0.28, a * 0.75, Math.PI, 0);
  ctx.lineTo(a * 0.95, s * 0.28);
  ctx.arc(-a * 0.05, s * 0.28, a, 0, Math.PI);
  ctx.lineTo(-a * 1.05, -s * 0.12);
  ctx.stroke();
};

const eraser: Item = (ctx, w, h, look) => {
  const tall = Math.min(h * 0.86, w * 1.75);
  const wide = Math.min(w * 0.82, tall * 0.62);
  box(ctx, -wide / 2, -tall / 2, wide, tall, wide * 0.2, look.second);
  ctx.fillStyle = look.main;
  ctx.fillRect(-wide * 0.54, -tall * 0.2, wide * 1.08, tall * 0.7);
  ctx.fillStyle = look.third;
  ctx.fillRect(-wide * 0.54, -tall * 0.06, wide * 1.08, tall * 0.09);
  ctx.fillRect(-wide * 0.54, tall * 0.33, wide * 1.08, tall * 0.09);
};

const marker: Item = (ctx, w, h, look) => {
  const t = Math.min(w * 0.6, h * 0.24);
  shape(ctx, look.second, [[-t * 0.18, -h * 0.36], [-t * 0.18, -h * 0.44], [t * 0.18, -h * 0.47], [t * 0.18, -h * 0.36]]);
  shape(ctx, look.ink, [[-t * 0.46, -h * 0.24], [-t * 0.24, -h * 0.36], [t * 0.24, -h * 0.36], [t * 0.46, -h * 0.24]]);
  box(ctx, -t / 2, -h * 0.24, t, h * 0.7, t * 0.16, look.main);
  ctx.fillStyle = look.third;
  ctx.fillRect(-t / 2, -h * 0.06, t, h * 0.26);
};

const notebook: Item = (ctx, w, h, look, rand) => {
  const tall = Math.min(h * 0.93, w * 1.36);
  const wide = Math.min(w * 0.93, tall * 0.78);
  const style = rand();
  box(ctx, -wide / 2, -tall / 2, wide, tall, wide * 0.06, look.main);
  ctx.fillStyle = look.third;
  if (style < 0.5) {
    // Ring binding and a title label
    for (let i = 0; i < 9; i++) {
      const y = -tall * 0.42 + (i * tall * 0.84) / 8;
      disc(ctx, -wide * 0.4, y, wide * 0.03, look.bg);
      line(ctx, look.ink === look.main ? look.bg : look.ink, wide * 0.028, [[-wide * 0.54, y], [-wide * 0.41, y]]);
    }
    box(ctx, -wide * 0.16, -tall * 0.3, wide * 0.5, tall * 0.2, wide * 0.02, contrastingColor(look.main, [look.bg, look.second]));
    line(ctx, look.main, wide * 0.025, [[-wide * 0.06, -tall * 0.23], [wide * 0.24, -tall * 0.23]]);
    line(ctx, look.main, wide * 0.025, [[-wide * 0.06, -tall * 0.17], [wide * 0.12, -tall * 0.17]]);
  } else {
    // Cloth spine, elastic band and a ribbon
    ctx.fillStyle = contrastingColor(look.main, [look.second, look.bg]);
    ctx.fillRect(-wide / 2, -tall / 2, wide * 0.16, tall);
    ctx.fillRect(wide * 0.32, -tall / 2, wide * 0.05, tall);
    disc(ctx, wide * 0.08, -tall * 0.08, wide * 0.15, look.third);
    disc(ctx, wide * 0.08, -tall * 0.08, wide * 0.09, look.main);
  }
};

const setSquare: Item = (ctx, w, h, look) => {
  const s = Math.min(w, h) * 0.94;
  ctx.fillStyle = look.main;
  ctx.beginPath();
  ctx.moveTo(-s / 2, -s / 2);
  ctx.lineTo(-s / 2, s / 2);
  ctx.lineTo(s / 2, s / 2);
  ctx.closePath();
  ctx.moveTo(-s * 0.3, -s * 0.02);
  ctx.lineTo(s * 0.02, s * 0.3);
  ctx.lineTo(-s * 0.3, s * 0.3);
  ctx.closePath();
  ctx.fill('evenodd');
  ctx.fillStyle = look.third;
  for (let i = 1; i < 16; i++) {
    const long = i % 5 === 0 ? 0.09 : 0.05;
    ctx.fillRect(-s / 2 + (i * s) / 18, s / 2 - s * long, s * 0.012, s * long);
  }
};

const tape: Item = (ctx, w, h, look) => {
  const r = Math.min(w, h) * 0.42;
  shape(ctx, look.second, [[0, -r], [r * 1.12, -r], [r * 1.04, -r * 0.88], [r * 1.12, -r * 0.76], [r * 1.04, -r * 0.62], [0, -r * 0.6]]);
  disc(ctx, 0, 0, r, look.main);
  ctx.strokeStyle = look.third;
  ctx.lineWidth = r * 0.05;
  ctx.beginPath();
  ctx.arc(0, 0, r * 0.82, 0, TAU);
  ctx.stroke();
  disc(ctx, 0, 0, r * 0.62, look.second);
  disc(ctx, 0, 0, r * 0.47, look.bg);
};

const stickyNotes: Item = (ctx, w, h, look) => {
  const s = Math.min(w, h) * 0.84;
  box(ctx, -s * 0.44, -s * 0.44, s, s, 0, look.second);
  shape(ctx, look.main, [[-s * 0.54, -s * 0.54], [s * 0.46, -s * 0.54], [s * 0.46, s * 0.2], [s * 0.2, s * 0.46], [-s * 0.54, s * 0.46]]);
  shape(ctx, look.third, [[s * 0.46, s * 0.2], [s * 0.2, s * 0.2], [s * 0.2, s * 0.46]]);
  for (const [y, to] of [[-0.3, 0.26], [-0.12, 0.3], [0.06, 0.02]]) line(ctx, look.third, s * 0.04, [[-s * 0.36, s * y], [s * to, s * y]]);
};

const pushPin: Item = (ctx, w, h, look) => {
  const s = Math.min(w, h) * 0.86;
  line(ctx, look.ink, s * 0.055, [[0, s * 0.12], [0, s * 0.5]]);
  box(ctx, -s * 0.27, -s * 0.5, s * 0.54, s * 0.16, s * 0.07, look.main);
  shape(ctx, look.main, [[-s * 0.16, -s * 0.36], [s * 0.16, -s * 0.36], [s * 0.21, s * 0.02], [-s * 0.21, s * 0.02]]);
  box(ctx, -s * 0.33, -s * 0.01, s * 0.66, s * 0.15, s * 0.07, look.main);
  line(ctx, look.third, s * 0.05, [[-s * 0.07, -s * 0.28], [-s * 0.09, -s * 0.06]]);
};

const binderClip: Item = (ctx, w, h, look) => {
  const s = Math.min(w, h) * 0.86;
  ctx.strokeStyle = look.ink;
  ctx.lineWidth = s * 0.06;
  ctx.lineJoin = 'round';
  ctx.beginPath();
  ctx.moveTo(-s * 0.14, 0);
  ctx.quadraticCurveTo(-s * 0.06, -s * 0.2, -s * 0.15, -s * 0.36);
  ctx.quadraticCurveTo(0, -s * 0.62, s * 0.15, -s * 0.36);
  ctx.quadraticCurveTo(s * 0.06, -s * 0.2, s * 0.14, 0);
  ctx.stroke();
  shape(ctx, look.main, [[-s * 0.24, -s * 0.06], [s * 0.24, -s * 0.06], [s * 0.46, s * 0.4], [-s * 0.46, s * 0.4]]);
  box(ctx, -s * 0.5, s * 0.34, s, s * 0.14, s * 0.07, look.main);
};

const sharpener: Item = (ctx, w, h, look) => {
  const s = Math.min(w, h) * 0.82;
  box(ctx, -s * 0.36, -s * 0.48, s * 0.72, s * 0.96, s * 0.08, look.main);
  shape(ctx, look.bg, [[-s * 0.2, s * 0.48], [s * 0.2, s * 0.48], [s * 0.06, -s * 0.1], [-s * 0.06, -s * 0.1]]);
  ctx.save();
  ctx.rotate(0.24);
  box(ctx, -s * 0.12, -s * 0.36, s * 0.26, s * 0.7, 0, look.third === look.bg ? look.ink : look.third);
  disc(ctx, 0, 0, s * 0.055, look.bg);
  ctx.restore();
};

// Sorted by how much they say "desk": with no variety only the first of each group is used.
const LONG_ITEMS = [pencil, ruler, pen, brush];
const TALL_ITEMS = [clip, marker, eraser];
const SMALL_ITEMS = [pushPin, binderClip, sharpener, tape];
const SQUARE_ITEMS = [stickyNotes, tape, setSquare];
const LARGE_ITEMS = [notebook, notebook, setSquare];

function itemsFor(short: number, long: number): readonly Item[] {
  const aspect = long / short;
  if (aspect >= 3.6) return LONG_ITEMS;
  if (short >= 3.3 && aspect >= 1.65) return [scissors];
  if (aspect >= 2) return TALL_ITEMS;
  if (short >= 4.2 && aspect >= 1.2) return LARGE_ITEMS;
  if (short >= 3) return SQUARE_ITEMS;
  return aspect >= 1.4 ? [eraser] : SMALL_ITEMS;
}

// scheme-mode: semantic — bg desk, foreground colours for the tools
export const stationeryFlatlay: PatternGenerator = {
  name: 'stationery-flatlay',
  displayName: 'Stationery Flatlay',
  description:
    'Desk tools laid out neatly at right angles, seen from above: pencils, rulers, pens, scissors, paper clips, erasers, push pins, tape, notebooks and sticky notes. Tidy office and school supplies.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const itemSize = getParam(options, paramDefs, 'itemSize');
    const variety = getParam(options, paramDefs, 'varietyMix');
    const mess = 1 - getParam(options, paramDefs, 'neatness');
    const granularity = getParam(options, paramDefs, 'granularity');
    const seed = Math.floor(rand() * 4294967296);

    const visible = fgColors.filter((color) => contrastRatio(color, bg) >= 1.4);
    const pool = visible.length > 0 ? visible : fgColors;
    const ink = pool.reduce((best, color) => (contrastRatio(color, bg) > contrastRatio(best, bg) ? color : best));
    // Metal and lead stay one colour, so the tools read as one set.
    const paints = pool.length > 2 ? withoutColor(pool, ink) : pool;

    const board = (0.72 * itemSize * Math.min(width, height)) / granularity;
    const unit = board / BOARD;
    const start = placeRandom(seed, 0, 0);
    const [originX, originY] = [(start() - 0.5) * board, (start() - 0.5) * board];
    const cols = Math.ceil(width / 2 / board) + 2;
    const rows = Math.ceil(height / 2 / board) + 1;

    for (let col = -cols; col <= cols; col++) {
      // Neighbouring columns are shifted, so no line runs across the whole desk.
      const slide = placeRandom(seed, col, 7777)() * board;
      for (let row = -rows - 1; row <= rows; row++) {
        const random = placeRandom(seed, col, row);
        const cells = BOARDS[Math.floor(random() * BOARDS.length)];
        const [mirrorX, mirrorY, swap] = [random() < 0.5, random() < 0.5, random() < 0.5];
        const left = width / 2 + originX + col * board;
        const top = height / 2 + originY + row * board + slide;
        cells.forEach((cell, index) => {
          let [x, y, w, h] = cell;
          if (mirrorX) x = BOARD - x - w;
          if (mirrorY) y = BOARD - y - h;
          if (swap) [x, y, w, h] = [y, x, h, w];
          const own = placeRandom(seed, col * 64 + index, row * 64 + 5);
          const [kindRoll, mainRoll, secondRoll, thirdRoll, flipRoll, turnRoll, dxRoll, dyRoll] = Array.from({ length: 8 }, own);
          const cx = left + (x + w / 2) * unit;
          const cy = top + (y + h / 2) * unit;
          const reach = Math.max(w, h) * unit;
          if (cx < -reach || cx > width + reach || cy < -reach || cy > height + reach) return;

          const choices = itemsFor(Math.min(w, h), Math.max(w, h));
          const kinds = Math.max(1, Math.round(variety * choices.length));
          const item = choices[Math.floor(kindRoll * kinds)];
          const main = paints[Math.floor(mainRoll * paints.length)];
          const others = paints.filter((color) => contrastRatio(color, main) >= 1.35);
          const pick = (roll: number) => (others.length > 0 ? others[Math.floor(roll * others.length)] : lerpColor(bg, main, 0.4));
          const look: Look = { main, second: pick(secondRoll), third: contrastingColor(main, [pick(thirdRoll), bg, ink], 1.35), bg, ink };
          ctx.save();
          ctx.translate(cx + (dxRoll - 0.5) * mess * unit * 3, cy + (dyRoll - 0.5) * mess * unit * 3);
          ctx.rotate((w > h ? Math.PI / 2 : 0) + (flipRoll < 0.5 ? Math.PI : 0) + (turnRoll - 0.5) * mess * 1.5);
          item(ctx, (Math.min(w, h) - 0.42) * unit, (Math.max(w, h) - 0.6) * unit, look, own);
          ctx.restore();
        });
      }
    }
  },
};
