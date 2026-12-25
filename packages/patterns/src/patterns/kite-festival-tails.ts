import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import {
  contrastRatio,
  getParam,
  getStaticParamKeys,
  lerpColor,
  randomizeDefaults,
  withAlpha,
} from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, pictureTest, tossLayout, withoutColor, type Point, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'kiteSize', label: 'Kite Size', min: 0.8, max: 1.35, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'tailLength', label: 'Tail Length', min: 0.5, max: 1.6, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'wind', label: 'Wind', min: 0.2, max: 1, step: 0.05, defaultValue: 0.65 },
  granularityParam({ min: 0.75 }),
];

const TAU = Math.PI * 2;
/** Length of the visible part of a string. It fades out before its end. */
const STRING = 1.05;
/** Every cell of this size holds one long dragon. */
const DRAGON_CELL = { w: 2.7, h: 1.5 };
type Ctx = CanvasRenderingContext2D;
type Dot = readonly [number, number];

const pick = <T,>(items: readonly T[], roll: number): T => items[Math.min(items.length - 1, Math.floor(roll * items.length))];
const rolls = (rand: Rand, count: number) => Array.from({ length: count }, rand);
const mix = (a: number, b: number, t: number) => a + (b - a) * t;
const ease = (t: number) => {
  const s = Math.max(0, Math.min(1, t));
  return s * s * (3 - 2 * s);
};

function poly(ctx: Ctx, color: string, points: readonly Dot[]) {
  ctx.fillStyle = color;
  ctx.beginPath();
  points.forEach(([x, y]) => ctx.lineTo(x, y));
  ctx.closePath();
  ctx.fill();
}

function disc(ctx: Ctx, color: string, x: number, y: number, rx: number, ry = rx) {
  ctx.fillStyle = color;
  ctx.beginPath();
  ctx.ellipse(x, y, rx, ry, 0, 0, TAU);
  ctx.fill();
}

function line(ctx: Ctx, color: string, width: number, points: readonly Dot[]) {
  ctx.strokeStyle = color;
  ctx.lineWidth = width;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  ctx.beginPath();
  points.forEach(([x, y]) => ctx.lineTo(x, y));
  ctx.stroke();
}

interface Cloth {
  a: string;
  b: string;
  c: string;
  /** Spars, seams and eyes: stands out from `a`. */
  mark: string;
  shade: string;
  halo: string;
}

// ── Tails ───────────────────────────────────────────────────────────────────

interface Flutter {
  /** Direction in which tails stream, as an angle on the picture. */
  stream: number;
  /** 0 is a breeze, 1 is a strong wind. */
  wind: number;
}

interface WavePoint extends Point {
  angle: number;
  /** Place along the tail, 0 to 1. */
  t: number;
}

/** A line that leaves in the direction `from`, turns into the wind and flutters in ever wider waves. */
function wave(start: Point, from: number, length: number, { stream, wind }: Flutter, own: readonly number[], swing = 1): WavePoint[] {
  const steps = 44;
  const waves = mix(1.25, 1.9, own[1]) * mix(0.75, 1.15, wind);
  const points: WavePoint[] = [];
  let { x, y } = start;
  const heading = stream + (own[2] - 0.5) * 0.22;
  for (let i = 0; i <= steps; i++) {
    const t = i / steps;
    const turned = mix(from, heading, ease(t / 0.24));
    const angle = turned + swing * mix(0.35, 1.05, t) * ease(t / 0.2) * Math.sin(own[0] * TAU + (t ** 0.86) * waves * TAU);
    points.push({ x, y, angle, t });
    x += (Math.cos(angle) * length) / steps;
    y += (Math.sin(angle) * length) / steps;
  }
  return points;
}

/** A flat ribbon held at a fixed slant, so it shows its front and its back in turn. */
function drawRibbon(ctx: Ctx, points: readonly WavePoint[], width: number, front: string, back: string, halo: string, slant: number) {
  const [vx, vy] = [Math.cos(slant), Math.sin(slant)];
  const half = (t: number) => (width / 2) * mix(0.75, 1.1, t);
  const trace = (from: number, to: number) => {
    ctx.beginPath();
    for (let i = from; i <= to; i++) ctx.lineTo(points[i].x + vx * half(points[i].t), points[i].y + vy * half(points[i].t));
    for (let i = to; i >= from; i--) ctx.lineTo(points[i].x - vx * half(points[i].t), points[i].y - vy * half(points[i].t));
    ctx.closePath();
  };
  const side = (i: number) => Math.sin(points[i].angle - slant) >= 0;
  const last = points.length - 1;
  ctx.lineJoin = 'round';
  ctx.strokeStyle = halo;
  ctx.lineWidth = width * 0.34;
  trace(0, last);
  ctx.stroke();
  for (let from = 0; from < last; ) {
    let to = from + 1;
    while (to < last && side(to) === side(from)) to++;
    ctx.fillStyle = side(from) ? front : back;
    ctx.strokeStyle = ctx.fillStyle;
    ctx.lineWidth = width * 0.05;
    trace(from, to);
    ctx.fill();
    ctx.stroke();
    from = to;
  }
}

