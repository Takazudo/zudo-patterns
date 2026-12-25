import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import {
  contrastRatio,
  getParam,
  getStaticParamKeys,
  lerpColor,
  randomizeDefaults,
  withAlpha,
} from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, nearestHue, tossLayout, traceClosedPath, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'snailSize', label: 'Snail Size', min: 0.7, max: 1.35, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'ferns', label: 'Ferns', min: 0.2, max: 1, step: 0.05, defaultValue: 0.7 },
  { type: 'slider', key: 'wetness', label: 'Rain', min: 0.2, max: 1, step: 0.05, defaultValue: 0.7 },
  granularityParam({ min: 0.7 }),
];

const TAU = Math.PI * 2;
const GOLDEN_ANGLE = Math.PI * (3 - Math.sqrt(5));
type Ctx = CanvasRenderingContext2D;
type Dot = readonly [number, number];
const mix = (a: number, b: number, t: number) => a + (b - a) * t;
const rolls = (rand: Rand, count: number) => Array.from({ length: count }, rand);
const pick = <T,>(list: readonly T[], roll: number): T => list[Math.min(list.length - 1, Math.floor(roll * list.length))];

function trace(ctx: Ctx, points: readonly Dot[]) {
  points.forEach(([x, y], i) => (i === 0 ? ctx.moveTo(x, y) : ctx.lineTo(x, y)));
}

function poly(ctx: Ctx, color: string, points: readonly Dot[]) {
  ctx.fillStyle = color;
  ctx.beginPath();
  trace(ctx, points);
  ctx.closePath();
  ctx.fill();
}

function line(ctx: Ctx, color: string, width: number, points: readonly Dot[], cap: CanvasLineCap = 'round') {
  ctx.strokeStyle = color;
  ctx.lineWidth = width;
  ctx.lineCap = cap;
  ctx.lineJoin = 'round';
  ctx.beginPath();
  trace(ctx, points);
  ctx.stroke();
}

function disc(ctx: Ctx, color: string, x: number, y: number, r: number) {
  ctx.fillStyle = color;
  ctx.beginPath();
  ctx.arc(x, y, r, 0, TAU);
  ctx.fill();
}

/** A band along `points` that is `width(t)` wide, with t from 0 to 1. */
function ribbon(points: readonly Dot[], width: (t: number) => number): Dot[] {
  const last = points.length - 1;
  const left: Dot[] = [];
  const right: Dot[] = [];
  points.forEach(([x, y], i) => {
    const [ax, ay] = points[Math.max(0, i - 1)];
    const [bx, by] = points[Math.min(last, i + 1)];
    const d = Math.hypot(bx - ax, by - ay) || 1;
    const half = width(i / last) / 2;
    const [nx, ny] = [(-(by - ay) / d) * half, ((bx - ax) / d) * half];
    left.push([x + nx, y + ny]);
    right.push([x - nx, y - ny]);
  });
  return [...left, ...right.reverse()];
}

const curve = (a: Dot, b: Dot, c: Dot, d: Dot, count: number): Dot[] =>
  Array.from({ length: count + 1 }, (_, i) => {
    const t = i / count;
    const u = 1 - t;
    const w = [u * u * u, 3 * u * u * t, 3 * u * t * t, t * t * t];
    return [a[0] * w[0] + b[0] * w[1] + c[0] * w[2] + d[0] * w[3], a[1] * w[0] + b[1] * w[1] + c[1] * w[2] + d[1] * w[3]];
  });

// ── Shells ──────────────────────────────────────────────────────────────────

const GROWTH = 2.05;
const WHORLS = 3.1;
const SHELL_END = TAU * WHORLS;
const SHELL_TURN = 1.45;

/** A shell of radius 1: `a` runs from the tip (0) to the mouth (`SHELL_END`), `v` from the inner to the outer seam. */
const onShell = (a: number, v: number): Dot => {
  const outer = GROWTH ** ((a - SHELL_END) / TAU);
  const r = mix(outer / GROWTH, outer, v);
  const angle = a - SHELL_END + SHELL_TURN;
  return [Math.cos(angle) * r, Math.sin(angle) * r];
};

const shellBand = (from: number, to: number, low: number, high: number, slant = 0): Dot[] => {
  const steps = Math.max(1, Math.ceil((to - from) / 0.22));
  const edge = (v: number) => Array.from({ length: steps + 1 }, (_, i) => onShell(Math.min(SHELL_END, mix(from, to, i / steps) + slant * v), v));
  return [...edge(low), ...edge(high).reverse()];
};

interface ShellPaints {
  base: string;
  one: string;
  two: string;
  dark: string;
  light: string;
}

type ShellPattern = (ctx: Ctx, paints: ShellPaints, start: number) => void;

function each(start: number, step: number, visit: (a: number, i: number) => void) {
  const count = Math.floor((SHELL_END - start) / step);
  for (let i = 0; i < count; i++) visit(start + i * step, i);
}

