import type { ParamDef, PatternGenerator } from '@takazudo/zudo-patterns-sdk';
import {
  contrastRatio,
  createRandom,
  getParam,
  getStaticParamKeys,
  lerpColor,
  randomizeDefaults,
} from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'stampSize', label: 'Stamp Size', min: 10, max: 36, step: 1, defaultValue: 21 },
  { type: 'slider', key: 'sceneMix', label: 'Scene Variety', min: 0, max: 1, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'postmarks', label: 'Postmarks', min: 0, max: 1, step: 0.05, defaultValue: 0.18 },
  granularityParam({ min: 0.6 }),
];

const TAU = Math.PI * 2;
const SHEET = 4;

type Cell = readonly [x: number, y: number, w: number, h: number];
/** Ways to fill a 4 x 4 part of the album page with large, wide, tall and small stamps. */
const SHEETS: readonly (readonly Cell[])[] = [
  [[0, 0, 2, 2], [2, 0, 1, 1], [3, 0, 1, 2], [2, 1, 1, 1], [0, 2, 1, 1], [1, 2, 2, 1], [3, 2, 1, 1], [0, 3, 2, 1], [2, 3, 1, 1], [3, 3, 1, 1]],
  [[0, 0, 1, 1], [1, 0, 2, 1], [3, 0, 1, 1], [0, 1, 1, 2], [1, 1, 1, 1], [2, 1, 2, 2], [1, 2, 1, 1], [0, 3, 1, 1], [1, 3, 1, 1], [2, 3, 2, 1]],
  [[0, 0, 1, 2], [1, 0, 1, 1], [2, 0, 1, 1], [3, 0, 1, 1], [1, 1, 2, 2], [3, 1, 1, 2], [0, 2, 1, 1], [0, 3, 2, 1], [2, 3, 1, 1], [3, 3, 1, 1]],
];

interface Look {
  sky: string;
  a: string;
  b: string;
  c: string;
}
/** Draws inside a clipped panel whose top left is (0, 0). */
type Scene = (ctx: CanvasRenderingContext2D, w: number, h: number, look: Look, rand: Rand) => void;

function placeRandom(seed: number, a: number, b: number): Rand {
  let hash = seed ^ Math.imul(a + 1019, 0x9e3779b1) ^ Math.imul(b + 2027, 0x85ebca6b);
  hash = Math.imul(hash ^ (hash >>> 15), 0x2c1b3c6d);
  return createRandom((hash ^ (hash >>> 13)) >>> 0);
}

function disc(ctx: CanvasRenderingContext2D, x: number, y: number, r: number, color: string) {
  ctx.fillStyle = color;
  ctx.beginPath();
  ctx.arc(x, y, r, 0, TAU);
  ctx.fill();
}

function shape(ctx: CanvasRenderingContext2D, color: string, points: readonly (readonly [number, number])[]) {
  ctx.fillStyle = color;
  ctx.beginPath();
  points.forEach(([x, y], i) => (i === 0 ? ctx.moveTo(x, y) : ctx.lineTo(x, y)));
  ctx.closePath();
  ctx.fill();
}

function waves(ctx: CanvasRenderingContext2D, w: number, h: number, from: number, color: string, crest: string) {
  ctx.fillStyle = color;
  ctx.fillRect(0, from, w, h - from);
  ctx.strokeStyle = crest;
  ctx.lineWidth = Math.min(w, h) * 0.03;
  ctx.lineCap = 'round';
  const step = Math.min(w, h) * 0.24;
  for (let row = 0; row < 2; row++) {
    const y = from + (h - from) * (0.36 + row * 0.36);
    ctx.beginPath();
    for (let x = -step * (row * 0.5); x < w; x += step) {
      ctx.moveTo(x, y);
      ctx.quadraticCurveTo(x + step * 0.25, y - step * 0.22, x + step * 0.5, y);
    }
    ctx.stroke();
  }
}

