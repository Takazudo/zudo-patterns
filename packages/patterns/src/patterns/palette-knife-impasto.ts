import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import {
  contrastRatio,
  darken,
  getParam,
  getStaticParamKeys,
  lerpColor,
  lighten,
  randomizeDefaults,
  withAlpha,
} from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkRand, type Point, type Rand, tossLayout, traceClosedPath } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'slabSize', label: 'Slab Size', min: 0.7, max: 1.5, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'thickness', label: 'Paint Thickness', min: 0.35, max: 1.6, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'mixing', label: 'Colour Mixing', min: 0.1, max: 1, step: 0.05, defaultValue: 0.55 },
  granularityParam({ min: 0.7 }),
];

type Ctx = CanvasRenderingContext2D;

/** Smooth noise along a line, from -1 to 1. Always draws 32 numbers. */
function wave(rand: Rand): (t: number) => number {
  const table = Array.from({ length: 32 }, () => rand() * 2 - 1);
  return (t) => {
    const i = Math.floor(t);
    const f = t - i;
    const s = f * f * (3 - 2 * f);
    return table[i & 31] * (1 - s) + table[(i + 1) & 31] * s;
  };
}

interface Paint {
  /** The slab's main colour first, then the colours dragged through it. */
  colors: string[];
  shadow: string;
  light: Point;
  thickness: number;
  mixing: number;
}

const STEPS = 30;
const LIP = 32;