/** Every pattern grows with the whorl, because it is laid out along the spiral. */
const SHELL_PATTERNS: readonly ShellPattern[] = [
  // Bands that follow the whorls.
  (ctx, { one, two }, start) => {
    poly(ctx, one, shellBand(start, SHELL_END, 0.2, 0.46));
    poly(ctx, two, shellBand(start, SHELL_END, 0.6, 0.72));
    poly(ctx, one, shellBand(start, SHELL_END, 0.84, 0.95));
  },
  // Slanted flames.
  (ctx, { one, two }, start) => each(start, 0.42, (a, i) => poly(ctx, i % 3 === 2 ? two : one, shellBand(a, a + 0.21, 0.04, 0.98, 0.3))),
  // Chequers.
  (ctx, { one, two }, start) =>
    each(start, 0.3, (a, i) => {
      for (let row = 0; row < 3; row++) if ((i + row) % 2 === 0) poly(ctx, row === 1 ? two : one, shellBand(a, a + 0.3, row / 3, (row + 1) / 3));
    }),
  // Rows of dots.
  (ctx, { one, two }, start) => {
    poly(ctx, two, shellBand(start, SHELL_END, 0.78, 0.98));
    each(start, 0.36, (a, i) => {
      const [x, y] = onShell(a + 0.18, 0.44);
      const [ox, oy] = onShell(a + 0.18, 0);
      const size = Math.hypot(x - ox, y - oy);
      disc(ctx, one, x, y, size * (i % 2 === 0 ? 0.52 : 0.3));
    });
  },
  // Arrow heads.
  (ctx, { one, two }, start) =>
    each(start, 0.36, (a, i) => {
      const at = (d: number, v: number) => onShell(Math.min(SHELL_END, a + d), v);
      poly(ctx, i % 2 === 0 ? one : two, [at(0, 0.02), at(0.2, 0.5), at(0, 0.98), at(0.18, 0.98), at(0.38, 0.5), at(0.18, 0.02)]);
    }),
  // Waves.
  (ctx, { one, two }, start) => {
    for (const [color, middle, half] of [[one, 0.34, 0.13], [two, 0.74, 0.09]] as const) {
      const steps = Math.ceil((SHELL_END - start) / 0.09);
      const edge = (side: number) => Array.from({ length: steps + 1 }, (_, i) => {
        const a = mix(start, SHELL_END, i / steps);
        return onShell(a, middle + side * half + 0.12 * Math.sin(a * 9));
      });
      poly(ctx, color, [...edge(-1), ...edge(1).reverse()]);
    }
  },
  // Wide ribs in turn.
  (ctx, { one, two }, start) => {
    each(start, 0.56, (a, i) => poly(ctx, i % 2 === 0 ? one : two, shellBand(a, a + 0.28, 0, 1)));
  },
  // Scallops.
  (ctx, { one, two, base }, start) =>
    each(start, 0.44, (a) => {
      const arc = (grow: number) => Array.from({ length: 9 }, (_, i) => onShell(a + 0.22 - Math.cos((i / 8) * Math.PI) * 0.22 * grow, 0.98 - Math.sin((i / 8) * Math.PI) * 0.8 * grow));
      poly(ctx, one, arc(1));
      poly(ctx, base, arc(0.7));
      poly(ctx, two, arc(0.42));
    }),
  // Teeth along the outer seam and a line below them.
  (ctx, { one, two }, start) => {
    each(start, 0.3, (a) => poly(ctx, one, [onShell(a, 0.99), onShell(a + 0.15, 0.36), onShell(a + 0.3, 0.99)]));
    poly(ctx, two, shellBand(start, SHELL_END, 0.1, 0.24));
  },
];

function drawShell(ctx: Ctx, pattern: ShellPattern, paints: ShellPaints, thin: number) {
  const start = Math.max(0, SHELL_END + (Math.log(6 * thin) / Math.log(GROWTH)) * TAU);
  poly(ctx, paints.base, shellBand(SHELL_END - TAU, SHELL_END, 0, 1).concat());
  disc(ctx, paints.base, 0, 0, 1 / GROWTH ** 1.25);
  pattern(ctx, paints, start);
  // Each whorl is round: dark in the groove, bright where the light falls on it.
  poly(ctx, withAlpha(paints.dark, 0.32), shellBand(start, SHELL_END, 0, 0.2));
  poly(ctx, withAlpha(paints.dark, 0.17), shellBand(start, SHELL_END, 0.2, 0.38));
  poly(ctx, withAlpha(paints.dark, 0.2), shellBand(Math.max(start, SHELL_END - 2.4), SHELL_END, 0.72, 1));
  ctx.strokeStyle = withAlpha('#ffffff', 0.62);
  ctx.lineCap = 'round';
  for (let turn = 0; turn < 3; turn++) {
    const top = SHELL_END - SHELL_TURN - Math.PI * 0.72 - turn * TAU;
    if (top - 0.6 < start) break;
    const [x, y] = onShell(top, 0.7);
    ctx.lineWidth = Math.max(thin, Math.hypot(x, y) * 0.085);
    ctx.beginPath();
    trace(ctx, Array.from({ length: 8 }, (_, i) => onShell(top - 0.55 + i * 0.14, 0.7)));
    ctx.stroke();
  }
  const seam = Array.from({ length: Math.ceil((SHELL_END - start) / 0.14) + 1 }, (_, i) => onShell(Math.min(SHELL_END, start + i * 0.14), 1));
  line(ctx, paints.dark, Math.max(1.1 * thin, 0.028), seam);
  line(ctx, paints.dark, Math.max(1.1 * thin, 0.028), [onShell(SHELL_END, 1), onShell(SHELL_END, 0)]);
}

// ── Snails ──────────────────────────────────────────────────────────────────

interface Snail {
  x: number;
  y: number;
  /** Length of one body unit; a snail is a little over three units long. */
  s: number;
  turn: number;
  way: number;
  /** How strongly the ground is curved: 0 is flat, above 0 it falls away on both sides. */
  bend: number;
  pattern: number;
  colors: readonly [number, number, number];
  looks: readonly number[];
}

interface Paints {
  pale: string;
  ink: string;
  shade: string;
  leaves: readonly string[];
  vein: string;
  fern: string;
  fernTip: string;
  tendril: string;
  skin: string;
  petals: readonly string[];
  water: string;
}

const SHELL_SIZE = 1.34;