const mountain: Scene = (ctx, w, h, { a, b, c, sky }, rand) => {
  const s = Math.min(w, h);
  const peak = w * (0.4 + rand() * 0.2);
  disc(ctx, w * 0.76, h * 0.27, s * 0.13, b);
  shape(ctx, c, [[w * 0.45, h], [w * 0.86, h * 0.45], [w * 1.4, h]]);
  shape(ctx, a, [[peak - s * 0.75, h], [peak, h * 0.24], [peak + s * 0.75, h]]);
  const slope = (s * 0.75) / (h * 0.76);
  const snow = h * 0.17;
  shape(ctx, sky, [
    [peak, h * 0.24],
    [peak + snow * slope, h * 0.24 + snow],
    [peak + snow * slope * 0.4, h * 0.24 + snow * 0.72],
    [peak, h * 0.24 + snow * 1.15],
    [peak - snow * slope * 0.4, h * 0.24 + snow * 0.72],
    [peak - snow * slope, h * 0.24 + snow],
  ]);
};

const boat: Scene = (ctx, w, h, { a, b, c, sky }) => {
  const s = Math.min(w, h);
  const x = w * 0.5;
  const y = h * 0.68;
  shape(ctx, b, [[x - s * 0.04, h * 0.14], [x - s * 0.04, y - s * 0.12], [x - s * 0.34, y - s * 0.12]]);
  shape(ctx, c, [[x + s * 0.03, h * 0.24], [x + s * 0.03, y - s * 0.12], [x + s * 0.27, y - s * 0.12]]);
  shape(ctx, a, [[x - s * 0.36, y - s * 0.07], [x + s * 0.4, y - s * 0.07], [x + s * 0.24, y + s * 0.12], [x - s * 0.26, y + s * 0.12]]);
  waves(ctx, w, h, y + s * 0.05, a, sky);
};

const flower: Scene = (ctx, w, h, { a, b, c }, rand) => {
  const s = Math.min(w, h);
  const y = h * 0.4;
  const petals = 5 + Math.floor(rand() * 4);
  ctx.strokeStyle = c;
  ctx.lineWidth = s * 0.05;
  ctx.beginPath();
  ctx.moveTo(w / 2, y);
  ctx.quadraticCurveTo(w * 0.46, h * 0.75, w / 2, h);
  ctx.stroke();
  ctx.fillStyle = c;
  for (const side of [-1, 1]) {
    ctx.beginPath();
    ctx.ellipse(w / 2 + side * s * 0.16, h * 0.82, s * 0.17, s * 0.07, side * -0.5, 0, TAU);
    ctx.fill();
  }
  ctx.fillStyle = a;
  for (let i = 0; i < petals; i++) {
    const angle = (i / petals) * TAU - Math.PI / 2;
    ctx.beginPath();
    ctx.ellipse(w / 2 + Math.cos(angle) * s * 0.17, y + Math.sin(angle) * s * 0.17, s * 0.15, (s * 0.46) / petals, angle, 0, TAU);
    ctx.fill();
  }
  disc(ctx, w / 2, y, s * 0.095, b);
};

const bird: Scene = (ctx, w, h, { a, b, c, sky }) => {
  const s = Math.min(w, h);
  const x = w * 0.5;
  const y = h * 0.48;
  shape(ctx, a, [[x - s * 0.2, y - s * 0.06], [x - s * 0.46, y + s * 0.06], [x - s * 0.44, y + s * 0.2], [x - s * 0.12, y + s * 0.16]]);
  ctx.fillStyle = a;
  ctx.beginPath();
  ctx.ellipse(x, y + s * 0.04, s * 0.27, s * 0.18, 0.12, 0, TAU);
  ctx.fill();
  disc(ctx, x + s * 0.2, y - s * 0.12, s * 0.14, a);
  shape(ctx, b, [[x + s * 0.32, y - s * 0.16], [x + s * 0.46, y - s * 0.09], [x + s * 0.32, y - s * 0.05]]);
  disc(ctx, x + s * 0.23, y - s * 0.14, s * 0.028, sky);
  ctx.fillStyle = b;
  ctx.beginPath();
  ctx.moveTo(x + s * 0.1, y);
  ctx.quadraticCurveTo(x - s * 0.1, y + s * 0.24, x - s * 0.3, y + s * 0.08);
  ctx.quadraticCurveTo(x - s * 0.1, y - s * 0.08, x + s * 0.1, y);
  ctx.fill();
  ctx.strokeStyle = c;
  ctx.lineWidth = s * 0.055;
  ctx.lineCap = 'round';
  ctx.beginPath();
  ctx.moveTo(0, h * 0.84);
  ctx.quadraticCurveTo(w * 0.5, y + s * 0.2, w, y + s * 0.3);
  ctx.stroke();
};