/** A cord with cloth bows knotted into it. */
function drawBows(ctx: Ctx, points: readonly WavePoint[], size: number, cord: string, colors: readonly string[], halo: string, count: number) {
  line(ctx, cord, size * 0.12, points.map(({ x, y }) => [x, y] as const));
  for (let k = 1; k <= count; k++) {
    const { x, y, angle } = points[Math.round((k / count) * (points.length - 1))];
    ctx.save();
    ctx.translate(x, y);
    ctx.rotate(angle);
    const s = size * mix(1, 0.72, k / count);
    ctx.scale(s, s);
    ctx.beginPath();
    for (const side of [-1, 1]) {
      ctx.moveTo(0, 0);
      ctx.bezierCurveTo(-0.3, side * 0.35, -0.46, side * 0.75, -0.3, side * 0.95);
      ctx.quadraticCurveTo(0, side * 0.82, 0.3, side * 0.95);
      ctx.bezierCurveTo(0.46, side * 0.75, 0.3, side * 0.35, 0, 0);
    }
    ctx.strokeStyle = halo;
    ctx.lineWidth = 0.26;
    ctx.stroke();
    ctx.fillStyle = colors[k % colors.length];
    ctx.fill();
    disc(ctx, cord, 0, 0, 0.17);
    ctx.restore();
  }
}

// ── Kites: one unit is half the height, the nose points up ──────────────────

type Trace = (ctx: Ctx) => void;

function cloth(ctx: Ctx, trace: Trace, { a, halo }: Cloth, inside: () => void) {
  ctx.lineJoin = 'round';
  trace(ctx);
  ctx.strokeStyle = halo;
  ctx.lineWidth = 0.16;
  ctx.stroke();
  ctx.save();
  trace(ctx);
  ctx.clip();
  ctx.fillStyle = a;
  ctx.fillRect(-2, -2, 4, 4);
  inside();
  ctx.restore();
}

/** A thin edge for cloth in the sky's own colour. */
function hem(ctx: Ctx, trace: Trace, { a, b, c, mark, halo }: Cloth) {
  if (![a, b, c].includes(halo)) return;
  trace(ctx);
  ctx.strokeStyle = mark === halo ? b : mark;
  ctx.lineWidth = 0.05;
  ctx.stroke();
}

const diamondShape: Trace = (ctx) => {
  ctx.beginPath();
  ctx.moveTo(0, -1);
  ctx.quadraticCurveTo(0.4, -0.58, 0.76, -0.24);
  ctx.quadraticCurveTo(0.36, 0.36, 0, 1.1);
  ctx.quadraticCurveTo(-0.36, 0.36, -0.76, -0.24);
  ctx.quadraticCurveTo(-0.4, -0.58, 0, -1);
  ctx.closePath();
};

function diamondKite(ctx: Ctx, paint: Cloth, own: readonly number[]) {
  const { b, c, mark, shade } = paint;
  cloth(ctx, diamondShape, paint, () => {
    const design = Math.floor(own[0] * 4);
    if (design === 0) {
      ctx.fillStyle = b;
      ctx.fillRect(0, -1.2, 1, 0.96);
      ctx.fillRect(-1, -0.24, 1, 1.5);
      disc(ctx, c, 0, -0.24, 0.24);
    } else if (design === 1) {
      for (const [y, color] of [[-0.62, b], [-0.18, c], [0.26, b], [0.66, c]] as const) {
        poly(ctx, color, [[-1, y + 0.36], [0, y - 0.24], [1, y + 0.36], [1, y + 0.58], [0, y - 0.02], [-1, y + 0.58]]);
      }
    } else if (design === 2) {
      ctx.fillStyle = b;
      ctx.fillRect(-1, -0.24, 2, 1.5);
      for (let i = 0; i < 12; i++) {
        const angle = Math.PI + ((i + 0.5) / 12) * Math.PI;
        if (i % 2) poly(ctx, c, [[0, -0.24], [Math.cos(angle - 0.13) * 1.4, -0.24 + Math.sin(angle - 0.13) * 1.4], [Math.cos(angle + 0.13) * 1.4, -0.24 + Math.sin(angle + 0.13) * 1.4]]);
      }
      disc(ctx, c, 0, -0.24, 0.27);
    } else {
      // A smaller diamond inside.
      ctx.save();
      ctx.translate(0, -0.06);
      ctx.scale(0.62, 0.62);
      diamondShape(ctx);
      ctx.fillStyle = b;
      ctx.fill();
      ctx.scale(0.5, 0.5);
      diamondShape(ctx);
      ctx.fillStyle = c;
      ctx.fill();
      ctx.restore();
    }
    ctx.fillStyle = shade;
    ctx.fillRect(0, -1.2, 1, 2.6);
    line(ctx, mark, 0.035, [[0, -1], [0, 1.1]]);
    line(ctx, mark, 0.035, [[-0.76, -0.24], [0.76, -0.24]]);
  });
  hem(ctx, diamondShape, paint);
}

const deltaShape: Trace = (ctx) => {
  ctx.beginPath();
  ctx.moveTo(0, -0.95);
  ctx.quadraticCurveTo(0.66, -0.3, 1.42, 0.62);
  ctx.quadraticCurveTo(0.86, 0.42, 0.42, 0.52);
  ctx.quadraticCurveTo(0.2, 0.62, 0, 0.92);
  ctx.quadraticCurveTo(-0.2, 0.62, -0.42, 0.52);
  ctx.quadraticCurveTo(-0.86, 0.42, -1.42, 0.62);
  ctx.quadraticCurveTo(-0.66, -0.3, 0, -0.95);
  ctx.closePath();
};