function drawSnail(ctx: Ctx, snail: Snail, paints: Paints, px: number) {
  const { x, y, s, turn, way, bend, looks } = snail;
  const thin = px / s;
  const skin = lerpColor(paints.skin, pick([paints.pale, paints.ink, paints.skin], looks[0]), 0.16);
  const dark = lerpColor(skin, paints.shade, 0.62);
  const sole = lerpColor(skin, paints.pale, 0.45);
  const on = (a: number, b: number): Dot => (bend === 0 ? [a, b] : [Math.sin(a * bend) * (1 / bend - b), 1 / bend - Math.cos(a * bend) * (1 / bend - b)]);
  ctx.save();
  ctx.translate(x, y);
  ctx.rotate(turn);
  ctx.scale(s * way, s);
  // Shadow on the leaf.
  ctx.fillStyle = withAlpha(paints.shade, 0.24);
  ctx.beginPath();
  traceClosedPath(ctx, [[-1.7, 0.12], [0, 0.2], [1.5, 0.14], [1.2, -0.1], [-1, -0.1]].map(([a, b]) => on(a, b)).map(([a, b]) => ({ x: a, y: b })));
  ctx.fill();

  const stretch = 0.92 + looks[1] * 0.16;
  const eye = (tip: Dot, foot: Dot, size: number) => {
    const [fx, fy] = on(...foot);
    const [tx, ty] = on(...tip);
    line(ctx, dark, 0.1 + 2 * thin, [[fx, fy], [(fx + tx) / 2 - 0.03, (fy + ty) / 2], [tx, ty]]);
    line(ctx, skin, 0.1, [[fx, fy], [(fx + tx) / 2 - 0.03, (fy + ty) / 2], [tx, ty]]);
    disc(ctx, dark, tx, ty, size + thin);
    disc(ctx, paints.pale, tx, ty, size);
    disc(ctx, paints.ink, tx + 0.03, ty, size * 0.56);
  };
  eye([1.72 * stretch, -1.42 - looks[2] * 0.12], [1.36, -0.74], 0.105);
  // The shell stands behind the back of the snail, so its mouth is hidden.
  ctx.save();
  const [cx, cy] = on(-0.2, -0.04 - SHELL_SIZE);
  ctx.translate(cx, cy);
  ctx.scale(SHELL_SIZE, SHELL_SIZE);
  ctx.rotate((looks[1] - 0.5) * 0.24);
  const [one, two] = [paints.petals[snail.colors[0] % paints.petals.length], paints.petals[snail.colors[1] % paints.petals.length]];
  const base = snail.colors[2] === 0 ? lerpColor(paints.pale, one, 0.08) : lerpColor(two, paints.pale, 0.55);
  drawShell(ctx, SHELL_PATTERNS[snail.pattern % SHELL_PATTERNS.length], {
    base,
    one: contrastingColor(base, [one, lerpColor(one, paints.ink, 0.45), paints.ink], 1.7),
    two: contrastingColor(base, [two === one ? lerpColor(two, paints.ink, 0.5) : two, lerpColor(two, paints.ink, 0.5), paints.ink], 1.5),
    dark: lerpColor(lerpColor(one, paints.ink, 0.7), paints.shade, 0.35),
    light: paints.pale,
  }, thin / SHELL_SIZE);
  ctx.restore();

  const outline = [[-1.62, 0], [-1.05, -0.17], [-0.55, -0.36], [0.02, -0.5], [0.52, -0.5], [0.82, -0.56], [1.07, -0.8], [1.34, -0.93], [1.6, -0.78], [1.62, -0.5], [1.42, -0.26], [1.4, -0.02], [0.6, 0.03], [-0.6, 0.03]].map(([a, b]) => on(a, b)).map(([a, b]) => ({ x: a, y: b }));
  ctx.beginPath();
  traceClosedPath(ctx, outline);
  ctx.fillStyle = skin;
  ctx.fill();
  ctx.strokeStyle = dark;
  ctx.lineWidth = Math.max(1.1 * thin, 0.035);
  ctx.stroke();
  // Sole, folds and freckles.
  line(ctx, sole, 0.1, [-1.35, -0.8, -0.2, 0.4, 0.9, 1.3].map((a) => on(a, -0.05)));
  if (s > 14 * px) {
    ctx.strokeStyle = withAlpha(dark, 0.55);
    ctx.lineWidth = Math.max(thin, 0.026);
    ctx.lineCap = 'round';
    ctx.beginPath();
    for (let i = 0; i < 11; i++) trace(ctx, [on(-1.2 + i * 0.23, -0.02), on(-1.17 + i * 0.23, -0.11)]);
    for (const [a, b] of [[0.86, -0.34], [1.02, -0.5], [1.16, -0.36], [1.2, -0.66], [0.98, -0.2], [-0.92, -0.17], [1.38, -0.6]]) trace(ctx, [on(a, b), on(a + 0.05, b - 0.05)]);
    ctx.stroke();
    ctx.beginPath();
    const [mx, my] = on(1.5, -0.5);
    ctx.arc(mx - 0.05, my - 0.02, 0.1, 0.2, 1.7);
    ctx.stroke();
  }
  eye([1.44 * stretch, -1.58 + looks[3] * 0.1], [1.22, -0.8], 0.115);
  line(ctx, skin, 0.075, [on(1.55, -0.62), on(1.82, -0.56 + looks[2] * 0.1)]);
  disc(ctx, dark, ...on(1.84, -0.56 + looks[2] * 0.1), 0.05);

  ctx.restore();
}

// ── Plants ──────────────────────────────────────────────────────────────────

/** A curl that rolls in with growing tightness. It starts at (x, y) and heads along `heading`. */
function curl(x: number, y: number, heading: number, size: number, side: number, turns: number, growth: number, steps: number): Dot[] {
  const pitch = Math.atan(Math.log(growth) / TAU);
  const from = heading - side * (Math.PI / 2 + pitch);
  const [cx, cy] = [x - Math.cos(from) * size, y - Math.sin(from) * size];
  return Array.from({ length: steps + 1 }, (_, i) => {
    const a = (i / steps) * turns * TAU;
    const r = size * growth ** (-a / TAU);
    return [cx + Math.cos(from + side * a) * r, cy + Math.sin(from + side * a) * r];
  });
}

interface FernHead {
  stem: readonly Dot[];
  heading: number;
  size: number;
  side: number;
  fullness: number;
  looks: readonly number[];
}

const FERN_GROWTH = 1.78;
const mainCurl = ({ stem, heading, size, side }: FernHead) => curl(...stem[stem.length - 1], heading, size, side, 2.6, FERN_GROWTH, 64);

