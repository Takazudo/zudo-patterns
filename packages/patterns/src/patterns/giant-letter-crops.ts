import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, getStaticParamKeys, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, tossLayout, type TossItem } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { key: 'letterScale', label: 'Letter Scale', type: 'slider', min: 0.7, max: 1.4, step: 0.05, defaultValue: 1 },
  { key: 'weight', label: 'Stroke Weight', type: 'slider', min: 0.14, max: 0.36, step: 0.01, defaultValue: 0.26 },
  { key: 'overlap', label: 'Overlap', type: 'slider', min: 0, max: 1, step: 0.05, defaultValue: 0.5 },
  granularityParam({ min: 0.9 }),
];

type Ctx = CanvasRenderingContext2D;
const TAU = Math.PI * 2;
const DEG = Math.PI / 180;

/** A letter one unit tall. `s` is the stem thickness. Every part winds the same way, so nonzero fill joins them. */
interface Letter {
  width: (s: number) => number;
  trace: (ctx: Ctx, s: number) => void;
}

function poly(ctx: Ctx, ...points: [number, number][]): void {
  let area = 0;
  points.forEach(([x, y], i) => {
    const [nx, ny] = points[(i + 1) % points.length];
    area += x * ny - nx * y;
  });
  const ordered = area < 0 ? [...points].reverse() : points;
  ordered.forEach(([x, y], i) => (i === 0 ? ctx.moveTo(x, y) : ctx.lineTo(x, y)));
  ctx.closePath();
}

const bar = (ctx: Ctx, x0: number, y0: number, x1: number, y1: number) =>
  poly(ctx, [x0, y0], [x1, y0], [x1, y1], [x0, y1]);

/** A slanted stroke of horizontal thickness `s`, from (x0, y0) to (x1, y1), measured at its left side. */
const slant = (ctx: Ctx, x0: number, y0: number, x1: number, y1: number, s: number) =>
  poly(ctx, [x0, y0], [x0 + s, y0], [x1 + s, y1], [x1, y1]);

function arc(ctx: Ctx, cx: number, cy: number, r: number, s: number, from = 0, to = 360): void {
  const inner = Math.max(0.02, r - s);
  if (to - from >= 360) {
    ctx.moveTo(cx + r, cy);
    ctx.arc(cx, cy, r, 0, TAU);
    ctx.closePath();
    ctx.moveTo(cx + inner, cy);
    ctx.arc(cx, cy, inner, 0, TAU, true);
  } else {
    ctx.moveTo(cx + r * Math.cos(from * DEG), cy + r * Math.sin(from * DEG));
    ctx.arc(cx, cy, r, from * DEG, to * DEG);
    ctx.arc(cx, cy, inner, to * DEG, from * DEG, true);
  }
  ctx.closePath();
}

/** A stem-side bowl: two short bars closed by a half ring. */
function bowl(ctx: Ctx, top: number, bottom: number, reach: number, s: number): void {
  const r = (bottom - top) / 2;
  bar(ctx, 0, top, reach - r, top + s);
  bar(ctx, 0, bottom - s, reach - r, bottom);
  arc(ctx, reach - r, top + r, r, s, -90, 90);
}