function deltaKite(ctx: Ctx, paint: Cloth, own: readonly number[]) {
  const { b, c, mark, shade } = paint;
  cloth(ctx, deltaShape, paint, () => {
    for (const side of [-1, 1]) {
      if (own[0] < 0.55) {
        poly(ctx, b, [[0, -0.95], [side * 1.5, 0.9], [side * 0.92, 0.9]]);
        poly(ctx, c, [[0, -0.95], [side * 0.92, 0.9], [side * 0.46, 0.9]]);
      } else {
        poly(ctx, b, [[side * 0.44, -0.6], [side * 1.6, 0.8], [side * 1.24, 0.9], [side * 0.36, -0.1]]);
        disc(ctx, c, side * 0.56, 0.22, 0.17);
      }
    }
    poly(ctx, shade, [[0, -0.95], [1.6, 0.9], [0, 1]]);
    line(ctx, mark, 0.04, [[0, -0.95], [0, 0.92]]);
    line(ctx, mark, 0.03, [[-0.72, -0.12], [0.72, -0.12]]);
  });
  hem(ctx, deltaShape, paint);
}

const hexShape: Trace = (ctx) => {
  ctx.beginPath();
  for (const [x, y] of [[0, -1], [0.78, -0.56], [0.78, 0.5], [0, 0.94], [-0.78, 0.5], [-0.78, -0.56]]) ctx.lineTo(x, y);
  ctx.closePath();
};

function hexKite(ctx: Ctx, paint: Cloth, own: readonly number[]) {
  const { a, b, c, mark, shade } = paint;
  cloth(ctx, hexShape, paint, () => {
    if (own[0] < 0.5) {
      disc(ctx, c, 0, -0.26, 0.42);
      ctx.fillStyle = b;
      ctx.fillRect(-1, 0.2, 2, 1);
      for (let row = 0; row < 3; row++) {
        for (let i = -2; i <= 2; i++) {
          const [x, y] = [i * 0.42 + (row % 2) * 0.21, 0.2 + row * 0.2];
          disc(ctx, b, x, y, 0.21);
          disc(ctx, a, x, y + 0.02, 0.135);
          disc(ctx, b, x, y + 0.04, 0.07);
        }
      }
    } else {
      ctx.fillStyle = b;
      ctx.fillRect(-1, -0.56, 0.52, 2);
      ctx.fillRect(0.48, -0.56, 0.52, 2);
      ctx.fillStyle = c;
      ctx.fillRect(-1, -0.2, 2, 0.3);
      poly(ctx, c, [[0, -1], [0.78, -0.56], [-0.78, -0.56]]);
    }
    ctx.fillStyle = shade;
    ctx.fillRect(0, -1.2, 1, 2.6);
    line(ctx, mark, 0.035, [[0, -1], [0, 0.94]]);
    line(ctx, mark, 0.035, [[-0.78, -0.56], [0.78, -0.56]]);
    line(ctx, mark, 0.035, [[-0.78, 0.5], [0.78, 0.5]]);
  });
  hem(ctx, hexShape, paint);
}

function boxKite(ctx: Ctx, paint: Cloth) {
  const { a, b, c, mark, halo } = paint;
  const [fl, fr, br, bl]: Dot[] = [[-0.6, 0.1], [0.16, 0.24], [0.62, 0.02], [-0.14, -0.12]];
  const wall = (color: string, [x0, y0]: Dot, [x1, y1]: Dot, top: number, bottom: number) =>
    poly(ctx, color, [[x0, y0 + top], [x1, y1 + top], [x1, y1 + bottom], [x0, y0 + bottom]]);
  const bands: Dot[] = [[-1.1, -0.44], [0.3, 0.96]];
  ctx.lineJoin = 'round';
  ctx.strokeStyle = halo;
  ctx.lineWidth = 0.16;
  for (const [top, bottom] of bands) {
    ctx.beginPath();
    for (const [x, y] of [[fl[0], fl[1] + top], [bl[0], bl[1] + top], [br[0], br[1] + top], [br[0], br[1] + bottom], [fr[0], fr[1] + bottom], [fl[0], fl[1] + bottom]]) ctx.lineTo(x, y);
    ctx.closePath();
    ctx.stroke();
  }
  const spar = ([x, y]: Dot) => line(ctx, mark === halo ? a : mark, 0.055, [[x, y - 1.2], [x, y + 1.06]]);
  spar(bl);
  const inside = lerpColor(a, mark, 0.4);
  for (const [top, bottom] of bands) {
    wall(inside, fl, bl, top, bottom);
    wall(inside, bl, br, top, bottom);
  }
  [fl, br, fr].forEach(spar);
  bands.forEach(([top, bottom], i) => {
    wall(i ? b : a, fl, fr, top, bottom);
    wall(lerpColor(i ? a : b, mark, 0.18), fr, br, top, bottom);
    const third = (bottom - top) / 3;
    wall(c, fl, fr, top + third, bottom - third);
    wall(lerpColor(c, mark, 0.18), fr, br, top + third, bottom - third);
  });
  line(ctx, mark, 0.03, [[fr[0], fr[1] - 1.1], [fr[0], fr[1] - 0.44]]);
  line(ctx, mark, 0.03, [[fr[0], fr[1] + 0.3], [fr[0], fr[1] + 0.96]]);
}