const lighthouse: Scene = (ctx, w, h, { a, b, c, sky }) => {
  const s = Math.min(w, h);
  const x = w * 0.42;
  const top = h * 0.3;
  const foot = h * 0.82;
  shape(ctx, b, [[x, top - s * 0.05], [w * 1.05, h * 0.04], [w * 1.05, h * 0.36]]);
  shape(ctx, a, [[x - s * 0.1, top], [x + s * 0.1, top], [x + s * 0.17, foot], [x - s * 0.17, foot]]);
  for (const t of [0.22, 0.62]) {
    const [y0, y1] = [top + (foot - top) * t, top + (foot - top) * (t + 0.2)];
    const [w0, w1] = [s * (0.1 + 0.07 * t), s * (0.1 + 0.07 * (t + 0.2))];
    shape(ctx, sky, [[x - w0, y0], [x + w0, y0], [x + w1, y1], [x - w1, y1]]);
  }
  ctx.fillStyle = a;
  ctx.fillRect(x - s * 0.14, top - s * 0.03, s * 0.28, s * 0.05);
  ctx.fillRect(x - s * 0.07, top - s * 0.14, s * 0.14, s * 0.12);
  shape(ctx, a, [[x - s * 0.12, top - s * 0.13], [x, top - s * 0.24], [x + s * 0.12, top - s * 0.13]]);
  waves(ctx, w, h, foot, c, sky);
};

const balloon: Scene = (ctx, w, h, { a, b, c }) => {
  const s = Math.min(w, h);
  const y = h * 0.38;
  const r = s * 0.28;
  ctx.save();
  ctx.beginPath();
  ctx.moveTo(w / 2 - r * 0.32, y + r * 1.3);
  ctx.bezierCurveTo(w / 2 - r * 0.6, y + r * 0.8, w / 2 - r, y + r * 0.6, w / 2 - r, y);
  ctx.arc(w / 2, y, r, Math.PI, 0);
  ctx.bezierCurveTo(w / 2 + r, y + r * 0.6, w / 2 + r * 0.6, y + r * 0.8, w / 2 + r * 0.32, y + r * 1.3);
  ctx.closePath();
  ctx.fillStyle = a;
  ctx.fill();
  ctx.clip();
  ctx.fillStyle = b;
  ctx.beginPath();
  ctx.ellipse(w / 2, y + r * 0.1, r * 0.4, r * 1.3, 0, 0, TAU);
  ctx.fill();
  ctx.restore();
  ctx.fillStyle = a;
  ctx.fillRect(w / 2 - r * 0.24, y + r * 1.55, r * 0.48, r * 0.36);
  disc(ctx, w * 0.14, h * 0.9, s * 0.17, c);
  disc(ctx, w * 0.32, h * 0.98, s * 0.17, c);
  disc(ctx, w * 0.86, h * 0.98, s * 0.2, c);
};

const night: Scene = (ctx, w, h, { a, b, c, sky }, rand) => {
  const s = Math.min(w, h);
  disc(ctx, w * 0.62, h * 0.36, s * 0.24, b);
  disc(ctx, w * 0.62 + s * 0.1, h * 0.36 - s * 0.05, s * 0.2, sky);
  for (let i = 0; i < 6; i++) disc(ctx, w * (0.08 + rand() * 0.34 + (i > 3 ? 0.5 : 0)), h * (0.1 + rand() * 0.42), s * 0.022, c);
  // Fir trees on a slope
  shape(ctx, a, [[0, h * 0.86], [w, h * 0.74], [w, h], [0, h]]);
  for (const [at, tall] of [[0.2, 0.44], [0.44, 0.32], [0.8, 0.4]]) {
    const foot = h * (0.88 - at * 0.1);
    for (let i = 0; i < 3; i++) {
      const y = foot - s * tall * (0.12 + i * 0.27);
      const half = s * tall * (0.34 - i * 0.08);
      shape(ctx, a, [[w * at - half, y], [w * at, y - s * tall * 0.44], [w * at + half, y]]);
    }
  }
};

