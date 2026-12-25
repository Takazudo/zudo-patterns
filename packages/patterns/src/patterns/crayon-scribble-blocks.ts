import type { ParamDef, PatternGenerator } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, createNoise2D, getParam, getStaticParamKeys, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkRand, tossLayout } from '@takazudo/zudo-patterns-sdk/illustration';
import type { Point, Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const TAU = Math.PI * 2;
type Noise = (x: number, y: number) => number;

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'blockSize', label: 'Block Size', min: 0.6, max: 1.25, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'pressure', label: 'Pressure', min: 0.1, max: 1, step: 0.05, defaultValue: 0.6 },
  { type: 'slider', key: 'overshoot', label: 'Overshoot', min: 0, max: 1, step: 0.05, defaultValue: 0.4 },
  granularityParam({ min: 0.8 }),
];

interface Block {
  x: number;
  y: number;
  halfWidth: number;
  halfHeight: number;
  angle: number;
  /** Direction of the scribble inside the block. */
  hatch: number;
  /** Distance between two passes of the crayon. */
  gap: number;
}

/** One unbroken back-and-forth line that fills a rounded block and misses its corners. */
function scribble(rand: Rand, block: Block, overshoot: number): Point[] {
  const { x, y, halfWidth, halfHeight, angle, hatch, gap } = block;
  const cos = Math.cos(hatch);
  const sin = Math.sin(hatch);
  // A superellipse gives the rounded block. Walk its chords from one side to the other.
  const inside = (u: number, v: number) => {
    const px = Math.abs(u * cos - v * sin) / halfWidth;
    const py = Math.abs(u * sin + v * cos) / halfHeight;
    return px ** 7 + py ** 7 < 1;
  };
  const span = Math.hypot(halfWidth, halfHeight);
  const path: Point[] = [];
  let way = 1;
  for (let v = -span; v <= span; v += gap * (0.8 + rand() * 0.4)) {
    let left = NaN;
    let right = NaN;
    for (let i = 0; i <= 60; i++) {
      const u = -span + (i / 60) * span * 2;
      if (!inside(u, v)) continue;
      if (Number.isNaN(left)) left = u;
      right = u;
    }
    if (Number.isNaN(left)) continue;
    const slip = () => ((rand() - 0.45) * (0.3 + overshoot * 4.5) + overshoot * 0.4) * gap;
    const ends = [left - slip(), right + slip()];
    if (way < 0) ends.reverse();
    const bow = (rand() - 0.5) * gap * 0.9;
    for (const [t, lift] of [[0, 0], [0.33, bow], [0.67, bow], [1, 0]]) {
      const u = ends[0] + (ends[1] - ends[0]) * t;
      const w = v + lift + (t - 0.5) * gap * 0.45;
      path.push({ x: u * cos - w * sin, y: u * sin + w * cos });
    }
    way = -way;
  }
  const c = Math.cos(angle);
  const s = Math.sin(angle);
  return path.map((p) => ({ x: x + p.x * c - p.y * s, y: y + p.x * s + p.y * c }));
}

/**
 * Drag a wax crayon along a path. Each strand skips where the paper dips, and
 * all strands feel the same paper, so passes on top of each other fill it in.
 */