/** A long fish with its mouth to the wind. It swims to the left. */
const fishShape: Trace = (ctx) => {
  ctx.beginPath();
  ctx.moveTo(-1.35, -0.24);
  ctx.bezierCurveTo(-0.95, -0.72, -0.2, -0.66, 0.45, -0.26);
  ctx.quadraticCurveTo(0.85, -0.02, 1.02, -0.2);
  ctx.quadraticCurveTo(1.25, -0.6, 1.72, -0.58);
  ctx.quadraticCurveTo(1.4, -0.1, 1.82, 0.42);
  ctx.quadraticCurveTo(1.25, 0.44, 1.0, 0.12);
  ctx.quadraticCurveTo(0.75, 0.16, 0.4, 0.32);
  ctx.bezierCurveTo(-0.25, 0.62, -0.95, 0.6, -1.35, 0.26);
  ctx.quadraticCurveTo(-1.2, 0, -1.35, -0.24);
  ctx.closePath();
};

function fishKite(ctx: Ctx, paint: Cloth) {
  const { a, b, c, mark, halo, shade } = paint;
  const fins = () => {
    ctx.beginPath();
    ctx.moveTo(-0.62, -0.5);
    ctx.quadraticCurveTo(-0.3, -1.02, 0.34, -0.92);
    ctx.quadraticCurveTo(0.1, -0.62, 0.28, -0.32);
    ctx.closePath();
    ctx.moveTo(-0.5, 0.42);
    ctx.quadraticCurveTo(-0.2, 0.96, 0.26, 0.92);
    ctx.quadraticCurveTo(0.06, 0.62, 0.12, 0.34);
    ctx.closePath();
  };
  fins();
  ctx.strokeStyle = halo;
  ctx.lineWidth = 0.16;
  ctx.lineJoin = 'round';
  ctx.stroke();
  ctx.fillStyle = c;
  ctx.fill();
  cloth(ctx, fishShape, paint, () => {
    for (let col = 8; col >= 0; col--) {
      for (let row = -3; row <= 3; row++) {
        const [x, y] = [-0.5 + col * 0.19, (row + (col % 2) * 0.5) * 0.24 - 0.02];
        disc(ctx, a, x, y, 0.17, 0.15);
        ctx.strokeStyle = b;
        ctx.lineWidth = 0.05;
        ctx.beginPath();
        ctx.arc(x, y, 0.13, -1.2, 1.2);
        ctx.stroke();
      }
    }
    poly(ctx, b, [[1.02, -0.8], [1.9, -0.8], [1.9, 0.6], [1.02, 0.6], [1.2, -0.05]]);
    ctx.fillStyle = c;
    ctx.beginPath();
    ctx.moveTo(-1.5, -0.8);
    ctx.lineTo(-0.72, -0.8);
    ctx.quadraticCurveTo(-0.42, 0, -0.74, 0.8);
    ctx.lineTo(-1.5, 0.8);
    ctx.closePath();
    ctx.fill();
    ctx.fillStyle = shade;
    ctx.beginPath();
    ctx.moveTo(-1.5, 0.2);
    ctx.quadraticCurveTo(-0.2, 0.42, 1.1, -0.04);
    ctx.lineTo(1.9, 0.8);
    ctx.lineTo(-1.5, 0.8);
    ctx.closePath();
    ctx.fill();
  });
  disc(ctx, halo, -0.98, -0.14, 0.17);
  disc(ctx, mark === halo ? a : mark, -1.0, -0.13, 0.09);
  hem(ctx, fishShape, paint);
}

const domeShape: Trace = (ctx) => {
  ctx.beginPath();
  ctx.moveTo(-0.86, 0.42);
  ctx.bezierCurveTo(-1.0, -1.25, 1.0, -1.25, 0.86, 0.42);
  ctx.quadraticCurveTo(0.57, 0.62, 0.29, 0.44);
  ctx.quadraticCurveTo(0, 0.62, -0.29, 0.44);
  ctx.quadraticCurveTo(-0.57, 0.62, -0.86, 0.42);
  ctx.closePath();
};

function octopusKite(ctx: Ctx, paint: Cloth) {
  const { b, c, mark, halo, shade } = paint;
  cloth(ctx, domeShape, paint, () => {
    for (const x of [-0.5, 0, 0.5]) disc(ctx, b, x, -0.72 + Math.abs(x) * 0.3, 0.13);
    ctx.fillStyle = c;
    ctx.fillRect(-1, 0.24, 2, 0.12);
    ctx.fillStyle = shade;
    ctx.fillRect(0.4, -1.2, 1, 2);
  });
  hem(ctx, domeShape, paint);
  for (const x of [-0.3, 0.3]) {
    disc(ctx, halo, x, -0.18, 0.21, 0.24);
    disc(ctx, mark === halo ? b : mark, x - 0.04, -0.14, 0.11, 0.13);
  }
}

type KiteKind = 'diamond' | 'delta' | 'hex' | 'box' | 'fish' | 'octopus';
const KINDS: readonly KiteKind[] = ['diamond', 'delta', 'fish', 'box', 'diamond', 'hex', 'delta', 'fish', 'octopus', 'diamond'];

