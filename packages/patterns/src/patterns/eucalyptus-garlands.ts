import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { createRandom, darken, getParam, getStaticParamKeys, hexToRgb, lerpColor, lighten, randomizeDefaults, rgbToHsl } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, type Point, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'garlandCount', label: 'Garland Count', min: 2, max: 6, step: 1, defaultValue: 3 },
  { type: 'slider', key: 'leafSize', label: 'Leaf Size', min: 0.5, max: 1.7, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'droop', label: 'Droop', min: 0.3, max: 1.6, step: 0.05, defaultValue: 0.8 },
  granularityParam({ min: 0.8 }),
];

const TAU = Math.PI * 2;
/** Distance between two hanging points as a share of the canvas's short side. */
const SPAN = 1.02;

function placeRandom(seed: number, a: number, b: number): Rand {
  const random = createRandom((seed ^ Math.imul(a + 4099, 0x9e3779b1) ^ Math.imul(b + 8209, 0x85ebca6b)) | 0);
  random();
  return random;
}

/** Leaf colours: the three palette colours closest to green, greenest first. */
function foliage(colors: readonly string[]): string[] {
  const score = (color: string) => {
    const { h, s } = rgbToHsl(...hexToRgb(color));
    return Math.abs(h - 140) + (s < 15 ? 90 : 0);
  };
  return [...colors].sort((a, b) => score(a) - score(b)).slice(0, 3);
}

/** A round "silver dollar" leaf on a short stalk, growing along +x from the origin. */
function drawLeaf(ctx: CanvasRenderingContext2D, radius: number, squash: number, color: string, line: string) {
  const stalk = radius * 0.3;
  const length = radius * 2;
  const half = radius * squash;
  ctx.fillStyle = color;
  ctx.strokeStyle = line;
  ctx.lineWidth = radius * 0.1;
  ctx.beginPath();
  ctx.moveTo(stalk, 0);
  ctx.bezierCurveTo(stalk - length * 0.02, -half * 1.32, stalk + length * 1.02, -half * 1.34, stalk + length, 0);
  ctx.bezierCurveTo(stalk + length * 1.02, half * 1.3, stalk - length * 0.02, half * 1.36, stalk, 0);
  ctx.closePath();
  ctx.fill();
  ctx.stroke();
  ctx.lineWidth = radius * 0.075;
  ctx.lineCap = 'round';
  ctx.beginPath();
  ctx.moveTo(stalk + length * 0.06, 0);
  ctx.quadraticCurveTo(stalk + length * 0.4, half * 0.08, stalk + length * 0.78, 0);
  ctx.stroke();
}

/** A stem along `path` with leaves in overlapping pairs, tip last. `size` gives the leaf radius at 0..1. */
function drawBranch(
  ctx: CanvasRenderingContext2D,
  random: Rand,
  path: (t: number) => Point,
  length: number,
  pitch: number,
  size: (t: number) => number,
  tones: readonly string[],
  stem: string,
  line: string,
) {
  const steps = 32;
  ctx.strokeStyle = stem;
  ctx.lineWidth = pitch * 0.13;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  ctx.beginPath();
  for (let i = 0; i <= steps; i++) {
    const point = path(i / steps);
    if (i) ctx.lineTo(point.x, point.y);
    else ctx.moveTo(point.x, point.y);
  }
  ctx.stroke();
  const pairs = Math.max(2, Math.min(60, Math.round(length / pitch)));
  for (let i = 0; i < pairs; i++) {
    const t = (i + 0.5) / pairs;
    const from = path(t);
    const to = path(Math.min(1, t + 0.01));
    const heading = Math.atan2(to.y - from.y, to.x - from.x);
    for (const side of i % 2 ? [-1, 1] : [1, -1]) {
      const tone = tones[Math.floor(random() * tones.length)];
      const turn = side * (0.95 + random() * 0.4);
      const radius = size(t) * (0.85 + random() * 0.3);
      ctx.save();
      ctx.translate(from.x, from.y);
      ctx.rotate(heading + turn);
      drawLeaf(ctx, radius, 0.78 + random() * 0.24, tone, line);
      ctx.restore();
    }
  }
}