/** One push of the knife: from a squared start at u = 0 to a heaped-up lip at u = 1. */
function drawSlab(ctx: Ctx, rand: Rand, slab: { x: number; y: number; angle: number; length: number; width: number }, paint: Paint): void {
  const { x, y, angle, length, width } = slab;
  const { colors, light, thickness, mixing } = paint;
  const [base, second, third] = colors;
  const half = width / 2;
  const bend = (0.35 + rand() * 0.75) * (rand() < 0.5 ? -1 : 1);
  const skew = (rand() - 0.5) * 0.35;
  const [leftEdge, rightEdge, lip, lipDepth, startEdge, ridgeLeft, ridgeRight, streakNoise] = Array.from({ length: 8 }, () => wave(rand));

  /** Paper position of a place on the slab: u along the push, v from -1 to 1 across it. */
  const at = (u: number, v: number): Point => {
    const along = (u - 0.5) * length;
    const theta = angle + bend * (u - 0.5);
    const cx = Math.abs(bend) < 0.01 ? along : (length / bend) * Math.sin(bend * (u - 0.5));
    const cy = Math.abs(bend) < 0.01 ? 0 : (length / bend) * (1 - Math.cos(bend * (u - 0.5)));
    const across = v * half;
    const slip = across * skew;
    const px = x + cx * Math.cos(angle) - cy * Math.sin(angle);
    const py = y + cx * Math.sin(angle) + cy * Math.cos(angle);
    return {
      x: px - Math.sin(theta) * across + Math.cos(theta) * slip,
      y: py + Math.cos(theta) * across + Math.sin(theta) * slip,
    };
  };
  const ratio = length / width;
  const edge = (u: number, side: -1 | 1) => {
    const noise = side < 0 ? leftEdge : rightEdge;
    const flare = 0.93 + 0.07 * Math.sin(u * Math.PI);
    return side * (flare + 0.05 * noise(u * ratio * 1.6) + 0.012 * noise(u * ratio * 6 + 7));
  };
  const lipAt = (v: number) => 1 + (0.1 * lip(v * 1.5 + 4) + 0.035 * lip(v * 3.6 + 11) - 0.05 * v * v - 0.16 * v ** 8) / ratio;
  const startAt = (v: number) => (0.03 * startEdge(v * 1.2 + 3) + 0.012 * startEdge(v * 9 + 20)) / ratio;

  const outline: Point[] = [];
  // The sides stop short of the lip, so its corners come out round.
  const shoulder = 1 - 0.2 / ratio;
  for (let i = 0; i <= STEPS; i++) outline.push(at((i / STEPS) * shoulder, edge((i / STEPS) * shoulder, -1)));
  for (let i = 1; i < 14; i++) outline.push(at(lipAt(-1 + i / 7), (-1 + i / 7) * 0.94));
  for (let i = STEPS; i >= 0; i--) outline.push(at((i / STEPS) * shoulder, edge((i / STEPS) * shoulder, 1)));
  for (let i = 13; i > 0; i--) outline.push(at(startAt(-1 + i / 7), (-1 + i / 7) * 0.96));

  const depth = width * 0.075 * thickness;
  ctx.fillStyle = paint.shadow;
  ctx.save();
  ctx.translate(-light.x * depth, -light.y * depth);
  ctx.beginPath();
  traceClosedPath(ctx, outline);
  ctx.fill();
  ctx.restore();
  ctx.beginPath();
  traceClosedPath(ctx, outline);
  ctx.fillStyle = base;
  ctx.fill();

  ctx.save();
  ctx.clip();
  /** A long sliver of paint between two places across the slab. */
  const sliver = (from: number, to: number, v: number, w: number, color: string) => {
    const steps = Math.max(3, Math.ceil((to - from) * 16));
    ctx.beginPath();
    for (let i = 0; i <= steps; i++) {
      const t = i / steps;
      const p = at(from + (to - from) * t, v - w * Math.sin(Math.PI * Math.min(1, 0.12 + t * 0.95)) ** 0.7);
      if (i === 0) ctx.moveTo(p.x, p.y);
      else ctx.lineTo(p.x, p.y);
    }
    for (let i = steps; i >= 0; i--) {
      const t = i / steps;
      const p = at(from + (to - from) * t, v + w * Math.sin(Math.PI * Math.min(1, 0.12 + t * 0.95)) ** 0.7);
      ctx.lineTo(p.x, p.y);
    }
    ctx.closePath();
    ctx.fillStyle = color;
    ctx.fill();
  };

  // Broad half-mixed bands first, then thinner and purer streaks over them.
  const bandAt = rand() * 1.2 - 0.6;
  const bandSide = rand() < 0.5 ? -1 : 1;
  sliver(-0.1, 1.15, bandAt, 0.1 + 0.4 * mixing, lerpColor(base, second, 0.12 + 0.55 * mixing));
  sliver(-0.1, 0.75 + rand() * 0.4, bandAt + bandSide * 0.12, 0.03 + 0.21 * mixing, lerpColor(base, second, 0.35 + 0.6 * mixing));
  sliver(-0.1, 0.7 + rand() * 0.5, -bandAt * 0.9 - bandSide * 0.25, 0.02 + 0.18 * mixing, lerpColor(base, third, 0.2 + 0.7 * mixing));
  for (let i = 0; i < 22; i++) {
    const [place, from, long, thin, pick, strength] = [rand(), rand(), rand(), rand(), rand(), rand()];
    const color = pick < 0.42 ? second : pick < 0.7 ? third : base;
    const start = from < 0.55 ? -0.08 : from * 0.8 - 0.3;
    if (i / 22 > 0.08 + mixing) continue;
    sliver(start, start + 0.25 + long * 0.85, place * 1.8 - 0.9, 0.012 + thin * thin * 0.06, lerpColor(base, color, 0.35 + strength * 0.6));
  }
  // Grooves left by nicks in the blade.
  for (let i = 0; i < 12; i++) {
    const v = ((i + rand()) / 12) * 1.7 - 0.85;
    const from = rand() * 0.5 - 0.1;
    const to = from + 0.3 + rand() * 0.8;
    const lift = streakNoise(i * 1.7);
    const tone = lift > 0 ? withAlpha(lighten(base, 0.55), 0.5) : withAlpha(darken(base, 0.45), 0.4);
    sliver(from, to, v, 0.006 + 0.008 * thickness, tone);
  }

  // Ridges: paint squeezed out at both sides and heaped up where the knife lifts.
  const glare = contrastRatio(base, '#000000') < 2.2 ? 0.55 : 1;
  const lit = lighten(base, (0.3 + 0.28 * Math.min(1, thickness)) * glare);
  const dim = darken(base, 0.72 - 0.2 * Math.min(1, thickness));
  const ridge = 0.12 + 0.1 * thickness;
  const middle = at(0.5, 0);
  for (const side of [-1, 1] as const) {
    const noise = side < 0 ? ridgeLeft : ridgeRight;
    const rim = at(0.5, side);
    const facing = ((rim.x - middle.x) * light.x + (rim.y - middle.y) * light.y) / half;
    const outer = facing > 0 ? lit : dim;
    const inner = facing > 0 ? dim : lit;
    const strength = 0.62 + 0.38 * Math.min(1, Math.abs(facing) * 1.4);
    const crest = (u: number) => ridge * (0.66 + 0.34 * noise(u * ratio * 1.5 + 3)) * (0.35 + 0.65 * Math.min(1, u * 1.6));
    const ribbon = (near: number, far: number, color: string, alpha: number) => {
      ctx.beginPath();
      for (let i = 0; i <= STEPS; i++) {
        const u = -0.02 + (i / STEPS) * 1.04;
        const p = at(u, side * (1.04 - crest(u) * near));
        if (i === 0) ctx.moveTo(p.x, p.y);
        else ctx.lineTo(p.x, p.y);
      }
      for (let i = STEPS; i >= 0; i--) {
        const u = -0.02 + (i / STEPS) * 1.04;
        const p = at(u, side * (1.04 - crest(u) * far * (1 + 0.14 * noise(u * ratio * 5 + 9))));
        ctx.lineTo(p.x, p.y);
      }
      ctx.closePath();
      ctx.fillStyle = withAlpha(color, alpha);
      ctx.fill();
    };
    ribbon(0.9, 1.75, inner, 0.6 * strength);
    ribbon(-0.6, 1.02, outer, 0.95 * strength);
  }
  const nose = at(1, 0);
  const tail = at(0.9, 0);
  const push = Math.hypot(nose.x - tail.x, nose.y - tail.y) || 1;
  const facing = ((nose.x - tail.x) * light.x + (nose.y - tail.y) * light.y) / push;
  const heap = ((0.17 + 0.13 * thickness) / ratio) * 0.62;
  const lipBand = (near: number, far: number, color: string, alpha: number) => {
    ctx.beginPath();
    for (let i = 0; i <= LIP; i++) {
      const v = -1.05 + (i / LIP) * 2.1;
      const p = at(lipAt(v) + 0.02 - heap * near * (1 + 0.5 * lipDepth(v * 1.8 + 5)), v);
      if (i === 0) ctx.moveTo(p.x, p.y);
      else ctx.lineTo(p.x, p.y);
    }
    for (let i = LIP; i >= 0; i--) {
      const v = -1.05 + (i / LIP) * 2.1;
      const p = at(lipAt(v) + 0.02 - heap * far * (1 + 0.5 * lipDepth(v * 1.8 + 5) + 0.14 * lipDepth(v * 5 + 15)), v);
      ctx.lineTo(p.x, p.y);
    }
    ctx.closePath();
    ctx.fillStyle = withAlpha(color, alpha);
    ctx.fill();
  };
  const strength = 0.5 + 0.5 * Math.min(1, Math.abs(facing) * 1.4);
  lipBand(0.95, 1.9, facing > 0 ? dim : lit, 0.7 * strength);
  lipBand(-0.5, 1.02, facing > 0 ? lit : dim, strength);
  ctx.restore();
}