interface Kite {
  x: number;
  y: number;
  /** Half the height. */
  size: number;
  kind: KiteKind;
  tilt: number;
  paint: Cloth;
  own: readonly number[];
}

/** Wind blows to the right. Mirror the canvas for the other direction. */
function drawKite(ctx: Ctx, { x, y, size, kind, tilt, paint, own }: Kite, flutter: Flutter, tailLength: number, simple: boolean) {
  const turn = kind === 'fish' ? flutter.stream * 0.55 : tilt;
  const at = (px: number, py: number): Point => ({
    x: x + (px * Math.cos(turn) - py * Math.sin(turn)) * size,
    y: y + (px * Math.sin(turn) + py * Math.cos(turn)) * size,
  });
  const down = turn + Math.PI / 2;
  const slant = flutter.stream + 1.25;
  const { a, b, c, mark, halo } = paint;
  const inked = mark === halo ? a : mark;
  const reach = size * 3.1 * tailLength;
  const ribbon = (from: Point, angle: number, length: number, width: number, front: string, back: string, seed: number) => {
    const waves = wave(from, angle, reach * length, flutter, [own[1 + seed], own[2 + seed], own[3 + seed]]);
    drawRibbon(ctx, waves, size * width, front, back, halo, slant);
  };
  const dim = (color: string) => lerpColor(color, inked, 0.35);
  if (kind === 'diamond') {
    const points = wave(at(0, 1.06), down, reach, flutter, own.slice(1));
    if (own[5] < 0.62) drawBows(ctx, points, size * 0.27, inked, [b, c, a], halo, simple ? 3 : Math.max(3, Math.round(mix(4, 6, own[6]) * Math.sqrt(tailLength))));
    else drawRibbon(ctx, points, size * 0.24, b === halo ? a : b, dim(b === halo ? a : b), halo, slant);
  } else if (kind === 'delta') {
    if (!simple) {
      ribbon(at(-1.36, 0.6), down, 0.62, 0.13, c, dim(c), 1);
      ribbon(at(1.36, 0.6), down, 0.62, 0.13, c, dim(c), 2);
    }
    ribbon(at(0, 0.88), down, 1, 0.22, b === halo ? a : b, dim(b === halo ? a : b), 3);
  } else if (kind === 'hex') {
    ribbon(at(-0.7, 0.52), down, 0.92, 0.17, c, dim(c), 1);
    ribbon(at(0.7, 0.52), down, 0.92, 0.17, c, dim(c), 2);
  } else if (kind === 'box') {
    ribbon(at(-0.2, 1.12), down, 0.95, 0.2, a, dim(a), 1);
  } else if (kind === 'fish') {
    ribbon(at(1.62, -0.42), turn, 0.5, 0.14, b === halo ? c : b, dim(b === halo ? c : b), 1);
    ribbon(at(1.66, 0.3), turn, 0.5, 0.14, b === halo ? c : b, dim(b === halo ? c : b), 2);
  } else {
    const legs = simple ? 3 : 5;
    for (let i = 0; i < legs; i++) {
      const spread = (i / (legs - 1)) * 2 - 1;
      ribbon(at(spread * 0.7, 0.44), down - spread * 0.2, 0.86, 0.2, i % 2 ? c : a, dim(i % 2 ? c : a), 1 + i * 0.5);
    }
  }
  ctx.save();
  ctx.translate(x, y);
  ctx.rotate(turn);
  ctx.scale(size, size);
  if (kind === 'diamond') diamondKite(ctx, paint, own);
  else if (kind === 'delta') deltaKite(ctx, paint, own);
  else if (kind === 'hex') hexKite(ctx, paint, own);
  else if (kind === 'box') boxKite(ctx, paint);
  else if (kind === 'fish') fishKite(ctx, paint);
  else octopusKite(ctx, paint);
  ctx.restore();
}

// ── Dragon ──────────────────────────────────────────────────────────────────

interface Dragon {
  points: WavePoint[];
  /** Radius of the largest disc. */
  r: number;
  own: readonly number[];
}