// scheme-mode: semantic — leaves in tints of the greenest foregrounds, berries in the others, leaf lines in bg
export const eucalyptusGarlands: PatternGenerator = {
  name: 'eucalyptus-garlands',
  displayName: 'Eucalyptus Garlands',
  description:
    'Swags of silver dollar eucalyptus hung across the canvas, round paired leaves overlapping along drooping stems, with trailing ends and berries at the hanging points',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const garlandCount = getParam(options, paramDefs, 'garlandCount');
    const leafSize = getParam(options, paramDefs, 'leafSize');
    const droop = getParam(options, paramDefs, 'droop');
    const granularity = getParam(options, paramDefs, 'granularity');
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const seed = Math.floor(rand() * 4294967296);

    const unit = Math.min(width, height) / granularity;
    const rowPitch = 1 / garlandCount;
    const sag = 0.3 * droop;
    const radius = 0.043 * leafSize * Math.min(1.15, Math.sqrt(3 / garlandCount));
    const pitch = 0.062 * leafSize * Math.min(1.15, Math.sqrt(3 / garlandCount));
    const greens = foliage(fgColors);
    const accents = fgColors.filter((color) => !greens.slice(0, 2).includes(color));
    const berries = accents.length > 0 ? accents : fgColors;
    const drift = placeRandom(seed, -77, -77);
    const originX = width / 2 + (drift() - 0.5) * SPAN * unit;
    const originY = height / 2 + (drift() - 0.5) * rowPitch * unit;
    const firstTone = Math.floor(drift() * greens.length);
    const rows = Math.ceil(height / 2 / unit / rowPitch) + 1;
    const above = Math.ceil((sag + 0.45) / rowPitch);
    const cols = Math.ceil(width / 2 / unit / SPAN) + 2;

    const anchor = (row: number, col: number): Point => {
      const random = placeRandom(seed, row, col + 3000);
      return {
        x: (col + (row & 1) * 0.5 + (random() - 0.5) * 0.36) * SPAN,
        y: (row + (random() - 0.5) * 0.35) * rowPitch,
      };
    };

    ctx.save();
    ctx.translate(originX, originY);
    ctx.scale(unit, unit);
    for (let row = -rows - above; row <= rows; row++) {
      const base = greens[(((row + firstTone) % greens.length) + greens.length) % greens.length];
      const tones = [base, lerpColor(base, bg, 0.28), lerpColor(base, bg, 0.14), lighten(base, 0.16)];
      const stem = darken(base, 0.8);
      const visibleStem = contrastingColor(bg, [stem, base], 1.6);
      for (let col = -cols; col < cols; col++) {
        const random = placeRandom(seed, row, col);
        const from = anchor(row, col);
        const to = anchor(row, col + 1);
        const depth = sag * (0.75 + random() * 0.5);
        const lean = 1 + (random() - 0.5) * 0.35;
        const swag = (t: number): Point => {
          const s = Math.pow(t, lean);
          return { x: from.x + (to.x - from.x) * t, y: from.y + (to.y - from.y) * t + 4 * depth * s * (1 - s) };
        };
        let length = 0;
        for (let i = 0; i < 16; i++) {
          const a = swag(i / 16);
          const b = swag((i + 1) / 16);
          length += Math.hypot(b.x - a.x, b.y - a.y);
        }
        drawBranch(ctx, random, swag, length, pitch, (t) => radius * (0.72 + 0.42 * Math.sin(t * Math.PI)), tones, visibleStem, bg);
      }
      for (let col = -cols; col <= cols; col++) {
        // The hanging point: a trailing end with small leaves, then a knot of berries.
        const random = placeRandom(seed, row, col + 6000);
        const top = anchor(row, col);
        const drop = (0.16 + random() * 0.16) * (0.55 + droop * 0.55);
        const sway = (random() - 0.5) * 0.12;
        const tail = (t: number): Point => ({ x: top.x + Math.sin(t * 2.4) * sway, y: top.y + t * drop });
        drawBranch(ctx, random, tail, drop, pitch * 0.72, (t) => radius * (0.72 - 0.36 * t), tones, visibleStem, bg);
        const berry = berries[Math.floor(random() * berries.length)];
        const count = 4 + Math.floor(random() * 4);
        ctx.fillStyle = berry;
        ctx.strokeStyle = bg;
        ctx.lineWidth = 0.004;
        for (let i = 0; i < count; i++) {
          const angle = random() * TAU;
          const reach = Math.sqrt((i + 0.3) / count) * radius * 1.05;
          ctx.beginPath();
          ctx.arc(top.x + Math.cos(angle) * reach, top.y + Math.sin(angle) * reach, radius * (0.3 + random() * 0.14), 0, TAU);
          ctx.fill();
          ctx.stroke();
        }
      }
    }
    ctx.restore();
  },
};