// scheme-mode: semantic — bg canvas, each slab mixes two or three foreground colours
export const paletteKnifeImpasto: PatternGenerator = {
  name: 'palette-knife-impasto',
  displayName: 'Palette Knife Impasto',
  description:
    'Thick slabs of oil paint pushed across the canvas with a palette knife: broad overlapping swipes, streaks of half-mixed colour, heaped ridges and side light. Textured abstract painting.',
  paramDefs,

  generate(ctx: Ctx, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const slabSize = getParam(options, paramDefs, 'slabSize');
    const thickness = getParam(options, paramDefs, 'thickness');
    const mixing = getParam(options, paramDefs, 'mixing');
    const granularity = getParam(options, paramDefs, 'granularity');

    const setting = forkRand(rand);
    const lightAngle = -Math.PI / 2 - 0.5 - setting() * 0.5;
    const light = { x: Math.cos(lightAngle), y: Math.sin(lightAngle) };
    const lean = setting() * Math.PI;
    const shadow = withAlpha(darken(bg, 0.12), 0.32);

    // Neighbouring pushes follow one slow turn of the wrist across the picture.
    const [turnX, turnY] = [setting() * 6.3, setting() * 6.3];
    const unit = Math.min(width, height) / granularity;
    const flow = (x: number, y: number) =>
      lean + 0.75 * Math.sin(((x - width / 2) / unit) * 1.9 + turnX) + 0.65 * Math.cos(((y - height / 2) / unit) * 2.3 + turnY);
    const layers = [
      { radius: 0.2, fill: 0.9, ratio: 1.75, turn: 0.6 },
      { radius: 0.31, fill: 0.95, ratio: 2.3, turn: 0.35 },
      { radius: 0.085, fill: 0.2, ratio: 1.6, turn: 1.2 },
    ];
    for (const { radius, fill, ratio, turn } of layers) {
      const items = tossLayout(rand, {
        width,
        height,
        granularity,
        gap: 0.002,
        tiers: [{ radius: radius * slabSize, jitter: 0.18, fill }],
      });
      for (const item of items) {
        const random = item.rand;
        const start = Math.floor(random() * fgColors.length);
        const base = fgColors[start];
        const others = fgColors.filter((color) => color !== base);
        const shift = Math.floor(random() * Math.max(1, others.length));
        const second = others.length > 0 ? others[shift % others.length] : contrastingColor(base, [lerpColor(base, bg, 0.45)]);
        const third = others.length > 1 ? others[(shift + 1) % others.length] : lerpColor(base, bg, 0.7);
        const across = random() < 0.16 ? Math.PI / 2 : 0;
        const slab = {
          x: item.x,
          y: item.y,
          angle: flow(item.x, item.y) + across + (random() - 0.5) * turn + (random() < 0.5 ? Math.PI : 0),
          length: item.r * 2.25,
          width: (item.r * 2.25) / ratio,
        };
        drawSlab(ctx, random, slab, { colors: [base, second, third], shadow, light, thickness, mixing });
      }
    }
  },
};