const fish: Scene = (ctx, w, h, { a, b, c, sky }) => {
  const s = Math.min(w, h);
  const [x, y] = [w * 0.46, h * 0.5];
  shape(ctx, b, [[x + s * 0.2, y], [x + s * 0.46, y - s * 0.19], [x + s * 0.39, y], [x + s * 0.46, y + s * 0.19]]);
  ctx.fillStyle = a;
  ctx.beginPath();
  ctx.moveTo(x - s * 0.38, y);
  ctx.quadraticCurveTo(x - s * 0.06, y - s * 0.36, x + s * 0.27, y);
  ctx.quadraticCurveTo(x - s * 0.06, y + s * 0.36, x - s * 0.38, y);
  ctx.fill();
  ctx.strokeStyle = sky;
  ctx.lineWidth = s * 0.03;
  ctx.beginPath();
  for (const dx of [-0.06, 0.05, 0.15]) {
    ctx.moveTo(x + s * dx, y - s * 0.1);
    ctx.quadraticCurveTo(x + s * (dx + 0.06), y, x + s * dx, y + s * 0.1);
  }
  ctx.stroke();
  disc(ctx, x - s * 0.21, y - s * 0.04, s * 0.036, sky);
  for (const [bx, by, r] of [[0.14, 0.22, 0.035], [0.2, 0.12, 0.025]]) disc(ctx, w * bx, h * by, s * r, c);
  ctx.strokeStyle = c;
  ctx.lineWidth = s * 0.05;
  ctx.lineCap = 'round';
  for (const at of [0.12, 0.88]) {
    ctx.beginPath();
    ctx.moveTo(w * at, h);
    ctx.bezierCurveTo(w * at - s * 0.1, h * 0.9, w * at + s * 0.1, h * 0.84, w * at, h * 0.72);
    ctx.stroke();
  }
};

const SCENES: readonly Scene[] = [mountain, boat, flower, bird, lighthouse, balloon, night, fish];

/** Numerals on a 1 x 2 grid, drawn as pen lines. A curve point is [cx, cy, x, y]. */
const NUMERALS: Record<number, readonly (readonly number[])[]> = {
  0: [[0.5, 0], [1, 0, 1, 1], [1, 2, 0.5, 2], [0, 2, 0, 1], [0, 0, 0.5, 0]],
  1: [[0.15, 0.45], [0.6, 0], [0.6, 2]],
  2: [[0, 0.55], [0, 0, 0.5, 0], [1, 0, 1, 0.55], [1, 0.95, 0, 2], [1, 2]],
  4: [[0.75, 2], [0.75, 0], [0, 1.4], [1.05, 1.4]],
  5: [[0.95, 0], [0.12, 0], [0.05, 0.9], [1, 0.6, 1, 1.35], [1, 2, 0.45, 2], [0.1, 2, 0, 1.7]],
  7: [[0, 0], [1, 0], [0.45, 0.9, 0.35, 2]],
  8: [[0.5, 0.92], [0, 0.85, 0, 0.45], [0, 0, 0.5, 0], [1, 0, 1, 0.45], [1, 0.85, 0.5, 0.92], [0, 1, 0, 1.45], [0, 2, 0.5, 2], [1, 2, 1, 1.45], [1, 1, 0.5, 0.92]],
};
const VALUES = [[1, 0], [2, 0], [5], [8], [4, 5], [7, 0], [1, 2], [5, 0], [2, 4], [8, 0]] as const;

function drawValue(ctx: CanvasRenderingContext2D, digits: readonly number[], right: number, top: number, size: number, color: string) {
  ctx.strokeStyle = color;
  ctx.lineWidth = size * 0.17;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  digits.forEach((digit, i) => {
    const x = right - (digits.length - i) * size * 0.74 + size * 0.2;
    const at = (px: number, py: number) => [x + px * size * 0.46, top + (py * size) / 2] as const;
    ctx.beginPath();
    NUMERALS[digit].forEach((point, step) => {
      if (point.length === 4) ctx.quadraticCurveTo(...at(point[0], point[1]), ...at(point[2], point[3]));
      else if (step === 0) ctx.moveTo(...at(point[0], point[1]));
      else ctx.lineTo(...at(point[0], point[1]));
    });
    ctx.stroke();
  });
}