function drawDragon(ctx: Ctx, { points, r, own }: Dragon, paint: Cloth, crest: string) {
  const { a, b, c, mark, halo } = paint;
  const inked = mark === halo ? a : mark;
  const discs = 19;
  const outer = [...new Set([a, b, c])].filter((color) => color !== halo);
  const last = points.length - 1;
  const at = (i: number) => {
    const place = mix(0.045, 1, i / discs) * last;
    const k = Math.min(last - 1, Math.floor(place));
    const [p, q] = [points[k], points[k + 1]];
    return { x: mix(p.x, q.x, place - k), y: mix(p.y, q.y, place - k), angle: mix(p.angle, q.angle, place - k) };
  };
  for (let i = discs; i >= 0; i--) {
    const { x, y, angle } = at(i);
    const size = r * mix(0.98, 0.42, i / discs);
    ctx.save();
    ctx.translate(x, y);
    ctx.rotate(angle);
    ctx.scale(size, size);
    // Balancing sticks with feathers.
    for (const side of [-1, 1]) {
      line(ctx, inked, 0.07, [[0, 0], [0.12, side * 1.5]]);
      ctx.beginPath();
      ctx.moveTo(0.1, side * 1.36);
      ctx.quadraticCurveTo(0.5, side * 1.55, 0.62, side * 2.02);
      ctx.quadraticCurveTo(0.1, side * 1.95, 0.02, side * 1.4);
      ctx.closePath();
      ctx.fillStyle = outer[(i + 1) % outer.length];
      ctx.fill();
    }
    ctx.beginPath();
    ctx.ellipse(0, 0, 0.72, 1, 0, 0, TAU);
    ctx.strokeStyle = halo;
    ctx.lineWidth = 0.2;
    ctx.stroke();
    ctx.fillStyle = outer[i % outer.length];
    ctx.fill();
    disc(ctx, outer.length > 1 ? outer[(i + 1) % outer.length] : halo, 0, 0, 0.42, 0.62);
    disc(ctx, outer[(i + 2) % outer.length], 0, 0, 0.17, 0.27);
    ctx.restore();
  }
  // The head looks into the wind.
  const { x, y, angle } = points[0];
  ctx.save();
  ctx.translate(x, y);
  ctx.rotate(angle * 0.6 + (own[3] - 0.5) * 0.2);
  ctx.scale(r * 1.5, r * 1.5);
  const outlined = (color: string, trace: () => void) => {
    ctx.beginPath();
    trace();
    ctx.lineJoin = 'round';
    ctx.strokeStyle = halo;
    ctx.lineWidth = 0.15;
    ctx.stroke();
    ctx.fillStyle = color;
    ctx.fill();
  };
  // Mane.
  outlined(crest, () => {
    for (let i = 0; i <= 14; i++) {
      const turn = -2.0 + (i / 14) * 4.0;
      const reach = i % 2 ? 0.86 : 1.4;
      ctx.lineTo(0.18 + Math.cos(turn) * reach, Math.sin(turn) * reach * 0.96);
    }
    ctx.closePath();
  });
  // Horns.
  for (const side of [0, 1]) {
    outlined(c, () => {
      ctx.moveTo(-0.12 + side * 0.3, -0.6);
      ctx.quadraticCurveTo(-0.02 + side * 0.34, -1.2, 0.56 + side * 0.34, -1.42);
      ctx.quadraticCurveTo(0.2 + side * 0.34, -1.0, 0.16 + side * 0.34, -0.54);
      ctx.closePath();
    });
  }
  // Lower jaw, tongue and upper jaw.
  outlined(b, () => {
    ctx.moveTo(0.2, 0.2);
    ctx.quadraticCurveTo(-0.5, 0.42, -1.22, 0.5);
    ctx.quadraticCurveTo(-1.2, 0.86, -0.7, 0.84);
    ctx.quadraticCurveTo(0.2, 0.86, 0.6, 0.4);
    ctx.closePath();
  });
  outlined(a, () => {
    ctx.moveTo(0.74, 0.34);
    ctx.quadraticCurveTo(0.8, -0.62, 0.06, -0.74);
    ctx.quadraticCurveTo(-0.42, -0.74, -0.6, -0.34);
    ctx.quadraticCurveTo(-1.1, -0.42, -1.44, -0.24);
    ctx.quadraticCurveTo(-1.66, 0.04, -1.42, 0.3);
    ctx.quadraticCurveTo(-0.5, 0.34, 0.2, 0.44);
    ctx.closePath();
  });
  for (let i = 0; i < 5; i++) {
    const [px, py] = [-1.3 + i * 0.25, 0.27 + i * 0.022];
    poly(ctx, halo, [[px - 0.08, py], [px + 0.08, py + 0.01], [px, py + 0.2]]);
  }
  disc(ctx, halo, -0.12, -0.3, 0.24);
  disc(ctx, inked, -0.17, -0.27, 0.12);
  line(ctx, inked, 0.09, [[-0.42, -0.5], [-0.12, -0.62], [0.16, -0.5]]);
  disc(ctx, inked, -1.36, -0.08, 0.06);
  // Whiskers stream back.
  ctx.strokeStyle = inked;
  ctx.lineWidth = 0.055;
  ctx.beginPath();
  ctx.moveTo(-1.36, 0.1);
  ctx.bezierCurveTo(-1.7, 0.7, -1.0, 1.2, -0.5, 1.12);
  ctx.bezierCurveTo(0, 1.04, 0.2, 1.4, 0.7, 1.3);
  ctx.stroke();
  ctx.restore();
}

/** A gust: a long line that ends in a curl. */
function drawGust(ctx: Ctx, x: number, y: number, r: number, own: readonly number[], color: string) {
  ctx.strokeStyle = color;
  ctx.lineCap = 'round';
  for (const [dy, from, to, curl] of [[0, -1, 0.5, 0.24], [0.26, -0.55, 0.86, 0.17]] as const) {
    const up = own[0] < 0.5 ? -1 : 1;
    ctx.lineWidth = r * 0.055;
    ctx.beginPath();
    ctx.moveTo(x + from * r, y + (dy * up + 0.06 * own[1]) * r);
    ctx.bezierCurveTo(x + (from + 0.5) * r, y + (dy * up - 0.12) * r, x + (to - 0.4) * r, y + (dy * up + 0.1) * r, x + to * r, y + dy * up * r);
    for (let i = 1; i <= 26; i++) {
      const turn = (i / 26) * TAU * 0.86;
      const reach = curl * (1 - 0.55 * (i / 26));
      ctx.lineTo(x + (to + Math.sin(turn) * reach) * r, y + (dy * up + up * (curl - Math.cos(turn) * reach)) * r);
    }
    ctx.stroke();
  }
}