const RING = 0.34;
const LETTERS: Letter[] = [
  { width: () => 0.96, trace: (c, s) => {
    const lean = 0.48 - s * 0.58;
    slant(c, lean, 0, 0, 1, s * 1.16);
    slant(c, lean, 0, 0.96 - s * 1.16, 1, s * 1.16);
    bar(c, 0.2, 0.58, 0.76, 0.58 + s * 0.7);
  } }, // A
  { width: () => 0.68, trace: (c, s) => {
    const t = Math.min(s, 0.24);
    bar(c, 0, 0, s, 1);
    bowl(c, 0, 0.5 + t / 2, 0.62, t);
    bowl(c, 0.5 - t / 2, 1, 0.68, t);
  } }, // B
  { width: () => 0.88, trace: (c, s) => arc(c, 0.5, 0.5, 0.5, s, 42, 318) }, // C
  { width: () => 0.8, trace: (c, s) => {
    bar(c, 0, 0, s, 1);
    bowl(c, 0, 1, 0.8, s);
  } }, // D
  { width: () => 0.62, trace: (c, s) => {
    const t = Math.min(s, 0.24);
    bar(c, 0, 0, s, 1);
    bar(c, 0, 0, 0.62, t);
    bar(c, 0, 0.5 - t / 2, 0.54, 0.5 + t / 2);
    bar(c, 0, 1 - t, 0.62, 1);
  } }, // E
  { width: () => 1, trace: (c, s) => {
    arc(c, 0.5, 0.5, 0.5, s, 0, 315);
    bar(c, 0.5, 0.5, 1, 0.5 + Math.min(s, 0.22));
  } }, // G
  { width: () => 0.76, trace: (c, s) => {
    bar(c, 0, 0, s, 1);
    bar(c, 0.76 - s, 0, 0.76, 1);
    bar(c, 0, 0.5 - s * 0.42, 0.76, 0.5 + s * 0.42);
  } }, // H
  { width: () => 0.8, trace: (c, s) => {
    bar(c, 0, 0, s, 1);
    slant(c, 0.8 - s * 1.35, 0, s * 0.35, 0.56, s * 1.35);
    slant(c, 0.18, 0.4, 0.8 - s * 1.3, 1, s * 1.3);
  } }, // K
  { width: () => 1.06, trace: (c, s) => {
    const t = Math.min(s, 0.26);
    bar(c, 0, 0, t, 1);
    bar(c, 1.06 - t, 0, 1.06, 1);
    slant(c, 0, 0, 0.53 - t * 0.55, 0.78, t * 1.1);
    slant(c, 1.06 - t * 1.1, 0, 0.53 - t * 0.55, 0.78, t * 1.1);
  } }, // M
  { width: () => 0.8, trace: (c, s) => {
    const t = Math.min(s, 0.27);
    bar(c, 0, 0, t, 1);
    bar(c, 0.8 - t, 0, 0.8, 1);
    slant(c, 0, 0, 0.8 - t * 1.15, 1, t * 1.15);
  } }, // N
  { width: () => 1, trace: (c, s) => arc(c, 0.5, 0.5, 0.5, s) }, // O
  { width: () => 0.68, trace: (c, s) => {
    bar(c, 0, 0, s, 1);
    bowl(c, 0, 0.62, 0.68, Math.min(s, 0.25));
  } }, // P
  { width: () => 1, trace: (c, s) => {
    arc(c, 0.5, 0.5, 0.5, s);
    slant(c, 0.5, 0.62, 1 - s * 1.2, 1, s * 1.2);
  } }, // Q
  { width: () => 0.74, trace: (c, s) => {
    bar(c, 0, 0, s, 1);
    bowl(c, 0, 0.6, 0.7, Math.min(s, 0.24));
    slant(c, 0.24, 0.5, 0.74 - s * 1.2, 1, s * 1.2);
  } }, // R
  { width: (s) => (1 + Math.min(s, 0.26)) / 2, trace: (c, s) => {
    const t = Math.min(s, 0.26);
    const r = (1 + t) / 4;
    arc(c, r, r, r, t, 90, 335);
    arc(c, r, 1 - r, r, t, -90, 155);
  } }, // S
  { width: () => 0.8, trace: (c, s) => {
    bar(c, 0, 0, 0.8, s * 0.95);
    bar(c, 0.4 - s / 2, 0, 0.4 + s / 2, 1);
  } }, // T
  { width: () => 0.8, trace: (c, s) => {
    bar(c, 0, 0, s, 0.6);
    bar(c, 0.8 - s, 0, 0.8, 0.6);
    arc(c, 0.4, 0.6, 0.4, s, 0, 180);
  } }, // U
  { width: () => 0.86, trace: (c, s) => {
    const t = s * 1.12;
    slant(c, 0, 0, 0.43 - t / 2, 1, t);
    slant(c, 0.86 - t, 0, 0.43 - t / 2, 1, t);
  } }, // V
  { width: () => 0.84, trace: (c, s) => {
    const t = s * 1.25;
    slant(c, 0, 0, 0.84 - t, 1, t);
    slant(c, 0.84 - t, 0, 0, 1, t);
  } }, // X
  { width: () => 0.76, trace: (c, s) => {
    const t = Math.min(s, 0.3);
    bar(c, 0, 0, 0.76, t);
    bar(c, 0, 1 - t, 0.76, 1);
    slant(c, 0.76 - t * 1.35, 0, 0, 1, t * 1.35);
  } }, // Z
  { width: () => RING * 2, trace: (c, s) => {
    const t = Math.min(s, 0.26);
    arc(c, RING, 1 - RING, RING, t);
    bar(c, 0, 0, t, 1);
  } }, // b
  { width: () => 0.98, trace: (c, s) => {
    const t = Math.min(s, 0.3);
    arc(c, 0.5, 0.5, 0.5, t, 30, 360);
    bar(c, 0.12, 0.5 - t * 0.36, 1, 0.5 + t * 0.36);
  } }, // e
  { width: () => 0.68, trace: (c, s) => {
    const t = Math.min(s, 0.26);
    bar(c, 0, 0, t, 1);
    arc(c, RING, 0.32 + RING, RING, t, 180, 360);
    bar(c, RING * 2 - t, 0.32 + RING, RING * 2, 1);
  } }, // h
  { width: () => RING * 2, trace: (c, s) => {
    const t = Math.min(s, 0.24);
    arc(c, RING, RING, RING, t);
    bar(c, RING * 2 - t, 0, RING * 2, 0.66);
    arc(c, RING, 0.66, RING, t, 0, 140);
  } }, // g
];