/** Paper with half-round bites along all four edges. */
function tracePaper(ctx: CanvasRenderingContext2D, w: number, h: number, bite: number) {
  const across = Math.max(4, Math.round(w / (bite * 3.1)));
  const down = Math.max(4, Math.round(h / (bite * 3.1)));
  const stepX = w / across;
  const stepY = h / down;
  ctx.beginPath();
  ctx.moveTo(0, 0);
  for (let i = 0; i < across; i++) ctx.arc((i + 0.5) * stepX, 0, bite, Math.PI, 0, true);
  ctx.lineTo(w, 0);
  for (let i = 0; i < down; i++) ctx.arc(w, (i + 0.5) * stepY, bite, -Math.PI / 2, Math.PI / 2, true);
  ctx.lineTo(w, h);
  for (let i = across - 1; i >= 0; i--) ctx.arc((i + 0.5) * stepX, h, bite, 0, Math.PI, true);
  ctx.lineTo(0, h);
  for (let i = down - 1; i >= 0; i--) ctx.arc(0, (i + 0.5) * stepY, bite, Math.PI / 2, -Math.PI / 2, true);
  ctx.closePath();
}

function drawPostmark(ctx: CanvasRenderingContext2D, r: number, color: string, rand: Rand) {
  ctx.strokeStyle = color;
  ctx.lineCap = 'round';
  ctx.lineWidth = r * 0.075;
  ctx.beginPath();
  ctx.arc(0, 0, r, 0, TAU);
  ctx.moveTo(r * 0.62, 0);
  ctx.arc(0, 0, r * 0.62, 0, TAU);
  for (const y of [-0.18, 0.18]) {
    ctx.moveTo(-r * 0.44, r * y);
    ctx.lineTo(r * 0.44, r * y);
  }
  ctx.stroke();
  const marks = 14 + Math.floor(rand() * 6);
  ctx.beginPath();
  for (let i = 0; i < marks; i++) {
    const angle = (i / marks) * TAU;
    ctx.moveTo(Math.cos(angle) * r * 0.74, Math.sin(angle) * r * 0.74);
    ctx.lineTo(Math.cos(angle) * r * 0.87, Math.sin(angle) * r * 0.87);
  }
  for (let row = -2; row <= 2; row++) {
    const y = row * r * 0.36;
    const from = Math.sqrt(Math.max(0, 1 - (row * 0.36) ** 2)) * r + r * 0.12;
    ctx.moveTo(from, y);
    for (let i = 0; i < 4; i++) {
      const x = from + i * r * 0.56;
      ctx.bezierCurveTo(x + r * 0.18, y - r * 0.22, x + r * 0.38, y + r * 0.22, x + r * 0.56, y);
    }
  }
  ctx.stroke();
}