/** A fern head: a big curl that carries small curls, and these carry the smallest ones. */
function drawFern(ctx: Ctx, fern: FernHead, paints: Paints, px: number, stemOnly: boolean) {
  const { stem, heading, size, side, fullness, looks } = fern;
  const body = lerpColor(paints.fern, paints.fernTip, looks[0] * 0.35);
  const dark = lerpColor(body, paints.shade, 0.5);
  const light = lerpColor(body, paints.fernTip, 0.6);
  const growth = FERN_GROWTH;
  const main = mainCurl(fern);
  const thick = size * 0.36;

  /** `at` is the place on the parent, `out` the direction away from it. */
  const child = (at: Dot, out: number, r: number, spin: number, level: number) => {
    if (r < 1.3 * px) return;
    // A short stalk leads away from the parent and then rolls in.
    const reach = r * (level === 1 ? 0.75 : 0.5);
    const from: Dot = [at[0] + Math.cos(out) * reach, at[1] + Math.sin(out) * reach];
    const path = [at, ...curl(from[0], from[1], out, r, spin, level === 1 ? 1.9 : 1.3, 1.9, r > 9 * px ? 22 : 11)];
    if (level === 1 && r > 7 * px) {
      for (let i = 0; i < 6; i++) {
        const k = 1 + Math.round(i * 2.1);
        const [px0, py0] = path[Math.min(path.length - 2, k)];
        const [qx, qy] = path[Math.min(path.length - 1, k + 1)];
        const way = Math.atan2(qy - py0, qx - px0);
        child([px0, py0], way - spin * 1.2, r * 0.3 * 0.86 ** i, spin, 2);
      }
    }
    if (level === 1 && r > 5 * px) {
      poly(ctx, dark, ribbon(path, (t) => r * (0.62 * (1 - t) ** 0.8 + 0.12)));
      poly(ctx, light, ribbon(path, (t) => r * (0.4 * (1 - t) ** 0.8 + 0.06)));
      disc(ctx, light, ...path[path.length - 1], r * 0.13);
    } else {
      line(ctx, level === 1 ? body : light, Math.max(px, r * (level === 1 ? 0.5 : 0.4)), path);
    }
  };

  const last = stem.length - 1;
  const stemWidth = (t: number) => thick * mix(0.92, 1, t);
  if (stemOnly) {
    poly(ctx, dark, ribbon(stem, stemWidth));
    poly(ctx, body, ribbon(stem.map(([x, y]): Dot => [x - thick * 0.1, y]), (t) => stemWidth(t) * 0.68));
    // Small curls sit on both sides of the stem and get smaller toward the ground.
    const pairs = Math.round(mix(3, 9, fullness));
    for (let i = 0; i < pairs; i++) {
      const t = 1 - (i + 0.5) * (0.86 / 9);
      const k = Math.max(1, Math.min(last - 1, Math.round(t * last)));
      const [ax, ay] = stem[k - 1];
      const [bx, by] = stem[k + 1];
      const along = Math.atan2(by - ay, bx - ax);
      for (const hand of [-1, 1]) {
        const at: Dot = [stem[k][0] + Math.cos(along + (hand * Math.PI) / 2) * thick * 0.35, stem[k][1] + Math.sin(along + (hand * Math.PI) / 2) * thick * 0.35];
        child(at, along + hand * 1.05, size * mix(0.15, 0.25, t), -hand, 1);
      }
    }
    return;
  }
  const count = Math.round(mix(7, 13, fullness));
  for (let i = count - 1; i >= 0; i--) {
    const f = (i + 0.4) / count;
    const k = Math.min(main.length - 2, Math.max(1, Math.round(f * 0.42 * 64)));
    const [ax, ay] = main[k - 1];
    const [bx, by] = main[k + 1];
    const along = Math.atan2(by - ay, bx - ax);
    const r = size * 0.17 * growth ** (-(k / 64) * 2.1);
    const w = thick * growth ** (-(k / 64) * 2.6);
    const outward = along - (side * Math.PI) / 2;
    child([main[k][0] + Math.cos(outward) * w * 0.3, main[k][1] + Math.sin(outward) * w * 0.3], along - side * 1.1, r, side, 1);
  }
  const width = (t: number) => thick * growth ** (-t * 2.6);
  poly(ctx, dark, ribbon(main, width));
  poly(ctx, body, ribbon(main, (t) => width(t) * 0.76));
  // A light line on the outer side makes the curl round.
  const shift = main.map(([x, y], i): Dot => {
    const [bx, by] = main[Math.min(main.length - 1, i + 1)];
    const [ax, ay] = main[Math.max(0, i - 1)];
    const out = Math.atan2(by - ay, bx - ax) - (side * Math.PI) / 2;
    const w = width(i / 64) * 0.17;
    return [x + Math.cos(out) * w, y + Math.sin(out) * w];
  });
  poly(ctx, light, ribbon(shift, (t) => width(t) * 0.24));
  disc(ctx, body, ...main[main.length - 1], width(1) * 0.75);
}

interface LeafShape {
  x: number;
  y: number;
  angle: number;
  long: number;
  broad: number;
  tone: string;
  seed: number;
  bitten: boolean;
}