// scheme-mode: semantic — two or three foreground colours per kite, gusts and far kites as tints on bg
export const kiteFestivalTails: PatternGenerator = {
  name: 'kite-festival-tails',
  displayName: 'Kite Festival Tails',
  description:
    'A windy sky full of kites: diamonds, deltas, box kites, fish, octopuses and long dragons with fluttering ribbon tails and bows, all on thin strings that lead down to one side. Spring, play, festival.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const kiteSize = getParam(options, paramDefs, 'kiteSize');
    const tailLength = getParam(options, paramDefs, 'tailLength');
    const wind = getParam(options, paramDefs, 'wind');
    const granularity = getParam(options, paramDefs, 'granularity');

    const unit = Math.min(width, height) / granularity;
    const pixel = 1 / unit;
    const byLight = [bg, ...fgColors].sort((p, q) => contrastRatio(q, '#000000') - contrastRatio(p, '#000000'));
    const [pale, ink] = [byLight[0], byLight[byLight.length - 1]];
    const visible = fgColors.filter((color) => contrastRatio(color, bg) >= 1.5);
    const pool = visible.length > 0 ? visible : fgColors;
    const strong = pool.reduce((best, color) => (contrastRatio(color, bg) > contrastRatio(best, bg) ? color : best));
    const place = forkPlaces(rand);
    const scene = rolls(place(0), 4);
    const mirror = scene[0] < 0.5 ? -1 : 1;
    const flutter: Flutter = { stream: mix(1.12, 0.16, wind), wind };
    const pull = mix(0.98, 0.66, wind);

    const clothFor = (rollA: number, rollB: number, rollC: number, fade: number): Cloth => {
      const tint = (color: string) => lerpColor(bg, color, fade);
      const a = pick(pool, rollA);
      const partners = withoutColor([...pool, pale], a).filter((color) => color !== a && contrastRatio(color, a) >= 1.4);
      const b = partners.length > 0 ? pick(partners, rollB) : contrastingColor(a, [bg, pale, ink]);
      const thirds = partners.filter((color) => color !== b && contrastRatio(color, b) >= 1.3 && color !== bg);
      const c = thirds.length > 0 ? pick(thirds, rollC) : a;
      return { a: tint(a), b: tint(b), c: tint(c), mark: tint(contrastingColor(a, [strong, ink, bg], 1.7)), shade: withAlpha(ink, 0.12 * fade), halo: bg };
    };

    // The middle of the plane belongs to a dragon or to one very big kite, so no picture is empty.
    const lead = rolls(place(3), 18);
    const dragons = new Map<string, Dragon | null>();
    const dragonAt = (col: number, row: number): Dragon | null => {
      const key = `${col},${row}`;
      const known = dragons.get(key);
      if (known !== undefined) return known;
      const own = rolls(place(1, col, row), 8);
      const home = col === 0 && row === 0;
      const start = {
        x: (col + (row & 1) * 0.5) * DRAGON_CELL.w - 0.42 + (own[0] - 0.5) * (home ? 0.26 : 0.8),
        y: row * DRAGON_CELL.h - 0.16 + (own[1] - 0.5) * (home ? 0.36 : 0.5),
      };
      const length = 1.42 * mix(0.82, 1.12, Math.min(1, (tailLength - 0.5) / 1.1)) * Math.sqrt(kiteSize);
      const path: Flutter = { stream: flutter.stream * 0.42 - 0.06, wind };
      const dragon =
        (home ? lead[0] < 0.6 : own[2] < 0.66)
          ? { points: wave(start, path.stream, length, path, [own[4], own[5], own[6]], 0.72), r: 0.06 * kiteSize, own }
          : null;
      dragons.set(key, dragon);
      return dragon;
    };
    const nearDragon = (x: number, y: number, reach: number) => {
      const row0 = Math.round(y / DRAGON_CELL.h);
      for (let row = row0 - 1; row <= row0 + 1; row++) {
        const col0 = Math.round(x / DRAGON_CELL.w - (row & 1) * 0.5);
        for (let col = col0 - 1; col <= col0 + 1; col++) {
          const dragon = dragonAt(col, row);
          if (dragon?.points.some((point) => Math.hypot(point.x - x, point.y - y) < reach + dragon.r * 1.7)) return true;
        }
      }
      return false;
    };

    const leader =
      lead[0] < 0.6
        ? null
        : { x: (lead[1] - 0.5) * 0.4, y: -0.1 + (lead[2] - 0.5) * 0.2, r: 0.42 };
    const sizeOf: Record<KiteKind, number> = { diamond: 0.5, delta: 0.42, hex: 0.48, box: 0.45, fish: 0.4, octopus: 0.44 };
    const thin = Math.max(1, 260 / unit);
    const kites = tossLayout(rand, {
      width,
      height,
      granularity,
      gap: 0.02,
      tiers: [
        { radius: 0.26, jitter: 0.12 },
        { radius: 0.16, jitter: 0.18 },
        { radius: 0.072, jitter: 0.25, fill: 0.5 / thin },
      ],
      accept: (px, py, pr) => {
        const [x, y, r] = [((px - width / 2) / unit) * mirror, (py - height / 2) / unit, pr / unit];
        if (leader && Math.hypot(leader.x - x, leader.y - y) < leader.r * kiteSize + r) return false;
        const along = 0.42 * r;
        const [kx, ky] = [x - Math.cos(flutter.stream) * along, y - Math.sin(flutter.stream) * along];
        return !nearDragon(kx, ky, r * 0.62 * kiteSize) && !nearDragon(x + Math.cos(flutter.stream) * along, y + Math.sin(flutter.stream) * along, r * 0.42);
      },
    }).map((item) => {
      const own = rolls(item.rand, 14);
      const [x, y, r] = [((item.x - width / 2) / unit) * mirror, (item.y - height / 2) / unit, item.r / unit];
      const back = 0.42 * r;
      const kind = pick(KINDS, own[13]);
      return {
        tier: item.tier,
        x: x - Math.cos(flutter.stream) * back,
        y: y - Math.sin(flutter.stream) * back,
        size: r * kiteSize * sizeOf[kind],
        kind,
        tilt: -mix(0.12, 0.55, wind) + (own[12] - 0.5) * 0.22,
        paint: clothFor(own[9], own[10], own[11], [1, 1, 0.55][item.tier]),
        own,
      };
    });

    if (leader) {
      const kind = pick(KINDS, lead[17]);
      kites.unshift({
        tier: 0,
        x: leader.x - Math.cos(flutter.stream) * leader.r * 0.42,
        y: leader.y - Math.sin(flutter.stream) * leader.r * 0.42,
        size: leader.r * kiteSize * sizeOf[kind],
        kind,
        tilt: -mix(0.12, 0.5, wind),
        paint: clothFor(lead[13], lead[14], lead[15], 1),
        own: lead.slice(3),
      });
    }

    const gusts = tossLayout(rand, { width, height, granularity, gap: 0.12, tiers: [{ radius: 0.15, jitter: 0.35, fill: mix(0.3, 0.95, wind) }] });

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit * mirror, unit);
    const inPicture = pictureTest({ width, height }, { unit });

    for (const { x, y, r, rand: random } of gusts) {
      drawGust(ctx, ((x - width / 2) / unit) * mirror, (y - height / 2) / unit, r / unit, rolls(random, 2), lerpColor(bg, strong, 0.13));
    }

    const cord = (from: Point, own: readonly number[], thick: number, color: string) => {
      const angle = Math.PI - pull + (own[0] - 0.5) * 0.12;
      const end = { x: from.x + Math.cos(angle) * STRING, y: from.y + Math.sin(angle) * STRING };
      const fade = ctx.createLinearGradient(from.x, from.y, end.x, end.y);
      fade.addColorStop(0, color);
      fade.addColorStop(0.62, color);
      fade.addColorStop(1, withAlpha(bg, 0));
      ctx.strokeStyle = fade;
      ctx.lineWidth = Math.max(thick, pixel * 0.9);
      ctx.beginPath();
      ctx.moveTo(from.x, from.y);
      ctx.quadraticCurveTo(mix(from.x, end.x, 0.5) + 0.05, mix(from.y, end.y, 0.5) + 0.07, end.x, end.y);
      ctx.stroke();
    };
    const twine = lerpColor(bg, strong, 0.58);
    const nearString = (x: number, y: number) => inPicture(x - STRING * 0.35, y + STRING * 0.45, STRING * 0.6) || inPicture(x, y, 0.3);
    for (const kite of kites) {
      if (kite.tier === 2 || !nearString(kite.x, kite.y)) continue;
      const mouth = kite.kind === 'fish' ? kite.size * 1.2 : 0;
      cord({ x: kite.x - mouth, y: kite.y - mouth * 0.12 }, kite.own, kite.tier === 0 ? 0.0032 : 0.0024, twine);
    }

    const rows = Math.ceil(height / 2 / unit / DRAGON_CELL.h) + 1;
    const cols = Math.ceil(width / 2 / unit / DRAGON_CELL.w) + 2;
    const flying: { dragon: Dragon; paint: Cloth; crest: string }[] = [];
    for (let row = -rows; row <= rows; row++) {
      for (let col = -cols; col <= cols; col++) {
        const dragon = dragonAt(col, row);
        if (!dragon) continue;
        const head = dragon.points[0];
        const middle = dragon.points[22];
        const own = rolls(place(2, col, row), 4);
        if (nearString(head.x, head.y)) cord({ x: head.x - dragon.r, y: head.y + dragon.r * 0.9 }, own, 0.0036, twine);
        if (!inPicture(middle.x, middle.y, 1)) continue;
        const paint = clothFor(own[0], own[1], own[2], 1);
        const others = pool.filter((color) => ![paint.a, paint.b, bg].includes(color));
        flying.push({ dragon, paint, crest: others.length > 0 ? pick(others, own[3]) : paint.b === bg ? paint.a : paint.b });
      }
    }
    for (const kite of [...kites].reverse()) drawKite(ctx, kite, flutter, tailLength, kite.size * unit < 16);
    for (const { dragon, paint, crest } of flying) drawDragon(ctx, dragon, paint, crest);
    ctx.restore();
  },
};