function waxLine(ctx: CanvasRenderingContext2D, noise: Noise, path: readonly Point[], width: number, color: string, pressure: number, grain: number): void {
  if (path.length < 2) return;
  const strands = 6;
  const step = Math.max(2, width * 0.16);
  const lines: { x: number; y: number; pen: boolean }[][] = Array.from({ length: strands }, () => []);
  for (let i = 0; i < path.length - 1; i++) {
    const p0 = path[Math.max(0, i - 1)];
    const p1 = path[i];
    const p2 = path[i + 1];
    const p3 = path[Math.min(path.length - 1, i + 2)];
    const steps = Math.max(3, Math.ceil(Math.hypot(p2.x - p1.x, p2.y - p1.y) / step));
    for (let s = 0; s < steps; s++) {
      const t = s / steps;
      // Tight spline, so the turns stay round but do not balloon.
      const curve = (a: number, b: number, c: number, d: number) => {
        const m1 = (c - a) * 0.3;
        const m2 = (d - b) * 0.3;
        return (2 * t ** 3 - 3 * t * t + 1) * b + (t ** 3 - 2 * t * t + t) * m1 + (3 * t * t - 2 * t ** 3) * c + (t ** 3 - t * t) * m2;
      };
      const x = curve(p0.x, p1.x, p2.x, p3.x);
      const y = curve(p0.y, p1.y, p2.y, p3.y);
      const length = Math.hypot(p2.x - p1.x, p2.y - p1.y) || 1;
      const nx = -(p2.y - p1.y) / length;
      const ny = (p2.x - p1.x) / length;
      for (let k = 0; k < strands; k++) {
        const side = ((k + 0.5) / strands) * 2 - 1;
        const px = x + nx * side * width * 0.42;
        const py = y + ny * side * width * 0.42;
        const tooth = noise(px / grain, py / grain) * 0.6 + noise(px / grain / 2.7 + 40, py / grain / 2.7) * 0.4;
        lines[k].push({ x: px, y: py, pen: tooth + side * side * 0.28 < -0.12 + pressure * 0.95 });
      }
    }
  }
  ctx.strokeStyle = color;
  ctx.lineWidth = (width / strands) * (1.05 + pressure * 0.35);
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  for (const line of lines) {
    ctx.beginPath();
    let down = false;
    for (const p of line) {
      if (p.pen) {
        if (down) ctx.lineTo(p.x, p.y);
        else ctx.moveTo(p.x, p.y);
      }
      down = p.pen;
    }
    ctx.stroke();
  }
}

// scheme-mode: semantic — bg + all visible fgColors from palette
export const crayonScribbleBlocks: PatternGenerator = {
  name: 'crayon-scribble-blocks',
  displayName: 'Crayon Scribble Blocks',
  description:
    'Rounded blocks coloured in like a child does it: one continuous back-and-forth wax crayon line that skips over the paper grain, misses the corners and runs over the edge.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const blockSize = getParam(options, paramDefs, 'blockSize');
    const pressure = getParam(options, paramDefs, 'pressure');
    const overshoot = getParam(options, paramDefs, 'overshoot');
    const granularity = getParam(options, paramDefs, 'granularity');
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const noise = createNoise2D(forkRand(rand));
    const visible = fgColors.filter((color) => contrastRatio(bg, color) >= 1.7);
    const colors = visible.length > 0 ? visible : [contrastingColor(bg, fgColors)];

    // One big block always covers the middle, so no zoom level shows bare paper.
    const unit = Math.min(width, height) / granularity;
    const first = forkRand(rand);
    const firstR = unit * 0.3;
    const firstX = width / 2 + (first() - 0.5) * firstR * 0.9;
    const firstY = height / 2 + (first() - 0.5) * firstR * 0.7;

    const items = tossLayout(rand, {
      width,
      height,
      granularity,
      gap: 0,
      accept: (x, y, r) => Math.hypot(x - firstX, y - firstY) > r + firstR * 0.98,
      tiers: [
        { radius: 0.28, jitter: 0.08 },
        { radius: 0.155, jitter: 0.15 },
        { radius: 0.065, jitter: 0.25, fill: 0.7 },
      ],
    });
    items.unshift({ x: firstX, y: firstY, r: firstR, rotation: first() * TAU, tier: 0, rand: first });
    // Work in canvas-centred coordinates, so the paper grain keeps its place at every size.
    ctx.save();
    ctx.translate(width / 2, height / 2);
    for (const { x, y, r, tier, rotation, rand: own } of items) {
      const color = colors[Math.floor(own() * colors.length)];
      const angle = (rotation / TAU - 0.5) * 0.7;
      const aspect = 0.72 + own() * 0.26;
      const tall = own() < 0.4;
      const long = r * 0.88 * blockSize;
      const short = long * aspect;
      const line = unit * (tier === 0 ? 0.03 : tier === 1 ? 0.024 : 0.018);
      const path = scribble(
        own,
        {
          x: x - width / 2,
          y: y - height / 2,
          halfWidth: tall ? short : long,
          halfHeight: tall ? long : short,
          angle,
          hatch: (own() < 0.5 ? -1 : 1) * (0.08 + own() * 0.3),
          gap: line * 0.72,
        },
        overshoot,
      );
      waxLine(ctx, noise, path, line * (0.8 + pressure * 0.3), color, pressure, unit * 0.0075);
    }
    ctx.restore();
  },
};