/** A cabbage leaf with a frilled rim. Points run from the stalk around the tip and back. */
function drawLeaf(ctx: Ctx, leaf: LeafShape, paints: Paints, px: number) {
  const { x, y, angle, long, broad, tone, seed } = leaf;
  const steps = long > 60 * px ? 34 : long > 22 * px ? 18 : 10;
  const [cos, sin] = [Math.cos(angle), Math.sin(angle)];
  const at = (t: number, side: number): Dot => {
    const bow = Math.sin(t * Math.PI) * 0.1 * long * Math.sin(seed);
    const w = side * broad * Math.sin(Math.PI * Math.min(1, t) ** 0.7) ** 0.7;
    return [x + cos * t * long - sin * (w + bow), y + sin * t * long + cos * (w + bow)];
  };
  const rim = (side: number, scale: number) =>
    Array.from({ length: steps + 1 }, (_, i) => {
      const t = i / steps;
      return at(t, side * scale * (1 + (steps > 12 ? 0.065 : 0) * Math.sin(t * 43 + seed + side)));
    });
  const [left, right] = [rim(-1, 1), rim(1, 1)];
  const light = lerpColor(tone, paints.pale, 0.16);
  const dark = lerpColor(tone, paints.shade, 0.26);
  const shadow = 0.03 * long;
  poly(ctx, withAlpha(paints.shade, 0.2), [...left, ...[...right].reverse()].map(([a, b]): Dot => [a + shadow, b + shadow * 1.5]));
  poly(ctx, dark, [...left, ...[...right].reverse()]);
  const spine = Array.from({ length: 9 }, (_, i) => at(i / 8, 0));
  poly(ctx, tone, [...(cos * 0.4 - sin > 0 ? left : right), ...[...spine].reverse()]);
  if (long < 16 * px) return;
  line(ctx, lerpColor(light, paints.pale, 0.2), Math.max(px, long * 0.014), [...left, ...[...right].reverse()]);
  // Veins: a thick middle rib and side ribs that branch.
  const vein = lerpColor(tone, paints.vein, 0.62);
  poly(ctx, vein, ribbon(spine, (t) => long * mix(0.05, 0.006, t)));
  if (long < 34 * px) return;
  ctx.strokeStyle = vein;
  ctx.lineCap = 'round';
  for (const [w, twigs] of [[0.0125, false], [0.0065, true]] as const) {
    ctx.lineWidth = Math.max(0.8 * px, long * w);
    ctx.beginPath();
    for (let i = 0; i < 6; i++) {
      const t = 0.1 + i * 0.135;
      for (const side of [-1, 1]) {
        const a = at(t, 0);
        const b = at(t + 0.1, side * 0.5);
        const c = at(t + 0.17, side * 0.88);
        if (!twigs) {
          ctx.moveTo(...a);
          ctx.quadraticCurveTo(...b, ...c);
        } else {
          const m = at(t + 0.085, side * 0.42);
          ctx.moveTo(...m);
          ctx.lineTo(...at(t + 0.17, side * 0.52));
          ctx.moveTo(...at(t + 0.12, side * 0.62));
          ctx.lineTo(...at(t + 0.1, side * 0.82));
        }
      }
    }
    ctx.stroke();
  }
  if (leaf.bitten) {
    // Snails have eaten here.
    const hole = lerpColor(paints.shade, tone, 0.18);
    for (const [t, side, r] of [[0.56, 0.62, 0.045], [0.66, 0.5, 0.03], [0.38, -0.66, 0.035]]) {
      const [hx, hy] = at(t, side);
      const size = Math.min(long, 0.42) * r;
      disc(ctx, vein, hx, hy, size * 1.22);
      disc(ctx, hole, hx, hy, size);
      disc(ctx, hole, hx + size * 0.7, hy + size * 0.3, size * 0.7);
    }
  }
}

function drawDrop(ctx: Ctx, x: number, y: number, r: number, paints: Paints, hanging: boolean) {
  const glass = lerpColor(paints.water, paints.pale, 0.35);
  const shape = (grow: number) => {
    ctx.beginPath();
    if (hanging) {
      ctx.moveTo(x, y - r * 1.9);
      ctx.bezierCurveTo(x + r * 0.2, y - r * 1.1, x + r * grow, y - r * 0.6, x + r * grow, y);
      ctx.arc(x, y, r * grow, 0, Math.PI);
      ctx.bezierCurveTo(x - r * grow, y - r * 0.6, x - r * 0.2, y - r * 1.1, x, y - r * 1.9);
    } else ctx.ellipse(x, y, r * grow * 1.08, r * grow, 0, 0, TAU);
    ctx.fill();
  };
  if (!hanging) {
    ctx.fillStyle = withAlpha(paints.shade, 0.3);
    ctx.beginPath();
    ctx.ellipse(x + r * 0.25, y + r * 0.35, r * 1.1, r, 0, 0, TAU);
    ctx.fill();
  }
  ctx.fillStyle = lerpColor(paints.water, paints.shade, 0.3);
  shape(1);
  ctx.fillStyle = glass;
  shape(0.82);
  ctx.strokeStyle = withAlpha('#ffffff', 0.7);
  ctx.lineWidth = r * 0.2;
  ctx.lineCap = 'round';
  ctx.beginPath();
  ctx.arc(x, y, r * 0.58, 0.4, 1.6);
  ctx.stroke();
  disc(ctx, '#ffffff', x - r * 0.36, y - r * 0.36, r * 0.24);
}

/** The slime glitters where the light falls on it. */
function drawTrail(ctx: Ctx, path: readonly Dot[], w: number, paints: Paints, wetness: number, px: number) {
  const uneven = (t: number) => w * mix(0.5, 1, t) * (1 + 0.16 * Math.sin(t * 31) + 0.1 * Math.sin(t * 57));
  poly(ctx, withAlpha(paints.pale, 0.14 + 0.24 * wetness), ribbon(path, uneven));
  poly(ctx, withAlpha(paints.water, 0.12 + 0.2 * wetness), ribbon(path, (t) => uneven(t) * 0.55));
  if (w < 5 * px) return;
  const white = withAlpha('#ffffff', 0.3 + 0.65 * wetness);
  poly(ctx, white, ribbon(path.slice(4, 9).map(([x, y]): Dot => [x - w * 0.2, y - w * 0.2]), (t) => w * 0.16 * Math.sin(Math.PI * t)));
  poly(ctx, white, ribbon(path.slice(11, 17).map(([x, y]): Dot => [x - w * 0.2, y - w * 0.22]), (t) => w * 0.18 * Math.sin(Math.PI * t)));
  for (const [k, size] of [[3, 0.42], [10, 0.62], [15, 0.36]]) {
    const [x, y] = path[k];
    const r = w * size * (0.5 + 0.5 * wetness);
    poly(ctx, white, Array.from({ length: 8 }, (_, i): Dot => [x + Math.cos((i / 8) * TAU) * r * (i % 2 === 0 ? 1 : 0.2), y + Math.sin((i / 8) * TAU) * r * (i % 2 === 0 ? 1 : 0.2)]));
  }
}