// scheme-mode: semantic — bg album page and skies, foreground colours for paper and scenes
export const postageStampSheet: PatternGenerator = {
  name: 'postage-stamp-sheet',
  displayName: 'Postage Stamp Sheet',
  description:
    'A collection of perforated postage stamps, each a tiny framed picture with a drawn value: mountains, boats, flowers, birds, lighthouses, balloons and fish. Some carry a wavy postmark.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const stampSize = getParam(options, paramDefs, 'stampSize') / 100;
    const sceneMix = getParam(options, paramDefs, 'sceneMix');
    const postmarks = getParam(options, paramDefs, 'postmarks');
    const granularity = getParam(options, paramDefs, 'granularity');
    const seed = Math.floor(rand() * 4294967296);

    const visible = fgColors.filter((color) => contrastRatio(color, bg) >= 1.5);
    const pool = visible.length > 0 ? visible : fgColors;
    const ink = pool.reduce((best, color) => (contrastRatio(color, bg) > contrastRatio(best, bg) ? color : best));
    const cellW = (stampSize * Math.min(width, height)) / granularity;
    const cellH = cellW * 1.16;
    const gap = cellW * 0.13;
    const bite = cellW * 0.031;

    const start = placeRandom(seed, 0, 0);
    const originX = width / 2 - start() * SHEET * cellW;
    const originY = height / 2 - start() * SHEET * cellH;
    const sheetsX = Math.ceil(width / 2 / (SHEET * cellW)) + 1;
    const sheetsY = Math.ceil(height / 2 / (SHEET * cellH)) + 1;
    const marked: { x: number; y: number; r: number; angle: number; rand: Rand }[] = [];

    for (let row = -sheetsY; row <= sheetsY; row++) {
      for (let col = -sheetsX; col <= sheetsX; col++) {
        const random = placeRandom(seed, col, row);
        const cells = SHEETS[Math.floor(random() * SHEETS.length)];
        const [mirrorX, mirrorY] = [random() < 0.5, random() < 0.5];
        cells.forEach(([cx, cy, cw, ch], index) => {
          const own = placeRandom(seed, col * 32 + index, row * 32 + 9);
          const [paperRoll, skyRoll, aRoll, bRoll, cRoll, sceneRoll, valueRoll, turnRoll, markRoll, markX, frameRoll] =
            Array.from({ length: 11 }, own);
          const x = originX + (col * SHEET + (mirrorX ? SHEET - cx - cw : cx)) * cellW + gap / 2;
          const y = originY + (row * SHEET + (mirrorY ? SHEET - cy - ch : cy)) * cellH + gap / 2;
          const w = cw * cellW - gap;
          const h = ch * cellH - gap;
          if (x > width + gap || y > height + gap || x + w < -gap || y + h < -gap) return;

          const paper = pool[Math.floor(paperRoll * pool.length)];
          // The sky is the page colour most of the time, which keeps the sheet light.
          const skies = pool.filter((color) => color !== paper && contrastRatio(color, paper) >= 1.5);
          const sky = skyRoll < 0.62 || skies.length === 0 ? bg : skies[Math.floor(skyRoll * 97) % skies.length];
          const paints = [...pool, bg].filter((color) => contrastRatio(color, sky) >= 1.6);
          const pick = (roll: number, not: readonly string[]) => {
            const free = paints.filter((color) => !not.includes(color));
            const from = free.length > 0 ? free : paints;
            return from.length > 0 ? from[Math.floor(roll * from.length)] : contrastingColor(sky, [ink, bg]);
          };
          const a = pick(aRoll, []);
          const b = paints.length > 1 ? pick(bRoll, [a]) : lerpColor(sky, a, 0.55);
          const c = paints.length > 1 ? pick(cRoll, [a, b]) : lerpColor(sky, a, 0.38);

          ctx.save();
          ctx.translate(x + w / 2, y + h / 2);
          ctx.rotate((turnRoll - 0.5) * 0.05);
          ctx.translate(-w / 2, -h / 2);
          tracePaper(ctx, w, h, bite);
          ctx.fillStyle = paper;
          ctx.fill();

          const margin = cellW * 0.085;
          const [pw, ph] = [w - margin * 2, h - margin * 2];
          ctx.save();
          ctx.translate(margin, margin);
          ctx.beginPath();
          ctx.rect(0, 0, pw, ph);
          ctx.clip();
          ctx.fillStyle = sky;
          ctx.fillRect(0, 0, pw, ph);
          // The scene sits below the value, so the two never collide.
          const digit = cellW * 0.15 * Math.sqrt(Math.min(cw, ch));
          const head = frameRoll < 0.5 ? digit * 0.6 : 0;
          const scenes = Math.max(1, Math.round(sceneMix * SCENES.length));
          ctx.translate(0, head);
          SCENES[Math.floor(sceneRoll * scenes)](ctx, pw, ph - head, { sky, a, b, c }, own);
          ctx.restore();
          // Cover the soft edge that clipping leaves around the picture.
          ctx.strokeStyle = paper;
          ctx.lineWidth = cellW * 0.02;
          ctx.strokeRect(margin, margin, pw, ph);

          // The value sits on a small tab cut into the corner of the picture.
          const digits = VALUES[Math.floor(valueRoll * VALUES.length)];
          const tabW = (digits.length * 0.74 + 0.36) * digit;
          ctx.fillStyle = paper;
          ctx.fillRect(margin, margin, tabW, digit * 1.5);
          drawValue(ctx, digits, margin + tabW - digit * 0.18, margin + digit * 0.2, digit, contrastingColor(paper, [bg, ink]));
          ctx.restore();

          if (markRoll < postmarks) {
            marked.push({
              x: x + w * (0.55 + markX * 0.5),
              y: y + h * 0.9,
              r: cellW * 0.3,
              angle: (markX - 0.5) * 0.9 + (turnRoll < 0.5 ? Math.PI : 0),
              rand: own,
            });
          }
        });
      }
    }
    for (const mark of marked) {
      ctx.save();
      ctx.translate(mark.x, mark.y);
      ctx.rotate(mark.angle);
      drawPostmark(ctx, mark.r, lerpColor(bg, ink, pool.length > 1 ? 1 : 0.6), mark.rand);
      ctx.restore();
    }
  },
};