interface Placed extends TossItem {
  letter: Letter;
  color: string;
  scale: number;
  /** Picks the colour of the area shared with another letter, 0 to 1. */
  crossing: number;
  angle: number;
}

function traceLetter(ctx: Ctx, item: Placed, s: number): void {
  ctx.save();
  ctx.translate(item.x, item.y);
  ctx.rotate(item.angle);
  ctx.scale(item.scale, item.scale);
  ctx.translate(-item.letter.width(s) / 2, -0.5);
  ctx.beginPath();
  item.letter.trace(ctx, s);
  ctx.restore();
}

// scheme-mode: semantic — letters use shuffled foregrounds, crossings a third colour or the background
export const giantLetterCrops: PatternGenerator = {
  name: 'giant-letter-crops',
  displayName: 'Giant Letter Crops',
  description:
    'Huge geometric alphabet letters cropped by the edges, so stems, bowls and counters turn into bold abstract shapes that change colour where they overlap',
  paramDefs,
  generate(ctx: Ctx, options: PatternOptions) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const letterScale = getParam(options, paramDefs, 'letterScale');
    const weight = getParam(options, paramDefs, 'weight');
    const overlap = getParam(options, paramDefs, 'overlap');
    const granularity = getParam(options, paramDefs, 'granularity');

    const items = tossLayout(rand, {
      width,
      height,
      granularity,
      gap: 0,
      tiers: [
        { radius: 0.52 * letterScale, jitter: 0.14 },
        { radius: 0.16, jitter: 0.2, fill: 0.7 },
        { radius: 0.055, jitter: 0.2, fill: 0.14 },
      ],
    });

    const spread = 1 + overlap * 0.8;
    const placed: Placed[] = items.map((item) => {
      const { rand: own } = item;
      const letter = LETTERS[Math.floor(own() * LETTERS.length)];
      const color = fgColors[Math.floor(own() * fgColors.length)];
      const angle = Math.floor(own() * 4) * (Math.PI / 2) + (own() - 0.5) * 0.4;
      const crossing = own();
      const w = letter.width(weight);
      return { ...item, letter, color, angle, crossing, scale: ((2 * item.r) / Math.hypot(w, 1)) * spread };
    });

    placed.forEach((item, i) => {
      traceLetter(ctx, item, weight);
      ctx.fillStyle = item.color;
      ctx.fill();
      for (let j = 0; j < i; j++) {
        const below = placed[j];
        const reach = (item.r + below.r) * spread;
        if (Math.hypot(item.x - below.x, item.y - below.y) >= reach) continue;
        const first = Math.floor(((item.crossing + below.crossing) % 1) * fgColors.length);
        const candidates = [...fgColors.slice(first), ...fgColors.slice(0, first), bg].filter(
          (color) => color !== item.color && color !== below.color,
        );
        const readable = candidates.filter((color) => contrastingColor(below.color, [color, bg], 1.5) === color);
        ctx.save();
        traceLetter(ctx, below, weight);
        ctx.clip();
        traceLetter(ctx, item, weight);
        ctx.fillStyle = contrastingColor(item.color, [...readable, bg], 1.5);
        ctx.fill();
        ctx.restore();
      }
    });
  },
};
