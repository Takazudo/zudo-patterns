import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { createRandom, getParam, getStaticParamKeys, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { forkRand, type Point, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { key: 'lineHeight', label: 'Line Height', type: 'slider', min: 0.75, max: 1.6, step: 0.05, defaultValue: 1 },
  { key: 'slant', label: 'Slant', type: 'slider', min: -0.2, max: 0.7, step: 0.05, defaultValue: 0.3 },
  { key: 'looseness', label: 'Looseness', type: 'slider', min: 0, max: 1, step: 0.05, defaultValue: 0.45 },
  granularityParam({ min: 0.9 }),
];

type Ctx = CanvasRenderingContext2D;

/**
 * Invented letters. Units are x-heights, the baseline is y = 0 and up is negative.
 * Each starts at the baseline, and its last point is where the next letter begins.
 */
interface Glyph {
  points: [number, number][];
  /** A stroke added after the word, such as a long bar. */
  extra?: [number, number][];
}
// Shapes that resemble pen movement but no real letter: a true alphabet here would spell words by accident.
const SHORT: Glyph[] = [
  { points: [[0.42, -0.5], [0.72, -1], [0.44, -1.22], [0.16, -0.66], [0.4, -0.04], [0.8, -0.1]] }, // loop
  { points: [[0.3, -0.42], [0.5, -0.72], [0.3, -0.84], [0.14, -0.4], [0.36, 0], [0.84, -0.6], [1.06, -1.2], [0.78, -1.42], [0.56, -0.7], [0.82, 0], [1.3, -0.9], [1.5, -1.7], [1.2, -1.96], [1.02, -1], [1.3, 0], [1.7, -0.12]] }, // growing coil
  { points: [[0.24, -0.4], [0.5, -0.02], [0.78, -0.46], [1.04, -0.04], [1.3, -0.3]] }, // ripple
  { points: [[0.26, -1.24], [0.4, -0.04], [0.62, -0.8], [0.76, -0.04], [0.92, -0.5], [1.06, -0.06], [1.24, -0.12]] }, // falling spikes
  { points: [[0.24, -1.02], [0.62, -1.2], [0.86, -0.08], [1.1, -1.3], [1.5, -1.24], [1.66, -0.1], [2, -0.2]] }, // wide arches
  { points: [[0.3, -0.34], [0.8, -0.24], [1.3, -0.4], [1.7, -0.24]] }, // hurried line
  { points: [[0.3, -0.62], [0.42, -0.1], [0.66, -0.98], [0.8, -0.14], [1.06, -1.4], [1.2, -0.06], [1.44, -0.16]] }, // climbing spikes
];
const TALL: Glyph[] = [
  { points: [[0.6, -1.1], [0.94, -2.2], [0.6, -2.62], [0.3, -1.7], [0.34, -0.3], [0.66, 0], [1, -0.16]] }, // tall loop
  { points: [[0.5, -0.9], [0.7, -1.7], [0.42, -1.86], [0.26, -0.9], [0.46, -0.1], [0.9, -1.2], [1.24, -2.5], [0.9, -2.8], [0.68, -1.5], [0.84, -0.06], [1.24, -0.14]] }, // two loops, rising
  { points: [[0.5, -1.2], [1.1, -2.3], [0.7, -2.7], [0.28, -2.3], [0.62, -1.3], [0.4, -0.1], [0.96, -0.16]] }, // hooked stem
  { points: [[0.34, -1.9], [0.5, -0.1], [0.78, -1.3], [0.92, -0.06], [1.26, -0.14]], extra: [[-0.4, -2.5], [1.2, -2.76], [3, -2.5]] }, // stems under a long bar
];
const DEEP: Glyph[] = [
  { points: [[0.4, -0.5], [0.56, 0.9], [0.24, 1.66], [0.02, 1.2], [0.56, 0.24], [1.1, -0.22]] }, // deep loop
  { points: [[0.44, -0.6], [0.62, 0.9], [0.24, 1.56], [0, 1.1], [0.5, 0.5], [1, 0.9], [0.8, 1.3], [0.56, 0.9], [1.2, -0.2]] }, // double tail
  { points: [[0.7, -1.2], [1, -2.2], [0.72, -2.56], [0.5, -1.4], [0.42, 0.9], [0.16, 1.5], [0, 1.1], [0.46, 0.2], [1.2, -0.2]] }, // long loop
];

interface Word {
  width: number;
  strokes: Point[][];
}

function writeWord(random: Rand, letters: number, looseness: number): Word {
  const wander = (amount: number) => (random() * 2 - 1) * amount * looseness;
  const main: Point[] = [{ x: -0.3, y: -0.12 }, { x: 0, y: 0 }];
  const extras: Point[][] = [];
  let x = 0;
  let lastWasLong = false;
  for (let i = 0; i < letters; i++) {
    const roll = random();
    const long: boolean = !lastWasLong && (i === 0 ? roll < 0.6 : roll < 0.36);
    const set = long ? (random() < 0.62 ? TALL : DEEP) : SHORT;
    lastWasLong = long;
    const glyph = set[Math.floor(random() * set.length)];
    const wide = 0.92 + looseness * 0.35 + wander(0.35);
    const tall = 1 + wander(0.28);
    const place = ([px, py]: [number, number]): Point => ({ x: x + px * wide + wander(0.05), y: py * tall + wander(0.07) });
    main.push(...glyph.points.map(place));
    if (glyph.extra) extras.push(glyph.extra.map(place));
    x += glyph.points[glyph.points.length - 1][0] * wide;
  }
  // The last letter runs out into a longer tail.
  const tail = 0.35 + random() * 0.5 * (0.4 + looseness);
  main.push({ x: x + tail, y: -0.3 - random() * 0.4 });
  return { width: x + tail, strokes: [main, ...extras] };
}

/** A paragraph's closing flourish: loops that shrink into a long underline. */
function flourish(random: Rand, looseness: number): Word {
  const size = 0.8 + random() * 0.5 + looseness * 0.4;
  const points: Point[] = [{ x: 0, y: -0.2 }];
  let x = 0;
  for (let i = 0; i < 3; i++) {
    const r = size * (1 - i * 0.24);
    points.push({ x: x + r, y: -r * 0.9 }, { x: x + r * 0.7, y: -r * 1.5 }, { x: x + r * 0.2, y: -r * 0.7 }, { x: x + r * 0.8, y: 0.1 });
    x += r * 0.95;
  }
  points.push({ x: x + 2, y: -0.35 }, { x: x + 4.2, y: -0.1 });
  return { width: x + 4.2, strokes: [points] };
}

function traceSmooth(ctx: Ctx, points: Point[], dx: number, dy: number): void {
  ctx.moveTo(points[0].x + dx, points[0].y + dy);
  for (let i = 0; i < points.length - 1; i++) {
    const p0 = points[Math.max(0, i - 1)];
    const p1 = points[i];
    const p2 = points[i + 1];
    const p3 = points[Math.min(points.length - 1, i + 2)];
    ctx.bezierCurveTo(
      p1.x + (p2.x - p0.x) / 5.2 + dx,
      p1.y + (p2.y - p0.y) / 5.2 + dy,
      p2.x - (p3.x - p1.x) / 5.2 + dx,
      p2.y - (p3.y - p1.y) / 5.2 + dy,
      p2.x + dx,
      p2.y + dy,
    );
  }
}

/** Copies side by side along the nib's angle give the thick and thin strokes of a broad pen. */
const NIB_STEPS = 6;
function penStroke(ctx: Ctx, strokes: Point[][], nib: number): void {
  ctx.lineWidth = nib * 0.46;
  ctx.beginPath();
  for (let i = 0; i < NIB_STEPS; i++) {
    const t = (i / (NIB_STEPS - 1) - 0.5) * nib;
    for (const points of strokes) traceSmooth(ctx, points, t * 0.8, -t * 0.6);
  }
  ctx.stroke();
}

interface Line {
  y: number;
  /** x-height. */
  size: number;
  kind: 'heading' | 'full' | 'last';
  color: string;
  accent: string;
  random: Rand;
}

// scheme-mode: semantic — each paragraph has an ink colour, with a second one for its heading
export const asemicHandwritingLines: PatternGenerator = {
  name: 'asemic-handwriting-lines',
  displayName: 'Asemic Handwriting Lines',
  description:
    'Lines of flowing invented cursive that say nothing: pen-written loops, ascenders, crossed stems, word gaps, big headings and paragraph ends, like a page from an unreadable letter',
  paramDefs,
  generate(ctx: Ctx, options: PatternOptions) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { fgColors } = setupPatternRender(ctx, options);
    const lineHeight = getParam(options, paramDefs, 'lineHeight');
    const slant = getParam(options, paramDefs, 'slant');
    const looseness = getParam(options, paramDefs, 'looseness');
    const granularity = getParam(options, paramDefs, 'granularity');

    const seed = Math.floor(forkRand(rand)() * 4294967296);
    const page = createRandom(seed);
    const phase = page();
    const tilt = -0.02 - page() * 0.05;
    const unit = Math.min(width, height) / granularity;
    // The tilted page has to reach into the corners of the canvas.
    const halfW = width / 2 / unit;
    const halfH = height / 2 / unit;
    const reachX = halfW + halfH * Math.sin(-tilt) + 0.1;
    const reachY = halfH + halfW * Math.sin(-tilt) + 0.25;
    const pitch = 0.165 * lineHeight;
    const xHeight = 0.046;

    // A paragraph takes six line pitches: a double-height heading, body lines, a short last line and a gap.
    const paragraph = pitch * 6;
    const count = Math.ceil(reachY / paragraph) + 1;
    const lines: Line[] = [];
    for (let p = -count; p <= count; p++) {
      const random = createRandom((seed + Math.imul(p + 512, 0x9e3779b1)) >>> 0);
      const first = Math.floor(random() * fgColors.length);
      const color = fgColors[first];
      const accent = fgColors[(first + 1 + Math.floor(random() * 2)) % fgColors.length];
      const top = (p - phase) * paragraph;
      const add = (row: number, size: number, kind: Line['kind'], ink: string) =>
        lines.push({
          y: top + row * pitch,
          size,
          kind,
          color: ink,
          accent,
          random: createRandom(Math.floor(random() * 4294967296)),
        });
      add(1, xHeight * 2.3, 'heading', accent);
      add(2.4, xHeight, 'full', color);
      add(3.4, xHeight, 'full', color);
      add(4.4, xHeight, 'last', color);
    }

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.rotate(tilt);
    ctx.scale(unit, unit);
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    for (const { y, size, kind, color, accent, random } of lines) {
      if (y < -reachY || y > reachY + size) continue;
      const reach = reachX / size;
      const nib = kind === 'heading' ? 0.27 : 0.23;
      const place = (word: Word, x: number, ink: string) => {
        if (x > reach + 3 || x + word.width < -reach - 3) return;
        ctx.save();
        ctx.scale(size, size);
        ctx.translate(x, y / size);
        ctx.transform(1, 0, -slant, 1, 0, 0);
        ctx.strokeStyle = ink;
        penStroke(ctx, word.strokes, nib);
        ctx.restore();
      };
      const rightward = createRandom(Math.floor(random() * 4294967296));
      const leftward = createRandom(Math.floor(random() * 4294967296));
      const start = random() - 0.5;
      const letters = (own: Rand) => 2 + Math.floor(own() * 4);
      const gap = (own: Rand) => 0.95 + own() * 0.35 + looseness * 0.3;

      if (kind === 'last') {
        // The paragraph ends somewhere left or right of the middle.
        const end = (start * 0.7) / xHeight;
        place(flourish(rightward, looseness), end, accent);
        for (let x = end - 1; x > -reach; ) {
          const word = writeWord(leftward, letters(leftward), looseness);
          x -= word.width;
          place(word, x, color);
          x -= gap(leftward);
        }
        continue;
      }
      const from = kind === 'heading' ? (-0.4 + start * 0.9) / size : start * 4;
      for (let x = from; x < reach; ) {
        const word = writeWord(rightward, letters(rightward) + (kind === 'heading' ? 1 : 0), looseness);
        place(word, x, color);
        x += word.width + gap(rightward);
      }
      if (kind === 'heading') continue;
      for (let x = from - gap(leftward); x > -reach; ) {
        const word = writeWord(leftward, letters(leftward), looseness);
        x -= word.width;
        place(word, x, color);
        x -= gap(leftward);
      }
    }
    ctx.restore();
  },
};