// scheme-mode: semantic — leaves and ferns take the greenest colours of the palette, drops the bluest, snail skin the earthiest; the shells wear the other colours
export const snailGardenSpirals: PatternGenerator = {
  name: 'snail-garden-spirals',
  displayName: 'Snail Garden Spirals',
  description:
    'Snails with grand spiral shells, each with its own pattern, climb over curled fern heads, tendrils and cabbage leaves after the rain, with shining trails and water drops. Garden, slow, rainy season.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const snailSize = getParam(options, paramDefs, 'snailSize');
    const ferns = getParam(options, paramDefs, 'ferns');
    const wetness = getParam(options, paramDefs, 'wetness');
    const granularity = getParam(options, paramDefs, 'granularity');
    const unit = Math.min(width, height) / granularity;
    const px = 1 / unit;

    const byLight = [bg, ...fgColors].sort((a, b) => contrastRatio(b, '#000000') - contrastRatio(a, '#000000'));
    const pale = byLight[0];
    const ink = byLight[byLight.length - 1];
    const bright = withoutColor(withoutColor(fgColors, ink), pale);
    const night = contrastRatio(bg, '#000000') < 4;
    const shade = lerpColor(ink, '#000000', 0.45);
    const green = nearestHue(bright, 135);
    const lime = nearestHue(bright, 62);
    const earth = nearestHue(bright, 30);
    const air = night ? lerpColor(ink, green, 0.1) : lerpColor(lerpColor(bg, pale, 0.4), green, 0.13);
    const showy = withoutColor(bright, green);
    const paints: Paints = {
      pale,
      ink,
      shade,
      leaves: night
        ? [lerpColor(green, ink, 0.5), lerpColor(lerpColor(green, nearestHue(bright, 200), 0.35), ink, 0.52), lerpColor(green, ink, 0.36)]
        : [lerpColor(green, ink, 0.16), lerpColor(lerpColor(green, nearestHue(bright, 200), 0.38), ink, 0.12), lerpColor(green, pale, 0.14)],
      vein: lerpColor(pale, lime, 0.25),
      fern: lerpColor(lerpColor(green, lime, 0.48), pale, night ? 0.08 : 0.12),
      fernTip: lerpColor(lerpColor(lime, green, 0.25), pale, 0.35),
      tendril: lerpColor(green, night ? pale : ink, night ? 0.25 : 0.3),
      skin: lerpColor(earth, pale, 0.52),
      petals: showy,
      water: lerpColor(nearestHue(bright, 200), pale, 0.35),
    };

    // One great snail sits near the middle on a large leaf.
    const first = forkRand(rand);
    const [hx, hy, hturn, hway, hpattern, hc, hd] = rolls(first, 7);
    const heroR = 0.335 * snailSize;
    const hero = { x: (hx - 0.5) * 0.7, y: (hy - 0.5) * 0.14, r: heroR };
    const colorCount = showy.length;
    const makeSnail = (x: number, y: number, r: number, turn: number, way: number, pattern: number, looks: readonly number[], bend = 0): Snail => {
      const s = r / 1.72;
      // The circle holds the whole snail, so its foot lies below the centre.
      const lift = bend === 0 ? 1.16 : 0;
      const one = Math.floor(looks[4] * colorCount);
      return {
        x: x - Math.sin(turn) * s * lift,
        y: y + Math.cos(turn) * s * lift,
        s,
        turn,
        way,
        bend,
        pattern,
        colors: [one, one + 1 + Math.floor(looks[5] * Math.max(1, colorCount - 1)), looks[6] < 0.62 ? 0 : 1],
        looks,
      };
    };
    const heroSnail = makeSnail(hero.x, hero.y, heroR, (hturn - 0.5) * 0.5, hway < 0.5 ? -1 : 1, Math.floor(hpattern * SHELL_PATTERNS.length), [...rolls(first, 4), hc, hd, 0]);

    const halfW = width / 2 / unit;
    const halfH = height / 2 / unit;
    const seen = (x: number, y: number, r: number) => Math.abs(x) < halfW + r && Math.abs(y) < halfH + r;
    const margin = 0.8;
    const wide = { width: width + 2 * margin * unit, height: height + 2 * margin * unit };
    const toss = (tiers: { radius: number; jitter: number; fill?: number }[], gap: number, clear: number) =>
      tossLayout(rand, {
        ...wide,
        granularity: Math.min(wide.width, wide.height) / unit,
        gap,
        tiers,
        accept: (cx, cy, cr) => Math.hypot((cx - wide.width / 2) / unit - hero.x, (cy - wide.height / 2) / unit - hero.y) > cr / unit * 1.05 + hero.r * clear,
      }).map((item) => ({ ...item, x: (item.x - wide.width / 2) / unit, y: (item.y - wide.height / 2) / unit, r: item.r / unit }));

    // ── Leaves ──
    const leaves: LeafShape[] = [];
    const addLeaves = (x: number, y: number, r: number, own: Rand, rosette: boolean) => {
      const [toneRoll, turn, seed, biteRoll, broadRoll] = rolls(own, 5);
      const tone = pick(paints.leaves, toneRoll);
      if (!rosette) {
        const angle = -Math.PI / 2 + (turn - 0.5) * 2.6;
        leaves.push({ x: x - Math.cos(angle) * r * 1.1, y: y - Math.sin(angle) * r * 1.1, angle, long: r * 2.3, broad: r * mix(0.78, 1, broadRoll), tone, seed: seed * 20, bitten: biteRoll < 0.45 });
        return;
      }
      // A young cabbage seen from above: every leaf turns on by the golden angle.
      const count = r > 34 * px ? 11 : 7;
      for (let i = 0; i < count; i++) {
        const angle = turn * TAU + i * GOLDEN_ANGLE;
        const k = 1 - (i / count) * 0.72;
        leaves.push({ x: x - Math.cos(angle) * r * 0.1, y: y - Math.sin(angle) * r * 0.1, angle, long: r * 1.2 * k, broad: r * 0.52 * k, tone: lerpColor(tone, paints.fernTip, (i / count) * 0.6), seed: seed * 20 + i, bitten: false });
      }
    };
    const beds = toss([{ radius: 0.23, jitter: 0.15 }, { radius: 0.13, jitter: 0.2, fill: 0.85 }], -0.015, 0.7);
    for (const { x, y, r, rand: own, tier } of beds) {
      const [kindRoll] = rolls(own, 1);
      addLeaves(x, y, r, own, kindRoll < (tier === 0 ? 0.42 : 0.5));
    }
    const [lx, ly] = [heroSnail.x, heroSnail.y];
    const lean = heroSnail.turn + (heroSnail.way > 0 ? 0 : Math.PI);
    leaves.push({ x: lx - Math.cos(lean) * heroR * 1.75, y: ly - Math.sin(lean) * heroR * 1.75 + heroR * 0.1, angle: lean, long: heroR * 3.3, broad: heroR * 0.98, tone: paints.leaves[0], seed: hd * 20, bitten: true });

    // ── Fern heads, tendrils and small snails fill the space around it ──
    const heads: FernHead[] = [];
    const snails: Snail[] = [];
    const coils: { path: Dot[]; stalk: Dot[]; w: number; flower: string; looks: number[] }[] = [];
    const trails: { path: Dot[]; w: number }[] = [];
    const drops: { x: number; y: number; r: number }[] = [];
    const patternOf = (roll: number) => Math.floor(roll * SHELL_PATTERNS.length);
    const trailOf = (snail: Snail, long: number, sway: number) => {
      const back = snail.turn + (snail.way > 0 ? Math.PI : 0);
      const [sx, sy] = [snail.x + Math.cos(back) * snail.s * 1.1, snail.y + Math.sin(back) * snail.s * 1.1];
      const [nx, ny] = [-Math.sin(back), Math.cos(back)];
      trails.push({
        w: snail.s * 0.42,
        path: Array.from({ length: 19 }, (_, i): Dot => {
          const t = 1 - i / 18;
          const off = Math.sin(t * 5 + sway) * 0.22 * long * t;
          return [sx + Math.cos(back) * long * t + nx * off, sy + Math.sin(back) * long * t + ny * off];
        }),
      });
    };
    trailOf(heroSnail, heroR * 1.3, 0);
    const items = toss([{ radius: 0.16 * mix(1, snailSize, 0.5), jitter: 0.14 }, { radius: 0.095, jitter: 0.15 }, { radius: 0.045, jitter: 0.2, fill: 0.8 }], 0.012, 1);
    // Stems come up from the nearest leaf below, which hides their lower end.
    const rootOf = (x: number, y: number, below: number) =>
      beds
        .filter((bed) => bed.y > y + below && Math.abs(bed.x - x) < 0.36 && Math.hypot(bed.x - x, bed.y - y) < 0.85)
        .reduce<Dot | undefined>((best, bed) => (!best || Math.hypot(bed.x - x, bed.y - y) < Math.hypot(best[0] - x, best[1] - y) ? [bed.x, bed.y] : best), undefined);
    items.forEach(({ x, y, r, tier, rand: own }) => {
      const [kindRoll, turnRoll, wayRoll, baseRoll, riderRoll] = rolls(own, 5);
      const looks = rolls(own, 8);
      const way = wayRoll < 0.5 ? -1 : 1;
      const fernShare = tier === 0 ? mix(0.1, 0.8, ferns) : mix(0.05, 0.75, ferns);
      if (tier < 2 && kindRoll < fernShare) {
        const size = r * 0.66;
        const side = way;
        const foot = rootOf(x, y, r * 1.2) ?? [x + (baseRoll - 0.5) * 0.3, y + 0.5];
        const heading = -Math.PI / 2 - side * 0.12;
        const entry: Dot = [x - side * size * 0.92, y + size * 0.2];
        const stem = curve(foot, [mix(foot[0], entry[0], 0.2), mix(foot[1], entry[1], 0.4)], [entry[0] + side * size * 0.1, entry[1] + size * 1.2], entry, 26);
        heads.push({ stem, heading, size, side, fullness: ferns, looks });
        if (tier === 0 && riderRoll < 0.5) {
          // A small snail has climbed to the top of the curl.
          const s = size * 0.42;
          const seat = size * 1.06;
          const tilt = (turnRoll - 0.5) * 0.7;
          const mount = { x: x + Math.sin(tilt) * seat * 0.92, y: y - Math.cos(tilt) * seat + size * 0.1 };
          snails.push(makeSnail(mount.x, mount.y, s * 1.72, tilt, looks[4] * 7 % 1 < 0.5 ? -1 : 1, patternOf(looks[7]), looks, s / (size * 1.1)));
        }
        return;
      }
      if (tier < 2 && kindRoll < fernShare + (1 - fernShare) * (tier === 0 ? 1 : 0.55)) {
        const snail = makeSnail(x, y, r, (turnRoll - 0.5) * 2.4, way, patternOf(looks[7]), looks);
        snails.push(snail);
        trailOf(snail, r * mix(1.6, 2.6, baseRoll), looks[2] * TAU);
        return;
      }
      if (tier === 2 && riderRoll < 0.3) {
        snails.push(makeSnail(x, y, r * 1.15, (turnRoll - 0.5) * 2.4, way, patternOf(looks[7]), looks));
        return;
      }
      // A tendril: its rings keep an even distance, unlike those of ferns and shells.
      const rings = tier === 1 ? 3.6 : 2.4;
      const size = r * 0.8;
      const coil = Array.from({ length: 61 }, (_, i): Dot => {
        const t = i / 60;
        const a = Math.PI + way * -t * rings * TAU * -1;
        return [x + Math.cos(a) * size * (1 - t * 0.92) * way, y + Math.sin(a) * size * (1 - t * 0.92)];
      });
      const [ex, ey] = coil[0];
      const root = rootOf(ex, ey, r * 0.8) ?? [ex + way * mix(0.02, 0.16, baseRoll), ey + mix(0.18, 0.34, turnRoll)];
      const stalk = curve(root, [mix(root[0], ex, 0.1), mix(root[1], ey, 0.5)], [ex, ey + 0.1], [ex, ey], 16);
      coils.push({ path: coil, stalk, w: Math.max(0.006, r * 0.09), flower: pick(paints.petals, looks[3]), looks });
    });

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    ctx.fillStyle = air;
    ctx.fillRect(-halfW, -halfH, halfW * 2, halfH * 2);

    // Far away in the mist: large pale curls and the last rain.
    const far = forkPlaces(rand);
    const mist = lerpColor(air, green, night ? 0.16 : 0.2);
    for (let row = Math.floor(-halfH / 0.42) - 1; row <= Math.ceil(halfH / 0.42) + 1; row++) {
      for (let col = Math.floor(-halfW / 0.4) - 1; col <= Math.ceil(halfW / 0.4) + 1; col++) {
        const [a, b, c, d] = rolls(far(col, row), 4);
        const [x, y] = [(col + a) * 0.4, (row + b) * 0.42];
        const size = mix(0.07, 0.13, c);
        const side = d < 0.5 ? -1 : 1;
        const path = [...curve([x + side * 0.1, y + 0.5], [x + side * 0.08, y + 0.3], [x, y + 0.2], [x, y], 12), ...curl(x, y, -Math.PI / 2, size, side, 2.1, 1.8, 40)];
        poly(ctx, mist, ribbon(path, (t) => size * 0.34 * (t < 0.24 ? 1 : 1.8 ** (-((t - 0.24) / 0.76) * 2.1))));
      }
    }

    for (const { stalk, w } of coils) line(ctx, paints.tendril, w, stalk);
    leaves.sort((a, b) => a.y - b.y || a.long - b.long);
    const heroLeaf = leaves.findIndex((leaf) => leaf.bitten && leaf.long === heroR * 3.3);
    leaves.push(...leaves.splice(heroLeaf, 1));
    for (const leaf of leaves) if (seen(leaf.x, leaf.y, leaf.long * 1.2)) drawLeaf(ctx, leaf, paints, px);

    for (const head of heads) if (seen(...head.stem[head.stem.length - 1], 1)) drawFern(ctx, head, paints, px, true);
    // Young leaves stand around the foot of every fern.
    for (const { stem, size, looks } of heads) {
      const [x, y] = stem[0];
      if (!seen(x, y, size * 2)) continue;
      for (let i = 0; i < 5; i++) {
        const angle = -Math.PI / 2 + [-1.5, 1.5, -0.8, 0.8, 0][i] + (looks[1] - 0.5) * 0.5;
        drawLeaf(ctx, { x, y: y + size * 0.25, angle, long: size * [0.9, 0.9, 0.85, 0.85, 0.7][i], broad: size * 0.27, tone: lerpColor(paints.leaves[i % 2 === 0 ? 0 : 2], paints.fern, 0.3), seed: i + looks[2] * 9, bitten: false }, paints, px);
      }
    }

    // Drops lie on the leaves like beads.
    const beads = forkPlaces(rand);
    if (unit > 70) {
      leaves.forEach((leaf) => {
        if (leaf.long < 0.16 || !seen(leaf.x, leaf.y, leaf.long)) return;
        const own = beads(Math.round(leaf.x * 4096), Math.round(leaf.y * 4096), Math.round(leaf.long * 4096));
        for (let i = 0; i < 9; i++) {
          const [t, side, size, chance] = rolls(own, 4);
          if (chance > wetness) continue;
          const w = (side * 2 - 1) * leaf.broad * 0.72 * Math.sin(Math.PI * mix(0.15, 0.9, t) ** 0.7);
          const at = mix(0.15, 0.9, t) * leaf.long;
          drops.push({ x: leaf.x + Math.cos(leaf.angle) * at - Math.sin(leaf.angle) * w, y: leaf.y + Math.sin(leaf.angle) * at + Math.cos(leaf.angle) * w, r: mix(0.0055, 0.0145, size ** 2) });
        }
      });
    }
    for (const { path, w } of trails) if (seen(path[9][0], path[9][1], 0.4)) drawTrail(ctx, path, w, paints, wetness, px);
    for (const { x, y, r } of drops) if (r > px) drawDrop(ctx, x, y, r, paints, false);

    for (const { path, w, flower, looks } of coils) {
      const [x, y] = path[0];
      if (!seen(x, y, 0.2)) continue;
      line(ctx, lerpColor(paints.tendril, shade, 0.35), w * 1.25, path);
      line(ctx, lerpColor(paints.tendril, paints.fernTip, 0.3), w * 0.62, path);
      if (looks[4] < 0.6 && w > 2 * px) {
        // A small flower where the tendril leaves its stalk.
        const f = w * 3.2;
        for (let i = 0; i < 5; i++) {
          const a = (i / 5) * TAU + looks[5] * TAU;
          disc(ctx, lerpColor(flower, pale, 0.25), x + Math.cos(a) * f * 0.55, y + Math.sin(a) * f * 0.55, f * 0.42);
        }
        disc(ctx, contrastingColor(flower, [lime, pale, ink], 1.5), x, y, f * 0.3);
      }
    }
    for (const head of heads) {
      const [x, y] = head.stem[head.stem.length - 1];
      if (!seen(x, y, head.size * 3)) continue;
      drawFern(ctx, head, paints, px, false);
      if (head.looks[6] < wetness && head.size > 9 * px) {
        const [dx, dy] = mainCurl(head).reduce((low, dot) => (dot[1] > low[1] && (dot[0] - x) * head.side > head.size * 0.5 ? dot : low), [x, y - 9] as Dot);
        drawDrop(ctx, dx, dy + head.size * 0.36, head.size * 0.13, paints, true);
      }
    }
    snails.sort((a, b) => a.y - b.y);
    for (const snail of snails) if (seen(snail.x, snail.y, snail.s * 2.6)) drawSnail(ctx, snail, paints, px);
    drawSnail(ctx, heroSnail, paints, px);
    ctx.restore();
  },
};
